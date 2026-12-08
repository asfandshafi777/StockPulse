/* Stock Pulse content pages (loaded on demand by app.js). Uses the shared helpers and state defined in app.js. */
const PAGES = {};
const I = (p) => `<svg viewBox="0 0 24 24">${p}</svg>`;
const IC = {
  pulse: I('<path d="M3 12h4l3-7 4 14 3-7h4"/>'), grid: I('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'),
  compare: I('<path d="M7 4v16M17 4v16M3 8l4-4 4 4M13 16l4 4 4-4"/>'), news: I('<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9h8M8 13h8M8 17h5"/>'),
  book: I('<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 19V5"/>'), bell: ICON.bell, star: ICON.star, lock: I('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  check: I('<path d="M5 12l5 5 9-10"/>'), db: I('<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.700 3.600 3 8 3s8-1.300 8-3V6M4 12v6c0 1.700 3.600 3 8 3s8-1.300 8-3v-6"/>'),
  queue: I('<rect x="3" y="5" width="18" height="4" rx="1"/><rect x="3" y="11" width="18" height="4" rx="1"/><rect x="3" y="17" width="12" height="3" rx="1"/>'), cog: I('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.900 4.900l2.100 2.100M17 17l2.100 2.100M4.900 19.100L7 17M17 7l2.100-2.100"/>'),
  wifi: I('<path d="M2 9a15 15 0 0 1 20 0M5 12.500a10 10 0 0 1 14 0M8.500 16a5 5 0 0 1 7 0M12 19.500h.01"/>'),
};
/* original artwork: a stock exchange hall with a rising candlestick chart (no stock photos, nothing copied) */
function exchangeArt() {
  const c = [[250, 210, 40, 90, 1], [290, 190, 30, 70, 1], [330, 215, 50, 95, 0], [370, 170, 25, 60, 1], [410, 150, 30, 70, 1], [450, 120, 20, 55, 1], [490, 130, 35, 70, 0]];
  const candles = c.map(([x, y, wick, h, up], i) => `<g class="cndl"><line x1="${x}" x2="${x}" y1="${y - wick / 2}" y2="${y + h + wick / 2}" stroke="${up ? "var(--up)" : "var(--down)"}" stroke-width="2"/><rect x="${x - 9}" y="${y}" width="18" height="${h}" rx="3" fill="${up ? "var(--up)" : "var(--down)"}" opacity=".85"/></g>`).join("");
  const cols = [0, 1, 2, 3, 4, 5].map((i) => `<rect x="${72 + i * 26}" y="170" width="14" height="92" rx="2" fill="var(--card)" stroke="var(--blue)" stroke-width="1.500"/>`).join("");
  return `<svg viewBox="0 0 560 330" role="img" aria-label="Illustration of a stock exchange building beside a rising candlestick chart">
    <g opacity=".5" stroke="var(--line)" stroke-width="1">${[60, 120, 180, 240].map((y) => `<line x1="20" x2="540" y1="${y}" y2="${y}" stroke-dasharray="3 7"/>`).join("")}</g>
    <path d="M20 280 L 560 280" stroke="var(--line)" stroke-width="2"/>
    <g fill="var(--blue-soft)" stroke="var(--blue)" stroke-width="1.500"><path d="M54 170 L 140 118 L 226 170 Z"/><rect x="54" y="262" width="172" height="12" rx="2"/><rect x="44" y="274" width="192" height="10" rx="2"/></g>
    <circle cx="140" cy="150" r="9" fill="var(--card)" stroke="var(--blue)" stroke-width="1.500"/>${cols}
    <g fill="var(--blue)" opacity=".13"><rect x="10" y="215" width="28" height="65"/><rect x="238" y="228" width="22" height="52"/><rect x="520" y="200" width="26" height="80"/></g>
    ${candles}
    <path class="draw" d="M250 250 C 290 240 300 205 330 215 S 380 150 410 138 S 470 100 520 84" fill="none" stroke="var(--blue)" stroke-width="3" stroke-linecap="round"/>
    <g class="floaty"><circle cx="520" cy="84" r="7" fill="var(--blue)"/><circle cx="520" cy="84" r="14" fill="var(--blue)" opacity=".18"/></g></svg>`;
}
const artSmall = {
  stock: '<svg class="art" viewBox="0 0 200 80"><rect x="10" y="20" width="60" height="50" rx="8" fill="var(--blue-soft)" stroke="currentColor"/><path d="M22 54l12-12 10 8 14-16" fill="none" stroke="currentColor"/><text x="90" y="36" font-size="13" fill="currentColor" stroke="none" font-weight="700">Share = a</text><text x="90" y="54" font-size="13" fill="currentColor" stroke="none" font-weight="700">slice of owners</text></svg>',
  exchange: '<svg class="art" viewBox="0 0 200 80"><path d="M20 70V36L60 14l40 22v34M20 70h80" fill="var(--blue-soft)" stroke="currentColor"/><path d="M120 60l16-16 14 10 24-26" fill="none" stroke="var(--up)" stroke-width="2.500"/><path d="M150 28h20v20" fill="none" stroke="var(--up)" stroke-width="2.500"/></svg>',
  price: '<svg class="art" viewBox="0 0 200 80"><path d="M10 40h60M130 40h60" stroke="currentColor" stroke-dasharray="4 5"/><rect x="70" y="14" width="60" height="52" rx="10" fill="var(--blue-soft)" stroke="currentColor"/><text x="100" y="36" text-anchor="middle" font-size="11" fill="var(--up)" stroke="none" font-weight="700">BID</text><text x="100" y="56" text-anchor="middle" font-size="11" fill="var(--down)" stroke="none" font-weight="700">ASK</text></svg>',
  index: '<svg class="art" viewBox="0 0 200 80"><g fill="var(--blue-soft)" stroke="currentColor"><rect x="14" y="40" width="22" height="30" rx="3"/><rect x="44" y="26" width="22" height="44" rx="3"/><rect x="74" y="48" width="22" height="22" rx="3"/></g><path d="M110 60c16-6 24-34 40-34s22 14 40 8" fill="none" stroke="var(--blue)" stroke-width="2.500"/></svg>',
};
const statusDot = () => (S.status ? `<span class="${S.status.open ? "up" : "muted"}">● US market ${S.status.open ? "open" : "closed"}${S.status.estimated ? " (estimated)" : ""}</span>` : "");

/* a dependency-free animated area chart for the landing page (real points from /api/market/trend) */
function svgTrend(res) {
  const pts = res?.points || [];
  if (pts.length < 2) return `<div class="empty">Not enough stored history for a trend line yet.</div>`;
  const W = 800, H = 170, pad = 6, vals = pts.map((p) => p.pct), lo = Math.min(...vals, 0), hi = Math.max(...vals, 0), span = hi - lo || 1;
  const x = (i) => pad + (i / (pts.length - 1)) * (W - 2 * pad), y = (v) => pad + (1 - (v - lo) / span) * (H - 2 * pad);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p.pct).toFixed(1)}`).join(" "), up = vals.at(-1) >= 0, col = up ? "var(--up)" : "var(--down)";
  const zero = y(0).toFixed(1), last = pts.at(-1);
  return `<div class="mini-trend"><div><span class="mut-sm">Change over ${pts.length} stored days</span><br><b class="${up ? "up" : "down"}">${sign(last.pct)}${last.pct.toFixed(2)}%</b></div><span class="mut-sm">${esc(pts[0].ts)} → ${esc(last.ts)} · ${res.symbols.length} companies</span></div>
    <svg class="svg-area" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Equal-weighted performance, ${sign(last.pct)}${last.pct.toFixed(2)} percent over the period"><defs><linearGradient id="sa-g" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${up ? "#16a34a" : "#dc2626"}" stop-opacity=".28"/><stop offset="1" stop-color="${up ? "#16a34a" : "#dc2626"}" stop-opacity="0"/></linearGradient></defs>
    <line x1="0" x2="${W}" y1="${zero}" y2="${zero}" stroke="var(--line)" stroke-dasharray="4 5"/><path class="area" d="${line} L${x(pts.length - 1).toFixed(1)} ${H} L${x(0).toFixed(1)} ${H} Z"/><path class="ln" d="${line}" stroke="${col}" vector-effect="non-scaling-stroke"/></svg>`;
}

/* ---------------- HOME ---------------- */
function homeInsightsHtml() { return marketInsights(S.companies, S.summary || EMPTY_SUMMARY); }
PAGES.home = {
  view() {
    const s = S.summary || EMPTY_SUMMARY, cs = S.companies, m = S.meta;
    const providers = m ? Object.values(m.providers).filter(Boolean).length : null;
    const movers = [...cs].filter((c) => n(c.change_1d) != null).sort((a, b) => n(b.change_1d) - n(a.change_1d));
    const strip = cs.length ? `<b>${s.advancing} up · ${s.declining} down</b><span class="tk">${movers.slice(0, 2).map((c) => `<a href="#/stock/${esc(c.symbol)}"><b>${esc(c.symbol)}</b> <span class="up">${sign(c.change_1d)}${fmt(c.change_1d)}%</span></a>`).join("")}${movers.slice(-2).reverse().map((c) => `<a href="#/stock/${esc(c.symbol)}"><b>${esc(c.symbol)}</b> <span class="${cls(c.change_1d)}">${sign(c.change_1d)}${fmt(c.change_1d)}%</span></a>`).join("")}</span>` : `<b>Waiting for the first batch of market data…</b>`;
    const stat = (v, l, d, dec = 0) => `<div class="card stat"><div class="n">${n(v) == null ? "–" : `<span data-count="${n(v)}" data-dec="${dec}">${n(v).toLocaleString(undefined, { maximumFractionDigits: dec })}</span>`}</div><div class="l">${l}</div><div class="d">${d}</div></div>`;
    const feats = [["pulse", "Live dashboard", "KPIs, trend, breadth, heatmap, gainers and losers, volume and returns in one view.", "#/dashboard"], ["grid", "Markets and rankings", "Search, filter and sort every tracked company by cap, price, volume and change.", "#/markets"],
      ["compare", "Compare companies", "Put up to four companies side by side: returns, size, volume and a rebased chart.", "#/compare"], ["star", "Watchlist and alerts", "Star the companies you follow and get a notice when a price level is crossed.", "#/watchlist"],
      ["news", "Market news", "Recent headlines with their source and date, straight from the news provider.", "#/news"], ["book", "Learn the basics", "Plain-language guides, a glossary and an honest FAQ about what the data is.", "#/learn"]];
    const edu = [["stock", "What is a stock?", "A share is a small piece of ownership in a company. Owners may benefit if the business grows, and can lose money if it does not."], ["exchange", "What is an exchange?", "An exchange is a regulated marketplace where buyers and sellers of shares are matched, such as the NYSE and Nasdaq in the United States."],
      ["price", "How is a price set?", "Prices move as buy and sell orders meet. The highest price buyers offer (bid) and the lowest sellers accept (ask) set the gap traders cross."], ["index", "What is an index?", "An index tracks a basket of companies to describe a market or sector. Index funds and ETFs let investors hold that basket in one purchase."]];
    const steps = [["queue", "Collect", "A scheduled ingestor fetches quotes, daily bars and company profiles and saves every raw file unchanged."], ["cog", "Clean", "Workers validate, de-duplicate and normalise each record. Bad rows are rejected, not silently kept."], ["db", "Store", "Clean data is written to PostgreSQL safely, so replaying a batch never creates duplicates."], ["wifi", "Push", "The API pushes each finished batch to your browser over a WebSocket, with the age of every price shown."]];
    return `<section class="hero"><div><span class="eyebrow"><i class="dot on"></i>Stock market monitoring &amp; analytics</span>
      <h1>See the market <em>clearly</em>, one stored data point at a time.</h1>
      <p class="lead">Stock Pulse follows listed companies through a reliable data pipeline, then turns the numbers into rankings, trends, comparisons and plain-language insight. Every price shows where it came from and how old it is.</p>
      <div class="hero-cta"><a class="btn lg" href="#/dashboard">Open the dashboard</a><a class="btn lg line" href="#/markets">Explore markets</a><a class="btn lg line" href="#/learn">Start learning</a></div>
      <div class="hero-meta"><span>${IC.check}No account needed</span><span>${IC.check}Source and age on every price</span><span>${IC.check}Light and dark themes</span></div></div>
      <div class="hero-art">${exchangeArt()}<div class="live-card"><span class="eyebrow" style="padding:3px 10px">Latest stored data</span>${strip}<span class="mut-sm">${statusDot()}</span></div></div></section>
    <div class="statband stagger">${stat(s.companies, "Companies tracked", s.market_cap_count ? "combined market cap " + big(s.combined_market_cap) : "from the configured watchlist")}${stat(s.records, "Stored price records", "after cleaning and de-duplication")}
      ${stat(providers, "Data sources", "market-data APIs plus a CSV inbox")}${stat(m?.ingest_interval_min, "Minute poll interval", "quotes are polled, not streamed")}</div>
    <section class="section"><div class="section-head"><span class="eyebrow">Platform</span><h2>Everything you need to follow a market</h2><p>One platform, six tools, all working on the same cleaned data.</p></div>
      <div class="feat-grid">${feats.map(([i, t, d, h]) => `<a class="card feat hover" href="${h}"><span class="ico">${IC[i]}</span><h3>${t}</h3><p>${d}</p><span class="go">Open →</span></a>`).join("")}</div></section>
    <section class="section"><div class="section-head"><span class="eyebrow">Market trend</span><h2>How the tracked companies have moved</h2><p>Equal-weighted performance of every tracked company over the last 90 days, from stored closes.</p></div>
      <div class="card"><div id="home-trend"><div class="skel" style="height:190px"></div></div></div></section>
    <section class="section"><div class="section-head"><span class="eyebrow">Market snapshot</span><h2>What the stored data says right now</h2><p>Generated from the latest stored prices, not written by hand.</p></div>
      <div class="split"><div class="card"><h3 style="margin:0 0 10px">Heatmap</h3>${cs.length ? heatHtml(cs) : '<div class="empty">No data yet.</div>'}<div class="heat-legend"><span>Falling</span><i></i><span>Rising</span></div></div>
      <div class="card"><h3 style="margin:0 0 6px">Market insights</h3><div id="home-insights">${homeInsightsHtml()}</div></div></div></section>
    ${cs.length ? `<section class="section"><div class="section-head"><span class="eyebrow">Featured</span><h2>Companies in focus</h2><p>The largest tracked companies by market cap.</p></div><div class="grid cards4">${cs.slice(0, 4).map(stockCard).join("")}</div></section>` : ""}
    <section class="section"><div class="section-head"><span class="eyebrow">Stock market 101</span><h2>New to investing? Start here</h2><p>Four ideas that make every chart on this site easier to read.</p></div>
      <div class="grid cards4">${edu.map(([a, t, d]) => `<div class="card edu-card hover">${artSmall[a]}<h3>${t}</h3><p>${d}</p></div>`).join("")}</div><p style="margin-top:14px"><a class="btn ghost" href="#/learn">Read the full guides</a></p></section>
    <section class="section"><div class="section-head"><span class="eyebrow">Under the hood</span><h2>From raw API response to the chart you see</h2><p>An event-driven pipeline keeps the data traceable and repeatable.</p></div>
      <div class="steps">${steps.map(([i, t, d]) => `<div class="card step"><span class="ico">${IC[i]}</span><h3>${t}</h3><p>${d}</p></div>`).join("")}</div></section>
    <section class="section"><div class="section-head"><span class="eyebrow">Headlines</span><h2>Latest market news</h2></div><div class="card" id="home-news"><div class="skel" style="height:150px"></div></div></section>
    <section class="cta-band"><div><h2>Ready to explore the market?</h2><p>The whole platform is open. Accounts are locked for now, and your watchlist and alerts are saved in this browser.</p></div>
      <div class="hero-cta" style="margin:0"><a class="btn lg" href="#/dashboard">Open the dashboard</a><a class="btn lg line" href="#/register">Create account (locked)</a></div></section>`;
  },
  async after() {
    countUp($("#view"));
    getCached("trend90", "/market/trend?days=90", 60000).then((r) => setHTML($("#home-trend"), svgTrend(r))).catch(() => setHTML($("#home-trend"), `<div class="empty">The trend appears once price history has been ingested.</div>`));
    getCached("news", "/news?limit=5", 120000).then((r) => { const el = $("#home-news"); if (el) el.innerHTML = newsList(r); }).catch((e) => { const el = $("#home-news"); if (el) el.innerHTML = newsList({ items: [], error: e.message }); });
  },
  live() { const v = $("#view"); v.classList.add("no-anim"); const y = scrollY; v.innerHTML = this.view(); this.after(); scrollTo({ top: y, behavior: "instant" }); },
};

/* ---------------- HEATMAP ---------------- */
PAGES.heatmap = {
  view() {
    return `<div class="page-head"><div><h1>Sector heatmap</h1><p class="sub">Tile size follows market cap; colour follows the latest 1-day change. Click a tile for details.</p></div><a class="btn ghost" href="#/analytics">Sector analytics</a></div>
    <div class="card" id="hm">${S.companies.length ? heatHtml(S.companies, { grouped: true }) : '<div class="empty">No data yet.</div>'}<div class="heat-legend"><span>Falling</span><i></i><span>Rising</span><span style="margin-left:auto">Strongest colour at ±3% or more</span></div></div>`;
  },
  live() { const el = $("#hm"); if (el) el.innerHTML = heatHtml(S.companies, { grouped: true }) + `<div class="heat-legend"><span>Falling</span><i></i><span>Rising</span></div>`; },
};

/* ---------------- NEWS ---------------- */
PAGES.news = {
  view() { return `<div class="page-head"><div><h1>Market news</h1><p class="sub">Recent headlines from the news provider, with source and publication time.</p></div><span class="chips" id="n-src" style="margin:0"></span></div><div id="n-box"><div class="news-grid">${'<div class="skel" style="height:260px"></div>'.repeat(3)}</div></div>`; },
  async after() {
    let res; try { res = await getCached("news30", "/news?limit=30", 120000); } catch (e) { res = { items: [], error: e.message }; }
    const box = $("#n-box"); if (!box) return;
    const items = res.items || []; let src = "";
    const draw = () => {
      const list = items.filter((i) => !src || i.source === src);
      if (!list.length) { box.innerHTML = newsList({ ...res, items: [] }); return; }
      const card = (i, lead) => `<a class="card ncard hover ${lead ? "lead-card" : ""}" href="${esc(isHttp(i.url) ? i.url : "#")}" target="_blank" rel="noopener noreferrer"><div class="thumb">${isHttp(i.image) ? `<img src="${esc(i.image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : IC.news}</div>
        <div class="body"><h3>${esc(i.headline)}</h3>${i.summary ? `<p>${esc(i.summary)}</p>` : ""}<small>${esc(i.source || "Unknown source")} · ${i.published_at ? esc(new Date(i.published_at).toLocaleString()) : "date unknown"}</small></div></a>`;
      box.innerHTML = (res.stale ? `<p class="muted note-line">Provider unavailable (${esc(res.error || "error")}). Showing headlines saved ${agoText(res.fetched_at)}.</p>` : "") + `<div class="news-grid stagger">${list.map((i, k) => card(i, k === 0)).join("")}</div><p class="muted note-line">Headlines via Finnhub, fetched ${agoText(res.fetched_at)}. Opens the publisher's site in a new tab.</p>`;
    };
    const sources = [...new Set(items.map((i) => i.source).filter(Boolean))].slice(0, 8);
    const chips = $("#n-src"); if (chips && sources.length > 1) { chips.innerHTML = `<button class="chipbtn on" data-s="">All sources</button>` + sources.map((x) => `<button class="chipbtn" data-s="${esc(x)}">${esc(x)}</button>`).join(""); chips.onclick = (e) => { const b = e.target.closest("[data-s]"); if (!b) return; src = b.dataset.s; chips.querySelectorAll(".chipbtn").forEach((x) => x.classList.toggle("on", x === b)); draw(); }; }
    draw();
  },
};
document.addEventListener("error", (e) => { const i = e.target; if (i?.tagName === "IMG" && i.parentNode?.classList.contains("thumb")) { i.parentNode.innerHTML = IC.news; } }, true);

/* ---------------- LEARN ---------------- */
const GUIDES = [
  ["What is a stock?", "ownership", `<p>A stock (or share) is a unit of ownership in a company. When a company sells shares to the public it raises money to grow, and shareholders own a small part of the business.</p><ul><li><b>Possible gains:</b> the share price can rise, and some companies pay part of their profit as dividends.</li><li><b>Possible losses:</b> prices can fall, and you can lose some or all of what you invested.</li><li><b>Ticker symbol:</b> a short code such as AAPL identifies each listed company.</li></ul><a class="try" href="#/markets">See tracked companies →</a>`],
  ["How do stock exchanges work?", "exchanges", `<p>An exchange is a regulated marketplace that matches buyers and sellers. In the United States the largest are the New York Stock Exchange and Nasdaq. Brokers send your orders to the exchange, where they are matched by price and time.</p><ul><li>Regular US trading hours are 9:30 a.m. to 4:00 p.m. New York time on weekdays, except market holidays.</li><li>The dashboard shows whether the US market is open, using the provider's market-status data.</li></ul>`],
  ["How to read a price chart", "charts", `<p>A <b>line chart</b> connects closing prices and shows direction at a glance. A <b>candlestick</b> shows four prices for each day: open, high, low and close. A green candle closed above where it opened, a red candle closed below.</p><ul><li><b>Volume</b> bars show how many shares changed hands. A big move on high volume says more than the same move on low volume.</li><li><b>Time range</b> changes the story: a fall today can be a small dip in a one-year rise.</li></ul><a class="try" href="#/stock/${(S.companies[0]?.symbol) || "AAPL"}">Open a live chart →</a>`],
  ["Market capitalisation and company size", "marketcap", `<p>Market capitalisation is the share price multiplied by the number of shares outstanding. It measures how much the market values a company, not how much cash it has. Companies are often grouped as large, mid or small cap, and bigger companies tend to move less sharply than smaller ones.</p><a class="try" href="#/heatmap">See size versus change on the heatmap →</a>`],
  ["Sectors and diversification", "sectors", `<p>Companies are grouped into sectors such as Technology, Financials, Health Care and Energy. Sectors often react differently to the same news, which is why spreading money across several sectors can reduce the damage if one of them struggles. Diversification lowers risk but cannot remove it.</p><a class="try" href="#/analytics">Compare sector performance →</a>`],
  ["Indices and ETFs", "indices", `<p>An index follows a basket of shares to summarise a market, for example the S&amp;P 500 or the Dow Jones Industrial Average. An exchange-traded fund (ETF) is a fund that tracks an index and trades like a share. Index levels themselves are licensed data, so the dashboard shows the ETFs SPY, QQQ and DIA, which track three well-known indices.</p>`],
  ["Order types in plain language", "orders", `<ul><li><b>Market order:</b> buy or sell now at the best available price. Fast, but the price can differ from the last quote.</li><li><b>Limit order:</b> buy or sell only at your price or better. You control the price, but the order may not fill.</li><li><b>Stop order:</b> becomes a market order once a trigger price is reached, often used to limit a loss.</li></ul>`],
  ["Risk, and common beginner mistakes", "risk", `<ul><li>Investing money you may need soon, since prices can stay low for years.</li><li>Putting everything in one company or one sector.</li><li>Reacting to a single day's move or to a tip with no research behind it.</li><li>Ignoring costs such as fees and taxes.</li></ul><p>This site is for learning and analysis only. It does not give personal investment advice. Consider speaking to a licensed adviser before investing real money.</p>`],
];
const GLOSSARY = [["Ask", "The lowest price a seller will accept right now."], ["Bid", "The highest price a buyer will pay right now."], ["Bear market", "A long period of falling prices, often defined as a drop of 20% or more from a recent high."], ["Bull market", "A long period of rising prices and optimism."],
  ["Blue chip", "A large, long-established, financially sound company."], ["Broker", "A firm that places buy and sell orders on your behalf."], ["Candlestick", "A chart symbol showing a period's open, high, low and close."], ["Close", "The last price traded at the end of a session."],
  ["Dividend", "A share of company profit paid to shareholders."], ["ETF", "A fund that tracks an index or basket and trades on an exchange like a share."], ["Gainer / loser", "A stock whose price rose or fell the most over a period."], ["IPO", "Initial public offering: the first time a company sells shares to the public."],
  ["Index", "A measure of a group of stocks that describes a market or sector."], ["Liquidity", "How easily an asset can be bought or sold without moving its price much."], ["Market cap", "Share price times shares outstanding: the market's value of a company."], ["Market order", "An order to trade immediately at the best available price."],
  ["Limit order", "An order to trade only at a chosen price or better."], ["Portfolio", "The collection of investments a person holds."], ["Prev. close", "The previous session's closing price, used to measure the day's change."], ["Quote", "The latest price information for a security."],
  ["Rebasing", "Setting every line on a chart to 0% at the start so performance is comparable."], ["Sector", "A group of companies in the same line of business, such as Energy."], ["Share / stock", "A unit of ownership in a company."], ["Spread", "The gap between the bid and ask price."],
  ["Ticker", "A short code that identifies a listed company, such as MSFT."], ["Volatility", "How much and how fast a price moves. Higher volatility means bigger swings."], ["Volume", "The number of shares traded in a period."], ["Watchlist", "A personal list of companies you want to follow."], ["YTD", "Year to date: change since the start of the calendar year."]];
const FAQ = [["Are these live prices?", "Not tick by tick. Quotes are polled on a schedule (the interval is shown in the ticker) and history comes from end-of-day bars. Every price shows its age and its source."], ["Why is a chart range greyed out?", "Ranges only unlock when enough history is stored. Intraday (1D) needs intraday data and 5Y needs a paid data plan, so those stay off rather than showing a thin or misleading line."], ["What does a dash (–) mean?", "The value is not available from the stored data, for example a one-year return when only a few months are stored. The site never fills gaps with estimates."],
  ["Where does the data come from?", "Quotes, profiles, news and market status come from Finnhub; daily bars and company details come from Massive; a CSV inbox is used for sample files. Records from the sample file are labelled “CSV data”."], ["Why are index levels shown as ETFs?", "Index levels are licensed data that free plans do not include. The ETFs SPY, QQQ and DIA track the S&P 500, Nasdaq-100 and Dow Jones, so they are a close, clearly labelled proxy."],
  ["Where are my watchlist and alerts stored?", "In this browser only. Alerts are checked when new prices arrive while a Stock Pulse tab is open; they are not sent when the page is closed."], ["Why can I not sign in?", "Accounts are locked for now. Everything on the site stays open without one."], ["Is this investment advice?", "No. Stock Pulse is an educational analytics project. Do your own research and consider a licensed adviser."]];
const acc = (items, open = -1) => items.map(([q, id, a], i) => `<details class="acc" id="${id}" ${i === open ? "open" : ""}><summary>${q}</summary><div class="acc-body">${a}</div></details>`).join("");
PAGES.learn = {
  view() {
    return `<div class="page-head"><div><h1>Learn</h1><p class="sub">Plain-language guides to how stock markets work, plus a glossary and an FAQ about this platform.</p></div></div>
    <div class="learn-layout"><nav class="toc" aria-label="On this page"><a href="#/learn" data-sec="guides">Investing basics</a><a href="#/learn/glossary" data-sec="glossary">Glossary</a><a href="#/learn/faq" data-sec="faq">Platform FAQ</a></nav>
    <div><section id="guides"><h2 style="margin-top:0">Investing basics</h2>${acc(GUIDES, 0)}</section>
    <section id="glossary"><h2>Glossary</h2><div class="toolbar"><input id="gl-q" placeholder="Search terms" aria-label="Search glossary"></div><div class="gl-list" id="gl-list"></div></section>
    <section id="faq"><h2>Platform FAQ</h2>${acc(FAQ.map(([q, a], i) => [q, "faq" + i, `<p>${a}</p>`]))}<div class="note-card" style="margin-top:14px"><b>Not investment advice.</b> Everything here is for education and analysis.</div></section></div></div>`;
  },
  after(arg) {
    const draw = () => { const q = ($("#gl-q")?.value || "").trim().toLowerCase(), hit = GLOSSARY.filter(([t, d]) => !q || (t + " " + d).toLowerCase().includes(q));
      $("#gl-list").innerHTML = hit.length ? hit.map(([t, d]) => `<div class="card gl"><b>${esc(t)}</b><span>${esc(d)}</span></div>`).join("") : `<div class="empty" style="grid-column:1/-1">No term matches “${esc(q)}”.</div>`; };
    draw(); $("#gl-q").oninput = draw;
    const sec = arg === "glossary" || arg === "faq" ? arg : "guides";
    document.querySelectorAll(".toc a").forEach((a) => a.classList.toggle("on", a.dataset.sec === sec));
    if (arg === "glossary" || arg === "faq") document.getElementById(arg)?.scrollIntoView({ behavior: REDUCED ? "auto" : "smooth", block: "start" });
  },
};

/* ---------------- COMPARE ---------------- */
const CMP = { syms: [], seq: 0 };
PAGES.compare = {
  view(arg) {
    const known = new Set(S.companies.map((c) => c.symbol));
    const fromUrl = (arg || "").split(",").map((x) => decodeURIComponent(x).toUpperCase()).filter((x) => known.has(x));
    CMP.syms = (fromUrl.length ? fromUrl : CMP.syms.length ? CMP.syms : S.companies.slice(0, 3).map((c) => c.symbol)).slice(0, 4);
    return `<div class="page-head"><div><h1>Compare companies</h1><p class="sub">Pick up to four companies. Returns come from stored daily closes; a dash means the stored history does not reach that far.</p></div></div>
    <div class="card"><div class="chips" id="cp-chips"></div><div id="cp-table" class="tablewrap" style="margin-top:8px"></div></div>
    <div class="card" style="margin-top:16px"><div class="chart-head"><div><h3 style="margin:0">Returns by period</h3><span class="muted" style="font-size:12.5px">Grouped by company; periods without enough stored history are left out</span></div></div><div class="chartbox sm loading"><canvas id="cp-bars"></canvas></div></div>
    <div class="card" style="margin-top:16px"><div class="chart-head"><h3 style="margin:0">Performance since the start of the range</h3><span class="seg" id="cp-range">${[["1M", 30], ["3M", 90], ["6M", 180], ["1Y", 365]].map(([l, d]) => `<button class="${d === (CMP.days || 90) ? "on" : ""}" data-d="${d}">${l}</button>`).join("")}</span></div>
    <div class="chartbox tall"><canvas id="cp-chart"></canvas></div><p class="muted note-line" id="cp-note"></p></div>`;
  },
  async after() {
    CMP.days ||= 90;
    const sync = () => history.replaceState(null, "", "#/compare/" + CMP.syms.join(",")), chips = () => { $("#cp-chips").innerHTML = S.companies.map((c) => `<button class="chipbtn ${CMP.syms.includes(c.symbol) ? "on" : ""}" data-s="${esc(c.symbol)}">${esc(c.symbol)}</button>`).join(""); };
    let perf = []; try { perf = (await getCached("perf", "/market/performance", 60000)).items; } catch { /* table shows dashes */ }
    const table = () => {
      const rows = CMP.syms.map((s) => ({ c: companyOf(s), r: perf.find((p) => p.symbol === s)?.returns || {} })).filter((x) => x.c);
      if (!rows.length) { $("#cp-table").innerHTML = `<div class="empty">Choose at least one company above.</div>`; return; }
      const line = (label, f) => `<tr><td>${label}</td>${rows.map((x) => `<td>${f(x)}</td>`).join("")}</tr>`;
      const rv = (k) => (x) => (n(x.r[k]) == null ? '<span class="muted">–</span>' : chip(x.r[k]));
      $("#cp-table").innerHTML = `<table class="cmp-table"><tr><th></th>${rows.map((x) => `<th><div class="cmp-head">${logo(x.c.symbol, "sm")}<a href="#/stock/${esc(x.c.symbol)}">${esc(x.c.symbol)}</a></div></th>`).join("")}</tr>
        ${line("Company", (x) => esc(x.c.name || ""))}${line("Sector", (x) => esc(x.c.sector || "–"))}${line("Price", (x) => `<b>${fmt(x.c.price)}</b>`)}${line("1 day", (x) => chip(x.c.change_1d))}${["1W", "1M", "3M", "6M", "YTD", "1Y"].map((k) => line(k === "1W" ? "1 week" : k === "1M" ? "1 month" : k === "3M" ? "3 months" : k === "6M" ? "6 months" : k === "1Y" ? "1 year" : "Year to date", rv(k))).join("")}
        ${line("Market cap", (x) => big(x.c.market_cap) + (x.c.cap_is_calculated ? "*" : ""))}${line("Market share", (x) => (n(x.c.market_share) == null ? "–" : fmt(x.c.market_share) + "%"))}${line("Volume", (x) => big(x.c.volume))}${line("Rank (cap)", (x) => x.c.rank_cap ?? "–")}</table>
        <p class="muted note-line">* market cap calculated as price × shares outstanding. Market share is relative to the tracked watchlist.</p>`;
    };
    const drawBars = () => {
      const el = $("#cp-bars"); if (!el) return;
      const rows = CMP.syms.map((s) => perf.find((x) => x.symbol === s)).filter(Boolean), periods = ["1W", "1M", "3M", "6M", "YTD"].filter((k) => rows.some((r) => n(r.returns?.[k]) != null));
      if (!rows.length || !periods.length) { S.charts["cp-bars"]?.destroy(); delete S.charts["cp-bars"]; el.parentNode.innerHTML = `<div class="empty">No stored history reaches back far enough to compare returns yet.</div>`; return; }
      chart("cp-bars", { type: "bar", data: { labels: rows.map((r) => r.symbol), datasets: periods.map((k, i) => ({ label: k, data: rows.map((r) => (n(r.returns?.[k]) == null ? null : +n(r.returns[k]).toFixed(2))), backgroundColor: PAL[i] })) },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom" }, tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.y == null ? "n/a" : sign(c.parsed.y) + c.parsed.y + "%"}` } } }, scales: { y: { ticks: { callback: (v) => v + "%" } } } } });
    };
    const drawChart = async () => {
      const mine = ++CMP.seq; await ensureCharts();
      const res = await Promise.all(CMP.syms.map((s) => get(`/stocks/${encodeURIComponent(s)}/history?days=${CMP.days}`).then((d) => [s, d]).catch(() => [s, []])));
      if (mine !== CMP.seq || !$("#cp-chart")) return;
      const labels = [...new Set(res.flatMap(([, d]) => d.map((p) => p.ts.slice(0, 10))))].sort();
      if (!labels.length) { S.charts["cp-chart"]?.destroy(); delete S.charts["cp-chart"]; $("#cp-note").textContent = "No stored price points in this range for the selected companies."; return; }
      chart("cp-chart", { type: "line", data: { labels, datasets: res.map(([sym, d], i) => { const by = {}; d.forEach((p) => { by[p.ts.slice(0, 10)] = +p.close; }); const base = d.length ? +d[0].close : null;
        return { label: sym, borderColor: PAL[i], backgroundColor: PAL[i], tension: .25, borderWidth: 2, pointRadius: 0, spanGaps: true, data: labels.map((l) => (by[l] == null || !base ? null : +((by[l] / base - 1) * 100).toFixed(2))) }; }) },
        options: { responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false }, plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.y == null ? "–" : sign(c.parsed.y) + c.parsed.y + "%"}` } } }, scales: { y: { ticks: { callback: (v) => v + "%" } }, x: { ticks: { maxTicksLimit: 8 } } } } });
      $("#cp-note").textContent = `${labels.length} days from ${labels[0]} to ${labels.at(-1)}. Every line starts at 0% on its first stored day in this range.`;
    };
    await ensureCharts(); chips(); table(); drawBars(); drawChart();
    $("#cp-chips").onclick = (e) => { const b = e.target.closest("[data-s]"); if (!b) return; const s = b.dataset.s;
      if (CMP.syms.includes(s)) CMP.syms = CMP.syms.filter((x) => x !== s); else if (CMP.syms.length < 4) CMP.syms = [...CMP.syms, s]; else return toast("Compare up to 4 companies");
      sync(); chips(); table(); drawBars(); drawChart(); };
    $("#cp-range").onclick = (e) => { const b = e.target.closest("[data-d]"); if (!b) return; CMP.days = +b.dataset.d; document.querySelectorAll("#cp-range button").forEach((x) => x.classList.toggle("on", x === b)); drawChart(); };
    CMP.table = table;
  },
  live() { CMP.table?.(); },
};

/* ---------------- SIGN IN / REGISTER (locked) ---------------- */
function authPage(kind) {
  const reg = kind === "register";
  const lockMsg = `<div class="lock-banner" role="status">${IC.lock}<div><b>${reg ? "Registration" : "Sign-in"} is locked for now.</b><br>Accounts have not been switched on yet. The dashboard, markets and every tool stay open to everyone, and your watchlist and alerts are saved in this browser.</div></div>`;
  const dis = `disabled aria-disabled="true"`;
  return `<div class="auth"><div class="auth-side"><span class="eyebrow" style="background:#ffffff26;color:#fff;align-self:flex-start">${IC.lock.replace("<svg", '<svg class="inl"')}Coming later</span><h2>${reg ? "Create your Stock Pulse account" : "Welcome back"}</h2><p style="margin:0;opacity:.92">${reg ? "When accounts open you will be able to:" : "Accounts will add:"}</p>
    <ul><li>${IC.check}Sync your watchlist across devices</li><li>${IC.check}Keep price alerts when the browser is closed</li><li>${IC.check}Save custom comparisons and layouts</li></ul></div>
    <div class="auth-main"><h1>${reg ? "Create account" : "Sign in"}</h1><p class="sub" style="font-size:15px;margin:0">${reg ? "Join Stock Pulse." : "Sign in to your Stock Pulse account."}</p>${lockMsg}
    <form data-locked-form novalidate aria-label="${reg ? "Create account" : "Sign in"} (locked)">
      ${reg ? `<div class="row2"><label class="field">First name<input ${dis} placeholder="Ada"></label><label class="field">Last name<input ${dis} placeholder="Lovelace"></label></div>` : ""}
      <label class="field">Email<input type="email" ${dis} placeholder="you@example.com" autocomplete="email"></label>
      <label class="field">Password<input type="password" ${dis} placeholder="${reg ? "At least 8 characters" : "Your password"}" autocomplete="${reg ? "new-password" : "current-password"}"></label>
      ${reg ? `<label class="field">Confirm password<input type="password" ${dis} placeholder="Repeat password"></label><label class="check"><input type="checkbox" ${dis}> I agree to the terms</label>` : `<label class="check"><input type="checkbox" ${dis}> Remember me</label>`}
      <button class="btn lg locked" type="button" ${dis}>${IC.lock.replace("<svg", '<svg class="inl"')}${reg ? "Create account" : "Sign in"} (locked)</button></form>
    <p class="alt">${reg ? 'Already have an account? <a href="#/login">Sign in</a>' : 'New here? <a href="#/register">Create an account</a>'} · <a href="#/dashboard">Continue to dashboard</a></p></div></div>`;
}
PAGES.login = { view: () => authPage("login") };
PAGES.register = { view: () => authPage("register") };
