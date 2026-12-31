// Deterministic risk controls for DIINE's portfolios.
//
// The limits are read once, from environment variables, when the server starts, and frozen. No model,
// research process, assistant or API call can change them: a model's own settings can only be stricter,
// because every order is sized here and every cap is applied after the model's preference. Changing a
// limit means changing a Railway variable and restarting, which is the owner's decision.
//
// Sizing: fractional Kelly on the lower end of the probability interval, so uncertainty shrinks the stake,
// then every cap in turn (position, correlated group, total exposure, cash reserve, liquidity, count,
// lock-up). Halts: a drawdown circuit breaker that only the owner can clear, and a daily loss limit that
// clears the next Eastern day. Staying in cash is the default whenever any check fails.
import { rng, quantile, round, mean } from '../research/math.mjs';

const env = process.env;
const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
export const RISK = Object.freeze({
  startCash: num(env.DIINE_PAPER_START, 10000, 100, 1e7),
  kellyMax: num(env.DIINE_RISK_KELLY, 0.25, 0, 1),
  maxPositionPct: num(env.DIINE_RISK_POSITION_PCT, 5, 0.1, 50),
  maxGroupPct: num(env.DIINE_RISK_GROUP_PCT, 10, 0.1, 100),
  maxExposurePct: num(env.DIINE_RISK_EXPOSURE_PCT, 50, 1, 100),
  minCashPct: num(env.DIINE_RISK_CASH_PCT, 25, 0, 99),
  maxPositions: num(env.DIINE_RISK_MAX_POSITIONS, 25, 1, 500),
  maxDrawdownPct: num(env.DIINE_RISK_DRAWDOWN_PCT, 15, 1, 100),
  dailyLossPct: num(env.DIINE_RISK_DAILY_LOSS_PCT, 4, 0.5, 100),
  maxLockupDays: num(env.DIINE_RISK_LOCKUP_DAYS, 60, 1, 3650),
  maxDepthShare: num(env.DIINE_RISK_DEPTH_SHARE, 0.25, 0.01, 1),
  minOrderUsd: num(env.DIINE_RISK_MIN_ORDER_USD, 25, 1, 1e6),
  latencyMs: num(env.DIINE_PAPER_LATENCY_MS, 2500, 0, 60000),
  limitSlackCents: num(env.DIINE_PAPER_LIMIT_SLACK_CENTS, 1, 0, 10),
  turbulentScale: num(env.DIINE_RISK_TURBULENT_SCALE, 0.5, 0, 1),
});

// ---------------------------------------------------------------- Correlation groups
// Keys that tie positions to the same underlying event. Positions sharing any key are one group.
const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december';
export function groupKeys(m, { pairId = null } = {}) {
  const keys = new Set();
  if (m.event) keys.add(`event:${m.venue}:${m.event}`);
  if (pairId) keys.add(`pair:${pairId}`);
  const text = `${m.eventTitle || ''} ${m.label || ''} ${m.title || ''}`.toLowerCase();
  const series = String(m.event || m.ticker || '').split('-')[0].toUpperCase();
  const crypto = /^KX(BTC|ETH|SOL|XRP|DOGE)/.exec(series) || /\b(bitcoin|btc|ether|ethereum|solana|xrp|dogecoin)\b/.exec(text);
  const day = m.closes ? new Date(m.closes).toISOString().slice(0, 10) : 'na';
  if (crypto) keys.add(`crypto:${String(crypto[1]).toLowerCase().replace('bitcoin', 'btc').replace(/ether(eum)?/, 'eth')}:${day}`);
  // The release a macro market is about: the month named in its title (with the year named, or else the
  // year it closes), so "December" and "December 2026" on two venues fall in one group.
  const month = new RegExp(`\\b(${MONTHS})\\b`).exec(text);
  const year = /\b(20\d\d)\b/.exec(text);
  const closeYear = m.closes ? new Date(m.closes).toISOString().slice(0, 4) : '';
  const when = month ? `${month[1]}${year ? year[1] : closeYear}` : day;
  if (/\b(fed|fomc|federal funds|interest rates?)\b/.test(text)) keys.add(`macro:fomc:${when}`);
  if (/\b(cpi|inflation|consumer price)\b/.test(text)) keys.add(`macro:cpi:${when}`);
  if (/\b(payrolls?|nonfarm|unemployment rate|jobs report)\b/.test(text)) keys.add(`macro:jobs:${when}`);
  return [...keys];
}
// Connected components of positions that share a key.
export function correlatedGroups(positions) {
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (a, b) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  for (const p of positions) for (const k of p.groups) if (!parent.has(k)) parent.set(k, k);
  for (const p of positions) for (let i = 1; i < p.groups.length; i++) union(p.groups[0], p.groups[i]);
  const comp = new Map();
  for (const p of positions) {
    const root = p.groups.length ? find(p.groups[0]) : `solo:${p.id}`;
    if (!comp.has(root)) comp.set(root, []);
    comp.get(root).push(p);
  }
  return [...comp.entries()].map(([key, list]) => ({ key, positions: list, cost: list.reduce((a, p) => a + p.cost, 0) }));
}
function groupExposureFor(keys, positions) {
  // Cost of every open position connected to any of these keys (through shared keys).
  const set = new Set(keys);
  let grew = true;
  const inGroup = new Set();
  while (grew) {
    grew = false;
    for (const p of positions) {
      if (inGroup.has(p.id)) continue;
      if (p.groups.some((k) => set.has(k))) { inGroup.add(p.id); for (const k of p.groups) if (!set.has(k)) { set.add(k); grew = true; } }
    }
  }
  return [...inGroup].reduce((a, id) => a + positions.find((p) => p.id === id).cost, 0);
}

// ---------------------------------------------------------------- Sizing
// Kelly fraction for a binary contract bought at cost c (fraction of $1, fees included) that pays $1 with
// probability p: f* = (p − c) / (1 − c).
export const kelly = (p, c) => (c > 0 && c < 1 && p > c ? (p - c) / (1 - c) : 0);

export function sizeOrder({ equity, cash, positions, pSideLo, costCents, depth2cUsd, groups, hoursToClose, modelKelly = RISK.kellyMax, regime = 'normal', halted = null }) {
  const caps = [];
  const out = (usd, blocked = null) => ({ usd: round(Math.max(0, usd), 2), blocked, caps, kellyFraction: round(kf, 4), fullKelly: round(full, 4) });
  const c = costCents / 100;
  const full = kelly(pSideLo, c);
  const kf = Math.min(modelKelly, RISK.kellyMax) * full;
  if (halted) return out(0, halted);
  if (!(full > 0)) return out(0, 'No edge at the lower end of the probability interval.');
  if (hoursToClose != null && hoursToClose / 24 > RISK.maxLockupDays) return out(0, `Capital would be locked for ${Math.round(hoursToClose / 24)} days (limit ${RISK.maxLockupDays}).`);
  if (positions.length >= RISK.maxPositions) return out(0, `Already ${positions.length} open positions (limit ${RISK.maxPositions}).`);
  let usd = kf * equity;
  caps.push({ cap: 'fractional Kelly', usd: round(usd, 2), note: `${Math.min(modelKelly, RISK.kellyMax)} × Kelly at ${round(pSideLo * 100, 1)}% vs ${round(costCents, 1)}¢` });
  if (regime === 'turbulent') { usd *= RISK.turbulentScale; caps.push({ cap: 'turbulent regime', usd: round(usd, 2) }); }
  const apply = (name, limit) => { if (usd > limit) { usd = Math.max(0, limit); caps.push({ cap: name, usd: round(usd, 2) }); } };
  apply('position limit', (RISK.maxPositionPct / 100) * equity);
  const exposure = positions.reduce((a, p) => a + p.cost, 0);
  apply('total exposure limit', (RISK.maxExposurePct / 100) * equity - exposure);
  apply('correlated group limit', (RISK.maxGroupPct / 100) * equity - groupExposureFor(groups, positions));
  apply('cash reserve', cash - (RISK.minCashPct / 100) * equity);
  if (depth2cUsd != null) apply('liquidity (share of depth within 2¢)', RISK.maxDepthShare * depth2cUsd);
  if (usd < RISK.minOrderUsd) return out(0, `Size after limits ($${round(usd, 2)}) is below the $${RISK.minOrderUsd} minimum order.`);
  return out(usd);
}

// ---------------------------------------------------------------- Halts
export function haltState(pf, equityNow, now = Date.now()) {
  const breaker = pf.breaker ? JSON.parse(pf.breaker) : null;
  if (breaker && breaker.tripped && !breaker.clearedAt) return { halted: `Drawdown circuit breaker tripped ${new Date(breaker.at).toISOString().slice(0, 16)}Z (${breaker.drawdownPct}% from peak). Only the owner can clear it.`, breaker };
  const dd = pf.peak > 0 ? (1 - equityNow / pf.peak) * 100 : 0;
  if (dd >= RISK.maxDrawdownPct) return { trip: { tripped: true, at: now, drawdownPct: round(dd, 2), peak: pf.peak, equity: round(equityNow, 2) }, halted: `Drawdown of ${round(dd, 1)}% reached the ${RISK.maxDrawdownPct}% limit.` };
  const dayLoss = pf.day_start > 0 ? (1 - equityNow / pf.day_start) * 100 : 0;
  if (dayLoss >= RISK.dailyLossPct) return { halted: `Down ${round(dayLoss, 1)}% today (limit ${RISK.dailyLossPct}%); no new positions until tomorrow (Eastern).` };
  return { halted: null };
}
export const etDayKey = (t = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));

// ---------------------------------------------------------------- Stress tests and simulation
// positions: [{ id, cost, contracts, pSide, pSideLo, groups, markCents, title }]
export function stressTests(positions, equity) {
  const cost = positions.reduce((a, p) => a + p.cost, 0);
  const groups = correlatedGroups(positions);
  const largest = groups.sort((a, b) => b.cost - a.cost)[0];
  const mark = positions.reduce((a, p) => a + (p.markCents != null ? (p.contracts * p.markCents) / 100 : 0), 0);
  const scen = [
    { key: 'all-lose', label: 'Every open position resolves against DIINE', pnl: -cost },
    { key: 'largest-group', label: largest ? `The largest correlated group (${largest.positions.length} position${largest.positions.length === 1 ? '' : 's'}) resolves against DIINE` : 'Largest correlated group resolves against DIINE', pnl: largest ? -largest.cost : 0 },
    { key: 'fire-sale', label: 'Forced exit now at half the best bid', pnl: mark * 0.5 - cost },
  ];
  const shock = monteCarlo(positions, { shift: -0.1, sims: 3000, seed: 3 });
  scen.push({ key: 'probability-shock', label: 'Every probability 10 points worse (Monte Carlo, 5th percentile)', pnl: shock.p5, median: shock.median });
  return scen.map((s) => ({ ...s, pnl: round(s.pnl, 2) ?? 0, equityAfter: round(equity + s.pnl, 2), pctOfEquity: equity > 0 ? round((s.pnl / equity) * 100, 2) : null }));
}
// Settlement P&L distribution. Positions in one correlated group share one random draw (comonotone), a
// conservative stand-in for nested or shared outcomes; independent groups draw separately.
export function monteCarlo(positions, { sims = 5000, seed = 7, shift = 0, useLower = false } = {}) {
  if (!positions.length) return { sims: 0, mean: 0, median: 0, p5: 0, p1: 0, pLoss: 0, es5: 0 };
  const groups = correlatedGroups(positions);
  const r = rng(seed);
  const pnl = [];
  for (let s = 0; s < sims; s++) {
    let tot = 0;
    for (const g of groups) {
      const u = r();
      for (const p of g.positions) {
        const prob = Math.min(1, Math.max(0, (useLower ? p.pSideLo ?? p.pSide : p.pSide) + shift));
        tot += u < prob ? p.contracts - p.cost : -p.cost;
      }
    }
    pnl.push(tot);
  }
  pnl.sort((a, b) => a - b);
  const p5 = quantile(pnl, 0.05);
  const tail = pnl.filter((x) => x <= p5);
  return { sims, mean: round(mean(pnl), 2), median: round(quantile(pnl, 0.5), 2), p5: round(p5, 2), p1: round(quantile(pnl, 0.01), 2), pLoss: round(pnl.filter((x) => x < 0).length / sims, 4), es5: round(mean(tail), 2) };
}
// Probability that equity falls below half its starting value within `bets` future bets, if future bets
// look like past resolved ones (returns per dollar staked) and are sized like the recent average stake.
export function riskOfRuin(returns, stakeShare, { bets = 200, paths = 2000, ruin = 0.5, seed = 5 } = {}) {
  if (returns.length < 20 || !(stakeShare > 0)) return { available: false, reason: `Needs at least 20 resolved positions (has ${returns.length}).` };
  const r = rng(seed);
  let ruined = 0;
  for (let k = 0; k < paths; k++) {
    let eq = 1;
    for (let b = 0; b < bets; b++) { eq += eq * stakeShare * returns[(r() * returns.length) | 0]; if (eq <= ruin) { ruined++; break; } }
  }
  return { available: true, probability: round(ruined / paths, 4), bets, ruinLevel: ruin, stakeShare: round(stakeShare, 4), basedOn: returns.length };
}

// ---------------------------------------------------------------- Market regime
// Median absolute 24-hour price change across liquid markets, kept per Eastern day. Today's level against
// the last 60 days: turbulent above the 90th percentile, calm below the 10th. Needs 20 days of history.
export function regimeOf(history, today) {
  const past = history.filter((h) => h.day !== today.day).slice(-60).map((h) => h.value);
  if (past.length < 20 || today.value == null) return { regime: 'learning', days: past.length, value: today.value, note: `Needs 20 days of history (has ${past.length}).` };
  const hi = quantile(past, 0.9); const lo = quantile(past, 0.1);
  return { regime: today.value > hi ? 'turbulent' : today.value < lo ? 'calm' : 'normal', days: past.length, value: round(today.value, 3), p10: round(lo, 3), p90: round(hi, 3) };
}
export function regimeValue(rows) {
  const xs = rows.filter((r) => r.usd24 >= 1000 && r.ch24 != null && r.mid != null && r.mid > 2 && r.mid < 98).map((r) => Math.abs(r.ch24)).sort((a, b) => a - b);
  return xs.length >= 50 ? xs[xs.length >> 1] : null;
}
