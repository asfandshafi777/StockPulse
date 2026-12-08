"""Unit tests for api/analytics.py: period returns and the rebased market trend (no database needed)."""
import os
import sys
import unittest
from datetime import date, timedelta

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "api"))
import analytics  # noqa: E402


def series(start, days, f):
    out, d = [], start
    for i in range(days):
        if d.weekday() < 5:
            out.append((d, f(i)))
        d += timedelta(days=1)
    return out


class PeriodReturns(unittest.TestCase):
    def test_returns_only_when_history_reaches_back(self):
        pts = series(date(2026, 6, 1), 180, lambda i: 100 + i)   # about 6 months of data
        r = analytics.period_returns(pts)
        self.assertIsNotNone(r["1W"]); self.assertIsNotNone(r["1M"]); self.assertIsNotNone(r["3M"])
        self.assertIsNone(r["1Y"], "one year must not be invented from six months")

    def test_return_value_is_correct(self):
        pts = [(date(2026, 1, 1), 100.0), (date(2026, 1, 8), 110.0)]
        self.assertAlmostEqual(analytics.period_returns(pts)["1W"], 10.0)

    def test_ytd_needs_a_close_from_last_year(self):
        no = analytics.period_returns(series(date(2026, 2, 2), 100, lambda i: 100 + i))
        self.assertIsNone(no["YTD"])
        yes = analytics.period_returns([(date(2025, 12, 30), 100.0), (date(2026, 3, 2), 120.0)])
        self.assertAlmostEqual(yes["YTD"], 20.0)

    def test_too_few_points(self):
        self.assertTrue(all(v is None for v in analytics.period_returns([(date(2026, 1, 1), 5.0)]).values()))


class Trend(unittest.TestCase):
    def test_equal_weight_average_rebased_to_zero(self):
        a = series(date(2026, 1, 5), 10, lambda i: 100 * (1 + 0.01 * i))
        b = series(date(2026, 1, 5), 10, lambda i: 50 * (1 - 0.01 * i))
        t = analytics.rebased_trend({"A": a, "B": b})
        self.assertEqual(t["points"][0]["pct"], 0.0)
        self.assertAlmostEqual(t["points"][-1]["pct"], 0.0, places=1)   # +x% and -x% cancel
        self.assertEqual(t["symbols"], ["A", "B"])

    def test_late_starter_is_left_out(self):
        a = series(date(2026, 1, 5), 40, lambda i: 100 + i)
        late = series(date(2026, 2, 16), 5, lambda i: 10 + i)
        t = analytics.rebased_trend({"A": a, "LATE": late})
        self.assertEqual(t["symbols"], ["A"])

    def test_empty_and_single_point_series(self):
        self.assertEqual(analytics.rebased_trend({}), {"points": [], "symbols": []})
        self.assertEqual(analytics.rebased_trend({"A": [(date(2026, 1, 1), 1.0)]})["points"], [])

    def test_gap_days_are_carried_forward_not_dropped(self):
        a = [(date(2026, 1, 5), 100.0), (date(2026, 1, 6), 100.0), (date(2026, 1, 8), 110.0)]
        b = [(date(2026, 1, 5), 100.0), (date(2026, 1, 6), 100.0), (date(2026, 1, 7), 105.0), (date(2026, 1, 8), 110.0)]
        pts = {p["ts"]: p for p in analytics.rebased_trend({"A": a, "B": b})["points"]}
        self.assertEqual(pts["2026-01-07"]["n"], 2)   # A is carried forward on the day it has no bar


class Volatility(unittest.TestCase):
    def test_constant_prices_have_zero_volatility(self):
        pts = series(date(2026, 1, 5), 60, lambda i: 100.0)
        self.assertAlmostEqual(analytics.volatility(pts), 0.0)

    def test_known_value(self):
        # alternating +1% / -1% daily moves: std dev is about 1% per day -> about 15.9% annualised
        closes, c = [], 100.0
        for i in range(60):
            c *= 1.01 if i % 2 == 0 else 0.99
            closes.append(c)
        pts = [(date(2026, 1, 1) + timedelta(days=i), v) for i, v in enumerate(closes)]
        self.assertAlmostEqual(analytics.volatility(pts), 15.9, delta=0.6)

    def test_short_history_gives_none(self):
        self.assertIsNone(analytics.volatility(series(date(2026, 1, 5), 10, lambda i: 100 + i)))


if __name__ == "__main__":
    unittest.main()
