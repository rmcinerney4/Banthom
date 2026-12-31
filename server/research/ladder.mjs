// Strike ladders: one event, one underlying, one settlement time, several thresholds (Kalshi's "above $X",
// "below Y%" families). Two engines read them.
//
// 1. No-arbitrage (structural). The probability of "above k" can only fall as k rises. When the Yes ask of a
//    lower strike is below the Yes bid of a higher strike, buying Yes on the lower strike and No on the
//    higher one pays at least $1 whatever happens, for less than $1. That is an arbitrage within one event,
//    with one set of rules and one settlement source, so it needs no model and no validation, only live
//    order books, fees and depth.
// 2. Leave-one-out curve (cross-market, statistical). Each interior strike's probability is estimated from
//    its neighbours only: a weighted straight line through the neighbours' probits (exact when the
//    underlying is normally distributed, a close local approximation otherwise). A market priced away from
//    the curve its neighbours draw is a candidate. Whether such deviations predict outcomes is an empirical
//    question, so this engine stays experimental until the replay of settled ladders validates it.
import { phi, probit, clamp, round } from './math.mjs';
import { feeCents } from '../diine/calibrate.mjs';
import { leagueOf, seriesOf } from '../sports/contracts.mjs';

const ABOVE = new Set(['greater', 'greater_or_equal']);
const BELOW = new Set(['less', 'less_or_equal']);

// The event's markets as a survival curve S(k) = P(X above k), strikes ascending. "Below" ladders are
// mirrored (S = 1 − P(below k)), so one code path serves both; `mirror` says how to map sides back.
// A ladder needs one underlying. Kalshi names a threshold market's subject in the ticker's last part
// ("T7000" for a level of the index; "BAL3" and "CIN14" for two different teams' winning margins): when
// the markets of one event carry different letter prefixes they are different quantities, and sorting
// them by strike into one curve is meaningless (the error behind the Baltimore estimate). Sports events
// are refused outright: their contracts are read by the sports engine, which knows what each one means.
export function underlyingsOf(markets) {
  const pre = new Set();
  for (const m of markets) { const sfx = String(m.ticker || '').split('-').pop(); const a = (/^([A-Z]*)/.exec(sfx) || [null, ''])[1]; pre.add(a); }
  return [...pre];
}
export function buildLadder(markets) {
  const und = underlyingsOf(markets.filter((m) => (ABOVE.has(m.strikeType) && Number.isFinite(m.floorStrike)) || (BELOW.has(m.strikeType) && Number.isFinite(m.capStrike))));
  if (und.length > 1) return { ok: false, mixed: true, reason: `The event's strikes belong to ${und.length} different underlyings (${und.map((u) => u || '(none)').join(', ')}), so they are not one ladder.` };
  const ev = markets[0] && markets[0].event;
  if (ev && leagueOf(seriesOf(ev))) return { ok: false, sports: true, reason: 'Sports contracts are evaluated by the sports engine, not as a strike ladder.' };
  const above = markets.filter((m) => ABOVE.has(m.strikeType) && Number.isFinite(m.floorStrike));
  const below = markets.filter((m) => BELOW.has(m.strikeType) && Number.isFinite(m.capStrike));
  const useAbove = above.length >= below.length;
  const list = useAbove ? above : below;
  if (list.length < 3) return { ok: false, reason: `Only ${list.length} threshold markets with strikes (needs 3).` };
  const active = list.filter((m) => !m.status || m.status === 'active' || m.status === 'open');
  const pts = active.map((m) => {
    const k = useAbove ? m.floorStrike : m.capStrike;
    const bid = useAbove ? m.bid : m.ask != null ? 100 - m.ask : null;
    const ask = useAbove ? m.ask : m.bid != null ? 100 - m.bid : null;
    const bidSize = useAbove ? m.bidSize : m.askSize;
    const askSize = useAbove ? m.askSize : m.bidSize;
    const mid = bid != null && ask != null ? (bid + ask) / 2 : null;
    return { ticker: m.ticker, event: m.event, label: m.label, k, bid, ask, bidSize, askSize, mid, spread: bid != null && ask != null ? ask - bid : null, vol24: m.vol24, oi: m.oi, closes: m.closes, observedAt: m.observedAt };
  }).sort((a, b) => a.k - b.k);
  const ks = new Set();
  const uniq = pts.filter((p) => (ks.has(p.k) ? false : ks.add(p.k)));
  return { ok: uniq.length >= 3, reason: uniq.length >= 3 ? null : 'Fewer than 3 distinct strikes are open.', mirror: !useAbove, points: uniq, event: markets[0] && markets[0].event, closes: markets[0] && markets[0].closes };
}

// Side to buy, in the venue's terms, for a position on the survival curve.
const venueSide = (ladder, sSide) => (ladder.mirror ? (sSide === 'yes' ? 'no' : 'yes') : sSide);

// Every executable monotonicity violation, at the top of the book: buy S-Yes on the lower strike at its ask
// and S-No on the higher strike at 100 − its bid. Payoff is at least 100¢ in every outcome.
export function monotoneArbs(ladder, { multiplier = 1 } = {}) {
  if (!ladder.ok) return [];
  const out = [];
  const P = ladder.points;
  for (let i = 0; i < P.length; i++) {
    const lo = P[i];
    if (lo.ask == null) continue;
    for (let j = i + 1; j < P.length; j++) {
      const hi = P[j];
      if (hi.bid == null || !(hi.bid > lo.ask)) continue;
      const priceA = lo.ask; const priceB = 100 - hi.bid;
      const fees = feeCents('kalshi', priceA, null, { multiplier }) + feeCents('kalshi', priceB, null, { multiplier });
      const cost = priceA + priceB + fees;
      const net = 100 - cost;
      if (!(net > 0)) continue;
      const size = Math.min(lo.askSize || 0, hi.bidSize || 0);
      out.push({
        kind: 'ladder-arb', event: ladder.event,
        legs: [
          { ticker: lo.ticker, label: lo.label, side: venueSide(ladder, 'yes'), price: round(priceA, 2), size: lo.askSize },
          { ticker: hi.ticker, label: hi.label, side: venueSide(ladder, 'no'), price: round(priceB, 2), size: hi.bidSize },
        ],
        strikes: [lo.k, hi.k], grossCents: round(100 - priceA - priceB, 2), feeCents: round(fees, 3), netCents: round(net, 2), topSize: size,
        explanation: `${ladder.mirror ? 'Below' : 'Above'} ${fmtK(lo.k)} can't be less likely than ${ladder.mirror ? 'below' : 'above'} ${fmtK(hi.k)}, yet it is offered at ${round(priceA, 1)}¢ while the other is bid at ${round(hi.bid, 1)}¢.`,
      });
    }
  }
  return out.sort((a, b) => b.netCents - a.netCents);
}
const fmtK = (k) => (Math.abs(k) >= 1000 ? k.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(round(k, 4)));

// Leave-one-out estimate for each interior strike from up to two quoted neighbours on each side.
export function looEstimates(ladder, { maxSpread = 10, neighbours = 2 } = {}) {
  if (!ladder.ok) return [];
  const usable = ladder.points.filter((p) => p.mid != null && p.spread != null && p.spread <= maxSpread && p.mid > 0.5 && p.mid < 99.5);
  const out = [];
  for (let i = 0; i < usable.length; i++) {
    const t = usable[i];
    const left = usable.slice(Math.max(0, i - neighbours), i);
    const right = usable.slice(i + 1, i + 1 + neighbours);
    if (!left.length || !right.length) continue; // ends would be extrapolation
    const nb = [...left, ...right];
    const xs = nb.map((p) => p.k); const zs = nb.map((p) => probit(clamp(p.mid / 100, 0.005, 0.995)));
    const ws = nb.map((p) => 1 / Math.max(1, p.spread) / (1 + Math.abs(p.k - t.k) / Math.max(1e-9, Math.abs(right[0].k - left[left.length - 1].k))));
    const W = ws.reduce((a, b) => a + b, 0);
    const xm = ws.reduce((a, w, j) => a + w * xs[j], 0) / W; const zm = ws.reduce((a, w, j) => a + w * zs[j], 0) / W;
    const sxx = ws.reduce((a, w, j) => a + w * (xs[j] - xm) ** 2, 0); const sxz = ws.reduce((a, w, j) => a + w * (xs[j] - xm) * (zs[j] - zm), 0);
    const b = sxx > 0 ? sxz / sxx : 0;
    const zHat = zm + b * (t.k - xm);
    const resid = nb.length > 2 ? Math.sqrt(ws.reduce((a, w, j) => a + w * (zs[j] - (zm + b * (xs[j] - xm))) ** 2, 0) / W) : 0.08;
    const seZ = Math.max(0.05, resid);
    // A survival curve must not rise: when the neighbours' line slopes upward the ladder is too noisy here.
    if (b > 0) continue;
    const qS = phi(zHat);
    const yesQ = ladder.mirror ? 1 - qS : qS;
    const lo = ladder.mirror ? 1 - phi(zHat + 1.645 * seZ) : phi(zHat - 1.645 * seZ);
    const hi = ladder.mirror ? 1 - phi(zHat - 1.645 * seZ) : phi(zHat + 1.645 * seZ);
    out.push({ ticker: t.ticker, label: t.label, k: t.k, q: round(yesQ, 4), lo: round(lo, 4), hi: round(hi, 4), neighbours: nb.map((p) => ({ ticker: p.ticker, k: p.k, mid: round(ladder.mirror ? 100 - p.mid : p.mid, 2) })),
      marketMid: round(ladder.mirror ? 100 - t.mid : t.mid, 2), deviationCents: round((ladder.mirror ? 100 - t.mid : t.mid) - yesQ * 100, 2), residZ: round(resid, 3) });
  }
  return out;
}

// Replay rows for validation: given one settled event's markets with their prices at time t (bid/ask/mid
// in Yes cents) and results, each interior strike's leave-one-out estimate against how it settled.
export function replayRows(markets, { t, category = 'Other', venue = 'kalshi' }) {
  const ladder = buildLadder(markets.map((m) => ({ ...m, status: 'active' })));
  if (!ladder.ok) return [];
  const est = looEstimates(ladder);
  const byT = new Map(markets.map((m) => [m.ticker, m]));
  const rows = [];
  for (const e of est) {
    const m = byT.get(e.ticker);
    if (!m || (m.result !== 'yes' && m.result !== 'no') || m.mid == null) continue;
    rows.push({ venue, market: m.ticker, event: m.event, category, closes: m.closes, t, pm: m.mid / 100, q: e.q, y: m.result === 'yes' ? 1 : 0, bid: m.bid, ask: m.ask });
  }
  return rows;
}
