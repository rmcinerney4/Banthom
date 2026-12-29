// News-to-market latency: how fast do prediction markets absorb scheduled official releases?
//
// Releases with exact, known times: BLS Consumer Price Index and Employment Situation (8:30 am Eastern,
// from the BLS release calendar) and FOMC statements (from the Federal Reserve's press-release feed).
// Reactor markets: Kalshi markets on the federal funds rate after the next meetings (series KXFED), which
// stay open through these releases and reprice on them. For each release and each reactor market that was
// trading and uncertain (10–90¢) beforehand, 1-minute candles from 30 minutes before to 4 hours after.
//
// Per episode: the move at +1, +2, +5, +15, +30, +60 and +120 minutes as a fraction of the 4-hour move,
// the half-life (first minute at which half the move is done), and whether the move still to come after
// 1, 5 and 15 minutes exceeded the spread plus a fee allowance (a window a fast, informed trader could
// have used). Episodes whose 4-hour move is under 2¢ count as "no material reaction".
//
// This measures the market, not DIINE: whether a latency edge exists at all, and how long it lasts. It
// says nothing yet about whether DIINE could have traded it.
import { median, round } from './math.mjs';

export const CHECKPOINTS = [1, 2, 5, 15, 30, 60, 120];
export const MIN_MOVE = 2;
const M = 60e3;

const midOf = (p) => (p.bid != null && p.ask != null ? (p.bid + p.ask) / 2 : p.last ?? null);
// Price at time t: the latest candle that closed at or before t (forward fill).
function at(points, t) { let v = null; for (const p of points) { if (p.t > t) break; const m = midOf(p); if (m != null) v = { mid: m, spread: p.bid != null && p.ask != null ? p.ask - p.bid : null }; } return v; }

export function episodeOf(points, T, { feeCents = 1 } = {}) {
  const pts = [...points].sort((a, b) => a.t - b.t);
  const pre = at(pts, T - M);
  if (!pre || pre.mid < 10 || pre.mid > 90) return { ok: false, reason: 'Not trading between 10¢ and 90¢ just before the release.' };
  const end = at(pts, T + 240 * M);
  if (!end) return { ok: false, reason: 'No prices after the release.' };
  const final = end.mid - pre.mid;
  const ep = { ok: true, pre: round(pre.mid, 2), preSpread: pre.spread, final: round(final, 2), material: Math.abs(final) >= MIN_MOVE };
  if (!ep.material) return ep;
  const dir = Math.sign(final);
  ep.fractions = {};
  ep.windows = {};
  let half = null;
  for (let mnt = 1; mnt <= 240; mnt++) {
    const v = at(pts, T + mnt * M);
    if (!v) continue;
    const f = ((v.mid - pre.mid) * dir) / Math.abs(final);
    if (half == null && f >= 0.5) half = mnt;
    if (CHECKPOINTS.includes(mnt)) ep.fractions[mnt] = round(f, 3);
    if (mnt === 1 || mnt === 5 || mnt === 15) {
      const remaining = (end.mid - v.mid) * dir;
      ep.windows[mnt] = { remaining: round(remaining, 2), spread: v.spread, tradable: v.spread != null && remaining > v.spread / 2 + feeCents };
    }
  }
  ep.halfLifeMin = half;
  return ep;
}

export function aggregate(episodes) {
  const by = new Map();
  for (const e of episodes) { if (!by.has(e.type)) by.set(e.type, []); by.get(e.type).push(e); }
  const out = [];
  for (const [type, list] of by) {
    const ok = list.filter((e) => e.result && e.result.ok);
    const mat = ok.filter((e) => e.result.material);
    const fr = Object.fromEntries(CHECKPOINTS.map((c) => [c, round(median(mat.map((e) => e.result.fractions[c]).filter((x) => x != null)), 3)]));
    const win = Object.fromEntries([1, 5, 15].map((w) => { const xs = mat.map((e) => e.result.windows[w]).filter(Boolean); return [w, xs.length ? { tradableShare: round(xs.filter((x) => x.tradable).length / xs.length, 3), medianRemaining: round(median(xs.map((x) => x.remaining)), 2), n: xs.length } : null]; }));
    out.push({
      type, releases: new Set(list.map((e) => e.releaseAt)).size, episodes: ok.length, material: mat.length,
      medianMove: round(median(mat.map((e) => Math.abs(e.result.final))), 2), medianHalfLifeMin: round(median(mat.map((e) => e.result.halfLifeMin).filter((x) => x != null)), 1),
      fractions: fr, windows: win,
    });
  }
  return out.sort((a, b) => b.episodes - a.episodes);
}

export function verdictOf(agg) {
  const enough = agg.filter((a) => a.material >= 8);
  if (!enough.length) return { status: 'insufficient', text: `Not enough material reactions measured yet (${agg.reduce((a, b) => a + b.material, 0)} so far; at least 8 per release type are needed for a conclusion).` };
  const best = enough.map((a) => ({ a, share: a.windows[5] ? a.windows[5].tradableShare : 0 })).sort((x, y) => y.share - x.share)[0];
  if (best.share >= 0.5) return { status: 'window', text: `${best.a.type}: in ${Math.round(best.share * 100)}% of material reactions, more than the spread plus fees was still to come 5 minutes after the release (median half-life ${best.a.medianHalfLifeMin} minutes).` };
  return { status: 'fast', text: `Markets absorbed these releases quickly: after 5 minutes, the move still to come exceeded the spread plus fees in at most ${Math.round(best.share * 100)}% of material reactions.` };
}
