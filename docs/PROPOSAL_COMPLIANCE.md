# Proposal compliance report

Source: *StockPulse Project Proposal* (Programming for AI, Fall 2026, submitted 6 Nov 2026).
Status key: **Done** = implemented and tested; **Done (v2)** = was partial or missing in the delivered v1 and completed in v2.0; **Limit** = implemented, bounded by a free provider plan; **Untested** = implemented but not exercised in the build environment (reason given).
Test references: U = unit tests, I = integration tests, B = browser tests (see `TESTING_REPORT.md`).

## 2. Project objectives
| # | Requirement | Status | Where / evidence |
|---|---|---|---|
| 1 | Multi-source ingestion (Massive, Finnhub, CSV) on a schedule | Done | `ingestor/ingest.py`, supercronic crontab, `inbox/`. Run lock added in v2 (I: overlap test). Live providers: Untested (sandbox cannot reach them; format-faithful stand-ins used). |
| 2 | Raw batches preserved; unfinished work replayable | Done | staging volume, `staging_files`, `replay_orphans` (I: orphan replay, replay idempotency) |
| 3 | 3–4 identical RabbitMQ workers validate, clean, normalise, de-duplicate | Done | `worker/worker.py` (4 replicas), `common/transform.py` (U: 40 tests; I: 4 workers share batches) |
| 4 | Price changes, market-cap share, rankings, gainers/losers in PostgreSQL | Done | `market_analytics` (I: baseline + API checks) |
| 5 | Redis Pub/Sub → FastAPI → WebSocket, no browser polling | Done | `worker.py`, `api/main.py`, `app.js` (I: WebSocket push; B: live update without reload) |
| 6 | Docker Compose; Prometheus, Pushgateway, Grafana | Done (v2) / Untested | `docker-compose.yml`, `monitoring/`. `promtool` and real Prometheus verified; `docker compose up` itself and Grafana UI not run here. |

## 3. Methodology
| Stage | Requirement | Status | Notes |
|---|---|---|---|
| 1 Ingestion | cron-triggered container, saves unmodified responses, one message per batch, ingestor metrics to Pushgateway, exits; keys from environment | Done | keys only in `.env`; sent in headers; scrubbed from logs (I: bad-key test confirms the key never appears) |
| 2 Staging | `staging_files` (path, checksum, status); `processing_batches` (id, attempts, failure details); replay after crash | Done | I: crash and orphan tests |
| 3 Transformation | validate prices/volumes, flag missing values, normalise symbols/numbers, UTC timestamps, dedupe, derived indicators; ack only after DB commit; DLQ after 3 failures | Done | I: poison message → 3 attempts → DLQ; SIGKILL of 2 of 4 workers → redelivery, no loss |
| 4 Storage and streaming | unique constraints + upserts; Redis event after a successful batch; FastAPI forwards over WebSockets; REST for history/analytics | Done | I: replay leaves 4,817 → 4,817 rows, zero duplicates |

## 4. Architecture (Figure 1)
All boxes exist: three sources, cron ingestor, shared staging volume, RabbitMQ (retry + DLQ), 4 workers, PostgreSQL, Redis + FastAPI, Nginx UI, Prometheus + Pushgateway, Grafana. **Done.**

## 5. Data sources and technology
| Requirement | Status | Notes |
|---|---|---|
| Watchlist of 10–15 companies | Done | 12 by default (`WATCHLIST`) |
| Polling configured to plan limits | Done / Limit | Massive 5 calls/min respected across runs; Finnhub polled each run; HTTP 429 → exponential backoff (U, I) |
| Label data near real-time only where the plan supports it; show each record's source timestamp / age | Done (v2) | ticker states the real poll interval and market open/closed; every price shows an age that keeps updating while the page is open; source badge distinguishes provider vs CSV; volume shows its own date |
| Massive ms timestamps and Finnhub second timestamps normalised to UTC | Done | `common/transform.py` (U) |
| Stack: Python, RabbitMQ, PostgreSQL, Redis, FastAPI/WebSockets, HTML/JS charts on Nginx, Prometheus/Pushgateway/Grafana, Docker Compose | Done | no technology replaced |

## 6. Transformation and database design
| Requirement | Status |
|---|---|
| Reject negative / non-numeric prices and volumes; flag or handle missing values; never fabricate | Done (U) |
| Six tables with the listed constraints | Done (I: tables and unique index checked) |
| `INSERT ... ON CONFLICT`; batch status committed with the outcome | Done (I) |

## 7. Analytics and dashboard
| Feature | Status | Notes |
|---|---|---|
| Latest prices, changes, market cap, rankings, volume | Done | |
| Daily / weekly / monthly % change where history exists | Done | 1D / 1W / 1M columns |
| Top gainers and losers | Done | plus **most active** (v2) |
| Historical performance, multi-company comparison | Done (v2) | comparison now rebased to 0% so lines are comparable; ranges 1W–ALL, 1D/5Y enabled only when data supports them |
| Combined watchlist capitalisation | Done | KPI card |
| Charts: price lines, capitalisation bars, market-share pie, volume bars, gainers/losers tables | Done (v2) | per-stock volume bars and candlesticks added |
| Source values distinguished from calculated; calculated cap labelled; market share defined as share of the watchlist | Done | `*` marks calculated caps; footnote on Markets |
| Dashboard sketch (Figure 2): summary cards, company indicators, history, comparison, live status | Done | |

## 8. Engineering qualities, deployment, monitoring
| Quality | Status | Evidence |
|---|---|---|
| Scalability: 3–4 identical workers, scale with Compose | Done | `deploy.replicas: 4`; Grafana "Processed batches per worker" (v2) |
| Fault tolerance: manual acks, redelivery, DLQ after 3 failures, restart policies | Done | I: SIGKILL test, DLQ test |
| Idempotency | Done | I: replay of every raw file |
| Decoupling | Done | ingestion, queue and storage run independently |
| Observability: worker `/metrics`, Prometheus every 15 s, Pushgateway, Grafana panels/alerts | Done (v2) | see table below |

Grafana panels required by the proposal and alerts:
| Required | v1 | v2 |
|---|---|---|
| worker-up status | single sum | **per-replica UP/DOWN panel added** |
| queue depth | yes | yes (verified against RabbitMQ's real metric names) |
| batches/minute | missing (records/min only) | **added** |
| processed batches per worker | missing | **added** |
| processing latency p95 | yes | yes |
| DLQ count | yes | yes |
| alert: worker down | yes | yes |
| alert: queue backlog | **missing** | **added** (`sp-queue-backlog`, >20 ready for 5 min) |
| alert: growing DLQ | yes (any DLQ message) | yes |
RabbitMQ metrics: Prometheus plugin pinned on through `monitoring/rabbitmq/enabled_plugins` (v2). Dashboards and alert rules load from provisioning files. Verified with a real Prometheus (`promtool check config`, all non-Pushgateway panel and alert queries return data). Grafana itself was not started here.

## 9. Expected outcomes
Containerised multi-source pipeline, raw inputs preserved, validation, safe recovery, no duplicates, WebSocket dashboard: **delivered and tested** except for the items marked Untested. The proposal states "all features are planned work, no results claimed"; `TESTING_REPORT.md` gives the actual results.
