// Scoring a candidate. Six separate answers, never folded into one number:
//   1. Event probability: DIINE's probability that the market resolves Yes, with an interval.
//   2. Expected value: per dollar staked on the recommended side at the executable price, after fees.
//   3. Model confidence: whether the engines behind the probability passed out-of-sample validation.
//   4. Evidence quality: how many independent families of evidence agree, how credible and how fresh.
//   5. Execution quality: spread, depth and slippage from the live order book.
//   6. Ranking: a transparent ordering key, the lower bound of expected value times an execution factor.
// A highly probable outcome is not a good investment unless it is cheap: EV, not probability, ranks.
//
// Combining engines without double counting. Engines are grouped into families that share their
// information (cross-market: ladder and other-venue prices; statistical: calibration; fundamental: price
// models; information: official facts, news, smart money). Within a family only the strongest validated
// engine counts. Across families, validated shrinkage weights are added in log-odds and capped at 1 in
// total, so several correlated signals can never push the probability further than one fully trusted
// engine would.
import { clamp, round } from './math.mjs';

const lg = (p) => { const q = clamp(p, 0.003, 0.997); return Math.log(q / (1 - q)); };
const sg = (z) => 1 / (1 + Math.exp(-z));
export const TRUSTED = new Set(['validated', 'structural']);
export const FAMILY_LABEL = { 'cross-market': 'Related markets', statistical: 'Historical calibration', fundamental: 'Price model', information: 'Official information', news: 'News', 'smart-money': 'Smart money' };

export function combine(pm, estimates) {
  const trusted = estimates.filter((e) => TRUSTED.has(e.status) && Number.isFinite(e.q));
  const byFamily = new Map();
  for (const e of trusted) {
    const w = e.status === 'structural' ? 1 : e.publishWeight || 0;
    if (!(w > 0)) continue;
    const cur = byFamily.get(e.family);
    if (!cur || w > cur.w) byFamily.set(e.family, { e, w });
  }
  const parts = [...byFamily.values()];
  const total = parts.reduce((a, x) => a + x.w, 0);
  const scale = total > 1 ? 1 / total : 1;
  const at = (pick) => sg(lg(pm) + parts.reduce((a, x) => a + x.w * scale * pick(x) , 0));
  const p = at((x) => lg(x.e.q) - lg(pm));
  // Interval: each engine's own interval and its fitted-weight range, at their least and most favourable.
  const wr = (x, hi) => (x.e.status === 'structural' ? 1 : x.e.weightRange ? x.e.weightRange[hi ? 1 : 0] : x.w);
  const loP = sg(lg(pm) + parts.reduce((a, x) => a + scale * Math.min(wr(x, 0) * (lg(x.e.lo ?? x.e.q) - lg(pm)), wr(x, 1) * (lg(x.e.lo ?? x.e.q) - lg(pm))), 0));
  const hiP = sg(lg(pm) + parts.reduce((a, x) => a + scale * Math.max(wr(x, 0) * (lg(x.e.hi ?? x.e.q) - lg(pm)), wr(x, 1) * (lg(x.e.hi ?? x.e.q) - lg(pm))), 0));
  return { p: round(p, 4), lo: round(Math.min(p, loP), 4), hi: round(Math.max(p, hiP), 4), families: parts.map((x) => ({ family: x.e.family, engine: x.e.engine, weight: round(x.w * scale, 3) })), moved: parts.length > 0 };
}

const sideP = (p, side) => (side === 'yes' ? p : 1 - p);
export function expectedValue(prob, side, exec) {
  if (!exec || !exec.ok || !exec.fill || !exec.fill.ok) return null;
  const cost = exec.fill.allInCents; // average price plus fee per contract, cents
  const p = sideP(prob.p, side); const pLo = side === 'yes' ? prob.lo : 1 - prob.hi;
  return {
    costCents: round(cost, 2), edgeCents: round(100 * p - cost, 2), edgeLoCents: round(100 * pLo - cost, 2),
    perDollar: round((100 * p - cost) / cost, 4), perDollarLo: round((100 * pLo - cost) / cost, 4),
    grossPerDollar: round((100 * p - exec.fill.avgCents) / exec.fill.avgCents, 4),
  };
}

// Evidence that agrees with the side, by family, and what disagrees.
export function evidenceQuality(cand) {
  const dirOf = (side) => (side === 'yes' ? 1 : -1);
  const want = dirOf(cand.side);
  const pm = cand.market.mid / 100;
  const fam = new Map();
  const against = [];
  for (const e of cand.estimates) {
    if (!Number.isFinite(e.q)) continue;
    const d = Math.sign(e.q - pm);
    if (Math.abs(e.q - pm) < 0.01) continue;
    const item = { family: e.family, engine: e.engine, trusted: TRUSTED.has(e.status), text: e.text };
    if (d === want) { if (!fam.has(e.family) || item.trusted) fam.set(e.family, item); } else against.push(item);
  }
  for (const s of cand.signals || []) {
    const item = { family: s.family, engine: s.engine, trusted: !!s.validated, text: s.text };
    if (s.direction === want) { if (!fam.has(s.family) || item.trusted) fam.set(s.family, item); } else if (s.direction === -want) against.push(item);
  }
  const families = [...fam.values()];
  const trusted = families.filter((f) => f.trusted).length;
  const tiers = (cand.news || []).map((n) => n.tier);
  const bestTier = tiers.length ? Math.min(...tiers) : null;
  let grade = 'D';
  if (trusted >= 2 && !against.some((a) => a.trusted)) grade = 'A';
  else if (trusted >= 1 && families.length >= 2 && !against.some((a) => a.trusted)) grade = 'B';
  else if (families.length >= 1 && !against.some((a) => a.trusted)) grade = 'C';
  return { grade, families, independent: families.length, trustedFamilies: trusted, against, bestTier };
}

const EXEC_FACTOR = { A: 1, B: 0.85, C: 0.6, D: 0.3, F: 0 };
export function scoreCandidate(cand) {
  const pm = cand.market.mid / 100;
  const prob = combine(pm, cand.estimates);
  const exp = cand.estimates.filter((e) => !TRUSTED.has(e.status) && Number.isFinite(e.q));
  const med = (xs) => { const v = [...xs].sort((a, b) => a - b); const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
  const experimental = exp.length ? { q: round(med(exp.map((e) => e.q)), 4), engines: exp.map((e) => ({ engine: e.engine, family: e.family, q: e.q, lo: e.lo, hi: e.hi, status: e.status })) } : null;
  // The side is chosen once, by the candidate's origin; EV is computed for that side at the live price.
  const ev = expectedValue(prob, cand.side, cand.execution);
  const evExp = experimental ? expectedValue({ p: experimental.q, lo: Math.min(...exp.map((e) => e.lo ?? e.q)), hi: Math.max(...exp.map((e) => e.hi ?? e.q)) }, cand.side, cand.execution) : null;
  const trustedEngines = cand.estimates.filter((e) => TRUSTED.has(e.status));
  const modelConfidence = trustedEngines.length
    ? { level: trustedEngines.some((e) => e.status === 'structural') ? 'structural' : 'validated', engines: trustedEngines.map((e) => ({ engine: e.engine, status: e.status, validation: e.validation || null })) }
    : { level: 'experimental', engines: cand.estimates.map((e) => ({ engine: e.engine, status: e.status, validation: e.validation || null })), note: 'No engine behind this candidate has passed out-of-sample validation, so DIINE’s published probability stays at the market price.' };
  const evidence = evidenceQuality(cand);
  const exec = cand.execution || { grade: 'F' };
  const rank = ev && ev.perDollarLo != null ? round(Math.max(0, ev.perDollarLo) * (EXEC_FACTOR[exec.grade] ?? 0), 5) : 0;
  const rankExp = evExp && evExp.perDollarLo != null ? round(Math.max(0, evExp.perDollarLo) * (EXEC_FACTOR[exec.grade] ?? 0), 5) : 0;
  return { probability: prob, experimental, ev, evExperimental: evExp, modelConfidence, evidence, execution: { grade: exec.grade, spread: exec.spread, fill: exec.fill, bookAgeS: exec.bookAgeS }, rank, rankExperimental: rankExp };
}

export function convictionOf(tier, s) {
  if (tier !== 'top') return tier === 'developing' ? 'WATCH' : null;
  const strong = s.evidence.trustedFamilies >= 2 && s.ev && s.ev.perDollarLo >= 0.08 && ['A', 'B'].includes(s.evidence.grade) && ['A', 'B'].includes(s.execution.grade);
  return strong ? 'HIGH' : 'MEDIUM';
}
