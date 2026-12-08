"""Cron-triggered ingestor: fetch -> save raw unchanged -> register in staging_files -> publish ONE RabbitMQ
message per batch -> push run metrics to Pushgateway -> exit. It never cleans or transforms data.

Data sources: Finnhub (live quotes, company profile) and Massive (daily history, volume, market cap).
Finnhub is polled on every run; Massive's free plan (5 calls/minute) is spent a few calls per run, so polling
always stays inside both quotas."""
import fcntl
import hashlib
import json
import logging
import os
import shutil
import sys
import time
from datetime import datetime, timedelta, timezone

import pika
import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry
from prometheus_client import CollectorRegistry, Counter, Gauge, push_to_gateway

from common import config, quota
from common.db import connect
from common.schema import ensure_schema

logging.basicConfig(level=logging.INFO, format="%(asctime)s ingestor %(levelname)s %(message)s")
logging.getLogger("pika").setLevel(logging.CRITICAL)  # pika is very noisy; this code logs failures itself
log = logging.getLogger("ingestor")

registry = CollectorRegistry()
m_batches = Counter("ingestor_batches_published_total", "Batches published", ["source"], registry=registry)
m_errors = Counter("ingestor_errors_total", "Fetch errors", ["source"], registry=registry)
m_calls = Counter("ingestor_api_calls_total", "External API calls made", ["source"], registry=registry)
m_items = Counter("ingestor_items_fetched_total", "Raw items saved to staging", ["source"], registry=registry)
m_last_run = Gauge("ingestor_last_run_timestamp", "Unix time of last run", registry=registry)
m_duration = Gauge("ingestor_run_duration_seconds", "Duration of last run", registry=registry)
m_replayed = Counter("ingestor_replayed_batches_total", "Unfinished batches re-published from staging", registry=registry)
m_auth_ok = Gauge("ingestor_provider_auth_ok", "1 if the provider accepted the API key on the last call, 0 if it was rejected",
                  ["source"], registry=registry)
m_calls_today = Gauge("ingestor_massive_calls_today", "Massive API calls made today (UTC)", registry=registry)

MASSIVE_BASE = config.MASSIVE_BASE_URL.rstrip("/")
FH_BASE = os.environ.get("FINNHUB_BASE_URL", "https://finnhub.io/api/v1")  # overridable for tests
STATE_PATH = os.path.join(config.STATE_DIR, "ingestor_state.json")

SESSION = requests.Session()
SESSION.mount("https://", HTTPAdapter(max_retries=Retry(total=2, backoff_factor=1.0, status_forcelist=(500, 502, 503, 504),
                                                         allowed_methods=("GET",))))
SESSION.mount("http://", SESSION.adapters["https://"])


class ProviderAccessError(Exception):
    """The provider refused the request because of the API key (401) or the plan (403)."""

    def __init__(self, source: str, status: int, detail: str):
        super().__init__(f"{source} HTTP {status}: {detail}")
        self.source, self.status, self.detail = source, status, detail


def scrub(text: str) -> str:
    """Never let an API key reach the logs, even if a provider echoes it back in an error message."""
    for secret in (config.MASSIVE_KEY, config.FINNHUB_KEY):
        if secret:
            text = text.replace(secret, "***")
    return text


def backoff_seconds(retry_after: str | None, attempt: int, cap: float = 20.0) -> float:
    """Wait time after HTTP 429: the provider's Retry-After if it sent a number, else exponential (2, 4, 8 ... s)."""
    try:
        if retry_after is not None:
            return max(0.0, min(float(retry_after), cap))
    except ValueError:
        pass
    return min(2.0 ** (attempt + 1), cap)


def get_json(url: str, params: dict, source: str, headers: dict | None = None, _attempt: int = 0):
    """GET + parse JSON. Keys travel in headers (never in the URL). Returns None on a transient failure
    (timeout, 5xx, rate limit); raises ProviderAccessError when the key or plan is refused (401/403)."""
    m_calls.labels(source).inc()
    try:
        r = SESSION.get(url, params=params, headers=headers, timeout=(5, 20))
    except requests.RequestException as exc:
        log.warning("%s request failed: %s", source, type(exc).__name__)
        m_errors.labels(source).inc()
        return None
    if r.status_code in (401, 403):
        try:
            body = r.json()
            detail = str(body.get("error") or body.get("message") or body)[:140]
        except ValueError:
            detail = "no details"
        m_auth_ok.labels(source).set(0)
        m_errors.labels(source).inc()
        raise ProviderAccessError(source, r.status_code, scrub(detail))
    if r.status_code == 429:
        m_errors.labels(source).inc()
        if _attempt < 2:   # exponential backoff inside the run, then give up until the next cron tick
            wait = backoff_seconds(r.headers.get("Retry-After"), _attempt)
            log.warning("%s rate limited (HTTP 429); retrying in %.0fs", source, wait)
            time.sleep(wait)
            return get_json(url, params, source, headers, _attempt + 1)
        log.warning("%s still rate limited; will retry on the next run", source)
        return None
    try:
        r.raise_for_status()
        payload = r.json()
    except (requests.RequestException, ValueError) as exc:
        log.warning("%s returned HTTP %s / unreadable body (%s)", source, r.status_code, type(exc).__name__)
        m_errors.labels(source).inc()
        return None
    m_auth_ok.labels(source).set(1)
    return payload


def massive_ok(payload) -> bool:
    return isinstance(payload, dict) and str(payload.get("status", "")).upper() in ("OK", "DELAYED")


def fetch_massive(state: dict) -> dict | None:
    """Daily bars (about 400 days of history, one call per symbol) and company details (market cap, shares,
    exchange). Both for the same symbol go into the same batch so the details attach to the bars."""
    if not config.MASSIVE_KEY:
        log.warning("MASSIVE_API_KEY is not set; skipping Massive")
        return None
    now = quota.utcnow()
    budget = min(config.MASSIVE_CALLS_PER_RUN, quota.calls_left(state, now, "massive", config.MASSIVE_DAILY_CALL_CAP))
    m_calls_today.set(quota.calls_today(state, now, "massive"))
    daily_due = quota.due_symbols(state, now, "massive", config.WATCHLIST, "daily", config.MASSIVE_DAILY_REFRESH_HOURS)
    overview_due = set(quota.due_symbols(state, now, "massive", config.WATCHLIST, "overview", config.MASSIVE_OVERVIEW_REFRESH_HOURS))
    if budget <= 0 or not daily_due:
        log.info("Massive: nothing due (or call cap reached)")
        return None
    headers = {"Authorization": f"Bearer {config.MASSIVE_KEY}"}
    start = (now - timedelta(days=config.MASSIVE_HISTORY_DAYS)).strftime("%Y-%m-%d")
    end = now.strftime("%Y-%m-%d")
    items, used = [], 0

    def call(path: str, params: dict, sym: str, kind: str):
        nonlocal used
        # free plan: 5 calls per minute. The time of the last call is remembered between runs, so a restart or a
        # cron tick right after the previous run can never push the total above the limit.
        wait = config.MASSIVE_CALL_SPACING_SECONDS - (time.time() - float(state.get("massive", {}).get("last_call_ts", 0)))
        if wait > 0:
            time.sleep(min(wait, config.MASSIVE_CALL_SPACING_SECONDS))
        used += 1
        payload = get_json(MASSIVE_BASE + path, params, "massive", headers)
        state.setdefault("massive", {})["last_call_ts"] = time.time()
        quota.save_state(STATE_PATH, state)
        ok = massive_ok(payload) and bool(payload.get("results"))
        quota.record_call(state, now, "massive", sym, kind, ok)
        if payload is not None and not ok:
            log.warning("Massive returned no %s data for %s (status=%s)", kind, sym, str(payload.get("status"))[:30])
        if ok:
            items.append({"symbol": sym, "kind": kind, "payload": payload})
        return ok

    try:
        for sym in daily_due:
            if used >= budget:
                break
            call(f"/v2/aggs/ticker/{sym}/range/1/day/{start}/{end}",
                 {"adjusted": "true", "sort": "asc", "limit": 50000}, sym, "daily")
            if sym in overview_due and used < budget:
                call(f"/v3/reference/tickers/{sym}", {}, sym, "overview")
    except ProviderAccessError as exc:
        log.error("Massive refused the request (HTTP %s: %s). Check MASSIVE_API_KEY and your Massive plan.", exc.status, exc.detail)
    m_calls_today.set(quota.calls_today(state, now, "massive"))
    return {"source": "massive", "items": items} if items else None


def fetch_finnhub(state: dict) -> dict | None:
    if not config.FINNHUB_KEY:
        log.warning("FINNHUB_API_KEY is not set; skipping Finnhub")
        return None
    now = quota.utcnow()
    headers = {"X-Finnhub-Token": config.FINNHUB_KEY}
    profiles_due = quota.due_finnhub_profiles(state, now, config.WATCHLIST, config.FH_PROFILE_REFRESH_HOURS)
    items = []
    try:
        for sym in config.WATCHLIST:
            payload = get_json(FH_BASE + "/quote", {"symbol": sym}, "finnhub", headers)
            if payload:
                items.append({"symbol": sym, "kind": "quote", "payload": payload})
            if sym in profiles_due:
                payload = get_json(FH_BASE + "/stock/profile2", {"symbol": sym}, "finnhub", headers)
                if payload:
                    items.append({"symbol": sym, "kind": "profile", "payload": payload})
                    quota.record_fh_profile(state, now, sym)
            time.sleep(0.35)  # well under the 60 calls/minute free limit
    except ProviderAccessError as exc:
        log.error("Finnhub refused the request (HTTP %s: %s). Check FINNHUB_API_KEY and your Finnhub plan.", exc.status, exc.detail)
    return {"source": "finnhub", "items": items} if items else None


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def register_and_publish(conn, channel, path: str, source: str, checksum: str, stamp: str):
    with conn.cursor() as cur:
        cur.execute("""INSERT INTO staging_files (file_path, source, checksum, status)
                       VALUES (%s,%s,%s,'pending') ON CONFLICT (file_path) DO NOTHING RETURNING id""",
                    (path, source, checksum))
        new = cur.fetchone()
    conn.commit()
    if not new:
        log.info("already staged: %s", path)
        return
    msg = {"batch_id": f"{stamp}-{checksum[:8]}", "file_path": path, "source": source}
    channel.basic_publish(exchange="", routing_key=config.QUEUE_NAME, body=json.dumps(msg),
                          properties=pika.BasicProperties(delivery_mode=2, content_type="application/json"))
    m_batches.labels(source).inc()
    log.info("published batch %s (%s)", msg["batch_id"], source)


def open_channel():
    for _ in range(30):
        try:
            conn = pika.BlockingConnection(pika.URLParameters(config.RABBITMQ_URL))
            ch = conn.channel()
            ch.exchange_declare(config.DLX_NAME, exchange_type="direct", durable=True)
            ch.queue_declare(config.DLQ_NAME, durable=True)
            ch.queue_bind(config.DLQ_NAME, config.DLX_NAME, routing_key=config.QUEUE_NAME)
            ch.queue_declare(config.QUEUE_NAME, durable=True, arguments={
                "x-dead-letter-exchange": config.DLX_NAME, "x-dead-letter-routing-key": config.QUEUE_NAME})
            return conn, ch
        except pika.exceptions.AMQPConnectionError:
            time.sleep(2)
    raise RuntimeError("RabbitMQ unreachable")


def replay_orphans(conn, channel, stamp: str) -> int:
    """Re-publish raw files that never finished (status pending/processing for too long): e.g. the broker lost
    its queue, or every worker died mid-batch. Processing is idempotent, so a replay can never duplicate data."""
    n = 0
    with conn.cursor() as cur:
        cur.execute("""SELECT id, file_path, source FROM staging_files
                       WHERE status IN ('pending','processing') AND updated_at < now() - make_interval(mins => %s)
                       ORDER BY id LIMIT 100""", (config.STALE_REPLAY_MINUTES,))
        for fid, path, source in cur.fetchall():
            if not os.path.exists(path):
                log.warning("staged file %s is missing; marking failed", path)
                cur.execute("UPDATE staging_files SET status='failed', updated_at=now() WHERE id=%s", (fid,))
                continue
            msg = {"batch_id": f"replay-{stamp}-{fid}", "file_path": path, "source": source}
            channel.basic_publish(exchange="", routing_key=config.QUEUE_NAME, body=json.dumps(msg),
                                  properties=pika.BasicProperties(delivery_mode=2, content_type="application/json"))
            cur.execute("UPDATE staging_files SET updated_at=now() WHERE id=%s", (fid,))
            m_replayed.inc()
            n += 1
            log.info("replayed unfinished batch %s (%s)", msg["batch_id"], source)
    conn.commit()
    return n


def stage_json_batch(db, ch, source: str, batch: dict, stamp: str):
    batch["fetched_at"] = datetime.now(timezone.utc).isoformat()
    data = json.dumps(batch).encode()
    path = os.path.join(config.STAGING_DIR, f"{source}_{stamp}.json")
    with open(path, "wb") as fh:
        fh.write(data)
    m_items.labels(source).inc(len(batch["items"]))
    register_and_publish(db, ch, path, source, sha256_bytes(data), stamp)


def acquire_run_lock():
    """One ingest at a time. If a run is still going when cron starts the next one (slow provider, backoff), the new
    run exits instead of spending the same API budget twice. The OS drops the lock if the process dies."""
    os.makedirs(config.STATE_DIR, exist_ok=True)
    fh = open(os.path.join(config.STATE_DIR, "ingest.lock"), "w")
    try:
        fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        fh.close()
        return None
    return fh


def main() -> int:
    start = time.time()
    lock = acquire_run_lock()
    if lock is None:
        log.warning("another ingest run is still in progress; skipping this one")
        return 0
    os.makedirs(config.STAGING_DIR, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    state = quota.load_state(STATE_PATH)
    if quota.migrate_profile_schema(state):
        log.info("upgrade: company profiles will be refetched once to fill the new profile fields")
    db = connect()
    ensure_schema(db)
    mq_conn, ch = open_channel()

    try:
        try:
            replay_orphans(db, ch, stamp)
        except Exception:  # noqa: BLE001 - a replay problem must not stop fresh data from flowing
            db.rollback()
            log.exception("replay of unfinished batches failed")
        for source, fetcher in (("massive", fetch_massive), ("finnhub", fetch_finnhub)):
            try:
                batch = fetcher(state)
            except Exception:  # noqa: BLE001 - one provider failing must not stop the others
                log.exception("%s fetch crashed", source)
                m_errors.labels(source).inc()
                continue
            if batch:
                stage_json_batch(db, ch, source, batch, stamp)
            quota.save_state(STATE_PATH, state)  # persist the budget right after spending it

        # CSV inbox: copy each new file unchanged into staging, then move the original to inbox/processed
        os.makedirs(config.INBOX_DIR, exist_ok=True)
        done_dir = os.path.join(config.INBOX_DIR, "processed")
        os.makedirs(done_dir, exist_ok=True)
        for name in sorted(os.listdir(config.INBOX_DIR)):
            src = os.path.join(config.INBOX_DIR, name)
            if not (os.path.isfile(src) and name.lower().endswith(".csv")):
                continue
            with open(src, "rb") as fh:
                data = fh.read()
            path = os.path.join(config.STAGING_DIR, f"csv_{stamp}_{name}")
            shutil.copyfile(src, path)
            m_items.labels("csv").inc()
            register_and_publish(db, ch, path, "csv", sha256_bytes(data), stamp)
            shutil.move(src, os.path.join(done_dir, f"{stamp}_{name}"))
    finally:
        mq_conn.close()
        db.close()
        m_last_run.set_to_current_time()
        m_duration.set(time.time() - start)
        try:
            push_to_gateway(config.PUSHGATEWAY_URL, job="stockpulse_ingestor", registry=registry)
        except Exception as exc:  # noqa: BLE001
            log.warning("could not push metrics: %s", exc)
    return 0


if __name__ == "__main__":
    sys.exit(main())
