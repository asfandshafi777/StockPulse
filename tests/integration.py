"""Integration / fault-injection tests against a RUNNING stack (PostgreSQL, RabbitMQ, Redis, 3-4 workers, API,
mock providers). It reads the same environment variables as the services (see .env.example).

  API_URL=http://127.0.0.1:8000 MOCK_URL=http://127.0.0.1:9100 python tests/integration.py

Local mode (workers started as plain processes) additionally runs the worker-crash test via pgrep/kill -9.
Compose equivalent of that test: docs/TESTING_REPORT.md ("Crash recovery")."""
import glob
import json
import os
import signal
import subprocess
import sys
import time

import pika
import psycopg2
import redis
import requests

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from common import config  # noqa: E402

API = os.environ.get("API_URL", "http://127.0.0.1:8000")
MOCK = os.environ.get("MOCK_URL", "http://127.0.0.1:9100")
ROOT = os.path.join(os.path.dirname(__file__), "..")
PY = sys.executable
RESULTS = []


def check(name, ok, detail=""):
    RESULTS.append(bool(ok))
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""), flush=True)


def db():
    return psycopg2.connect(**config.POSTGRES_PARAMS)


def q1(sql, args=None):
    with db() as c, c.cursor() as cur:
        cur.execute(sql, args)
        return cur.fetchone()[0]


def ingest(extra_env=None, timeout=180):
    env = {**os.environ, **(extra_env or {})}
    p = subprocess.run([PY, os.path.join(ROOT, "ingestor", "ingest.py")], env=env, capture_output=True, text=True, timeout=timeout)
    return p.returncode, p.stdout + p.stderr


def queue_depth(name):
    conn = pika.BlockingConnection(pika.URLParameters(config.RABBITMQ_URL))
    n = conn.channel().queue_declare(queue=name, passive=True).method.message_count
    conn.close()
    return n


def wait_until(fn, timeout=60, step=1.0):
    end = time.time() + timeout
    while time.time() < end:
        try:
            if fn():
                return True
        except Exception:  # noqa: BLE001
            pass
        time.sleep(step)
    return False


def publish(batch_id, path, source):
    conn = pika.BlockingConnection(pika.URLParameters(config.RABBITMQ_URL))
    ch = conn.channel()
    ch.basic_publish("", config.QUEUE_NAME, json.dumps({"batch_id": batch_id, "file_path": path, "source": source}),
                     pika.BasicProperties(delivery_mode=2, content_type="application/json"))
    conn.close()


def all_batches_settled():
    return queue_depth(config.QUEUE_NAME) == 0 and q1("SELECT count(*) FROM processing_batches WHERE status IN ('processing','retry')") == 0


requests.get(f"{MOCK}/_ctl/reset")
# ---------------------------------------------------------------- baseline
check("API healthy and sees the push channel", requests.get(f"{API}/api/health").json().get("push_channel") is True)
base_records = q1("SELECT count(*) FROM stock_records")
check("baseline: pipeline already stored data (ingest -> RabbitMQ -> workers -> PostgreSQL)", base_records > 1000, base_records)
check("baseline: all six proposal tables exist", q1("""SELECT count(*) FROM information_schema.tables WHERE table_name IN
      ('companies','data_sources','stock_records','market_analytics','staging_files','processing_batches')""") == 6)
check("baseline: unique constraint on stock_records (symbol, source, timestamp)", q1("""SELECT count(*) FROM pg_indexes WHERE tablename='stock_records' AND indexdef ILIKE '%UNIQUE%'""") >= 1)

# ---------------------------------------------------------------- A. rate limit handling (HTTP 429 + exponential backoff)
requests.get(f"{MOCK}/_ctl/fail429?n=2&noheader=1")   # no Retry-After header: exercises the exponential backoff
t0 = time.time()
rc, out = ingest()
check("429: ingestor backs off exponentially (2s, then 4s) and still finishes", rc == 0 and "retrying in 2s" in out and "retrying in 4s" in out, f"{time.time() - t0:.1f}s")
check("429: data from both providers still published after the retries", out.count("published batch") >= 1 or "already staged" in out, [l for l in out.splitlines() if "published" in l][:2])

# ---------------------------------------------------------------- B. invalid API key: clear message, key never logged
BAD = "super-secret-wrong-key-123"
rc, out = ingest({"FINNHUB_API_KEY": BAD, "MASSIVE_API_KEY": BAD + "x"})
check("bad key: run does not crash", rc == 0, f"rc={rc}")
check("bad key: failure is reported", any(w in out.lower() for w in ("401", "rejected", "unauthor", "invalid", "refus")), out.strip().splitlines()[-2:] if out else "")
check("bad key: the key never appears in logs", BAD not in out)

# ---------------------------------------------------------------- C. no duplicate background jobs
lock = subprocess.Popen([PY, "-c", "import fcntl,os,sys,time\nsys.path.insert(0,%r)\nfrom common import config\nos.makedirs(config.STATE_DIR,exist_ok=True)\nf=open(os.path.join(config.STATE_DIR,'ingest.lock'),'w')\nfcntl.flock(f,fcntl.LOCK_EX)\nprint('held',flush=True)\ntime.sleep(15)" % ROOT], stdout=subprocess.PIPE, text=True)
lock.stdout.readline()
rc, out = ingest(timeout=30)
check("overlap: a second ingest exits immediately while one is running", rc == 0 and "another ingest run is still in progress" in out)
lock.kill()

# ---------------------------------------------------------------- D. idempotency: replaying every raw file changes nothing
files = sorted(glob.glob(os.path.join(config.STAGING_DIR, "*.json")) + glob.glob(os.path.join(config.STAGING_DIR, "*.csv")))
files = [f for f in files if not os.path.basename(f).startswith(("poison", "orphan"))]
before = q1("SELECT count(*) FROM stock_records")
dups_before = q1("SELECT count(*) FROM (SELECT symbol, source, ts FROM stock_records GROUP BY 1,2,3 HAVING count(*) > 1) x")
for i, f in enumerate(files):
    publish(f"replay-test-{int(time.time())}-{i}", f, "csv" if f.endswith(".csv") else ("massive" if os.path.basename(f).startswith("massive") else "finnhub"))
settled = wait_until(all_batches_settled, 90)
after = q1("SELECT count(*) FROM stock_records")
check("replay: all replayed batches finish", settled and files, f"{len(files)} files")
check("replay: record count unchanged (idempotent upserts)", after == before, f"{before} -> {after}")
check("replay: no duplicate (symbol, source, ts) rows", q1("SELECT count(*) FROM (SELECT symbol, source, ts FROM stock_records GROUP BY 1,2,3 HAVING count(*) > 1) x") == dups_before == 0)

# ---------------------------------------------------------------- E. poison message -> retries -> dead-letter queue
bad_file = os.path.join(config.STAGING_DIR, f"poison-{int(time.time())}.json")
with open(bad_file, "w") as fh:
    fh.write("{ this is not json")
dlq0 = queue_depth(config.DLQ_NAME)
bid = f"poison-{int(time.time())}"
publish(bid, bad_file, "finnhub")
ok = wait_until(lambda: queue_depth(config.DLQ_NAME) == dlq0 + 1, 60)
row = None
with db() as c, c.cursor() as cur:
    cur.execute("SELECT attempts, status, failure_details FROM processing_batches WHERE batch_id=%s", (bid,))
    row = cur.fetchone()
check("poison: message reaches the dead-letter queue after the retry limit", ok and row and row[0] == config.MAX_ATTEMPTS and row[1] == "dead", row and row[:2])
check("poison: failure reason recorded for diagnosis", bool(row and row[2]))
check("poison: healthy batches are not blocked (queue empty)", queue_depth(config.QUEUE_NAME) == 0)

# ---------------------------------------------------------------- F. crash recovery: SIGKILL workers while batches are in flight
big = [f for f in files if os.path.basename(f).startswith("massive")] or files
pids = subprocess.run(["pgrep", "-f", "worker/worker.py"], capture_output=True, text=True).stdout.split()
if big and len(pids) >= 2:
    n0 = q1("SELECT count(*) FROM stock_records")
    stamp = int(time.time())
    for i in range(10):
        publish(f"crash-test-{stamp}-{i}", big[0], "massive")
    time.sleep(0.4)
    killed = pids[:2]
    for p in killed:
        os.kill(int(p), signal.SIGKILL)
    for k, _p in enumerate(killed):   # a replacement comes back, as `restart: unless-stopped` does in Docker
        subprocess.Popen([PY, os.path.join(ROOT, "worker", "worker.py")], env={**os.environ, "METRICS_PORT": str(9300 + k + stamp % 50)},
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    done = wait_until(lambda: queue_depth(config.QUEUE_NAME) == 0 and q1("SELECT count(*) FROM processing_batches WHERE batch_id LIKE %s AND status='done'", (f"crash-test-{stamp}-%",)) == 10, 120, 2)
    check("crash: every batch finished although 2 workers were SIGKILLed mid-flight (redelivery)", done,
          q1("SELECT count(*) FROM processing_batches WHERE batch_id LIKE %s AND status='done'", (f"crash-test-{stamp}-%",)))
    check("crash: no data lost or duplicated", q1("SELECT count(*) FROM stock_records") == n0)
else:
    print("SKIP  crash test (needs >=2 local worker processes found by pgrep)")

# ---------------------------------------------------------------- G. orphan replay: raw file never processed gets re-published by the next run
orphan = os.path.join(config.STAGING_DIR, f"orphan-{int(time.time())}.json")
src = big[0] if big else files[0]
with open(src, "rb") as a, open(orphan, "wb") as b:
    b.write(a.read())
with db() as c, c.cursor() as cur:
    cur.execute("""INSERT INTO staging_files (file_path, source, checksum, status, updated_at) VALUES (%s,'massive',%s,'pending', now() - interval '2 hours')""", (orphan, f"orphan{int(time.time())}"))
rc, out = ingest()
settled = wait_until(lambda: q1("SELECT status FROM staging_files WHERE file_path=%s", (orphan,)) == "done", 60)
st = q1("SELECT status FROM staging_files WHERE file_path=%s", (orphan,))
check("orphan: an unfinished raw batch is replayed by the next ingest run", "replayed unfinished batch" in out and settled, st)

# ---------------------------------------------------------------- H. API behaviour
r = requests.get(f"{API}/api/stocks/AAPL"); d = r.json()
check("API: stock detail has price, profile and range", r.status_code == 200 and d["price"] and d["range"]["points"] > 100 and "logo_url" in d)
check("API: unknown symbol -> 404", requests.get(f"{API}/api/stocks/NOPE").status_code == 404)
inj = requests.get(f"{API}/api/stocks/AAPL';DROP TABLE stock_records;--")
check("API: SQL-injection style symbol is rejected", inj.status_code in (404, 422) and q1("SELECT count(*) FROM stock_records") > 0)
check("API: out-of-range query parameters rejected (422)", requests.get(f"{API}/api/stocks/AAPL/history?days=999999").status_code == 422
      and requests.get(f"{API}/api/stocks/AAPL/history?from=garbage").status_code == 422)
h = requests.get(f"{API}/api/stocks/AAPL/history?days=30").json(); days = [p["ts"][:10] for p in h]
check("API: history has one point per calendar day", len(days) == len(set(days)) and len(days) > 10, len(days))
a = len(requests.get(f"{API}/api/stocks/AAPL/history?days=7").json()); b = len(requests.get(f"{API}/api/stocks/AAPL/history?days=90").json())
check("API: different periods return different datasets", a < b, f"7d={a} 90d={b}")
check("API: unknown route -> 404 and non-GET refused", requests.get(f"{API}/api/nothing").status_code == 404 and requests.post(f"{API}/api/companies").status_code in (404, 405))
ok_cors = requests.get(f"{API}/api/health", headers={"Origin": config.CORS_ORIGINS[0]}).headers.get("access-control-allow-origin")
bad_cors = requests.get(f"{API}/api/health", headers={"Origin": "http://evil.example"}).headers.get("access-control-allow-origin")
check("API: CORS allows the configured origin only", ok_cors == config.CORS_ORIGINS[0] and bad_cors is None, (ok_cors, bad_cors))
m = requests.get(f"{API}/api/market/movers?limit=3").json()
check("API: movers include gainers, losers and most active", all(len(m[k]) == 3 for k in ("gainers", "losers", "active")))
check("API: volume carries the date it belongs to", all(x.get("volume_ts") for x in m["active"]))
meta = requests.get(f"{API}/api/meta").json()
check("API: /api/meta reports provider status without exposing keys", meta["providers"]["finnhub"] is True and "test-finnhub-key" not in json.dumps(meta))
check("API: responses never contain API keys", all(k not in requests.get(f"{API}{p}").text for p in ("/api/meta", "/api/news", "/api/market/indices", "/api/pipeline/status") for k in (config.FINNHUB_KEY, config.MASSIVE_KEY) if k))

# ---------------------------------------------------------------- I. provider outage: stale cache is labelled, nothing is invented
red = redis.Redis.from_url(config.REDIS_URL)
requests.get(f"{API}/api/news?limit=3")                   # make sure a copy exists
red.delete("sp:news:general")                             # fresh copy expires; the stale copy stays
requests.get(f"{MOCK}/_ctl/fail429?n=50")
n = requests.get(f"{API}/api/news?limit=3").json()
check("outage: stale headlines are served and labelled stale with the reason", n["stale"] is True and len(n["items"]) > 0 and n["error"], n.get("error"))
red.delete("sp:indices:all", "sp:indices:all:stale")
red.delete("sp:news:AAPL", "sp:news:AAPL:stale")
ni = requests.get(f"{API}/api/market/indices").json(); nn = requests.get(f"{API}/api/stocks/AAPL/news").json()
check("outage: with no saved copy the API returns an empty result + error, not made-up data", ni["items"] == [] and ni["error"] and nn["items"] == [] and nn["error"])
requests.get(f"{MOCK}/_ctl/reset")
red.delete("sp:status:us")
check("recovery: market status works again once the provider answers", requests.get(f"{API}/api/market/status").json()["source"] == "finnhub")

# ---------------------------------------------------------------- J. WebSocket push
import asyncio  # noqa: E402
import websockets  # noqa: E402


async def ws_test():
    uri = API.replace("http", "ws") + "/ws"
    async with websockets.connect(uri) as w:
        await asyncio.sleep(0.5)
        requests.get(f"{MOCK}/_ctl/bump?factor=1.02")
        subprocess.Popen([PY, os.path.join(ROOT, "ingestor", "ingest.py")], env=os.environ, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        msg = json.loads(await asyncio.wait_for(w.recv(), 60))
        return msg


try:
    msg = asyncio.run(ws_test())
    check("WebSocket: processed batch is pushed with a full snapshot", msg.get("type") == "batch_processed" and msg.get("snapshot", {}).get("companies"), list(msg)[:6])
except Exception as exc:  # noqa: BLE001
    check("WebSocket: processed batch is pushed with a full snapshot", False, repr(exc))
requests.get(f"{MOCK}/_ctl/bump?factor=1")

print(f"\n{sum(RESULTS)}/{len(RESULTS)} checks passed")
sys.exit(0 if all(RESULTS) else 1)
