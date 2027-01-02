// Polymarket public market data for Banthom (polymarket.com, the international venue).
//
// A background collector keeps a snapshot of every open Polymarket market from the Gamma API.
// Detail endpoints fetch one market, its order book (CLOB API) and price history (Data API)
// on demand. These endpoints are public and need no API key (docs.polymarket.com).
//
// Polymarket prices are USDC per share, 0–1. Everything here is converted to cents so the
// pages read the same as Kalshi's. A missing bid or ask stays null and is never filled in.

import { buildIndex, runQuery, byActivity, mem } from './list-index.mjs';
import { POLYMARKET_CATEGORY_RATE } from './diine/opportunity.mjs';

const env = process.env;
const GAMMA = (env.POLYMARKET_GAMMA_BASE || 'https://gamma-api.polymarket.com').replace(/\/+$/, '');
const CLOB = (env.POLYMARKET_CLOB_BASE || 'https://clob.polymarket.com').replace(/\/+$/, '');
const DATA = (env.POLYMARKET_DATA_BASE || 'https://data-api.polymarket.com').replace(/\/+$/, '');
const int = (v, d, lo, hi) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
export const REFRESH_S = int(env.POLYMARKET_REFRESH_SECONDS, 180, 30, 3600);
export const RECENT_S = 2 * REFRESH_S + 120;
const UA = 'Banthom/0.3 (prediction-market research terminal)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- Requests
// Polymarket's limits are per 10 seconds and throttle rather than reject. One collector
// request at a time (the keyset cursor is sequential) and a small lane for page views.
function lane(spacingMs, concurrency) {
  let active = 0;
  let last = 0;
  let timer = null;
  const queue = [];
  const pump = () => {
    timer = null;
    while (active < concurrency && queue.length) {
      const wait = last + spacingMs - Date.now();
      if (wait > 0) { timer = setTimeout(pump, wait); return; }
      last = Date.now();
      const job = queue.shift();
      active++;
      job().finally(() => { active--; if (!timer) pump(); });
    }
  };
  return (fn) => new Promise((resolve, reject) => {
    queue.push(() => fn().then(resolve, reject));
    if (!timer) pump();
  });
}
const background = lane(60, 1);
const interactive = lane(40, 4);
// DIINE's scanner: one Data API request at a time on its own lane.
const research = lane(int(env.DIINE_POLYMARKET_SPACING_MS, 150, 50, 5000), 1);

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function getJSON(base, path, params, run = background) {
  const url = new URL(base + path);
  for (const [k, v] of Object.entries(params || {})) {
    if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, String(x)));
    else if (v != null && v !== '') url.searchParams.set(k, String(v));
  }
  for (let attempt = 0; ; attempt++) {
    try {
      return await run(async () => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 25000);
        try {
          const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': UA }, signal: ctrl.signal });
          if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw new HttpError(res.status, `Polymarket ${res.status} on ${path}${text ? `: ${text.slice(0, 160)}` : ''}`);
          }
          return await res.json();
        } finally {
          clearTimeout(timer);
        }
      });
    } catch (err) {
      const retry = !(err instanceof HttpError) || err.status === 429 || err.status >= 500;
      if (!retry || attempt >= 3) throw err;
      await sleep(1000 * 2 ** attempt + Math.random() * 400);
    }
  }
}

// ---------------------------------------------------------------- Parsing
const num = (v) => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const round4 = (v) => Math.round(v * 1e4) / 1e4;
const cents = (p) => { const n = num(p); return n == null ? null : round4(n * 100); };
const quote = (c) => (c != null && c > 0 && c < 100 ? c : null);
const ts = (iso) => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};
const jsonList = (v) => {
  if (Array.isArray(v)) return v;
  if (typeof v !== 'string' || !v) return [];
  try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch { return []; }
};
const tokensOf = (m) => (m.version === 'v2' ? jsonList(m.positionIds) : jsonList(m.clobTokenIds)).map(String);
const isOpen = (m) => !m.closed && m.active !== false && !m.archived && m.enableOrderBook !== false;

// Polymarket organises markets by tags rather than a category field. Map tag labels and slugs
// onto Polymarket's main sections; when a market has several, the earlier section in this list wins.
const SECTIONS = ['Sports', 'Esports', 'Crypto', 'Elections', 'Politics', 'Geopolitics', 'Economy', 'Earnings', 'Finance', 'Tech', 'Climate & Science', 'Culture', 'World', 'Mentions'];
const TAG_SECTION = new Map(Object.entries({
  sports: 'Sports', nfl: 'Sports', nba: 'Sports', mlb: 'Sports', nhl: 'Sports', soccer: 'Sports', football: 'Sports', tennis: 'Sports', golf: 'Sports', ufc: 'Sports', mma: 'Sports', boxing: 'Sports', f1: 'Sports', cricket: 'Sports', basketball: 'Sports', baseball: 'Sports', hockey: 'Sports', ncaa: 'Sports', epl: 'Sports', 'premier-league': 'Sports', 'champions-league': 'Sports', olympics: 'Sports', games: 'Sports',
  esports: 'Esports', 'counter-strike': 'Esports', 'league-of-legends': 'Esports', dota: 'Esports', 'dota-2': 'Esports', valorant: 'Esports',
  crypto: 'Crypto', bitcoin: 'Crypto', ethereum: 'Crypto', solana: 'Crypto', xrp: 'Crypto', 'crypto-prices': 'Crypto',
  elections: 'Elections', 'global-elections': 'Elections', 'us-election': 'Elections', 'world-elections': 'Elections', midterms: 'Elections', primaries: 'Elections',
  politics: 'Politics', 'us-politics': 'Politics', trump: 'Politics', congress: 'Politics', 'trump-presidency': 'Politics', courts: 'Politics', scotus: 'Politics',
  geopolitics: 'Geopolitics', ukraine: 'Geopolitics', russia: 'Geopolitics', israel: 'Geopolitics', china: 'Geopolitics', iran: 'Geopolitics', 'middle-east': 'Geopolitics',
  economy: 'Economy', fed: 'Economy', 'fed-rates': 'Economy', inflation: 'Economy', cpi: 'Economy', gdp: 'Economy', jobs: 'Economy', recession: 'Economy', tariffs: 'Economy', 'economic-policy': 'Economy',
  earnings: 'Earnings', finance: 'Finance', business: 'Finance', stocks: 'Finance', 'stock-market': 'Finance', ipos: 'Finance', commodities: 'Finance', 'big-tech': 'Tech',
  tech: 'Tech', ai: 'Tech', 'artificial-intelligence': 'Tech', openai: 'Tech', science: 'Climate & Science', climate: 'Climate & Science', 'climate-science': 'Climate & Science', weather: 'Climate & Science', space: 'Climate & Science', 'climate-&-science': 'Climate & Science',
  culture: 'Culture', 'pop-culture': 'Culture', entertainment: 'Culture', movies: 'Culture', music: 'Culture', awards: 'Culture', 'tv': 'Culture', celebrities: 'Culture', 'box-office': 'Culture',
  world: 'World', 'world-affairs': 'World', mentions: 'Mentions',
  // Seen in production under Other (Nov 10, 2026)
  'united-nations': 'Geopolitics', poltics: 'Politics', nomination: 'Elections', 'supreme-court': 'Politics', judicial: 'Politics',
  uk: 'Politics', 'united-kingdom': 'Politics', 'uk-labour-leadership': 'Politics', labour: 'Politics', 'keir-starmer': 'Politics',
  'fed-chair': 'Economy', dnc: 'Politics', democrats: 'Politics', republicans: 'Politics', 'democratic-national-committee': 'Politics',
}));
const slugify = (x) => String(x || '').trim().toLowerCase().replace(/\s+/g, '-');
function sectionOf(...tagLists) {
  let best = -1;
  for (const list of tagLists) {
    if (!Array.isArray(list)) continue;
    for (const t of list) {
      if (!t) continue;
      for (const key of [slugify(t.slug), slugify(t.label)]) {
        const sec = TAG_SECTION.get(key);
        const i = sec ? SECTIONS.indexOf(sec) : -1;
        if (i >= 0 && (best < 0 || i < best)) best = i;
      }
    }
  }
  return best >= 0 ? SECTIONS[best] : null;
}
const legacyCategory = (c) => {
  if (!c || typeof c !== 'string') return null;
  const sec = TAG_SECTION.get(slugify(c));
  return sec || null;
};

function eventOf(m) {
  const e = (Array.isArray(m.events) && m.events[0]) || {};
  return {
    ticker: String(e.id || `m${m.id}`),
    title: e.title || m.question || String(m.id),
    sub: e.subtitle || '',
    category: sectionOf(m.tags, e.tags) || legacyCategory(e.category) || legacyCategory(m.category) || 'Other',
    slug: e.slug || m.slug || '',
    exclusive: !!(e.negRisk || e.enableNegRisk),
  };
}

function compactMarket(m, observedAt) {
  const bid = quote(cents(m.bestBid));
  const ask = quote(cents(m.bestAsk));
  const ch = num(m.oneDayPriceChange);
  return {
    ticker: String(m.id),
    event: eventOf(m).ticker,
    label: m.groupItemTitle || m.question || String(m.id),
    bid,
    ask,
    bidSize: null,
    askSize: null,
    last: quote(cents(m.lastTradePrice)),
    prevBid: null,
    prevAsk: null,
    ch24: ch == null ? null : Math.round(ch * 1000) / 10,
    vol24: num(m.volume24hr),
    oi: null,
    liq: num(m.liquidityNum ?? m.liquidity),
    closes: ts(m.endDate || m.endDateIso),
    // Not accepting orders, or a resolution proposed, disputed or done: DIINE leaves these out.
    halt: m.acceptingOrders === false || RESOLVING.test(String(m.umaResolutionStatus || '')),
    observedAt,
    ...outcomeNames(m),
  };
}
const RESOLVING = /propos|disput|resolv|settl/i;
// Most markets are Yes/No. For the rest (e.g. two teams) keep the names: "Yes" is the first outcome.
function outcomeNames(m) {
  const oc = jsonList(m.outcomes);
  if (oc.length !== 2 || (String(oc[0]).toLowerCase() === 'yes' && String(oc[1]).toLowerCase() === 'no')) return {};
  return { yes: String(oc[0]), no: String(oc[1]) };
}
const mid2 = (b, a) => (b != null && a != null ? (b + a) / 2 : null);

// ---------------------------------------------------------------- Collector
const state = {
  startedAt: Date.now(),
  events: new Map(),
  markets: new Map(),
  byEvent: new Map(),
  lastPassAt: null,
  lastSuccessAt: null,
  lastPassMs: null,
  consecutiveFailures: 0,
  lastError: null,
  index: null,
};

function noteError(err, phase) {
  state.lastError = { phase, message: String((err && err.message) || err).slice(0, 300), at: Date.now() };
  console.warn(`[polymarket] ${phase} failed: ${state.lastError.message}`);
}

// Updates the snapshot in place (no second copy during a pass). Keyset paging is sequential.
async function runPass() {
  const t0 = Date.now();
  const seen = new Set();
  const byEvent = new Map();
  const otherTags = new Map(); // tags on markets that fit no section, logged to refine the mapping
  let cursor = '';
  let pages = 0;
  do {
    const data = await getJSON(GAMMA, '/markets/keyset', { closed: 'false', limit: 100, version: ['v1', 'v2'], include_tag: 'true', after_cursor: cursor });
    const at = Date.now();
    for (const m of data.markets || []) {
      if (!m || m.id == null || !isOpen(m)) continue;
      const c = compactMarket(m, at);
      c.mid = mid2(c.bid, c.ask);
      const cur = state.markets.get(c.ticker);
      if (cur) Object.assign(cur, c); else state.markets.set(c.ticker, c);
      seen.add(c.ticker);
      const ev = eventOf(m);
      if (ev.category === 'Other' && Array.isArray(m.tags)) {
        for (const t of m.tags) if (t && t.label) otherTags.set(t.label, (otherTags.get(t.label) || 0) + 1);
      }
      const curE = state.events.get(ev.ticker);
      if (!curE) state.events.set(ev.ticker, ev);
      else if (!byEvent.has(ev.ticker)) Object.assign(curE, ev);
      else if (curE.category === 'Other' && ev.category !== 'Other') curE.category = ev.category;
      const list = byEvent.get(ev.ticker);
      if (list) list.push(c.ticker); else byEvent.set(ev.ticker, [c.ticker]);
    }
    cursor = data.next_cursor || '';
    pages++;
  } while (cursor && pages < 5000);
  // Full pass completed: drop markets and events that are no longer open.
  for (const t of state.markets.keys()) if (!seen.has(t)) state.markets.delete(t);
  for (const t of state.events.keys()) if (!byEvent.has(t)) state.events.delete(t);
  const done = Date.now();
  Object.assign(state, { byEvent, index: null, lastPassAt: done, lastSuccessAt: done, lastPassMs: done - t0, lastError: null });
  const cats = new Map();
  for (const e of state.events.values()) cats.set(e.category, (cats.get(e.category) || 0) + 1);
  console.log(`[polymarket] events by category: ${[...cats].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${n}`).join(', ')}`);
  if (otherTags.size) console.log(`[polymarket] top tags in Other: ${[...otherTags].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([t, n]) => `${t} ${n}`).join(', ')}`);
  console.log(`[polymarket] ${state.markets.size} markets in ${state.events.size} events (${pages} pages) in ${((done - t0) / 1000).toFixed(1)}s · ${mem()}`);
}

let started = false;
export function start() {
  if (started) return;
  started = true;
  console.log(`[polymarket] collector on: ${new URL(GAMMA).host}, every ${REFRESH_S}s`);
  (async () => {
    for (;;) {
      const t0 = Date.now();
      try {
        await runPass();
        state.consecutiveFailures = 0;
      } catch (err) {
        state.consecutiveFailures++;
        state.index = null;
        noteError(err, 'markets');
      }
      const wait = state.consecutiveFailures
        ? Math.min(REFRESH_S * 1000, 15000 * 2 ** Math.min(state.consecutiveFailures - 1, 4))
        : Math.max(5000, REFRESH_S * 1000 - (Date.now() - t0));
      await sleep(wait);
    }
  })();
}

// Read-only view of the snapshot for the cross-venue layer (server/hub.mjs).
export const snapshot = () => ({ markets: state.markets, events: state.events, byEvent: state.byEvent, lastPassAt: state.lastPassAt || 0 });

// An event with its open markets, for event pages.
export async function eventDetail(id) {
  const known = state.events.get(id);
  if (known) return { event: known, markets: (state.byEvent.get(id) || []).map((x) => state.markets.get(x)).filter(Boolean) };
  const e = await getJSON(GAMMA, `/events/${encodeURIComponent(id)}`, null, interactive);
  if (!e || e.id == null) throw new HttpError(404, 'Event not found');
  const at = Date.now();
  const markets = (e.markets || []).filter(isOpen).map((m) => { const c = compactMarket({ ...m, events: [e] }, at); c.mid = mid2(c.bid, c.ask); return c; });
  return { event: eventOf({ id: e.id, question: e.title, events: [e], tags: e.tags }), markets };
}

export const clientConfig = () => ({ refreshSeconds: REFRESH_S, recentSeconds: RECENT_S, categories: [] });

export function status() {
  return {
    source: 'Polymarket',
    api: new URL(GAMMA).host,
    refreshSeconds: REFRESH_S,
    recentSeconds: RECENT_S,
    categories: [],
    startedAt: state.startedAt,
    lastPassAt: state.lastPassAt,
    lastSuccessAt: state.lastSuccessAt,
    lastPassSeconds: state.lastPassMs == null ? null : Math.round(state.lastPassMs / 100) / 10,
    events: state.events.size,
    markets: state.markets.size,
    failedBatches: 0,
    consecutiveFailures: state.consecutiveFailures,
    lastError: state.lastError,
  };
}

// ---------------------------------------------------------------- List queries
const clean = (m) => { const { mid, ...rest } = m; return rest; };

export function listQuery(params) {
  if (!state.index) state.index = buildIndex(state.markets, state.events, `${state.lastPassAt || 0}-${state.consecutiveFailures}`);
  return runQuery(state.index, params, {
    tag: 'p', events: state.events, byEvent: state.byEvent, status, clean,
    eventInfo: (e) => ({ title: e.title, sub: e.sub, category: e.category, slug: e.slug, exclusive: e.exclusive }),
  });
}

// ---------------------------------------------------------------- On-demand detail
const caches = { market: new Map(), book: new Map(), history: new Map() };

function cached(map, key, ttl, fn, max = 400) {
  const hit = map.get(key);
  if (hit && hit.value !== undefined && Date.now() - hit.at < ttl) return Promise.resolve(hit.value);
  if (hit && hit.pending) return hit.pending;
  const pending = fn().then(
    (value) => {
      map.delete(key);
      map.set(key, { at: Date.now(), value });
      while (map.size > max) map.delete(map.keys().next().value);
      return value;
    },
    (err) => {
      if (hit && hit.value !== undefined) map.set(key, { at: hit.at, value: hit.value });
      else map.delete(key);
      throw err;
    },
  );
  map.set(key, { ...(hit || {}), pending });
  return pending;
}

const fmtUsd = (n) => (n == null ? null : `$${Math.round(n).toLocaleString('en-US')}`);

function loadMarket(id) {
  return cached(caches.market, id, 10e3, async () => {
    const m = await getJSON(GAMMA, `/markets/${encodeURIComponent(id)}`, null, interactive);
    if (!m || m.id == null) throw new HttpError(404, 'Market not found');
    return m;
  });
}

export async function marketDetail(id) {
  const m = await loadMarket(id);
  const at = Date.now();
  const c = compactMarket(m, at);
  const ev = eventOf(m);
  const known = state.events.get(ev.ticker);
  if (known && ev.category === 'Other') ev.category = known.category;
  const outcomes = jsonList(m.outcomes).map(String);
  const yes = outcomes[0] || 'Yes';
  const no = outcomes[1] || 'No';
  const status = m.closed ? 'closed' : m.acceptingOrders === false ? 'paused' : 'active';
  const facts = [
    ['Trading closes', { date: ts(m.endDate || m.endDateIso) }],
    ['Outcomes', yes === 'Yes' && no === 'No' ? null : `“${yes}” is shown as Yes; “${no}” as No`],
    ['Settlement', '$1.00 USDC per winning share'],
    ['Minimum tick', num(m.orderPriceMinTickSize) != null ? `${round4(num(m.orderPriceMinTickSize) * 100)}¢` : null],
    ['Liquidity', fmtUsd(num(m.liquidityNum ?? m.liquidity))],
    ['Total volume', fmtUsd(num(m.volumeNum ?? m.volume))],
    ['Resolution status', m.umaResolutionStatus || null],
  ].filter(([, v]) => v != null && !(v.date === null));
  const source = String(m.resolutionSource || (m.events && m.events[0] && m.events[0].resolutionSource) || '').trim();
  const siblings = (state.byEvent.get(ev.ticker) || []).filter((t) => t !== c.ticker).map((t) => state.markets.get(t)).filter(Boolean)
    .sort(byActivity).slice(0, 60).map(clean);
  return {
    market: {
      ...c,
      status,
      yesLabel: yes,
      noLabel: no,
      rules: String(m.description || ''),
      facts,
      resolutionSource: /^https?:\/\//.test(source) ? { name: new URL(source).host, url: source } : source ? { name: source, url: null } : null,
      slug: m.slug || '',
      opens: ts(m.startDate || m.startDateIso),
      updatedAt: ts(m.updatedAt),
    },
    event: { ...ev, series: null, sources: [] },
    series: null,
    siblings,
  };
}

// Token ids are long; they're read from the (cached) market instead of being kept for every market.
async function yesToken(id) {
  const m = await loadMarket(id);
  const t = tokensOf(m)[0];
  if (!t) throw new HttpError(404, 'No order book for this market');
  return t;
}

export function orderbook(id, opts = {}) {
  return cached(caches.book, id, 8e3, async () => {
    const token = await yesToken(id);
    const data = await getJSON(CLOB, '/book', { token_id: token }, opts.research ? research : interactive);
    const levels = (arr) => (Array.isArray(arr) ? arr : [])
      .map((l) => ({ price: cents(l.price), size: num(l.size) }))
      .filter((l) => l.price != null && l.size != null && l.size > 0);
    // Polymarket lists bids ascending and asks descending (best last); show best first.
    return {
      ticker: id,
      bids: levels(data.bids).sort((a, b) => b.price - a.price).slice(0, opts.depth || 10),
      asks: levels(data.asks).sort((a, b) => a.price - b.price).slice(0, opts.depth || 10),
      observedAt: Date.now(),
    };
  });
}

const RANGES = {
  '1D': { interval: '1d', bucket: 60, ttl: 60e3, sampling: '1-minute prices' },
  '1W': { interval: '1w', bucket: 3600, ttl: 5 * 60e3, sampling: 'Hourly prices' },
  '1M': { interval: '1m', bucket: 3600, ttl: 15 * 60e3, sampling: 'Hourly prices' },
  ALL: { interval: 'max', bucket: 86400, ttl: 30 * 60e3, sampling: 'Daily prices' },
};

export async function history(id, rangeId, opts = {}) {
  const key = RANGES[rangeId] ? rangeId : '1W';
  const r = RANGES[key];
  const run = opts.research ? research : interactive;
  return cached(caches.history, `${id}|${key}`, r.ttl, async () => {
    const token = await yesToken(id);
    const points = [];
    let cursor = '';
    for (let page = 0; page < 5; page++) {
      const data = await getJSON(DATA, '/v2/prices-history', cursor ? { token_id: token, cursor } : { token_id: token, interval: r.interval, bucket_seconds: r.bucket }, run);
      for (const p of data.data || []) {
        const t = num(p.timestamp);
        const v = cents(p.price);
        if (t != null) points.push({ t: t * 1000, mid: v != null && v >= 0 && v <= 100 ? v : null });
      }
      const pg = data.pagination || {};
      if (!pg.has_more || !pg.next_cursor) break;
      cursor = pg.next_cursor;
    }
    points.sort((a, b) => a.t - b.t);
    const now = Date.now();
    const spans = { '1D': 86400e3, '1W': 7 * 86400e3, '1M': 30 * 86400e3 };
    return {
      ticker: id, range: key, interval: r.bucket / 60, sampling: r.sampling,
      from: spans[key] ? now - spans[key] : (points[0] ? points[0].t : now - 86400e3), to: now,
      points, observedAt: now,
    };
  });
}

// ---------------------------------------------------------------- DIINE: public trades, wallets and fees
// Polymarket's Data API v2 (docs.polymarket.com, "Data API v2") is public and keyless. Trades carry the
// pseudonymous proxy wallet that took them. DIINE keeps wallet addresses only: it never shows or stores
// profile names, bios or pictures, and makes no attempt to link a wallet to a person.
export const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
export const rawMarket = (id) => loadMarket(id);

export async function feeInfo(id) {
  const m = await loadMarket(id);
  const fs = m.feeSchedule || m.fee_schedule || null;
  if (m.feesEnabled === false) return { enabled: false, rate: 0, exponent: 1, estimated: false };
  if (fs && num(fs.rate) != null) return { enabled: m.feesEnabled !== false, rate: num(fs.rate), exponent: num(fs.exponent) ?? 1, takerOnly: fs.takerOnly !== false, estimated: false };
  const ev = state.events.get(eventOf(m).ticker) || eventOf(m);
  const rate = POLYMARKET_CATEGORY_RATE[ev.category] ?? 0.05;
  return { enabled: true, rate, exponent: 1, estimated: true, note: `No fee schedule on the market; ${ev.category} category rate assumed.` };
}

const dataCache = { trades: new Map(), stats: new Map(), wallet: new Map(), prev: new Map(), page: new Map(), closed: new Map(), record: new Map() };

function normTrade(x, yesTok) {
  const token = String(x.token_id || x.asset || '');
  const idx = num(x.outcome_index);
  const isYes = token && yesTok ? token === yesTok : idx === 0;
  const buy = String(x.side || '').toUpperCase() === 'BUY';
  const p = cents(x.price);
  const size = num(x.size);
  const t = num(x.timestamp);
  if (p == null || !(size > 0) || t == null) return null;
  const dir = isYes === buy ? 1 : -1;
  const paid = buy ? p : round4(100 - p);
  const wallet = typeof x.proxy_wallet === 'string' && ADDRESS.test(x.proxy_wallet) ? x.proxy_wallet.toLowerCase() : null;
  const tx = typeof x.transaction_hash === 'string' ? x.transaction_hash : null;
  return { id: `${tx || t}:${token.slice(-6)}:${size}`, t: t * 1000, dir, price: paid, priceYes: isYes ? p : round4(100 - p), size, usd: Math.round(size * paid) / 100, wallet, tx };
}

// Taker trades in one market since `sinceMs`, newest first, up to `maxPages` pages of 1,000.
export function trades(id, { sinceMs = Date.now() - 7 * 86400e3, maxPages = 3, research: slow = true } = {}) {
  return cached(dataCache.trades, `${id}|${Math.floor(sinceMs / 600e3)}|${maxPages}`, 60e3, async () => {
    const m = await loadMarket(id);
    return fetchTrades(m, String(id), { sinceMs, maxPages, run: slow ? research : interactive });
  }, 8); // trade lists can hold thousands of rows each: keep only a few, just to share one fetch between callers
}

async function fetchTrades(m, id, { sinceMs, untilMs = Infinity, maxPages, run, extra = null }) {
  const cid = m.conditionId || m.condition_id;
  if (!cid) throw new HttpError(404, 'This market has no condition id.');
  if (!m.closed) noteCondition(cid, id);
  const yesTok = tokensOf(m)[0] || null;
  const out = [];
  let cursor = '';
  let truncated = false;
  for (let page = 0; page < maxPages; page++) {
    const params = { condition: cid, limit: 1000, taker_only: 'true', ...(extra || {}) };
    if (cursor) params.cursor = cursor;
    const data = await getJSON(DATA, '/v2/trades', params, run);
    let oldest = Infinity;
    for (const x of data.data || []) {
      const n = normTrade(x, yesTok);
      if (!n) continue;
      oldest = Math.min(oldest, n.t);
      if (n.t >= sinceMs && n.t <= untilMs) out.push(n);
    }
    const pg = data.pagination || {};
    cursor = pg.next_cursor || '';
    if (!cursor || !pg.has_more || oldest < sinceMs) break;
    if (page === maxPages - 1) truncated = true;
  }
  out.sort((a, b) => b.t - a.t);
  return { trades: out, truncated, conditionId: cid, observedAt: Date.now(), source: `${new URL(DATA).host}/v2/trades` };
}

const tsAny = (v) => {
  if (v == null || v === '') return null;
  const n = num(v);
  if (n != null) return n > 1e12 ? n : n * 1000;
  return ts(v);
};

// Wallet history used to profile the trader behind a large trade. Cached for six hours.
// stats: GET /v2/user-stats (distinct markets traded, join date, all-time P&L);
// first activity: GET /v2/activity sorted oldest first; 30-day trades for focus.
export function walletBase(address, { research: slow = true } = {}) {
  const a = address.toLowerCase();
  return cached(dataCache.wallet, a, 6 * 3600e3, async () => {
    const run = slow ? research : interactive;
    const st = await getJSON(DATA, '/v2/user-stats', { user: a }, run).catch((e) => ({ error: e }));
    const stats = st && !st.error ? st.data : null;
    let firstSeen = stats ? tsAny(stats.join_date) : null;
    if (firstSeen == null) {
      const first = await getJSON(DATA, '/v2/activity', { user: a, sort_direction: 'ASC', start: 1, limit: 1 }, run).catch(() => null);
      const row = first && first.data && first.data[0];
      firstSeen = row ? tsAny(row.timestamp) : null;
    }
    const since = Math.floor((Date.now() - 30 * 86400e3) / 1000);
    const recent = await getJSON(DATA, '/v2/activity', { user: a, type: 'TRADE', start: since, limit: 500 }, run).catch(() => null);
    const byCondition = {};
    const maxByCondition = {};
    let total = 0;
    for (const r of (recent && recent.data) || []) {
      const usd = num(r.usdc_size) ?? (num(r.size) != null && num(r.price) != null ? num(r.size) * num(r.price) : null);
      if (usd == null || !r.condition_id) continue;
      byCondition[r.condition_id] = (byCondition[r.condition_id] || 0) + usd;
      if (!(maxByCondition[r.condition_id] >= usd)) maxByCondition[r.condition_id] = usd;
      total += usd;
    }
    // The wallet's largest single trades in its ten biggest markets (lets DIINE compare a position with
    // the wallet's own trades elsewhere without keeping its whole history).
    const topTrades = Object.entries(maxByCondition).sort((x, y) => y[1] - x[1]).slice(0, 10).map(([cid, usd]) => [cid, Math.round(usd * 100) / 100]);
    return {
      address: a, known: !!stats, marketsTraded: stats ? num(stats.trades) : null, allTimePnl: stats ? num(stats.all_time_pnl) : null,
      biggestWin: stats ? num(stats.biggest_win) : null, firstSeen, byCondition, topTrades, recentTradeUsd: total,
      recentTruncated: !!(recent && recent.pagination && recent.pagination.has_more), observedAt: Date.now(),
      error: st && st.error ? String(st.error.message || st.error) : null,
    };
  }, 600);
}

// A wallet's first activity, markets traded and all-time P&L from one request (GET /v2/user-stats), with
// the oldest activity as a fallback when the join date is missing. For the Radar's new-account counts.
export function walletStats(address, { research: slow = true } = {}) {
  const a = address.toLowerCase();
  return cached(dataCache.stats, a, 24 * 3600e3, async () => {
    const run = slow ? research : interactive;
    const st = await getJSON(DATA, '/v2/user-stats', { user: a }, run).catch((e) => ({ error: e }));
    const stats = st && !st.error ? st.data : null;
    let firstSeen = stats ? tsAny(stats.join_date) : null;
    if (firstSeen == null) {
      const first = await getJSON(DATA, '/v2/activity', { user: a, sort_direction: 'ASC', start: 1, limit: 1 }, run).catch(() => null);
      const row = first && first.data && first.data[0];
      firstSeen = row ? tsAny(row.timestamp) : null;
    }
    return { firstSeen, marketsTraded: stats ? num(stats.trades) : null, allTimePnl: stats ? num(stats.all_time_pnl) : null, known: firstSeen != null };
  }, 5000);
}

// The wallet's last activity before time t (to tell a dormant wallet from an active one).
export function walletPrevActivity(address, tMs, { research: slow = true } = {}) {
  const a = address.toLowerCase();
  const end = Math.floor(tMs / 1000) - 1;
  return cached(dataCache.prev, `${a}|${end}`, 6 * 3600e3, async () => {
    const data = await getJSON(DATA, '/v2/activity', { user: a, end, limit: 1 }, slow ? research : interactive);
    const row = data && data.data && data.data[0];
    return row ? tsAny(row.timestamp) : null;
  }, 1000);
}

// The wallet's track record before time t: positions it had closed by then (GET /v2/positions,
// status=CLOSED, bounded by last_event_at so nothing after t is counted), up to 200 of the most recent.
export function walletRecord(address, tMs, { research: slow = true } = {}) {
  const a = address.toLowerCase();
  const end = Math.floor(tMs / 1000) - 1;
  return cached(dataCache.record, `${a}|${Math.floor(end / 3600)}`, 6 * 3600e3, async () => {
    const data = await getJSON(DATA, '/v2/positions', { user: a, status: 'CLOSED', end, sort_by: 'TIMESTAMP', sort_direction: 'DESC', limit: 200 }, slow ? research : interactive);
    let n = 0; let wins = 0; let pnl = 0; let cost = 0;
    for (const r of (data && data.data) || []) {
      const p = num(r.realized_pnl);
      if (p == null) continue;
      n++; if (p > 0) wins++; pnl += p;
      cost += num(r.total_cost_usdc ?? r.entry_cost_usdc) || 0;
    }
    return { n, wins, pnl: Math.round(pnl * 100) / 100, cost: Math.round(cost * 100) / 100, truncated: !!(data && data.pagination && data.pagination.has_more), before: end * 1000 };
  }, 1000);
}

// The Yes token of an open market (for the live order-book stream).
export const yesTokenOf = (id) => yesToken(id);

// Everything the wallet page shows: stats, recent activity and positions. Public data only.
export function walletPage(address) {
  const a = address.toLowerCase();
  return cached(dataCache.page, a, 120e3, async () => {
    const [base, activity, open, closed] = await Promise.all([
      walletBase(a, { research: false }),
      getJSON(DATA, '/v2/activity', { user: a, limit: 100 }, interactive),
      getJSON(DATA, '/v2/positions', { user: a, status: 'OPEN', limit: 25 }, interactive).catch(() => null),
      getJSON(DATA, '/v2/positions', { user: a, status: 'CLOSED', limit: 25 }, interactive).catch(() => null),
    ]);
    const pos = (d) => ((d && d.data) || []).map((r) => ({
      title: r.title || r.event_title || '', outcome: r.outcome || '', conditionId: r.condition_id || null, marketId: marketForCondition(r.condition_id), slug: r.event_slug || r.slug || '',
      size: num(r.current_size), avgPrice: cents(r.avg_price), currentPrice: cents(r.current_price), currentValue: num(r.current_value),
      costUsd: num(r.total_cost_usdc ?? r.entry_cost_usdc), realizedPnl: num(r.realized_pnl), unrealizedPnl: num(r.unrealized_pnl), totalPnl: num(r.total_pnl),
      firstEntryAt: tsAny(r.first_entry_at), lastEventAt: tsAny(r.last_event_at), endDate: ts(r.end_date),
    }));
    const acts = ((activity && activity.data) || []).map((r) => ({
      type: r.type || '', t: tsAny(r.timestamp), conditionId: r.condition_id || null, marketId: marketForCondition(r.condition_id), title: r.title || '', slug: r.event_slug || r.slug || '',
      side: r.side || '', outcome: r.outcome || '', size: num(r.size), price: cents(r.price), usd: num(r.usdc_size), tx: r.transaction_hash || null,
    }));
    const { byCondition, topTrades, ...summary } = base;
    return { ...summary, activity: acts, activityMore: !!(activity && activity.pagination && activity.pagination.has_more), open: pos(open), closed: pos(closed), observedAt: Date.now(), source: `${new URL(DATA).host}/v2` };
  }, 50);
}

// ---------------------------------------------------------------- DIINE: market state, resolved markets
// What DIINE needs to know about one market's state: whether it still trades, whether a resolution is
// under way, the game start for sports, and (once resolved) which outcome won.
export async function marketMeta(id) {
  const m = await loadMarket(id);
  const ev = (Array.isArray(m.events) && m.events[0]) || {};
  const uma = String(m.umaResolutionStatus || '').trim();
  return {
    closed: !!m.closed, acceptingOrders: m.acceptingOrders !== false, resolving: RESOLVING.test(uma) ? uma : null,
    halted: m.acceptingOrders === false && !m.closed,
    gameStart: ts(m.gameStartTime || m.eventStartTime || ev.startTime || null), opens: ts(m.startDate || m.startDateIso), closes: ts(m.endDate || m.endDateIso),
    outcome: outcomeOf(m), slug: ev.slug || m.slug || '', conditionId: m.conditionId || m.condition_id || null,
  };
}
// "yes" or "no" once the market has resolved to one outcome (outcomePrices ["1","0"] or ["0","1"]).
function outcomeOf(m) {
  const px = jsonList(m.outcomePrices).map(Number);
  if (!m.closed || px.length !== 2 || px.some((x) => !Number.isFinite(x))) return null;
  if (px[0] > 0.99 && px[1] < 0.01) return 'yes';
  if (px[1] > 0.99 && px[0] < 0.01) return 'no';
  return null;
}
export async function resolutionOf(id) {
  const m = await getJSON(GAMMA, `/markets/${encodeURIComponent(id)}`, null, research);
  if (!m || m.id == null) throw new HttpError(404, 'Market not found');
  return { closed: !!m.closed, outcome: outcomeOf(m), at: ts(m.closedTime || m.umaEndDate || m.endDate) };
}

// Recently resolved markets with the most volume, for DIINE's backtest (Gamma, closed markets).
export async function closedMarkets({ fromMs, toMs, limit = 40, minVolume = 20000 } = {}) {
  const out = [];
  for (let offset = 0; offset < 600 && out.length < limit * 3; offset += 100) {
    const params = { closed: 'true', limit: 100, offset, order: 'volumeNum', ascending: 'false', end_date_min: new Date(fromMs).toISOString(), end_date_max: new Date(toMs).toISOString(), volume_num_min: minVolume };
    const data = await getJSON(GAMMA, '/markets', params, research);
    const list = Array.isArray(data) ? data : (data && data.data) || [];
    for (const m of list) {
      const outcome = outcomeOf(m);
      if (!outcome || !(m.conditionId || m.condition_id)) continue;
      const ev = eventOf(m);
      const yesNo = jsonList(m.outcomes).map(String);
      out.push({ id: String(m.id), conditionId: m.conditionId || m.condition_id, label: m.groupItemTitle || m.question || String(m.id), eventTitle: ev.title, category: ev.category,
        closes: ts(m.closedTime || m.endDate || m.endDateIso), opens: ts(m.startDate || m.startDateIso || null), volume: num(m.volumeNum ?? m.volume), outcome, gameStart: ts(m.gameStartTime || null),
        names: yesNo.length === 2 && yesNo[0].toLowerCase() !== 'yes' ? { yes: yesNo[0], no: yesNo[1] } : null });
      dataCache.closed.set(String(m.id), { closed: true, conditionId: m.conditionId || m.condition_id, version: m.version, positionIds: m.positionIds, clobTokenIds: m.clobTokenIds });
    }
    if (list.length < 100) break;
  }
  while (dataCache.closed.size > 2000) dataCache.closed.delete(dataCache.closed.keys().next().value);
  return out.slice(0, limit * 3);
}
// Hourly prices of a resolved market from its listing (DIINE calibration): the Yes token's price history
// over the last month, up to its close.
export async function resolvedHistory(id, { closes } = {}) {
  const m = dataCache.closed.get(String(id));
  if (!m) throw new HttpError(404, 'Unknown closed market');
  const token = tokensOf(m)[0];
  if (!token) throw new HttpError(404, 'No token for this market');
  const points = [];
  let cursor = '';
  for (let page = 0; page < 5; page++) {
    const data = await getJSON(DATA, '/v2/prices-history', cursor ? { token_id: token, cursor } : { token_id: token, interval: '1m', bucket_seconds: 3600 }, research);
    for (const p of data.data || []) {
      const t = num(p.timestamp);
      const v = cents(p.price);
      if (t != null && v != null && v >= 0 && v <= 100 && (!closes || t * 1000 <= closes)) points.push({ t: t * 1000, mid: v });
    }
    const pg = data.pagination || {};
    if (!pg.has_more || !pg.next_cursor) break;
    cursor = pg.next_cursor;
  }
  return points.sort((a, b) => a.t - b.t);
}
// Trades for a resolved market from the backtest's own listing (no Gamma lookup needed).
export function closedTrades(id, { sinceMs, untilMs, maxPages = 5 } = {}) {
  const m = dataCache.closed.get(String(id));
  if (!m) return Promise.reject(new HttpError(404, 'Unknown closed market'));
  return fetchTrades(m, String(id), { sinceMs, untilMs, maxPages, run: research });
}

// Trades of a resolved market at or above a dollar size (the Intelligence Radar's historical replays).
// The market feed of /v2/trades ignores start/end and pages back from the newest trade, so filtering by
// size (filter_type=CASH, filter_amount) is what lets a replay reach the days before a busy market's event.
export function closedTradesLarge(id, { sinceMs, untilMs, minUsd = 250, maxPages = 20 } = {}) {
  const m = dataCache.closed.get(String(id));
  if (!m) return Promise.reject(new HttpError(404, 'Unknown closed market'));
  return fetchTrades(m, String(id), { sinceMs, untilMs, maxPages, run: research, extra: { filter_type: 'CASH', filter_amount: minUsd } });
}
// Resolved markets matching a text query (Gamma /public-search, closed markets kept), registered so their
// trades and price history can be read. For the Radar's historical cases.
export async function searchClosed(q, { limit = 10 } = {}) {
  const data = await getJSON(GAMMA, '/public-search', { q, keep_closed_markets: 1, events_status: 'closed', limit_per_type: limit, search_profiles: 'false', search_tags: 'false' }, research);
  const out = [];
  for (const ev of (data && data.events) || []) {
    for (const mk of ev.markets || []) {
      if (!(mk.conditionId || mk.condition_id)) continue;
      dataCache.closed.set(String(mk.id), { closed: true, conditionId: mk.conditionId || mk.condition_id, version: mk.version, positionIds: mk.positionIds, clobTokenIds: mk.clobTokenIds });
      out.push({ id: String(mk.id), conditionId: mk.conditionId || mk.condition_id, question: mk.question || mk.groupItemTitle || ev.title || '', eventTitle: ev.title || '', closed: !!mk.closed, outcome: outcomeOf(mk),
        closes: ts(mk.closedTime || mk.endDate || mk.endDateIso), volume: num(mk.volumeNum ?? mk.volume) });
    }
  }
  while (dataCache.closed.size > 2000) dataCache.closed.delete(dataCache.closed.keys().next().value);
  return out;
}

// Which open Banthom market a condition id belongs to (for linking wallet activity).
export function marketForCondition(cid) {
  return conditionIndex.get(cid) || null;
}
const conditionIndex = new Map();
export function noteCondition(cid, id) { if (cid && id) { conditionIndex.set(cid, id); if (conditionIndex.size > 20000) conditionIndex.delete(conditionIndex.keys().next().value); } }
