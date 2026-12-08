"""Turn raw provider payloads (as saved unchanged by the ingestor) into flat raw records.

Raw batch file layout (written by the ingestor):
  {"source": "massive|finnhub|alphavantage", "fetched_at": iso, "items": [
      {"symbol": "AAPL", "kind": "quote|overview|daily|profile"  # massive: daily (aggregate bars) + overview (ticker details), "payload": <provider JSON>}]}
CSV batches are plain CSV files copied unchanged.
"""
from __future__ import annotations

import csv
import io
import json
from datetime import datetime, timezone
from decimal import Decimal

from .transform import to_decimal


def _g(d: dict, key: str):
    return d.get(key) if isinstance(d, dict) else None


def parse_alphavantage(batch: dict) -> list[dict]:
    meta: dict[str, dict] = {}
    records: list[dict] = []
    for item in batch.get("items", []):
        sym, kind, p = item.get("symbol"), item.get("kind"), item.get("payload") or {}
        if kind == "overview":
            meta[sym] = {"name": _g(p, "Name"), "exchange": _g(p, "Exchange"),
                         "market_cap": _g(p, "MarketCapitalization"), "sector": (_g(p, "Sector") or "").title() or None,
                         "shares_outstanding": _g(p, "SharesOutstanding")}
        elif kind == "quote":
            q = _g(p, "Global Quote") or {}
            if not q:
                continue
            records.append({"symbol": q.get("01. symbol") or sym, "timestamp": q.get("07. latest trading day"),
                            "open": q.get("02. open"), "high": q.get("03. high"), "low": q.get("04. low"),
                            "close": q.get("05. price"), "volume": q.get("06. volume"),
                            "prev_close": q.get("08. previous close")})
        elif kind == "daily":
            series = _g(p, "Time Series (Daily)") or {}
            for day, v in series.items():
                records.append({"symbol": sym, "timestamp": day, "open": v.get("1. open"),
                                "high": v.get("2. high"), "low": v.get("3. low"),
                                "close": v.get("4. close"), "volume": v.get("5. volume")})
    for r in records:
        m = meta.get(r["symbol"])
        if m:
            r.update({k: v for k, v in m.items() if v not in (None, "None", "")})
    return records


def _ms_to_date(ms) -> str | None:
    try:
        return datetime.fromtimestamp(int(ms) / 1000, tz=timezone.utc).strftime("%Y-%m-%d")
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def parse_massive(batch: dict) -> list[dict]:
    """Massive (formerly Polygon.io) REST payloads: /v2/aggs/.../range/1/day (daily bars) and
    /v3/reference/tickers/{ticker} (company details)."""
    meta: dict[str, dict] = {}
    records: list[dict] = []
    for item in batch.get("items", []):
        sym, kind, p = item.get("symbol"), item.get("kind"), item.get("payload") or {}
        if kind == "overview":
            res = _g(p, "results") or {}
            meta[sym] = {"name": _g(res, "name"), "exchange": _g(res, "primary_exchange"),
                         "market_cap": _g(res, "market_cap"), "description": _g(res, "description"),
                         "website": _g(res, "homepage_url"), "currency": (_g(res, "currency_name") or "").upper() or None,
                         "shares_outstanding": _g(res, "weighted_shares_outstanding") or _g(res, "share_class_shares_outstanding")}
        elif kind == "daily":
            for bar in _g(p, "results") or []:
                day = _ms_to_date(_g(bar, "t"))   # a daily bar's timestamp is the start of its trading day
                if day is None:
                    continue
                records.append({"symbol": sym, "timestamp": day, "open": bar.get("o"), "high": bar.get("h"),
                                "low": bar.get("l"), "close": bar.get("c"), "volume": bar.get("v")})
    for r in records:
        m = meta.get(r["symbol"])
        if m:
            r.update({k: v for k, v in m.items() if v not in (None, "")})
    return records


def parse_finnhub(batch: dict) -> list[dict]:
    meta: dict[str, dict] = {}
    records: list[dict] = []
    for item in batch.get("items", []):
        sym, kind, p = item.get("symbol"), item.get("kind"), item.get("payload") or {}
        if kind == "profile":
            cap = to_decimal(_g(p, "marketCapitalization"))      # reported in millions
            sh = to_decimal(_g(p, "shareOutstanding"))           # reported in millions
            meta[sym] = {"name": _g(p, "name"), "exchange": _g(p, "exchange"), "sector": _g(p, "finnhubIndustry"),
                         "logo_url": _g(p, "logo"), "website": _g(p, "weburl"), "country": _g(p, "country"),
                         "ipo_date": _g(p, "ipo"), "currency": _g(p, "currency"),
                         "market_cap": cap * Decimal(1_000_000) if cap else None,
                         "shares_outstanding": sh * Decimal(1_000_000) if sh else None}
        elif kind == "quote":
            if not p or not p.get("c"):
                continue
            records.append({"symbol": sym, "timestamp": p.get("t"), "open": p.get("o"), "high": p.get("h"),
                            "low": p.get("l"), "close": p.get("c"), "prev_close": p.get("pc"), "volume": None})
    for r in records:
        m = meta.get(r["symbol"])
        if m:
            r.update({k: v for k, v in m.items() if v is not None})
    return records


def parse_csv(text: str) -> list[dict]:
    rows = []
    for row in csv.DictReader(io.StringIO(text)):
        rows.append({k.strip().lower(): v for k, v in row.items() if k})
    return rows


def parse_file(path: str, source: str) -> list[dict]:
    with open(path, "r", encoding="utf-8-sig") as fh:  # utf-8-sig: Excel adds a BOM to CSV files
        text = fh.read()
    if source == "csv":
        return parse_csv(text)
    batch = json.loads(text)
    if source == "alphavantage":      # raw files staged before the switch to Massive can still be replayed
        return parse_alphavantage(batch)
    return parse_massive(batch) if source == "massive" else parse_finnhub(batch)
