/* Stock Pulse SPA — hash routing, WebSocket-driven refresh (no polling of prices).
   v2.1: lazy charts, pages.js, dropdown nav. v2.0: price alerts, company profiles, news, index proxies, candlestick/volume/zoom charts, animations. */
const API = "/api";
const $ = (s, r = document) => r.querySelector(s);
const S = { companies: [], summary: null, meta: null, status: null, charts: {}, notes: [], unread: 0, sort: "rank_cap", order: "asc",
  q: "", sector: "", quick: "all", trendDays: 90, heatSector: "", perfItems: [], lastHash: null, cmp: null, cmpMode: "pct", prev: {}, cache: {}, dataVer: 0, io: [], pf: {}, retPeriod: "1M", quiet: false };
const REDUCED = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;

const ls = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};
let watch = new Set(ls.get("sp_watch", []));
const saveWatch = () => ls.set("sp_watch", [...watch]);
let alerts = ls.get("sp_alerts", []);          // [{id, sym, dir: "above"|"below", price, created, fired}]
const saveAlerts = () => ls.set("sp_alerts", alerts);

/* ---------- helpers ---------- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const n = (v) => (v == null || v === "" ? null : Number(v));
const fmt = (v, d = 2) => (n(v) == null ? "–" : n(v).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }));
const big = (v) => {
  v = n(v); if (v == null) return "–";
  for (const [d, s] of [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]]) if (Math.abs(v) >= d) return (v / d).toFixed(1) + s;
  return v.toFixed(0);
};
const sign = (v) => (n(v) > 0 ? "+" : "");
const cls = (v) => (n(v) > 0 ? "up" : n(v) < 0 ? "down" : "flat");
const chip = (v, suffix = "%") => n(v) == null ? `<span class="chip flat">–</span>` : `<span class="chip ${cls(v)}">${sign(v)}${fmt(v)}${suffix}</span>`;
const agoText = (ts) => {
  if (!ts) return "–";
  const sec = Math.max(0, (Date.now() - new Date(ts)) / 1000);
  if (sec < 90) return "just now";
  if (sec < 5400) return Math.round(sec / 60) + " min ago";
  if (sec < 172800) return Math.round(sec / 3600) + " h ago";
  return Math.round(sec / 86400) + " d ago";
};
/* an age that keeps itself correct while the page stays open (updated by a local timer, no network) */
const ago = (ts) => `<span data-ago="${esc(ts || "")}">${agoText(ts)}</span>`;
const dateOnly = (ts) => (ts ? String(ts).slice(0, 10) : "–");
const srcTitle = { finnhub: "Finnhub quote, polled by the ingestor (not a tick-by-tick feed)", massive: "Massive end-of-day bar", csv: "Sample CSV file (not market data)" };
const srcBadge = (s) => `<span class="src ${s === "csv" ? "" : "api"}" title="${esc(srcTitle[s] || "Stored data")}">${s === "csv" ? "CSV data" : esc(s || "stored")}</span>`;
const isHttp = (u) => typeof u === "string" && /^https?:\/\//i.test(u);

async function get(path) {
  const r = await fetch(API + path);
  if (!r.ok) throw new Error(`${path} → HTTP ${r.status}`);
  return r.json();
}
/* short client-side cache for backend endpoints that are already cached server-side (news, indices) */
async function getCached(key, path, ttlMs) {
  const hit = S.cache[key];
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  const data = await get(path);
  S.cache[key] = { at: Date.now(), data };
  return data;
}
/* a pushed batch makes the data-backed caches stale; news and index ETFs keep their own TTL */
function invalidateData() { for (const k of Object.keys(S.cache)) if (/^(bundle|perf|trend)/.test(k)) delete S.cache[k]; S.dataVer++; }
/* set HTML and fade the new content in (skipped for live refreshes and reduced motion) */
function setHTML(el, html) {
  if (!el) return; el.innerHTML = html;
  if (S.quiet || REDUCED) return;
  el.classList.remove("swap-in"); void el.offsetWidth; el.classList.add("swap-in");
}
/* run fn when el is about to scroll into view: charts below the fold are drawn on demand, keeping first load light */
function whenVisible(el, fn) {
  if (!el) return; if (!("IntersectionObserver" in window)) return fn();
  let done = false;
  const run = () => { if (done) return; done = true; io.disconnect(); fn(); };
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) run(); }, { rootMargin: "240px" });
  io.observe(el); S.io.push(io);
  // safety net: if the user flings past it, or never scrolls, draw it in an idle moment a few seconds later so it is ready (no pop-in)
  setTimeout(() => (window.requestIdleCallback || ((f) => f()))(() => { if (el.isConnected) run(); }), 4000);
}
function toast(m) { const t = $("#toast"); t.textContent = m; t.classList.remove("hidden"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add("hidden"), 4000); }
function banner(m) { const b = $("#banner"); if (!m) return b.classList.add("hidden"); b.textContent = m; b.classList.remove("hidden"); }

/* Company logos: the logo URL stored from the provider profile is used first; otherwise a public logo host; then
   initials. A failed image is replaced by the initials through one delegated listener (no inline handlers). */
const companyOf = (sym) => S.companies.find((c) => c.symbol === sym);
function logo(sym, size = "") {
  const c = companyOf(sym);
  const url = isHttp(c?.logo_url) ? c.logo_url : `https://financialmodelingprep.com/image-stock/${encodeURIComponent(sym)}.png`;
  return `<span class="logo ${size}" data-initials="${esc(sym).slice(0, 2)}"><img src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer"></span>`;
}
document.addEventListener("error", (e) => {
  const img = e.target;
  if (img && img.tagName === "IMG" && img.parentNode?.classList.contains("logo")) img.parentNode.textContent = img.parentNode.dataset.initials || "";
}, true);

function sparkline(vals, change) {
  if (!vals || vals.length < 2) return `<div class="na">Not enough history yet</div>`;
  const w = 300, h = 60, min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
  const pts = vals.map((v, i) => [i / (vals.length - 1) * w, h - 4 - (v - min) / span * (h - 8)]);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ");
  const up = (n(change) ?? (vals.at(-1) - vals[0])) >= 0;
  const col = up ? "#16a34a" : "#dc2626", id = "g" + Math.random().toString(36).slice(2, 8);
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".25"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
  <path d="${line} L${w} ${h} L0 ${h} Z" fill="url(#${id})" stroke="none"/><path class="spark-line" d="${line}" stroke="${col}" fill="none" vector-effect="non-scaling-stroke"/></svg>`;
}

const ICON = {
  building: '<svg viewBox="0 0 24 24"><rect x="5" y="3" width="14" height="18" rx="1"/><path d="M9 7h2M13 7h2M9 11h2M13 11h2M9 15h2M13 15h2"/></svg>',
  trend: '<svg viewBox="0 0 24 24"><path d="M4 4v16h16M8 15l3-4 3 2 5-6"/></svg>',
  bars: '<svg viewBox="0 0 24 24"><path d="M6 20v-8M12 20V6M18 20v-5"/></svg>',
  sector: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="5"/><rect x="3" y="16" width="6" height="5"/><rect x="15" y="16" width="6" height="5"/><path d="M12 8v4M6 16v-4h12v4"/></svg>',
  smile: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 14c1 1.5 2.3 2 4 2s3-.5 4-2M9 9.5h.01M15 9.5h.01"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.5 2.9 1-6.1L3.2 9.5l6.1-.9z"/></svg>',
  bell: '<svg viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};

function stockCard(c) {
  const on = watch.has(c.symbol);
  return `<a class="card stock" href="#/stock/${esc(c.symbol)}">
    <div class="top">${logo(c.symbol)}<div class="nm"><b>${esc(c.symbol)}</b><span>${esc(c.name || c.symbol)}</span></div>${srcBadge(c.source)}</div>
    <div class="price" data-price="${esc(c.symbol)}">${fmt(c.price)}</div>
    <div class="chg"><span class="${cls(c.change_abs)}" style="font-weight:600">${sign(c.change_abs)}${fmt(c.change_abs)}</span>${chip(c.change_1d)}${on ? `<span class="muted" title="In your watchlist">${ICON.star.replace("<svg", '<svg class="mini-star"')}</span>` : ""}</div>
    <div class="spark">${sparkline(c.spark, c.change_1d)}</div>
    <div class="foot"><span style="color:var(--blue);font-weight:500">View details</span><span title="${esc(c.price_ts || "")}">price ${ago(c.price_ts)}</span></div></a>`;
}

/* ---------- price alerts (kept in this browser, checked on every pushed update) ---------- */
function checkAlerts() {
  let changed = false;
  for (const a of alerts) {
    if (a.fired) continue;
    const c = companyOf(a.sym), p = n(c?.price);
    if (p == null) continue;
    if ((a.dir === "above" && p >= a.price) || (a.dir === "below" && p <= a.price)) {
      a.fired = { at: new Date().toISOString(), price: p }; changed = true;
      const text = `Alert: ${a.sym} is ${a.dir} ${fmt(a.price)} (now ${fmt(p)})`;
      S.notes.unshift({ text, at: new Date().toLocaleTimeString() }); S.unread++; toast(text);
      try { if ("Notification" in window && Notification.permission === "granted") new Notification("Stock Pulse", { body: text }); } catch { /* not allowed */ }
    }
  }
  if (changed) { saveAlerts(); renderBell(); if (location.hash.startsWith("#/stock") || location.hash.startsWith("#/watchlist")) fillAlertLists(); }
}
function alertRow(a) {
  const st = a.fired ? `<span class="chip up">triggered ${agoText(a.fired.at)}</span>` : `<span class="chip flat">waiting</span>`;
  return `<div class="alert-row"><a href="#/stock/${esc(a.sym)}"><b>${esc(a.sym)}</b></a><span>${a.dir === "above" ? "rises to" : "falls to"} <b>${fmt(a.price)}</b></span>${st}
    <button class="icon-btn sm" data-del-alert="${esc(a.id)}" aria-label="Remove alert">${ICON.x}</button></div>`;
}
function fillAlertLists() {
  document.querySelectorAll("[data-alerts]").forEach((el) => {
    const sym = el.dataset.alerts, list = alerts.filter((a) => !sym || a.sym === sym);
    el.innerHTML = list.length ? list.map(alertRow).join("") : `<div class="muted" style="padding:8px 0">No alerts yet. Open a stock and choose “Set alert”.</div>`;
  });
}
function openAlertModal(sym) {
  const c = companyOf(sym), p = n(c?.price);
  const m = $("#modal");
  m.innerHTML = `<div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="al-title">
    <h3 id="al-title" style="margin:0 0 4px">Price alert for ${esc(sym)}</h3>
    <p class="muted" style="margin:0 0 14px">Latest price ${fmt(p)}. You are notified here while this page is open.</p>
    <label class="field">Notify me when the price<select id="al-dir"><option value="above">rises to or above</option><option value="below">falls to or below</option></select></label>
    <label class="field">Target price<input id="al-price" type="number" step="0.01" min="0.01" value="${p ? (p * 1.05).toFixed(2) : ""}"></label>
    <p id="al-err" class="down" style="min-height:18px;margin:6px 0"></p>
    <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn ghost" id="al-cancel">Cancel</button><button class="btn" id="al-ok">Create alert</button></div></div>`;
  m.classList.remove("hidden", "closing");
  const close = () => { m.classList.add("closing"); setTimeout(() => m.classList.add("hidden"), REDUCED ? 0 : 160); document.removeEventListener("keydown", esc_); };
  const esc_ = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", esc_);
  m.onclick = (e) => { if (e.target === m) close(); };
  $("#al-cancel").onclick = close;
  $("#al-ok").onclick = () => {
    const price = Number($("#al-price").value), dir = $("#al-dir").value;
    if (!Number.isFinite(price) || price <= 0) { $("#al-err").textContent = "Enter a price greater than zero."; return; }
    if (alerts.length >= 30) { $("#al-err").textContent = "You can keep up to 30 alerts. Remove one first."; return; }
    alerts.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), sym, dir, price, created: new Date().toISOString(), fired: null });
    saveAlerts(); close(); fillAlertLists(); toast(`Alert set: ${sym} ${dir === "above" ? "≥" : "≤"} ${fmt(price)}`); checkAlerts();
  };
  setTimeout(() => $("#al-price")?.focus(), 30);
}

/* ---------- news / indices components ---------- */
function newsList(res) {
  if (!res) return `<div class="empty">Loading news…</div>`;
  const note = res.stale ? `<p class="muted note-line">Provider unavailable (${esc(res.error || "error")}). Showing headlines saved ${agoText(res.fetched_at)}.</p>` : "";
  if (!res.items?.length) return `<div class="empty">${res.error ? "News is unavailable right now: " + esc(res.error) : "No recent headlines."}</div>`;
  return note + res.items.map((i) => `<a class="news" href="${esc(isHttp(i.url) ? i.url : "#")}" target="_blank" rel="noopener noreferrer">
    <b>${esc(i.headline)}</b>${i.summary ? `<span class="muted">${esc(i.summary)}</span>` : ""}
    <small class="muted">${esc(i.source || "Unknown source")} · ${i.published_at ? esc(new Date(i.published_at).toLocaleString()) : "date unknown"}</small></a>`).join("") +
    `<p class="muted note-line">Headlines via Finnhub, fetched ${agoText(res.fetched_at)}.</p>`;
}
function indicesHtml(res) {
  if (!res || !res.items?.length) return `<div class="card empty" style="grid-column:1/-1">Index proxies unavailable${res?.error ? ": " + esc(res.error) : ""}.</div>`;
  return res.items.map((i) => `<div class="card idx"><div class="lab">${esc(i.name)}</div>
    <div class="val">${fmt(i.price)}</div><div>${chip(i.change_pct)} <span class="muted">${sign(i.change_abs)}${fmt(i.change_abs)}</span></div>
    <small class="muted">${esc(i.symbol)} · quote ${ago(i.as_of)}${res.stale ? " · saved copy" : ""}</small></div>`).join("");
}

/* ---------- data ---------- */
const EMPTY_SUMMARY = { companies: 0, records: 0, as_of: null, market_cap_count: 0, combined_market_cap: null, market_index: null,
  volume: null, top_sector: null, sector_performance: [], sentiment: null, advancing: 0, declining: 0 };
async function loadData() {
  const [companies, summary] = await Promise.all([get("/companies?sort=rank_cap&order=asc"), get("/dashboard/summary")]);
  S.companies = Array.isArray(companies) ? companies : []; S.summary = { ...EMPTY_SUMMARY, ...(summary || {}) };
  S.dataVer++; renderTicker(); renderBanner(); checkAlerts();
}
async function loadMeta() {
  try { S.meta = await get("/meta"); } catch { S.meta = null; }
  renderFooter();
  loadStatus();
}
async function loadStatus() {
  try { S.status = await get("/market/status"); } catch { S.status = null; }
  renderTicker(); renderBanner();
}
function marketText() {
  const st = S.status;
  if (!st) return "market status unknown";
  return `US market ${st.open ? "open" : "closed"}${st.estimated ? " (estimated)" : ""}`;
}
function renderBanner() {
  const m = S.meta;
  if (m && !m.providers.finnhub && !m.providers.massive) return banner("No market-data API keys are configured, so only the sample CSV data is shown. Add FINNHUB_API_KEY and MASSIVE_API_KEY to .env and restart the stack.");
  if (!S.companies.length) return banner("No market data is available yet. The pipeline fills this page after the first batch; if it stays empty, check the API keys in .env and run: docker compose logs ingestor worker");
  const t = S.summary?.as_of;
  const age = t ? (Date.now() - new Date(t)) / 864e5 : null;
  const closed = S.status && !S.status.open;
  banner(age != null && age > 4 ? `The newest stored price is ${Math.round(age)} day(s) old. The market may be closed, an API free-tier limit may be reached, or the data source is unavailable.`
    : (age != null && age > 1.2 && !closed ? "Prices are older than a day although the market looks open: a provider may be unavailable or rate limited. Values shown are the last stored ones." : ""));
}
function renderTicker() {
  const cs = S.companies, every = S.meta?.ingest_interval_min;
  $("#ticker-meta").innerHTML = cs.length ? `${esc(marketText())} · quotes polled${every ? " every " + every + " min" : ""} · newest ${ago(S.summary?.as_of)}` : "no data yet";
  if (!cs.length) { $("#ticker-inner").innerHTML = `<span class="tick muted">Waiting for the first batch…</span>`; return; }
  const item = (c) => `<a class="tick" href="#/stock/${esc(c.symbol)}">${logo(c.symbol, "sm")}<span class="sym">${esc(c.symbol)}</span><span class="nm">${esc(c.name || "")}</span><b data-price="${esc(c.symbol)}">${fmt(c.price)}</b>${chip(c.change_1d).replace('class="chip', 'class="chip arrow')}</a>`;
  const html = cs.map(item).join("");
  $("#ticker-inner").innerHTML = html + html;
}

/* ---------- views ---------- */
/* ---------- shared widgets (dashboard, watchlist, home) ---------- */
const TREND_RANGES = [["1M", 30], ["3M", 90], ["6M", 180]];
const intensity = (v, full = 3) => Math.min(Math.abs(n(v) ?? 0) / full, 1) * 0.55 + 0.08;   // heat colour strength from |change|
function heatHtml(cs, { grouped = false } = {}) {
  const withChange = cs.filter((c) => n(c.price) != null);
  if (!withChange.length) return `<div class="empty">No companies to show yet.</div>`;
  const caps = withChange.map((c) => n(c.market_cap) || 0), maxCap = Math.max(...caps, 0);
  const tile = (c) => {
    const ch = n(c.change_1d), k = ch == null ? "" : ch >= 0 ? "up" : "down";
    const w = maxCap > 0 ? Math.round(96 + 150 * Math.sqrt((n(c.market_cap) || maxCap * 0.05) / maxCap)) : 130;
    return `<a class="tile ${k}" style="--w:${w}px;--i:${intensity(ch).toFixed(2)}" href="#/stock/${esc(c.symbol)}" title="${esc(c.name || c.symbol)} · cap ${big(c.market_cap)} · ${ch == null ? "no change data" : sign(ch) + fmt(ch) + "%"}">
      <div><b>${esc(c.symbol)}</b><span>${esc(c.name || "")}</span></div><div class="pc">${ch == null ? "–" : sign(ch) + fmt(ch) + "%"}</div></a>`;
  };
  if (!grouped) return `<div class="heat">${[...withChange].sort((a, b) => (n(b.market_cap) || 0) - (n(a.market_cap) || 0)).map(tile).join("")}</div>`;
  const by = {}; withChange.forEach((c) => (by[c.sector || "Other"] ||= []).push(c));
  return Object.entries(by).sort((a, b) => b[1].reduce((t, c) => t + (n(c.market_cap) || 0), 0) - a[1].reduce((t, c) => t + (n(c.market_cap) || 0), 0))
    .map(([sec, list]) => { const avg = list.filter((c) => n(c.change_1d) != null).reduce((t, c, _, a) => t + n(c.change_1d) / a.length, 0);
      return `<div class="heat-group"><h3><span>${esc(sec)}</span><span class="${cls(avg)}">${sign(avg)}${fmt(avg)}% avg</span></h3><div class="heat">${list.sort((a, b) => (n(b.market_cap) || 0) - (n(a.market_cap) || 0)).map(tile).join("")}</div></div>`; }).join("");
}
function heatFilterChips(cs) {
  const secs = [...new Set(cs.map((c) => c.sector || "Other"))].sort();
  if (secs.length < 2) return "";
  return `<button class="chipbtn ${S.heatSector ? "" : "on"}" data-hsec="">All sectors</button>` + secs.map((x) => `<button class="chipbtn ${S.heatSector === x ? "on" : ""}" data-hsec="${esc(x)}">${esc(x)}</button>`).join("");
}
const retData = (items, period) => items.filter((r) => n(r.returns?.[period]) != null).map((r) => ({ s: r.symbol, v: +n(r.returns[period]).toFixed(2) })).sort((a, b) => b.v - a.v);
function drawReturns(items) {
  const box = $("#d-ret-box"); if (!box) return;
  const d = retData(items, S.retPeriod), note = $("#d-ret-note");
  if (!d.length) { S.charts["d-ret"]?.destroy(); delete S.charts["d-ret"]; box.innerHTML = `<div class="empty">No stored history reaches back ${esc(S.retPeriod)} yet, so no ${esc(S.retPeriod)} returns can be shown.</div>`; if (note) note.textContent = ""; return; }
  if (!$("#d-ret")) { box.innerHTML = '<canvas id="d-ret"></canvas>'; }
  chart("d-ret", { type: "bar", data: { labels: d.map((x) => x.s), datasets: [{ data: d.map((x) => x.v), backgroundColor: d.map((x) => (x.v >= 0 ? "#16a34a" : "#dc2626")) }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => `${S.retPeriod} return: ${sign(c.parsed.y)}${c.parsed.y.toFixed(2)}%` } } }, scales: { y: { ticks: { callback: (v) => v + "%" } } } } });
  if (note) note.textContent = `${d.length} of ${items.length} companies have stored history for ${S.retPeriod}; the rest are left out, not estimated.`;
}
function perfCell(v) {
  if (n(v) == null) return `<td class="ret na" title="Stored history does not reach back far enough">–</td>`;
  return `<td class="ret ${n(v) >= 0 ? "cellup" : "celldown"}" style="--i:${(intensity(v, 25) * 0.6).toFixed(2)}"><span class="${cls(v)}">${sign(v)}${fmt(v)}%</span></td>`;
}
function perfTable(items, empty = "No stored history yet.") {
  if (!items?.length) return `<div class="empty">${empty}</div>`;
  const cols = ["1W", "1M", "3M", "6M", "YTD", "1Y"];
  return `<div class="tablewrap"><table><tr><th>Company</th>${cols.map((c) => `<th class="ret">${c}</th>`).join("")}</tr>${items.map((r) =>
    `<tr class="row" data-sym="${esc(r.symbol)}"><td><div class="who">${logo(r.symbol, "sm")}<div><b>${esc(r.symbol)}</b><small>${esc(r.name || "")}</small></div></div></td>${cols.map((c) => perfCell(r.returns?.[c])).join("")}</tr>`).join("")}</table></div>
    <p class="muted note-line">Returns are measured from the newest stored close back to the close on or before each date. A dash means the stored history does not reach back that far (${esc(String(S.meta?.history_days ?? 400))} days of daily bars are requested from the provider).</p>`;
}
function marketInsights(cs, s) {
  const out = [], withCh = cs.filter((c) => n(c.change_1d) != null);
  if (withCh.length) out.push([ICON.trend, `<b>${s.advancing} of ${withCh.length}</b> tracked companies are up on the latest 1-day change; ${s.declining} are down.`]);
  const sp = s.sector_performance || [];
  if (sp.length >= 2) out.push([ICON.sector, `<b>${esc(sp[0].sector)}</b> leads with ${sign(sp[0].avg_change)}${fmt(sp[0].avg_change)}% on average; <b>${esc(sp.at(-1).sector)}</b> trails at ${sign(sp.at(-1).avg_change)}${fmt(sp.at(-1).avg_change)}%.`]);
  if (withCh.length) { const m = [...withCh].sort((a, b) => Math.abs(n(b.change_1d)) - Math.abs(n(a.change_1d)))[0];
    out.push([ICON.bars, `Biggest move: <a href="#/stock/${esc(m.symbol)}" style="color:var(--blue);font-weight:600">${esc(m.symbol)}</a> at ${sign(m.change_1d)}${fmt(m.change_1d)}% (${fmt(m.price)}).`]); }
  const act = cs.filter((c) => n(c.volume) != null).sort((a, b) => n(b.volume) - n(a.volume))[0];
  if (act) out.push([ICON.building, `Highest volume: <b>${esc(act.symbol)}</b> with ${big(act.volume)} shares${act.volume_ts ? " on " + esc(dateOnly(act.volume_ts)) : ""}.`]);
  return out.length ? out.map(([i, t]) => `<div class="insight"><span class="ico">${i}</span><p>${t}</p></div>`).join("") : `<div class="empty">Insights appear once price changes are available.</div>`;
}
function watchInsights() {
  const list = S.companies.filter((c) => watch.has(c.symbol));
  if (!list.length) return `<div class="empty" style="padding:22px 8px">Your watchlist is empty.<br><a href="#/markets" style="color:var(--blue);font-weight:600">Star companies on Markets</a> to see insights here.</div>`;
  const ch = list.filter((c) => n(c.change_1d) != null), avg = ch.length ? ch.reduce((t, c) => t + n(c.change_1d), 0) / ch.length : null;
  const best = [...ch].sort((a, b) => n(b.change_1d) - n(a.change_1d))[0], worst = [...ch].sort((a, b) => n(a.change_1d) - n(b.change_1d))[0];
  const secs = {}; list.forEach((c) => { secs[c.sector || "Other"] = (secs[c.sector || "Other"] || 0) + 1; });
  const waiting = alerts.filter((a) => !a.fired).length;
  return `<div class="mini-stats"><div><small>Companies</small><b>${list.length}</b></div><div><small>Average 1-day change</small><b class="${cls(avg)}">${avg == null ? "–" : sign(avg) + fmt(avg) + "%"}</b></div>
    <div><small>Best today</small><b>${best ? `<a href="#/stock/${esc(best.symbol)}">${esc(best.symbol)}</a> <span class="up">${sign(best.change_1d)}${fmt(best.change_1d)}%</span>` : "–"}</b></div>
    <div><small>Weakest today</small><b>${worst ? `<a href="#/stock/${esc(worst.symbol)}">${esc(worst.symbol)}</a> <span class="${cls(worst.change_1d)}">${sign(worst.change_1d)}${fmt(worst.change_1d)}%</span>` : "–"}</b></div></div>
    <div class="tags">${Object.entries(secs).map(([k, v]) => `<span>${esc(k)} · ${v}</span>`).join("")}</div>
    <p class="muted note-line">${waiting} price alert${waiting === 1 ? "" : "s"} waiting. <a href="#/watchlist" style="color:var(--blue)">Open watchlist</a></p>`;
}
/* a number that counts up once when it appears (skipped for reduced motion) */
function countUp(root = document) {
  if (REDUCED) return;
  root.querySelectorAll("[data-count]").forEach((el) => {
    const end = Number(el.dataset.count); if (!Number.isFinite(end)) return;
    const dec = Number(el.dataset.dec || 0), pre = el.dataset.pre || "", suf = el.dataset.suf || "", t0 = performance.now(), dur = 700;
    const step = (t) => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = pre + (end * e).toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec }) + suf; if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
}

/* ---------- dashboard ---------- */
function viewDashboard() {
  const s = S.summary, cs = S.companies;
  if (!s) return `<div class="grid kpis">${'<div class="skel"></div>'.repeat(5)}</div>`;
  const sb = s.sentiment, pillCls = sb === "Bearish" ? "bear" : sb === "Neutral" ? "neu" : "";
  const featured = cs.slice(0, 4), tot = s.advancing + s.declining || 1;
  const cnt = (v, dec = 0, pre = "", suf = "") => (n(v) == null ? "–" : `<span data-count="${n(v)}" data-dec="${dec}" data-pre="${pre}" data-suf="${suf}">${pre}${n(v).toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec })}${suf}</span>`);
  return `<div class="page-head"><div><h1>Dashboard</h1>
  <p class="sub">Latest stored data per symbol · as of ${s.as_of ? new Date(s.as_of).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "–"} · last refreshed ${new Date().toLocaleTimeString()}</p></div>
  <div class="head-actions"><a class="btn ghost" href="#/compare">Compare companies</a><a class="btn" href="#/markets">Explore all stocks</a></div></div>
  <div class="grid kpis">
    <div class="card kpi"><div class="ic">${ICON.building}</div><div><div class="lab">Tracked companies</div><div class="val">${cnt(s.companies)}</div><div class="sm">${s.market_cap_count ? "combined cap " + big(s.combined_market_cap) : "market cap not provided"} · ${s.records.toLocaleString()} records</div></div></div>
    <div class="card kpi"><div class="ic">${ICON.trend}</div><div><div class="lab">Market index</div><div class="val ${cls(s.market_index)}">${n(s.market_index) == null ? "–" : cnt(s.market_index, 2, n(s.market_index) > 0 ? "+" : "", "%")}</div><div class="sm">equal-weighted avg change</div></div></div>
    <div class="card kpi"><div class="ic">${ICON.bars}</div><div><div class="lab">Market volume</div><div class="val">${big(s.volume)}</div><div class="sm">shares, latest known per stock</div></div></div>
    <div class="card kpi"><div class="ic">${ICON.sector}</div><div><div class="lab">Top sector</div><div class="val txt">${esc(s.top_sector?.name || "–")}</div><div class="sm">${s.top_sector ? sign(s.top_sector.avg_change) + fmt(s.top_sector.avg_change) + "% avg change" : "no change data"}</div></div></div>
    <div class="card kpi"><div class="ic">${ICON.smile}</div><div><div class="lab">Market sentiment</div><div class="val" style="font-size:14px;margin:4px 0">${sb ? `<span class="pill ${pillCls}">${sb}</span>` : "–"}</div><div class="sm">${s.advancing} advancing · ${s.declining} declining</div></div></div>
  </div>
  <div class="dash-grid" style="margin-top:16px">
    <div class="card"><div class="chart-head"><div><h3 style="margin:0">Market trend</h3><span class="muted" style="font-size:12.5px">Equal-weighted performance of tracked companies, from stored closes</span></div>
      <span class="seg" id="d-trend-range">${TREND_RANGES.map(([l, d]) => `<button class="${d === S.trendDays ? "on" : ""}" data-trend="${d}">${l}</button>`).join("")}</span></div>
      <div class="chartbox loading" id="d-trend-box"><canvas id="d-trend"></canvas></div><p class="muted note-line" id="d-trend-note"></p></div>
    <div class="card"><h3 style="margin:0 0 2px">Market breadth</h3><div class="breadth-big ${cls(s.advancing - s.declining)}">${s.advancing}<span class="muted" style="font-size:18px;font-weight:500"> / ${s.advancing + s.declining}</span></div>
      <div class="breadth-bar" role="img" aria-label="${s.advancing} advancing, ${s.declining} declining"><i class="a" style="width:${(s.advancing / tot * 100).toFixed(1)}%"></i><i class="d" style="width:${(s.declining / tot * 100).toFixed(1)}%"></i></div>
      <div class="breadth-legend"><span class="up">${s.advancing} advancing</span><span class="down">${s.declining} declining</span></div>
      <h3 style="margin:18px 0 4px;font-size:15px">Market insights</h3><div>${marketInsights(cs, s)}</div></div>
  </div>
  <div class="grid grid2" style="margin-top:16px">
    <div class="card"><div class="chart-head"><div><h3 style="margin:0">Sector performance</h3><span class="muted" style="font-size:12.5px">Average 1-day change per sector</span></div></div><div class="chartbox sm loading"><canvas id="d-sector"></canvas></div></div>
    <div class="card"><div class="chart-head"><div><h3 style="margin:0">Day change by company</h3><span class="muted" style="font-size:12.5px">Latest 1-day change, best to worst</span></div></div><div class="chartbox sm loading" id="d-day-box" style="height:${Math.max(240, cs.filter((c) => n(c.change_1d) != null).length * 26 + 40)}px"><canvas id="d-day"></canvas></div></div>
  </div>
  <div class="sec-head"><h2>Market indices <small class="muted" style="font-weight:400">tracked through index ETFs</small></h2><span class="muted" id="mkt-status">${esc(marketText())}</span></div>
  <div class="grid idxs" id="indices">${'<div class="skel" style="height:96px"></div>'.repeat(3)}</div>
  <div class="sec-head"><h2>Sector heatmap <small class="muted" style="font-weight:400">size = market cap · colour = 1-day change</small></h2><a href="#/heatmap">Full heatmap</a></div>
  <div class="card"><div class="chips" id="heat-filter" style="margin-top:0">${heatFilterChips(cs)}</div><div id="heat-box">${heatHtml(S.heatSector ? cs.filter((c) => (c.sector || "Other") === S.heatSector) : cs)}</div><div class="heat-legend"><span>Falling</span><i></i><span>Rising</span></div></div>
  <div class="sec-head"><h2>Featured companies</h2><a href="#/markets">Explore all stocks</a></div>
  ${featured.length ? `<div class="grid cards4">${featured.map(stockCard).join("")}</div>` : `<div class="card empty">No data yet. The first batch is being ingested — this page updates automatically.</div>`}
  <div class="grid grid2" style="margin-top:8px">
    <div><div class="sec-head"><h2>Top gainers &amp; losers</h2><a href="#/markets/gainers">See all</a></div><div class="card" id="movers"><div class="skel" style="height:200px"></div></div></div>
    <div><h2>Market share <small class="muted" style="font-weight:400">of selected watchlist</small></h2><div class="card"><div class="chartbox sm loading"><canvas id="c-share"></canvas></div></div></div>
  </div>
  <div class="grid grid2">
    <div><div class="sec-head"><h2>Most actively traded <small class="muted" style="font-weight:400">by latest known volume</small></h2><a href="#/markets/active">See all</a></div><div class="card" id="active"><div class="skel" style="height:160px"></div></div></div>
    <div><h2>Trading volume <small class="muted" style="font-weight:400">top companies</small></h2><div class="card"><div class="chartbox sm loading"><canvas id="d-vol"></canvas></div></div></div>
  </div>
  <div class="sec-head"><h2>Returns comparison</h2><span class="seg" id="ret-seg">${["1W", "1M", "3M", "6M", "YTD"].map((p) => `<button class="${p === S.retPeriod ? "on" : ""}" data-ret="${p}">${p}</button>`).join("")}</span></div>
  <div class="card"><div class="chartbox loading" id="d-ret-box"><canvas id="d-ret"></canvas></div><p class="muted note-line" id="d-ret-note"></p></div>
  <div class="sec-head"><h2>Historical performance</h2><a href="#/analytics/performance">Open in Analytics</a></div>
  <div class="card" id="perf"><div class="skel" style="height:220px"></div></div>
  <div class="grid grid2" style="margin-top:8px">
    <div><div class="sec-head"><h2>Your watchlist</h2><a href="#/watchlist">Manage</a></div><div class="card" id="d-watch">${watchInsights()}</div></div>
    <div><div class="sec-head"><h2>Market news</h2><a href="#/news">All headlines</a></div><div class="card" id="news-box"><div class="skel" style="height:160px"></div></div></div>
  </div>`;
}
async function drawTrend(res) {
  let el = $("#d-trend"); const box = $("#d-trend-box"); if (!box) return;
  if (!el) { box.innerHTML = '<canvas id="d-trend"></canvas>'; el = $("#d-trend"); }
  const note = $("#d-trend-note"), pts = res?.points || [];
  if (!pts.length) { S.charts["d-trend"]?.destroy(); delete S.charts["d-trend"]; box.innerHTML = `<div class="empty">Not enough stored history for a trend line yet. It appears after the provider history has been ingested.</div>`; if (note) note.textContent = ""; return; }
  const up = pts.at(-1).pct >= 0, col = up ? "#16a34a" : "#dc2626";
  chart("d-trend", { type: "line", data: { labels: pts.map((p) => p.ts), datasets: [{ data: pts.map((p) => p.pct), borderColor: col, backgroundColor: col + "22", fill: true, tension: .25, borderWidth: 2, pointRadius: pts.length < 15 ? 3 : 0, pointHoverRadius: 4 }] },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false }, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => `${sign(c.parsed.y)}${c.parsed.y.toFixed(2)}% (${pts[c.dataIndex].n} companies)` } } },
      scales: { y: { ticks: { callback: (v) => v + "%" } }, x: { ticks: { maxTicksLimit: 7 } } } } });
  if (note) note.textContent = `${pts.length} days from ${pts[0].ts} to ${pts.at(-1).ts} · ${res.symbols.length} companies · ${sign(pts.at(-1).pct)}${pts.at(-1).pct.toFixed(2)}% over the period.`;
}
async function afterDashboard(quiet) {
  await ensureCharts();
  const moverRow = (r) => `<tr class="row" data-sym="${esc(r.symbol)}"><td><div class="who">${logo(r.symbol, "sm")}<b>${esc(r.symbol)}</b></div></td><td data-price="${esc(r.symbol)}">${fmt(r.price)}</td><td>${chip(r.change_1d)}</td></tr>`;
  const actRow = (r) => `<tr class="row" data-sym="${esc(r.symbol)}"><td><div class="who">${logo(r.symbol, "sm")}<b>${esc(r.symbol)}</b></div></td><td>${big(r.volume)}</td><td class="muted">${dateOnly(r.volume_ts)}</td><td>${chip(r.change_1d)}</td></tr>`;
  const cs = S.companies, s = S.summary || EMPTY_SUMMARY;
  // 1) request everything at once, draw as each part arrives
  const bundleP = getCached("bundle", "/dashboard/bundle", 30000).catch((e) => { toast("Some dashboard widgets could not load: " + e.message); return null; });
  const perfP = getCached("perf", "/market/performance", 60000).catch((e) => ({ error: e.message }));
  getCached("indices", "/market/indices", 60000).then((r) => setHTML($("#indices"), indicesHtml(r))).catch((e) => setHTML($("#indices"), indicesHtml({ error: e.message })));
  getCached("news", "/news?limit=6", 120000).then((r) => setHTML($("#news-box"), newsList(r))).catch((e) => setHTML($("#news-box"), newsList({ items: [], error: e.message })));
  // 2) the trend chart is above the fold: draw it as soon as the bundle is in
  const b = await bundleP;
  if (!$("#movers")) return;   // the user navigated away while this was loading
  if (S.trendDays === 90 && b?.trend) drawTrend(b.trend); else get(`/market/trend?days=${S.trendDays}`).then(drawTrend).catch(() => drawTrend(null));
  const m = b?.movers, sh = b?.share || [];
  setHTML($("#movers"), m?.gainers?.length ? `<div class="tablewrap"><table><tr><th>Gainers</th><th>Price</th><th>1D</th></tr>${m.gainers.map(moverRow).join("")}<tr><th>Losers</th><th></th><th></th></tr>${m.losers.map(moverRow).join("")}</table></div>` : `<div class="empty">No change data yet</div>`);
  setHTML($("#active"), m?.active?.length ? `<div class="tablewrap"><table><tr><th>Stock</th><th>Volume</th><th>Volume date</th><th>1D</th></tr>${m.active.map(actRow).join("")}</table></div>` : `<div class="empty">No volume data yet</div>`);
  // 3) everything below the fold is drawn when it is about to be seen
  const sp = s.sector_performance || [];
  whenVisible($("#d-sector"), () => { if (!$("#d-sector")) return;
    if (sp.length) chart("d-sector", { type: "bar", data: { labels: sp.map((x) => x.sector), datasets: [{ data: sp.map((x) => +x.avg_change.toFixed(3)), backgroundColor: sp.map((x) => (x.avg_change >= 0 ? "#16a34a" : "#dc2626")) }] }, options: { ...barOpts("%"), plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => `${sign(c.parsed.y)}${c.parsed.y.toFixed(2)}% average 1-day change` } } } } });
    else $("#d-sector").parentNode.innerHTML = `<div class="empty">No sector change data yet.</div>`; });
  const day = cs.filter((c) => n(c.change_1d) != null).sort((a, c) => n(c.change_1d) - n(a.change_1d));
  whenVisible($("#d-day"), () => { if (!$("#d-day")) return;
    if (day.length) chart("d-day", { type: "bar", data: { labels: day.map((c) => c.symbol), datasets: [{ data: day.map((c) => +n(c.change_1d).toFixed(2)), backgroundColor: day.map((c) => (n(c.change_1d) >= 0 ? "#16a34a" : "#dc2626")) }] },
      options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => `${sign(c.parsed.x)}${c.parsed.x.toFixed(2)}%` } } }, scales: { x: { ticks: { callback: (v) => v + "%" } } } } });
    else $("#d-day").parentNode.innerHTML = `<div class="empty">No change data yet.</div>`; });
  whenVisible($("#c-share"), () => { if (!$("#c-share")) return;
    if (!sh.length) $("#c-share").parentNode.innerHTML = `<div class="empty">Market share needs market-cap data (provided by the API, or price × shares).</div>`;
    else chart("c-share", { type: "doughnut", data: { labels: sh.map((r) => r.symbol), datasets: [{ data: sh.map((r) => +r.market_share), backgroundColor: PAL, borderWidth: 0 }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "right" }, tooltip: { callbacks: { label: (c) => `${c.label}: ${c.parsed.toFixed(1)}% of tracked market cap` } } } } }); });
  const vols = cs.filter((c) => n(c.volume) != null).sort((a, c) => n(c.volume) - n(a.volume)).slice(0, 8);
  whenVisible($("#d-vol"), () => { if (!$("#d-vol")) return;
    if (vols.length) chart("d-vol", { type: "bar", data: { labels: vols.map((c) => c.symbol), datasets: [{ data: vols.map((c) => +c.volume), backgroundColor: "#6b94ff" }] }, options: { ...barOpts(""), plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => `${c.parsed.y.toLocaleString()} shares` } } } } });
    else $("#d-vol").parentNode.innerHTML = `<div class="empty">No volume data yet</div>`; });
  perfP.then((r) => {
    if (!$("#perf")) return; const items = r.items || [];
    if (r.error) { setHTML($("#perf"), `<div class="empty">Performance is unavailable: ${esc(r.error)}</div>`); S.perfItems = []; }
    else { setHTML($("#perf"), perfTable(items)); S.perfItems = items; }
    whenVisible($("#d-ret-box"), () => drawReturns(S.perfItems || []));
  });
  if (!quiet) countUp($("#view"));
}

/* ---------- watchlist ---------- */
function viewWatchlist() {
  const list = S.companies.filter((c) => watch.has(c.symbol));
  return `<div class="page-head"><div><h1>Watchlist</h1><p class="sub">Companies you starred (saved in this browser).</p></div><div class="head-actions"><a class="btn ghost" href="#/markets">Add companies</a>${list.length > 1 ? `<a class="btn" href="#/compare/${list.slice(0, 4).map((c) => esc(c.symbol)).join(",")}">Compare them</a>` : ""}</div></div>` +
    (list.length ? `<div class="grid cards4">${list.map(stockCard).join("")}</div>`
      : `<div class="card empty">Your watchlist is empty. Star companies on the <a href="#/markets" style="color:var(--blue)">Markets</a> page or a stock's detail page.</div>`) +
    `<div class="grid grid2" style="margin-top:8px"><div><h2>Watchlist insights</h2><div class="card" id="w-ins">${watchInsights()}</div></div>
      <div><h2>Sector mix</h2><div class="card"><div class="chartbox sm"><canvas id="w-sector"></canvas></div></div></div></div>
    <h2>Today's change in your watchlist</h2><div class="card"><div class="chartbox sm loading" id="w-day-box"><canvas id="w-day"></canvas></div></div>
    <h2>Watchlist performance</h2><div class="card" id="w-perf">${list.length ? '<div class="skel" style="height:140px"></div>' : '<div class="empty">Add companies to see their 1-week to 1-year returns.</div>'}</div>
    <h2>Price alerts</h2><div class="card"><div data-alerts=""></div><p class="muted note-line">Alerts are saved in this browser and checked each time new prices arrive while a Stock Pulse tab is open. They are not sent when the page is closed.</p></div>`;
}
async function afterWatchlist() {
  const list = S.companies.filter((c) => watch.has(c.symbol));
  if (list.length) {
    await ensureCharts();
    const secs = {}; list.forEach((c) => { secs[c.sector || "Other"] = (secs[c.sector || "Other"] || 0) + 1; });
    const wd = list.filter((c) => n(c.change_1d) != null).sort((a, b) => n(b.change_1d) - n(a.change_1d));
    if (wd.length) chart("w-day", { type: "bar", data: { labels: wd.map((c) => c.symbol), datasets: [{ data: wd.map((c) => +n(c.change_1d).toFixed(2)), backgroundColor: wd.map((c) => (n(c.change_1d) >= 0 ? "#16a34a" : "#dc2626")) }] }, options: { ...barOpts("%"), plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => `${sign(c.parsed.y)}${c.parsed.y.toFixed(2)}% on the day` } } } } });
    else $("#w-day-box").innerHTML = `<div class="empty">No 1-day change data for your companies yet.</div>`;
    chart("w-sector", { type: "doughnut", data: { labels: Object.keys(secs), datasets: [{ data: Object.values(secs), backgroundColor: PAL, borderWidth: 0 }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "right" } } } });
    getCached("perf", "/market/performance", 60000).then((r) => { const el = $("#w-perf"); if (el) el.innerHTML = perfTable(r.items.filter((x) => watch.has(x.symbol)), "No stored history for your watchlist yet."); }).catch((e) => { const el = $("#w-perf"); if (el) el.innerHTML = `<div class="empty">Performance is unavailable: ${esc(e.message)}</div>`; });
  } else { $("#w-sector")?.parentNode && ($("#w-sector").parentNode.innerHTML = `<div class="empty">Add companies to see your sector mix.</div>`); const b = $("#w-day-box"); if (b) b.innerHTML = `<div class="empty">Add companies to see how they moved today.</div>`; }
}

function viewMarkets() {
  const sectors = [...new Set(S.companies.map((c) => c.sector))].sort();
  const quick = [["all", "All"], ["gainers", "Gainers"], ["losers", "Losers"], ["watch", "My watchlist"]];
  return `<h1>${S.sort === "volume" ? "Most active" : S.quick === "gainers" ? "Top gainers" : S.quick === "losers" ? "Top losers" : "Markets"}</h1><p class="sub">All tracked companies with rankings. Click a row for details.</p>
  <div class="toolbar"><input id="m-q" placeholder="Filter by symbol or name" value="${esc(S.q)}" aria-label="Filter by symbol or name">
    <select id="m-sector" aria-label="Sector"><option value="">All sectors</option>${sectors.map((x) => `<option ${S.sector === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>
    <span class="chips" id="m-quick" style="margin:0;align-self:center">${quick.map(([k, l]) => `<button class="chipbtn ${S.quick === k ? "on" : ""}" data-quick="${k}">${l}</button>`).join("")}</span></div>
  <div class="card"><div class="tablewrap"><table id="m-table"></table></div>
  <p class="muted" style="font-size:12px">Market cap marked * is calculated (price × shares outstanding). Rank is by market cap. Volume is the latest known figure; its date is shown on hover.</p></div>`;
}
function fillMarkets() {
  let rows = S.companies.filter((c) => (!S.q || (c.symbol + " " + (c.name || "")).toLowerCase().includes(S.q.toLowerCase())) && (!S.sector || c.sector === S.sector));
  if (S.quick === "gainers") rows = rows.filter((c) => n(c.change_1d) > 0);
  else if (S.quick === "losers") rows = rows.filter((c) => n(c.change_1d) < 0);
  else if (S.quick === "watch") rows = rows.filter((c) => watch.has(c.symbol));
  const k = S.sort, dir = S.order === "asc" ? 1 : -1;
  rows = [...rows].sort((a, b) => {
    const x = k === "symbol" ? a.symbol : n(a[k]), y = k === "symbol" ? b.symbol : n(b[k]);
    if (x == null) return 1; if (y == null) return -1;
    return (x > y ? 1 : x < y ? -1 : 0) * dir;
  });
  const th = (key, label) => `<th class="s" data-k="${key}">${label}${S.sort === key ? (S.order === "asc" ? " ▲" : " ▼") : ""}</th>`;
  const table = $("#m-table"); if (!table) return;
  const head = document.createElement("tr");
  head.innerHTML = `${th("rank_cap", "#")}${th("symbol", "Company")}<th>Sector</th>${th("price", "Price")}${th("change_1d", "1D")}<th>1W</th><th>1M</th>${th("volume", "Volume")}<th>Market cap</th><th>Share</th><th>Price age</th><th>Watch</th>`;
  const frag = document.createDocumentFragment();
  if (rows.length) rows.forEach((c) => frag.appendChild(marketRow(c)));
  else { const tr = document.createElement("tr"); tr.innerHTML = `<td colspan="12" class="empty">No companies match.</td>`; frag.appendChild(tr); }
  table.replaceChildren(head, frag);
}
/* each company's table row is built once per data version and re-used while filtering or sorting (no image reloads, no re-parsing) */
const ROWS = new Map();
function marketRow(c) {
  const ver = S.dataVer + ":" + (watch.has(c.symbol) ? 1 : 0), hit = ROWS.get(c.symbol);
  if (hit && hit.ver === ver) return hit.node;
  const t = document.createElement("template");
  t.innerHTML = `<table><tbody><tr class="row" data-sym="${esc(c.symbol)}"><td>${c.rank_cap ?? "–"}</td>
    <td><div class="who">${logo(c.symbol, "sm")}<div><b>${esc(c.symbol)}</b><small>${esc(c.name || "")}</small></div></div></td><td>${esc(c.sector)}</td>
    <td><b data-price="${esc(c.symbol)}">${fmt(c.price)}</b></td><td>${chip(c.change_1d)}</td><td>${chip(c.change_1w)}</td><td>${chip(c.change_1m)}</td>
    <td title="${c.volume_ts ? "volume of " + esc(dateOnly(c.volume_ts)) : ""}">${big(c.volume)}</td><td>${big(c.market_cap)}${c.cap_is_calculated ? "*" : ""}</td><td>${n(c.market_share) == null ? "–" : fmt(c.market_share) + "%"}</td><td class="muted">${ago(c.price_ts)}</td>
    <td><button class="star ${watch.has(c.symbol) ? "on" : ""}" data-star="${esc(c.symbol)}" aria-label="Toggle watchlist for ${esc(c.symbol)}">${ICON.star}</button></td></tr></tbody></table>`;
  const node = t.content.querySelector("tr"); ROWS.set(c.symbol, { ver, node }); return node;
}

function viewAnalytics() {
  return `<h1>Analytics</h1><p class="sub">Sector performance, market capitalization, volume and multi-stock comparison.</p>
  <div class="grid grid2">
    <div class="card"><h3 style="margin-top:0">Sector performance (avg 1D change)</h3><div class="chartbox sm"><canvas id="a-sector"></canvas></div></div>
    <div class="card"><h3 style="margin-top:0">Market capitalization</h3><div class="chartbox sm"><canvas id="a-cap"></canvas></div></div>
    <div class="card"><h3 style="margin-top:0">Trading volume <small class="muted" style="font-weight:400">latest known per stock</small></h3><div class="chartbox sm"><canvas id="a-vol"></canvas></div></div>
    <div class="card"><h3 style="margin-top:0">Market cap by sector</h3><div class="chartbox sm loading"><canvas id="a-seccap"></canvas></div></div>
    <div class="card"><div class="chart-head"><div><h3 style="margin:0">Risk versus return</h3><span class="muted" style="font-size:12.5px" id="a-rr-sub">Annualised volatility against stored return</span></div></div><div class="chartbox sm loading"><canvas id="a-rr"></canvas></div><p class="muted note-line" id="a-rr-note"></p></div>
    <div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><h3 style="margin:0">Compare companies</h3>
      <span class="chips" style="margin:0" id="a-mode"><button class="chipbtn ${S.cmpMode === "pct" ? "on" : ""}" data-mode="pct">% change</button><button class="chipbtn ${S.cmpMode === "price" ? "on" : ""}" data-mode="price">Price</button></span>
      <select id="a-range" aria-label="Range" style="height:36px;border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--text)"><option value="30">1M</option><option value="90" selected>3M</option><option value="180">6M</option><option value="365">1Y</option></select></div>
      <p class="muted" style="font-size:12px;margin:6px 0">Pick up to 5 companies (default: top 3 by market cap). “% change” starts every line at 0% on the first day so performance is comparable.</p><div id="a-chips" class="chips"></div><div class="chartbox sm"><canvas id="a-cmp"></canvas></div><p id="a-note" class="muted" style="font-size:12px;margin:6px 0 0"></p></div>
  </div>
  <h2 id="perf-a">Historical performance</h2><div class="card" id="perf-box"><div class="skel" style="height:200px"></div></div>
  <h2 id="pipe-h">Pipeline health</h2><div class="card" id="pipe">Loading…</div>`;
}
async function afterAnalytics() {
  await ensureCharts();
  const cs = S.companies, s = S.summary || EMPTY_SUMMARY;
  const withCap = cs.filter((c) => n(c.market_cap));
  if (s.sector_performance.length) chart("a-sector", { type: "bar", data: { labels: s.sector_performance.map((x) => x.sector), datasets: [{ data: s.sector_performance.map((x) => +x.avg_change.toFixed(3)), backgroundColor: s.sector_performance.map((x) => (x.avg_change >= 0 ? "#16a34a" : "#dc2626")) }] }, options: barOpts("%") });
  else $("#a-sector").parentNode.innerHTML = `<div class="empty">No change data yet</div>`;
  if (withCap.length) chart("a-cap", { type: "bar", data: { labels: withCap.map((c) => c.symbol), datasets: [{ data: withCap.map((c) => +c.market_cap), backgroundColor: "#2f5fe0" }] }, options: barOpts("") });
  else $("#a-cap").parentNode.innerHTML = `<div class="empty">No market-cap data yet</div>`;
  const vols = cs.filter((c) => n(c.volume) != null);
  if (vols.length) chart("a-vol", { type: "bar", data: { labels: vols.map((c) => c.symbol), datasets: [{ data: vols.map((c) => +c.volume), backgroundColor: "#6b94ff" }] }, options: barOpts("") });
  else $("#a-vol").parentNode.innerHTML = `<div class="empty">No volume data yet</div>`;
  const defaults = (watch.size ? cs.filter((c) => watch.has(c.symbol)) : cs).slice(0, 3).map((c) => c.symbol);
  if (!S.cmp || !S.cmp.length) S.cmp = defaults;
  const drawChips = () => { $("#a-chips").innerHTML = cs.map((c) => `<button class="chipbtn ${S.cmp.includes(c.symbol) ? "on" : ""}" data-cmp="${esc(c.symbol)}">${esc(c.symbol)}</button>`).join(""); };
  let seq = 0;
  const loadCmp = async () => {
    const mine = ++seq;
    const pick = S.cmp.filter((sym) => cs.some((c) => c.symbol === sym));
    const res = await Promise.all(pick.map((sym) => get(`/stocks/${sym}/history?days=${$("#a-range")?.value || 90}`).then((d) => [sym, d]).catch(() => [sym, []])));
    if (mine !== seq || !$("#a-cmp")) return;   // a newer selection superseded this one, or the page changed
    const labels = [...new Set(res.flatMap(([, d]) => d.map((p) => p.ts.slice(0, 10))))].sort();
    $("#a-cmp").style.display = labels.length ? "" : "none";
    $("#a-note").textContent = labels.length ? `${labels.length} day(s) from ${labels[0]} to ${labels.at(-1)}.` : "No stored price points in this range for the selected companies.";
    if (!labels.length) { S.charts["a-cmp"]?.destroy(); delete S.charts["a-cmp"]; return; }
    const pct = S.cmpMode === "pct";
    chart("a-cmp", { type: "line", data: { labels, datasets: res.map(([sym, d], i) => {
      const byDay = {}; d.forEach((p) => { byDay[p.ts.slice(0, 10)] = +p.close; });
      const base = d.length ? +d[0].close : null;
      return { label: sym, borderColor: PAL[i], backgroundColor: PAL[i], tension: .25, borderWidth: 2, pointRadius: d.length < 15 ? 3 : 0, spanGaps: true,
        data: labels.map((l) => (byDay[l] == null ? null : pct && base ? +((byDay[l] / base - 1) * 100).toFixed(2) : byDay[l])) };
    }) }, options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: "index", intersect: false },
      plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.y == null ? "–" : (pct ? (c.parsed.y > 0 ? "+" : "") + c.parsed.y + "%" : c.parsed.y.toFixed(2))}` } } },
      scales: { y: { ticks: { callback: (v) => (pct ? v + "%" : v) } }, x: { ticks: { maxTicksLimit: 8 } } } } });
  };
  $("#a-chips").onclick = (e) => {
    const b = e.target.closest("[data-cmp]"); if (!b) return;
    const sym = b.dataset.cmp;
    if (S.cmp.includes(sym)) S.cmp = S.cmp.filter((x) => x !== sym); else if (S.cmp.length < 5) S.cmp = [...S.cmp, sym]; else return toast("Compare up to 5 companies");
    drawChips(); loadCmp();
  };
  $("#a-mode").onclick = (e) => { const b = e.target.closest("[data-mode]"); if (!b) return; S.cmpMode = b.dataset.mode; document.querySelectorAll("#a-mode .chipbtn").forEach((x) => x.classList.toggle("on", x === b)); loadCmp(); };
  drawChips();
  $("#a-range").onchange = loadCmp; loadCmp();
  getCached("perf", "/market/performance", 60000).then((r) => { const el = $("#perf-box"); if (el) el.innerHTML = perfTable(r.items); }).catch((e) => { const el = $("#perf-box"); if (el) el.innerHTML = `<div class="empty">Performance is unavailable: ${esc(e.message)}</div>`; });
  const secCap = {}; cs.forEach((c) => { if (n(c.market_cap)) secCap[c.sector || "Other"] = (secCap[c.sector || "Other"] || 0) + n(c.market_cap); });
  const sc = Object.entries(secCap).sort((a, b) => b[1] - a[1]);
  whenVisible($("#a-seccap"), () => { if (!$("#a-seccap")) return;
    if (sc.length) chart("a-seccap", { type: "doughnut", data: { labels: sc.map((x) => x[0]), datasets: [{ data: sc.map((x) => x[1]), backgroundColor: PAL }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "right" }, tooltip: { callbacks: { label: (c) => `${c.label}: ${big(c.parsed)} (${(c.parsed / sc.reduce((t, x) => t + x[1], 0) * 100).toFixed(1)}%)` } } } } });
    else $("#a-seccap").parentNode.innerHTML = `<div class="empty">No market-cap data yet.</div>`; });
  getCached("perf", "/market/performance", 60000).then((r) => whenVisible($("#a-rr"), () => drawRiskReturn(r.items || []))).catch(() => { const el = $("#a-rr"); if (el) el.parentNode.innerHTML = `<div class="empty">Risk and return need stored history.</div>`; });
  await fillPipeline();
}
function drawRiskReturn(items) {
  const el = $("#a-rr"); if (!el) return;
  const period = ["3M", "1M"].find((p) => items.filter((r) => n(r.returns?.[p]) != null && n(r.volatility) != null).length >= 2);
  const pts = period ? items.filter((r) => n(r.returns?.[period]) != null && n(r.volatility) != null) : [];
  if (!pts.length) { el.parentNode.innerHTML = `<div class="empty">Needs about 20 stored daily closes per company. It fills in as history is ingested.</div>`; return; }
  $("#a-rr-sub").textContent = `Annualised volatility (x) against ${period} return (y)`;
  chart("a-rr", { type: "scatter", data: { datasets: pts.map((r, i) => ({ label: r.symbol, data: [{ x: +n(r.volatility).toFixed(2), y: +n(r.returns[period]).toFixed(2) }], backgroundColor: PAL[i % PAL.length], pointRadius: 7, pointHoverRadius: 10 })) },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: pts.length <= 8, position: "bottom" }, tooltip: { callbacks: { label: (c) => `${c.dataset.label}: volatility ${c.parsed.x}%, ${period} return ${sign(c.parsed.y)}${c.parsed.y}%` } } },
      scales: { x: { title: { display: true, text: "Volatility (%, annualised)" }, ticks: { callback: (v) => v + "%" } }, y: { title: { display: true, text: period + " return" }, ticks: { callback: (v) => v + "%" } } } } });
  $("#a-rr-note").textContent = `${pts.length} companies with enough stored history. Up and to the left means a higher return for less price swing.`;
}
async function fillPipeline() {
  const el = $("#pipe"); if (!el) return;
  const p = await get("/pipeline/status");
  const when = (t) => (t ? `${agoText(t)}` : "–");
  el.innerHTML = `<p>Staging files — ${p.staging.map((x) => `${esc(x.status)}: <b>${x.n}</b>`).join(" · ") || "none yet"}</p>
  <div class="tablewrap"><table><tr><th>Source</th><th>Stored records</th><th>Newest price time</th><th>Last ingested</th></tr>${p.sources.map((x) => `<tr><td>${srcBadge(x.source)}</td><td>${(+x.records).toLocaleString()}</td><td>${esc(dateOnly(x.newest_price_time))}</td><td>${when(x.last_ingested)}</td></tr>`).join("")}</table></div>
  <div class="tablewrap" style="margin-top:12px"><table><tr><th>Batch</th><th>Status</th><th>Attempts</th><th>OK</th><th>Rejected</th><th>Updated</th></tr>${p.recent_batches.map((b) => `<tr><td>${esc(b.batch_id)}</td><td>${esc(b.status)}</td><td>${b.attempts}</td><td>${b.records_ok}</td><td>${b.records_bad}</td><td>${new Date(b.updated_at).toLocaleString()}</td></tr>`).join("")}</table></div>`;
}

function viewAbout() {
  const m = S.meta;
  const prov = m ? `Finnhub: <b>${m.providers.finnhub ? "key configured" : "no key"}</b> · Massive: <b>${m.providers.massive ? "key configured" : "no key"}</b> · CSV inbox: <b>on</b>. Quotes are polled every <b>${m.ingest_interval_min} min</b>.` : "";
  return `<div class="about"><h1>About Stock Pulse</h1><p class="sub">An event-driven stock-market analytics pipeline.</p>
  <p>A cron-driven ingestor collects data from Massive, Finnhub and CSV files, stores each raw payload unchanged, and publishes a message to RabbitMQ. Workers clean, validate and de-duplicate the data, store it idempotently in PostgreSQL, calculate market cap, market share, price changes and rankings, then announce the result through Redis Pub/Sub. The API pushes this to your browser over a WebSocket, so prices update without polling.</p>
  <div class="tags"><span>PostgreSQL</span><span>RabbitMQ</span><span>Redis Pub/Sub</span><span>FastAPI</span><span>WebSocket</span><span>Prometheus</span><span>Grafana</span><span>Docker Compose</span></div>
  <h2>What you can do here</h2><ul><li><b>Dashboard</b>: KPIs, market trend, breadth, heatmap, gainers and losers, volume, historical returns and news.</li><li><b>Markets, Heatmap and Compare</b>: rank, filter and compare companies side by side.</li><li><b>Watchlist</b>: star companies, see insights and set price alerts (saved in this browser).</li><li><b>Learn</b>: investing basics, a glossary and a plain-language FAQ about this platform.</li></ul>
  <h2>Good to know</h2><ul><li>Prices come from quotes polled on a schedule and from end-of-day bars. This is not a tick-by-tick exchange feed, and every price shows its age.</li><li>Volume is the latest known figure (end-of-day bars carry volume, quotes do not); its date is shown next to it.</li><li>Index levels are not on free plans, so the indices section uses the ETFs SPY, QQQ and DIA, which track them.</li><li>History is limited by the data plan: the free Massive plan keeps about two years of daily bars, so 5Y needs a paid plan. Intraday (1D) charts need intraday bars, which the free plans do not provide.</li><li>Records labelled “CSV data” come from the sample file; API-sourced records show their provider.</li><li>Market share is relative to the tracked watchlist only. Watchlist and price alerts are stored in this browser.</li></ul>
  ${prov ? `<h2>Data sources right now</h2><p>${prov}</p>` : ""}</div>`;
}

/* ---------- stock detail ---------- */
const ST = { sym: null, d: null, days: 90, from: "", to: "", type: "line" };
const RANGES = [["1D", 1], ["1W", 7], ["1M", 30], ["3M", 90], ["6M", 180], ["1Y", 365], ["5Y", 1825], ["ALL", 3650]];
function spanDays(d) { const r = d?.range; return r?.first_ts && r?.last_ts ? (new Date(r.last_ts) - new Date(r.first_ts)) / 864e5 : 0; }
function rangeState(label, days, d) {
  if (label === "1D") return { ok: false, why: "Intraday bars are not available on the free provider plans (daily bars only)." };
  if (label === "ALL") return { ok: true };
  const ok = spanDays(d) >= days * 0.85;
  return { ok, why: ok ? "" : `Only ${Math.round(spanDays(d))} day(s) of history are stored${label === "5Y" ? "; the free Massive plan keeps about two years" : ""}.` };
}
function stockHead(d) {
  return `<div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">${logo(d.symbol, "lg")}<div><h1 style="margin:0">${esc(d.symbol)} <small class="muted" style="font-size:16px;font-weight:500">${esc(d.name || "")}</small></h1>
    <span class="muted">${esc(d.sector)}${d.exchange ? " · " + esc(d.exchange) : ""}</span> ${srcBadge(d.source)}</div>
  <div style="margin-left:auto;text-align:right"><div style="font-size:34px;font-weight:700" data-price="${esc(d.symbol)}">${fmt(d.price)}</div>${chip(d.change_1d)} <span class="muted" style="font-size:12px">price ${ago(d.price_ts)}</span></div>
  <div class="head-actions"><button class="btn ${watch.has(d.symbol) ? "ghost" : ""}" data-act="watch">${watch.has(d.symbol) ? "★ In watchlist" : "☆ Add to watchlist"}</button><a class="btn ghost" href="#/compare/${esc(d.symbol)}">Compare</a><button class="btn ghost" data-act="alert">${ICON.bell.replace("<svg", '<svg class="inl"')} Set alert</button></div></div>`;
}
function qualityNote(d) {
  // a Finnhub quote never carries volume, so "missing volume" on it is expected and not worth a warning
  const parts = String(d.latest?.flagged || "").split("; ").filter((x) => x && !(x === "missing volume" && d.latest?.source === "finnhub"));
  return parts.length ? `<p class="muted" style="font-size:12px">Data-quality note: ${esc(parts.join("; "))}</p>` : "";
}
function stockStats(d) {
  const L = d.latest || {};
  return `<div><small>Open</small><b>${fmt(L.open)}</b></div><div><small>High</small><b>${fmt(L.high)}</b></div><div><small>Low</small><b>${fmt(L.low)}</b></div><div><small>Previous close</small><b>${fmt(L.prev_close)}</b></div>
    <div><small>Volume${d.volume_ts ? " (" + esc(dateOnly(d.volume_ts)) + ")" : ""}</small><b>${big(d.volume)}</b></div><div><small>Market cap</small><b>${big(d.market_cap)}${d.cap_is_calculated ? "*" : ""}</b></div><div><small>Market share</small><b>${n(d.market_share) == null ? "–" : fmt(d.market_share) + "%"}</b></div><div><small>Rank (cap / price / volume)</small><b>${d.rank_cap ?? "–"} / ${d.rank_price ?? "–"} / ${d.rank_volume ?? "–"}</b></div>
    <div><small>1 week</small><b>${chip(d.change_1w)}</b></div><div><small>1 month</small><b>${chip(d.change_1m)}</b></div><div><small>Stored points</small><b>${d.range.points}</b></div><div><small>52-week range (stored)</small><b>${fmt(d.range.low_all)} – ${fmt(d.range.high_all)}</b></div>`;
}
function stockAbout(d) {
  const row = (k, v) => (v ? `<div class="kv"><span class="muted">${k}</span><b>${v}</b></div>` : "");
  const site = isHttp(d.website) ? `<a href="${esc(d.website)}" target="_blank" rel="noopener noreferrer" style="color:var(--blue)">${esc(d.website.replace(/^https?:\/\//, "").replace(/\/$/, ""))}</a>` : "";
  return `<h3 style="margin-top:0">About ${esc(d.name || d.symbol)}</h3>
    ${d.description ? `<p class="about-text">${esc(d.description)}</p>` : `<p class="muted">No company description is available from the configured data sources.</p>`}
    ${row("Ticker", esc(d.symbol))}${row("Exchange", esc(d.exchange))}${row("Sector", esc(d.sector))}${row("Country", esc(d.country))}${row("Currency", esc(d.currency))}${row("IPO date", esc(d.ipo_date))}${row("Shares outstanding", d.shares_outstanding ? big(d.shares_outstanding) : "")}${row("Website", site)}`;
}
async function viewStock(sym) {
  $("#view").innerHTML = `<div class="skel" style="height:90px"></div><div class="skel" style="height:360px;margin-top:16px"></div>`;
  let d;
  try { d = await get(`/stocks/${encodeURIComponent(sym)}`); } catch { return `<div class="card empty">No data for <b>${esc(sym)}</b>. <a href="#/markets" style="color:var(--blue)">Back to markets</a></div>`; }
  ST.sym = d.symbol; ST.d = d; ST.from = ST.to = ""; ST.type = "line";
  const states = RANGES.map(([l, days]) => [l, days, rangeState(l, days, d)]);
  const preferred = [...states].reverse().find(([l, days, s]) => s.ok && l !== "ALL" && days <= 90);   // default: 3M, or the longest range that fits
  ST.days = preferred ? preferred[1] : 3650;
  return `<p><a href="#/markets" style="color:var(--blue)">← Markets</a></p>
  <div id="st-head">${stockHead(d)}</div>
  <div class="card" style="margin-top:20px">
    <div class="chart-head"><h3 style="margin:0">Price history</h3>
      <div class="chart-ctl">
        <span class="chips" id="s-ranges">${states.map(([l, days, s]) => `<button class="chipbtn ${days === ST.days && s.ok && l !== "1D" ? "on" : ""}" data-range="${days}" data-label="${l}" ${s.ok ? "" : `disabled title="${esc(s.why)}"`}>${l}</button>`).join("")}</span>
        <span class="chips" id="s-type"><button class="chipbtn on" data-ctype="line">Line</button><button class="chipbtn" data-ctype="candle">Candles</button></span>
        <span class="chips"><button class="chipbtn" data-zoom="in" title="Zoom in" aria-label="Zoom in">+</button><button class="chipbtn" data-zoom="out" title="Zoom out" aria-label="Zoom out">−</button><button class="chipbtn" data-zoom="reset" title="Reset zoom">Reset</button></span>
      </div></div>
    <div class="daterow"><label>From <input type="date" id="s-from"></label><label>To <input type="date" id="s-to"></label><button class="chipbtn" id="s-apply">Apply dates</button><button class="chipbtn" id="s-clear">Clear</button></div>
    <div class="chartbox tall"><canvas id="s-chart"></canvas></div>
    <p id="s-note" class="muted" style="font-size:12px;margin:8px 0 0"></p>
    <p class="muted" style="font-size:12px;margin:2px 0 0">Zoom: Ctrl + mouse wheel, pinch, or the + / − buttons. Pan: drag the chart. Bars at the bottom are daily volume.</p>
    <div class="stats" id="st-stats">${stockStats(d)}</div>
    ${qualityNote(d)}</div>
  <div class="grid grid2" style="margin-top:16px"><div class="card" id="st-about">${stockAbout(d)}</div><div class="card"><h3 style="margin-top:0">Company news</h3><div id="st-news"><div class="skel" style="height:140px"></div></div></div></div>
  <h2>Price alerts for ${esc(d.symbol)}</h2><div class="card"><div data-alerts="${esc(d.symbol)}"></div></div>`;
}
function setRangeUI() {
  document.querySelectorAll("#s-ranges .chipbtn").forEach((b) => b.classList.toggle("on", !ST.from && !ST.to && +b.dataset.range === ST.days && !b.disabled));
}
const candlePlugin = {
  id: "candles", defaults: { points: null },
  afterDatasetsDraw(chart, _a, opt) {
    const pts = opt?.points; if (!pts) return;
    const { ctx, scales: { x, y }, chartArea: a } = chart;
    const up = cssVar("--up", "#16a34a"), down = cssVar("--down", "#dc2626");
    const step = a.width / Math.max(1, x.max - x.min + 1), w = Math.max(1, Math.min(14, step * 0.6));
    ctx.save(); ctx.beginPath(); ctx.rect(a.left, a.top, a.width, a.height); ctx.clip();
    for (let i = Math.max(0, Math.floor(x.min)); i <= Math.min(pts.length - 1, Math.ceil(x.max)); i++) {
      const p = pts[i]; if (!p || p.o == null || p.h == null || p.l == null || p.c == null) continue;
      const px = x.getPixelForValue(i), col = p.c >= p.o ? up : down;
      ctx.strokeStyle = ctx.fillStyle = col; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(px, y.getPixelForValue(p.h)); ctx.lineTo(px, y.getPixelForValue(p.l)); ctx.stroke();
      const top = y.getPixelForValue(Math.max(p.o, p.c)), h = Math.max(1, Math.abs(y.getPixelForValue(p.o) - y.getPixelForValue(p.c)));
      ctx.fillRect(px - w / 2, top, w, h);
    }
    ctx.restore();
  },
};
const cssVar = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

async function drawStock() {
  const sym = ST.sym, mine = (ST.seq = (ST.seq || 0) + 1);
  let h = [], err = null;
  const q = ST.from || ST.to ? `from=${ST.from || "1970-01-01"}&to=${ST.to || "2999-01-01"}` : `days=${ST.days}`;
  try { h = await get(`/stocks/${encodeURIComponent(sym)}/history?${q}`); } catch (e) { err = e; }
  if (mine !== ST.seq || !$("#s-chart")) return;   // a newer request or another page took over
  const note = $("#s-note"), cv = $("#s-chart");
  cv.style.display = h.length ? "" : "none";
  if (err) note.textContent = "Could not load price history from the API: " + err.message;
  else if (!h.length) note.textContent = "No stored price points in this range.";
  else note.textContent = `${h.length} daily point(s) from ${dateOnly(h[0].ts)} to ${dateOnly(h.at(-1).ts)}. Source: ${[...new Set(h.map((p) => p.source))].join(", ")}.`;
  if (!h.length) { S.charts["s-chart"]?.destroy(); delete S.charts["s-chart"]; return; }
  const hasOHLC = h.some((p) => p.open != null && p.high != null && p.low != null);
  const candle = ST.type === "candle" && hasOHLC;
  if (ST.type === "candle" && !hasOHLC) note.textContent += " Candles need open/high/low values, which this data does not have, so a line is shown.";
  const closes = h.map((p) => +p.close), vols = h.map((p) => (p.volume == null ? null : +p.volume));
  const up = h.length > 1 && closes.at(-1) >= closes[0], col = up ? "#16a34a" : "#dc2626", maxV = Math.max(0, ...vols.filter((v) => v != null));
  const pts = h.map((p) => ({ o: n(p.open), h: n(p.high), l: n(p.low), c: n(p.close) }));
  const lo = candle ? Math.min(...pts.map((p) => p.l ?? p.c)) : Math.min(...closes), hi = candle ? Math.max(...pts.map((p) => p.h ?? p.c)) : Math.max(...closes);
  const pad = (hi - lo) * 0.08 || hi * 0.02;
  const datasets = [{ label: sym + " close", data: closes, borderColor: candle ? "transparent" : col, backgroundColor: up ? "#16a34a22" : "#dc262622", fill: !candle, tension: .25, borderWidth: candle ? 0 : 2, pointRadius: !candle && h.length < 15 ? 4 : 0, pointHoverRadius: 4, order: 1 }];
  if (maxV > 0) datasets.push({ type: "bar", label: "Volume", data: vols, yAxisID: "yv", backgroundColor: "#6b94ff44", borderWidth: 0, order: 2 });
  chart("s-chart", { type: "line", data: { labels: h.map((p) => p.ts.slice(0, 10)), datasets }, options: {
    responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: "index", intersect: false },
    plugins: { legend: { display: false }, candles: { points: candle ? pts : null },
      tooltip: { callbacks: { label: (c) => {
        if (c.dataset.label === "Volume") return `Volume: ${c.parsed.y == null ? "–" : c.parsed.y.toLocaleString()}`;
        const p = pts[c.dataIndex];
        return candle && p ? `O ${fmt(p.o)}  H ${fmt(p.h)}  L ${fmt(p.l)}  C ${fmt(p.c)}` : `Close: ${fmt(c.parsed.y)}`;
      } } },
      zoom: { zoom: { wheel: { enabled: true, modifierKey: "ctrl" }, pinch: { enabled: true }, mode: "x" }, pan: { enabled: true, mode: "x" }, limits: { x: { min: "original", max: "original", minRange: 5 } } } },
    scales: { y: { suggestedMin: lo - pad, suggestedMax: hi + pad, ticks: { callback: (v) => fmt(v) } }, x: { ticks: { maxTicksLimit: 8 } },
      ...(maxV > 0 ? { yv: { position: "right", display: false, min: 0, max: maxV * 4, grid: { drawOnChartArea: false } } } : {}) } } });
}
async function afterStock(sym) {
  await ensureCharts(); if (!$("#s-chart")) return;
  setRangeUI(); drawStock(); fillAlertLists();
  getCached("news:" + sym, `/stocks/${encodeURIComponent(sym)}/news?limit=6`, 120000).then((r) => { const el = $("#st-news"); if (el) el.innerHTML = newsList(r); }).catch((e) => { const el = $("#st-news"); if (el) el.innerHTML = newsList({ items: [], error: e.message }); });
}
async function liveStock() {
  if (!ST.sym || !$("#st-head")) return;
  try { const d = await get(`/stocks/${encodeURIComponent(ST.sym)}`); ST.d = d; $("#st-head").innerHTML = stockHead(d); $("#st-stats").innerHTML = stockStats(d); flashChanges(); } catch { /* keep the old numbers */ }
}

/* ---------- lazy code: chart libraries and the content pages are only downloaded when a page needs them ---------- */
const loadScript = (src) => new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.async = false; s.onload = res; s.onerror = () => rej(new Error("Could not load " + src)); document.head.appendChild(s); });
let chartsP = null, pagesP = null;
function ensureCharts() {
  if (!chartsP) chartsP = (async () => {
    await Promise.all([loadScript("vendor/chart.umd.js?v=2.1"), loadScript("vendor/hammer.min.js?v=2.1")]);
    await loadScript("vendor/chartjs-plugin-zoom.min.js?v=2.1");   // needs Chart and Hammer
    Chart.register(candlePlugin, hoverLine);
    if (window.ChartZoom && !Chart.registry.plugins.get("zoom")) Chart.register(window.ChartZoom);
    applyChartTheme();
  })().catch((e) => { chartsP = null; throw e; });
  return chartsP;
}
/* download the chart libraries into the HTTP cache without running them (parsing 200 KB would block a click that lands at the same moment) */
let warmed = false;
function warmCharts() { if (warmed || window.Chart) return; warmed = true; ["chart.umd.js", "hammer.min.js", "chartjs-plugin-zoom.min.js"].forEach((f) => fetch("vendor/" + f + "?v=2.1", { priority: "low" }).catch(() => {})); }
function loadPages() {
  if (!pagesP) pagesP = loadScript("pages.js?v=2.1").catch((e) => { pagesP = null; throw e; });
  return pagesP;
}


/* ---------- charts ---------- */
const PAL = ["#2f5fe0", "#16a34a", "#f59e0b", "#dc2626", "#8b5cf6", "#06b6d4", "#ec4899", "#84cc16", "#eab308", "#64748b"];
function applyChartTheme() {
  if (!window.Chart) return;
  Chart.defaults.color = cssVar("--muted", "#64748b");
  Chart.defaults.borderColor = cssVar("--line", "#e2e8f0");
  Chart.defaults.font.family = "Inter, system-ui, sans-serif";
  // Merge into the existing defaults. Replacing the object (as v2.0/v2.1 did) drops Chart.js internals and made every hover
  // tooltip throw "this._fn is not a function".
  if (REDUCED) Chart.defaults.animation = false; else Object.assign(Chart.defaults.animation, { duration: 650, easing: "easeOutQuart" });
  Chart.defaults.devicePixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  const tt = Chart.defaults.plugins.tooltip; Object.assign(tt, { backgroundColor: "#0f172ef2", titleColor: "#fff", bodyColor: "#e2e8f0", padding: 10, cornerRadius: 10, boxPadding: 4, caretSize: 5, titleFont: { weight: "600" }, borderColor: "#ffffff18", borderWidth: 1 });
  Object.assign(Chart.defaults.plugins.legend.labels, { usePointStyle: true, boxWidth: 8, boxHeight: 8, padding: 14 });
  Chart.defaults.elements.bar.borderRadius = 6; Chart.defaults.elements.bar.borderSkipped = false; Chart.defaults.datasets.bar.maxBarThickness = 44;
  Chart.defaults.elements.arc.borderWidth = 0; Chart.defaults.elements.arc.hoverOffset = 6; Chart.defaults.datasets.doughnut.cutout = "62%";
  Chart.defaults.elements.line.borderJoinStyle = "round"; Chart.defaults.elements.point.hoverRadius = 5;
}
/* dashed vertical guide that follows the pointer on line charts */
const hoverLine = { id: "hoverLine", afterDatasetsDraw(c) {
  if (c.config.type !== "line") return; const a = c.tooltip?.getActiveElements?.(); if (!a?.length) return;
  const x = a[0].element.x, { top, bottom } = c.chartArea, g = c.ctx; g.save(); g.globalAlpha = 0.55; g.strokeStyle = Chart.defaults.color; g.setLineDash([4, 4]); g.lineWidth = 1; g.beginPath(); g.moveTo(x, top); g.lineTo(x, bottom); g.stroke(); g.restore(); } };
/* draw (or redraw) a chart on its canvas; the previous chart on that canvas is destroyed first */
function chart(id, cfg) {
  if (!window.Chart) return; const el = document.getElementById(id); if (!el) return;
  const box = el.closest(".chartbox"), old = S.charts[id];
  if (S.quiet) cfg.options = { ...cfg.options, animation: false };
  old?.destroy();
  S.charts[id] = new Chart(el, cfg); box?.classList.remove("loading");
  if (cfg.type === "line" && box && !REDUCED && !S.quiet) { box.classList.remove("wipe"); void box.offsetWidth; box.classList.add("wipe"); }
  return S.charts[id];
}
const barOpts = (suffix) => ({ responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { ticks: { callback: (v) => (suffix ? v + suffix : big(v)) } } } });

/* ---------- router ---------- */
const currentPage = () => (location.hash.replace(/^#\/?/, "") || "home").split("/")[0];
const LAZY_PAGES = new Set(["home", "news", "learn", "compare", "heatmap", "login", "register"]);
const TITLES = { home: "Home", dashboard: "Dashboard", markets: "Markets", heatmap: "Sector heatmap", watchlist: "Watchlist", analytics: "Analytics", compare: "Compare companies", news: "Market news", learn: "Learn", about: "About", login: "Sign in", register: "Create account" };
function markNav(page) {
  document.querySelectorAll("#main-nav a[data-route], .nav-cta").forEach((a) => {
    const on = (a.dataset.route || "").split(" ").includes(page) || (page === "stock" && (a.dataset.route || "").split(" ").includes("markets"));
    a.classList.toggle("active", on);
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
}
function applyMarketsArg(arg) {
  S.q = ""; S.sector = "";
  if (arg === "gainers" || arg === "losers") { S.quick = arg; S.sort = "change_1d"; S.order = arg === "gainers" ? "desc" : "asc"; }
  else if (arg === "active") { S.quick = "all"; S.sort = "volume"; S.order = "desc"; }
  else if (arg === "watch") { S.quick = "watch"; S.sort = "rank_cap"; S.order = "asc"; }
  else { S.quick = "all"; S.sort = "rank_cap"; S.order = "asc"; }
}
function notFoundView() {
  return `<div class="nf"><div class="big">404</div><h1>That page is not here</h1><p class="sub">The address may be mistyped, or the page moved. Try one of these instead.</p>
  <div class="hero-cta" style="justify-content:center"><a class="btn" href="#/home">Home</a><a class="btn ghost" href="#/dashboard">Dashboard</a><a class="btn ghost" href="#/markets">Markets</a></div></div>`;
}
function enter(v) {
  v.classList.remove("no-anim");
  if (REDUCED) return;
  v.classList.remove("view-enter"); void v.offsetWidth; v.classList.add("view-enter");
  armReveal();
}
function armReveal() {
  if (REDUCED || !("IntersectionObserver" in window)) return;
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { threshold: 0.06 });
  document.querySelectorAll("#view .grid2 > div, #view > h2 + .card, #view .section, #view .cta-band, #view .grid.cards4 > *").forEach((el, i) => { if (el.getBoundingClientRect().top > innerHeight) { el.style.setProperty("--rd", (i % 4) * 0.06 + "s"); el.classList.add("reveal"); io.observe(el); } });
}
function scrollAfterRoute(page, arg) {
  if (page === "learn" && (arg === "glossary" || arg === "faq")) return;   // pages.js scrolls to the section itself
  const target = page === "analytics" && arg ? document.getElementById(arg === "pipeline" ? "pipe-h" : arg === "performance" ? "perf-a" : "") : null;
  if (target) target.scrollIntoView({ behavior: REDUCED ? "auto" : "smooth", block: "start" }); else window.scrollTo({ top: 0, behavior: "instant" });
}
const progress = { t: null, el: null,
  start() { this.el ||= $("#progress"); clearTimeout(this.t); this.el.className = ""; this.t = setTimeout(() => { this.el.className = "on"; }, 140); },   // only shown if loading takes a moment
  done() { clearTimeout(this.t); if (this.el?.classList.contains("on")) { this.el.className = "done"; setTimeout(() => { if (this.el.className === "done") this.el.className = ""; }, 500); } } };
let routeSeq = 0;
async function route() {
  const mine = ++routeSeq, stale = () => mine !== routeSeq;   // a slower, older navigation must never paint over a newer one
  const hash = location.hash.replace(/^#\/?/, "") || "home", [page, arg] = hash.split("/");
  const fresh = S.lastHash !== hash; S.lastHash = hash;
  progress.start(); S.io.forEach((o) => o.disconnect()); S.io = [];
  markNav(page); $("#main-nav").classList.remove("open"); $("#menu-btn").setAttribute("aria-expanded", "false"); closeDropdowns();
  Object.values(S.charts).forEach((c) => c.destroy()); S.charts = {};
  document.title = (page === "stock" && arg ? decodeURIComponent(arg).toUpperCase() : TITLES[page] || "Page not found") + " · Stock Pulse";
  const v = $("#view");
  try {
    if (page === "stock") { const html = await viewStock(arg); if (stale()) return; v.innerHTML = html; enter(v); if ($("#s-chart")) afterStock(arg); }
    else if (page === "markets") { if (fresh) applyMarketsArg(arg); v.innerHTML = viewMarkets(); fillMarkets(); enter(v); }
    else if (page === "watchlist") { v.innerHTML = viewWatchlist(); fillAlertLists(); enter(v); await afterWatchlist(); }
    else if (page === "analytics") { v.innerHTML = viewAnalytics(); enter(v); scrollAfterRoute(page, arg); await afterAnalytics(); return; }
    else if (page === "about") { v.innerHTML = viewAbout(); enter(v); }
    else if (page === "dashboard") { v.innerHTML = viewDashboard(); enter(v); if (S.summary) await afterDashboard(); }
    else if (LAZY_PAGES.has(page)) {
      v.innerHTML = `<div class="skel" style="height:240px"></div>`;
      await loadPages(); if (stale()) return;
      const P = PAGES[page]; v.innerHTML = P.view(arg); enter(v); if (stale()) return; await P.after?.(arg);
    }
    else { v.innerHTML = notFoundView(); enter(v); }
  } catch (e) { if (!stale()) banner("Could not load this page: " + e.message); }
  finally { if (!stale()) progress.done(); }
  if (!stale()) scrollAfterRoute(page, arg);
}
/* A pushed update refreshes the numbers in place: no scroll jump, no lost chart range, no re-fetch of charts. */
async function liveRefresh() {
  const page = currentPage(), y = window.scrollY, v = $("#view"); S.quiet = true;
  try {
    if (page === "stock") await liveStock();
    else if (page === "markets") fillMarkets();
    else if (page === "watchlist") { v.classList.add("no-anim"); Object.values(S.charts).forEach((c) => c.destroy()); S.charts = {}; v.innerHTML = viewWatchlist(); fillAlertLists(); await afterWatchlist(); }
    else if (page === "analytics") await fillPipeline();
    else if (page === "dashboard") { v.classList.add("no-anim"); Object.values(S.charts).forEach((c) => c.destroy()); S.charts = {}; v.innerHTML = viewDashboard(); await afterDashboard(true); }
    else if (LAZY_PAGES.has(page) && typeof PAGES !== "undefined" && PAGES[page]?.live) await PAGES[page].live();
  } catch (e) { banner("Could not refresh: " + e.message); }
  S.quiet = false; window.scrollTo({ top: y, behavior: "instant" }); flashChanges();
}
function flashChanges() {
  if (REDUCED) { S.prev = {}; return; }
  document.querySelectorAll("[data-price]").forEach((el) => {
    const sym = el.dataset.price, old = S.prev[sym], now = n(companyOf(sym)?.price);
    if (old == null || now == null || old === now) return;
    const c = now > old ? "flash-up" : "flash-down";
    el.classList.remove("flash-up", "flash-down"); void el.offsetWidth; el.classList.add(c);
  });
  S.prev = {};
}
async function refresh(manual) {
  const b = $("#refresh-btn"); b.classList.add("spin");
  try { await loadData(); loadStatus(); await route(); if (manual) toast("Data refreshed"); }
  catch (e) { banner("Could not load data from the API: " + e.message); }
  setTimeout(() => b.classList.remove("spin"), 800);
}

/* ---------- live updates ---------- */
let retry = 1000;
function connectWS() {
  const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws");
  let ping;
  ws.onopen = () => { retry = 1000; $("#ws-dot").className = "dot on"; $("#ws-text").textContent = "live"; $(".live-pill").classList.remove("off"); ping = setInterval(() => ws.readyState === 1 && ws.send("ping"), 25000); };
  ws.onmessage = (ev) => {
    try {
      const m = JSON.parse(ev.data);
      const text = `${m.source} batch: ${m.records} records processed${m.rejected ? `, ${m.rejected} rejected` : ""}`;
      S.notes.unshift({ text, at: new Date().toLocaleTimeString() }); S.notes = S.notes.slice(0, 15); S.unread++; renderBell(); toast(text);
      if (m.snapshot) {
        S.prev = Object.fromEntries(S.companies.map((c) => [c.symbol, n(c.price)]));
        invalidateData(); S.companies = m.snapshot.companies || []; S.summary = { ...EMPTY_SUMMARY, ...(m.snapshot.summary || {}) };
        renderTicker(); renderBanner(); checkAlerts(); liveRefresh(); loadStatus(); return;
      }
    } catch { /* non-JSON */ }
    refresh(false);  // fallback only when an event arrives without a snapshot
  };
  ws.onclose = () => { clearInterval(ping); $("#ws-dot").className = "dot off"; $("#ws-text").textContent = "offline"; $(".live-pill").classList.add("off"); setTimeout(connectWS, retry); retry = Math.min(retry * 2, 15000); };
}
function renderBell() {
  const c = $("#bell-count"); c.textContent = S.unread; c.classList.toggle("hidden", !S.unread);
  $("#bell-list").innerHTML = S.notes.length ? S.notes.map((x) => `<div class="note">${esc(x.text)}<small>${x.at}</small></div>`).join("") : `<div class="muted">No new notifications.</div>`;
}

/* ---------- search ---------- */
function bindSearch() {
  const input = $("#search"), box = $("#suggest"); let sel = -1, items = [];
  const hide = () => { box.classList.add("hidden"); sel = -1; };
  const draw = () => {
    const q = input.value.trim().toLowerCase(); if (!q) return hide();
    items = S.companies.filter((c) => c.symbol.toLowerCase().includes(q) || (c.name || "").toLowerCase().includes(q)).slice(0, 6);
    box.innerHTML = items.length ? items.map((c, i) => `<a href="#/stock/${esc(c.symbol)}" class="${i === sel ? "sel" : ""}">${logo(c.symbol, "sm")}<b>${esc(c.symbol)}</b><span class="muted">${esc(c.name || "")}</span></a>`).join("") : `<div class="none">No matching ticker</div>`;
    box.classList.remove("hidden");
  };
  input.addEventListener("input", () => { sel = -1; draw(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { sel = Math.min(sel + 1, items.length - 1); draw(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { sel = Math.max(sel - 1, 0); draw(); e.preventDefault(); }
    else if (e.key === "Enter" && items.length) { location.hash = "#/stock/" + items[Math.max(sel, 0)].symbol; input.value = ""; hide(); }
    else if (e.key === "Escape") { hide(); input.blur(); }
  });
  box.addEventListener("click", () => { input.value = ""; hide(); });
  document.addEventListener("click", (e) => { if (!e.target.closest(".search")) hide(); });
  document.addEventListener("keydown", (e) => { if (e.key === "/" && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); input.focus(); } });
}

/* ---------- header menus, footer, scroll effects ---------- */
function closeDropdowns(except) {
  document.querySelectorAll(".dd.open").forEach((d) => { if (d !== except) { d.classList.remove("open"); d.querySelector(".dd-toggle").setAttribute("aria-expanded", "false"); } });
}
const SOCIAL = {
  github: ["GitHub", '<svg viewBox="0 0 24 24"><path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.700 5.700 5.500 6-.6.600-.6 1.200-.5 2V21"/></svg>'],
  linkedin: ["LinkedIn", '<svg viewBox="0 0 24 24"><path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-4 0v7h-4v-7a6 6 0 0 1 6-6zM2 9h4v12H2zM4 2a2 2 0 1 1 0 4 2 2 0 0 1 0-4z"/></svg>'],
  x: ["X", '<svg viewBox="0 0 24 24"><path d="M4 4l16 16M20 4L4 20"/></svg>'],
  youtube: ["YouTube", '<svg viewBox="0 0 24 24"><path d="M22 8.500a3 3 0 0 0-2.100-2.100C18 6 12 6 12 6s-6 0-7.900.4A3 3 0 0 0 2 8.500 31 31 0 0 0 1.600 12 31 31 0 0 0 2 15.500a3 3 0 0 0 2.100 2.100C6 18 12 18 12 18s6 0 7.900-.4a3 3 0 0 0 2.100-2.100 31 31 0 0 0 .4-3.500 31 31 0 0 0-.4-3.500zM10 15V9l5 3z"/></svg>'],
};
function renderFooter() {
  const site = S.meta?.site || {}, rows = [];
  const pin = '<svg viewBox="0 0 24 24"><path d="M12 21s7-6.100 7-11a7 7 0 0 0-14 0c0 4.900 7 11 7 11z"/><circle cx="12" cy="10" r="2.500"/></svg>';
  const mail = '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg>';
  rows.push(`<p>${pin}<span>${esc(site.location || "UET Lahore, Lahore, Pakistan")}</span></p>`);
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(site.email || "")) rows.push(`<p>${mail}<a href="mailto:${esc(site.email)}">${esc(site.email)}</a></p>`);
  rows.push(`<p>${ICON.bell.replace("<svg", "<svg")}<a href="#/learn/faq">Questions about the data?</a></p>`);
  $("#foot-contact").innerHTML = rows.join("");
  const links = Object.keys(SOCIAL).filter((k) => isHttp(site[k])).map((k) => `<a href="${esc(site[k])}" target="_blank" rel="noopener noreferrer" aria-label="${SOCIAL[k][0]}" title="${SOCIAL[k][0]}">${SOCIAL[k][1]}</a>`);
  $("#foot-social").innerHTML = links.join(""); $("#foot-social").classList.toggle("hidden", !links.length);
}
function initChrome() {
  const mobile = () => matchMedia("(max-width:1360px)").matches;
  document.querySelectorAll("[data-dd]").forEach((dd) => {
    const t = dd.querySelector(".dd-toggle"), menu = dd.querySelector(".dd-menu"), setX = (v) => t.setAttribute("aria-expanded", v);
    t.addEventListener("click", (e) => { if (!mobile()) return; e.preventDefault(); const o = dd.classList.toggle("open"); setX(o); closeDropdowns(dd); });
    dd.addEventListener("mouseenter", () => { if (!mobile()) setX("true"); });
    dd.addEventListener("mouseleave", () => { if (!mobile()) setX("false"); });
    dd.addEventListener("focusin", () => { if (!mobile()) setX("true"); });
    dd.addEventListener("focusout", (e) => { if (!dd.contains(e.relatedTarget)) setX("false"); });
    dd.addEventListener("keydown", (e) => { if (e.key === "Escape") { dd.classList.remove("open"); setX("false"); t.focus(); menu.style.visibility = "hidden"; setTimeout(() => (menu.style.visibility = ""), 400); } });
    menu.addEventListener("click", () => { document.activeElement?.blur(); closeDropdowns(); menu.style.visibility = "hidden"; setTimeout(() => (menu.style.visibility = ""), 250); });
  });
  document.addEventListener("click", (e) => { if (!e.target.closest(".dd")) closeDropdowns(); });
  const nav = $("#top-nav"); let ticking = false;
  addEventListener("scroll", () => { if (ticking) return; ticking = true; requestAnimationFrame(() => { nav.classList.toggle("scrolled", scrollY > 8); ticking = false; }); }, { passive: true });
  $("#theme-quick").onclick = () => $("#theme-btn").click();
  $("#to-top").onclick = () => scrollTo({ top: 0, behavior: REDUCED ? "auto" : "smooth" });
  renderFooter();
  /* warm the code and data a click will need, as soon as the pointer or focus reaches a link (clicks then feel instant) */
  const warm = (e) => { const a = e.target.closest?.('a[href^="#/"]'); if (a) prefetchRoute(a.getAttribute("href")); };
  document.addEventListener("pointerover", warm, { passive: true }); document.addEventListener("focusin", warm); document.addEventListener("touchstart", warm, { passive: true });
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 1200));
  idle(() => { loadPages().catch(() => {}); if (!navigator.connection?.saveData) setTimeout(warmCharts, 1500); });
  const fab = $("#fab"); fab.onclick = () => scrollTo({ top: 0, behavior: REDUCED ? "auto" : "smooth" });
  let raf = 0;
  addEventListener("scroll", () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; const y = scrollY; fab.classList.toggle("show", y > 700);
    const art = document.querySelector(".hero-art svg"); if (art && !REDUCED && y < 800) art.style.setProperty("--py", (y * 0.06).toFixed(1) + "px"); }); }, { passive: true });
}
const gc = (...a) => getCached(...a).catch(() => {});
const PREFETCH = {
  dashboard: () => { warmCharts(); gc("bundle", "/dashboard/bundle", 30000); gc("perf", "/market/performance", 60000); },
  analytics: () => { warmCharts(); gc("perf", "/market/performance", 60000); },
  watchlist: () => { warmCharts(); gc("perf", "/market/performance", 60000); },
  stock: () => warmCharts(), compare: () => { loadPages().catch(() => {}); warmCharts(); gc("perf", "/market/performance", 60000); },
  news: () => { loadPages().catch(() => {}); gc("news30", "/news?limit=30", 120000); }, home: () => { loadPages().catch(() => {}); gc("trend90", "/market/trend?days=90", 60000); },
  learn: () => loadPages().catch(() => {}), login: () => loadPages().catch(() => {}), register: () => loadPages().catch(() => {}), heatmap: () => loadPages().catch(() => {}),
};
function prefetchRoute(href) {
  const page = (href || "").replace(/^#\/?/, "").split("/")[0];
  if (S.pf[page] && Date.now() - S.pf[page] < 25000) return; S.pf[page] = Date.now();
  try { Promise.resolve(PREFETCH[page]?.()).catch(() => {}); } catch { /* prefetch is best effort */ }
}

/* ---------- init ---------- */
document.addEventListener("DOMContentLoaded", async () => {
  const theme = ls.get("sp_theme", null);
  if (theme) document.documentElement.dataset.theme = theme;
  $("#menu-btn").onclick = () => { const o = $("#main-nav").classList.toggle("open"); $("#menu-btn").setAttribute("aria-expanded", o); };
  $("#refresh-btn").onclick = () => refresh(true);
  $("#bell-btn").onclick = (e) => { e.stopPropagation(); $("#user-pop").classList.add("hidden"); $("#bell-pop").classList.toggle("hidden"); S.unread = 0; renderBell(); };
  $("#user-btn").onclick = (e) => { e.stopPropagation(); $("#bell-pop").classList.add("hidden"); $("#user-pop").classList.toggle("hidden"); };
  document.addEventListener("click", (e) => { if (!e.target.closest(".pop-wrap")) { $("#bell-pop").classList.add("hidden"); $("#user-pop").classList.add("hidden"); } });
  $("#theme-btn").onclick = () => { const t = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = t; ls.set("sp_theme", t); applyChartTheme(); route(); };
  $("#clear-wl").onclick = () => { watch.clear(); saveWatch(); toast("Watchlist cleared"); route(); };
  // delegated handlers (the page contains no inline event handlers, so a strict Content-Security-Policy works)
  $("#view").addEventListener("click", (e) => {
    const t = e.target;
    const star = t.closest("[data-star]");
    if (star) { e.stopPropagation(); const s = star.dataset.star; watch.has(s) ? watch.delete(s) : watch.add(s); saveWatch(); star.classList.toggle("on"); return; }
    const th = t.closest("th[data-k]");
    if (th) { S.order = S.sort === th.dataset.k && S.order === "asc" ? "desc" : "asc"; S.sort = th.dataset.k; fillMarkets(); return; }
    const quick = t.closest("[data-quick]");
    if (quick) { S.quick = quick.dataset.quick; document.querySelectorAll("#m-quick .chipbtn").forEach((b) => b.classList.toggle("on", b === quick)); fillMarkets(); return; }
    const act = t.closest("[data-act]");
    if (act) {
      if (act.dataset.act === "watch") { watch.has(ST.sym) ? watch.delete(ST.sym) : watch.add(ST.sym); saveWatch(); $("#st-head").innerHTML = stockHead(ST.d); }
      else openAlertModal(ST.sym);
      return;
    }
    const del = t.closest("[data-del-alert]");
    if (del) { alerts = alerts.filter((a) => a.id !== del.dataset.delAlert); saveAlerts(); fillAlertLists(); return; }
    const rt = t.closest("[data-ret]");
    if (rt) { S.retPeriod = rt.dataset.ret; document.querySelectorAll("#ret-seg button").forEach((b) => b.classList.toggle("on", b === rt)); drawReturns(S.perfItems || []); return; }
    const hs = t.closest("[data-hsec]");
    if (hs) { S.heatSector = hs.dataset.hsec; document.querySelectorAll("#heat-filter .chipbtn").forEach((b) => b.classList.toggle("on", b === hs)); const cs = S.heatSector ? S.companies.filter((c) => (c.sector || "Other") === S.heatSector) : S.companies; setHTML($("#heat-box"), heatHtml(cs)); return; }
    const tr = t.closest("[data-trend]");
    if (tr) { S.trendDays = +tr.dataset.trend; document.querySelectorAll("#d-trend-range button").forEach((b) => b.classList.toggle("on", b === tr)); get(`/market/trend?days=${S.trendDays}`).then(drawTrend).catch(() => drawTrend(null)); return; }
    const rg = t.closest("[data-range]");
    if (rg && !rg.disabled) { ST.days = +rg.dataset.range; ST.from = ST.to = ""; $("#s-from").value = $("#s-to").value = ""; setRangeUI(); drawStock(); return; }
    const ct = t.closest("[data-ctype]");
    if (ct) { ST.type = ct.dataset.ctype; document.querySelectorAll("#s-type .chipbtn").forEach((b) => b.classList.toggle("on", b === ct)); drawStock(); return; }
    const z = t.closest("[data-zoom]"), c = S.charts["s-chart"];
    if (z && c) { z.dataset.zoom === "in" ? c.zoom(1.3) : z.dataset.zoom === "out" ? c.zoom(0.77) : c.resetZoom(); return; }
    if (t.closest("#s-apply")) {
      const f = $("#s-from").value, to = $("#s-to").value;
      if (!f && !to) return toast("Choose a start and/or end date");
      if (f && to && f > to) return toast("The start date must be before the end date");
      ST.from = f; ST.to = to; setRangeUI(); drawStock(); return;
    }
    if (t.closest("#s-clear")) { ST.from = ST.to = ""; $("#s-from").value = $("#s-to").value = ""; setRangeUI(); drawStock(); return; }
    const row = t.closest("tr[data-sym]");
    if (row) location.hash = "#/stock/" + row.dataset.sym;
  });
  let mq = 0;
  $("#view").addEventListener("input", (e) => { if (e.target.id === "m-q") { S.q = e.target.value; cancelAnimationFrame(mq); mq = requestAnimationFrame(fillMarkets); } });   // at most one table render per frame while typing
  $("#view").addEventListener("change", (e) => { if (e.target.id === "m-sector") { S.sector = e.target.value; fillMarkets(); } });
  window.addEventListener("hashchange", route);
  setInterval(() => document.querySelectorAll("[data-ago]").forEach((el) => { el.textContent = agoText(el.dataset.ago); }), 30000);   // keep displayed ages honest
  setInterval(loadStatus, 300000);   // market-open flag (cached by the API)
  bindSearch(); renderBell();
  initChrome();
  loadMeta();
  const dataP = loadData().catch((e) => banner("Could not load data from the API: " + e.message));
  if (["learn", "login", "register", "about", "news"].includes(currentPage())) { await route(); await dataP; }   // static pages do not wait for prices
  else { await dataP; await route(); }
  connectWS();
});
