"""Backend-only access to market-data extras that are not part of the batch pipeline: index proxies, market news
and the market-open flag. The browser never calls a provider and never sees a key. Every call goes through a Redis
cache (so many dashboards cost one provider call per TTL) with a longer-lived stale copy that is served, clearly
marked as stale, when the provider is down or rate limited."""
from __future__ import annotations

import json
import logging
import os
import time
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import redis
import requests

from common import config
from common.transform import clean_text, clean_url

log = logging.getLogger("providers")
FH_BASE = os.environ.get("FINNHUB_BASE_URL", "https://finnhub.io/api/v1")
INDEX_PROXIES = {"SPY": "S&P 500 (SPDR ETF)", "QQQ": "Nasdaq-100 (Invesco ETF)", "DIA": "Dow Jones (SPDR ETF)"}
TTL = {"indices": 120, "news": 600, "status": 60}
STALE_TTL = 24 * 3600

_redis: redis.Redis | None = None


def _r() -> redis.Redis:
    global _redis
    if _redis is None:
        _redis = redis.Redis.from_url(config.REDIS_URL, socket_timeout=2, socket_connect_timeout=2)
    return _redis


def _scrub(text: str) -> str:
    return text.replace(config.FINNHUB_KEY, "***") if config.FINNHUB_KEY else text


def finnhub_get(path: str, params: dict | None = None):
    """GET a Finnhub endpoint. Raises RuntimeError with a key-free message on any failure."""
    if not config.FINNHUB_KEY:
        raise RuntimeError("FINNHUB_API_KEY is not configured")
    for attempt in range(2):
        try:
            r = requests.get(FH_BASE + path, params=params or {}, headers={"X-Finnhub-Token": config.FINNHUB_KEY},
                             timeout=(4, 10))
        except requests.RequestException as exc:
            raise RuntimeError(f"Finnhub unreachable ({type(exc).__name__})") from None
        if r.status_code == 429 and attempt == 0:
            time.sleep(min(float(r.headers.get("Retry-After", 2) or 2), 5))
            continue
        if r.status_code in (401, 403):
            raise RuntimeError(f"Finnhub refused the request (HTTP {r.status_code}); check the API key and plan")
        if r.status_code == 429:
            raise RuntimeError("Finnhub rate limit reached")
        try:
            r.raise_for_status()
            return r.json()
        except (requests.RequestException, ValueError):
            raise RuntimeError(_scrub(f"Finnhub error (HTTP {r.status_code})")) from None
    raise RuntimeError("Finnhub error")


def cached(name: str, key: str, ttl: int, loader):
    """Return (value, meta). meta = {"fetched_at", "stale", "error"}. Fresh cache -> no provider call."""
    ck, sk = f"sp:{name}:{key}", f"sp:{name}:{key}:stale"
    try:
        hit = _r().get(ck)
        if hit:
            return json.loads(hit)
    except (redis.RedisError, ValueError):
        pass
    now = datetime.now(timezone.utc).isoformat()
    try:
        value = loader()
        out = {"value": value, "fetched_at": now, "stale": False, "error": None}
        try:
            _r().setex(ck, ttl, json.dumps(out))
            _r().setex(sk, STALE_TTL, json.dumps(out))
        except redis.RedisError:
            pass
        return out
    except Exception as exc:  # noqa: BLE001 - any provider problem becomes a clearly labelled stale/empty result
        log.warning("%s/%s unavailable: %s", name, key, exc)
        try:
            old = _r().get(sk)
            if old:
                out = json.loads(old)
                out.update(stale=True, error=str(exc)[:160])
                return out
        except (redis.RedisError, ValueError):
            pass
        return {"value": None, "fetched_at": None, "stale": False, "error": str(exc)[:160]}


def _load_indices():
    out = []
    for sym, label in INDEX_PROXIES.items():
        q = finnhub_get("/quote", {"symbol": sym})
        if not q or not q.get("c"):
            continue
        out.append({"symbol": sym, "name": label, "price": q.get("c"), "change_abs": q.get("d"),
                    "change_pct": q.get("dp"), "prev_close": q.get("pc"),
                    "as_of": datetime.fromtimestamp(q["t"], tz=timezone.utc).isoformat() if q.get("t") else None})
    if not out:
        raise RuntimeError("no index quotes returned")
    return out


def indices():
    res = cached("indices", "all", TTL["indices"], _load_indices)
    return {"items": res["value"] or [], "fetched_at": res["fetched_at"], "stale": res["stale"], "error": res["error"],
            "note": "Index levels are not on free plans; these are the index-tracking ETFs SPY, QQQ and DIA."}


def _news_item(x: dict) -> dict | None:
    url, head = clean_url(x.get("url"), 600), clean_text(x.get("headline"), 220)
    if not url or not head:
        return None
    ts = x.get("datetime")
    return {"headline": head, "source": clean_text(x.get("source"), 60), "url": url,
            "summary": clean_text(x.get("summary"), 280), "image": clean_url(x.get("image"), 600),
            "published_at": datetime.fromtimestamp(ts, tz=timezone.utc).isoformat() if isinstance(ts, (int, float)) and ts > 0 else None}


def news(symbol: str | None, limit: int = 12):
    def load():
        if symbol:
            today = datetime.now(timezone.utc).date()
            raw = finnhub_get("/company-news", {"symbol": symbol, "from": (today - timedelta(days=7)).isoformat(),
                                                "to": today.isoformat()})
        else:
            raw = finnhub_get("/news", {"category": "general"})
        items = [i for i in (_news_item(x) for x in (raw if isinstance(raw, list) else [])) if i]
        items.sort(key=lambda i: i["published_at"] or "", reverse=True)
        return items[:30]
    res = cached("news", symbol or "general", TTL["news"], load)
    return {"items": (res["value"] or [])[:limit], "fetched_at": res["fetched_at"], "stale": res["stale"], "error": res["error"]}


def estimate_us_market_open(now: datetime | None = None) -> bool:
    """Fallback only: weekdays 09:30-16:00 New York time. It knows no holidays, so it is labelled 'estimated'."""
    t = (now or datetime.now(timezone.utc)).astimezone(ZoneInfo("America/New_York"))
    return t.weekday() < 5 and (9, 30) <= (t.hour, t.minute) < (16, 0)


def market_status():
    res = cached("status", "us", TTL["status"], lambda: finnhub_get("/stock/market-status", {"exchange": "US"}))
    v = res["value"]
    if isinstance(v, dict) and "isOpen" in v:
        return {"open": bool(v["isOpen"]), "session": v.get("session") or None, "holiday": v.get("holiday") or None,
                "source": "finnhub", "estimated": False, "fetched_at": res["fetched_at"]}
    return {"open": estimate_us_market_open(), "session": None, "holiday": None, "source": "clock",
            "estimated": True, "fetched_at": None}
