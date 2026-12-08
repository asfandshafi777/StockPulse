"""Local stand-ins for Finnhub and Massive, used ONLY by the integration tests (the build environment cannot reach
the real providers). They reproduce the documented JSON shapes, enforce the API key, and can inject faults.

  python tests/mock_providers.py [port]      Finnhub under /fh, Massive at the root.
Control endpoints (tests only):  /_ctl/fail429?n=3   next n requests answer 429
                                 /_ctl/reset
Values are synthetic random walks, NOT market data."""
import hashlib
import json
import random
import sys
import threading
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

KEY_FH, KEY_MS = "test-finnhub-key", "test-massive-key"
BASE = {"AAPL": 225, "MSFT": 410, "GOOGL": 170, "AMZN": 198, "NVDA": 140, "META": 590, "TSLA": 310, "JPM": 245,
        "V": 300, "WMT": 95, "XOM": 115, "JNJ": 155, "SPY": 600, "QQQ": 510, "DIA": 440}
NAMES = {"AAPL": "Apple Inc", "MSFT": "Microsoft Corp", "GOOGL": "Alphabet Inc", "AMZN": "Amazon.com Inc",
         "NVDA": "NVIDIA Corp", "META": "Meta Platforms Inc", "TSLA": "Tesla Inc", "JPM": "JPMorgan Chase & Co",
         "V": "Visa Inc", "WMT": "Walmart Inc", "XOM": "Exxon Mobil Corp", "JNJ": "Johnson & Johnson"}
STATE = {"bump": 1.0, "fail429": 0, "calls": {"fh": 0, "ms": 0}, "ms_times": []}
LOCK = threading.Lock()


def walk(sym, n):
    rnd = random.Random(int(hashlib.md5(sym.encode()).hexdigest()[:8], 16))
    p, out = float(BASE.get(sym, 100)), []
    for _ in range(n):
        p *= 1 + rnd.uniform(-0.02, 0.021)
        out.append(round(p, 2))
    return out


def trading_days(n):
    d, out = datetime.now(timezone.utc).date(), []
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d -= timedelta(days=1)
    return out[::-1]


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, body, headers=None):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        path = u.path
        with LOCK:
            if path == "/_ctl/fail429":
                STATE["fail429"] = int(q.get("n", 1)); STATE["noheader"] = q.get("noheader") == "1"
                return self.send(200, {"ok": True})
            if path == "/_ctl/bump":      # multiply every Finnhub quote price (simulates the market moving)
                STATE["bump"] = float(q.get("factor", 1)); return self.send(200, {"ok": True})
            if path == "/_ctl/reset":
                STATE.update(fail429=0, bump=1.0); STATE["calls"] = {"fh": 0, "ms": 0}; STATE["ms_times"] = []
                return self.send(200, {"ok": True})
            if path == "/_ctl/stats":
                return self.send(200, STATE)
            if STATE["fail429"] > 0 and not path.startswith("/_ctl"):
                STATE["fail429"] -= 1
                return self.send(429, {"error": "rate limited"}, {} if STATE.get("noheader") else {"Retry-After": "1"})
        if path.startswith("/fh/"):
            STATE["calls"]["fh"] += 1
            if self.headers.get("X-Finnhub-Token") != KEY_FH:
                return self.send(401, {"error": "Invalid API key"})
            return self.finnhub(path[3:], q)
        STATE["calls"]["ms"] += 1
        if self.headers.get("Authorization") != f"Bearer {KEY_MS}":
            return self.send(401, {"status": "ERROR", "error": "Unknown API Key"})
        return self.massive(path, q)

    def finnhub(self, path, q):
        sym = q.get("symbol", "")
        if path == "/quote":
            if sym not in BASE:
                return self.send(200, {"c": 0, "d": None, "dp": None, "h": 0, "l": 0, "o": 0, "pc": 0, "t": 0})
            s = walk(sym, 400); c, pc = round(s[-1] * STATE["bump"], 2), s[-2]
            return self.send(200, {"c": c, "d": round(c - pc, 2), "dp": round((c - pc) / pc * 100, 2), "h": round(c * 1.01, 2),
                                   "l": round(c * .99, 2), "o": round(pc * 1.002, 2), "pc": pc,
                                   "t": int(datetime.now(timezone.utc).replace(hour=20, minute=0, second=0).timestamp())})
        if path == "/stock/profile2":
            if sym not in NAMES:
                return self.send(200, {})
            return self.send(200, {"country": "US", "currency": "USD", "exchange": "NASDAQ NMS - GLOBAL MARKET",
                                   "ipo": "1980-12-12", "marketCapitalization": round(walk(sym, 400)[-1] * 15000, 1),
                                   "name": NAMES[sym], "shareOutstanding": 15000.0, "ticker": sym,
                                   "weburl": f"https://www.example.com/{sym.lower()}",
                                   "logo": f"https://static.example.com/logo/{sym}.png",
                                   "finnhubIndustry": "Technology"})
        if path == "/news" or path == "/company-news":
            now = int(datetime.now(timezone.utc).timestamp())
            tag = sym or "market"
            return self.send(200, [
                {"category": "general", "datetime": now - 600 * i, "headline": f"{tag} headline number {i}",
                 "id": i, "image": "", "related": sym, "source": "ExampleWire", "summary": f"Summary {i} <b>bold</b>",
                 "url": f"https://news.example.com/{tag}/{i}"} for i in range(1, 6)] +
                [{"datetime": now, "headline": "bad link", "source": "x", "url": "javascript:alert(1)"}])
        if path == "/stock/market-status":
            return self.send(200, {"exchange": "US", "holiday": None, "isOpen": False, "session": "post-market",
                                   "t": int(datetime.now(timezone.utc).timestamp())})
        return self.send(404, {"error": "not found"})

    def massive(self, path, q):
        parts = path.strip("/").split("/")
        if parts[:3] == ["v2", "aggs", "ticker"]:
            sym = parts[3]
            if sym not in BASE:
                return self.send(200, {"status": "OK", "resultsCount": 0, "ticker": sym})
            days = trading_days(400)
            closes = walk(sym, 400)
            res = [{"v": 20_000_000 + i * 1000 % 7_000_000, "vw": c, "o": round(c * .995, 2), "c": c, "h": round(c * 1.012, 2),
                    "l": round(c * .985, 2), "t": int(datetime(d.year, d.month, d.day, tzinfo=timezone.utc).timestamp() * 1000), "n": 1000 + i}
                   for i, (d, c) in enumerate(zip(days, closes))]
            return self.send(200, {"ticker": sym, "status": "OK", "adjusted": True, "queryCount": len(res), "resultsCount": len(res), "results": res})
        if parts[:3] == ["v3", "reference", "tickers"]:
            sym = parts[3]
            if sym not in NAMES:
                return self.send(404, {"status": "NOT_FOUND"})
            c = walk(sym, 400)[-1]
            return self.send(200, {"status": "OK", "results": {"ticker": sym, "name": NAMES[sym], "primary_exchange": "XNAS",
                                   "market_cap": round(c * 15e9), "weighted_shares_outstanding": 15e9, "currency_name": "usd",
                                   "description": f"{NAMES[sym]} test description.", "homepage_url": f"https://www.example.com/{sym.lower()}"}})
        return self.send(404, {"status": "ERROR"})


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 9100
    ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
