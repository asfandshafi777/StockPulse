// Real-browser end-to-end test of the StockPulse UI (headless Chromium).
// Needs the stack running with data. Env: BASE_URL (default http://localhost:8080),
// MOCK_URL (optional, enables the live-update test: the mock provider's control port),
// E2E_INGEST_CMD (optional shell command that runs the ingestor once).
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
import { execSync } from 'node:child_process';

const BASE = process.env.BASE_URL || 'http://localhost:8080';
const MOCK = process.env.MOCK_URL, INGEST = process.env.E2E_INGEST_CMD;
const results = []; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
const IGNORE = /fonts\.g|image-stock|static\.example|ERR_(NAME|INTERNET|CONNECTION|ADDRESS)|Failed to load resource|net::/;

const browser = await puppeteer.launch({ args: [...chromium.args, '--no-sandbox'], executablePath: await chromium.executablePath(), headless: 'shell' });
async function newPage(w = 1280, h = 900, opts = {}) {
  const page = await browser.newPage(); page.errors = [];
  page.on('pageerror', (e) => page.errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !IGNORE.test(m.text())) page.errors.push('console: ' + m.text()); });
  if (opts.reduced) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.setViewport({ width: w, height: h });
  return page;
}
const go = async (page, route, wait = 1500) => { await page.goto(`${BASE}/#/${route}`, { waitUntil: 'networkidle0', timeout: 30000 }); await page.reload({ waitUntil: 'networkidle0' }); await sleep(wait); };
const scrollAll = (page) => page.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 400) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 100)); } scrollTo(0, 0); });
const labels = (page, id = 's-chart') => page.evaluate((i) => Chart.getChart(i)?.data.labels.length ?? -1, id);

// ---------- 1. every route renders without errors ----------
let page = await newPage();
for (const r of ['home', 'dashboard', 'markets', 'watchlist', 'analytics', 'about', 'stock/AAPL', 'heatmap', 'compare', 'news', 'learn', 'login', 'register']) {
  await go(page, r); await scrollAll(page);
  const len = await page.evaluate(() => document.querySelector('#view').innerText.length);
  check(`route #/${r} renders`, len > 80, `${len} chars`);
}
check('no JS/console errors across all routes (incl. CSP violations)', page.errors.length === 0, page.errors.join(' | ').slice(0, 300));

// ---------- 2. dashboard ----------
await go(page, 'dashboard'); await scrollAll(page);
const dash = await page.evaluate(() => ({
  kpis: document.querySelectorAll('.kpis .kpi').length, idx: document.querySelectorAll('#indices .idx').length,
  cards: document.querySelectorAll('.cards4 .stock').length, movers: document.querySelectorAll('#movers tr.row').length,
  active: document.querySelectorAll('#active tr.row').length, news: document.querySelectorAll('#news-box a.news').length,
  share: Chart.getChart('c-share')?.data.labels.length ?? 0, status: document.querySelector('#ticker-meta').innerText,
  badLinks: [...document.querySelectorAll('a.news')].filter((a) => !/^https?:/.test(a.href)).length,
  relOk: [...document.querySelectorAll('a.news')].every((a) => /noopener/.test(a.rel)),
}));
check('dashboard: 5 KPI cards', dash.kpis === 5); check('dashboard: 3 index cards', dash.idx === 3);
check('dashboard: featured company cards', dash.cards === 4); check('dashboard: gainers+losers rows (5 + 5)', dash.movers === 10, dash.movers);
check('dashboard: most-active rows with volume date', dash.active === 5, dash.active); check('dashboard: news items', dash.news >= 3, dash.news);
check('dashboard: news links are http(s) and noopener', dash.badLinks === 0 && dash.relOk);
check('dashboard: market-share chart has data', dash.share >= 5); check('ticker shows market status + poll interval', /US market (open|closed)/.test(dash.status) && /polled every/.test(dash.status), dash.status);

// ---------- 3. stock page: ranges, candles, zoom, dates ----------
await go(page, 'stock/AAPL', 2000);
const rangeBtns = await page.evaluate(() => [...document.querySelectorAll('#s-ranges .chipbtn')].map((b) => [b.dataset.label, b.disabled]));
check('1D is disabled (no intraday data) with explanation', rangeBtns.find((b) => b[0] === '1D')?.[1] === true && await page.$eval('[data-label="1D"]', (b) => /Intraday/.test(b.title)));
check('5Y disabled when history is shorter than 5 years', rangeBtns.find((b) => b[0] === '5Y')?.[1] === true);
const counts = {};
for (const l of ['1W', '1M', '3M', '6M', '1Y']) { await page.click(`[data-label="${l}"]`); await sleep(900); counts[l] = await labels(page); }
check('selecting ranges changes the dataset (1W<1M<3M<6M<1Y)', counts['1W'] < counts['1M'] && counts['1M'] < counts['3M'] && counts['3M'] < counts['6M'] && counts['6M'] < counts['1Y'], JSON.stringify(counts));
check('1W has ~5 trading days', counts['1W'] >= 4 && counts['1W'] <= 6, counts['1W']);
await page.click('[data-label="3M"]'); await sleep(800);
await page.click('[data-ctype="candle"]'); await sleep(900);
const cand = await page.evaluate(() => { const c = Chart.getChart('s-chart'); const p = c.options.plugins.candles.points; const cv = document.getElementById('s-chart'); const ctx = cv.getContext('2d'); const d = ctx.getImageData(0, 0, cv.width, cv.height).data; let g = 0, r = 0; for (let i = 0; i < d.length; i += 4) { if (d[i + 3] > 200 && d[i] < 50 && d[i + 1] > 140 && d[i + 2] < 100) g++; if (d[i + 3] > 200 && d[i] > 200 && d[i + 1] < 60 && d[i + 2] < 60) r++; } return { n: p?.length, labels: c.data.labels.length, g, r }; });
check('candlestick mode draws candles (green and red pixels)', cand.n === cand.labels && cand.g > 50 && cand.r > 50, JSON.stringify(cand));
await page.click('[data-ctype="line"]'); await sleep(600);
const span0 = await page.evaluate(() => { const x = Chart.getChart('s-chart').scales.x; return x.max - x.min; });
await page.click('[data-zoom="in"]'); await sleep(700);
const span1 = await page.evaluate(() => { const x = Chart.getChart('s-chart').scales.x; return x.max - x.min; });
await page.click('[data-zoom="reset"]'); await sleep(700);
const span2 = await page.evaluate(() => { const x = Chart.getChart('s-chart').scales.x; return x.max - x.min; });
check('zoom in narrows the visible range, reset restores it', span1 < span0 && Math.abs(span2 - span0) < 1, `${span0} → ${span1} → ${span2}`);
const win = await page.evaluate(() => { const d = new Date(); const f = (x) => x.toISOString().slice(0, 10); const a = new Date(d - 30 * 864e5), b = new Date(d - 10 * 864e5); document.getElementById('s-from').value = f(a); document.getElementById('s-to').value = f(b); return [f(a), f(b)]; });
await page.click('#s-apply'); await sleep(1000);
const wl = await page.evaluate(() => { const l = Chart.getChart('s-chart').data.labels; return [l[0], l.at(-1), l.length]; });
check('custom date window is honoured', wl[0] >= win[0] && wl[1] <= win[1] && wl[2] >= 10, JSON.stringify([win, wl]));
await page.click('#s-clear'); await sleep(800);
check('clearing dates returns to the preset range', (await labels(page)) === counts['3M']);

// ---------- 4. alerts (create, validate, persist, delete) ----------
await page.click('[data-act="alert"]'); await sleep(400);
await page.$eval('#al-price', (i) => (i.value = '0'));
await page.click('#al-ok');
check('alert form rejects an invalid price', /greater than zero/.test(await page.$eval('#al-err', (e) => e.textContent)));
const px = await page.evaluate(() => Number(document.querySelector('#st-head [data-price]').textContent.replace(/,/g, '')));
await page.$eval('#al-price', (i, v) => (i.value = v), String((px * 0.5).toFixed(2)));
await page.select('#al-dir', 'above'); await page.click('#al-ok'); await sleep(600);
const arow = await page.evaluate(() => document.querySelector('[data-alerts="AAPL"]').innerText);
check('alert is listed and fires immediately when already satisfied', /AAPL/.test(arow) && /triggered/.test(arow), arow.replace(/\s+/g, ' '));
await page.reload({ waitUntil: 'networkidle0' }); await sleep(1200);
check('alerts survive a reload (saved in the browser)', /AAPL/.test(await page.$eval('[data-alerts="AAPL"]', (e) => e.innerText)));
await page.click('[data-del-alert]'); await sleep(300);
check('alert can be removed', /No alerts yet/.test(await page.$eval('[data-alerts="AAPL"]', (e) => e.innerText)));
await page.click('[data-act="alert"]'); await sleep(300); await page.keyboard.press('Escape'); await sleep(400);
check('modal closes with Escape', await page.$eval('#modal', (m) => m.classList.contains('hidden')));

// ---------- 5. markets: filter, sort, quick filters, watchlist ----------
await go(page, 'markets');
const total = await page.$$eval('#m-table tr.row', (r) => r.length);
await page.type('#m-q', 'micro'); await sleep(300);
check('markets text filter', (await page.$$eval('#m-table tr.row', (r) => r.length)) === 1);
await page.$eval('#m-q', (i) => { i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); });
await page.click('[data-quick="gainers"]'); await sleep(300);
const gainersOk = await page.$$eval('#m-table tr.row', (rows) => rows.every((r) => r.querySelector('.chip.up')));
check('"Gainers" quick filter shows only gainers', gainersOk);
await page.click('[data-quick="all"]'); await sleep(200);
await page.click('th[data-k="price"]'); await sleep(300);
const asc = await page.$$eval('#m-table tr.row b[data-price]', (b) => b.map((x) => Number(x.textContent.replace(/,/g, ''))));
check('sorting by price ascending', asc.every((v, i) => i === 0 || v >= asc[i - 1]) && asc.length === total);
await page.click('[data-star="MSFT"]'); await sleep(200);
await go(page, 'watchlist');
check('starred company appears in watchlist', /MSFT/.test(await page.$eval('#view', (v) => v.innerText)));
await page.evaluate(() => localStorage.removeItem('sp_watch'));

// ---------- 6. header search + theme ----------
await go(page, 'dashboard');
await page.type('#search', 'tesl'); await sleep(300);
check('search suggestions appear', (await page.$$eval('#suggest a', (a) => a.length)) >= 1);
await page.keyboard.press('Enter'); await sleep(1200);
check('Enter on a suggestion opens the stock page', page.url().endsWith('#/stock/TSLA'), page.url());
const bg1 = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
await page.click('#user-btn'); await page.click('#theme-btn'); await sleep(500);
const bg2 = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
check('dark theme toggle changes the page colours', bg1 !== bg2 && await page.evaluate(() => document.documentElement.dataset.theme === 'dark'));
check('charts re-theme in dark mode', await page.evaluate(() => Chart.defaults.color !== '#666666'));
await page.click('#theme-btn'); await sleep(300);   // the menu is still open from the step above

// ---------- 7. analytics comparison ----------
await go(page, 'analytics', 2500);
const cmp = await page.evaluate(() => ({ sets: Chart.getChart('a-cmp')?.data.datasets.length, first: Chart.getChart('a-cmp')?.data.datasets[0].data.find((v) => v != null) }));
check('analytics comparison draws 3 series rebased to 0%', cmp.sets === 3 && cmp.first === 0, JSON.stringify(cmp));
await page.click('[data-mode="price"]'); await sleep(1500);
check('comparison can switch to absolute prices', (await page.evaluate(() => Chart.getChart('a-cmp').data.datasets[0].data.find((v) => v != null))) > 10);
check('sector / cap / volume charts present', await page.evaluate(() => ['a-sector', 'a-cap', 'a-vol'].every((i) => Chart.getChart(i))));
check('pipeline health table lists batches', (await page.$$eval('#pipe tr', (r) => r.length)) > 4);

// ---------- 8. reduced motion ----------
const rm = await newPage(1280, 900, { reduced: true });
await go(rm, 'dashboard');
check('prefers-reduced-motion disables animations', await rm.evaluate(() => getComputedStyle(document.querySelector('#view')).animationName === 'none' && getComputedStyle(document.querySelector('.cards4 .stock')).animationName === 'none'));
await rm.close();

// ---------- 9. responsive: tablet + mobile ----------
for (const [w, h, name] of [[820, 1100, 'tablet'], [390, 844, 'mobile']]) {
  const p = await newPage(w, h);
  for (const r of ['dashboard', 'markets', 'stock/AAPL', 'analytics', 'watchlist', 'about']) {
    await go(p, r, 1200); await scrollAll(p);
    const o = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }));
    check(`${name}: no horizontal page overflow on #/${r}`, o.sw <= o.iw + 1, `${o.sw} vs ${o.iw}`);
  }
  if (name === 'mobile') {
    await go(p, 'dashboard');
    const hidden = await p.$eval('#main-nav', (n) => getComputedStyle(n).display === 'none');
    await p.click('#menu-btn'); await sleep(300);
    const shown = await p.$eval('#main-nav', (n) => getComputedStyle(n).display !== 'none');
    check('mobile: menu button opens the navigation', hidden && shown);
    await p.click('#main-nav a[data-route="watchlist"]'); await sleep(900);
    check('mobile: navigating closes the menu and changes page', page && p.url().endsWith('#/watchlist') && await p.$eval('#main-nav', (n) => getComputedStyle(n).display === 'none'));
  }
  check(`${name}: no console errors`, p.errors.length === 0, p.errors.join(' | ').slice(0, 200));
  await p.close();
}

// ---------- 10. live update over WebSocket (needs mock control + ingest command) ----------
if (MOCK && INGEST) {
  const lp = await newPage(1280, 700);
  await go(lp, 'stock/NVDA', 2500);
  const p0 = await lp.evaluate(() => Number(document.querySelector('#st-head [data-price]').textContent.replace(/,/g, '')));
  await lp.click('[data-act="alert"]'); await sleep(300);
  await lp.$eval('#al-price', (i, v) => (i.value = v), String((p0 * 1.01).toFixed(2)));
  await lp.select('#al-dir', 'above'); await lp.click('#al-ok'); await sleep(500);
  check('live: alert waiting before the price moves', /waiting/.test(await lp.$eval('[data-alerts="NVDA"]', (e) => e.innerText)));
  await lp.evaluate(() => scrollTo(0, 400)); const y0 = await lp.evaluate(() => scrollY);
  const range0 = await lp.evaluate(() => Chart.getChart('s-chart').data.labels.length);
  execSync(`curl -s "${MOCK}/_ctl/bump?factor=1.05"`); execSync(INGEST, { stdio: 'ignore', shell: '/bin/sh' });
  await sleep(9000);
  const live = await lp.evaluate(() => ({ y: scrollY, price: Number(document.querySelector('#st-head [data-price]').textContent.replace(/,/g, '')), n: Chart.getChart('s-chart')?.data.labels.length, alert: document.querySelector('[data-alerts="NVDA"]').innerText, toast: document.querySelector('#toast').innerText, bell: document.querySelector('#bell-count').innerText }));
  check('live: price updated without reloading', live.price > p0 * 1.03, `${p0} → ${live.price}`);
  check('live: scroll position and chart range preserved', Math.abs(live.y - y0) < 5 && live.n === range0, `scroll ${y0}→${live.y}, points ${range0}→${live.n}`);
  check('live: price alert triggered by the pushed update', /triggered/.test(live.alert), live.alert.replace(/\s+/g, ' '));
  check('live: notification bell counts events', Number(live.bell) >= 1, live.bell);
  execSync(`curl -s "${MOCK}/_ctl/bump?factor=1"`);
  check('live: no errors', lp.errors.length === 0, lp.errors.join(' | ').slice(0, 200));
  await lp.close();
} else console.log('SKIP  live-update test (set MOCK_URL and E2E_INGEST_CMD)');

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
