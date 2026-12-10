// DIINE engine: picks markets to scan, fetches their trades, price history and order books from the
// venues' public APIs, scores them with server/diine/model.mjs, looks for related pricing
// inefficiencies with server/diine/opportunity.mjs, and keeps a detection history (saved to disk) that
// later measures how flagged markets actually moved.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as M from './model.mjs';
import * as O from './opportunity.mjs';

const env = process.env;
const int = (v, d, lo, hi) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const round = (x, d = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const CONFIG = {
  enabled: env.DIINE_ENABLED !== 'false',
  scanSeconds: int(env.DIINE_SCAN_SECONDS, 600, 120, 7200),
  perCycle: { kalshi: int(env.DIINE_SCAN_KALSHI, 30, 0, 300), polymarket: int(env.DIINE_SCAN_POLYMARKET, 60, 0, 500) },
  walletsPerCycle: int(env.DIINE_WALLETS_PER_CYCLE, 40, 0, 400),
  minUsd24: int(env.DIINE_MIN_USD24, 1000, 0, 1e9),
  pairsPerCycle: int(env.DIINE_PAIRS_PER_CYCLE, 25, 0, 200),
  basketsPerCycle: int(env.DIINE_BASKETS_PER_CYCLE, 8, 0, 100),
  file: env.DIINE_FILE || path.join(path.dirname(env.REVIEWS_FILE || path.join(process.cwd(), 'data', 'reviews.json')), 'diine.json'),
  firstScanDelayMs: int(env.DIINE_FIRST_SCAN_SECONDS, 240, 0, 3600) * 1000,
};

let H = null; // hub
let V = null; // venue modules { kalshi: { mod, enabled }, polymarket: … }
let matcher = null;

const state = {
  startedAt: Date.now(),
  cycle: 0,
  running: false,
  lastScanAt: null,
  lastScanMs: null,
  lastOpportunityAt: null,
  scanned: new Map(), // id -> compact assessment
  analyses: new Map(), // id -> full analysis (LRU, for detail pages)
  detections: [], // { id, marketId, t, score, confidence, types, mid, dir, follow: { h1, h6, h24 } }
  controls: [], // same shape, for markets that were scanned but not flagged
  opportunities: new Map(),
  sources: {}, // name -> { ok, errors, lastOkAt, lastError }
  saveError: null,
  lastErrors: [],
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
    state.detections = (raw.detections || []).filter((d) => d && d.t >= cutoff);
    state.controls = (raw.controls || []).filter((d) => d && d.t >= cutoff);
    for (const a of raw.assessments || []) if (a && a.id && a.scannedAt >= Date.now() - 2 * DAY) state.scanned.set(a.id, a);
    console.log(`[diine] loaded ${state.detections.length} detections, ${state.controls.length} control observations, ${state.scanned.size} recent assessments from ${CONFIG.file}`);
  } catch (err) {
    if (err.code === 'ENOENT') console.log(`[diine] no saved history yet (${CONFIG.file})`);
    else console.warn(`[diine] could not read ${CONFIG.file}: ${err.message}`);
  }
}
let saving = Promise.resolve();
function save() {
  const body = JSON.stringify({
    model: M.MODEL_VERSION, savedAt: Date.now(),
    assessments: [...state.scanned.values()].filter((a) => a.score >= M.ELEVATED_MIN),
    detections: state.detections.slice(-5000), controls: state.controls.slice(-3000),
  });
  saving = saving.then(async () => {
    await fs.promises.mkdir(path.dirname(CONFIG.file), { recursive: true });
    await fs.promises.writeFile(`${CONFIG.file}.tmp`, body);
    await fs.promises.rename(`${CONFIG.file}.tmp`, CONFIG.file);
    state.saveError = null;
  }).catch((err) => { state.saveError = String(err.message); console.warn(`[diine] save failed: ${err.message}`); });
  return saving;
}

// ---------------------------------------------------------------- Candidate selection
const priority = new Map(); // id -> requestedAt (market pages opened, markets linked to signals)
export const prioritize = (id) => { priority.set(id, Date.now()); if (priority.size > 500) priority.delete(priority.keys().next().value); };

function candidates(venue, budget) {
  if (!budget) return [];
  const s = H.snapshotOf(venue);
  const now = Date.now();
  const rows = [];
  for (const m of s.markets.values()) {
    const usd = H.usd24(venue, m);
    if (usd == null || usd < CONFIG.minUsd24) continue;
    if (m.mid == null || m.mid < 2 || m.mid > 98) continue;
    const e = s.events.get(m.event);
    const cat = H.categoryOf(e);
    const liq = venue === 'polymarket' ? m.liq : null;
    const turnover = venue === 'kalshi' ? (m.oi > 0 ? m.vol24 / m.oi : null) : (liq > 0 ? usd / liq : null);
    rows.push({ id: `${venue}:${m.ticker}`, ticker: m.ticker, usd, ch: Math.abs(m.ch24 ?? 0), turnover, closes: m.closes, cat });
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
  // 1. Markets people opened in DIINE, and markets tied to current signals.
  take([...priority.entries()].filter(([id, t]) => id.startsWith(`${venue}:`) && now - t < 2 * HOUR).map(([id]) => byId.get(id)).filter(Boolean), Math.ceil(budget * 0.2), 'requested', 10 * 60e3);
  // 2. Biggest moves relative to activity.
  take([...rows].filter((r) => r.ch >= 3).sort((a, b) => b.ch * Math.log10(b.usd) - a.ch * Math.log10(a.usd)), Math.ceil(budget * 0.3), 'mover');
  // 3. Unusual turnover against open interest (Kalshi) or displayed liquidity (Polymarket).
  take([...rows].filter((r) => r.turnover != null && r.turnover >= 1.5 && r.usd >= 2000).sort((a, b) => b.turnover - a.turnover), Math.ceil(budget * 0.2), 'turnover');
  // 4. Active markets closing within 48 hours.
  take([...rows].filter((r) => r.closes && r.closes - now > 0 && r.closes - now < 2 * DAY).sort((a, b) => b.usd - a.usd), Math.ceil(budget * 0.1), 'closing');
  // 5. The rest of the budget: the most active markets not scanned for the longest time.
  take([...rows].sort((a, b) => ((state.scanned.get(a.id) || {}).scannedAt || 0) - ((state.scanned.get(b.id) || {}).scannedAt || 0) || b.usd - a.usd), budget, 'rotation', 60 * 60e3);
  return [...picked.values()];
}

// ---------------------------------------------------------------- One market
const toPoints = (venue, h) => (h ? h.points.map((p) => ({ t: p.t, v: venue === 'kalshi' ? (p.bid != null && p.ask != null ? (p.bid + p.ask) / 2 : null) : p.mid })) : null);

// Fetches everything one market needs and scores it. `wallets`: how many wallets to profile (Polymarket).
export async function analyze(venue, ticker, { research = true, walletBudget = 3 } = {}) {
  const mod = V[venue].mod;
  const now = Date.now();
  const id = `${venue}:${ticker}`;
  const sources = [];
  const src = (label, url, at) => { sources.push({ n: sources.length + 1, label, url, fetchedAt: at || Date.now() }); return sources.length; };
  const errors = [];
  const [tr, hist, book] = await Promise.all([
    tracked(`${venue}-trades`, mod.trades(ticker, { sinceMs: now - 7 * DAY, research })).catch((e) => { errors.push(`Trades: ${e.message}`); return null; }),
    tracked(`${venue}-history`, mod.history(ticker, '1W', { research })).catch((e) => { errors.push(`Price history: ${e.message}`); return null; }),
    tracked(`${venue}-book`, mod.orderbook(ticker, { research, depth: 20 })).catch((e) => { errors.push(`Order book: ${e.message}`); return null; }),
  ]);
  const snap = H.snapshotOf(venue);
  const m = snap.markets.get(ticker);
  const row = H.rowById(id);
  const trades = tr ? tr.trades : null;
  const points = toPoints(venue, hist);
  const candles = venue === 'kalshi' && hist ? hist.points.map((p) => ({ t: p.t, vol: p.vol })) : null;
  if (tr) src(venue === 'kalshi' ? 'Kalshi public trades (GET /markets/trades)' : 'Polymarket Data API v2 trades (GET /v2/trades)', venue === 'kalshi' ? 'https://docs.kalshi.com' : 'https://docs.polymarket.com', tr.observedAt);
  if (hist) src(venue === 'kalshi' ? 'Kalshi hourly candlesticks, 7 days' : 'Polymarket Data API v2 price history, hourly, 7 days', venue === 'kalshi' ? 'https://docs.kalshi.com' : 'https://docs.polymarket.com', hist.observedAt);
  if (book) src(venue === 'kalshi' ? 'Kalshi order book (GET /markets/{ticker}/orderbook)' : 'Polymarket CLOB order book (GET /book)', venue === 'kalshi' ? 'https://docs.kalshi.com' : 'https://docs.polymarket.com', book.observedAt);

  // Wallets behind the largest recent trades (Polymarket only).
  const wallets = new Map();
  let walletsUsed = 0;
  if (venue === 'polymarket' && trades && walletBudget > 0) {
    const large = M.largeTrades(trades, now).filter((t) => t.wallet);
    const seen = new Set();
    for (const t of large) {
      if (walletsUsed >= walletBudget || seen.has(t.wallet)) continue;
      seen.add(t.wallet);
      walletsUsed++;
      try {
        const base = await tracked('polymarket-wallets', mod.walletBase(t.wallet, { research }));
        const prev = await mod.walletPrevActivity(t.wallet, t.t - 60e3, { research }).catch(() => null);
        const cid = tr.conditionId;
        const focus = base.recentTradeUsd > 0 && cid ? (base.byCondition[cid] || 0) / base.recentTradeUsd : null;
        wallets.set(t.wallet, { firstSeen: base.firstSeen, prevActivity: prev, marketsTraded: base.marketsTraded, focusShare: focus, allTimePnl: base.allTimePnl, known: base.known });
      } catch (err) {
        wallets.set(t.wallet, { error: err.message });
      }
    }
    if (walletsUsed) src('Polymarket Data API v2 wallet activity and profile stats (GET /v2/activity, /v2/user-stats)', 'https://docs.polymarket.com', now);
  }
  const closes = m ? m.closes : row ? row.closes : null;
  const a = M.assess({ venue, now, trades, truncated: tr ? tr.truncated : false, candles, points, book, closes, wallets });
  if (a.large && a.large.length > 50) a.large = a.large.slice(0, 50);
  // The full trade list can hold thousands of rows; keep only what the market page shows.
  return { id, venue, ticker, now, row, digest: digestTrades(venue, trades || [], a, wallets, now), truncated: tr ? tr.truncated : null, points, candles, book, closes, wallets, walletsUsed, assessment: a, sources, errors, conditionId: tr && tr.conditionId };
}

function digestTrades(venue, trades, a, wallets, now) {
  const largeIds = new Set((a.large || []).map((t) => t.id));
  const byDay = new Map();
  for (const t of trades) { const d = Math.floor(t.t / DAY) * DAY; byDay.set(d, (byDay.get(d) || 0) + t.usd); }
  const daily = [];
  for (let i = 6; i >= 0; i--) { const d = Math.floor((now - i * DAY) / DAY) * DAY; daily.push({ t: d, usd: round(byDay.get(d) || 0) }); }
  const sizes = trades.map((t) => Math.log(Math.max(t.usd, 0.01)));
  const zOf = (t) => M.robustZ(sizes, Math.log(Math.max(t.usd, 0.01)), 0.25);
  const largest = [...trades].sort((x, y) => y.usd - x.usd).slice(0, 15).map((t) => ({ ...t, z: round(zOf(t), 1), flagged: largeIds.has(t.id) }));
  const walletRows = [];
  const walletSet = new Set();
  if (venue === 'polymarket') {
    const by = new Map();
    for (const t of trades) {
      if (!t.wallet) continue;
      walletSet.add(t.wallet);
      if (t.t <= now - DAY) continue;
      const w = by.get(t.wallet) || { address: t.wallet, usd24: 0, trades24: 0, yesUsd: 0, noUsd: 0 };
      w.usd24 += t.usd; w.trades24++; if (t.dir > 0) w.yesUsd += t.usd; else w.noUsd += t.usd;
      by.set(t.wallet, w);
    }
    for (const w of [...by.values()].sort((x, y) => y.usd24 - x.usd24).slice(0, 12)) {
      const info = wallets.get(w.address);
      walletRows.push({ ...w, usd24: round(w.usd24), yesUsd: round(w.yesUsd), noUsd: round(w.noUsd), profile: info && !info.error ? { ...M.walletTraits(info, now), marketsTraded: info.marketsTraded, focusShare: round(info.focusShare, 3), allTimePnl: info.allTimePnl } : null });
    }
  }
  return { count7d: trades.length, recent: trades.slice(0, 40), largest, daily, walletRows, walletSet };
}

// Direction of the evidence: the net side of large recent trades, or of 24h flow.
function directionOf(an) {
  const large = an.assessment.large || [];
  const usd = large.reduce((s, t) => s + t.dir * t.usd, 0);
  if (usd) return Math.sign(usd);
  const flow = an.assessment.factors.find((f) => f.key === 'directionalFlow');
  return flow && flow.value ? Math.sign(flow.value) : 0;
}

function compactOf(an) {
  const a = an.assessment;
  const r = an.row || {};
  const top = (a.large || [])[0] || null;
  const factor = (k) => a.factors.find((f) => f.key === k) || {};
  const liq = factor('bookImbalance').metrics ? round((factor('bookImbalance').metrics.bidUsd || 0) + (factor('bookImbalance').metrics.askUsd || 0)) : null;
  return {
    id: an.id, venue: an.venue, ticker: an.ticker, scannedAt: an.now,
    label: r.label || an.ticker, eventTitle: r.eventTitle || '', event: r.event || null, multi: !!r.multi, category: r.category || 'Other',
    mid: r.mid ?? null, ch24: r.ch24 ?? null, vol24: r.vol24 ?? null, volUnit: r.volUnit || null, usd24: r.usd24 ?? null, closes: r.closes ?? null,
    liquidityUsd: liq,
    score: a.score, confidence: a.confidence, coverage: a.coverage, types: a.types, triggered: a.triggered,
    contributions: a.contributions.slice(0, 4), missing: a.missing.map((x) => x.key),
    signal: M.isSignal(a), direction: directionOf(an),
    largest: top ? { usd: round(top.usd), z: round(top.z, 1), dir: top.dir, t: top.t, wallet: top.wallet } : null,
    detectedAt: null,
  };
}

function remember(an) {
  state.analyses.delete(an.id);
  state.analyses.set(an.id, an);
  while (state.analyses.size > 60) state.analyses.delete(state.analyses.keys().next().value);
}

// Records a detection the first time a market becomes a signal (again after 6 hours without one).
function record(c, prev) {
  if (c.signal) {
    // Still flagged since the last scan: keep the original detection time.
    if (prev && prev.signal && prev.detectedAt) { c.detectedAt = prev.detectedAt; return; }
    const last = [...state.detections].reverse().find((d) => d.marketId === c.id);
    // Flagged again within 6 hours of an earlier detection: count it as the same episode.
    if (last && c.scannedAt - last.t <= 6 * HOUR) { c.detectedAt = last.t; return; }
    c.detectedAt = c.scannedAt;
    state.detections.push({ id: `${c.id}@${c.scannedAt}`, marketId: c.id, t: c.scannedAt, score: c.score, confidence: c.confidence, types: c.types, mid: c.mid, dir: c.direction, follow: {} });
  } else if (c.score < M.ELEVATED_MIN && c.mid != null && Math.random() < 0.15) {
    state.controls.push({ id: `${c.id}@${c.scannedAt}`, marketId: c.id, t: c.scannedAt, score: c.score, mid: c.mid, dir: c.direction || 1, follow: {} });
  }
}

// Fills in how detected (and control) markets moved 1, 6 and 24 hours later.
function followUp() {
  const now = Date.now();
  for (const list of [state.detections, state.controls]) {
    for (const d of list) {
      if (d.mid == null) continue;
      for (const [k, h] of [['h1', 1], ['h6', 6], ['h24', 24]]) {
        if (d.follow[k] !== undefined || now - d.t < h * HOUR) continue;
        if (now - d.t > (h + 6) * HOUR) { d.follow[k] = null; continue; } // too late to measure fairly
        const r = H.rowById(d.marketId);
        d.follow[k] = r && r.mid != null ? round(r.mid - d.mid, 2) : null;
      }
    }
  }
}

export function validation() {
  const bands = [['40–59', 40, 59], ['60–79', 60, 79], ['80–100', 80, 100]];
  const summarize = (list) => {
    const out = {};
    for (const k of ['h1', 'h6', 'h24']) {
      const xs = list.filter((d) => d.follow && d.follow[k] != null);
      const signed = xs.map((d) => (d.dir || 1) * d.follow[k]);
      const abs = xs.map((d) => Math.abs(d.follow[k]));
      out[k] = {
        n: xs.length,
        meanAbsMove: xs.length ? round(abs.reduce((a, b) => a + b, 0) / xs.length, 2) : null,
        meanSignedMove: xs.length ? round(signed.reduce((a, b) => a + b, 0) / xs.length, 2) : null,
        hitRate: xs.length ? round(signed.filter((s) => s >= 2).length / xs.length, 3) : null,
      };
    }
    return out;
  };
  return {
    note: 'Forward check, accumulating since DIINE started: how far flagged markets moved afterwards in the direction of the flagged activity, against a random sample of scanned markets that were not flagged. Moves are Yes midpoints in percentage points from Banthom’s market snapshot.',
    since: Math.min(...[...state.detections, ...state.controls].map((d) => d.t), Date.now()),
    bands: bands.map(([label, lo, hi]) => ({ label, ...summarize(state.detections.filter((d) => d.score >= lo && d.score <= hi)) })),
    all: summarize(state.detections),
    control: summarize(state.controls),
    detections: state.detections.length, controls: state.controls.length,
  };
}

// ---------------------------------------------------------------- Opportunities
const oppId = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 14);
const marketsOf = (rows) => rows.filter(Boolean).map((r) => ({ id: r.id, venue: r.venue, label: r.label, eventTitle: r.eventTitle, multi: r.multi, bid: r.bid, ask: r.ask, mid: r.mid, closes: r.closes, category: r.category }));

function confidenceOf(ev) {
  if (ev.class === 'executable') return 'High';
  if (ev.class === 'potential') return ev.booksFresh && ev.feesModeled ? 'Medium' : 'Low';
  return 'Low';
}

async function feeOf(venue, ticker) {
  try { return await V[venue].mod.feeInfo(ticker); } catch { return venue === 'kalshi' ? { type: 'quadratic', multiplier: 1, estimated: true } : { rate: 0.05, exponent: 1, enabled: true, estimated: true }; }
}

async function evaluatePairOpp(p, linked) {
  const row = H.pairRowOf(p);
  if (!row) return null;
  const now = Date.now();
  const lag = O.propagationLag(row);
  const [kb, pb] = await Promise.all([
    tracked('kalshi-book', V.kalshi.mod.orderbook(row.k.ticker, { research: true, depth: 20 })).catch(() => null),
    tracked('polymarket-book', V.polymarket.mod.orderbook(row.p.ticker, { research: true, depth: 20 })).catch(() => null),
  ]);
  const ev = kb && pb ? O.evaluatePair({ ...row, status: row.status }, { kalshi: kb, polymarket: pb }, { kalshi: await feeOf('kalshi', row.k.ticker), polymarket: await feeOf('polymarket', row.p.ticker) }, { now }) : null;
  const out = [];
  const base = { markets: marketsOf([row.k, row.p]), venues: ['kalshi', 'polymarket'], pairId: row.id, pairStatus: row.status, title: row.k.multi ? `${row.k.eventTitle}: ${row.k.label}` : row.k.eventTitle, evaluatedAt: now, linkedSignal: linked || null };
  if (ev && ev.class) {
    out.push({ ...base, id: oppId(`pair:${row.id}`), kind: 'pair', class: ev.class, classLabel: ev.classLabel, compatibility: ev.compatibility, priceDiffPp: ev.gapPp,
      netUsd: ev.netUsd, capitalUsd: ev.capitalUsd, returnPct: ev.returnPct, annualizedPct: ev.annualizedPct, lockupDays: ev.lockupDays, sets: ev.best ? ev.best.sets : 0,
      maxLossUsd: ev.maxLossIfDifferentUsd, confidence: confidenceOf(ev), risks: [...ev.reasons, ...O.RESTRICTIONS], detail: ev });
  }
  if (lag) {
    out.push({ ...base, id: oppId(`lag:${row.id}`), kind: 'lag', class: 'statistical', classLabel: O.CLASSES.statistical, compatibility: row.status === 'verified' ? 'Verified by a reviewer as the same question' : 'Suggested from matching titles; not verified',
      priceDiffPp: row.gap, netUsd: null, capitalUsd: null, sets: 0, confidence: 'Low', risks: [...lag.reasons, 'Not a hedged trade: one leg only, so the full stake is at risk.'], detail: lag });
  }
  if (!out.length && linked) {
    out.push({ ...base, id: oppId(`sig:${row.id}`), kind: 'signal', class: 'signal', classLabel: O.CLASSES.signal, compatibility: row.status === 'verified' ? 'Verified by a reviewer as the same question' : 'Suggested from matching titles; not verified',
      priceDiffPp: row.gap, netUsd: ev ? ev.netUsd : null, capitalUsd: null, sets: 0, confidence: 'Low',
      risks: [`DIINE flagged unusual activity on ${linked}. The paired market was checked: ${ev ? 'no set of orders is profitable after fees' : 'an order book could not be fetched'}.`], detail: ev || null });
  }
  return out;
}

async function evaluateBasketOpp(venue, eventTicker, linked) {
  const s = H.snapshotOf(venue);
  const e = s.events.get(eventTicker);
  const tickers = s.byEvent.get(eventTicker) || [];
  if (!e || !e.exclusive || tickers.length < 2 || tickers.length > 12) return [];
  const rows = tickers.map((t) => H.rowById(`${venue}:${t}`)).filter(Boolean);
  if (rows.length !== tickers.length) return [];
  const books = {};
  for (const r of rows) {
    const b = await tracked(`${venue}-book`, V[venue].mod.orderbook(r.ticker, { research: true, depth: 20 })).catch(() => null);
    if (!b) return [];
    books[r.id] = b;
  }
  const fee = await feeOf(venue, rows[0].ticker);
  const ev = O.evaluateBasket(e, rows, books, fee, { venue, now: Date.now() });
  const base = { markets: marketsOf(rows), venues: [venue], eventId: `${venue}:${eventTicker}`, title: e.title, evaluatedAt: Date.now(), linkedSignal: linked || null };
  if (ev.class) {
    return [{ ...base, id: oppId(`basket:${venue}:${eventTicker}`), kind: 'basket', class: ev.class, classLabel: ev.classLabel, compatibility: ev.compatibility,
      priceDiffPp: ev.sumBidsCents != null && ev.sumBidsCents > 100 ? round(ev.sumBidsCents - 100, 2) : ev.sumAsksCents != null ? round(100 - ev.sumAsksCents, 2) : null,
      netUsd: ev.netUsd, capitalUsd: ev.capitalUsd, returnPct: ev.returnPct, annualizedPct: ev.annualizedPct, lockupDays: ev.lockupDays, sets: ev.best ? ev.best.sets : 0,
      maxLossUsd: ev.maxLossIfDifferentUsd, confidence: confidenceOf(ev), risks: [...ev.reasons, ...O.RESTRICTIONS.slice(venue === 'kalshi' ? 1 : 0, venue === 'kalshi' ? 2 : 1)], detail: ev }];
  }
  if (linked) {
    return [{ ...base, id: oppId(`sig:${venue}:${eventTicker}`), kind: 'signal', class: 'signal', classLabel: O.CLASSES.signal, compatibility: ev.compatibility,
      priceDiffPp: null, netUsd: null, capitalUsd: null, sets: 0, confidence: 'Low', risks: [`DIINE flagged unusual activity on ${linked}. The other outcomes of this event were checked: no set of orders is profitable after fees.`], detail: ev }];
  }
  return [];
}

// Screens exclusive events on top-of-book prices before fetching any order book.
function basketCandidates(venue, n) {
  if (!n) return [];
  const s = H.snapshotOf(venue);
  const out = [];
  for (const [et, tickers] of s.byEvent) {
    if (tickers.length < 2 || tickers.length > 12) continue;
    const e = s.events.get(et);
    if (!e || !e.exclusive) continue;
    let bids = 0;
    let asks = 0;
    let ok = true;
    for (const t of tickers) {
      const m = s.markets.get(t);
      if (!m || m.bid == null || m.ask == null) { ok = false; break; }
      bids += m.bid;
      asks += m.ask;
    }
    if (!ok) continue;
    const edge = Math.max(bids - 100, 100 - asks);
    if (edge > 0.5) out.push({ et, edge });
  }
  return out.sort((a, b) => b.edge - a.edge).slice(0, n).map((x) => x.et);
}

async function opportunityPass(signalIds) {
  const next = new Map();
  const add = (list) => { for (const o of list || []) if (o) next.set(o.id, o); };
  // Pairs: every verified pair, the most active suggested ones, and pairs of flagged markets.
  if (matcher && V.kalshi.enabled && V.polymarket.enabled) {
    const all = matcher.pairs();
    const linkedBy = new Map();
    for (const id of signalIds) { const p = matcher.forMarket(id); if (p) linkedBy.set(p.id, id); }
    const rows = all.map((p) => ({ p, r: H.pairRowOf(p) })).filter((x) => x.r);
    const chosen = new Map();
    for (const x of rows) if (linkedBy.has(x.p.id)) chosen.set(x.p.id, x.p);
    for (const x of rows.filter((x) => x.r.status === 'verified').slice(0, 15)) chosen.set(x.p.id, x.p);
    for (const x of rows.sort((a, b) => b.r.activity - a.r.activity)) { if (chosen.size >= CONFIG.pairsPerCycle + linkedBy.size) break; chosen.set(x.p.id, x.p); }
    for (const p of chosen.values()) {
      try { add(await evaluatePairOpp(p, linkedBy.get(p.id))); } catch (err) { state.lastErrors.push({ at: Date.now(), where: `pair ${p.id}`, message: err.message }); }
    }
  }
  // Exclusive events: screened on top-of-book, plus events of flagged markets.
  for (const venue of H.enabledVenues()) {
    const linked = new Map();
    for (const id of signalIds) {
      if (!id.startsWith(`${venue}:`)) continue;
      const c = state.scanned.get(id);
      if (c && c.event && c.multi) linked.set(c.event, id);
    }
    const ets = new Set([...linked.keys(), ...basketCandidates(venue, CONFIG.basketsPerCycle)]);
    for (const et of ets) {
      try { add(await evaluateBasketOpp(venue, et, linked.get(et))); } catch (err) { state.lastErrors.push({ at: Date.now(), where: `event ${et}`, message: err.message }); }
    }
  }
  state.opportunities = next;
  state.lastOpportunityAt = Date.now();
  state.lastErrors = state.lastErrors.slice(-20);
}

// ---------------------------------------------------------------- Cycle
async function scanVenue(venue) {
  const list = candidates(venue, CONFIG.perCycle[venue]);
  let walletsLeft = venue === 'polymarket' ? CONFIG.walletsPerCycle : 0;
  for (const c of list) {
    try {
      const an = await analyze(venue, c.ticker, { research: true, walletBudget: Math.min(3, walletsLeft) });
      walletsLeft -= an.walletsUsed;
      const prev = state.scanned.get(an.id);
      const comp = compactOf(an);
      comp.reason = c.reason;
      record(comp, prev);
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
  try {
    const venues = H.enabledVenues().filter((v) => CONFIG.perCycle[v] > 0);
    const counts = await Promise.all(venues.map((v) => scanVenue(v)));
    followUp();
    // Keep 30 days of detections and control observations in memory (the file keeps the same, capped).
    const cutoff = t0 - 30 * DAY;
    state.detections = state.detections.filter((d) => d.t >= cutoff).slice(-5000);
    state.controls = state.controls.filter((d) => d.t >= cutoff).slice(-3000);
    // Forget assessments older than two days.
    for (const [id, a] of state.scanned) if (t0 - a.scannedAt > 2 * DAY) state.scanned.delete(id);
    const signals = [...state.scanned.values()].filter((a) => a.signal).map((a) => a.id);
    for (const id of signals) prioritize(id);
    await opportunityPass(signals);
    state.cycle++;
    state.lastScanAt = Date.now();
    state.lastScanMs = state.lastScanAt - t0;
    await save();
    const byClass = {};
    for (const o of state.opportunities.values()) byClass[o.class] = (byClass[o.class] || 0) + 1;
    console.log(`[diine] cycle ${state.cycle}: scanned ${venues.map((v, i) => `${counts[i]} ${v}`).join(', ')} in ${(state.lastScanMs / 1000).toFixed(0)}s; ${signals.length} active signals; opportunities ${JSON.stringify(byClass)}; ${state.detections.length} detections on file`);
  } catch (err) {
    state.lastErrors.push({ at: Date.now(), where: 'cycle', message: err.message });
    console.warn(`[diine] cycle failed: ${err.message}`);
  } finally {
    state.running = false;
  }
}

let started = false;
export function init(hub, venues, pairFinder) { H = hub; V = venues; matcher = pairFinder; }
export function start() {
  if (started || !CONFIG.enabled) return;
  started = true;
  load();
  console.log(`[diine] scanner on: every ${CONFIG.scanSeconds}s, up to ${CONFIG.perCycle.kalshi} Kalshi and ${CONFIG.perCycle.polymarket} Polymarket markets per cycle; history in ${CONFIG.file}`);
  (async () => {
    // Wait for both collectors' first pass, so candidates come from complete snapshots.
    const t0 = Date.now();
    while (Date.now() - t0 < 15 * 60e3 && H.enabledVenues().some((v) => !H.snapshotOf(v).lastPassAt)) await sleep(5000);
    // …and for the pair finder's first build, so the opportunity pass sees cross-venue pairs.
    while (matcher && Date.now() - t0 < 20 * 60e3 && !matcher.status().builtAt) await sleep(5000);
    await sleep(Math.max(0, CONFIG.firstScanDelayMs - (Date.now() - t0)));
    for (;;) {
      const t = Date.now();
      await cycle();
      await sleep(Math.max(30e3, CONFIG.scanSeconds * 1000 - (Date.now() - t)));
    }
  })();
}

// ---------------------------------------------------------------- Read APIs
export function status() {
  const snapTotals = Object.fromEntries(H.enabledVenues().map((v) => [v, H.snapshotOf(v).markets.size]));
  const sig = [...state.scanned.values()].filter((a) => a.signal);
  const byClass = { executable: 0, potential: 0, statistical: 0, signal: 0 };
  for (const o of state.opportunities.values()) byClass[o.class] = (byClass[o.class] || 0) + 1;
  const collectorsReady = H.enabledVenues().every((v) => H.snapshotOf(v).lastPassAt);
  const stale = state.lastScanAt && Date.now() - state.lastScanAt > 3 * CONFIG.scanSeconds * 1000;
  return {
    enabled: CONFIG.enabled,
    monitoring: !CONFIG.enabled ? 'off' : !state.lastScanAt ? (collectorsReady ? 'starting' : 'waiting for venue data') : stale ? 'delayed' : state.running ? 'scanning' : 'monitoring',
    model: M.MODEL_VERSION,
    startedAt: state.startedAt, cycle: state.cycle, lastScanAt: state.lastScanAt, lastScanSeconds: state.lastScanMs == null ? null : Math.round(state.lastScanMs / 1000),
    nextScanAt: state.lastScanAt ? state.lastScanAt + CONFIG.scanSeconds * 1000 : null,
    trackedMarkets: snapTotals, scannedMarkets: state.scanned.size,
    activeSignals: sig.length, elevated: [...state.scanned.values()].filter((a) => !a.signal && a.score >= M.ELEVATED_MIN).length,
    opportunities: byClass, lastOpportunityAt: state.lastOpportunityAt,
    detectionsOnFile: state.detections.length, saveError: state.saveError,
    sources: state.sources, recentErrors: state.lastErrors.slice(-5),
    config: { scanSeconds: CONFIG.scanSeconds, perCycle: CONFIG.perCycle, minUsd24: CONFIG.minUsd24, signalMin: M.SIGNAL_MIN, elevatedMin: M.ELEVATED_MIN },
    weights: M.WEIGHTS, factors: M.FACTOR_INFO,
  };
}

const num = (v) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
export function signals(params) {
  const q = String(params.get('q') || '').trim().toLowerCase().slice(0, 120);
  const venue = params.get('venue');
  const category = params.get('category');
  const minScore = num(params.get('minScore')) ?? M.ELEVATED_MIN;
  const minUsd = num(params.get('minUsd'));
  const minLiq = num(params.get('minLiq'));
  const hours = num(params.get('hours'));
  const type = params.get('type');
  const conf = params.get('confidence');
  const sort = ['score', 'detectedAt', 'scannedAt', 'usd24', 'ch24', 'mid', 'liquidityUsd', 'label'].includes(params.get('sort')) ? params.get('sort') : 'score';
  const dir = params.get('dir') === 'asc' ? 1 : -1;
  const limit = Math.min(500, Math.max(1, num(params.get('limit')) || 100));
  const offset = Math.max(0, num(params.get('offset')) || 0);
  const now = Date.now();
  const terms = q.split(/\s+/).filter(Boolean);
  const confRank = { Insufficient: 0, Low: 1, Medium: 2, High: 3 };
  let rows = [...state.scanned.values()].filter((a) => a.score >= minScore
    && (!venue || venue === 'all' || a.venue === venue)
    && (!category || category === 'all' || a.category === category)
    && (minUsd == null || (a.usd24 ?? 0) >= minUsd)
    && (minLiq == null || (a.liquidityUsd ?? 0) >= minLiq)
    && (hours == null || now - (a.detectedAt || a.scannedAt) <= hours * HOUR)
    && (!type || type === 'all' || a.types.includes(type))
    && (!conf || conf === 'all' || (confRank[a.confidence] ?? 0) >= (confRank[conf] ?? 0))
    && (!terms.length || terms.every((t) => `${a.eventTitle} ${a.label} ${a.ticker}`.toLowerCase().includes(t))));
  const val = (a) => (sort === 'label' ? `${a.eventTitle} ${a.label}`.toLowerCase() : sort === 'ch24' ? Math.abs(a.ch24 ?? 0) : sort === 'detectedAt' ? a.detectedAt || a.scannedAt : a[sort] ?? -Infinity);
  rows.sort((a, b) => { const x = val(a); const y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * dir || b.score - a.score; });
  const cats = new Map();
  for (const a of state.scanned.values()) cats.set(a.category, (cats.get(a.category) || 0) + 1);
  return {
    status: status(), matched: rows.length, offset, limit, rows: rows.slice(offset, offset + limit),
    categories: [...cats].sort((a, b) => b[1] - a[1]).map(([label, n]) => ({ label, n })),
    types: Object.values(M.FACTOR_INFO).map((f) => f.type),
  };
}

// The full analysis of one market for its DIINE page. Re-scans when older than `maxAgeMs` or asked to.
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
      pending.set(id, analyze(venue, ticker, { research: false, walletBudget: 4 }).finally(() => pending.delete(id)));
    }
    an = await pending.get(id);
    const prev = state.scanned.get(id);
    const comp = compactOf(an);
    comp.reason = 'requested';
    if (an.row) { record(comp, prev); state.scanned.set(id, comp); }
    remember(an);
  }
  return present(an);
}

function present(an) {
  const a = an.assessment;
  const comp = state.scanned.get(an.id) || compactOf(an);
  const dg = an.digest;
  const markers = (a.large || []).slice(0, 8).map((t, i) => ({ id: `L${i}`, t: t.t, kind: 'trade', label: `${t.dir > 0 ? 'Yes' : 'No'} buy $${Math.round(t.usd).toLocaleString('en-US')}` }));
  const detections = state.detections.filter((d) => d.marketId === an.id).slice(-10);
  for (const d of detections) if (d.t >= an.now - 7 * DAY) markers.push({ id: `D${d.t}`, t: d.t, kind: 'detection', label: `DIINE ${d.score}` });
  markers.sort((x, y) => x.t - y.t);
  const timeline = [
    ...(a.large || []).slice(0, 8).map((t) => ({ t: t.t, kind: 'trade', text: `Large ${t.dir > 0 ? 'Yes' : 'No'} buy: $${Math.round(t.usd).toLocaleString('en-US')} at ${round(t.price, 1)}¢${t.wallet ? ` by ${t.wallet.slice(0, 6)}…${t.wallet.slice(-4)}` : ''}`, tx: t.tx })),
    ...detections.map((d) => ({ t: d.t, kind: 'detection', text: `DIINE flagged this market (score ${d.score}, ${d.confidence} confidence)` })),
    ...(an.closes ? [{ t: an.closes, kind: 'close', text: 'Scheduled close' }] : []),
  ].sort((x, y) => x.t - y.t);
  const opps = [...state.opportunities.values()].filter((o) => o.markets.some((m) => m.id === an.id));
  const pair = H.pairForMarket(an.id);
  const s = H.snapshotOf(an.venue);
  const m = s.markets.get(an.ticker);
  const siblings = m ? (s.byEvent.get(m.event) || []).filter((t) => t !== an.ticker).map((t) => H.rowById(`${an.venue}:${t}`)).filter(Boolean).sort((x, y) => (y.usd24 || 0) - (x.usd24 || 0)).slice(0, 8) : [];
  return {
    id: an.id, venue: an.venue, ticker: an.ticker, analyzedAt: an.now, row: an.row, conditionId: an.conditionId || null,
    assessment: { ...comp, factors: a.factors.map((f) => ({ ...f, evidence: (f.evidence || []).slice(0, 5) })), contributions: a.contributions, missing: a.missing },
    trades: { count7d: dg.count7d, truncated: an.truncated, recent: dg.recent, largest: dg.largest, daily: dg.daily },
    history: an.points ? { points: an.points, from: an.now - 7 * DAY, to: an.now, markers } : null,
    book: an.book ? { bids: an.book.bids.slice(0, 10), asks: an.book.asks.slice(0, 10), observedAt: an.book.observedAt } : null,
    wallets: dg.walletRows,
    related: { pair, siblings },
    opportunities: opps,
    detections,
    timeline,
    explanation: explain(an, comp),
    sources: an.sources,
    errors: an.errors,
    newsSource: null,
  };
}

// Plain-language explanation built only from the evidence above, with numbered source references.
function explain(an, comp) {
  const a = an.assessment;
  const cite = (label) => { const s = an.sources.find((x) => x.label.toLowerCase().includes(label)); return s ? s.n : null; };
  const srcFor = { tradeSize: 'trades', volumeSpike: an.venue === 'kalshi' ? 'candlesticks' : 'trades', priceMove: an.venue === 'kalshi' ? 'candlesticks' : 'price history', walletProfile: 'wallet', walletConcentration: 'trades', directionalFlow: 'trades', preRepricing: 'trades', lateTrading: 'trades', bookImbalance: 'order book' };
  const points = a.factors.filter((f) => f.available && f.strength >= 0.35 && f.detail).sort((x, y) => y.strength * y.weight - x.strength * x.weight).slice(0, 5)
    .map((f) => ({ factor: f.key, label: f.label, text: f.detail, cites: [cite(srcFor[f.key]), f.key === 'preRepricing' ? cite(an.venue === 'kalshi' ? 'candlesticks' : 'price history') : null].filter(Boolean), retrospective: !!f.retrospective }));
  const lead = !points.length
    ? `DIINE scored this market ${a.score}/100 (${a.confidence.toLowerCase()} confidence). Nothing in the available data stands out strongly.`
    : `DIINE scored this market ${a.score}/100 with ${a.confidence.toLowerCase()} confidence. The score comes mainly from ${points.slice(0, 3).map((p) => p.label.toLowerCase()).join(', ')}.`;
  const caveats = [...new Set(points.flatMap((p) => M.ALTERNATIVES[p.factor] || []))].slice(0, 6);
  return {
    generatedBy: 'rules', lead, points, caveats,
    limits: [
      ...a.missing.map((x) => `${x.label}: ${x.reason}`),
      'No news or announcement feed is connected yet, so DIINE cannot check whether public information explains the activity.',
      'This is a statistical research signal, not evidence of wrongdoing by anyone.',
    ],
  };
}

export function walletInfo(address) {
  const a = address.toLowerCase();
  const involved = [...state.analyses.values()].filter((an) => an.venue === 'polymarket' && an.digest.walletSet.has(a))
    .map((an) => ({ marketId: an.id, label: an.row ? an.row.label : an.ticker, eventTitle: an.row ? an.row.eventTitle : '', score: an.assessment.score, large: (an.assessment.large || []).filter((t) => t.wallet === a).map((t) => ({ t: t.t, usd: round(t.usd), dir: t.dir, z: round(t.z, 1), tx: t.tx })) }));
  return { diineMarkets: involved };
}

export function opportunities(params) {
  const cls = params.get('class');
  const venue = params.get('venue');
  const q = String(params.get('q') || '').toLowerCase().trim();
  const marketId = params.get('market');
  let rows = [...state.opportunities.values()].filter((o) => (!cls || cls === 'all' || o.class === cls)
    && (!venue || venue === 'all' || o.venues.includes(venue))
    && (!marketId || o.markets.some((m) => m.id === marketId))
    && (!q || `${o.title} ${o.markets.map((m) => `${m.eventTitle} ${m.label}`).join(' ')}`.toLowerCase().includes(q)));
  const rank = { executable: 0, potential: 1, statistical: 2, signal: 3 };
  rows.sort((a, b) => rank[a.class] - rank[b.class] || (b.netUsd ?? -1) - (a.netUsd ?? -1) || Math.abs(b.priceDiffPp ?? 0) - Math.abs(a.priceDiffPp ?? 0));
  return { status: status(), matched: rows.length, rows: rows.slice(0, 300).map(({ detail, ...o }) => o), classes: O.CLASSES };
}
export const opportunity = (id) => state.opportunities.get(id) || null;

// Test hook: run one cycle now.
export const runCycle = () => cycle();
