# Testing and verification report (v2.0)

Date: 28 Nov 2026. Environment: Ubuntu 24.04 sandbox **without Docker and without internet access to the market-data providers**. PostgreSQL 16, Redis 7, RabbitMQ 3.12, nginx and headless Chromium were installed natively and the project's own service code was run against them (ingestor, 4 workers, API, the project's `nginx.conf`). Finnhub and Massive were replaced by `tests/mock_providers.py`, which reproduces their documented JSON shapes, enforces the API key and can inject HTTP 429, 401 and outages. **Its prices are synthetic test data and exist only in the tests.**

## Results
| Suite | Result | Command |
|---|---|---|
| Unit tests | 40 / 40 pass; `pyflakes` clean | `python3 -m unittest discover -s tests` |
| Integration / fault injection | 35 / 35 pass | `python3 tests/integration.py` |
| Real-browser end-to-end | 64 / 64 pass | `cd tests/e2e && node e2e.mjs` |
| Prometheus | `promtool check config` valid; every dashboard and alert query that does not depend on the Pushgateway returned data from a real Prometheus scraping the real workers, API and RabbitMQ | manual run |

## Integration test highlights (35 checks)
Baseline pipeline ingest → RabbitMQ → 4 workers → PostgreSQL (4,817 records), six tables and unique index · **HTTP 429 without Retry-After: backoff 2 s then 4 s, run still completes** · **wrong API keys: run survives, error reported, key never in logs** · **overlapping ingest exits immediately (run lock)** · **replay of every raw file: record count unchanged, zero duplicates** · **poison message: 3 attempts, lands in dead-letter queue with failure reason, queue not blocked** · **2 of 4 workers SIGKILLed mid-flight with 10 batches queued: all 10 completed, no loss or duplication** · orphaned unfinished batch replayed by the next run · API: detail/profile, 404, SQL-injection-style symbol rejected, out-of-range parameters 422, one point per day, different ranges return different data, read-only, CORS limited to the configured origin, no API key in any response · **provider outage: stale cached headlines served and labelled with the reason; with no cache the API returns empty + error, never invented data**; recovery afterwards · WebSocket push of a processed batch with a full snapshot.

## Browser test highlights (64 checks, Chromium)
Every route renders with **no JS or console errors and no Content-Security-Policy violations** · dashboard widgets (KPIs, indices, movers, most active, news, share chart) · news links are http(s) with `rel=noopener` · ranges change the dataset (1W 6 pts < 1M 22 < 3M 66 < 6M 130 < 1Y 261), 1D and 5Y disabled with explanations · candlestick mode draws green and red candles · zoom in narrows the range, Reset restores it · custom date window honoured · alerts: invalid price rejected, fires, persists after reload, removable, Escape closes the modal · filters, sorting, watchlist, header search with keyboard, dark mode toggle re-themes charts · comparison rebased to 0% and switchable to prices · prefers-reduced-motion disables animations · tablet (820 px) and mobile (390 px): no horizontal overflow on any page, menu opens and closes · **live update: with the page scrolled and a chart range chosen, a new batch updates the price, keeps scroll position and range, triggers the price alert, and increments the notification bell.**

## Defects found by testing and fixed
Mobile horizontal overflow of the "Most actively traded" table; theme-toggle test assumed a visible button (test fix); a Chart.js draw-in animation that could stall on range changes in headless Chromium (replaced by a CSS fade); duplicate daily points when two providers cover the same day; the 429 test initially did not exercise the project's own backoff because urllib3 retries when `Retry-After` is present (test now sends 429 without the header). See `CHANGELOG.md` for the full list.

## NOT verified (be aware before the demo)
1. **Live provider responses.** Your keys were never used against finnhub.io or massive.com. Endpoint paths, headers and JSON fields follow the providers' documentation and the v1 integration; first run: `docker compose logs ingestor`.
2. **`docker compose up --build`.** Docker was unavailable; YAML syntax was checked and Dockerfiles were updated (`api/Dockerfile` now copies `providers.py`), but the images were not rebuilt in this session. v1 images had been built and run in an earlier audit.
3. **Grafana UI.** Dashboard JSON and alert YAML parse and their queries were validated against Prometheus; Grafana was not started, so provisioning of the new panels/alert was not observed.
4. **Pushgateway-based panels** (ingestion age, provider key status) were not evaluated.
5. **Real RabbitMQ plugin file mount** (`monitoring/rabbitmq/enabled_plugins`) in the official image; metric names were verified on RabbitMQ 3.12 installed natively.
6. **Browsers other than Chromium** and real touch devices (pinch zoom was not exercised; the +/− buttons and Ctrl+wheel were).
7. **Provider limits change.** Free-tier numbers in the README are as documented when written; confirm on the provider sites.

## How to repeat
Unit: no setup. Integration and browser tests need the stack and mock providers running; see the header of `tests/integration.py` and `tests/e2e/e2e.mjs` (env vars `API_URL`, `MOCK_URL`, `BASE_URL`, `E2E_INGEST_CMD`). Against the Compose stack, crash recovery can be reproduced with `docker compose kill -s SIGKILL worker` while batches are queued, then watching `processing_batches` reach `done`.


## v2.1 addendum (29 Nov 2026)
Run against a real local stack: PostgreSQL 16, Redis, RabbitMQ, 2 workers, the API, Nginx with the project's own `nginx.conf`, and `tests/mock_providers.py` (synthetic data, tests only). Headless Chromium for the browser tests.

| Suite | Result |
|---|---|
| Unit tests (`python3 -m unittest discover -s tests`) | 48 / 48 (the pre-existing CSV test was failing before the sample file was restored) |
| Legacy browser suite `e2e.mjs` | 65 / 65 (two expectations updated: 5+5 movers, 5 most-active rows) |
| New browser suite `e2e_v21.mjs` | 59 / 59: dropdowns (hover, keyboard, Escape, mobile), landing, locked auth, compare, learn, news, heatmap, watchlist insights, footer and all 30+ navigation links, 404, dark theme, reduced motion, no overflow at 390 px |
| Route smoke test, 20 routes x desktop/tablet/mobile | 0 console errors, 0 horizontal overflow |
| Pipeline (ingestor -> RabbitMQ -> workers -> PostgreSQL -> API) | records grew 2,412 -> 4,812 and the API reflected it at once (cache invalidated by the event) |

Measured (Chromium, cold cache, 1.5 Mbit/s + 80 ms latency): landing page 106 KB / 12 requests, first paint 616 ms. Dashboard first paint 424 ms (v2.0: 1,352 ms); the dashboard transfers 180 KB instead of 134 KB because it now holds far more content. Repeat visits: 12 KB, same as before. SQL on 310,000 quote rows: sparklines 450 ms -> 118 ms.

**Not verified here:** `docker compose up --build` (no Docker in the test sandbox), so image build time and the Prometheus/Grafana containers were not exercised; real Finnhub/Massive responses (the mock was used); behaviour with real company logos and news images over the internet.


## v2.2 addendum (29 Nov 2026)
Same local stack as the v2.1 addendum (PostgreSQL 16, Redis, RabbitMQ, workers, API, Nginx with the project's `nginx.conf`, mock providers, headless Chromium).

| Suite | Result |
|---|---|
| Unit tests | 51 / 51 |
| `e2e.mjs` (original) | 65 / 65 |
| `e2e_v21.mjs` | all pass after one test-timing adjustment (hover waits) |
| `e2e_v22.mjs` (new graphs, lazy drawing, hover tooltips, motion, prefetch, reduced motion, mobile) | 35 / 35 |
| Route smoke test, 20 routes x 3 sizes | 0 console errors, 0 sideways overflow |

Clean A/B, v2.1 build against v2.2 build on the same machine, 4x CPU throttle, median of 3 (software-rendered headless Chromium, so absolute numbers are pessimistic and not a substitute for a real device):

| | v2.1 | v2.2 |
|---|---|---|
| Click on Dashboard until fully drawn | 1,859 ms | 507 ms |
| Click until the heading appears | 364 ms | 507 ms (slower) |
| Markets search keystroke | 277 ms | 132 ms |
| Markets sort click | 350 ms | 193 ms |
| Long-task time while the dashboard first loads | 2.7 s | 4.7 s (slower: more content and charts) |

SQL on 310,000 quote rows: main company query 370 ms -> 1-2 ms warm; cold first API request 3.9 s -> 137 ms.

**Not verified:** `docker compose up --build`; real Finnhub/Massive data; a real GPU/phone.
