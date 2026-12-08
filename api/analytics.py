"""Pure calculations behind the v2.1 dashboard widgets (no database, no network, easy to unit test).

Everything here is derived from closing prices that are really stored. Nothing is estimated or invented: when the
stored history does not reach back far enough for a period, the result for that period is None."""
from __future__ import annotations

from datetime import date, timedelta

PERIODS = (("1W", 7), ("1M", 30), ("3M", 91), ("6M", 182), ("1Y", 365))
TOLERANCE_DAYS = 5   # a period is only reported if history starts within this many days of the period start


def _close_on_or_before(points: list[tuple[date, float]], target: date):
    """Last stored close on or before `target` (points sorted ascending), or None."""
    found = None
    for d, c in points:
        if d <= target:
            found = (d, c)
        else:
            break
    return found


def period_returns(points: list[tuple[date, float]]) -> dict:
    """Percentage return for 1W/1M/3M/6M/1Y/YTD measured back from the newest stored day.

    A period is None when the first stored day is more than TOLERANCE_DAYS later than the period's start,
    so a stock with 40 days of history never shows a made-up 1-year return."""
    out = {label: None for label, _ in PERIODS}
    out["YTD"] = None
    if len(points) < 2:
        return out
    last_d, last_c = points[-1]
    first_d = points[0][0]
    for label, days in PERIODS:
        target = last_d - timedelta(days=days)
        if first_d > target + timedelta(days=TOLERANCE_DAYS):
            continue
        base = _close_on_or_before(points, target)
        if base and base[1]:
            out[label] = (last_c / base[1] - 1) * 100
    ytd_target = date(last_d.year - 1, 12, 31)
    if first_d <= ytd_target + timedelta(days=TOLERANCE_DAYS):
        base = _close_on_or_before(points, ytd_target)
        if base and base[1]:
            out["YTD"] = (last_c / base[1] - 1) * 100
    return out


def rebased_trend(series: dict[str, list[tuple[date, float]]], min_coverage: float = 0.6) -> dict:
    """Equal-weighted performance of the tracked companies, every company rebased to 0% on the first day of the
    window. Missing days are carried forward from the company's previous close (weekends and provider gaps),
    and a day is shown only if at least `min_coverage` of the companies have started by then.

    Returns {"points": [{"ts", "pct", "n"}], "symbols": [...]}. Companies whose data starts more than
    TOLERANCE_DAYS after the window start are left out, so late arrivals cannot distort the line."""
    series = {s: p for s, p in series.items() if len(p) >= 2}
    if not series:
        return {"points": [], "symbols": []}
    window_start = min(p[0][0] for p in series.values())
    use = {s: p for s, p in series.items() if p[0][0] <= window_start + timedelta(days=TOLERANCE_DAYS)}
    days = sorted({d for p in use.values() for d, _ in p})
    by_sym = {s: dict(p) for s, p in use.items()}
    base = {s: p[0][1] for s, p in use.items()}
    last: dict[str, float] = {}
    points = []
    for d in days:
        vals = []
        for s, m in by_sym.items():
            if d in m:
                last[s] = m[d]
            if s in last and base[s]:
                vals.append((last[s] / base[s] - 1) * 100)
        if len(vals) >= max(1, min_coverage * len(use)):
            points.append({"ts": d.isoformat(), "pct": round(sum(vals) / len(vals), 3), "n": len(vals)})
    return {"points": points, "symbols": sorted(use)}


def volatility(points: list[tuple[date, float]], max_returns: int = 90, min_returns: int = 20):
    """Annualised volatility in percent: standard deviation of the last `max_returns` daily returns times sqrt(252).

    Returns None when fewer than `min_returns` daily returns are stored, so a young history never produces a
    misleading number. Only consecutive stored closes are compared (gaps are not interpolated)."""
    closes = [c for _, c in points if c]
    rets = [(closes[i] / closes[i - 1] - 1) for i in range(1, len(closes)) if closes[i - 1]]
    rets = rets[-max_returns:]
    if len(rets) < min_returns:
        return None
    mean = sum(rets) / len(rets)
    var = sum((r - mean) ** 2 for r in rets) / (len(rets) - 1)
    return (var ** 0.5) * (252 ** 0.5) * 100
