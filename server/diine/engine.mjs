// DIINE engine: chooses which markets to scan, fetches their trades, price history, order book and
// state from the venues' public APIs, classifies them with server/diine/detect.mjs (model 0.2), checks
// related pricing with server/diine/opportunity.mjs, keeps a record of findings (saved to disk) that later
// measures how they turned out, and runs a daily backtest over resolved markets
// (server/diine/backtest.mjs). The legacy model (server/diine/model.mjs, 0.1) still runs on the same data
// so the two can be compared.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as M from './model.mjs';
import * as D from './detect.mjs';
import * as O from './opportunity.mjs';
import { validationReport, summarize, gradeRecords } from './validate.mjs';
import { createBacktest } from './backtest.mjs';
import { createCalibration, valueOf, fairFor, costToBuy } from './calibrate.mjs';
import { coverage, NEWS, newsHealth } from './news.mjs';
import { createBookStream } from './polyws.mjs';
import { briefFor } from './brief.mjs';
import { openStore } from './store.mjs';
import { entropyBits, logit, round } from './stats.mjs';
import { leagueOf, seriesOf } from '../sports/contracts.mjs';

const env = process.env;
const int = (v, d, lo, hi) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dataDir = path.dirname(env.REVIEWS_FILE || path.join(process.cwd(), 'data', 'reviews.json'));
export const CONFIG = {
  enabled: env.DIINE_ENABLED !== 'false',
  scanSeconds: int(env.DIINE_SCAN_SECONDS, 600, 120, 7200),
  perCycle: { kalshi: int(env.DIINE_SCAN_KALSHI, 30, 0, 300), polymarket: int(env.DIINE_SCAN_POLYMARKET, 60, 0, 500) },
  walletsPerCycle: int(env.DIINE_WALLETS_PER_CYCLE, 40, 0, 400),
  pairHistoriesPerCycle: int(env.DIINE_PAIR_HISTORIES_PER_CYCLE, 15, 0, 200),
  minUsd24: int(env.DIINE_MIN_USD24, 1000, 0, 1e9),
  pairsPerCycle: int(env.DIINE_PAIRS_PER_CYCLE, 25, 0, 200),
  basketsPerCycle: int(env.DIINE_BASKETS_PER_CYCLE, 8, 0, 100),
  resolutionsPerCycle: int(env.DIINE_RESOLUTIONS_PER_CYCLE, 12, 0, 200),
  file: env.DIINE_FILE || path.join(dataDir, 'diine.json'),
  backtestFile: env.DIINE_BACKTEST_FILE || path.join(path.dirname(env.DIINE_FILE || path.join(dataDir, 'diine.json')), 'diine-backtest.json'),
  backtest: { enabled: env.DIINE_BACKTEST !== 'false', hours: int(env.DIINE_BACKTEST_HOURS, 24, 1, 24 * 14), perVenue: int(env.DIINE_BACKTEST_MARKETS, 30, 1, 200), firstDelayMs: int(env.DIINE_BACKTEST_FIRST_MINUTES, 20, 0, 24 * 60) * 60e3 },
  firstScanDelayMs: int(env.DIINE_FIRST_SCAN_SECONDS, 240, 0, 3600) * 1000,
  newsPerCycle: NEWS.enabled ? int(env.DIINE_NEWS_PER_CYCLE, 12, 0, 100) : 0,
  maxScanned: int(env.DIINE_MAX_SCANNED, 3500, 500, 50000),
  storeFile: env.DIINE_STORE_FILE || path.join(path.dirname(env.DIINE_FILE || path.join(dataDir, 'diine.json')), 'diine.sqlite'),
  calibration: { enabled: env.DIINE_CALIBRATION !== 'false', hours: int(env.DIINE_CALIBRATION_HOURS, 24, 1, 24 * 14), perVenue: int(env.DIINE_CALIBRATION_MARKETS, 120, 10, 1000), firstDelayMs: int(env.DIINE_CALIBRATION_FIRST_MINUTES, 8, 0, 24 * 60) * 60e3 },
  value: { minUsd24: int(env.DIINE_VALUE_MIN_USD24, 5000, 0, 1e9), perCycle: int(env.DIINE_VALUE_PER_CYCLE, 15, 0, 200) },
  liveBooks: env.DIINE_POLY_WS !== 'false',
};
// Markets with less than this much uncertainty both now and a day ago (about 99¢ / 1¢) were decided
// earlier and are left out before any data is fetched.
const SETTLED_BITS = 0.08;

let H = null; // hub
let V = null; // venue modules { kalshi: { mod, enabled }, polymarket: … }
let matcher = null;
let backtest = null;
let calibration = null;
let books = null; // live Polymarket order books

const state = {
  startedAt: Date.now(),
  cycle: 0,
  running: false,
  lastScanAt: null,
  lastScanMs: null,
  lastOpportunityAt: null,
  scanned: new Map(), // id -> compact result (both models)
  analyses: new Map(), // id -> full analysis (LRU, for market pages)
  findings: [], // model 0.2 detections: { id, marketId, venue, t, pattern, dir, mid, priority, …, follow, resolution }
  controls: [], // ordinary markets, following their largest position (same shape)
  legacy: [], // model 0.1 detections, kept and still recorded for comparison
  opportunities: new Map(),
  pricing: new Map(), // marketId -> latest hedged-pricing check
  mismatched: [], // suggested pairs that look like opposite outcomes
  sportsExcluded: [], // sports pairs left to the sports engine
  excluded: {}, // venue -> reason -> count, from the last candidate selection
  population: {}, // sorted samples from recent scans, for ranking market quality
  sources: {},
  saveError: null,
  lastErrors: [],
  budget: { wallets: 0, pairHistories: 0, news: 0 },
  oppSeen: new Map(), // opportunity id -> { firstSeen, lastSeen, checks, kind, class }
  oppHistory: [], // finished opportunities: { kind, class, minutes, endedAt }
  inputs: new Map(), // opportunity id -> what it was evaluated from (for live re-evaluation)
  clients: new Set(), // server-sent event streams
  store: null,
};

function noteSource(name, err) {
  const s = state.sources[name] || (state.sources[name] = { ok: 0, errors: 0, lastOkAt: null, lastError: null });
  if (err) { s.errors++; s.lastError = { message: String(err.message || err).slice(0, 240), at: Date.now() }; } else { s.ok++; s.lastOkAt = Date.now(); }
}
async function tracked(name, p) {
  try { const v = await p; noteSource(name); return v; } catch (err) { noteSource(name, err); throw err; }
}

// ---------------------------------------------------------------- Persistence
function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG.file, 'utf8'));
    const cutoff = Date.now() - 30 * DAY;
    // Files written by model 0.1 keep their detections under "detections": those are the legacy record.
    state.legacy = (raw.legacy || (raw.model === '0.1.0' ? raw.detections : []) || []).filter((d) => d && d.t >= cutoff);
    state.findings = (raw.findings || []).filter((d) => d && d.t >= cutoff);
    state.controls = (raw.controls2 || []).filter((d) => d && d.t >= cutoff);
    for (const a of raw.assessments || []) if (a && a.id && a.model === D.MODEL_VERSION && a.scannedAt >= Date.now() - 2 * DAY) state.scanned.set(a.id, a);
    state.oppHistory = Array.isArray(raw.oppHistory) ? raw.oppHistory.filter((h) => h && h.endedAt >= Date.now() - 30 * DAY) : [];
    // Opportunities seen before a restart count as continuing only if the restart was within two cycles.
    if (Array.isArray(raw.oppSeen) && raw.savedAt && Date.now() - raw.savedAt < 2 * CONFIG.scanSeconds * 1000) for (const [k, v] of raw.oppSeen) state.oppSeen.set(k, v);
    console.log(`[diine] loaded ${state.findings.length} findings, ${state.controls.length} control observations, ${state.legacy.length} legacy detections, ${state.scanned.size} recent results from ${CONFIG.file}`);
    logValidation('on file');
  } catch (err) {
    if (err.code === 'ENOENT') console.log(`[diine] no saved history yet (${CONFIG.file})`);
    else console.warn(`[diine] could not read ${CONFIG.file}: ${err.message}`);
  }
}
let saving = Promise.resolve();
function save() {
  const body = JSON.stringify({
    model: D.MODEL_VERSION, savedAt: Date.now(),
    assessments: [...state.scanned.values()].filter((a) => a.cls === 'suspicious' || a.cls === 'public-info' || a.pattern === 'explained'),
    findings: state.findings.slice(-3000), controls2: state.controls.slice(-3000), legacy: state.legacy.slice(-5000),
    oppHistory: state.oppHistory.slice(-3000), oppSeen: [...state.oppSeen.entries()],
  });
  saving = saving.then(async () => {
    await fs.promises.mkdir(path.dirname(CONFIG.file), { recursive: true });
    await fs.promises.writeFile(`${CONFIG.file}.tmp`, body);
    await fs.promises.rename(`${CONFIG.file}.tmp`, CONFIG.file);
    state.saveError = null;
  }).catch((err) => { state.saveError = String(err.message); console.warn(`[diine] save failed: ${err.message}`); });
  return saving;
}

// ---------------------------------------------------------------- Calibration population
// Sorted samples of liquidity, spread, volume and participation from the last two days of scans, so market
// quality is ranked against the markets DIINE actually sees rather than fixed cut-offs.
function rebuildPopulation() {
  const pick = (f) => [...state.scanned.values()].map(f).filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  state.population = {
    depth: pick((a) => a.depthUsd), spread: pick((a) => a.spread), usd24: pick((a) => a.usd24),
    traders: pick((a) => (a.venue === 'polymarket' ? a.traders : null)), trades: pick((a) => (a.venue === 'kalshi' ? a.trades7d : null)),
  };
}

// ---------------------------------------------------------------- Candidate selection
const priority = new Map(); // id -> requestedAt (market pages opened, markets linked to findings)
export const prioritize = (id) => { priority.set(id, Date.now()); if (priority.size > 500) priority.delete(priority.keys().next().value); };

// Every open market is screened from the snapshot (no requests): too little volume, no quote, stale data,
// trading halted or resolving, or decided long ago (≥99¢ now and a day ago) are left out and counted.
// The rest are ranked by uncertainty-weighted volume and recent movement, and the budget is filled from:
// markets people opened, the largest moves in log-odds, unusual turnover, markets closing within two
// days, then a rotation through the rest. No category takes more than 40%.
function candidates(venue, budget) {
  const excluded = { insignificant: 0, unpriced: 0, stale: 0, halted: 0, settledInPrice: 0 };
  state.excluded[venue] = excluded;
  if (!budget) return [];
  const s = H.snapshotOf(venue);
  const now = Date.now();
  const recentMs = ((V[venue].mod.clientConfig().recentSeconds) || 480) * 1000;
  const rows = [];
  for (const m of s.markets.values()) {
    const usd = H.usd24(venue, m);
    if (usd == null || usd < CONFIG.minUsd24) { excluded.insignificant++; continue; }
    if (m.halt) { excluded.halted++; continue; }
    if (m.observedAt && now - m.observedAt > recentMs) { excluded.stale++; continue; }
    const mid = m.mid ?? m.last;
    if (mid == null) { excluded.unpriced++; continue; }
    const prev = m.ch24 != null ? Math.min(99.9, Math.max(0.1, mid - m.ch24)) : mid;
    const bits = Math.max(entropyBits(mid), entropyBits(prev));
    if (bits < SETTLED_BITS) { excluded.settledInPrice++; continue; }
    const e = s.events.get(m.event);
    const turnover = venue === 'kalshi' ? (m.oi > 0 ? m.vol24 / m.oi : null) : (m.liq > 0 ? usd / m.liq : null);
    rows.push({ id: `${venue}:${m.ticker}`, ticker: m.ticker, usd, info: usd * bits, move: Math.abs(logit(mid) - logit(prev)), turnover, closes: m.closes, cat: H.categoryOf(e) });
  }
  const recentlyScanned = (id, ms) => { const a = state.scanned.get(id); return a && now - a.scannedAt < ms; };
  const picked = new Map();
  const perCat = new Map();
  const capCat = Math.max(3, Math.ceil(budget * 0.4));
  const take = (list, n, reason, freshMs = 20 * 60e3) => {
    let added = 0;
    for (const r of list) {
      if (picked.size >= budget || added >= n) break;
      if (picked.has(r.id) || recentlyScanned(r.id, freshMs)) continue;
      if ((perCat.get(r.cat) || 0) >= capCat && reason !== 'requested') continue;
      picked.set(r.id, { ...r, reason });
      perCat.set(r.cat, (perCat.get(r.cat) || 0) + 1);
      added++;
    }
  };
  const byId = new Map(rows.map((r) => [r.id, r]));
  const lw = (r) => Math.log10(1 + r.info);
  take([...priority.entries()].filter(([id, t]) => id.startsWith(`${venue}:`) && now - t < 2 * HOUR).map(([id]) => byId.get(id)).filter(Boolean), Math.ceil(budget * 0.2), 'requested', 10 * 60e3);
  take([...rows].filter((r) => r.move > 0).sort((a, b) => b.move * lw(b) - a.move * lw(a)), Math.ceil(budget * 0.35), 'mover');
  const turnovers = rows.map((r) => r.turnover).filter((x) => x != null).sort((a, b) => a - b);
  const medTurn = turnovers.length ? turnovers[turnovers.length >> 1] : null;
  if (medTurn) take([...rows].filter((r) => r.turnover != null).sort((a, b) => (b.turnover / medTurn) * lw(b) - (a.turnover / medTurn) * lw(a)), Math.ceil(budget * 0.15), 'turnover');
  take([...rows].filter((r) => r.closes && r.closes - now > 0 && r.closes - now < 2 * DAY).sort((a, b) => b.info - a.info), Math.ceil(budget * 0.1), 'closing');
  take([...rows].sort((a, b) => ((state.scanned.get(a.id) || {}).scannedAt || 0) - ((state.scanned.get(b.id) || {}).scannedAt || 0) || b.info - a.info), budget, 'rotation', 60 * 60e3);
  return [...picked.values()];
}

// ---------------------------------------------------------------- One market
const toPoints = (venue, h) => (h ? h.points.map((p) => ({ t: p.t, v: venue === 'kalshi' ? (p.bid != null && p.ask != null ? (p.bid + p.ask) / 2 : null) : p.mid })) : null);
const venueName = (v) => (v === 'kalshi' ? 'Kalshi' : 'Polymarket');

async function walletInfo(mod, wallet, t0, cid) {
  const base = await tracked('polymarket-wallets', mod.walletBase(wallet, { research: true }));
  const prev = await mod.walletPrevActivity(wallet, t0 - 60e3, { research: true }).catch(() => null);
  const record = mod.walletRecord ? await tracked('polymarket-wallet-record', mod.walletRecord(wallet, t0 - 60e3, { research: true })).catch(() => null) : null;
  const focus = base.recentTradeUsd > 0 && cid ? (base.byCondition[cid] || 0) / base.recentTradeUsd : null;
  const other = (base.topTrades || []).find(([c]) => c !== cid);
  return { firstSeen: base.firstSeen, prevActivity: prev, marketsTraded: base.marketsTraded, focusShare: focus, allTimePnl: base.allTimePnl, largestOtherUsd: other ? other[1] : null, known: base.known, record };
}

// Stage 2 news check: candidate findings and large repricings only (GDELT's one-request-per-5-seconds limit).
const wantsNews = (r) => !!r && (((r.dims.anomaly || 0) >= 30 && (r.pick === 'retro' || r.pick === 'live')) || r.cls === 'suspicious' || (r.retro && r.retro.repricing && r.retro.repricing.strength >= 0.5));
async function newsFor(row, result, now) {
  const from = Math.min(result.focusTimes ? result.focusTimes.from : now, result.retro && result.retro.repricing ? result.retro.repricing.a : now) - NEWS.lookbackHours * HOUR;
  try { return await tracked('news', coverage(row, { from: Math.max(from, now - 80 * DAY), to: now })); } catch (err) { return { error: String(err.message).slice(0, 120) }; }
}

// Fetches one market's data and classifies it. Stage 2 (wallet profiles, the paired market's prices) runs
// only when stage 1 finds positioning worth checking, so the request budget goes where it matters.
export async function analyze(venue, ticker, { research = true, walletBudget = 3, pairBudget = 1, newsBudget = 0 } = {}) {
  const mod = V[venue].mod;
  const now = Date.now();
  const id = `${venue}:${ticker}`;
  const sources = [];
  const src = (label, url, at) => { sources.push({ n: sources.length + 1, label, url, fetchedAt: at || Date.now() }); return sources.length; };
  const errors = [];
  const docs = venue === 'kalshi' ? 'https://docs.kalshi.com' : 'https://docs.polymarket.com';
  const [tr, hist, book, meta] = await Promise.all([
    tracked(`${venue}-trades`, mod.trades(ticker, { sinceMs: now - 7 * DAY, research })).catch((e) => { errors.push(`Trades: ${e.message}`); return null; }),
    tracked(`${venue}-history`, mod.history(ticker, '1W', { research })).catch((e) => { errors.push(`Price history: ${e.message}`); return null; }),
    tracked(`${venue}-book`, mod.orderbook(ticker, { research, depth: 20 })).catch((e) => { errors.push(`Order book: ${e.message}`); return null; }),
    tracked(`${venue}-state`, mod.marketMeta(ticker)).catch(() => null),
  ]);
  const row = H.rowById(id);
  const trades = tr ? tr.trades : null;
  const points = toPoints(venue, hist);
  if (tr) src(venue === 'kalshi' ? 'Kalshi public trades (GET /markets/trades)' : 'Polymarket Data API v2 trades (GET /v2/trades)', docs, tr.observedAt);
  if (hist) src(venue === 'kalshi' ? 'Kalshi hourly candlesticks, 7 days' : 'Polymarket Data API v2 price history, hourly, 7 days', docs, hist.observedAt);
  if (book) src(venue === 'kalshi' ? 'Kalshi order book (GET /markets/{ticker}/orderbook)' : 'Polymarket CLOB order book (GET /book)', docs, book.observedAt);
  if (meta) src(venue === 'kalshi' ? 'Kalshi market status and schedule (GET /markets/{ticker})' : 'Polymarket Gamma market status (GET /markets/{id})', docs, now);
  const metaIn = meta ? { ...meta, status: venue === 'kalshi' ? meta.status : null } : {};
  const pairInfo = H.pairForMarket(id);
  const pair = pairInfo ? { status: pairInfo.status, venueName: venueName(pairInfo.other.venue), row: pairInfo.other, id: pairInfo.other.id } : null;
  const input = { venue, now, trades, truncated: tr ? tr.truncated : false, points, book, row, meta: metaIn, wallets: new Map(), pair, population: state.population, category: row ? row.category : null, errors };
  let result = D.analyzeMarket(input);
  // Stage 2
  let walletsUsed = 0;
  let pairUsed = 0;
  if (venue === 'polymarket' && walletBudget > 0 && result.needs.wallets.length) {
    for (const w of result.needs.wallets.slice(0, walletBudget)) {
      try { input.wallets.set(w.wallet, await walletInfo(mod, w.wallet, w.t0, tr && tr.conditionId)); } catch (err) { input.wallets.set(w.wallet, { error: err.message }); }
      walletsUsed++;
    }
    if (walletsUsed) src('Polymarket Data API v2 wallet activity and profile stats (GET /v2/activity, /v2/user-stats)', docs, Date.now());
  }
  if (pair && result.needs.pair && pairBudget > 0) {
    const ov = pairInfo.other.venue;
    const oh = await tracked(`${ov}-history`, V[ov].mod.history(pairInfo.other.ticker, '1W', { research })).catch(() => null);
    pairUsed = 1;
    if (oh) { input.pair = { ...pair, pts: toPoints(ov, oh) }; src(`${venueName(ov)} price history of the matching market, hourly, 7 days`, ov === 'kalshi' ? 'https://docs.kalshi.com' : 'https://docs.polymarket.com', oh.observedAt); }
  }
  let newsUsed = 0;
  if (newsBudget > 0 && row && wantsNews(result)) {
    input.news = await newsFor(row, result, now);
    newsUsed = 1;
    if (input.news && !input.news.error) src(`News coverage matching “${(input.news.terms || []).join(', ')}” (${NEWS.source})`, NEWS.docs, input.news.fetchedAt);
  }
  if (walletsUsed || pairUsed || newsUsed) result = D.analyzeMarket(input);
  const legacy = M.assess({ venue, now, trades, truncated: tr ? tr.truncated : false, candles: venue === 'kalshi' && hist ? hist.points.map((p) => ({ t: p.t, vol: p.vol })) : null, points, book, closes: (meta && meta.closes) || (row && row.closes) || null, wallets: new Map() });
  if (legacy.large && legacy.large.length > 50) legacy.large = legacy.large.slice(0, 50);
  return {
    id, venue, ticker, now, row, meta, result, legacy, points, book, walletsUsed, pairUsed, newsUsed, sources, errors,
    pairPts: input.pair && input.pair.pts ? input.pair.pts : null, pair,
    digest: digestTrades(venue, trades || [], result, input.wallets, now), truncated: tr ? tr.truncated : null, conditionId: tr && tr.conditionId,
  };
}

function digestTrades(venue, trades, result, wallets, now) {
  const orders = D.toOrders(trades, venue);
  const flagged = new Set();
  for (const ex of [result.retro, result.live]) if (ex && ex.units) for (const u of ex.units.slice(0, 3)) for (const f of u.fills || []) flagged.add(`${f.t}|${f.tx}`);
  const byDay = new Map();
  for (const t of trades) { const d = Math.floor(t.t / DAY) * DAY; byDay.set(d, (byDay.get(d) || 0) + t.usd); }
  const daily = [];
  for (let i = 6; i >= 0; i--) { const d = Math.floor((now - i * DAY) / DAY) * DAY; daily.push({ t: d, usd: round(byDay.get(d) || 0) }); }
  const view = (o) => ({ id: o.id, t: o.t, dir: o.dir, price: round(o.vwap, 2), shares: round(o.shares, 2), usd: round(o.usd, 2), gain: round(o.gain, 2), wallet: o.wallet, tx: o.tx, prints: o.prints, block: o.block, flagged: flagged.has(`${o.t}|${o.tx}`) });
  const largest = [...orders].sort((x, y) => y.gain - x.gain).slice(0, 15).map(view);
  const recent = orders.slice(-40).reverse().map(view);
  const walletRows = [];
  const walletSet = new Set();
  if (venue === 'polymarket') {
    const by = new Map();
    for (const o of orders) {
      if (!o.wallet) continue;
      walletSet.add(o.wallet);
      if (o.t <= now - DAY) continue;
      const w = by.get(o.wallet) || { address: o.wallet, usd24: 0, trades24: 0, yesUsd: 0, noUsd: 0, gain24: 0 };
      w.usd24 += o.usd; w.trades24++; w.gain24 += o.gain; if (o.dir > 0) w.yesUsd += o.usd; else w.noUsd += o.usd;
      by.set(o.wallet, w);
    }
    for (const w of [...by.values()].sort((x, y) => y.gain24 - x.gain24).slice(0, 12)) {
      const info = wallets.get(w.address);
      walletRows.push({ ...w, usd24: round(w.usd24), yesUsd: round(w.yesUsd), noUsd: round(w.noUsd), gain24: round(w.gain24), profile: info && !info.error ? { ...D.walletAtypicality(info, { t0: now, usd: w.usd24 }), allTimePnl: info.allTimePnl } : null });
    }
  }
  return { count7d: trades.length, orders7d: orders.length, recent, largest, daily, walletRows, walletSet };
}

function marketUrl(venue, ticker, meta = null) {
  const s = H.snapshotOf(venue);
  const m = s.markets.get(ticker);
  const e = m ? s.events.get(m.event) : null;
  if (venue === 'kalshi') { const series = (e && e.series) || (meta && meta.series); return series ? `https://kalshi.com/markets/${encodeURIComponent(String(series).toLowerCase())}` : 'https://kalshi.com'; }
  const slug = (e && e.slug) || (meta && meta.slug);
  return slug ? `https://polymarket.com/event/${encodeURIComponent(slug)}` : 'https://polymarket.com';
}
const venueUrl = (an) => marketUrl(an.venue, an.ticker, an.meta);

// The calibration model's fair value for a market at its current price, when the out-of-sample test
// passed for its venue; otherwise null (with the reason on the Model page).
// Sports markets are read only by the sports engine (server/sports): the venue calibration, outcome sets and
// cross-venue pairs know nothing about teams, spreads, ties or overtime.
const SPORTS_NOTE = 'Sports market: evaluated only by DIINE’s sports engine, which reads each contract’s team, line, period and overtime rules.';
const sportsRow = (r) => !!r && ((r.venue === 'kalshi' && !!leagueOf(seriesOf(r.event))) || /^sports$/i.test(r.category || ''));
const sportsEvent = (venue, e) => !!e && ((venue === 'kalshi' && !!leagueOf(e.series || seriesOf(e.ticker))) || /^sports$/i.test(e.category || '') || /^sports$/i.test((H.categoryOf && H.categoryOf(e)) || ''));
function fairOf(venue, row, now = Date.now()) {
  if (sportsRow({ ...row, venue: row && (row.venue || venue) })) return { outOfDomain: true, sports: true, note: SPORTS_NOTE };
  const model = calibration && calibration.model(venue);
  if (!model || !row || row.mid == null || !row.closes) return null;
  const hours = (row.closes - now) / HOUR;
  const f = fairFor(model, { pCents: row.mid, hours });
  if (!f) return null;
  if (f.outOfDomain) return { outOfDomain: true, note: 'Outside the prices and times to close the calibration was fitted on.' };
  return { ...f, markets: model.markets, fittedAt: model.fittedAt };
}

function compactOf(an) {
  const a = an.result;
  const r = an.row || {};
  const q = a.parts && a.parts.quality ? a.parts.quality : [];
  const raw = D.qualityOf({ row: an.row, book: an.book, orders: [], venue: an.venue, population: null }).raw;
  const c = {
    id: an.id, venue: an.venue, ticker: an.ticker, scannedAt: an.now, model: D.MODEL_VERSION,
    label: r.label || an.ticker, eventTitle: r.eventTitle || '', event: r.event || null, multi: !!r.multi, category: r.category || 'Other',
    mid: r.mid ?? a.prices.now, bid: r.bid ?? null, ask: r.ask ?? null, ch24: r.ch24 ?? null, vol24: r.vol24 ?? null, volUnit: r.volUnit || null, usd24: r.usd24 ?? null, closes: r.closes ?? (an.meta && an.meta.closes) ?? null,
    url: venueUrl(an), names: a.names,
    cls: a.cls, classLabel: a.classLabel, pattern: a.pattern, patternLabel: a.patternLabel, direction: a.direction, side: a.side, headline: a.headline,
    dims: a.dims, state: a.state.state,
    depthUsd: raw.depth, spread: raw.spread, traders: an.venue === 'polymarket' ? an.digest.walletSet.size : null, trades7d: an.digest.count7d,
    qualityParts: q.length,
    legacy: { score: an.legacy.score, signal: M.isSignal(an.legacy), types: an.legacy.types, confidence: an.legacy.confidence },
    fair: fairOf(an.venue, an.row, an.now),
    detectedAt: null, priceAtDetection: null,
  };
  if (a.cls === 'suspicious' || a.cls === 'public-info' || a.pattern === 'explained' || a.pattern === 'unconfirmed') c.card = cardOf(an);
  return c;
}

function cardOf(an) {
  const a = an.result;
  const ex = a.pick === 'retro' ? a.retro : a.pick === 'live' ? a.live : null;
  const spark = (an.points || []).filter((p) => p.v != null && p.t >= an.now - 3 * DAY).map((p) => ({ t: p.t, v: round(p.v, 2) }));
  return {
    summary: a.summary, risks: a.risks.slice(0, 6), prices: a.prices, repricing: ex ? ex.repricing : null, focus: ex ? ex.focus : null,
    top: ex && ex.top ? ex.top : null,
    evidence: ex ? Object.values(ex.lines).filter((l) => l.available && (l.strength || 0) >= 0.3).map((l) => ({ key: l.key, label: l.label, strength: l.strength, text: l.text })) : [],
    checks: ex ? Object.values(ex.fp).map((f) => ({ key: f.key, label: f.label, available: f.available, strength: f.strength, text: f.text })) : [],
    publicSignals: a.publicSignals, spark,
    news: a.news && !a.news.error && a.news.query ? { terms: a.news.terms, count: a.news.count, articles: (a.news.articles || []).slice(-3) } : null,
  };
}

function remember(an) {
  state.analyses.delete(an.id);
  state.analyses.set(an.id, an);
  while (state.analyses.size > 60) state.analyses.delete(state.analyses.keys().next().value);
}

// ---------------------------------------------------------------- Detection records (validation)
// A finding is recorded the first time a market is classed suspicious; the same market and pattern within
// 24 hours is the same episode. Ordinary markets are sampled (10%) as the control, following their largest
// recent position. The legacy model's detections keep its own rule (score 40+, re-flag after 6 hours).
function record(c, prev, an) {
  const flaggedPrice = c.mid == null || !c.direction ? null : c.direction > 0 ? c.mid : 100 - c.mid;
  if (c.cls === 'suspicious') {
    if (prev && prev.cls === 'suspicious' && prev.pattern === c.pattern && prev.detectedAt) { c.detectedAt = prev.detectedAt; c.priceAtDetection = prev.priceAtDetection; }
    else {
      const last = [...state.findings].reverse().find((d) => d.marketId === c.id && d.pattern === c.pattern);
      if (last && c.scannedAt - last.t <= DAY) { c.detectedAt = last.t; c.priceAtDetection = last.mid; }
      else {
        c.detectedAt = c.scannedAt;
        c.priceAtDetection = c.mid;
        const top = c.card && c.card.top;
        state.findings.push({
          id: `${c.id}@${c.scannedAt}`, marketId: c.id, venue: c.venue, t: c.scannedAt, model: D.MODEL_VERSION, pattern: c.pattern, dir: c.direction, mid: c.mid, flaggedPrice,
          vwap: top ? top.vwap : null, closes: c.closes, priority: c.dims.priority, anomaly: c.dims.anomaly, fpRisk: c.dims.fpRisk, confidence: c.dims.confidence, reliability: c.dims.reliability,
          follow: {}, resolution: null,
        });
        console.log(`[diine] finding: ${c.id} ${c.pattern} priority ${c.dims.priority} · ${c.headline}`);
      }
    }
  } else if (c.cls === 'ordinary' && c.pattern === 'none' && c.direction && c.mid != null && Math.random() < 0.1) {
    state.controls.push({ id: `${c.id}@${c.scannedAt}`, marketId: c.id, venue: c.venue, t: c.scannedAt, model: D.MODEL_VERSION, pattern: 'control', dir: c.direction, mid: c.mid, flaggedPrice, closes: c.closes, priority: 0, follow: {}, resolution: null });
  }
  // Legacy model 0.1, unchanged rules.
  if (c.legacy.signal) {
    const last = [...state.legacy].reverse().find((d) => d.marketId === c.id);
    if (!(prev && prev.legacy && prev.legacy.signal) && !(last && c.scannedAt - last.t <= 6 * HOUR)) {
      state.legacy.push({ id: `${c.id}@${c.scannedAt}`, marketId: c.id, t: c.scannedAt, score: c.legacy.score, confidence: c.legacy.confidence, types: c.legacy.types, mid: c.mid, dir: legacyDir(an), follow: {} });
    }
  }
}
function legacyDir(an) {
  const usd = (an.legacy.large || []).reduce((s, t) => s + t.dir * t.usd, 0);
  if (usd) return Math.sign(usd);
  const flow = an.legacy.factors.find((f) => f.key === 'directionalFlow');
  return flow && flow.value ? Math.sign(flow.value) : 0;
}

// One line of validation figures for the logs (at start-up and hourly).
function logValidation(when) {
  const f = (s) => `n=${s.n} late=${s.late.share ?? '-'} extreme=${s.extremeShare ?? '-'} move24=${s.h24.mean ?? '-'}pp (n=${s.h24.n}) won=${s.resolved.agree ?? '-'} (n=${s.resolved.n}) edge=${s.edge.mean ?? '-'}¢`;
  console.log(`[diine] validation (${when}): model ${D.MODEL_VERSION} ${f(summarize(state.findings))} · control ${f(summarize(state.controls))} · model 0.1 ${f(summarize(state.legacy))}`);
}

// Fills in later prices (1, 6, 24, 72 hours after detection) from Banthom's snapshot.
function followUp() {
  const now = Date.now();
  for (const list of [state.findings, state.controls, state.legacy]) {
    for (const d of list) {
      if (d.mid == null) continue;
      for (const [k, h] of [['h1', 1], ['h6', 6], ['h24', 24], ['h72', 72]]) {
        if (d.follow[k] !== undefined || now - d.t < h * HOUR) continue;
        if (now - d.t > (h + 6) * HOUR) { d.follow[k] = null; continue; } // too late to measure fairly
        const r = H.rowById(d.marketId);
        d.follow[k] = r && r.mid != null ? round(r.mid - d.mid, 2) : null;
      }
    }
  }
}

// Asks the venue how finished markets resolved (a few per cycle; retried for up to 14 days after close).
async function checkResolutions() {
  const now = Date.now();
  const due = [...state.findings, ...state.controls].filter((d) => !d.resolution && d.closes && d.closes < now - HOUR && now - d.closes < 14 * DAY && (!d.checkedAt || now - d.checkedAt > 6 * HOUR))
    .sort((a, b) => (a.checkedAt || 0) - (b.checkedAt || 0)).slice(0, CONFIG.resolutionsPerCycle);
  for (const d of due) {
    const [venue, ...rest] = d.marketId.split(':');
    if (!V[venue] || !V[venue].enabled) continue;
    d.checkedAt = now;
    try {
      const r = await tracked(`${venue}-results`, V[venue].mod.resolutionOf(rest.join(':')));
      if (r.outcome) d.resolution = { outcome: r.outcome, at: r.at || now };
    } catch { /* retried next time */ }
  }
}

export function validation() {
  const all = [...state.findings, ...state.controls];
  const since = all.length ? Math.min(...all.map((d) => d.t)) : Date.now();
  return { ...validationReport({ findings: state.findings, controls: state.controls, legacy: state.legacy, since }), model: D.MODEL_VERSION, findingsOnFile: state.findings.length, controlsOnFile: state.controls.length, legacyOnFile: state.legacy.length };
}

// ---------------------------------------------------------------- Opportunities
const oppId = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 14);
const marketsOf = (rows) => rows.filter(Boolean).map((r) => ({ id: r.id, venue: r.venue, ticker: r.ticker, label: r.label, eventTitle: r.eventTitle, multi: r.multi, bid: r.bid, ask: r.ask, mid: r.mid, closes: r.closes, category: r.category, url: marketUrl(r.venue, r.ticker) }));

async function feeOf(venue, ticker) {
  try { return await V[venue].mod.feeInfo(ticker); } catch { return venue === 'kalshi' ? { type: 'quadratic', multiplier: 1, estimated: true } : { rate: 0.05, exponent: 1, enabled: true, estimated: true }; }
}

function notePricing(ids, entry) { for (const id of ids) state.pricing.set(id, entry); }

// One pair's opportunity from its books (used by the cycle, and again when a live book changes).
function pairOpp(row, kb, pb, fees, now) {
  const ev = O.evaluatePair({ ...row, status: row.status }, { kalshi: kb, polymarket: pb }, fees, { now });
  const markets = marketsOf([row.k, row.p]);
  const text = O.describeOpportunity(ev, { kind: 'pair', markets });
  const id = oppId(`pair:${row.id}`);
  const base = { markets, venues: ['kalshi', 'polymarket'], pairId: row.id, pairStatus: row.status, title: row.k.multi ? `${row.k.eventTitle}: ${row.k.label}` : row.k.eventTitle, evaluatedAt: now };
  const o = ev.class ? { ...base, id, kind: 'pair', class: ev.class, classLabel: ev.classLabel, compatibility: ev.compatibility, priceDiffPp: ev.gapPp,
    netUsd: ev.netUsd, capitalUsd: ev.capitalUsd, returnPct: ev.returnPct, annualizedPct: ev.annualizedPct, beatsRiskFree: ev.beatsRiskFree, lockupDays: ev.lockupDays, sets: ev.best ? ev.best.sets : 0,
    maxLossUsd: ev.maxLossIfDifferentUsd, summary: text, risks: [...ev.reasons, ...O.RESTRICTIONS], detail: ev } : null;
  return { ev, o, id, text };
}

async function evaluatePairOpp(p) {
  const row = H.pairRowOf(p);
  if (!row) return [];
  const now = Date.now();
  if (sportsRow(row.k) || sportsRow(row.p)) {
    state.sportsExcluded.push({ pairId: row.id, markets: marketsOf([row.k, row.p]), reason: 'Polymarket’s sports contracts are not yet read by DIINE’s sports interpretation layer, and tie, overtime and settlement rules differ by venue.' });
    return [];
  }
  const polarity = O.pairPolarity(row);
  if (polarity.suspect && row.status !== 'verified') {
    state.mismatched.push({ pairId: row.id, markets: marketsOf([row.k, row.p]), reason: polarity.reason });
    notePricing([row.k.id, row.p.id], { at: now, kind: 'pair', text: `Not comparable: ${polarity.reason} The suggested pair needs review.`, mismatch: true });
    return [];
  }
  const lag = O.propagationLag(row);
  const [kb, pb] = await Promise.all([
    tracked('kalshi-book', V.kalshi.mod.orderbook(row.k.ticker, { research: true, depth: 20 })).catch(() => null),
    tracked('polymarket-book', V.polymarket.mod.orderbook(row.p.ticker, { research: true, depth: 20 })).catch(() => null),
  ]);
  const out = [];
  if (kb && pb) {
    const fees = { kalshi: await feeOf('kalshi', row.k.ticker), polymarket: await feeOf('polymarket', row.p.ticker) };
    const { o, ev, id, text } = pairOpp(row, kb, pb, fees, now);
    notePricing([row.k.id, row.p.id], { at: now, kind: 'pair', class: ev.class, netUsd: ev.netUsd, text, oppId: ev.class ? id : null, otherVenue: true });
    if (o) { out.push(o); state.inputs.set(id, { kind: 'pair', row, kb, pb, fees, poly: [row.p.ticker] }); }
  } else notePricing([row.k.id, row.p.id], { at: now, kind: 'pair', text: 'An order book could not be fetched, so no hedged price could be checked.' });
  if (lag && !(polarity.suspect)) {
    out.push({ markets: marketsOf([row.k, row.p]), venues: ['kalshi', 'polymarket'], pairId: row.id, pairStatus: row.status, title: row.k.multi ? `${row.k.eventTitle}: ${row.k.label}` : row.k.eventTitle, evaluatedAt: now,
      id: oppId(`lag:${row.id}`), kind: 'lag', class: 'mispricing', classLabel: O.CLASSES.mispricing, compatibility: row.status === 'verified' ? 'Verified by a reviewer as the same question' : 'Suggested from matching titles; not verified',
      priceDiffPp: row.gap, netUsd: null, capitalUsd: null, sets: 0, summary: O.describeOpportunity(lag, { kind: 'lag' }), risks: [...lag.reasons, 'Not a hedged trade: one leg only, so the full stake is at risk.'], detail: lag });
  }
  return out;
}

function basketOpp(venue, e, eventTicker, rows, bookMap, fee, now) {
  const ev = O.evaluateBasket(e, rows, bookMap, fee, { venue, now });
  const text = O.describeOpportunity(ev, { kind: 'basket' });
  const id = oppId(`basket:${venue}:${eventTicker}`);
  const o = ev.class ? { markets: marketsOf(rows), venues: [venue], eventId: `${venue}:${eventTicker}`, title: e.title, evaluatedAt: now, id, kind: 'basket', class: ev.class, classLabel: ev.classLabel, compatibility: ev.compatibility,
    priceDiffPp: ev.sumBidsCents != null && ev.sumBidsCents > 100 ? round(ev.sumBidsCents - 100, 2) : ev.sumAsksCents != null ? round(100 - ev.sumAsksCents, 2) : null,
    netUsd: ev.netUsd, capitalUsd: ev.capitalUsd, returnPct: ev.returnPct, annualizedPct: ev.annualizedPct, beatsRiskFree: ev.beatsRiskFree, lockupDays: ev.lockupDays, sets: ev.best ? ev.best.sets : 0,
    maxLossUsd: ev.maxLossIfDifferentUsd, summary: text, risks: [...ev.reasons, ...O.RESTRICTIONS.slice(venue === 'kalshi' ? 1 : 0, venue === 'kalshi' ? 2 : 1)], detail: ev } : null;
  return { ev, o, id, text };
}

async function evaluateBasketOpp(venue, eventTicker) {
  const s = H.snapshotOf(venue);
  const e = s.events.get(eventTicker);
  const tickers = s.byEvent.get(eventTicker) || [];
  if (!e || !e.exclusive || tickers.length < 2 || tickers.length > 12 || sportsEvent(venue, e)) return [];
  const rows = tickers.map((t) => H.rowById(`${venue}:${t}`)).filter(Boolean);
  if (rows.length !== tickers.length) return [];
  const bookMap = {};
  for (const r of rows) {
    const b = await tracked(`${venue}-book`, V[venue].mod.orderbook(r.ticker, { research: true, depth: 20 })).catch(() => null);
    if (!b) return [];
    bookMap[r.id] = b;
  }
  const fee = await feeOf(venue, rows[0].ticker);
  const now = Date.now();
  const { ev, o, id, text } = basketOpp(venue, e, eventTicker, rows, bookMap, fee, now);
  notePricing(rows.map((r) => r.id), { at: now, kind: 'basket', class: ev.class, netUsd: ev.netUsd, text, oppId: ev.class ? id : null });
  if (!o) return [];
  state.inputs.set(id, { kind: 'basket', venue, e, eventTicker, rows, books: bookMap, fee, poly: venue === 'polymarket' ? rows.map((r) => r.ticker) : [] });
  return [o];
}

// Screens exclusive events on top-of-book prices before fetching any order book.
function basketCandidates(venue, n) {
  if (!n) return [];
  const s = H.snapshotOf(venue);
  const out = [];
  for (const [et, tickers] of s.byEvent) {
    if (tickers.length < 2 || tickers.length > 12) continue;
    const e = s.events.get(et);
    if (!e || !e.exclusive || sportsEvent(venue, e)) continue;
    let bids = 0;
    let asks = 0;
    let ok = true;
    for (const t of tickers) {
      const m = s.markets.get(t);
      if (!m || m.bid == null || m.ask == null || m.halt) { ok = false; break; }
      bids += m.bid;
      asks += m.ask;
    }
    if (!ok) continue;
    const edge = Math.max(bids - 100, 100 - asks);
    if (edge > 0.5) out.push({ et, edge });
  }
  return out.sort((a, b) => b.edge - a.edge).slice(0, n).map((x) => x.et);
}

// Directional value: only for a venue whose calibration passed both out-of-sample tests (fair values beat
// the price, and simulated bets made money after costs). Screens liquid markets on the point estimate,
// then checks the best few with the order book and the model's full uncertainty.
function calibrationSummary(venue) {
  const rep = calibration ? calibration.report().venues[venue] : null;
  if (!rep || !rep.oos) return null;
  return { markets: rep.markets, oosMarkets: rep.oos.markets, brierMarket: rep.oos.brier.market, brierModel: rep.oos.brier.model, meanReturn: rep.returns ? rep.returns.meanReturn : null, returnsLo: rep.returns ? rep.returns.lo : null, returnsHi: rep.returns ? rep.returns.hi : null, bets: rep.returns ? rep.returns.bets : 0 };
}
async function valueOpportunities(venue) {
  const model = calibration && calibration.model(venue);
  if (!model || !CONFIG.value.perCycle || !calibration.status().value[venue]) return [];
  const s = H.snapshotOf(venue);
  const now = Date.now();
  const screened = [];
  for (const m of s.markets.values()) {
    if (m.halt || m.mid == null || m.bid == null || m.ask == null || !m.closes) continue;
    if (sportsEvent(venue, s.events.get(m.event))) continue;
    const usd = H.usd24(venue, m);
    if (usd == null || usd < CONFIG.value.minUsd24) continue;
    // Cheap screen on the point estimate and its interval; the Monte Carlo check runs on the few that pass.
    const f = fairFor(model, { pCents: m.mid, hours: (m.closes - now) / HOUR });
    if (!f || f.outOfDomain) continue;
    const cat = H.categoryOf(s.events.get(m.event));
    const yes = costToBuy(venue, 'yes', { p: m.mid, bid: m.bid, ask: m.ask, category: cat });
    const no = costToBuy(venue, 'no', { p: m.mid, bid: m.bid, ask: m.ask, category: cat });
    const edgeLo = Math.max(f.lo - yes.total, 100 - f.hi - no.total);
    if (edgeLo > 0) screened.push({ m, score: edgeLo * Math.log10(usd) });
  }
  const out = [];
  for (const { m } of screened.sort((a, b) => b.score - a.score).slice(0, CONFIG.value.perCycle)) {
    const row = H.rowById(`${venue}:${m.ticker}`);
    if (!row) continue;
    const fee = await feeOf(venue, m.ticker);
    const book = await tracked(`${venue}-book`, V[venue].mod.orderbook(m.ticker, { research: true, depth: 20 })).catch(() => null);
    const bid = book && book.bids[0] ? book.bids[0].price : row.bid;
    const ask = book && book.asks[0] ? book.asks[0].price : row.ask;
    const v = valueOf(model, { venue, pCents: row.mid, bid, ask, hours: (row.closes - now) / HOUR, category: row.category, fee: venue === 'kalshi' ? fee : (fee && !fee.estimated ? fee : null) });
    if (!v || !(v.edgeLo > 0)) continue;
    const levels = book ? O.levelsToBuy(book, v.side) : [];
    const near = levels.filter((l) => l.price <= levels[0].price + 1);
    const depthUsd = near.length ? round(near.reduce((a, l) => a + (l.size * l.price) / 100, 0), 0) : null;
    const id = oppId(`value:${row.id}`);
    out.push({ id, kind: 'value', class: 'value', classLabel: O.CLASSES.value, markets: marketsOf([row]), venues: [venue], title: row.multi ? `${row.eventTitle}: ${row.label}` : row.eventTitle || row.label, evaluatedAt: now,
      side: v.side, value: v, calibration: calibrationSummary(venue), netUsd: null, capitalUsd: null, returnPct: v.returnPct, annualizedPct: null, beatsRiskFree: null,
      lockupDays: round((row.closes - now) / DAY, 1), sets: 0, priceDiffPp: round(v.fair.q - row.mid, 1), compatibility: 'One market: a directional position, not a hedge.',
      depthUsd, depthText: depthUsd != null ? `About $${depthUsd.toLocaleString('en-US')} of ${v.side === 'yes' ? 'Yes' : 'No'} available within 1¢ of the best price.` : 'Order book not read.',
      summary: `The calibration model puts ${v.side === 'yes' ? 'Yes' : 'No'} at ${v.side === 'yes' ? v.fair.q : round(100 - v.fair.q, 2)}¢ fair value against ${v.costCents}¢ to buy after the fee: a modeled edge of ${v.edgeCents}¢ per contract (90% ${v.edgeLo}¢ to ${v.edgeHi}¢). Directional and statistical: the full stake is at risk.`,
      risks: venue === 'polymarket' ? [O.RESTRICTIONS[0]] : [O.RESTRICTIONS[1]], detail: { value: v } });
    state.inputs.set(id, { kind: 'value', venue, row, book });
  }
  return out;
}

// Opportunity records over time: when each was first seen, how many checks it survived, and, once gone,
// how long it lasted (for the time-sensitivity line of each brief).
function noteSeen(next, now) {
  for (const [id, o] of next) {
    const s = state.oppSeen.get(id);
    if (s && s.class === o.class) { s.lastSeen = now; s.checks++; } else state.oppSeen.set(id, { firstSeen: now, lastSeen: now, checks: 1, kind: o.kind, class: o.class });
  }
  for (const [id, s] of state.oppSeen) {
    if (next.has(id)) continue;
    // Lasted from first to last sighting, plus half a cycle (it ended at some point before the next check).
    state.oppHistory.push({ kind: s.kind, class: s.class, minutes: round((s.lastSeen - s.firstSeen) / 60e3 + CONFIG.scanSeconds / 120, 1), checks: s.checks, endedAt: now });
    state.oppSeen.delete(id);
  }
  state.oppHistory = state.oppHistory.slice(-3000);
  for (const id of [...state.inputs.keys()]) if (!next.has(id)) state.inputs.delete(id);
}

function bookAgesOf(id, now) {
  const inp = state.inputs.get(id);
  if (!inp) return [];
  const bs = inp.kind === 'pair' ? [inp.kb, inp.pb] : inp.kind === 'basket' ? Object.values(inp.books) : [inp.book];
  return bs.filter(Boolean).map((b) => (now - b.observedAt) / 1000);
}
function withBrief(o, now = Date.now()) {
  const brief = briefFor(o, { now, seen: state.oppSeen.get(o.id), history: state.oppHistory, bookAges: bookAgesOf(o.id, now) });
  return { ...o, confidence: brief.confidence.label, brief };
}

// Every verified pair, the most active suggested pairs, and the pairs and outcome sets of this cycle's
// findings (so each finding says whether an independently verifiable price gap survives costs).
async function opportunityPass(findingIds) {
  const next = new Map();
  state.mismatched = [];
  state.sportsExcluded = [];
  const add = (list) => { for (const o of list || []) if (o && o.id) next.set(o.id, o); };
  if (matcher && V.kalshi.enabled && V.polymarket.enabled) {
    const rows = matcher.pairs().map((p) => ({ p, r: H.pairRowOf(p) })).filter((x) => x.r);
    const chosen = new Map();
    for (const id of findingIds) { const p = matcher.forMarket(id); if (p) chosen.set(p.id, p); }
    for (const x of rows.filter((x) => x.r.status === 'verified').slice(0, 15)) chosen.set(x.p.id, x.p);
    for (const x of rows.sort((a, b) => b.r.activity - a.r.activity)) { if (chosen.size >= CONFIG.pairsPerCycle + findingIds.length) break; chosen.set(x.p.id, x.p); }
    for (const p of chosen.values()) {
      try { add(await evaluatePairOpp(p)); } catch (err) { state.lastErrors.push({ at: Date.now(), where: `pair ${p.id}`, message: err.message }); }
    }
  }
  for (const venue of H.enabledVenues()) {
    const linked = new Set();
    for (const id of findingIds) {
      if (!id.startsWith(`${venue}:`)) continue;
      const c = state.scanned.get(id);
      if (c && c.event && c.multi) linked.add(c.event);
    }
    for (const et of new Set([...linked, ...basketCandidates(venue, CONFIG.basketsPerCycle)])) {
      try { add(await evaluateBasketOpp(venue, et)); } catch (err) { state.lastErrors.push({ at: Date.now(), where: `event ${et}`, message: err.message }); }
    }
    try { add(await valueOpportunities(venue)); } catch (err) { state.lastErrors.push({ at: Date.now(), where: `value ${venue}`, message: err.message }); }
  }
  const now = Date.now();
  noteSeen(next, now);
  state.opportunities = next;
  state.lastOpportunityAt = now;
  for (const [id, p] of state.pricing) if (now - p.at > 6 * HOUR) state.pricing.delete(id);
  state.lastErrors = state.lastErrors.slice(-20);
  await subscribeLiveBooks().catch((err) => state.lastErrors.push({ at: Date.now(), where: 'live books', message: err.message }));
}

// ---------------------------------------------------------------- Live books (Polymarket WebSocket)
const tokenOf = new Map(); // polymarket market id -> Yes token
const byToken = new Map(); // token -> opportunity ids
async function subscribeLiveBooks() {
  if (!books || !V.polymarket || !V.polymarket.enabled) return;
  byToken.clear();
  for (const [id, inp] of state.inputs) {
    const o = state.opportunities.get(id);
    if (!o || !inp.poly || !inp.poly.length || (o.class !== 'arbitrage' && o.class !== 'unconfirmed')) continue;
    for (const t of inp.poly) {
      if (!tokenOf.has(t)) { try { tokenOf.set(t, await V.polymarket.mod.yesTokenOf(t)); } catch { continue; } }
      const tok = tokenOf.get(t);
      if (!tok) continue;
      const l = byToken.get(tok) || [];
      l.push(id);
      byToken.set(tok, l);
    }
  }
  while (tokenOf.size > 2000) tokenOf.delete(tokenOf.keys().next().value);
  books.setAssets([...byToken.keys()]);
}

const lastLive = new Map();
function onLiveBook(token) {
  const ids = byToken.get(token) || [];
  const now = Date.now();
  for (const id of ids) {
    if (now - (lastLive.get(id) || 0) < 2000) continue;
    lastLive.set(id, now);
    const inp = state.inputs.get(id);
    const prev = state.opportunities.get(id);
    if (!inp || !prev) continue;
    try {
      let res = null;
      if (inp.kind === 'pair') {
        const pb = books.book(token);
        if (!pb) continue;
        inp.pb = pb;
        res = pairOpp(inp.row, inp.kb, pb, inp.fees, now);
      } else if (inp.kind === 'basket') {
        const row = inp.rows.find((r) => tokenOf.get(r.ticker) === token);
        const b = row && books.book(token);
        if (!b) continue;
        inp.books[row.id] = b;
        res = basketOpp(inp.venue, inp.e, inp.eventTicker, inp.rows, inp.books, inp.fee, now);
      }
      if (!res) continue;
      const o = res.o || { ...prev, class: prev.class, gone: true };
      const changed = !res.o || res.o.class !== prev.class || res.o.netUsd !== prev.netUsd;
      state.opportunities.set(id, { ...o, live: { at: now, source: 'Polymarket WebSocket', gone: !res.o }, evaluatedAt: res.o ? now : prev.evaluatedAt });
      if (changed) broadcast('opportunity', { id, class: res.o ? res.o.class : null, netUsd: res.o ? res.o.netUsd : null, at: now });
    } catch (err) { state.lastErrors.push({ at: now, where: `live ${id}`, message: err.message }); }
  }
}

// ---------------------------------------------------------------- Server-sent events
// The site listens on /api/diine/stream and refreshes when a cycle finishes or a live book changes an
// opportunity, instead of waiting for its next poll.
export function subscribe(req, res) {
  if (state.clients.size >= 200) { res.writeHead(503, { 'content-type': 'text/plain' }); res.end('Too many live connections'); return; }
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  res.write(`retry: 10000\nevent: hello\ndata: ${JSON.stringify({ cycle: state.cycle, lastScanAt: state.lastScanAt, live: books ? books.status().connected : false })}\n\n`);
  state.clients.add(res);
  const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 25000);
  const done = () => { clearInterval(hb); state.clients.delete(res); };
  req.on('close', done);
  res.on('error', done);
}
export function closeStreams() {
  for (const c of state.clients) { try { c.end(); } catch { /* already closed */ } }
  state.clients.clear();
  if (books) books.stop();
}
function broadcast(type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of state.clients) { try { c.write(msg); } catch { state.clients.delete(c); } }
}

// ---------------------------------------------------------------- Cycle
// Other parts of DIINE (the research engine) can read every analysis as it is made, to reuse its news.
const analysisListeners = new Set();
export const onAnalysis = (fn) => { analysisListeners.add(fn); return () => analysisListeners.delete(fn); };
async function scanVenue(venue) {
  const list = candidates(venue, CONFIG.perCycle[venue]);
  for (const c of list) {
    try {
      const an = await analyze(venue, c.ticker, { research: true, walletBudget: Math.min(3, Math.max(0, CONFIG.walletsPerCycle - state.budget.wallets)), pairBudget: state.budget.pairHistories < CONFIG.pairHistoriesPerCycle ? 1 : 0, newsBudget: state.budget.news < CONFIG.newsPerCycle ? 1 : 0 });
      state.budget.wallets += an.walletsUsed;
      state.budget.pairHistories += an.pairUsed;
      state.budget.news += an.newsUsed;
      for (const l of analysisListeners) { try { l(an); } catch (err) { state.lastErrors.push({ at: Date.now(), where: 'research hook', message: err.message }); } }
      const prev = state.scanned.get(an.id);
      const comp = compactOf(an);
      comp.reason = c.reason;
      record(comp, prev, an);
      state.scanned.set(an.id, comp);
      remember(an);
    } catch (err) {
      state.lastErrors.push({ at: Date.now(), where: c.id, message: err.message });
    }
  }
  return list.length;
}

async function cycle() {
  if (state.running) return;
  state.running = true;
  const t0 = Date.now();
  state.budget = { wallets: 0, pairHistories: 0, news: 0 };
  try {
    rebuildPopulation();
    const venues = H.enabledVenues().filter((v) => CONFIG.perCycle[v] > 0);
    const counts = await Promise.all(venues.map((v) => scanVenue(v)));
    followUp();
    const cutoff = t0 - 30 * DAY;
    state.findings = state.findings.filter((d) => d.t >= cutoff).slice(-3000);
    state.controls = state.controls.filter((d) => d.t >= cutoff).slice(-3000);
    state.legacy = state.legacy.filter((d) => d.t >= cutoff).slice(-5000);
    for (const [id, a] of state.scanned) if (t0 - a.scannedAt > 2 * DAY) state.scanned.delete(id);
    // Bound memory: results older than 12 hours keep their card without its price chart, and at most
    // CONFIG.maxScanned results are kept (oldest scans dropped first). Production memory grew from 480 to
    // 600 MB over a day while results accumulated toward the two-day window.
    for (const a of state.scanned.values()) if (a.card && a.card.spark && t0 - a.scannedAt > 12 * HOUR) a.card.spark = null;
    if (state.scanned.size > CONFIG.maxScanned) {
      const old = [...state.scanned.values()].sort((a, b) => a.scannedAt - b.scannedAt).slice(0, state.scanned.size - CONFIG.maxScanned);
      for (const a of old) if (a.cls !== 'suspicious') state.scanned.delete(a.id);
    }
    const findings = [...state.scanned.values()].filter((a) => a.cls === 'suspicious').map((a) => a.id);
    for (const id of findings) prioritize(id);
    await opportunityPass(findings);
    await checkResolutions();
    state.cycle++;
    state.lastScanAt = Date.now();
    state.lastScanMs = state.lastScanAt - t0;
    await save();
    const by = {};
    for (const a of state.scanned.values()) by[a.cls] = (by[a.cls] || 0) + 1;
    const byClass = {};
    for (const o of state.opportunities.values()) byClass[o.class] = (byClass[o.class] || 0) + 1;
    const legacySignals = [...state.scanned.values()].filter((a) => a.legacy && a.legacy.signal).length;
    const setAside = [...state.scanned.values()].filter((a) => a.pattern === 'explained' || a.pattern === 'unconfirmed').length;
    console.log(`[diine] cycle ${state.cycle}: scanned ${venues.map((v, i) => `${counts[i]} ${v}`).join(', ')} in ${(state.lastScanMs / 1000).toFixed(0)}s; model ${D.MODEL_VERSION}: ${JSON.stringify(by)}, ${setAside} set aside; legacy model would show ${legacySignals} signals; opportunities ${JSON.stringify(byClass)}; ${state.mismatched.length} mismatched pairs; excluded ${JSON.stringify(state.excluded)}; wallets ${state.budget.wallets}, pair histories ${state.budget.pairHistories}, news ${state.budget.news}; live books ${books ? `${books.status().connected ? 'connected' : 'off'} (${books.status().assets} tokens)` : 'off'}; rss ${Math.round(process.memoryUsage().rss / 1048576)} MB`);
    if (state.cycle % 6 === 1) logValidation(`cycle ${state.cycle}`);
    broadcast('cycle', { cycle: state.cycle, lastScanAt: state.lastScanAt, classes: by, opportunities: byClass });
  } catch (err) {
    state.lastErrors.push({ at: Date.now(), where: 'cycle', message: err.message });
    console.warn(`[diine] cycle failed: ${err.message}`);
  } finally {
    state.running = false;
  }
}

let started = false;
export function init(hub, venues, pairFinder) {
  H = hub;
  V = venues;
  matcher = pairFinder;
  backtest = createBacktest({ venues, file: CONFIG.backtestFile, perVenue: CONFIG.backtest.perVenue });
}
// Opens the store and builds the calibration from what it holds (before the first scan uses it).
export async function prepare() {
  if (calibration) return;
  state.store = CONFIG.enabled ? await openStore(CONFIG.storeFile) : { ok: false };
  calibration = createCalibration({ venues: V, store: state.store, file: CONFIG.storeFile.replace(/\.sqlite$/, '') + '-calibration.json', perVenue: CONFIG.calibration.perVenue });
  if (CONFIG.liveBooks && V.polymarket && V.polymarket.enabled && globalThis.WebSocket) books = createBookStream({ onChange: onLiveBook });
}
export async function start() {
  if (started || !CONFIG.enabled) return;
  started = true;
  await prepare();
  load();
  console.log(`[diine] scanner on (model ${D.MODEL_VERSION}): every ${CONFIG.scanSeconds}s, up to ${CONFIG.perCycle.kalshi} Kalshi and ${CONFIG.perCycle.polymarket} Polymarket markets per cycle; history in ${CONFIG.file}; backtest ${CONFIG.backtest.enabled ? `every ${CONFIG.backtest.hours} h` : 'off'}`);
  (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < 15 * 60e3 && H.enabledVenues().some((v) => !H.snapshotOf(v).lastPassAt)) await sleep(5000);
    while (matcher && Date.now() - t0 < 20 * 60e3 && !matcher.status().builtAt) await sleep(5000);
    await sleep(Math.max(0, CONFIG.firstScanDelayMs - (Date.now() - t0)));
    for (;;) {
      const t = Date.now();
      await cycle();
      await sleep(Math.max(30e3, CONFIG.scanSeconds * 1000 - (Date.now() - t)));
    }
  })();
  if (CONFIG.calibration.enabled) {
    (async () => {
      const st = calibration.status();
      const due = st.lastRunAt ? Math.max(0, st.lastRunAt + CONFIG.calibration.hours * HOUR - Date.now()) : 0;
      await sleep(Math.max(CONFIG.calibration.firstDelayMs, due));
      for (;;) {
        await calibration.run();
        await sleep(CONFIG.calibration.hours * HOUR);
      }
    })();
  }
  if (CONFIG.backtest.enabled) {
    (async () => {
      const st = backtest.status();
      const due = st.lastRunAt ? Math.max(0, st.lastRunAt + CONFIG.backtest.hours * HOUR - Date.now()) : 0;
      await sleep(Math.max(CONFIG.backtest.firstDelayMs, due));
      for (;;) {
        await backtest.run();
        await sleep(CONFIG.backtest.hours * HOUR);
      }
    })();
  }
}

// ---------------------------------------------------------------- Read APIs
export function status() {
  const snapTotals = Object.fromEntries(H.enabledVenues().map((v) => [v, H.snapshotOf(v).markets.size]));
  const byClass = { suspicious: 0, 'public-info': 0, ordinary: 0, resolved: 0, insufficient: 0 };
  let explained = 0;
  let legacySignals = 0;
  for (const a of state.scanned.values()) { byClass[a.cls] = (byClass[a.cls] || 0) + 1; if (a.pattern === 'explained') explained++; if (a.legacy && a.legacy.signal) legacySignals++; }
  const opp = { arbitrage: 0, unconfirmed: 0, mispricing: 0, value: 0 };
  for (const o of state.opportunities.values()) opp[o.class] = (opp[o.class] || 0) + 1;
  const collectorsReady = H.enabledVenues().every((v) => H.snapshotOf(v).lastPassAt);
  const stale = state.lastScanAt && Date.now() - state.lastScanAt > 3 * CONFIG.scanSeconds * 1000;
  return {
    enabled: CONFIG.enabled,
    monitoring: !CONFIG.enabled ? 'off' : !state.lastScanAt ? (collectorsReady ? 'starting' : 'waiting for venue data') : stale ? 'delayed' : state.running ? 'scanning' : 'monitoring',
    model: D.MODEL_VERSION,
    startedAt: state.startedAt, cycle: state.cycle, lastScanAt: state.lastScanAt, lastScanSeconds: state.lastScanMs == null ? null : Math.round(state.lastScanMs / 1000),
    nextScanAt: state.lastScanAt ? state.lastScanAt + CONFIG.scanSeconds * 1000 : null,
    trackedMarkets: snapTotals, scannedMarkets: state.scanned.size,
    classes: byClass, explained, legacySignals,
    activeSignals: byClass.suspicious, // kept for older clients
    excluded: state.excluded,
    opportunities: opp, mismatchedPairs: state.mismatched.length, lastOpportunityAt: state.lastOpportunityAt,
    findingsOnFile: state.findings.length, legacyOnFile: state.legacy.length, saveError: state.saveError,
    backtest: backtest ? backtest.status() : null,
    calibration: calibration ? calibration.status() : null,
    liveBooks: books ? { connected: books.status().connected, tokens: books.status().assets } : null,
    news: { enabled: NEWS.enabled && CONFIG.newsPerCycle > 0, perCycle: CONFIG.newsPerCycle, ok: newsHealth.ok, errors: newsHealth.errors, pausedUntil: newsHealth.pausedUntil > Date.now() ? newsHealth.pausedUntil : null },
    sources: state.sources, recentErrors: state.lastErrors.slice(-5),
    config: { scanSeconds: CONFIG.scanSeconds, perCycle: CONFIG.perCycle, minUsd24: CONFIG.minUsd24, riskFreePct: round(O.RISK_FREE * 100, 2), policy: D.POLICY },
    lines: D.LINE_INFO, classesInfo: D.CLASSES, patterns: D.PATTERNS,
  };
}

const withPricing = (c) => (c ? { ...c, pricing: state.pricing.get(c.id) || null } : c);

// The findings page: suspicious activity first (by priority), then market moves explained by public
// information, then the count of what was set aside and why.
export function findings(params) {
  const venue = params.get('venue');
  const okVenue = (a) => !venue || venue === 'all' || a.venue === venue;
  const all = [...state.scanned.values()].filter(okVenue);
  const sus = all.filter((a) => a.cls === 'suspicious').sort((a, b) => (b.dims.priority || 0) - (a.dims.priority || 0)).map(withPricing);
  const pub = all.filter((a) => a.cls === 'public-info' && a.pattern !== 'explained').sort((a, b) => (b.dims.priority || 0) - (a.dims.priority || 0)).slice(0, 12).map(withPricing);
  const explained = all.filter((a) => a.pattern === 'explained' || a.pattern === 'unconfirmed').sort((a, b) => (b.dims.anomaly || 0) - (a.dims.anomaly || 0)).slice(0, 12).map(withPricing);
  return { status: status(), suspicious: sus, publicInfo: pub, setAside: explained, gradeRecords: gradeRecords(state.findings) };
}

const num = (v) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
// All analyzed markets (the screener), with both models' results.
export function signals(params) {
  const q = String(params.get('q') || '').trim().toLowerCase().slice(0, 120);
  const venue = params.get('venue');
  const category = params.get('category');
  const cls = params.get('class');
  const minAnomaly = num(params.get('minAnomaly')) ?? 0;
  const minUsd = num(params.get('minUsd'));
  const hours = num(params.get('hours'));
  const sort = ['priority', 'anomaly', 'detectedAt', 'scannedAt', 'usd24', 'ch24', 'mid', 'label', 'legacy'].includes(params.get('sort')) ? params.get('sort') : 'priority';
  const dir = params.get('dir') === 'asc' ? 1 : -1;
  const limit = Math.min(500, Math.max(1, num(params.get('limit')) || 100));
  const offset = Math.max(0, num(params.get('offset')) || 0);
  const now = Date.now();
  const terms = q.split(/\s+/).filter(Boolean);
  const rows = [...state.scanned.values()].filter((a) => (a.dims.anomaly || 0) >= minAnomaly
    && (!venue || venue === 'all' || a.venue === venue)
    && (!category || category === 'all' || a.category === category)
    && (!cls || cls === 'all' || a.cls === cls || (cls === 'set-aside' && (a.pattern === 'explained' || a.pattern === 'unconfirmed')))
    && (minUsd == null || (a.usd24 ?? 0) >= minUsd)
    && (hours == null || now - (a.detectedAt || a.scannedAt) <= hours * HOUR)
    && (!terms.length || terms.every((t) => `${a.eventTitle} ${a.label} ${a.ticker}`.toLowerCase().includes(t))));
  const rank = { suspicious: 4, 'public-info': 3, ordinary: 2, resolved: 1, insufficient: 0 };
  const val = (a) => {
    if (sort === 'label') return `${a.eventTitle} ${a.label}`.toLowerCase();
    if (sort === 'ch24') return Math.abs(a.ch24 ?? 0);
    if (sort === 'detectedAt') return a.detectedAt || a.scannedAt;
    if (sort === 'priority') return (rank[a.cls] || 0) * 1000 + (a.dims.priority || 0) + (a.dims.anomaly || 0) / 1000;
    if (sort === 'anomaly') return a.dims.anomaly || 0;
    if (sort === 'legacy') return a.legacy ? a.legacy.score : -1;
    return a[sort] ?? -Infinity;
  };
  rows.sort((a, b) => { const x = val(a); const y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * dir; });
  const cats = new Map();
  for (const a of state.scanned.values()) cats.set(a.category, (cats.get(a.category) || 0) + 1);
  return {
    status: status(), matched: rows.length, offset, limit,
    rows: rows.slice(offset, offset + limit).map(({ card, ...r }) => r),
    categories: [...cats].sort((a, b) => b[1] - a[1]).map(([label, n]) => ({ label, n })),
  };
}

// The full analysis of one market for its DIINE page. Re-scans when older than 10 minutes or asked to.
const pending = new Map();
const lastForced = new Map();
export async function market(venue, ticker, { refresh = false } = {}) {
  const id = `${venue}:${ticker}`;
  prioritize(id);
  let an = state.analyses.get(id);
  const maxAge = refresh && (!lastForced.get(id) || Date.now() - lastForced.get(id) > 60e3) ? 0 : 10 * 60e3;
  if (!an || Date.now() - an.now > maxAge) {
    if (!pending.has(id)) {
      if (maxAge === 0) lastForced.set(id, Date.now());
      pending.set(id, analyze(venue, ticker, { research: false, walletBudget: 4, pairBudget: 1, newsBudget: 1 }).finally(() => pending.delete(id)));
    }
    an = await pending.get(id);
    const prev = state.scanned.get(id);
    const comp = compactOf(an);
    comp.reason = 'requested';
    if (an.row) { record(comp, prev, an); state.scanned.set(id, comp); }
    remember(an);
  }
  return present(an);
}

function present(an) {
  const a = an.result;
  const comp = state.scanned.get(an.id) || compactOf(an);
  const dg = an.digest;
  const ex = a.pick === 'retro' ? a.retro : a.pick === 'live' ? a.live : null;
  const markers = [];
  // Only positions that matter: the largest, and any other with a tenth or more of that side's buying.
  const keyUnits = ex && ex.units ? ex.units.filter((u, i) => i === 0 || (u.share || 0) >= 0.1).slice(0, 4) : [];
  keyUnits.forEach((u, i) => markers.push({ id: `U${i}`, t: u.t0, kind: 'trade', label: `${u.dir > 0 ? a.names.yes : a.names.no} ${u.orders > 1 ? `${u.orders} orders` : 'order'} ${fmt$(u.usd)} at ${round(u.vwap, 1)}¢` }));
  const findingsHere = state.findings.filter((d) => d.marketId === an.id).slice(-10);
  for (const d of findingsHere) if (d.t >= an.now - 7 * DAY) markers.push({ id: `D${d.t}`, t: d.t, kind: 'detection', label: `DIINE flagged (${D.PATTERNS[d.pattern] || d.pattern})` });
  markers.sort((x, y) => x.t - y.t);
  const bands = [];
  if (ex && ex.focus) bands.push({ from: ex.focus[0], to: Math.min(ex.focus[1], an.now), label: ex.kind === 'retro' ? 'Positions examined' : 'Live window', tone: 'focus' });
  for (const r of a.repricings) bands.push({ from: r.a, to: r.b, label: `Repricing ${round(r.pA, 0)}→${round(r.pB, 0)}¢`, tone: 'move' });
  const timeline = [
    ...(keyUnits.map((u) => ({ t: u.t0, kind: 'trade', text: `${u.dir > 0 ? a.names.yes : a.names.no} position ${fmt$(u.usd)} at ${round(u.vwap, 1)}¢${u.wallet ? ` by ${u.wallet.slice(0, 6)}…${u.wallet.slice(-4)}` : ''}${u.orders > 1 ? ` (${u.orders} orders)` : ''}`, tx: u.tx }))),
    ...a.repricings.map((r) => ({ t: r.a, kind: 'move', text: `Repricing began: ${round(r.pA, 1)}¢ → ${round(r.pB, 1)}¢ over ${r.hours} h` })),
    ...findingsHere.map((d) => ({ t: d.t, kind: 'detection', text: `DIINE flagged this market (${D.PATTERNS[d.pattern] || d.pattern}, priority ${d.priority})` })),
    ...(an.meta && an.meta.expectedExpiration ? [{ t: an.meta.expectedExpiration, kind: 'close', text: 'Scheduled event time (venue’s expected expiration)' }] : []),
    ...(an.row && an.row.closes ? [{ t: an.row.closes, kind: 'close', text: 'Scheduled close' }] : []),
  ].sort((x, y) => x.t - y.t);
  const opps = [...state.opportunities.values()].filter((o) => o.markets.some((m) => m.id === an.id));
  const pair = H.pairForMarket(an.id);
  const s = H.snapshotOf(an.venue);
  const m = s.markets.get(an.ticker);
  const siblings = m ? (s.byEvent.get(m.event) || []).filter((t) => t !== an.ticker).map((t) => H.rowById(`${an.venue}:${t}`)).filter(Boolean).sort((x, y) => (y.usd24 || 0) - (x.usd24 || 0)).slice(0, 8) : [];
  const { card, ...compact } = comp;
  return {
    id: an.id, venue: an.venue, ticker: an.ticker, analyzedAt: an.now, row: an.row, conditionId: an.conditionId || null, url: comp.url,
    finding: { ...compact, summary: a.summary, risks: a.risks, prices: a.prices, parts: a.parts, state: a.state, publicSignals: a.publicSignals, pick: a.pick, fair: fairOf(an.venue, an.row, Date.now()) },
    news: a.news || null,
    analysis: { retro: a.retro, live: a.live, repricings: a.repricings, repricingThreshold: a.repricingThreshold, counts: a.counts },
    legacy: { score: an.legacy.score, confidence: an.legacy.confidence, signal: M.isSignal(an.legacy), types: an.legacy.types, contributions: an.legacy.contributions.slice(0, 5) },
    trades: { count7d: dg.count7d, orders7d: dg.orders7d, truncated: an.truncated, recent: dg.recent, largest: dg.largest, daily: dg.daily },
    history: an.points ? { points: an.points, from: an.now - 7 * DAY, to: an.now, markers, bands, pair: an.pairPts ? { venue: an.pair.venueName, points: an.pairPts } : null } : null,
    book: an.book ? { bids: an.book.bids.slice(0, 10), asks: an.book.asks.slice(0, 10), observedAt: an.book.observedAt } : null,
    wallets: dg.walletRows,
    related: { pair, siblings },
    opportunities: opps.map(({ detail, ...o }) => o),
    pricing: state.pricing.get(an.id) || null,
    detections: findingsHere,
    timeline,
    sources: an.sources,
    errors: an.errors,
    newsSource: a.news ? { label: NEWS.source, url: NEWS.docs } : null,
  };
}
const fmt$ = (n) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K` : `$${Math.round(n)}`);

export function walletInfoFor(address) {
  const a = address.toLowerCase();
  const involved = [...state.analyses.values()].filter((an) => an.venue === 'polymarket' && an.digest.walletSet.has(a))
    .map((an) => {
      const units = [an.result.retro, an.result.live].filter(Boolean).flatMap((ex) => (ex.units || []).filter((u) => u.wallet === a).map((u) => ({ ...u, kind: ex.kind })));
      return { marketId: an.id, label: an.row ? an.row.label : an.ticker, eventTitle: an.row ? an.row.eventTitle : '', cls: an.result.cls, classLabel: an.result.classLabel, anomaly: an.result.dims.anomaly, positions: units.map((u) => ({ t: u.t0, usd: u.usd, dir: u.dir, vwap: u.vwap, share: u.share, kind: u.kind, tx: u.tx })) };
    });
  return { diineMarkets: involved };
}

export function opportunities(params) {
  const raw = params.get('class');
  const cls = O.CLASS_ALIASES[raw] || raw;
  const venue = params.get('venue');
  const q = String(params.get('q') || '').toLowerCase().trim();
  const marketId = params.get('market');
  const rows = [...state.opportunities.values()].filter((o) => (!cls || cls === 'all' || o.class === cls)
    && (!venue || venue === 'all' || o.venues.includes(venue))
    && (!marketId || o.markets.some((m) => m.id === marketId))
    && (!q || `${o.title} ${o.markets.map((m) => `${m.eventTitle} ${m.label}`).join(' ')}`.toLowerCase().includes(q)));
  const rank = { arbitrage: 0, unconfirmed: 1, value: 2, mispricing: 3 };
  rows.sort((a, b) => rank[a.class] - rank[b.class] || (b.netUsd ?? -1) - (a.netUsd ?? -1) || (b.value ? b.value.edgeCents : 0) - (a.value ? a.value.edgeCents : 0) || Math.abs(b.priceDiffPp ?? 0) - Math.abs(a.priceDiffPp ?? 0));
  const now = Date.now();
  return { status: status(), matched: rows.length, rows: rows.slice(0, 300).map((o) => { const { detail, ...rest } = withBrief(o, now); return rest; }), classes: O.CLASSES, mismatched: state.mismatched.slice(0, 50), sportsExcluded: (state.sportsExcluded || []).slice(0, 50), riskFreePct: round(O.RISK_FREE * 100, 2),
    calibration: calibration ? calibration.status() : null, lifetimes: lifetimeTable() };
}
export const opportunity = (id) => { const o = state.opportunities.get(id); return o ? withBrief(o) : null; };
function lifetimeTable() {
  const out = {};
  for (const h of state.oppHistory) { const k = `${h.kind}:${h.class}`; (out[k] || (out[k] = [])).push(h.minutes); }
  return Object.fromEntries(Object.entries(out).map(([k, xs]) => { xs.sort((a, b) => a - b); return [k, { n: xs.length, median: xs.length >= 5 ? xs[xs.length >> 1] : null }]; }));
}
export const calibrationReport = () => (calibration ? calibration.report() : null);
// For the research engine: the calibration fair value of a row, how well a venue's prices have been
// calibrated in one category, and one scanned market's latest result.
export const fairOfRow = (venue, row) => fairOf(venue, row);
export const calibrationGate = (venue) => { const r = calibration && calibration.report().venues[venue]; return r ? { ...r.gate, oos: r.oos ? { markets: r.oos.markets, events: r.oos.events, logLoss: r.oos.logLoss, brier: r.oos.brier } : null } : null; };
export const efficiency = (venue, category) => (calibration && calibration.efficiency ? calibration.efficiency(venue, category) : null);
export const scannedOf = (id) => state.scanned.get(id) || null;
export const runCalibration = () => (calibration ? calibration.run() : null);

// Operational health: every source DIINE reads, the live streams, the store and the jobs.
export function health() {
  const mem = process.memoryUsage();
  return {
    at: Date.now(), node: process.version, uptimeSeconds: Math.round(process.uptime()),
    memory: { rssMb: Math.round(mem.rss / 1048576), heapUsedMb: Math.round(mem.heapUsed / 1048576) },
    cycle: { n: state.cycle, running: state.running, lastScanAt: state.lastScanAt, lastScanSeconds: state.lastScanMs == null ? null : Math.round(state.lastScanMs / 1000) },
    sources: Object.fromEntries(Object.entries(state.sources).map(([k, v]) => [k, { ...v, errorRate: v.ok + v.errors ? round(v.errors / (v.ok + v.errors), 3) : null }])),
    news: { ...newsHealth, enabled: NEWS.enabled, source: NEWS.source },
    liveBooks: books ? books.status() : { enabled: false, reason: !CONFIG.liveBooks ? 'Switched off (DIINE_POLY_WS=false).' : 'Needs Node’s built-in WebSocket client.' },
    stream: { clients: state.clients.size },
    store: state.store ? (state.store.ok ? { ok: true, kind: 'sqlite', ...state.store.stats() } : { ok: false, kind: 'json', reason: state.store.reason || null }) : null,
    calibration: calibration ? calibration.status() : null,
    backtest: backtest ? backtest.status() : null,
    saveError: state.saveError, recentErrors: state.lastErrors.slice(-10),
  };
}
export const backtestReport = () => (backtest ? backtest.report() : null);

// Test hooks: run one cycle, or one backtest, now.
export const runCycle = () => cycle();
export const runBacktest = () => (backtest ? backtest.run() : null);
