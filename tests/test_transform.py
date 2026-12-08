import os
import sys
import tempfile
import unittest
from decimal import Decimal

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from common.parsers import parse_alphavantage, parse_csv, parse_finnhub  # noqa: E402
from common import quota  # noqa: E402
from common.transform import (clean_record, compute_market_share, dedupe, normalise_exchange,  # noqa: E402
                              parse_timestamp, pct_change, rank, transform_batch)
from datetime import datetime, timedelta, timezone  # noqa: E402

SAMPLE = os.path.join(os.path.dirname(__file__), "..", "sample_data", "sample_stocks.csv")


class TransformTests(unittest.TestCase):
    def test_timestamp_formats(self):
        self.assertEqual(parse_timestamp("2026-11-13").day, 13)
        self.assertEqual(parse_timestamp("13/11/2026").month, 11)
        self.assertEqual(parse_timestamp(1763000000).tzinfo.utcoffset(None).total_seconds(), 0)
        self.assertIsNone(parse_timestamp("not-a-date"))

    def test_clean_normalises_symbol_and_numbers(self):
        rec, err = clean_record({"symbol": " msft ", "timestamp": "2026-11-13", "close": "$1,412.75",
                                 "volume": "22,300,000"}, "csv")
        self.assertIsNone(err)
        self.assertEqual(rec["symbol"], "MSFT")
        self.assertEqual(rec["close"], Decimal("1412.75"))
        self.assertEqual(rec["volume"], 22300000)

    def test_rejections(self):
        for raw in ({"symbol": "", "timestamp": "2026-11-13", "close": 1},
                    {"symbol": "A", "timestamp": "bad", "close": 1},
                    {"symbol": "A", "timestamp": "2026-11-13", "close": "N/A"},
                    {"symbol": "A", "timestamp": "2026-11-13", "close": -5}):
            self.assertIsNone(clean_record(raw, "csv")[0])

    def test_high_low_swap_flagged(self):
        rec, _ = clean_record({"symbol": "A", "timestamp": "2026-11-13", "close": 5, "high": 1, "low": 9}, "csv")
        self.assertEqual((rec["high"], rec["low"]), (Decimal(9), Decimal(1)))
        self.assertIn("swapped", rec["flagged"])

    def test_dedupe(self):
        a = {"symbol": "A", "source": "csv", "ts": 1}
        out, n = dedupe([a, dict(a), {**a, "ts": 2}])
        self.assertEqual((len(out), n), (2, 1))

    def test_market_share_sums_to_100(self):
        s = compute_market_share({"A": Decimal(300), "B": Decimal(100)})
        self.assertEqual(s["A"], Decimal("75.0000"))
        self.assertEqual(sum(s.values()), Decimal("100.0000"))

    def test_pct_change_and_rank(self):
        self.assertEqual(pct_change(Decimal(110), Decimal(100)), Decimal("10.0000"))
        self.assertIsNone(pct_change(Decimal(1), Decimal(0)))
        self.assertEqual(rank({"A": Decimal(1), "B": Decimal(5), "C": None}), {"B": 1, "A": 2})

    def test_sample_csv_pipeline(self):
        with open(SAMPLE, encoding="utf-8") as fh:
            res = transform_batch(parse_csv(fh.read()), "csv")
        symbols = {r["symbol"] for r in res["clean"]}
        self.assertEqual(res["duplicates"], 1)
        self.assertEqual(symbols, {"AAPL", "MSFT", "NVDA", "META", "JPM"})
        self.assertEqual(len(res["rejected"]), 4)  # N/A close, no symbol, bad date, negative close

    def test_alphavantage_parser(self):
        batch = {"items": [
            {"symbol": "IBM", "kind": "quote", "payload": {"Global Quote": {
                "01. symbol": "IBM", "02. open": "1", "03. high": "3", "04. low": "1", "05. price": "2",
                "06. volume": "100", "07. latest trading day": "2026-11-13", "08. previous close": "1.5"}}},
            {"symbol": "IBM", "kind": "overview", "payload": {"Name": "IBM Corp", "Exchange": "NYSE",
                                                              "MarketCapitalization": "1000", "SharesOutstanding": "10"}}]}
        recs = parse_alphavantage(batch)
        self.assertEqual(recs[0]["name"], "IBM Corp")
        self.assertEqual(clean_record(recs[0], "alphavantage")[0]["close"], Decimal(2))

    def test_finnhub_parser_scales_millions(self):
        batch = {"items": [
            {"symbol": "X", "kind": "quote", "payload": {"c": 10, "o": 9, "h": 11, "l": 8, "pc": 9.5, "t": 1763000000}},
            {"symbol": "X", "kind": "profile", "payload": {"name": "X Co", "exchange": "NASDAQ",
                                                          "marketCapitalization": 2, "shareOutstanding": 1}}]}
        r = parse_finnhub(batch)[0]
        self.assertEqual(r["market_cap"], Decimal(2_000_000))


class HardeningTests(unittest.TestCase):
    def base(self, **kw):
        r = {"symbol": "A", "timestamp": "2026-11-13", "close": "10"}
        r.update(kw)
        return r

    def test_implausible_values_rejected_row_level_not_batch_level(self):
        for kw in ({"close": "1e20"}, {"volume": "1e15"}, {"open": "99999999999"}):
            rec, err = clean_record(self.base(**kw), "csv")
            self.assertIsNone(rec, kw)
            self.assertIn("implausible", err)

    def test_bad_market_cap_is_ignored_not_fatal(self):
        rec, err = clean_record(self.base(market_cap="1e30"), "csv")
        self.assertIsNone(err)
        self.assertIsNone(rec["market_cap"])
        self.assertIn("market cap ignored", rec["flagged"])

    def test_compact_date_and_epoch_millis(self):
        self.assertEqual(parse_timestamp("20261113").strftime("%Y-%m-%d"), "2026-11-13")
        self.assertEqual(parse_timestamp(1763000000000).year, 2025)

    def test_pct_change_guard(self):
        self.assertIsNone(pct_change(Decimal(10 ** 9), Decimal("0.0001")))

    def test_csv_with_excel_bom_is_parsed(self):
        with tempfile.NamedTemporaryFile("wb", suffix=".csv", delete=False) as fh:
            fh.write(b"\xef\xbb\xbfsymbol,timestamp,close\nAAPL,2026-11-13,100\n")
        try:
            from common.parsers import parse_file
            rows = parse_file(fh.name, "csv")
        finally:
            os.unlink(fh.name)
        self.assertEqual(rows[0]["symbol"], "AAPL")


class QuotaTests(unittest.TestCase):
    NOW = datetime(2026, 11, 26, 12, 0, tzinfo=timezone.utc)
    WL = ["A", "B", "C", "D"]

    def test_never_fetched_symbols_are_due_in_watchlist_order(self):
        self.assertEqual(quota.due_symbols({}, self.NOW, "massive", self.WL, "daily", 20), self.WL)

    def test_recently_fetched_symbols_are_skipped_until_refresh_time(self):
        state = {}
        for s in self.WL[:2]:
            quota.record_call(state, self.NOW, "massive", s, "daily", ok=True)
        self.assertEqual(quota.due_symbols(state, self.NOW, "massive", self.WL, "daily", 20), ["C", "D"])
        later = self.NOW + timedelta(hours=21)
        self.assertEqual(quota.due_symbols(state, later, "massive", self.WL, "daily", 20), ["C", "D", "A", "B"])  # never-fetched first

    def test_failing_symbol_is_retried_later_and_cannot_starve_others(self):
        state = {}
        quota.record_call(state, self.NOW, "massive", "A", "daily", ok=False)
        self.assertNotIn("A", quota.due_symbols(state, self.NOW, "massive", self.WL, "daily", 20))
        retry = self.NOW + timedelta(minutes=quota.RETRY_MINUTES + 1)
        self.assertIn("A", quota.due_symbols(state, retry, "massive", self.WL, "daily", 20))

    def test_daily_call_counter_resets_each_utc_day(self):
        state = {}
        for _ in range(7):
            quota.record_call(state, self.NOW, "massive", "A", "daily", ok=True)
        self.assertEqual(quota.calls_left(state, self.NOW, "massive", 10), 3)
        self.assertEqual(quota.calls_left(state, self.NOW + timedelta(days=1), "massive", 10), 10)
        quota.exhaust_today(state, self.NOW, "massive", 10)
        self.assertEqual(quota.calls_left(state, self.NOW, "massive", 10), 0)

    def test_providers_are_tracked_independently(self):
        state = {}
        quota.record_call(state, self.NOW, "massive", "A", "daily", ok=True)
        self.assertEqual(quota.calls_today(state, self.NOW, "other"), 0)

    def test_state_roundtrip_and_profile_schedule(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "s", "state.json")
            st = {}
            quota.record_fh_profile(st, self.NOW, "A")
            quota.save_state(path, st)
            back = quota.load_state(path)
        self.assertEqual(quota.due_finnhub_profiles(back, self.NOW, self.WL, 24), {"B", "C", "D"})

    def test_exchange_names_are_unified(self):
        self.assertEqual(normalise_exchange("NASDAQ NMS - GLOBAL MARKET"), "NASDAQ")
        self.assertEqual(normalise_exchange("NEW YORK STOCK EXCHANGE, INC."), "NYSE")
        self.assertEqual(normalise_exchange("XNAS"), "NASDAQ")      # Massive reports MIC codes
        self.assertEqual(normalise_exchange("XNYS"), "NYSE")
        self.assertEqual(normalise_exchange(None), "UNKNOWN")


class MassiveParserTests(unittest.TestCase):
    """Payload shapes follow Massive's documented REST responses (custom bars and ticker overview)."""
    BARS = {"ticker": "AAPL", "adjusted": True, "queryCount": 2, "resultsCount": 2, "status": "OK", "results": [
        {"v": 70790813, "vw": 131.6314, "o": 130.465, "c": 130.15, "h": 133.41, "l": 129.89, "t": 1673240400000, "n": 645365},
        {"v": 63896155, "vw": 132.1, "o": 130.26, "c": 131.99, "h": 131.26, "l": 128.12, "t": 1673326800000, "n": 576219}]}
    DETAILS = {"status": "OK", "results": {"ticker": "AAPL", "name": "Apple Inc.", "primary_exchange": "XNAS",
               "market_cap": 3.5e12, "weighted_shares_outstanding": 15200000000, "sic_description": "ELECTRONIC COMPUTERS"}}

    def parse(self, items):
        from common.parsers import parse_massive
        return parse_massive({"source": "massive", "items": items})

    def test_daily_bars_become_dated_records_with_volume(self):
        recs = self.parse([{"symbol": "AAPL", "kind": "daily", "payload": self.BARS}])
        self.assertEqual([r["timestamp"] for r in recs], ["2023-01-09", "2023-01-10"])
        self.assertEqual((recs[0]["close"], recs[0]["volume"]), (130.15, 70790813))

    def test_details_attach_name_exchange_cap_and_shares_to_the_bars(self):
        recs = self.parse([{"symbol": "AAPL", "kind": "daily", "payload": self.BARS},
                           {"symbol": "AAPL", "kind": "overview", "payload": self.DETAILS}])
        self.assertEqual((recs[0]["name"], recs[0]["exchange"], recs[0]["market_cap"]), ("Apple Inc.", "XNAS", 3.5e12))
        self.assertEqual(recs[0]["shares_outstanding"], 15200000000)
        clean, err = clean_record({**recs[0], "symbol": "AAPL"}, "massive")
        self.assertIsNone(err)
        self.assertEqual(clean["exchange"], "NASDAQ")

    def test_empty_or_error_payloads_produce_no_records(self):
        self.assertEqual(self.parse([{"symbol": "X", "kind": "daily", "payload": {"status": "OK", "resultsCount": 0}}]), [])
        self.assertEqual(self.parse([{"symbol": "X", "kind": "daily", "payload": None}]), [])


if __name__ == "__main__":
    unittest.main()
