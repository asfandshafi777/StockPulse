"""Pure transformation logic: validate, clean, normalise, de-duplicate.

Kept free of I/O so it can be unit-tested without any services.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation

MAX_PRICE = Decimal("1000000000")      # fits NUMERIC(18,4) with room to spare; no listed share costs this much
MAX_VOLUME = 10 ** 13                  # fits BIGINT
MAX_CAP = Decimal("1000000000000000")  # 1e15, fits NUMERIC(24,2)
MAX_ABS_CHANGE = Decimal("100000")     # percent; fits NUMERIC(10,4)

DATE_FORMATS = [
    "%Y-%m-%d", "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M:%SZ",
    "%d/%m/%Y", "%m/%d/%Y", "%d-%m-%Y", "%d %b %Y", "%b %d, %Y", "%Y/%m/%d",
]


def normalise_symbol(sym) -> str | None:
    if sym is None:
        return None
    s = str(sym).strip().upper()
    s = re.sub(r"[^A-Z0-9.\-]", "", s)
    return s or None


def normalise_exchange(value) -> str:
    """Providers name the same exchange differently ("NASDAQ NMS - GLOBAL MARKET", "NEW YORK STOCK EXCHANGE, INC.")."""
    if value is None or str(value).strip() == "" or str(value).strip().lower() in {"none", "n/a", "null"}:
        return "UNKNOWN"
    v = str(value).strip().upper()
    mic = {"XNAS": "NASDAQ", "XNYS": "NYSE", "XASE": "AMEX", "ARCX": "NYSE ARCA", "BATS": "BATS"}  # Massive uses MIC codes
    if v in mic:
        return mic[v]
    if "NASDAQ" in v:
        return "NASDAQ"
    if "NEW YORK STOCK EXCHANGE" in v or v.startswith("NYSE"):
        return "NYSE"
    if "AMEX" in v or "AMERICAN STOCK EXCHANGE" in v:
        return "AMEX"
    return v


def clean_url(value, max_len: int = 300) -> str | None:
    """Only plain http(s) URLs are kept: profile links and logos are rendered by the browser, so anything else
    (javascript:, data:, markup) is dropped here, at the pipeline boundary."""
    if not value:
        return None
    s = str(value).strip()
    if len(s) > max_len or not re.match(r"^https?://[^\s<>\"']+$", s, re.IGNORECASE):
        return None
    return s


def clean_text(value, max_len: int) -> str | None:
    if value is None:
        return None
    s = re.sub(r"\s+", " ", re.sub(r"<[^>]*>", " ", str(value))).strip()
    return s[:max_len] or None


def to_decimal(value) -> Decimal | None:
    """Convert numeric strings (with commas / $) to Decimal; None if missing or invalid."""
    if value is None:
        return None
    if isinstance(value, (int, float, Decimal)):
        try:
            d = Decimal(str(value))
        except InvalidOperation:
            return None
        return d if d.is_finite() else None
    s = str(value).strip().replace(",", "").replace("$", "")
    if s == "" or s.lower() in {"na", "n/a", "nan", "null", "none", "-"}:
        return None
    try:
        d = Decimal(s)
    except InvalidOperation:
        return None
    return d if d.is_finite() else None


def parse_timestamp(value) -> datetime | None:
    """Parse many date formats; return timezone-aware UTC datetime."""
    if value is None:
        return None
    if isinstance(value, str) and re.fullmatch(r"\d{8}", value.strip()):  # 20261113 is a date, not an epoch
        try:
            return datetime.strptime(value.strip(), "%Y%m%d").replace(tzinfo=timezone.utc)
        except ValueError:
            return None
    if isinstance(value, (int, float)) or (isinstance(value, str) and value.strip().isdigit()):
        try:
            secs = int(float(value))
            if secs > 10 ** 11:  # epoch milliseconds
                secs //= 1000
            return datetime.fromtimestamp(secs, tz=timezone.utc)
        except (ValueError, OverflowError, OSError):
            return None
    s = str(value).strip()
    if not s:
        return None
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        return dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        pass
    for fmt in DATE_FORMATS:
        try:
            return datetime.strptime(s, fmt).replace(tzinfo=timezone.utc)
        except ValueError:
            continue
    return None


def clean_record(raw: dict, source: str) -> tuple[dict | None, str | None]:
    """Validate one raw record. Returns (clean_record, None) or (None, rejection_reason)."""
    symbol = normalise_symbol(raw.get("symbol"))
    if not symbol:
        return None, "missing symbol"
    ts = parse_timestamp(raw.get("timestamp"))
    if ts is None:
        return None, "invalid timestamp"
    close = to_decimal(raw.get("close"))
    if close is None:
        return None, "missing or non-numeric close price"
    if close <= 0:
        return None, "non-positive close price"
    if close > MAX_PRICE:
        return None, "implausible close price"

    flags = []
    out = {"symbol": symbol, "source": source, "ts": ts, "close": close,
           "exchange": normalise_exchange(raw.get("exchange")),
           "name": (str(raw.get("name")).strip() if raw.get("name") else None),
           "sector": (str(raw.get("sector")).strip() if raw.get("sector") else None)}

    for f in ("open", "high", "low", "prev_close"):
        v = to_decimal(raw.get(f))
        if v is not None and v <= 0:
            return None, f"non-positive {f}"
        if v is not None and v > MAX_PRICE:
            return None, f"implausible {f}"
        if v is None:
            flags.append(f"missing {f}")
        out[f] = v

    vol = to_decimal(raw.get("volume"))
    if vol is not None and vol < 0:
        return None, "negative volume"
    if vol is not None and vol > MAX_VOLUME:
        return None, "implausible volume"
    if raw.get("volume") not in (None, "") and vol is None:
        return None, "non-numeric volume"
    if vol is None:
        flags.append("missing volume")
    out["volume"] = int(vol) if vol is not None else None

    if out["high"] is not None and out["low"] is not None and out["high"] < out["low"]:
        out["high"], out["low"] = out["low"], out["high"]
        flags.append("high/low swapped")

    cap = to_decimal(raw.get("market_cap"))
    shares = to_decimal(raw.get("shares_outstanding"))
    if cap is not None and not (0 < cap <= MAX_CAP):
        flags.append("market cap ignored (out of range)")
        cap = None
    if shares is not None and not (0 < shares <= MAX_CAP):
        flags.append("shares outstanding ignored (out of range)")
        shares = None
    out["market_cap"], out["shares_outstanding"] = cap, shares
    out["logo_url"] = clean_url(raw.get("logo_url"))
    out["website"] = clean_url(raw.get("website"))
    out["country"] = clean_text(raw.get("country"), 60)
    out["ipo_date"] = clean_text(raw.get("ipo_date"), 20)
    out["currency"] = clean_text(raw.get("currency"), 12)
    out["description"] = clean_text(raw.get("description"), 1200)
    out["flagged"] = "; ".join(flags) if flags else None
    return out, None


def dedupe(records: list[dict]) -> tuple[list[dict], int]:
    """Drop duplicates on (symbol, source, ts); the last occurrence wins."""
    seen: dict[tuple, dict] = {}
    for r in records:
        seen[(r["symbol"], r["source"], r["ts"])] = r
    return list(seen.values()), len(records) - len(seen)


def transform_batch(raw_records: list[dict], source: str) -> dict:
    clean, rejected = [], []
    for raw in raw_records:
        rec, reason = clean_record(raw, source)
        if rec is None:
            rejected.append({"record": raw, "reason": reason})
        else:
            clean.append(rec)
    clean, dupes = dedupe(clean)
    return {"clean": clean, "rejected": rejected, "duplicates": dupes}


def pct_change(new: Decimal | None, old: Decimal | None) -> Decimal | None:
    if new is None or old is None or old == 0:
        return None
    change = ((new - old) / old * 100).quantize(Decimal("0.0001"))
    return change if abs(change) <= MAX_ABS_CHANGE else None  # a base this wrong must not break the DB write


def compute_market_share(caps: dict[str, Decimal]) -> dict[str, Decimal]:
    """Market Share (%) = cap / combined cap of the selected watchlist * 100."""
    total = sum((c for c in caps.values() if c), Decimal(0))
    if total <= 0:
        return {}
    return {s: (c / total * 100).quantize(Decimal("0.0001")) for s, c in caps.items() if c}


def rank(values: dict[str, Decimal | None]) -> dict[str, int]:
    """Dense descending rank, ignoring missing values."""
    items = sorted(((s, v) for s, v in values.items() if v is not None), key=lambda x: -x[1])
    return {s: i + 1 for i, (s, _) in enumerate(items)}
