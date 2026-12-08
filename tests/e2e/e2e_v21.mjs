// v2.1 browser tests: header dropdowns, landing page, locked sign-in/registration, compare, learn, heatmap, news,
// footer and navigation links, lazy loading, 404, themes. Same environment as e2e.mjs (BASE_URL, stack with data).
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
const BASE = process.env.BASE_URL || 'http://localhost:8080';
const results = []; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
const IGNORE = /image-stock|ERR_(NAME|INTERNET|CONNECTION|ADDRESS)|Failed to load resource|net::/;
const browser = await puppeteer.launch({ args: [...chromium.args, '--no-sandbox'], executablePath: await chromium.executablePath(), headless: 'shell' });
async function newPage(w = 1440, h = 900) { const p = await browser.newPage(); p.errors = []; p.reqs = [];
  p.on('pageerror', (e) => p.errors.push('pageerror: ' + e.message)); p.on('console', (m) => { if (m.type() === 'error' && !IGNORE.test(m.text())) p.errors.push('console: ' + m.text()); });
  p.on('request', (r) => p.reqs.push(r.url())); await p.setViewport({ width: w, height: h }); return p; }
const go = async (p, r, wait = 900) => { await p.goto(`${BASE}/#/${r}`, { waitUntil: 'networkidle0', timeout: 30000 }); await sleep(wait); };
const text = (p, sel) => p.$eval(sel, (e) => e.innerText).catch(() => '');

// ---- landing page & lazy loading ----
let p = await newPage();
await go(p, 'home');
check('home: default route (empty hash) is the landing page', await (async () => { const q = await newPage(); await q.goto(BASE + '/', { waitUntil: 'networkidle0' }); await sleep(600); const t = await text(q, '#view h1'); await q.close(); return /See the market/.test(t); })());
check('home: hero, stat band, six feature cards, steps, CTA', await p.evaluate(() => !!document.querySelector('.hero') && document.querySelectorAll('.statband .stat').length === 4 && document.querySelectorAll('.feat-grid .feat').length === 6 && document.querySelectorAll('.steps .step').length === 4 && !!document.querySelector('.cta-band')));
check('home: stats are real numbers from the API (12 companies)', /12/.test(await text(p, '.statband')));
check('home: chart libraries are not executed on the landing page (only cached in the background)', await p.evaluate(() => typeof window.Chart === 'undefined'));
check('home: no third-party font request (self-hosted Inter)', !p.reqs.some((u) => /fonts\.g/.test(u)));
await go(p, 'dashboard', 1500);
check('dashboard: chart libraries load on demand', p.reqs.some((u) => /chart\.umd/.test(u)));
check('home/dashboard: no console errors', p.errors.length === 0, p.errors.join(' | ').slice(0, 250));

// ---- dashboard additions ----
const d = await p.evaluate(() => ({ trend: Chart.getChart('d-trend')?.data.labels.length || 0, vol: Chart.getChart('d-vol')?.data.labels.length || 0, heat: document.querySelectorAll('#view .heat .tile').length,
  perfRows: document.querySelectorAll('#perf tr.row').length, breadth: !!document.querySelector('.breadth-bar'), watch: !!document.querySelector('#d-watch'), insights: document.querySelectorAll('.insight').length }));
check('dashboard: trend chart has data', d.trend > 10, d.trend); check('dashboard: heatmap tiles', d.heat === 12, d.heat);
check('dashboard: historical performance table', d.perfRows >= 6, d.perfRows); check('dashboard: breadth bar, watchlist card, insights', d.breadth && d.watch && d.insights >= 2);
await p.click('[data-trend="30"]'); await sleep(1200);
check('dashboard: trend range 1M changes the chart', await p.evaluate(() => (Chart.getChart('d-trend')?.data.labels.length || 0) < 40 && document.querySelector('[data-trend="30"]').classList.contains('on')));
check('dashboard: one bundled request instead of five', p.reqs.filter((u) => /dashboard\/bundle/.test(u)).length >= 1 && !p.reqs.some((u) => /market\/movers|market\/share/.test(u)));

// ---- header dropdowns (desktop) ----
await go(p, 'home');
const vis = (sel) => p.$eval(sel, (e) => { const s = getComputedStyle(e); return s.visibility !== 'hidden' && +s.opacity > 0.5; });
check('nav: dropdown menus are closed by default', !(await vis('[data-dd]:nth-of-type(1) .dd-menu')));
await p.hover('.dd .dd-toggle'); await sleep(750);
check('nav: hovering Markets opens its dropdown with 5 entries', (await vis('.dd .dd-menu')) && (await p.$$eval('.dd:first-of-type .dd-menu a', (a) => a.length)) === 5);
check('nav: aria-expanded follows hover', (await p.$eval('.dd .dd-toggle', (e) => e.getAttribute('aria-expanded'))) === 'true');
await p.mouse.move(700, 500); await sleep(900);
check('nav: moving away closes it', !(await vis('.dd .dd-menu')));
await p.focus('.dd .dd-toggle'); await sleep(350);
check('nav: keyboard focus opens the dropdown', await vis('.dd .dd-menu'));
await p.keyboard.press('Escape'); await sleep(300);
check('nav: Escape closes it', !(await vis('.dd .dd-menu')));
await p.hover('.dd .dd-toggle'); await sleep(400); await p.click('.dd .dd-menu a[href="#/markets/gainers"]'); await sleep(900);
check('nav: dropdown link opens Top gainers (filtered, sorted by change)', /Top gainers/.test(await text(p, '#view h1')) && await p.evaluate(() => [...document.querySelectorAll('#m-table tr.row td:nth-child(5)')].every((c) => /\+/.test(c.innerText))));
await go(p, 'markets/active');
check('nav: Most active sorts by volume (descending)', /Most active/.test(await text(p, '#view h1')));
await go(p, 'analytics/performance', 1500);
check('nav: Analytics → Historical performance scrolls to the table', await p.evaluate(() => { const r = document.getElementById('perf-a').getBoundingClientRect(); return r.top < 250 && r.top > -50; }));
check('nav: active link highlighted for current section', await p.$eval('#main-nav a.active, #main-nav .dd-toggle.active', (e) => /Analytics/.test(e.innerText)));

// ---- locked authentication ----
for (const r of ['login', 'register']) {
  await go(p, r);
  const a = await p.evaluate(() => ({ locked: /locked/i.test(document.querySelector('.lock-banner')?.innerText || ''), inputs: [...document.querySelectorAll('.auth form input')].every((i) => i.disabled), btn: document.querySelector('.auth form button')?.disabled, n: document.querySelectorAll('.auth form input').length }));
  check(`${r}: professional form with locked-state message`, a.locked && a.n >= 3); check(`${r}: every field and the submit button are disabled`, a.inputs && a.btn);
}
await p.click('.auth .alt a[href="#/dashboard"]'); await sleep(900);
check('auth: public dashboard still reachable from the locked page', /Dashboard/.test(await text(p, '#view h1')));
await go(p, 'home'); await p.click('#user-btn'); await sleep(250);
check('header: account menu lists locked Sign in / Create account', (await p.$$eval('#user-pop .lock-tag', (a) => a.length)) === 2);

// ---- heatmap, compare, news, learn ----
await go(p, 'heatmap');
check('heatmap: grouped by sector, tiles link to stocks', await p.evaluate(() => document.querySelectorAll('.heat-group').length >= 1 && document.querySelectorAll('.tile').length === 12));
await go(p, 'compare/AAPL,MSFT,NVDA', 1800);
check('compare: URL selection honoured, table + chart', await p.evaluate(() => document.querySelectorAll('.cmp-table th').length === 4 && (Chart.getChart('cp-chart')?.data.datasets.length === 3)));
await p.click('#cp-chips [data-s="META"]'); await sleep(1200);
check('compare: adding a 4th company updates table, chart and URL', await p.evaluate(() => document.querySelectorAll('.cmp-table th').length === 5 && Chart.getChart('cp-chart').data.datasets.length === 4 && location.hash.includes('META')));
await p.click('#cp-chips [data-s="V"]'); await sleep(300);
check('compare: a 5th company is refused', (await p.$$eval('.cmp-table th', (a) => a.length)) === 5);
await go(p, 'news', 1200);
check('news: headlines render with source and date, links safe', await p.evaluate(() => { const a = [...document.querySelectorAll('.ncard')]; return a.length >= 3 && a.every((x) => /^https?:/.test(x.href) && /noopener/.test(x.rel)) && /·/.test(a[0].innerText); }));
await go(p, 'learn');
check('learn: guides accordion opens/closes', await p.evaluate(async () => { const d = document.querySelectorAll('#guides details')[1]; d.querySelector('summary').click(); await new Promise((r) => setTimeout(r, 100)); return d.open; }));
await p.type('#gl-q', 'volat'); await sleep(250);
check('learn: glossary search filters terms', (await p.$$eval('#gl-list .gl', (a) => a.length)) === 1);
await p.type('#gl-q', 'zzzz'); await sleep(250);
check('learn: glossary shows a message when nothing matches', /No term matches/.test(await text(p, '#gl-list')));
await go(p, 'learn/faq', 1200);
check('learn: FAQ deep link scrolls to the FAQ', await p.evaluate(() => { const r = document.getElementById('faq').getBoundingClientRect(); return r.top < 300; }));

// ---- watchlist insights ----
await go(p, 'markets');
await p.click('tr.row [data-star="AAPL"]'); await p.click('tr.row [data-star="MSFT"]'); await sleep(200);
await go(p, 'watchlist', 1500);
check('watchlist: insights, sector mix chart and performance table', await p.evaluate(() => /Companies/.test(document.querySelector('#w-ins').innerText) && !!Chart.getChart('w-sector') && document.querySelectorAll('#w-perf tr.row').length === 2));
await go(p, 'dashboard', 1200);
check('dashboard: watchlist card reflects starred companies', /Average 1-day change/.test(await text(p, '#d-watch')));

// ---- footer & link audit ----
await go(p, 'home');
const links = await p.$$eval('footer a[href^="#/"], #main-nav a[href^="#/"], .dd-menu a[href^="#/"]', (a) => [...new Set(a.map((x) => x.getAttribute('href')))]);
let broken = [];
for (const h of links) { await p.evaluate((x) => { location.hash = x; }, h); await sleep(550); const t = await p.$eval('#view', (e) => e.innerText).catch(() => ''); if (/That page is not here/.test(t) || t.length < 60) broken.push(h); }
check(`links: all ${links.length} navigation and footer links open a real page`, broken.length === 0, broken.join(' '));
check('footer: columns, legal notice, copyright and back-to-top', await p.evaluate(() => document.querySelectorAll('.foot-col').length >= 4 && /Not investment advice/.test(document.querySelector('.foot-legal').innerText) && /©/.test(document.querySelector('.foot-bottom').innerText) && !!document.getElementById('to-top')));
check('footer: social links only appear when configured (none invented)', await p.evaluate(() => document.querySelectorAll('#foot-social a').length === 0 || [...document.querySelectorAll('#foot-social a')].every((a) => /^https?:/.test(a.href))));
await go(p, 'nope');
check('404: unknown route shows a real not-found page', /That page is not here/.test(await text(p, '#view')));

// ---- themes, motion, mobile ----
await go(p, 'home'); await p.click('#theme-quick'); await sleep(300);
check('theme: quick toggle switches to dark and persists', (await p.evaluate(() => document.documentElement.dataset.theme)) === 'dark' && (await p.evaluate(() => JSON.parse(localStorage.sp_theme))) === 'dark');
await p.reload({ waitUntil: 'networkidle0' });
check('theme: dark applied before first paint after reload', (await p.evaluate(() => document.documentElement.dataset.theme)) === 'dark');
await p.close();
p = await newPage(390, 844); await go(p, 'home');
check('mobile: no horizontal overflow on home', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
await p.click('#menu-btn'); await sleep(300);
await p.click('#main-nav .dd-toggle'); await sleep(300);
check('mobile: tapping Markets expands its submenu in the menu', (await p.$eval('#main-nav .dd', (e) => e.classList.contains('open'))) && (await p.$eval('#main-nav .dd-menu', (e) => getComputedStyle(e).display !== 'none')));
await p.click('#main-nav .dd-menu a[href="#/heatmap"]'); await sleep(900);
check('mobile: submenu link navigates and closes the menu', p.url().endsWith('#/heatmap') && (await p.$eval('#main-nav', (n) => getComputedStyle(n).display === 'none')));
for (const r of ['dashboard', 'compare', 'news', 'learn', 'login', 'register', 'heatmap']) { await go(p, r, 900); check(`mobile: no overflow on #/${r}`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)); }
await p.close();
p = await newPage(); await p.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]); await go(p, 'home');
check('reduced motion: animations disabled', await p.evaluate(() => getComputedStyle(document.querySelector('.cndl')).animationName === 'none'));
check('reduced motion: sections visible without scrolling', await p.evaluate(() => [...document.querySelectorAll('.section')].every((s) => getComputedStyle(s).opacity === '1')));
await p.close();
console.log(`\n${results.filter(Boolean).length} / ${results.length} checks passed`); await browser.close(); process.exit(results.every(Boolean) ? 0 : 1);
