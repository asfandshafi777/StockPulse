"""FastAPI: REST for history/rankings/market, Redis Pub/Sub subscriber, WebSocket push to dashboards.

Dashboards load history through REST and then receive updates only by push: when a worker announces a
processed batch on Redis, this service reads the fresh analytics once and pushes them to every client."""
import asyncio
import json
import logging
import threading
import time
from datetime import date, timedelta
from contextlib import asynccontextmanager, contextmanager

import psycopg2
import psycopg2.extras
import psycopg2.pool
import redis.asyncio as aioredis
from fastapi import FastAPI, HTTPException, Path, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from prometheus_client import Counter, Gauge, make_asgi_app

from common import config
from common.db import connect
from common.schema import ensure_schema
import analytics
import providers

log = logging.getLogger("api")
logging.basicConfig(level=logging.INFO)
WS_CLIENTS = Gauge("api_websocket_clients", "Connected dashboard WebSocket clients")
DB_ERRORS = Counter("api_db_errors_total", "Requests that failed because PostgreSQL was unavailable")
LISTENER_UP = Gauge("api_redis_listener_up", "1 while subscribed to the Redis updates channel")
SYMBOL = Path(..., pattern=r"^[A-Za-z0-9.\-]{1,12}$", description="Ticker symbol, e.g. AAPL")


class Hub:
    def __init__(self):
        self.clients: set[WebSocket] = set()

    async def add(self, ws: WebSocket):
        await ws.accept()
        self.clients.add(ws)
        WS_CLIENTS.set(len(self.clients))

    def remove(self, ws: WebSocket):
        self.clients.discard(ws)
        WS_CLIENTS.set(len(self.clients))

    async def broadcast(self, text: str):
        dead = []
        for ws in list(self.clients):
            try:
                await ws.send_text(text)
            except Exception:  # noqa: BLE001
                dead.append(ws)
        for ws in dead:
            self.remove(ws)


hub = Hub()


async def redis_listener():
    while True:
        try:
            r = aioredis.from_url(config.REDIS_URL)
            pubsub = r.pubsub()
            await pubsub.subscribe(config.REDIS_CHANNEL)
            LISTENER_UP.set(1)
            log.info("subscribed to %s", config.REDIS_CHANNEL)
            loop = asyncio.get_running_loop()
            async for m in pubsub.listen():
                if m["type"] == "message":
                    data = m["data"].decode() if isinstance(m["data"], bytes) else m["data"]
                    _cache.clear()   # new data was committed: drop the short-lived read cache
                    try:  # attach the fresh analytics so browsers never need to poll or re-query
                        event = json.loads(data)
                        event["snapshot"] = await loop.run_in_executor(None, build_snapshot)
                        loop.run_in_executor(None, warm_caches)   # pre-compute trend/performance for the next visitor
                        data = json.dumps(event, default=str)
                    except Exception as exc:  # noqa: BLE001 - still forward the bare event
                        log.warning("could not build snapshot: %s", exc)
                    await hub.broadcast(data)
        except Exception as exc:  # noqa: BLE001
            LISTENER_UP.set(0)
            log.warning("redis listener error: %s; retrying", exc)
            await asyncio.sleep(3)


@asynccontextmanager
async def lifespan(app: FastAPI):
    def bootstrap():  # make sure the tables exist even if the PostgreSQL volume predates init.sql
        conn = connect()
        try:
            ensure_schema(conn)
        finally:
            conn.close()
    try:
        await asyncio.get_running_loop().run_in_executor(None, bootstrap)
    except Exception as exc:  # noqa: BLE001 - the API still starts; /api/health reports database problems
        log.warning("schema bootstrap skipped: %s", exc)
    task = asyncio.create_task(redis_listener())
    yield
    task.cancel()


app = FastAPI(title="StockPulse API", version="2.1.0", lifespan=lifespan)
# The dashboard calls the API through Nginx on the same origin, so CORS only matters for other front-ends.
app.add_middleware(CORSMiddleware, allow_origins=config.CORS_ORIGINS, allow_methods=["GET"], allow_headers=["*"])
app.add_middleware(GZipMiddleware, minimum_size=800)
app.mount("/metrics", make_asgi_app())

_pool: psycopg2.pool.ThreadedConnectionPool | None = None
_pool_lock = threading.Lock()


def get_pool() -> psycopg2.pool.ThreadedConnectionPool:
    global _pool
    with _pool_lock:
        if _pool is None:
            _pool = psycopg2.pool.ThreadedConnectionPool(1, 8, **config.POSTGRES_PARAMS)
        return _pool


@contextmanager
def db_conn():
    """Borrow a pooled read-only connection; broken connections are discarded, not returned."""
    pool = get_pool()
    conn = None
    for _ in range(3):  # a connection that died while idle (e.g. PostgreSQL restarted) is replaced, not served
        candidate = pool.getconn()
        try:
            candidate.autocommit = True
            with candidate.cursor() as cur:
                cur.execute("SELECT 1")
            conn = candidate
            break
        except psycopg2.Error:
            pool.putconn(candidate, close=True)
    if conn is None:
        raise psycopg2.OperationalError("no usable database connection")
    ok = True
    try:
        yield conn
    except psycopg2.Error:
        ok = False
        raise
    finally:
        pool.putconn(conn, close=not ok or bool(conn.closed))


@app.exception_handler(psycopg2.Error)
async def db_error_handler(request: Request, exc: psycopg2.Error):
    DB_ERRORS.inc()
    log.error("database error on %s: %s", request.url.path, str(exc).strip().splitlines()[0][:200])
    return JSONResponse(status_code=503, content={"detail": "Database temporarily unavailable. Try again shortly."})


@app.exception_handler(Exception)
async def unexpected_error_handler(request: Request, exc: Exception):
    log.exception("unhandled error on %s", request.url.path)
    return JSONResponse(status_code=500, content={"detail": "Internal server error."})


def query(sql: str, params: tuple = ()):
    with db_conn() as conn, conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        cur.execute(sql, params)
        rows = cur.fetchall()
    return json.loads(json.dumps(rows, default=str))


SECTORS = {  # fallback when the data source gives no sector (stable reference data)
    "AAPL": "Technology", "MSFT": "Technology", "NVDA": "Technology", "GOOGL": "Communication Services",
    "META": "Communication Services", "AMZN": "Consumer Discretionary", "TSLA": "Consumer Discretionary",
    "JPM": "Financials", "V": "Financials", "WMT": "Consumer Staples", "XOM": "Energy", "JNJ": "Health Care",
}

LATEST = """SELECT DISTINCT ON (symbol) * FROM market_analytics ORDER BY symbol, as_of_date DESC"""

ENRICHED = f"""
SELECT t.*, c.sector, c.logo_url, c.country, c.currency,
  COALESCE((SELECT s.source FROM stock_records s WHERE s.symbol = t.symbol AND s.source <> 'csv'
              ORDER BY s.ts DESC, s.ingested_at DESC LIMIT 1),
           (SELECT s.source FROM stock_records s WHERE s.symbol = t.symbol
              ORDER BY s.ts DESC, s.ingested_at DESC LIMIT 1)) AS source,   -- newest real-provider row, else the newest CSV row
  CASE WHEN t.change_1d IS NULL THEN NULL
       ELSE round(t.price - t.price / (1 + t.change_1d / 100), 4) END AS change_abs
FROM ({LATEST}) t
LEFT JOIN (SELECT symbol, max(sector) AS sector, max(logo_url) AS logo_url, max(country) AS country,
                  max(currency) AS currency FROM companies GROUP BY symbol) c USING (symbol)
"""

# Sample-CSV rows are shown only for symbols that have no API data (they demonstrate cleaning, not real prices).
VISIBLE = """(s.source <> 'csv' OR NOT EXISTS
               (SELECT 1 FROM stock_records a WHERE a.symbol = s.symbol AND a.source <> 'csv'))"""

# One point per calendar day (UTC). If a provider's end-of-day bar and another provider's intraday quote exist for
# the same day, the final end-of-day bar wins (quotes of the same day would otherwise draw two points on one date).
def daily_sql(window_days: int | None = None) -> str:
    """The one-point-per-day relation. `window_days` bounds how far back it looks, so the cost of sparklines,
    trend and performance stays flat as years of 5-minute quotes pile up (matches idx_stock_daily in init.sql)."""
    bound = f"AND s.ts >= now() - make_interval(days => {int(window_days)})" if window_days else ""
    return f"""(SELECT DISTINCT ON (s.symbol, (s.ts AT TIME ZONE 'UTC')::date) s.*
                FROM stock_records s WHERE {VISIBLE} {bound}
                ORDER BY s.symbol, (s.ts AT TIME ZONE 'UTC')::date, (s.source = 'finnhub'), s.ts DESC)"""


DAILY = daily_sql()

SPARK_SQL = f"""
SELECT symbol, array_agg(close ORDER BY ts) AS closes FROM (
  SELECT s.symbol, s.close, s.ts, row_number() OVER (PARTITION BY s.symbol ORDER BY s.ts DESC) rn
  FROM {daily_sql(75)} s
) x WHERE rn <= %s GROUP BY symbol
"""


_cache: dict = {}
# Data only changes when a worker commits a batch, and that event clears this cache (see redis_listener), so a long
# TTL is safe. v2.0 used 5 s, which re-ran the sparkline query every 5 seconds while anyone had the dashboard open.
CACHE_SECONDS = 300
_cache_lock = threading.Lock()


def cached_call(key: str, fn, ttl: float = CACHE_SECONDS):
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    value = fn()
    with _cache_lock:
        _cache[key] = (time.time(), value)
    return value


def enriched_base():
    """Latest analytics + sparklines, cached for a few seconds: one dashboard load asks for it several times."""
    def load():
        rows = query(f"SELECT * FROM ({ENRICHED}) e")
        sparks = {r["symbol"]: [float(v) for v in r["closes"]] for r in query(SPARK_SQL, (40,))}
        for r in rows:
            r["spark"] = sparks.get(r["symbol"], [])
        return rows
    return [dict(r) for r in cached_call("base", load)]


def enriched_rows(search: str | None = None):
    rows = enriched_base()
    out = []
    for r in rows:
        r["sector"] = r.get("sector") or SECTORS.get(r["symbol"], "Other")
        if search:
            s = search.lower()
            if s not in r["symbol"].lower() and s not in (r.get("name") or "").lower():
                continue
        out.append(r)
    return out


def num(v):
    try:
        return float(v) if v is not None else None
    except (TypeError, ValueError):
        return None


@app.get("/api/health")
def health():
    """Liveness + readiness: 200 only when PostgreSQL answers; reports whether the Redis push channel is up."""
    query("SELECT 1")
    return {"status": "ok", "push_channel": bool(LISTENER_UP._value.get())}


@app.get("/api/companies")
def companies(search: str | None = Query(None, max_length=40),
              sort: str = Query("rank_cap", pattern="^(rank_cap|rank_price|rank_volume|symbol|change_1d|price|volume)$"),
              order: str = Query("asc", pattern="^(asc|desc)$")):
    rows = enriched_rows(search)

    def key(r):
        v = r.get(sort)
        if sort == "symbol":
            return (False, r["symbol"])
        v = num(v)
        return (v is None, v if v is not None else 0)  # missing values always last
    rows.sort(key=key, reverse=(order == "desc"))
    if order == "desc":  # keep missing values last when descending too
        rows.sort(key=lambda r: key(r)[0])
    return rows


@app.get("/api/dashboard/summary")
def summary():
    rows = enriched_rows()
    rec = cached_call("rec", lambda: query("SELECT count(*) AS n, max(ts) AS latest_ts FROM stock_records")[0])
    changes = [num(r["change_1d"]) for r in rows if num(r["change_1d"]) is not None]
    adv = sum(1 for c in changes if c > 0)
    dec = sum(1 for c in changes if c < 0)
    avg = sum(changes) / len(changes) if changes else None
    sectors: dict[str, list[float]] = {}
    for r in rows:
        if num(r["change_1d"]) is not None:
            sectors.setdefault(r["sector"], []).append(num(r["change_1d"]))
    sector_avg = {s: sum(v) / len(v) for s, v in sectors.items()}
    top = max(sector_avg.items(), key=lambda kv: kv[1]) if sector_avg else None
    if avg is None:
        sentiment = None
    elif avg > 0.1 and adv > dec:
        sentiment = "Bullish"
    elif avg < -0.1 and dec > adv:
        sentiment = "Bearish"
    else:
        sentiment = "Neutral"
    caps = [num(r["market_cap"]) for r in rows if num(r["market_cap"])]
    vols = [num(r["volume"]) for r in rows if num(r["volume"]) is not None]
    return {
        "companies": len(rows), "records": int(rec["n"]), "as_of": rec["latest_ts"],
        "market_cap_count": len(caps), "combined_market_cap": sum(caps) if caps else None,
        "market_index": avg, "volume": sum(vols) if vols else None,
        "top_sector": ({"name": top[0], "avg_change": top[1]} if top else None),
        "sector_performance": [{"sector": s, "avg_change": v, "count": len(sectors[s])}
                               for s, v in sorted(sector_avg.items(), key=lambda kv: -kv[1])],
        "sentiment": sentiment, "advancing": adv, "declining": dec,
        "updated_at": max((r["updated_at"] for r in rows), default=None),
    }


def warm_caches():
    try:
        trend_payload(90)
        performance_payload()
    except Exception as exc:  # noqa: BLE001 - warming is an optimisation only
        log.warning("cache warm-up skipped: %s", exc)


def build_snapshot():
    return json.loads(json.dumps({"companies": enriched_rows(), "summary": summary()}, default=str))


@app.get("/api/market/overview")
def overview():
    return summary()


@app.get("/api/market/movers")
def movers(limit: int = Query(5, ge=1, le=20)):
    rows = [r for r in enriched_rows() if num(r["change_1d"]) is not None]
    rows.sort(key=lambda r: num(r["change_1d"]), reverse=True)
    pick = lambda r: {k: r[k] for k in ("symbol", "name", "price", "change_1d", "change_abs", "sector")}  # noqa: E731
    act = [r for r in enriched_rows() if num(r["volume"]) is not None]
    act.sort(key=lambda r: num(r["volume"]), reverse=True)
    pick_v = lambda r: {**pick(r), "volume": r["volume"], "volume_ts": r.get("volume_ts")}  # noqa: E731
    return {"gainers": [pick(r) for r in rows[:limit]], "losers": [pick(r) for r in rows[::-1][:limit]],
            "active": [pick_v(r) for r in act[:limit]]}


@app.get("/api/market/share")
def share():
    return query(f"SELECT symbol,name,market_cap,market_share,cap_is_calculated FROM ({LATEST}) t "
                 f"WHERE market_share IS NOT NULL ORDER BY market_share DESC")


def _daily_series(days: int) -> dict[str, list[tuple[date, float]]]:
    """Stored closes, one per symbol per UTC day, for the last `days` days."""
    rows = query(f"""SELECT s.symbol, (s.ts AT TIME ZONE 'UTC')::date AS d, s.close FROM {daily_sql(days)} s ORDER BY 1, 2""")
    out: dict[str, list[tuple[date, float]]] = {}
    for r in rows:
        out.setdefault(r["symbol"], []).append((date.fromisoformat(r["d"]), float(r["close"])))
    return out


def trend_payload(days: int):
    return cached_call(f"trend:{days}", lambda: {**analytics.rebased_trend(_daily_series(days)), "days": days,
                                                  "method": "equal-weighted average of each company's % change since the first day shown"})


def performance_payload():
    def load():
        series = _daily_series(400)
        names = {r["symbol"]: r for r in enriched_rows()}
        rows = []
        for sym, pts in series.items():
            if sym not in names:
                continue
            rows.append({"symbol": sym, "name": names[sym].get("name"), "sector": names[sym]["sector"],
                         "price": names[sym].get("price"), "first_day": pts[0][0].isoformat(), "last_day": pts[-1][0].isoformat(),
                         "returns": analytics.period_returns(pts), "volatility": analytics.volatility(pts)})
        rows.sort(key=lambda r: r["symbol"])
        return rows
    return cached_call("performance", load)


@app.get("/api/market/trend")
def market_trend(days: int = Query(90, ge=7, le=730)):
    """Equal-weighted performance line of all tracked companies (rebased to 0%), built from stored closes only."""
    return trend_payload(days)


@app.get("/api/market/performance")
def market_performance():
    """1W / 1M / 3M / 6M / YTD / 1Y return per company from stored daily closes. A period is null when the stored
    history does not reach back far enough; nothing is estimated."""
    return {"items": performance_payload()}


@app.get("/api/dashboard/bundle")
def dashboard_bundle():
    """Everything the dashboard needs in ONE request (it used to take five): KPIs, movers, market share, trend."""
    return {"summary": summary(), "movers": movers(5), "share": share(), "trend": trend_payload(90)}


@app.get("/api/stocks/{symbol}")
def stock_detail(symbol: str = SYMBOL):
    sym = symbol.strip().upper()
    rows = [r for r in enriched_rows() if r["symbol"] == sym]
    if not rows:
        raise HTTPException(404, f"Unknown symbol {sym}")
    latest = query(f"""SELECT s.ts, s.source, s.open, s.high, s.low, s.close, s.prev_close, s.volume, s.flagged
                       FROM stock_records s WHERE s.symbol=%s AND {VISIBLE}
                       ORDER BY s.ts DESC, s.ingested_at DESC LIMIT 1""", (sym,))
    rng = query(f"""SELECT min(s.low) AS low_all, max(s.high) AS high_all, count(*) AS points,
                           min(s.ts) AS first_ts, max(s.ts) AS last_ts
                    FROM stock_records s WHERE s.symbol=%s AND {VISIBLE}""", (sym,))
    prof = query("""SELECT max(website) AS website, max(ipo_date) AS ipo_date, max(description) AS description,
                           max(exchange) FILTER (WHERE exchange <> 'UNKNOWN') AS exchange,
                           max(shares_outstanding) AS shares_outstanding
                    FROM companies WHERE symbol=%s""", (sym,))
    return {**rows[0], **{k: v for k, v in prof[0].items() if v is not None},
            "latest": latest[0] if latest else None, "range": rng[0]}


@app.get("/api/stocks/{symbol}/history")
def history(symbol: str = SYMBOL, days: int = Query(90, ge=1, le=3650),
            start: date | None = Query(None, alias="from"), end: date | None = Query(None, alias="to")):
    """Stored price points for the last `days` days. Only what is really stored is returned: a short range may
    have fewer points than expected (free API tiers provide about 100 trading days of history)."""
    sym = symbol.strip().upper()
    # one cache entry per (symbol, window); the same Redis event that refreshes everything else clears it
    return cached_call(f"hist:{sym}:{days}:{start}:{end}", lambda: _history(sym, days, start, end))


def _history(sym: str, days: int, start, end):
    known = query("SELECT 1 FROM stock_records WHERE symbol=%s LIMIT 1", (sym,))
    if not known:
        raise HTTPException(404, f"No data for {sym}")
    if start or end:   # explicit date window (inclusive); `days` is ignored then
        return query(f"""SELECT s.ts, s.source, s.open, s.high, s.low, s.close, s.volume FROM {DAILY} s
                         WHERE s.symbol=%s AND s.ts >= %s AND s.ts < %s ORDER BY s.ts""",
                     (sym, start or date(1970, 1, 1), (end or date(2999, 1, 1)) + timedelta(days=1)))
    return query(f"""SELECT s.ts, s.source, s.open, s.high, s.low, s.close, s.volume FROM {DAILY} s
                     WHERE s.symbol=%s AND s.ts >= now() - make_interval(days => %s)
                     ORDER BY s.ts""", (sym, days))


@app.get("/api/meta")
def meta():
    """Non-secret runtime facts the dashboard shows honestly (poll interval, which providers are configured)."""
    return {"version": app.version, "ingest_interval_min": config.INGEST_INTERVAL_MIN, "watchlist": config.WATCHLIST,
            "providers": {"finnhub": bool(config.FINNHUB_KEY), "massive": bool(config.MASSIVE_KEY), "csv": True},
            "history_days": config.MASSIVE_HISTORY_DAYS, "site": config.SITE}


@app.get("/api/market/indices")
def market_indices():
    return providers.indices()


@app.get("/api/market/status")
def market_status():
    return providers.market_status()


@app.get("/api/news")
def market_news(limit: int = Query(10, ge=1, le=30)):
    return providers.news(None, limit)


@app.get("/api/stocks/{symbol}/news")
def stock_news(symbol: str = SYMBOL, limit: int = Query(8, ge=1, le=30)):
    sym = symbol.strip().upper()
    if not query("SELECT 1 FROM stock_records WHERE symbol=%s LIMIT 1", (sym,)):
        raise HTTPException(404, f"Unknown symbol {sym}")   # never forward arbitrary symbols to a provider
    return providers.news(sym, limit)


@app.get("/api/pipeline/status")
def pipeline_status():
    files = query("SELECT status, count(*) AS n FROM staging_files GROUP BY status")
    recent = query("SELECT batch_id, status, attempts, records_ok, records_bad, failure_details, updated_at "
                   "FROM processing_batches ORDER BY updated_at DESC LIMIT 10")
    last = query("SELECT max(created_at) AS last_staged_at FROM staging_files")[0]
    sources = query("""SELECT source, count(*) AS records, max(ts) AS newest_price_time, max(ingested_at) AS last_ingested
                       FROM stock_records GROUP BY source ORDER BY source""")
    return {"staging": files, "recent_batches": recent, "last_staged_at": last["last_staged_at"], "sources": sources}


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    await hub.add(ws)
    try:
        while True:
            await ws.receive_text()  # keep-alive; dashboards never poll, they only receive pushes
    except WebSocketDisconnect:
        hub.remove(ws)
