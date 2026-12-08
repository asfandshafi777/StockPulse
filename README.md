# StockPulse — Real-Time Stock Market Monitoring and Financial Analytics Platform

Programming for AI, Fall 2026 · UET Lahore. Implements the submitted proposal:
**Cron ingestor → raw staging volume + `staging_files` → RabbitMQ (one message per batch) → 4 identical workers → PostgreSQL → Redis Pub/Sub → FastAPI + WebSocket → Nginx dashboard**, monitored with Prometheus, Pushgateway and Grafana. Everything runs with `docker compose up`.

This is **version 2.2**. The visual identity (light/dark themes, blue accent, Inter, top navigation, card style, stock-chart background) is unchanged from v1 and v2.0.

| Document | What it contains |
|---|---|
| [docs/PROPOSAL_COMPLIANCE.md](docs/PROPOSAL_COMPLIANCE.md) | Every proposal requirement, its status and where it lives |
| [docs/TESTING_REPORT.md](docs/TESTING_REPORT.md) | What was tested, how, results, and what could **not** be verified |
| [docs/CHANGELOG.md](docs/CHANGELOG.md) | Errors fixed and features added in v2.0 |

## 1. Quick start
Requirements: Docker with Compose v2, and two free API keys (section 3).

```bash
cp .env.example .env          # then edit .env: add MASSIVE_API_KEY, FINNHUB_API_KEY, change the passwords
docker compose up --build
```
| Service | URL |
|---|---|
| Dashboard | http://localhost:8080 |
| API docs (Swagger) | http://localhost:8000/docs |
| RabbitMQ UI | http://localhost:15672 (user/password from `.env`) |
| Prometheus | http://localhost:9090 |
| Grafana | http://localhost:3000 (`admin` / `GRAFANA_PASSWORD`), dashboard "StockPulse Pipeline" |

Internal services are bound to `127.0.0.1` only. Open `http://localhost:8080` and wait for the first batches: Finnhub quotes appear within a minute; Massive's free plan allows 5 calls/minute, so the full 12-company history fills in about 30 minutes (progress: Analytics → Pipeline health).

**No keys?** The CSV inbox still works (`inbox/sample_stocks.csv`, deliberately faulty to demonstrate cleaning) and the dashboard says plainly that no API keys are configured.

**Upgrading from v1?** Keep your volumes. The schema is migrated automatically (`ALTER TABLE ... IF NOT EXISTS`) and company profiles (logo, website, description) are refetched once on the first run.

## 2. Environment variables (`.env`)
See `.env.example`, which documents every variable. The important ones:

| Variable | Purpose |
|---|---|
| `MASSIVE_API_KEY`, `FINNHUB_API_KEY` | Provider keys. Used only by the ingestor and the API container (server side). Never sent to the browser, never logged, never stored in the database or in staged files. |
| `WATCHLIST` | 10–15 tickers to track (default 12 large caps). |
| `POSTGRES_*`, `RABBITMQ_*`, `GRAFANA_PASSWORD` | Container passwords. Change them. |
| `CONTACT_EMAIL`, `CONTACT_LOCATION`, `SOCIAL_*_URL` | Optional footer details. Only what you set is shown; no contact data or social links are invented. |
| `INGEST_INTERVAL_MIN` | Cron interval (default 5). Shown on the dashboard as "quotes polled every N min". |
| `MAX_ATTEMPTS` | Failures before a batch is dead-lettered (default 3). |
| `MASSIVE_HISTORY_DAYS` | Daily history to fetch (default 400). The 5Y chart needs a paid Massive plan and a value near 1900. |

`.env` is git-ignored and docker-ignored. **Never commit it or send it to anyone.** (The v1 ZIP contained a real `.env`; it was removed from this delivery. If that ZIP was shared, rotate both keys.)

## 3. API provider setup
| Provider | Used for | Free-tier facts (verify on the provider's site, plans change) |
|---|---|---|
| **Finnhub** — https://finnhub.io | quote, company profile (logo, website, country, IPO), market news, market-open flag | about 60 calls/minute. Quotes are polled, not streamed. Candles and some endpoints are premium, so history comes from Massive. |
| **Massive** (formerly Polygon.io) — https://massive.com | daily OHLCV bars (history and volume), company details (market cap, shares, description) | about 5 calls/minute, end-of-day data, roughly 2 years of history. |
| **CSV inbox** | sample/replay records with deliberate faults | local files, not market data. |

Steps: create a free account at each provider, copy the key into `.env`, run `docker compose up --build`, then `docker compose logs ingestor`. You should see `published batch ... (massive)` and `(finnhub)`. An `ERROR ... refused the request (HTTP 401/403 ...)` line means that provider rejected its key or plan (a Grafana alert also fires).

**Fallback behaviour.** The two providers back each other up: if Finnhub is down, prices stay on the latest stored Massive close; if Massive is down, quotes keep prices current and the history stays as stored. HTTP 429 is retried with exponential backoff; the ingestor never exceeds Massive's per-minute limit (calls are spaced across runs). Index, news and market-status data are cached in Redis (2 min / 10 min / 1 min), so any number of dashboards costs a handful of provider calls; if the provider fails, the last saved copy is shown labelled "saved copy", and with no copy the page says it is unavailable. Nothing is ever invented or presented as live when it is not: every price shows its age, which keeps counting while the page is open.

## 4. What the website shows
Pages: **Home** (landing page), **Dashboard**, **Markets** (with Top gainers, Top losers, Most active, **Sector heatmap**), **Watchlist**, **Analytics** (overview, **Compare companies**, **Historical performance**, Pipeline health), **News**, **Learn** (investing basics, glossary, platform FAQ), **About**, locked **Sign in / Create account** pages, and a detail page per stock. Routes are hash based (`#/home`, `#/dashboard`, `#/compare/AAPL,MSFT`, ...); an unknown route shows a real 404 page.

**New in v2.1 (all built from stored data, nothing estimated):** market trend line (equal-weighted, rebased to 0%), market breadth, sector heatmap, 1W/1M/3M/6M/YTD/1Y returns per company, trading-volume chart, watchlist insights (average change, best/weakest, sector mix, returns), generated "market insights" sentences, a four-company comparison page whose selection lives in the URL, a news page with source filter, an education section, and a footer whose contact and social links come only from `.env`.

**Accounts are locked.** The sign-in and registration pages are complete but every field is disabled and say so. Nothing is stored or sent, and the whole site stays public.

**Dashboard (v2.0 content, still there):**
- **Dashboard:** KPIs, market-open status, index proxies (SPY/QQQ/DIA — index levels themselves are not on free plans), featured companies, top gainers/losers, most actively traded (with the date of each volume figure), market-share donut, market news.
- **Markets:** search, sector filter, quick filters (gainers / losers / my watchlist), sortable columns, watchlist stars.
- **Stock page:** company profile, price chart with 1W/1M/3M/6M/1Y/ALL ranges (1D and 5Y are enabled only when the stored data can support them, with the reason on hover), line or candlestick view, daily volume bars, zoom (Ctrl+wheel, pinch, +/−) and pan, custom date window, stats, company news, price alerts.
- **Analytics:** sector performance, market cap, volume, multi-company comparison rebased to 0% (or absolute prices), pipeline health.
- **Price alerts:** created from a stock page, kept in the browser, evaluated on every pushed update while a StockPulse tab is open (not sent when the page is closed). Watchlist is also stored in the browser. There are no user accounts, by design (not in the proposal); the API is read-only.
- Motion is short and purposeful and is switched off for `prefers-reduced-motion`.

## 5. Architecture
1. **Ingestor** (`ingestor/ingest.py`, supercronic): fetches Massive and Finnhub, saves each payload unchanged to the staging volume, registers it in `staging_files` (checksum-unique), publishes `{batch_id, file_path, source}` to RabbitMQ, pushes run metrics to the Pushgateway, exits. A file lock prevents overlapping runs from spending the API budget twice; unfinished batches older than `STALE_REPLAY_MINUTES` are re-published from the raw file.
2. **Workers** (`worker/worker.py`, 4 replicas, `--scale worker=3` to change): manual ack, prefetch 1. Parse → validate/clean/normalise/dedupe (`common/transform.py`) → idempotent upsert (`ON CONFLICT`) → recompute `market_analytics` → commit → publish Redis event → **ack**. On failure: rollback, retry, dead-letter after `MAX_ATTEMPTS`.
3. **API** (`api/main.py`, `api/providers.py`): read-only REST plus a Redis subscriber that pushes a snapshot to every WebSocket client after each batch. Provider extras (news, indices, market status) go through a Redis cache; keys never leave the server.
4. **Website** (`frontend/`): static HTML/CSS/JS behind Nginx. `app.js` is the core; `pages.js` (home, learn, compare, news, heatmap, sign-in) and the Chart.js libraries are downloaded only when a page needs them. Inter is self-hosted (no third-party font request). Strict Content-Security-Policy (no inline scripts), pre-compressed assets, long-lived caching for vendor files and fonts.
5. **Monitoring**: worker and API `/metrics`, Pushgateway for the ingestor, RabbitMQ's Prometheus plugin, Grafana dashboard and alert rules loaded from `monitoring/`.

### Database (six tables, `db/init.sql`)
`companies`, `data_sources`, `stock_records` (unique symbol+source+timestamp), `market_analytics` (unique symbol+date), `staging_files` (unique file path), `processing_batches` (primary key batch id). v2.0 adds profile columns to `companies` and `volume_ts` to `market_analytics`.

### REST API (all GET, read-only)
| Endpoint | Purpose |
|---|---|
| `/api/health` | liveness + DB check |
| `/api/meta` | poll interval, which providers are configured (no secrets) |
| `/api/companies?search=&sort=&order=` | latest analytics per company |
| `/api/dashboard/summary`, `/api/market/overview` | KPIs |
| `/api/market/movers?limit=` | gainers, losers, most active |
| `/api/market/share` | market share and caps |
| `/api/market/indices`, `/api/market/status` | index ETF proxies, market open flag (cached) |
| `/api/market/trend?days=` | equal-weighted performance line from stored closes (v2.1) |
| `/api/market/performance` | 1W/1M/3M/6M/YTD/1Y return and annualised volatility per company; `null` where history is too short (v2.1/v2.2) |
| `/api/dashboard/bundle` | summary + movers + share + trend in one request (v2.1) |
| `/api/news`, `/api/stocks/{symbol}/news` | headlines with source and date (cached) |
| `/api/stocks/{symbol}` | detail + profile + stored range |
| `/api/stocks/{symbol}/history?days=` or `?from=&to=` | one point per day |
| `/api/pipeline/status` | staging counts, recent batches |
| `WS /ws` | batch-processed events with a full snapshot |

## 6. Design decisions
- **Market share** = company cap ÷ combined cap of the *watchlist*, not the whole market. Caps are provider-supplied when available; otherwise price × shares, marked `*` as calculated.
- Prices are polled quotes and end-of-day bars, not an exchange tick feed. The UI says so and shows data age.
- Volume comes from end-of-day bars (quotes have none); the date it belongs to is displayed.

## 7. Tests
```bash
python3 -m unittest discover -s tests -v                 # 51 unit tests, no services needed
# with the stack running locally (see docs/TESTING_REPORT.md):
python3 tests/integration.py                              # 35 fault-injection checks
cd tests/e2e && npm install && BASE_URL=http://localhost:8080 node e2e.mjs && node e2e_v21.mjs && node e2e_v22.mjs   # real-browser checks
```
`tests/mock_providers.py` imitates Finnhub and Massive (synthetic prices, for tests only). See `docs/TESTING_REPORT.md` for results and for what was not verified.

## 8. Known limitations
- Free plans: no intraday (1D) bars, about 2 years of history (no 5Y), polled quotes, and Massive needs about 30 minutes to fill 12 symbols.
- Index levels are shown through ETFs; news comes from Finnhub only.
- Alerts and watchlist live in one browser; alerts do not fire while no StockPulse tab is open.
- Staged raw files are kept forever (about 1 MB/day); containers run as root (demo setup); Grafana's default admin password must be changed in `.env`.
- Not run in the build environment: real `docker compose up --build`, live provider calls, Grafana UI (see the testing report).
