"""Free-plan call planning for the ingestor (pure functions, unit-tested).

The ingestor keeps a small state file with, per provider, today's call count and the last success / last
attempt time of every (symbol, kind). Each cron run then spends only a few calls, oldest first, so the whole
watchlist is covered without exceeding a plan's limits, and a symbol that keeps failing cannot starve the
others (it is retried only after RETRY_MINUTES). Finnhub is simply polled on every run (60 calls/minute).
"""
from __future__ import annotations

import json
import os
from datetime import datetime, timezone

RETRY_MINUTES = 30


def load_state(path: str) -> dict:
    try:
        with open(path, "r", encoding="utf-8") as fh:
            st = json.load(fh)
        return st if isinstance(st, dict) else {}
    except (OSError, ValueError):
        return {}


def save_state(path: str, state: dict) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(state, fh)
    os.replace(tmp, path)


def _age_hours(iso: str | None, now: datetime) -> float:
    if not iso:
        return float("inf")
    try:
        return (now - datetime.fromisoformat(iso)).total_seconds() / 3600
    except ValueError:
        return float("inf")


def calls_today(state: dict, now: datetime, provider: str) -> int:
    st = state.get(provider, {})
    return int(st.get("used", 0)) if st.get("day") == now.strftime("%Y-%m-%d") else 0


def calls_left(state: dict, now: datetime, provider: str, daily_cap: int) -> int:
    return max(0, daily_cap - calls_today(state, now, provider))


def record_call(state: dict, now: datetime, provider: str, sym: str, kind: str, ok: bool) -> None:
    st = state.setdefault(provider, {})
    day = now.strftime("%Y-%m-%d")
    if st.get("day") != day:
        st["day"], st["used"] = day, 0
    st["used"] = int(st.get("used", 0)) + 1
    st.setdefault("tried", {})[f"{sym}:{kind}"] = now.isoformat()
    if ok:
        st.setdefault("last", {})[f"{sym}:{kind}"] = now.isoformat()


def exhaust_today(state: dict, now: datetime, provider: str, daily_cap: int) -> None:
    st = state.setdefault(provider, {})
    st["day"], st["used"] = now.strftime("%Y-%m-%d"), daily_cap


def due_symbols(state: dict, now: datetime, provider: str, watchlist: list[str], kind: str, hours: float) -> list[str]:
    """Symbols whose `kind` data is older than `hours` (never-fetched first, then oldest), skipping any that
    were attempted within the last RETRY_MINUTES."""
    st = state.get(provider, {})
    last, tried = st.get("last", {}), st.get("tried", {})
    due = []
    for i, sym in enumerate(watchlist):
        key = f"{sym}:{kind}"
        age = _age_hours(last.get(key), now)
        if age >= hours and _age_hours(tried.get(key), now) * 60 >= RETRY_MINUTES:
            due.append((-min(age, 1e9), i, sym))
    due.sort()
    return [sym for _, _, sym in due]


def due_finnhub_profiles(state: dict, now: datetime, watchlist: list[str], hours: float) -> set[str]:
    last = state.get("fh", {}).get("profile_last", {})
    return {s for s in watchlist if _age_hours(last.get(s), now) >= hours}


def record_fh_profile(state: dict, now: datetime, sym: str) -> None:
    state.setdefault("fh", {}).setdefault("profile_last", {})[sym] = now.isoformat()


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


PROFILE_SCHEMA = 2   # bump when the stored company profile gains fields, so existing installs refetch them once


def migrate_profile_schema(state: dict) -> bool:
    """v2.0 stores logo, website, country, IPO date and description. An install upgraded from v1 has fresh-looking
    profile timestamps, so it would wait up to a week for them. Forget those timestamps once so the next run refetches."""
    if state.get("profile_schema") == PROFILE_SCHEMA:
        return False
    state.setdefault("fh", {}).pop("profile_last", None)
    for bucket in ("last", "tried"):
        d = state.setdefault("massive", {}).get(bucket, {})
        for k in [k for k in d if k.endswith(":overview")]:
            del d[k]
    state["profile_schema"] = PROFILE_SCHEMA
    return True
