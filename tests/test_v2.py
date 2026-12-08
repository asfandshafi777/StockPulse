"""Unit tests for the v2.0 additions (no services needed)."""
import os
import sys
import unittest
from datetime import datetime, timezone
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "api"))
os.environ.setdefault("FINNHUB_API_KEY", "unit-test-key")

from common.parsers import parse_finnhub, parse_massive  # noqa: E402
from common.transform import clean_record, clean_text, clean_url  # noqa: E402
import providers  # noqa: E402


class SanitiseTests(unittest.TestCase):
    def test_urls_only_http_https(self):
        self.assertEqual(clean_url("https://static2.finnhub.io/file.publicfiles/logo/AAPL.png"), "https://static2.finnhub.io/file.publicfiles/logo/AAPL.png")
        for bad in ["javascript:alert(1)", "data:text/html,<script>", "//evil.example/x", "ftp://x/y", "https://a b/c", 'https://x/"onerror=', "", None, "http://" + "a" * 400]:
            self.assertIsNone(clean_url(bad), bad)

    def test_text_strips_markup_and_limits(self):
        self.assertEqual(clean_text("<b>Hello</b>  <i>world</i>", 50), "Hello world")
        self.assertEqual(len(clean_text("x" * 5000, 100)), 100)
        self.assertIsNone(clean_text("   ", 10))

    def test_record_carries_clean_profile(self):
        raw = {"symbol": "AAPL", "timestamp": 1763000000, "close": "250.1", "logo_url": "javascript:x", "website": "https://apple.com",
               "description": "<script>alert(1)</script>Makes phones", "country": "US"}
        out, reason = clean_record(raw, "finnhub")
        self.assertIsNone(reason)
        self.assertIsNone(out["logo_url"])
        self.assertEqual(out["website"], "https://apple.com")
        self.assertNotIn("<", out["description"])


class ParserProfileTests(unittest.TestCase):
    def test_finnhub_profile_fields(self):
        batch = {"items": [
            {"symbol": "AAPL", "kind": "quote", "payload": {"c": 250.0, "d": 1, "dp": .4, "h": 251, "l": 248, "o": 249, "pc": 249, "t": 1763000000}},
            {"symbol": "AAPL", "kind": "profile", "payload": {"name": "Apple Inc", "exchange": "NASDAQ NMS - GLOBAL MARKET", "finnhubIndustry": "Technology",
                                                                 "marketCapitalization": 3700000, "shareOutstanding": 14800, "logo": "https://x/logo.png",
                                                                 "weburl": "https://apple.com", "country": "US", "ipo": "1980-12-12", "currency": "USD"}}]}
        r = parse_finnhub(batch)[0]
        self.assertEqual((r.get("logo_url"), r.get("website"), r.get("country"), r.get("ipo_date"), r.get("currency")),
                         ("https://x/logo.png", "https://apple.com", "US", "1980-12-12", "USD"))

    def test_massive_profile_fields(self):
        batch = {"items": [
            {"symbol": "AAPL", "kind": "daily", "payload": {"results": [{"t": 1763000000000, "o": 1, "h": 2, "l": 1, "c": 2, "v": 10}]}},
            {"symbol": "AAPL", "kind": "overview", "payload": {"results": {"name": "Apple Inc.", "primary_exchange": "XNAS", "description": "Maker",
                                                                           "homepage_url": "https://apple.com", "currency_name": "usd"}}}]}
        r = parse_massive(batch)[0]
        self.assertEqual((r.get("description"), r.get("website"), r.get("currency")), ("Maker", "https://apple.com", "USD"))


class BackoffTests(unittest.TestCase):
    def setUp(self):
        sys.modules.pop("ingest", None)
        sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "ingestor"))
        import ingest
        self.ingest = ingest

    def test_retry_after_is_honoured_and_capped(self):
        b = self.ingest.backoff_seconds
        self.assertEqual(b("3", 0), 3.0)
        self.assertEqual(b("500", 0), 20.0)
        self.assertEqual(b(None, 0), 2.0)
        self.assertEqual(b(None, 1), 4.0)
        self.assertEqual(b(None, 9), 20.0)
        self.assertEqual(b("soon", 2), 8.0)

    def test_run_lock_is_exclusive(self):
        import tempfile
        from common import config
        with tempfile.TemporaryDirectory() as d:
            with mock.patch.object(config, "STATE_DIR", d):
                first = self.ingest.acquire_run_lock()
                self.assertIsNotNone(first)
                self.assertIsNone(self.ingest.acquire_run_lock(), "a second concurrent run must not get the lock")
                first.close()
                again = self.ingest.acquire_run_lock()
                self.assertIsNotNone(again)
                again.close()


class QuotaMigrationTests(unittest.TestCase):
    def test_profile_refetch_is_triggered_once(self):
        from common import quota
        st = {"fh": {"profile_last": {"AAPL": "2026-11-27T00:00:00+00:00"}},
              "massive": {"last": {"AAPL:overview": "x", "AAPL:daily": "y"}, "tried": {"AAPL:overview": "z"}}}
        self.assertTrue(quota.migrate_profile_schema(st))
        self.assertNotIn("profile_last", st["fh"])
        self.assertEqual(st["massive"]["last"], {"AAPL:daily": "y"})   # price history is not refetched
        self.assertEqual(st["massive"]["tried"], {})
        self.assertFalse(quota.migrate_profile_schema(st), "must only run once")


class FakeRedis:
    def __init__(self): self.d = {}
    def get(self, k): return self.d.get(k)
    def setex(self, k, ttl, v): self.d[k] = v
    def delete(self, k): self.d.pop(k, None)


class ProviderCacheTests(unittest.TestCase):
    def setUp(self):
        self.r = FakeRedis()
        self.p = mock.patch.object(providers, "_r", return_value=self.r); self.p.start()

    def tearDown(self): self.p.stop()

    def test_cache_hit_avoids_second_provider_call(self):
        calls = []
        loader = lambda: calls.append(1) or ["x"]  # noqa: E731
        a = providers.cached("t", "k", 60, loader); b = providers.cached("t", "k", 60, loader)
        self.assertEqual(len(calls), 1)
        self.assertEqual(a["value"], b["value"])

    def test_stale_copy_served_and_labelled_when_provider_fails(self):
        providers.cached("t", "k", 60, lambda: ["fresh"])
        self.r.delete("sp:t:k")   # fresh entry expired, stale copy remains
        def boom(): raise RuntimeError("Finnhub rate limit reached")
        out = providers.cached("t", "k", 60, boom)
        self.assertEqual(out["value"], ["fresh"])
        self.assertTrue(out["stale"])
        self.assertIn("rate limit", out["error"])

    def test_no_cache_and_failure_gives_empty_with_error_not_fake_data(self):
        def boom(): raise RuntimeError("down")
        out = providers.cached("t", "zz", 60, boom)
        self.assertIsNone(out["value"]); self.assertEqual(out["error"], "down")

    def test_missing_key_never_leaks_and_fails_clearly(self):
        with mock.patch.object(providers.config, "FINNHUB_KEY", ""):
            with self.assertRaises(RuntimeError) as cm:
                providers.finnhub_get("/quote", {"symbol": "AAPL"})
            self.assertIn("not configured", str(cm.exception))

    def test_http_errors_do_not_contain_the_key(self):
        class R:
            status_code = 500; headers = {}
            def raise_for_status(self): raise providers.requests.HTTPError("500 for url ...token=unit-test-key")
            def json(self): return {}
        with mock.patch.object(providers.config, "FINNHUB_KEY", "unit-test-key"), mock.patch.object(providers.requests, "get", return_value=R()):
            with self.assertRaises(RuntimeError) as cm:
                providers.finnhub_get("/quote")
        self.assertNotIn("unit-test-key", str(cm.exception))

    def test_news_items_are_sanitised(self):
        raw = [{"url": "javascript:alert(1)", "headline": "bad"}, {"url": "https://ok.example/a", "headline": "<b>Good</b> news", "datetime": 1763000000, "source": "S", "summary": "<i>x</i>"}]
        with mock.patch.object(providers, "finnhub_get", return_value=raw):
            out = providers.news("AAPL")
        self.assertEqual(len(out["items"]), 1)
        self.assertEqual(out["items"][0]["headline"], "Good news")

    def test_market_open_estimate(self):
        # Wed 2026-11-25 15:00 UTC = 10:00 New York (open); Sat is closed; Wed 22:00 UTC is closed
        self.assertTrue(providers.estimate_us_market_open(datetime(2026, 11, 25, 15, 0, tzinfo=timezone.utc)))
        self.assertFalse(providers.estimate_us_market_open(datetime(2026, 11, 28, 15, 0, tzinfo=timezone.utc)))
        self.assertFalse(providers.estimate_us_market_open(datetime(2026, 11, 25, 22, 0, tzinfo=timezone.utc)))


if __name__ == "__main__":
    unittest.main()
