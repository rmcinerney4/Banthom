// Models: the champion (DIINE's published policy), challengers (proposed improvements that run alongside
// it) and experimental strategies. All of them see the same candidates at the same moment, built once by
// the research cycle from the same data, and each applies its own policy: how probabilities may move,
// which gate thresholds apply, which extra rules reject a candidate, and how it sizes positions. Each runs
// its own paper portfolio. Risk limits are not part of a model (risk.mjs), so no model can loosen them.
//
// Rules are fixed predicates over a decision's recorded features. The same library is used by feedback,
// postmortems, investigations and experiments, so every proposed improvement is something that can be
// tested on the record before it changes anything.
import { scoreCandidate } from '../research/score.mjs';
import { qualify, developingOk, GATES } from '../research/qualify.mjs';
import { review } from '../research/adversary.mjs';

export const RULES = {
  recycled_news: { label: 'Skip when the news behind it is recycled', needs: ['newsCount'], test: (f) => f.newsFreshness === 'recycled', describe: () => 'every linked story was first reported more than a day before DIINE saw it' },
  single_source_news: { label: 'Skip when news comes from one outlet', needs: ['newsCount', 'newsSources'], test: (f) => f.newsCount > 0 && f.newsSources <= 1, describe: () => 'the linked news comes from a single outlet' },
  news_reacted: { label: 'Skip when the market already reacted to the news', needs: ['newsCount'], test: (f) => f.reaction === 'priced' || f.reaction === 'partly', describe: () => 'the market had already priced, or partly priced, the linked news' },
  already_moved: { label: 'Skip when the price already moved toward the side', needs: ['preMove24'], test: (f, p) => f.preMove24 >= (p.cents ?? 5), describe: (p) => `the price had moved ${p.cents ?? 5}¢ or more toward DIINE's side in the 24 hours before` },
  resolution_medium: { label: 'Skip when resolution wording is not clear', needs: ['resolutionLevel'], test: (f) => f.resolutionLevel === 'medium' || f.resolutionLevel === 'high', describe: () => 'the resolution rules read medium or high ambiguity' },
  thin_depth: { label: 'Skip thin books', needs: ['depth2cUsd'], test: (f, p) => f.depth2cUsd < (p.usd ?? 1000), describe: (p) => `less than $${p.usd ?? 1000} is offered within 2¢` },
  long_lockup: { label: 'Skip long lock-ups', needs: ['hoursToClose'], test: (f, p) => f.hoursToClose > (p.hours ?? 720), describe: (p) => `the market closes more than ${Math.round((p.hours ?? 720) / 24)} days out` },
  extreme_price: { label: 'Skip long shots', needs: ['sidePrice'], test: (f, p) => f.sidePrice < (p.min ?? 10), describe: (p) => `the side costs less than ${p.min ?? 10}¢` },
  category_exclude: { label: 'Skip a category', needs: ['category'], test: (f, p) => f.category === p.category, describe: (p) => `the market is in ${p.category}` },
  engine_exclude: { label: 'Skip candidates from one engine', needs: ['origin'], test: (f, p) => f.origin === p.engine, describe: (p) => `the candidate came from the ${p.engine} engine` },
  engine_category_exclude: { label: 'Skip one engine in one category', needs: ['origin', 'category'], test: (f, p) => f.origin === p.engine && f.category === p.category, describe: (p) => `the ${p.engine} engine proposed it in ${p.category}` },
  min_families: { label: 'Require more independent families', needs: ['families'], test: (f, p) => (f.families || []).length < (p.n ?? 2), describe: (p) => `fewer than ${p.n ?? 2} independent families agreed` },
  contradiction: { label: 'Skip when anything disagrees', needs: ['against'], test: (f) => (f.against || 0) > 0, describe: () => 'an engine or signal pointed the other way' },
  min_edge: { label: 'Require a larger edge', needs: ['edgeCents'], test: (f, p) => f.edgeCents < (p.cents ?? 8), describe: (p) => `the edge after costs was under ${p.cents ?? 8} points` },
};
// A rule can be tested on a decision only if the decision recorded the features it reads.
export const ruleApplies = (r, f) => { const R = RULES[r.template]; return !!(R && f && (R.needs || []).every((k) => f[k] !== undefined && f[k] !== null)); };
export const ruleKey = (r) => `${r.template}:${JSON.stringify(Object.keys(r.params || {}).sort().reduce((o, k) => ({ ...o, [k]: r.params[k] }), {}))}`;
export const ruleText = (r) => (RULES[r.template] ? `${RULES[r.template].label}: ${RULES[r.template].describe(r.params || {})}` : r.template);
export const ruleMatches = (r, features) => { const R = RULES[r.template]; return !!(R && ruleApplies(r, features) && R.test(features, r.params || {})); };

// Seed models. Version numbers follow the research engine's: the champion is 1.0.0's published policy.
export const SEED_MODELS = [
  {
    id: 'champion-1.0.0', version: '1.0.0', role: 'champion', name: 'Research engine 1.0 as published', origin: 'seed',
    notes: 'Probabilities move only through validated engines; every gate as published; trades Top opportunities only.',
    config: { probability: { mode: 'validated' }, gates: {}, rules: [], trades: ['top'], kelly: 0.25 },
  },
  {
    id: 'challenger-1.1.0-facts', version: '1.1.0', role: 'challenger', parent: 'champion-1.0.0', name: 'Official facts may stand alone', origin: 'seed',
    notes: 'Hypothesis from the first two days: tier-1 official facts that a market has not priced, with nothing against them, are enough evidence without a second family. Everything else as the champion.',
    config: { probability: { mode: 'validated' }, gates: { structuralAlone: true }, rules: [], trades: ['top'], kelly: 0.25 },
  },
  {
    id: 'experimental-quarter', version: '0.1.0', role: 'experimental', parent: 'champion-1.0.0', name: 'Experimental engines at quarter weight', origin: 'seed',
    notes: 'Tests whether engines that have not yet passed validation would make money: each experimental estimate moves the probability a quarter of the way from the market, still capped across families. The validation gate is waived; every other gate applies.',
    config: { probability: { mode: 'experimental', weight: 0.25 }, gates: { requireValidated: false }, rules: [], trades: ['top'], kelly: 0.15 },
  },
];

// A candidate as one model sees it.
export function evaluateFor(model, { c, s: sBase, q: qBase, rv: rvBase, tier: tierBase }, { suspended = new Set(), now = Date.now(), features = null } = {}) {
  const cfg = model.config || {};
  if (!(cfg.rules || []).length && (!cfg.probability || cfg.probability.mode === 'validated') && !Object.keys(cfg.gates || {}).length) {
    return { tier: tierBase, s: sBase, q: qBase, rv: rvBase, ruleHits: [] };
  }
  let cand = c;
  if (cfg.probability && cfg.probability.mode === 'experimental') {
    const w = cfg.probability.weight ?? 0.25;
    cand = { ...c, estimates: c.estimates.map((e) => (e.status === 'experimental' ? { ...e, status: 'validated', publishWeight: w, weightRange: [w / 2, w], experimentalPromoted: true } : e)) };
  }
  const s = cand === c ? sBase : scoreCandidate(cand);
  const q = qualify(cand, s, { suspended, now, gates: cfg.gates || null });
  const rv = cand === c ? rvBase : review(cand, s, { efficiency: c.efficiency, now });
  const ruleHits = (cfg.rules || []).filter((r) => ruleMatches(r, features)).map((r) => ({ ...r, text: ruleText(r) }));
  let tier = 'rejected';
  if (q.passed && rv.passed && !ruleHits.length) tier = 'top';
  else if (!q.rejects.length && !ruleHits.length && developingOk(q, rv, s, cfg.gates || null)) tier = 'developing';
  return { tier, s, q, rv, ruleHits };
}

// The probability and costs one model would act on, for the recommended side.
export function sideNumbers(c, s) {
  const pYes = s.probability.moved ? s.probability.p : null;
  const p = pYes == null ? null : c.side === 'yes' ? pYes : 1 - pYes;
  const pLo = pYes == null ? null : c.side === 'yes' ? s.probability.lo : 1 - s.probability.hi;
  return { pYes, pSide: p, pSideLo: pLo, cost: s.ev ? s.ev.costCents : null, ev: s.ev ? s.ev.perDollar : null };
}
export const defaultGates = () => ({ ...GATES });
