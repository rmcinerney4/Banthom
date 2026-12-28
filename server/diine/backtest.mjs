// DIINE backtest: replays the current model (0.2, server/diine/detect.mjs) and the legacy model (0.1,
// server/diine/model.mjs) over recently resolved Kalshi and Polymarket markets, at checkpoints every six
// hours through each market's last five days, using only trades made before each checkpoint. Then it
// scores every flag against what happened next: later prices, the result, and whether the flag came
// after the outcome was already priced in.
//
// What the replay can't see: historical order books (book-based checks are skipped), wallet profiles as
// they stood at the time (wallet and co-timed-wallet evidence is skipped; trade-level wallet addresses are
// used), and the other venue's prices. Price paths are rebuilt from the trades (hourly volume-weighted
// Yes price, last value carried through quiet hours), not from the venues' quote history.
import fs from 'node:fs';
import path from 'node:path';
import * as M from './model.mjs';
import * as D from './detect.mjs';
import { round, wilson, meanCI } from './stats.mjs';
import { LATE_CENTS } from './validate.mjs';
import { feeCents } from './calibrate.mjs';

const HOUR = 3600e3;
const DAY = 24 * HOUR;
export const REPLAY = { stepHours: 6, spanDays: 5, historyDays: 7, fetchDays: 12 };

// Hourly Yes price from trades: volume-weighted within each hour, carried forward through hours without trades.
export function pathFromTrades(trades, from, to) {
  const byHour = new Map();
  for (const t of trades) {
    if (t.t < from || t.t > to || t.priceYes == null) continue;
    const h = Math.floor(t.t / HOUR) * HOUR + HOUR;
    const b = byHour.get(h) || { s: 0, w: 0 };
    b.s += t.priceYes * t.size;
    b.w += t.size;
    byHour.set(h, b);
  }
  const out = [];
  let last = null;
  for (let h = Math.floor(from / HOUR) * HOUR + HOUR; h <= to + HOUR; h += HOUR) {
    const b = byHour.get(h);
    if (b && b.w > 0) last = b.s / b.w;
    if (last != null) out.push({ t: h, v: round(last, 2) });
  }
  return out;
}

// The legacy model's direction: net side of its large trades, else of 24-hour flow (as model 0.1 did).
export function legacyDirection(a) {
  const usd = (a.large || []).reduce((s, t) => s + t.dir * t.usd, 0);
  if (usd) return Math.sign(usd);
  const flow = a.factors.find((f) => f.key === 'directionalFlow');
  return flow && flow.value ? Math.sign(flow.value) : 0;
}

const CLS = ['ordinary', 'suspicious', 'public-info', 'resolved', 'insufficient'];

// One resolved market at every checkpoint. Returns compact rows:
// [t, yesPrice, legacySignal, legacyScore, legacyDir, classIndex, pattern, dir, priority, yesPrice+6h, yesPrice+24h]
function* replaySteps({ venue, trades, truncated = false, closes, category, names, meta = {} }) {
  const asc = [...trades].sort((a, b) => a.t - b.t);
  if (!asc.length || !closes) return;
  const oldest = asc[0].t;
  const pathAll = pathFromTrades(asc, closes - (REPLAY.spanDays + REPLAY.historyDays) * DAY, closes);
  for (let t = closes - REPLAY.spanDays * DAY; t <= closes - HOUR; t += REPLAY.stepHours * HOUR) {
    const from = t - REPLAY.historyDays * DAY;
    const tr = asc.filter((x) => x.t >= from && x.t <= t);
    const pts = pathAll.filter((p) => p.t >= from && p.t <= t);
    if (tr.length < 10 || pts.length < 24) continue;
    const p = pts[pts.length - 1].v;
    const cut = truncated && from < oldest;
    const legacy = M.assess({ venue, now: t, trades: [...tr].reverse(), truncated: cut, candles: null, points: pts, book: null, closes, wallets: new Map() });
    const a = D.analyzeMarket({ venue, now: t, trades: tr, truncated: cut, points: pts, book: null, row: { mid: p, category, closes }, meta: { ...meta, closes }, category, names });
    const later = (h) => { const q = D.priceAt(pathAll, t + h * HOUR); return q == null ? null : round(q, 1); };
    yield [t, round(p, 1), M.isSignal(legacy) ? 1 : 0, legacy.score, legacyDirection(legacy), CLS.indexOf(a.cls), a.pattern, a.direction, a.dims.priority || 0, later(6), later(24)];
  }
}
export const replayMarket = (args) => [...replaySteps(args)];
// The same, giving the event loop a turn between checkpoints so a backtest never stalls page requests.
export async function replayMarketAsync(args) {
  const rows = [];
  for (const r of replaySteps(args)) { rows.push(r); await new Promise((res) => setImmediate(res)); }
  return rows;
}

// ---------------------------------------------------------------- Scoring
const fp = (price, dir) => (dir > 0 ? price : 100 - price);
function score(items) {
  const n = items.length;
  const won = items.filter((x) => x.won).length;
  const late = items.filter((x) => x.flagPrice >= LATE_CENTS).length;
  const w = wilson(won, n);
  const l = wilson(late, n);
  const e = meanCI(items.map((x) => x.edge));
  const m = meanCI(items.map((x) => x.move24).filter((v) => v != null));
  // Simulated net return per dollar of buying the flagged side at the checkpoint price plus a 1¢ half-spread
  // and the venue's taker fee, held to resolution (the replay has no historical books, so the spread is assumed).
  const r = meanCI(items.map((x) => { const cost = Math.min(99.5, x.flagPrice + 1); const tot = cost + feeCents(x.venue, cost, null); return ((x.won ? 100 : 0) - tot) / tot; }));
  return {
    netReturn: { n: r.n, mean: round(r.mean, 4), lo: round(r.lo, 4), hi: round(r.hi, 4) },
    n, agree: n ? round(won / n, 3) : null, agreeLo: round(w[0], 3), agreeHi: round(w[1], 3),
    late: n ? round(late / n, 3) : null, lateLo: round(l[0], 3), lateHi: round(l[1], 3),
    edge: { mean: round(e.mean, 1), lo: round(e.lo, 1), hi: round(e.hi, 1) },
    move24: { n: m.n, mean: round(m.mean, 2), lo: round(m.lo, 2), hi: round(m.hi, 2) },
  };
}

// Flags are counted once per episode: the first flagged checkpoint after an unflagged one.
export function summarizeBacktest(markets) {
  const legacy = [];
  const current = [];
  const control = [];
  const publicInfo = [];
  let checkpoints = 0;
  for (const mk of markets) {
    const outcome = mk.outcome === 'yes' ? 1 : mk.outcome === 'no' ? -1 : 0;
    if (!outcome) continue;
    let prevL = false;
    let prevC = false;
    for (const r of mk.rows) {
      const [t, p, lSig, , lDir, ci, pattern, dir, prio, , p24] = r;
      checkpoints++;
      const item = (d) => {
        const flagPrice = fp(p, d);
        return { t, flagPrice, won: d === outcome, edge: d === outcome ? 100 - flagPrice : -flagPrice, move24: p24 == null ? null : round(d * (p24 - p), 2), venue: mk.venue, prio };
      };
      const lFlag = !!lSig && !!lDir;
      if (lFlag && !prevL) legacy.push(item(lDir));
      prevL = lFlag;
      const cFlag = CLS[ci] === 'suspicious' && !!dir;
      if (cFlag && !prevC) current.push({ ...item(dir), pattern });
      prevC = cFlag;
      if (CLS[ci] === 'ordinary' && dir) control.push(item(dir));
      if (CLS[ci] === 'public-info') publicInfo.push({ flagPrice: Math.max(p, 100 - p) });
    }
  }
  const marketDays = (checkpoints * REPLAY.stepHours) / 24;
  const per = (n) => (marketDays ? round((n / marketDays) * 100, 2) : null);
  return {
    markets: markets.length, checkpoints, marketDays: round(marketDays, 1),
    legacy: { ...score(legacy), per100MarketDays: per(legacy.length) },
    current: { ...score(current), per100MarketDays: per(current.length), byPattern: Object.fromEntries(['unusual-positioning', 'ahead-of-repricing'].map((k) => [k, score(current.filter((x) => x.pattern === k))])) },
    control: score(control),
    publicInfo: { checkpoints: publicInfo.length, nearCertainShare: publicInfo.length ? round(publicInfo.filter((x) => x.flagPrice >= LATE_CENTS).length / publicInfo.length, 3) : null },
    byVenue: Object.fromEntries(['kalshi', 'polymarket'].map((v) => [v, {
      legacy: score(legacy.filter((x) => x.venue === v)), current: score(current.filter((x) => x.venue === v)),
    }])),
  };
}

// ---------------------------------------------------------------- The job
// Runs on the server through the venues' slow research lanes: picks recently resolved markets with the
// most volume (no category above 40%), skips ones already replayed, and keeps the last 600 results.
export function createBacktest({ venues, file, log = console.log, perVenue = 30, maxAgeDays = 14 }) {
  const st = { running: false, lastRunAt: null, lastError: null, markets: [], runs: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    st.markets = Array.isArray(raw.markets) ? raw.markets : [];
    st.runs = Array.isArray(raw.runs) ? raw.runs : [];
    st.lastRunAt = st.runs.length ? st.runs[st.runs.length - 1].at : null;
  } catch (err) { if (err.code !== 'ENOENT') log(`[diine] could not read ${file}: ${err.message}`); }

  const save = async () => {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(`${file}.tmp`, JSON.stringify({ savedAt: Date.now(), runs: st.runs.slice(-60), markets: st.markets.slice(-600) }));
    await fs.promises.rename(`${file}.tmp`, file);
  };

  const pickSome = (list, n) => {
    const done = new Set(st.markets.map((m) => m.id));
    const out = [];
    const perCat = new Map();
    const cap = Math.max(2, Math.ceil(n * 0.4));
    for (const m of list) {
      if (out.length >= n) break;
      const id = `${m.venue}:${m.id}`;
      if (done.has(id) || (perCat.get(m.category) || 0) >= cap) continue;
      perCat.set(m.category, (perCat.get(m.category) || 0) + 1);
      out.push(m);
    }
    return out;
  };

  async function run() {
    if (st.running) return null;
    st.running = true;
    const t0 = Date.now();
    const runInfo = { at: t0, replayed: 0, skipped: 0, errors: [] };
    try {
      const now = Date.now();
      const fromMs = now - maxAgeDays * DAY;
      const toMs = now - HOUR;
      const lists = [];
      if (venues.kalshi && venues.kalshi.enabled) {
        const ks = await venues.kalshi.mod.settledMarkets({ fromMs, toMs, limit: perVenue }).catch((e) => { runInfo.errors.push(`Kalshi listing: ${e.message}`); return []; });
        lists.push(...pickSome(ks.filter((m) => !/^KXMVE/i.test(m.ticker)).map((m) => ({ ...m, venue: 'kalshi' })), perVenue));
      }
      if (venues.polymarket && venues.polymarket.enabled) {
        const ps = await venues.polymarket.mod.closedMarkets({ fromMs, toMs, limit: perVenue }).catch((e) => { runInfo.errors.push(`Polymarket listing: ${e.message}`); return []; });
        lists.push(...pickSome(ps.map((m) => ({ ...m, venue: 'polymarket' })), perVenue));
      }
      for (const m of lists) {
        try {
          const sinceMs = m.closes - REPLAY.fetchDays * DAY;
          const tr = await venues[m.venue].mod.closedTrades(m.id, { sinceMs, untilMs: m.closes, maxPages: 5 });
          const meta = m.venue === 'kalshi' ? { expectedExpiration: m.expectedExpiration } : { gameStart: m.gameStart };
          const rows = await replayMarketAsync({ venue: m.venue, trades: tr.trades, truncated: tr.truncated, closes: m.closes, category: m.category, names: m.names || null, meta });
          st.markets.push({ id: `${m.venue}:${m.id}`, venue: m.venue, label: m.label, eventTitle: m.eventTitle, category: m.category, closes: m.closes, outcome: m.outcome, trades: tr.trades.length, truncated: tr.truncated, rows });
          runInfo.replayed++;
        } catch (err) {
          runInfo.skipped++;
          if (runInfo.errors.length < 10) runInfo.errors.push(`${m.venue}:${m.id}: ${err.message}`);
        }
      }
      st.markets = st.markets.slice(-600);
      runInfo.seconds = Math.round((Date.now() - t0) / 1000);
      st.runs.push(runInfo);
      st.lastRunAt = t0;
      st.lastError = runInfo.errors[0] || null;
      await save().catch((e) => { st.lastError = `save: ${e.message}`; });
      const s = summarizeBacktest(st.markets);
      log(`[diine] backtest: replayed ${runInfo.replayed} resolved markets in ${runInfo.seconds}s (${runInfo.skipped} skipped); on file ${s.markets} markets, ${s.checkpoints} checkpoints · legacy ${s.legacy.n} flags (late ${s.legacy.late}, agree ${s.legacy.agree}, edge ${s.legacy.edge.mean}¢) · model 0.2 ${s.current.n} flags (late ${s.current.late}, agree ${s.current.agree}, edge ${s.current.edge.mean}¢) · control edge ${s.control.edge.mean}¢`);
      return runInfo;
    } catch (err) {
      st.lastError = err.message;
      log(`[diine] backtest failed: ${err.message}`);
      return null;
    } finally {
      st.running = false;
    }
  }

  return {
    run,
    status: () => ({ running: st.running, lastRunAt: st.lastRunAt, lastError: st.lastError, markets: st.markets.length }),
    report: () => ({
      ...summarizeBacktest(st.markets), running: st.running, lastRunAt: st.lastRunAt, lastError: st.lastError, runs: st.runs.slice(-10), replay: REPLAY,
      sample: st.markets.slice(-40).reverse().map((m) => ({ id: m.id, venue: m.venue, label: m.label, eventTitle: m.eventTitle, category: m.category, closes: m.closes, outcome: m.outcome, checkpoints: m.rows.length,
        legacyFlags: m.rows.filter((r) => r[2]).length, currentFlags: m.rows.filter((r) => CLS[r[5]] === 'suspicious').length })),
    }),
  };
}
