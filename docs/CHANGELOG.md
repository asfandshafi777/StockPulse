# Changelog

## v2.2 (29 Nov 2026) - motion layer, more graphs, faster interactions
Identity unchanged. No page, endpoint or feature was removed.

### Defects found and fixed
| # | Problem | Fix |
|---|---|---|
| 1 | **Hovering any chart threw `this._fn is not a function`** (v2.0/v2.1): `applyChartTheme` replaced Chart.js's whole animation defaults object | merged into the existing defaults; regression test added |
| 2 | Every navigation and live refresh glided to the top because `html` has `scroll-behavior:smooth` | route and refresh scrolls are now instant |
| 3 | Source lookup in the main query (`ENRICHED`) sorted every stored row of a symbol: 370 ms on 310,000 rows, 3.9 s on a cold first request | rewritten to use the existing `(symbol, ts DESC)` index: 1-2 ms warm, 137 ms cold |
| 4 | Stock history was recomputed on every request | cached per symbol and window, cleared by the same batch event |
| 5 | A chart-loading shimmer could extend past its card and create sideways scrolling | clipped; hidden when a chart shows an empty-state message |

### Performance
- Charts below the fold are drawn when they are about to be seen (and in an idle moment a few seconds later), instead of all at once on load.
- Chart libraries are downloaded into the cache in the background without being executed, so the later click has no network wait and no parsing spike.
- Hovering, focusing or touching a link prefetches the page code and data it needs.
- Client cache for dashboard data (30 s) is cleared by every live batch; markets rows are built once per data version and re-used while filtering and sorting; typing coalesces to one render per frame.
- `content-visibility:auto` on long landing sections; chart pixel ratio capped at 2.
- Tried and rejected: a custom tree-shaken Chart.js build saved only about 9% (the core dominates), not worth the risk.

### Motion (transform and opacity only; all disabled by `prefers-reduced-motion`)
Top progress bar (only appears if a page takes more than 140 ms), glass header that compresses on scroll, button shine and press feedback, card and KPI lift, row slide, star pop, staggered scroll reveals, count-up numbers, shimmer skeletons and chart placeholders, content fade-in when async cards arrive, line-chart wipe-in, SVG trend area on the landing page, slow aurora behind the hero, parallax hero artwork, back-to-top button.

### New graphs (all from stored data; nothing is drawn when data is missing)
Dashboard: sector performance bars, day change by company, returns comparison with 1W/1M/3M/6M/YTD switch, heatmap sector filter. Analytics: market cap by sector, **risk versus return** scatter (annualised volatility from stored daily closes against stored return). Compare: returns by period. Watchlist: day-change bars. Home: trend area. Charts share one tooltip style, rounded bars, a dashed hover guide on line charts, and a wipe-in animation.

### API
`/api/market/performance` now also returns `volatility` per company (null when fewer than 20 stored daily returns).

### Tests
51 unit tests, browser suites `e2e.mjs`, `e2e_v21.mjs`, new `e2e_v22.mjs`.

---

## v2.1 (29 Nov 2026) - website upgrade, performance, locked accounts
Identity unchanged: palette, Inter, card style, top navigation and the stock-chart background are the same. No existing page, endpoint or feature was removed.

### Defects found and fixed
| # | Problem | Fix |
|---|---|---|
| 1 | `inbox/sample_stocks.csv` (promised by the README and used by a unit test) did not exist, so the CSV demo and one unit test failed; a stale processed copy sat in `inbox/processed/` | sample restored to `inbox/`, test reads the pristine `sample_data/` copy, stale file removed |
| 2 | **`.env` and `.env.txt` with 32- and 40-character API keys were inside the v2 ZIP** although the v2.0 notes say they were removed | both excluded from this delivery. **Rotate both keys** (Finnhub and Massive) if that ZIP was shared |
| 3 | A slow page request could finish after the user had navigated elsewhere and paint the old page over the new one | every navigation carries a sequence number; stale results are discarded |
| 4 | Unknown routes silently showed the dashboard | real 404 page |
| 5 | Sparkline query re-ran every 5 s while anyone had the dashboard open, and grew with every stored quote (310,000 rows: 450 ms) | cache lives until the next committed batch (the existing Redis event clears it) and is pre-warmed; `idx_stock_daily` index added (sparklines 450 ms -> 118 ms, with the 75-day window 85 ms) |
| 6 | The theme was applied after first paint (flash for dark-mode users) | tiny `boot.js` applies it before paint |
| 7 | Mobile menu opened at a fixed 66 px offset and broke when the header wrapped | anchored to the header |

### Performance
- Chart.js, Hammer and the zoom plugin (about 80 KB gzipped) load only on pages with charts; the landing page needs none of them.
- Inter is self-hosted (48 KB, cached for a year) instead of render-blocking Google Fonts CSS plus two third-party connections; CSP tightened accordingly.
- `pages.js` (landing, learn, compare, news, heatmap, sign-in) is loaded on demand.
- Dashboard data arrives in one `/api/dashboard/bundle` request instead of five.
- Nginx: pre-compressed assets (`gzip_static`), `immutable` caching for `/vendor` and `/fonts`, revalidation (ETag) for app code, security headers kept on every response.

### New
Landing page; header dropdowns (Markets, Analytics, Learn) with keyboard, hover and mobile support; dashboard trend, breadth, heatmap, volume chart, historical performance, watchlist insights, market insights; Sector heatmap; Compare page; News page; Learn (guides, glossary, FAQ); Analytics > Historical performance; locked Sign in / Create account; full footer; 404 page; animations (route transitions, staggered cards, count-up numbers, hero artwork, dropdowns) disabled by `prefers-reduced-motion`. New API: `/api/market/trend`, `/api/market/performance`, `/api/dashboard/bundle`; `/api/meta` now includes optional footer details.

### Tests
48 unit tests (8 new for the analytics maths), 65 legacy browser checks (updated for 5+5 movers) and 59 new browser checks.

---

## v2.0 (28 Nov 2026)

The audit started from the delivered v1.3 project and the proposal. v1's pipeline was already sound and was kept; v2 completes the proposal's gaps, fixes the defects below and adds the requested features. The visual theme was preserved (colours, fonts, card style, top navigation, page layouts).

## Errors fixed
| # | Problem | Root cause | Fix |
|---|---|---|---|
| 1 | A real `.env` with API keys shipped inside the ZIP | file included in the archive | removed; `.env.example` rewritten; project scanned for leftover secret values (none); README tells you to rotate the keys if the ZIP was shared |
| 2 | Grafana lacked "batches/minute" and "processed batches per worker"; no queue-backlog alert (all required by proposal §8) | not built | panels and `sp-queue-backlog` alert added; per-replica worker status panel; failed-batches panel now shows 0 instead of "no data" |
| 3 | RabbitMQ metrics depended on the image default | plugin enablement implicit | `enabled_plugins` file mounted explicitly |
| 4 | Two overlapping cron runs could spend the same API budget twice | no run lock | `flock`-based lock; second run exits (integration-tested) |
| 5 | HTTP 429 gave up immediately | no in-run backoff | exponential backoff 2 s / 4 s (honours `Retry-After`) |
| 6 | Charts drew two points on one day when Massive and Finnhub both covered it; sparklines too | history query returned both sources | one point per calendar day, final end-of-day bar preferred |
| 7 | Every live update scrolled the page to the top and reset the chart range | whole page re-rendered on each WebSocket push | numbers refresh in place (scroll, range and chart kept); chart only reloaded on navigation |
| 8 | Volume of the previous session shown beside today's price with no date | latest-known volume carried over silently | `market_analytics.volume_ts` stored and displayed |
| 9 | Displayed ages ("5 min ago") never advanced while a page stayed open | rendered once | a local timer keeps them correct |
| 10 | Ticker claimed "near real-time · delayed prices" regardless of reality | static text | shows real market open/closed state and the configured poll interval |
| 11 | "Data-quality note: missing volume" on every Finnhub quote | expected condition reported as a problem | not shown for quotes |
| 12 | Dashboard overflowed horizontally on phones ("Most actively traded") | table not in a scroll container | wrapped; grid children `min-width:0` |
| 13 | Brand text "Stock Pulse" wrapped onto two lines | no `nowrap` | fixed |
| 14 | Charts ignored dark mode colours | Chart.js defaults | chart text/grid colours follow the theme |
| 15 | Company logos depended on one third-party host | hard-coded URL | provider logo URL stored from the company profile, host as fallback, then initials |
| 16 | Inline event handlers prevented a strict CSP | handlers in HTML strings | delegated listeners; CSP header added |
| 17 | Upgraded installs would wait up to 7 days for new profile fields | refresh timestamps | one-time migration forces a profile refresh |

## New features
- **Dashboard:** market indices (SPY/QQQ/DIA proxies, labelled), market open/closed, most actively traded, market news with source and date.
- **Stock page:** company profile (logo, exchange, sector, country, currency, IPO date, shares, website, description); ranges 1W–ALL (1D/5Y only when data supports them); line/candlestick; volume bars; zoom/pan/reset; custom date window; company news; price alerts; watchlist button.
- **Markets:** quick filters (all / gainers / losers / my watchlist).
- **Analytics:** comparison rebased to 0% with a price toggle; 1M–1Y ranges.
- **Price alerts:** modal form with validation, list on the stock and Watchlist pages, notification bell and toast, optional desktop notification if the browser permission was already granted.
- **Backend:** `/api/meta`, `/api/market/indices`, `/api/market/status`, `/api/news`, `/api/stocks/{symbol}/news`, `from`/`to` history window, most-active movers; provider module with Redis cache, stale-copy fallback and key scrubbing; gzip; short read cache invalidated on new data.
- **Pipeline:** company profile fields carried through parsers → sanitised transform → upserts (URLs restricted to http(s), text stripped of markup).
- **Motion:** page transitions, staggered cards, price-change flash, popover/modal/menu transitions, skeleton loaders, scroll reveal, button feedback; all disabled for reduced motion.
- **Tests:** 40 unit, 35 integration, 64 browser checks; mock providers.
- **Docs:** README, compliance report, testing report, this changelog.

## Files changed (main)
`api/main.py`, `api/providers.py` (new), `api/Dockerfile`, `api/requirements.txt`, `common/parsers.py`, `common/transform.py`, `common/quota.py`, `db/init.sql`, `worker/worker.py`, `ingestor/ingest.py`, `frontend/app.js`, `frontend/style.css`, `frontend/index.html`, `frontend/nginx.conf`, `frontend/vendor/` (zoom plugin, Hammer.js), `monitoring/grafana/*`, `monitoring/rabbitmq/enabled_plugins` (new), `docker-compose.yml`, `.env.example`, `tests/*`, `docs/*`, `README.md`.
Original v1 files were backed up before editing (your uploaded ZIP is the pristine copy).
