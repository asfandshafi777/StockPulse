"""Transformation worker: consume batches from RabbitMQ, clean, store (idempotent), compute analytics,
publish a Redis event, then ack. Failed batches are retried up to MAX_ATTEMPTS then dead-lettered.

Run as 3-4 identical replicas (docker compose `deploy.replicas`). Messages are acknowledged only after the
PostgreSQL commit; a worker that dies mid-batch simply has its message redelivered."""
import json
import logging
import os
import signal
import sys
import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pika
import redis
from prometheus_client import Counter, Gauge, Histogram, start_http_server
from psycopg2.extras import execute_values

from common import config
from common.db import connect
from common.schema import ensure_schema
from common.parsers import parse_file
from common.transform import compute_market_share, pct_change, rank, transform_batch

logging.basicConfig(level=logging.INFO, format="%(asctime)s worker %(levelname)s %(message)s")
logging.getLogger("pika").setLevel(logging.CRITICAL)  # pika is very noisy; this code logs reconnects itself
log = logging.getLogger("worker")
WORKER_ID = os.environ.get("HOSTNAME", "worker")

M_BATCHES = Counter("worker_batches_total", "Batches processed", ["result"])
M_RECORDS = Counter("worker_records_total", "Records by outcome", ["outcome"])
M_LATENCY = Histogram("worker_batch_seconds", "Batch processing time")
M_UP = Gauge("worker_up", "Worker alive")
PROFILE_FIELDS = ("logo_url", "website", "country", "ipo_date", "currency", "description")


def live_conn(holder: dict):
    """Return a usable PostgreSQL connection, reconnecting if the old one died (DB restart, network blip)."""
    conn = holder.get("conn")
    if conn is None or conn.closed:
        holder["conn"] = connect()
    return holder["conn"]


def set_status(conn, path: str, status: str):
    with conn.cursor() as cur:
        cur.execute("UPDATE staging_files SET status=%s, updated_at=now() WHERE file_path=%s", (status, path))


def known_exchange(cur, symbol: str) -> str | None:
    cur.execute("SELECT exchange FROM companies WHERE symbol=%s AND exchange<>'UNKNOWN' ORDER BY id LIMIT 1", (symbol,))
    row = cur.fetchone()
    return row[0] if row else None


def upsert_records(cur, clean: list[dict]):
    for src in sorted({r["source"] for r in clean}):  # a new provider must never dead-letter valid data
        cur.execute("""INSERT INTO data_sources (name, kind, description) VALUES (%s, %s, %s)
                       ON CONFLICT (name) DO NOTHING""", (src, "csv" if src == "csv" else "api", "registered automatically"))
    for r in clean:  # quote-only records carry no exchange: reuse the one already known for the symbol
        if r["exchange"] == "UNKNOWN":
            r["exchange"] = known_exchange(cur, r["symbol"]) or "UNKNOWN"
    companies = {}
    for r in clean:
        key = (r["symbol"], r["exchange"])
        c = companies.setdefault(key, {"name": None, "shares": None, "sector": None})
        for f in PROFILE_FIELDS:
            c[f] = r.get(f) or c.get(f)
        c["sector"] = r.get("sector") or c["sector"]
        c["name"] = r.get("name") or c["name"]
        c["shares"] = r.get("shares_outstanding") or c["shares"]
    for (sym, exch), c in sorted(companies.items()):  # sorted: consistent lock order between workers
        if exch == "UNKNOWN" and not (c["name"] or c["shares"] or c["sector"]):
            continue  # price-only record for a symbol whose profile has not arrived yet: no company row to make
        cur.execute("""INSERT INTO companies (name, symbol, exchange, shares_outstanding, sector,
                         logo_url, website, country, ipo_date, currency, description)
                       VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                       ON CONFLICT (symbol, exchange) DO UPDATE SET
                         name = COALESCE(EXCLUDED.name, companies.name),
                         sector = COALESCE(EXCLUDED.sector, companies.sector),
                         shares_outstanding = COALESCE(EXCLUDED.shares_outstanding, companies.shares_outstanding),
                         logo_url = COALESCE(EXCLUDED.logo_url, companies.logo_url),
                         website = COALESCE(EXCLUDED.website, companies.website),
                         country = COALESCE(EXCLUDED.country, companies.country),
                         ipo_date = COALESCE(EXCLUDED.ipo_date, companies.ipo_date),
                         currency = COALESCE(EXCLUDED.currency, companies.currency),
                         description = COALESCE(EXCLUDED.description, companies.description)""",
                    (c["name"], sym, exch, c["shares"], c["sector"], *(c.get(f) for f in PROFILE_FIELDS)))
    rows = sorted(((r["symbol"], r["source"], r["ts"], r["open"], r["high"], r["low"], r["close"],
                    r["prev_close"], r["volume"], r["flagged"]) for r in clean), key=lambda t: (t[0], t[1], t[2]))
    if rows:
        execute_values(cur, """INSERT INTO stock_records (symbol, source, ts, open, high, low, close, prev_close, volume, flagged)
            VALUES %s ON CONFLICT (symbol, source, ts) DO UPDATE SET
              open=EXCLUDED.open, high=EXCLUDED.high, low=EXCLUDED.low, close=EXCLUDED.close,
              prev_close=COALESCE(EXCLUDED.prev_close, stock_records.prev_close),
              volume=COALESCE(EXCLUDED.volume, stock_records.volume), flagged=EXCLUDED.flagged""", rows)


def price_on_or_before(cur, symbol: str, ts: datetime, api_only: bool = True):
    extra = "AND source <> 'csv'" if api_only else ""
    cur.execute(f"SELECT close FROM stock_records WHERE symbol=%s AND ts<=%s {extra} ORDER BY ts DESC LIMIT 1",
                (symbol, ts))
    row = cur.fetchone()
    return row[0] if row else None


def load_snapshot(cur):
    """Read what the analytics need: newest record per symbol, newest known volume per symbol (Finnhub quotes
    carry no volume), company facts and the last market caps that a provider supplied."""
    # Sample-CSV rows only count for a symbol that has no API data at all (they exist to demonstrate cleaning and
    # replay, so they must never be mixed into real market figures): hence ORDER BY (source = 'csv').
    cur.execute("""SELECT DISTINCT ON (symbol) symbol, ts, close, prev_close, volume
                   FROM stock_records ORDER BY symbol, (source = 'csv'), ts DESC, ingested_at DESC""")
    latest = {r[0]: r for r in cur.fetchall()}
    cur.execute("""SELECT DISTINCT ON (symbol) symbol, volume, ts FROM stock_records
                   WHERE volume IS NOT NULL ORDER BY symbol, (source = 'csv'), ts DESC, ingested_at DESC""")
    volumes = {r[0]: (r[1], r[2]) for r in cur.fetchall()}   # newest known volume and the day it belongs to
    cur.execute("SELECT DISTINCT symbol FROM stock_records WHERE source <> 'csv'")
    api_symbols = {r[0] for r in cur.fetchall()}
    cur.execute("SELECT symbol, max(name), max(shares_outstanding) FROM companies GROUP BY symbol")
    comp = {r[0]: (r[1], r[2]) for r in cur.fetchall()}
    cur.execute("""SELECT DISTINCT ON (symbol) symbol, market_cap FROM market_analytics
                   WHERE market_cap IS NOT NULL AND NOT cap_is_calculated ORDER BY symbol, as_of_date DESC""")
    provided_caps = {r[0]: r[1] for r in cur.fetchall()}
    return latest, volumes, comp, provided_caps, api_symbols


def process_batch(conn, msg: dict, red: redis.Redis) -> dict:
    path, source = msg["file_path"], msg["source"]
    raw = parse_file(path, source)
    result = transform_batch(raw, source)
    clean = result["clean"]
    provided_caps = {r["symbol"]: r["market_cap"] for r in clean if r.get("market_cap")}

    with conn.cursor() as cur:
        # One batch at a time recomputes the shared analytics: otherwise two workers could each overwrite the
        # other's ranks with a view that lacks the other's rows. Held until commit; the work inside is small.
        cur.execute("SELECT pg_advisory_xact_lock(7316)")
        cur.execute("SELECT DISTINCT symbol FROM stock_records WHERE source <> 'csv'")
        api_before = {r[0] for r in cur.fetchall()}
        upsert_records(cur, clean)
        latest, volumes, comp, prev_caps, api_now = load_snapshot(cur)
        if source == "csv":
            # sample-CSV caps are used only for symbols that no API has data for, and never override anything
            provided_caps = {s: c for s, c in provided_caps.items() if s not in api_now}
            provided_caps = {**provided_caps, **prev_caps}
        else:
            # a symbol that just got its first API data must not keep a market cap that came from the sample CSV
            prev_caps = {s: c for s, c in prev_caps.items() if s not in (api_now - api_before)}
            provided_caps = {**prev_caps, **provided_caps}

        today = datetime.now(timezone.utc).date()
        caps, calc_flag, rows = {}, {}, {}
        for sym, (_, ts, close, prev_close, volume) in sorted(latest.items()):
            vol_ts = ts if volume is not None else None
            if volume is None:   # Finnhub quotes carry no volume: use the newest known one and remember its date
                volume, vol_ts = volumes.get(sym, (None, None))
            cap = provided_caps.get(sym)
            calculated = False
            shares = comp.get(sym, (None, None))[1]
            if not cap and shares:
                cap, calculated = Decimal(close) * Decimal(shares), True
            caps[sym], calc_flag[sym] = cap, calculated
            api_only = sym in api_now
            d1_base = prev_close or price_on_or_before(cur, sym, ts - timedelta(days=1), api_only)
            rows[sym] = {"price": close, "ts": ts, "volume": volume, "vol_ts": vol_ts,
                         "c1d": pct_change(close, d1_base),
                         "c1w": pct_change(close, price_on_or_before(cur, sym, ts - timedelta(days=7), api_only)),
                         "c1m": pct_change(close, price_on_or_before(cur, sym, ts - timedelta(days=30), api_only))}
        share = compute_market_share({s: c for s, c in caps.items() if c})
        r_cap = rank(caps)
        r_price = rank({s: Decimal(v["price"]) for s, v in rows.items()})
        r_vol = rank({s: Decimal(v["volume"]) if v["volume"] is not None else None for s, v in rows.items()})
        for sym, v in rows.items():
            cur.execute("""INSERT INTO market_analytics
                (symbol, as_of_date, name, price, price_ts, volume, volume_ts, market_cap, cap_is_calculated, market_share,
                 change_1d, change_1w, change_1m, rank_cap, rank_price, rank_volume, updated_at)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,now())
                ON CONFLICT (symbol, as_of_date) DO UPDATE SET
                  name=EXCLUDED.name, price=EXCLUDED.price, price_ts=EXCLUDED.price_ts, volume=EXCLUDED.volume, volume_ts=EXCLUDED.volume_ts,
                  market_cap=EXCLUDED.market_cap, cap_is_calculated=EXCLUDED.cap_is_calculated,
                  market_share=EXCLUDED.market_share, change_1d=EXCLUDED.change_1d, change_1w=EXCLUDED.change_1w,
                  change_1m=EXCLUDED.change_1m, rank_cap=EXCLUDED.rank_cap, rank_price=EXCLUDED.rank_price,
                  rank_volume=EXCLUDED.rank_volume, updated_at=now()""",
                        (sym, today, comp.get(sym, (None,))[0], v["price"], v["ts"], v["volume"], v["vol_ts"], caps[sym],
                         calc_flag[sym], share.get(sym), v["c1d"], v["c1w"], v["c1m"],
                         r_cap.get(sym), r_price.get(sym), r_vol.get(sym)))
        cur.execute("""UPDATE processing_batches SET records_ok=%s, records_bad=%s, status='done', updated_at=now()
                       WHERE batch_id=%s""", (len(clean), len(result["rejected"]), msg["batch_id"]))
        set_status(conn, path, "done")
    conn.commit()  # ack only after this commit succeeds
    return {"ok": len(clean), "rejected": len(result["rejected"]), "duplicates": result["duplicates"],
            "symbols": sorted({r["symbol"] for r in clean})}


def make_callback(conn_holder: dict, red: redis.Redis):
    def on_message(ch, method, props, body):
        msg = json.loads(body)
        batch_id = msg["batch_id"]
        start = time.time()
        try:
            conn = live_conn(conn_holder)
            with conn.cursor() as cur:
                cur.execute("""INSERT INTO processing_batches (batch_id, file_path, attempts, status)
                               VALUES (%s,%s,1,'processing')
                               ON CONFLICT (batch_id) DO UPDATE SET attempts=processing_batches.attempts+1,
                                 status='processing', updated_at=now() RETURNING attempts""",
                            (batch_id, msg["file_path"]))
                attempts = cur.fetchone()[0]
                set_status(conn, msg["file_path"], "processing")
            conn.commit()
            stats = process_batch(conn, msg, red)
            M_BATCHES.labels("ok").inc()
            M_RECORDS.labels("ok").inc(stats["ok"])
            M_RECORDS.labels("rejected").inc(stats["rejected"])
            M_RECORDS.labels("duplicate").inc(stats["duplicates"])
            M_LATENCY.observe(time.time() - start)
            try:
                red.publish(config.REDIS_CHANNEL, json.dumps({
                    "type": "batch_processed", "batch_id": batch_id, "source": msg["source"],
                    "records": stats["ok"], "rejected": stats["rejected"], "symbols": stats["symbols"],
                    "at": datetime.now(timezone.utc).isoformat()}))
            except redis.RedisError as exc:  # the data is already committed; do not reprocess because of Redis
                log.warning("redis publish failed for %s: %s", batch_id, exc)
            ch.basic_ack(method.delivery_tag)
            log.info("batch %s done: %s", batch_id, stats)
        except Exception as exc:  # noqa: BLE001
            try:
                conn_holder["conn"].rollback()
            except Exception:  # noqa: BLE001
                conn_holder["conn"] = None
            log.exception("batch %s failed", batch_id)
            M_BATCHES.labels("failed").inc()
            try:
                conn = live_conn(conn_holder)
                with conn.cursor() as cur:
                    cur.execute("SELECT attempts FROM processing_batches WHERE batch_id=%s", (batch_id,))
                    row = cur.fetchone()
                    attempts = row[0] if row else 1
                    final = attempts >= config.MAX_ATTEMPTS
                    cur.execute("""UPDATE processing_batches SET failure_details=%s, status=%s, updated_at=now()
                                   WHERE batch_id=%s""", (str(exc)[:1000], "dead" if final else "retry", batch_id))
                    if final:
                        set_status(conn, msg["file_path"], "failed")
                conn.commit()
            except Exception:  # noqa: BLE001
                conn_holder["conn"] = None
                final = False
            if final:
                ch.basic_nack(method.delivery_tag, requeue=False)  # -> dead-letter queue
                M_BATCHES.labels("dead_lettered").inc()
            else:
                time.sleep(2)
                ch.basic_nack(method.delivery_tag, requeue=True)    # redeliver
    return on_message


def main():
    start_http_server(int(os.environ.get("METRICS_PORT", "8000")))
    M_UP.set(1)
    red = redis.Redis.from_url(config.REDIS_URL)
    conn_holder = {"conn": connect()}
    ensure_schema(conn_holder["conn"])
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))  # PID 1 ignores SIGTERM unless a handler is installed
    backoff = 1
    while True:
        try:
            mq = pika.BlockingConnection(pika.URLParameters(config.RABBITMQ_URL))
            ch = mq.channel()
            ch.exchange_declare(config.DLX_NAME, exchange_type="direct", durable=True)
            ch.queue_declare(config.DLQ_NAME, durable=True)
            ch.queue_bind(config.DLQ_NAME, config.DLX_NAME, routing_key=config.QUEUE_NAME)
            ch.queue_declare(config.QUEUE_NAME, durable=True, arguments={
                "x-dead-letter-exchange": config.DLX_NAME, "x-dead-letter-routing-key": config.QUEUE_NAME})
            ch.basic_qos(prefetch_count=1)
            ch.basic_consume(config.QUEUE_NAME, make_callback(conn_holder, red), auto_ack=False)
            backoff = 1
            log.info("worker %s consuming", WORKER_ID)
            ch.start_consuming()
        except pika.exceptions.AMQPError as exc:  # connection lost, channel closed, broker restart, ...
            log.warning("RabbitMQ problem (%s); reconnecting in %.0fs", type(exc).__name__, backoff)
            time.sleep(backoff)
            backoff = min(backoff * 2, 30)



if __name__ == "__main__":
    main()
