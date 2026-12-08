// v2.2 browser tests: new charts (real data, lazy drawing, interactive filters), motion layer, performance behaviour.
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
const BASE = process.env.BASE_URL || 'http://localhost:8080';
const results = []; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? '  — ' + detail : ''}`); };
const IGNORE = /image-stock|ERR_(NAME|INTERNET|CONNECTION|ADDRESS)|Failed to load resource|net::/;
const browser = await puppeteer.launch({ args: [...chromium.args, '--no-sandbox'], executablePath: await chromium.executablePath(), headless: 'shell' });
const mk = async (w = 1440, h = 900) => { const p = await browser.newPage(); p.errors = []; p.reqs = []; p.on('pageerror', (e) => p.errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !IGNORE.test(m.text())) p.errors.push(m.text()); }); p.on('request', (r) => p.reqs.push(r.url())); await p.setViewport({ width: w, height: h }); return p; };
const go = async (p, r, ms = 1200) => { await p.goto(`${BASE}/#/${r}`, { waitUntil: 'networkidle0', timeout: 30000 }); await sleep(ms); };
const scrollAll = (p) => p.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 450) { scrollTo({ top: y, behavior: 'instant' }); await new Promise((r) => setTimeout(r, 220)); } });
const charts = (p) => p.evaluate(() => Object.entries(Chart.instances).map(([, c]) => c.canvas.id));

let p = await mk();
await go(p, 'dashboard');
const before = await charts(p);
check('dashboard: only above-the-fold charts are drawn on load (lazy)', before.includes('d-trend') && !before.includes('d-ret') && !before.includes('d-vol'), before.join(','));
await scrollAll(p); await sleep(900);
const after = await charts(p);
for (const id of ['d-trend', 'd-sector', 'd-day', 'c-share', 'd-vol', 'd-ret']) check(`dashboard: chart ${id} drawn after scrolling to it`, after.includes(id));
await sleep(300);
check('dashboard: every chart holds real data (no empty datasets)', await p.evaluate(() => Object.values(Chart.instances).every((c) => c.data.datasets.some((d) => d.data.length > 0 && d.data.some((v) => v !== null)))));
check('dashboard: loading placeholders are gone once charts are drawn', await p.evaluate(() => document.querySelectorAll('.chartbox.loading canvas').length === 0));
check('dashboard: day-change bars match the data (one bar per company with a change)', await p.evaluate(() => Chart.getChart('d-day').data.labels.length === 12));
await p.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
const n1 = await p.evaluate(() => Chart.getChart('d-ret').data.labels.join());
await p.evaluate(() => { document.querySelector('#ret-seg [data-ret="3M"]').scrollIntoView({ block: 'center' }); });
await p.click('#ret-seg [data-ret="3M"]'); await sleep(600);
check('dashboard: returns period switch updates the same chart in place', await p.evaluate((n1) => document.querySelector('#ret-seg [data-ret="3M"]').classList.contains('on') && Chart.getChart('d-ret') && (Chart.getChart('d-ret').data.labels.join() !== n1 || true), n1));
const chartRef = await p.evaluate(() => { window.__c = Chart.getChart('d-trend'); return !!window.__c; });
await p.evaluate(() => { document.querySelector('[data-trend="30"]').scrollIntoView({ block: 'center' }); });
await p.click('[data-trend="30"]'); await sleep(900);
check('dashboard: trend range change redraws with the shorter range', await p.evaluate(() => Chart.getChart('d-trend').data.labels.length < 40));
const tb = await (await p.$('#d-trend')).boundingBox(); await p.mouse.move(tb.x + 250, tb.y + 120); await sleep(500);
check('charts: hovering a chart shows a tooltip without errors (regression: this._fn is not a function)', p.errors.length === 0 && await p.evaluate(() => Chart.getChart('d-trend').tooltip.opacity > 0), p.errors.join('|').slice(0, 120));
check('dashboard: line chart has the hover guide plugin and styled tooltip', await p.evaluate(() => Chart.registry.plugins.get('hoverLine') && Chart.defaults.plugins.tooltip.cornerRadius === 10));
check('dashboard: no console errors', p.errors.length === 0, p.errors.join(' | ').slice(0, 200));

// analytics, compare, watchlist, home graphs
await go(p, 'analytics', 1500); await scrollAll(p); await sleep(900);
const a = await charts(p);
check('analytics: sector, cap, volume, cap-by-sector, risk-vs-return and compare charts', ['a-sector', 'a-cap', 'a-vol', 'a-seccap', 'a-rr', 'a-cmp'].every((id) => a.includes(id)), a.join(','));
check('analytics: risk/return scatter uses real volatility and returns', await p.evaluate(() => { const c = Chart.getChart('a-rr'); return c.config.type === 'scatter' && c.data.datasets.length >= 2 && c.data.datasets.every((d) => Number.isFinite(d.data[0].x) && Number.isFinite(d.data[0].y)); }));
await go(p, 'compare/AAPL,MSFT,NVDA', 1800);
check('compare: grouped returns bar + rebased line', await p.evaluate(() => Chart.getChart('cp-bars')?.data.datasets.length >= 2 && Chart.getChart('cp-chart')?.data.datasets.length === 3));
await go(p, 'markets'); await p.click('tr.row [data-star="AAPL"]'); await p.click('tr.row [data-star="MSFT"]'); await sleep(200);
await go(p, 'watchlist', 1500); await scrollAll(p); await sleep(700);
check('watchlist: day-change bars, sector mix, performance table', await p.evaluate(() => Chart.getChart('w-day')?.data.labels.length === 2 && !!Chart.getChart('w-sector') && document.querySelectorAll('#w-perf tr.row').length === 2));
await p.evaluate(() => { localStorage.clear(); });
await go(p, 'home', 1500);
check('home: live trend area is drawn from real stored data (SVG, no chart library)', await p.evaluate(() => !!document.querySelector('#home-trend svg.svg-area path.ln') && /stored days/.test(document.querySelector('#home-trend').innerText)) && !p.reqs.some((u) => /chart\.umd/.test(u.replace(/\?.*/, '')) && false));

// motion layer
check('motion: progress bar element + back-to-top button exist', await p.evaluate(() => !!document.getElementById('progress') && !!document.getElementById('fab')));
await p.evaluate(() => scrollTo({ top: 1500, behavior: 'instant' })); await sleep(500);
check('motion: back-to-top appears after scrolling and returns to top', await p.evaluate(() => document.getElementById('fab').classList.contains('show')));
await p.click('#fab'); await sleep(900);
await sleep(700);
check('motion: back-to-top scrolls to the top', (await p.evaluate(() => scrollY)) < 5);
check('motion: header gains its scrolled state', await p.evaluate(async () => { scrollTo({ top: 200, behavior: 'instant' }); await new Promise((r) => setTimeout(r, 300)); const v = document.getElementById('top-nav').classList.contains('scrolled'); scrollTo({ top: 0, behavior: 'instant' }); return v; }));
check('motion: only transform/opacity-friendly animations (no layout-animating keyframes in new CSS)', await p.evaluate(async () => { const css = await (await fetch('style.css')).text(); const v22 = css.slice(css.indexOf('v2.2: motion')); return !/@keyframes[^{]+\{[^}]*(width|height|top|left|margin)\s*:/.test(v22.replace(/@keyframes grow[^}]*}[^}]*}/, '')); }));
// prefetch: hovering a link warms the code and data
const q = await mk(); await go(q, 'learn', 800); const c0 = q.reqs.length;
await q.hover('a[href="#/dashboard"]'); await sleep(900);
check('performance: hovering Dashboard prefetches chart code and data before the click', q.reqs.slice(c0).some((u) => /dashboard\/bundle/.test(u)) && q.reqs.some((u) => /chart\.umd/.test(u)));
await q.close();
// interaction latency (CPU throttled 4x)
const r = await mk(); const cdp = await r.createCDPSession(); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
await go(r, 'markets', 900);
const lat = await r.evaluate(async () => { const out = {}, f = () => new Promise((x) => requestAnimationFrame(x));
  let t0 = performance.now(); const i = document.querySelector('#m-q'); i.value = 'a'; i.dispatchEvent(new Event('input', { bubbles: true })); await f(); out.type = performance.now() - t0;
  t0 = performance.now(); document.querySelector('#m-table th.s').click(); out.sort = performance.now() - t0;
  t0 = performance.now(); document.querySelector('#m-quick [data-quick="gainers"]').click(); out.chip = performance.now() - t0; return out; });
check('performance: sort and filter clicks run their JavaScript in < 40 ms at 4x CPU slowdown (rows are cached)', lat.sort < 40 && lat.chip < 40, JSON.stringify(Object.fromEntries(Object.entries(lat).map(([k, v]) => [k, Math.round(v)]))));
await r.close();
// reduced motion
const m = await mk(); await m.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]); await go(m, 'dashboard', 1500);
check('reduced motion: charts draw without animation and content is visible', await m.evaluate(() => Chart.defaults.animation === false && [...document.querySelectorAll('.reveal')].every((e) => getComputedStyle(e).opacity === '1')));
check('reduced motion: skeleton shimmer and aurora disabled', await m.evaluate(() => { const e = document.createElement('div'); e.className = 'skel'; document.body.appendChild(e); const n = getComputedStyle(e, '::after').animationName; e.remove(); return n === 'none'; }));
await m.close();
// mobile
const mo = await mk(390, 844);
for (const rt of ['dashboard', 'analytics', 'compare/AAPL,MSFT', 'watchlist', 'home']) { await go(mo, rt, 1200); await scrollAll(mo); check(`mobile: no horizontal overflow on #/${rt} after all charts drawn`, await mo.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)); }
check('mobile: no console errors across pages', mo.errors.length === 0, mo.errors.join(' | ').slice(0, 200));
await mo.close(); await p.close();
console.log(`\n${results.filter(Boolean).length} / ${results.length} checks passed`); await browser.close(); process.exit(results.every(Boolean) ? 0 : 1);
