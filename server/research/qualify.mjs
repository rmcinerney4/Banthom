// Qualification: a candidate becomes a recommendation only by passing every gate, and is discarded
// outright by any automatic rejection. The thresholds are starting hypotheses, set in one place, shown on
// the methodology page and adjustable by environment variable; they are never loosened to fill the page.
import { round } from './math.mjs';

const env = process.env;
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
export const GATES = {
  minEdgePP: num(env.DIINE_GATE_EDGE_PP, 5),          // probability minus all-in price, percentage points
  minEV: num(env.DIINE_GATE_EV, 0.08),               // expected return per dollar after costs
  minFamilies: num(env.DIINE_GATE_FAMILIES, 2),      // independent families of evidence that agree
  minDepthUsd: num(env.DIINE_GATE_DEPTH_USD, 500),   // offered within 2¢ of the best price
  maxSpread: num(env.DIINE_GATE_SPREAD_CENTS, 6),
  maxBookAgeS: num(env.DIINE_GATE_BOOK_AGE_S, 180),
  staleNewsH: num(env.DIINE_GATE_NEWS_HOURS, 24),
  minHoursToClose: num(env.DIINE_GATE_MIN_HOURS, 1),
  priceRange: [3, 97],
  stakeUsd: num(env.DIINE_GATE_STAKE_USD, 500),
};

const BASE_GATES = GATES;
const gate = (key, label, ok, text, value = null, threshold = null) => ({ key, label, status: ok === true ? 'pass' : ok === false ? 'fail' : 'unknown', text, value, threshold });

// `gates` overrides thresholds for one model (champion–challenger); the defaults are GATES. A model can set
// requireValidated: false (experimental models that deliberately test unvalidated engines) and
// structuralAlone: true (an official fact counts as enough independent evidence when nothing disagrees
// and the market hasn't priced it).
export function qualify(cand, s, { suspended = new Set(), now = Date.now(), gates: overrides = null } = {}) {
  const GATES = overrides ? { ...BASE_GATES, ...overrides } : BASE_GATES;
  const m = cand.market;
  const ex = cand.execution;
  const fill = ex && ex.fill;
  const hours = m.closes ? (m.closes - now) / 3600e3 : null;
  const sideMid = cand.side === 'yes' ? m.mid : 100 - m.mid;
  const ev = s.ev;
  const edgePP = ev ? ev.edgeCents : null;
  const trusted = s.modelConfidence.level !== 'experimental';
  const engines = s.modelConfidence.engines.map((e) => e.engine);
  const susp = engines.filter((e) => suspended.has(e) || suspended.has(`${e}|${m.category}`));
  const gates = [
    gate('edge', `Edge ≥ ${GATES.minEdgePP} points`, edgePP == null ? null : edgePP >= GATES.minEdgePP, edgePP == null ? 'No executable price.' : `DIINE ${round(100 * (cand.side === 'yes' ? s.probability.p : 1 - s.probability.p), 1)}% against ${round(ev.costCents, 1)}¢ all-in: ${round(edgePP, 1)} points.`, edgePP, GATES.minEdgePP),
    gate('ev', `Expected return ≥ ${Math.round(GATES.minEV * 100)}% after costs`, ev == null ? null : ev.perDollar >= GATES.minEV, ev == null ? 'No executable price.' : `${round(ev.perDollar * 100, 1)}% per dollar (lower bound ${round(ev.perDollarLo * 100, 1)}%).`, ev ? ev.perDollar : null, GATES.minEV),
    gate('independent', `${GATES.minFamilies}+ independent signals agree`, s.evidence.independent >= GATES.minFamilies || (GATES.structuralAlone && structuralAlone(cand, s)), `${s.evidence.independent} famil${s.evidence.independent === 1 ? 'y' : 'ies'} of evidence agree (${s.evidence.families.map((f) => f.family).join(', ') || 'none'})${s.evidence.against.length ? `; ${s.evidence.against.length} point the other way` : ''}.`, s.evidence.independent, GATES.minFamilies),
    gate('liquidity', `Depth ≥ $${GATES.minDepthUsd} near the best price`, fill && fill.ok ? fill.depth2cUsd >= GATES.minDepthUsd && fill.filled : false, fill && fill.ok ? `$${fill.depth2cUsd} offered within 2¢; a $${GATES.stakeUsd} order ${fill.filled ? 'fills' : 'does not fill'} at ${fill.avgCents}¢ average.` : (ex && ex.reason) || 'No order book.', fill ? fill.depth2cUsd : null, GATES.minDepthUsd),
    gate('spread', `Spread ≤ ${GATES.maxSpread}¢`, ex && ex.spread != null ? ex.spread <= GATES.maxSpread : null, ex && ex.spread != null ? `${ex.spread}¢.` : 'One side of the book is empty.', ex ? ex.spread : null, GATES.maxSpread),
    gate('fresh', 'Fresh data', ex && ex.bookAgeS != null ? ex.bookAgeS <= GATES.maxBookAgeS && !(cand.dataQuality && cand.dataQuality.stale) : null, ex && ex.bookAgeS != null ? `Order book ${ex.bookAgeS}s old${cand.dataQuality && cand.dataQuality.stale ? `; ${cand.dataQuality.stale}` : ''}.` : 'Book age unknown.', ex ? ex.bookAgeS : null, GATES.maxBookAgeS),
    gate('resolution', 'Clear resolution rules', cand.resolution && cand.resolution.level !== 'unknown' ? cand.resolution.level !== 'high' : null, cand.resolution ? (cand.resolution.level === 'unknown' ? cand.resolution.note : `Ambiguity ${cand.resolution.level}${cand.resolution.flags.length ? `: ${cand.resolution.flags.map((f) => f.key).join(', ')}` : ''}.`) : 'Rules not read.'),
    gate('active', 'Open and still uncertain', m.status === 'closed' || m.status === 'settled' ? false : hours == null ? null : hours >= GATES.minHoursToClose && sideMid >= GATES.priceRange[0] && sideMid <= GATES.priceRange[1], hours == null ? 'Close time unknown.' : `${hours < 48 ? `${round(hours, 1)} hours` : `${round(hours / 24, 1)} days`} to close; price ${round(m.mid, 1)}¢.`),
    gate('data', 'High data quality', cand.dataQuality ? !(cand.dataQuality.errors && cand.dataQuality.errors.length) : null, cand.dataQuality && cand.dataQuality.errors && cand.dataQuality.errors.length ? cand.dataQuality.errors.join('; ') : 'All inputs read without errors.'),
    gate('validated', 'Historically validated model', GATES.requireValidated === false ? !susp.length : trusted && !susp.length, susp.length ? `Suspended after underperforming: ${susp.join(', ')}.` : trusted ? `${s.modelConfidence.engines.map((e) => `${e.engine} (${e.status})`).join(', ')}.` : 'Only experimental engines support it.'),
    gate('execution', 'Execution confirmed on the live book', fill && fill.ok && ex.bookAgeS != null && ex.bookAgeS <= GATES.maxBookAgeS ? true : fill ? false : null, fill && fill.ok ? `Re-read ${ex.bookAgeS}s ago: ${fill.contracts} contracts for $${fill.spentUsd} plus $${fill.feesUsd} fees.` : 'Not confirmed.'),
  ];
  const rejects = autoRejects(cand, s, { now, hours, gates: GATES });
  return { gates, rejects, passed: gates.every((g) => g.status === 'pass') && !rejects.length, failed: gates.filter((g) => g.status !== 'pass').map((g) => g.key), thresholds: GATES };
}

// Automatic rejections: any one discards the candidate, whatever its scores.
export function autoRejects(cand, s, { now = Date.now(), hours = null, gates = null } = {}) {
  const GATES = gates || BASE_GATES;
  const m = cand.market;
  const out = [];
  const add = (key, text) => out.push({ key, text });
  if (m.status === 'settled' || m.status === 'closed' || m.status === 'finalized' || (hours != null && hours <= 0)) add('settled', 'The market is closed or settled.');
  if (cand.effectivelySettled) add('settled', cand.effectivelySettled);
  if (cand.execution && cand.execution.spread != null && cand.execution.spread > 3 * GATES.maxSpread) add('wide-spread', `Spread of ${cand.execution.spread}¢.`);
  if (cand.execution && cand.execution.fill && cand.execution.fill.ok && cand.execution.fill.depth2cUsd < GATES.minDepthUsd / 5) add('illiquid', `Only $${cand.execution.fill.depth2cUsd} offered near the best price.`);
  if (!cand.execution || !cand.execution.ok) add('illiquid', 'Nothing to buy on that side of the book.');
  if (cand.resolution && cand.resolution.level === 'high') add('ambiguous', 'Resolution wording leaves room for judgment.');
  if (cand.dataQuality && cand.dataQuality.unreliable) add('unreliable-data', cand.dataQuality.unreliable);
  if (s.ev && !(s.ev.edgeCents > 0) && s.modelConfidence.level !== 'experimental') add('no-edge-after-costs', `After the ask and fees the edge is ${round(s.ev.edgeCents, 1)}¢.`);
  if (s.modelConfidence.level === 'experimental' && s.evExperimental && !(s.evExperimental.edgeCents > 0)) add('no-edge-after-costs', `Even the experimental estimate leaves ${round(s.evExperimental.edgeCents, 1)}¢ after costs.`);
  if (!cand.estimates.length && !(cand.signals || []).length) add('unsupported', 'No engine produced an estimate.');
  for (const n of cand.news || []) {
    if (n.reaction && n.reaction.verdict === 'priced') add('already-priced', `The market has already moved ${Math.round(n.reaction.incorporated * 100)}% of the way after “${n.title.slice(0, 80)}”.`);
  }
  const stale = (cand.signals || []).filter((x) => x.family === 'news' && x.at && now - x.at > GATES.staleNewsH * 3600e3);
  if (stale.length && stale.length === (cand.signals || []).filter((x) => x.family === 'news').length && cand.origin === 'news') add('stale-news', `The news behind it is over ${GATES.staleNewsH} hours old.`);
  for (const x of cand.signals || []) if (x.family === 'smart-money' && x.explained) add('explained-trade', x.explained);
  return out.filter((r, i, a) => a.findIndex((o) => o.key === r.key) === i);
}

// An official fact can stand alone only when it is structural, read from a tier-1 source, nothing
// disagrees, and no linked market has already priced it.
export function structuralAlone(cand, s) {
  const st = cand.estimates.find((e) => e.status === 'structural' && e.family === 'information');
  if (!st || s.evidence.against.length) return false;
  return !(cand.news || []).some((n) => n.reaction && (n.reaction.verdict === 'priced' || n.reaction.verdict === 'partly'));
}

// Developing: clears the edge and cost tests on the best available estimate, and fails only gates that more
// evidence or more validation history could satisfy.
export function developingOk(q, rv, s, gates = null) {
  const G = gates ? { ...BASE_GATES, ...gates } : BASE_GATES;
  const ev = s.modelConfidence.level === 'experimental' ? s.evExperimental : s.ev;
  if (!ev || !(ev.perDollar >= G.minEV) || !(ev.edgeCents >= G.minEdgePP)) return false;
  const soft = new Set(['validated', 'independent', 'edge', 'ev', 'liquidity', 'execution']);
  if (q.gates.some((g) => g.status === 'fail' && !soft.has(g.key))) return false;
  const hardChallenges = new Set(['reacted', 'contradiction', 'resolution', 'hedging']);
  return !rv.challenges.some((c) => c.verdict === 'fail' && hardChallenges.has(c.key));
}
