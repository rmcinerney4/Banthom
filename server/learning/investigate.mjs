// Investigations: every proposed improvement, whatever its source (a postmortem, the owner's feedback, a
// scheduled review, the assistant), is a rule tested on the record before it changes anything.
//
// The test is prospective. The decisions that existed when the hypothesis was raised (the discovery set)
// suggested it, so they cannot confirm it; the verdict uses only decisions DIINE opens after that moment
// (the confirmation set), on the population the rule would act on: decisions DIINE published (Top or
// Developing) whose markets have resolved. Statistic: the mean simulated return of published decisions the
// rule would keep minus those it would skip, resampled by event. Supported when, on the confirmation set,
// both groups have at least 10 decisions, the 90% interval of the difference is above zero, the skipped
// group lost money on average and the Benjamini–Hochberg q-value across all open investigations is ≤ 0.05
// (stricter than the usual 0.10 because the test is repeated as data arrives). Refuted when the interval
// lies below zero, or when 30+ decisions each side show no benefit. Unresolved after 180 days: inconclusive.
// A supported rule becomes a knowledge entry and a challenger model; it reaches production only by
// beating the champion and with the owner's approval.
import { round } from '../research/math.mjs';
import { jsonOr, newId } from './db.mjs';
import { RULES, ruleText, ruleMatches, ruleApplies, ruleKey } from './models.mjs';

import { diffCI, meanCI, bh, rate } from './stats.mjs';

const DAY = 86400e3;
export const TEST = { minEach: 10, q: 0.05, refuteEach: 30, expireDays: 180, reopenDays: 60 };

export function createInvestigations({ db, log = () => {}, onSupported = () => null }) {
  const q = {
    open: db.prepare("SELECT * FROM investigations WHERE status = 'testing' ORDER BY opened_at"),
    all: db.prepare('SELECT * FROM investigations ORDER BY updated_at DESC LIMIT ?'),
    get: db.prepare('SELECT * FROM investigations WHERE id = ?'),
    byRule: db.prepare('SELECT * FROM investigations WHERE rule = ? ORDER BY opened_at DESC LIMIT 1'),
    ins: db.prepare('INSERT INTO investigations (id, opened_at, updated_at, source, source_id, title, hypothesis, rule, status, cutoff, discovery, confirmation, verdict, model, closes_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)'),
    upd: db.prepare('UPDATE investigations SET updated_at = ?, discovery = ?, confirmation = ?, status = ?, verdict = ?, model = COALESCE(?, model) WHERE id = ?'),
    examples: db.prepare('UPDATE investigations SET discovery = ?, updated_at = ? WHERE id = ?'),
    population: db.prepare("SELECT id, market, event, side, category, origin, opened_at, resolved_at, best_tier, cost0, sim_return, outcome, features, title FROM decisions WHERE status = 'resolved' AND sim_return IS NOT NULL AND best_tier IN ('top', 'developing')"),
    passed: db.prepare("SELECT id, market, event, side, category, origin, opened_at, resolved_at, best_tier, cost0, sim_return, outcome, features, title FROM decisions WHERE status = 'resolved' AND best_tier != 'top'"),
    kIns: db.prepare('INSERT INTO knowledge (id, at, investigation, statement, evidence, status, retired_at) VALUES (?, ?, ?, ?, ?, ?, NULL)'),
    kAll: db.prepare('SELECT * FROM knowledge ORDER BY at DESC'),
  };
  const view = (r) => r && ({ id: r.id, openedAt: r.opened_at, updatedAt: r.updated_at, source: r.source, sourceId: r.source_id, title: r.title, hypothesis: r.hypothesis, rule: jsonOr(r.rule, null), ruleText: r.rule ? ruleText(jsonOr(r.rule, {})) : null, status: r.status, statusLabel: STATUS_LABEL[r.status] || r.status, cutoff: r.cutoff, discovery: jsonOr(r.discovery, null), confirmation: jsonOr(r.confirmation, null), verdict: jsonOr(r.verdict, null), model: r.model, closesAt: r.closes_at });

  // Open an investigation for a rule, or attach the example to the one already open for it.
  function open({ source, sourceId = null, rule, title = null, hypothesis = null, example = null }, now = Date.now()) {
    if (!rule || !RULES[rule.template]) return null;
    const rk = normRule(rule);
    const prev = q.byRule.get(rk);
    if (prev && (prev.status === 'testing' || prev.status === 'supported' || now - prev.updated_at < TEST.reopenDays * DAY)) {
      if (example) {
        const disc = jsonOr(prev.discovery, {}) || {};
        const ex = disc.examples || [];
        if (!ex.some((e) => e.id === example.id)) { ex.push({ ...example, at: now }); db.tx(() => { q.examples.run(JSON.stringify({ ...disc, examples: ex.slice(-50) }), now, prev.id); db.append('investigation.example', prev.id, { example, source }, now); }); }
      }
      return view(q.get.get(prev.id));
    }
    const id = newId('i', rk);
    const R = RULES[rule.template];
    const t = title || R.label;
    const h = hypothesis || `Published decisions where ${R.describe(rule.params || {})} do worse than the rest, so skipping them would improve results.`;
    // What the record shows at the moment the hypothesis is raised (the discovery set; never evidence).
    let stats = null;
    try { stats = split(rule, rowsOf(q.population), now).discovery; } catch { /* shown after the next daily review */ }
    db.tx(() => {
      q.ins.run(id, now, now, source, sourceId, t, h, rk, 'testing', now, JSON.stringify({ examples: example ? [{ ...example, at: now }] : [], stats }), now + TEST.expireDays * DAY);
      db.append('investigation.opened', id, { source, sourceId, rule, title: t, hypothesis: h, cutoff: now }, now);
    });
    log(`[lab] investigation opened (${source}): ${t}`);
    return view(q.get.get(id));
  }

  const rowsOf = (stmt) => stmt.all().map((r) => ({ ...r, features: jsonOr(r.features, {}), event: r.event || r.market }));
  function split(rule, rows, cutoff) {
    const applicable = rows.filter((r) => ruleApplies(rule, r.features));
    const before = applicable.filter((r) => r.opened_at < cutoff); const after = applicable.filter((r) => r.opened_at >= cutoff);
    const stat = (set) => {
      const matched = set.filter((r) => ruleMatches(rule, r.features)); const kept = set.filter((r) => !ruleMatches(rule, r.features));
      const d = diffCI(kept, matched, (r) => r.sim_return, { seed: 41 });
      return { ...d, matchedMean: d.meanB, keptMean: d.meanA, matched: matched.length, kept: kept.length, notApplicable: rows.length - applicable.length };
    };
    return { discovery: stat(before), confirmation: stat(after), applicable: applicable.length };
  }
  // Re-test every open investigation; adjust for multiple comparisons; record status changes.
  function evaluateAll(now = Date.now()) {
    const rows = rowsOf(q.population);
    const open = q.open.all();
    const tests = open.map((inv) => ({ inv, rule: jsonOr(inv.rule, {}), ...split(jsonOr(inv.rule, {}), rows, inv.cutoff) }));
    const qs = bh(tests.map((t) => (t.confirmation.matched >= TEST.minEach && t.confirmation.kept >= TEST.minEach ? t.confirmation.p : null)));
    const changes = [];
    tests.forEach((t, i) => {
      const c = { ...t.confirmation, q: qs[i] };
      let status = 'testing'; let verdict = null;
      const enough = c.matched >= TEST.minEach && c.kept >= TEST.minEach;
      if (enough && c.lo != null && c.lo > 0 && c.q != null && c.q <= TEST.q && c.matchedMean < 0) { status = 'supported'; verdict = { status, at: now, reason: `On ${c.matched} later decisions the rule would have skipped, the mean simulated return was ${round(c.matchedMean * 100, 1)}%, against ${round(c.keptMean * 100, 1)}% on the ${c.kept} it would have kept (difference ${round(c.diff * 100, 1)} points, 90% interval ${round(c.lo * 100, 1)} to ${round(c.hi * 100, 1)}, q = ${c.q}).` }; }
      else if (enough && c.hi != null && c.hi < 0) { status = 'refuted'; verdict = { status, at: now, reason: `The decisions the rule would skip did better than the rest (difference ${round(c.diff * 100, 1)} points, interval ${round(c.lo * 100, 1)} to ${round(c.hi * 100, 1)}): the rule would have cost money.` }; }
      else if (c.matched >= TEST.refuteEach && c.kept >= TEST.refuteEach && !(c.lo > 0)) { status = 'refuted'; verdict = { status, at: now, reason: `After ${c.matched} and ${c.kept} decisions there is no sign the rule helps (difference ${round(c.diff * 100, 1)} points, interval ${round(c.lo * 100, 1)} to ${round(c.hi * 100, 1)}).` }; }
      else if (now > t.inv.closes_at) { status = 'inconclusive'; verdict = { status, at: now, reason: `After ${TEST.expireDays} days there were ${c.matched} matching and ${c.kept} other decisions to compare, not enough for a verdict.` }; }
      const disc = { ...(jsonOr(t.inv.discovery, {}) || {}), stats: t.discovery };
      let model = null;
      if (status === 'supported') model = onSupported(view(t.inv), c, now) || null;
      db.tx(() => {
        q.upd.run(now, JSON.stringify(disc), JSON.stringify(c), status, verdict ? JSON.stringify(verdict) : null, model, t.inv.id);
        if (status !== 'testing') {
          db.append('investigation.closed', t.inv.id, { status, verdict, confirmation: c, model }, now);
          const statement = status === 'supported' ? `${ruleText(t.rule)}. ${verdict.reason}` : status === 'refuted' ? `Not supported: ${ruleText(t.rule).toLowerCase()}. ${verdict.reason}` : `Undecided: ${ruleText(t.rule).toLowerCase()}. ${verdict.reason}`;
          q.kIns.run(newId('k', t.inv.id), now, t.inv.id, statement, JSON.stringify({ confirmation: c, discovery: t.discovery }), status === 'supported' ? 'validated' : status);
        }
      });
      if (status !== 'testing') { changes.push({ id: t.inv.id, status }); log(`[lab] investigation ${t.inv.id} ${status}: ${t.inv.title}`); }
    });
    return { tested: tests.length, changes };
  }
  // An in-sample look at a rule on everything resolved so far (for feedback and the assistant). Labelled
  // as what the record shows, never as a test.
  function preview(rule) {
    const rows = rowsOf(q.population);
    const s = split(rule, rows, Infinity).discovery;
    return { ...s, note: 'In-sample: these decisions are what suggested looking; the test that counts uses decisions made from now on.' };
  }

  // ---------------------------------------------------------------- Missed opportunities
  // Everything DIINE did not recommend at Top that has since resolved, grouped by the main reason it held
  // back, with what a $100 stake at the price it saw would have returned.
  function missed() {
    const rows = rowsOf(q.passed);
    const reasonOf = (r) => {
      const f = r.features || {};
      if (r.best_tier === 'developing') return `Developing: ${(f.failedGates || []).filter((g) => g !== 'edge' && g !== 'ev')[0] || 'did not clear every gate'}`;
      return (f.rejects && f.rejects[0]) || (f.failedGates && f.failedGates[0]) || 'rejected';
    };
    const groups = new Map();
    for (const r of rows) { const k = reasonOf(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
    const LABEL = { validated: 'only experimental engines supported it', independent: 'not enough independent evidence', liquidity: 'too little depth', spread: 'spread too wide', fresh: 'stale data', resolution: 'unclear resolution rules', active: 'too close to the end or too extreme', data: 'data errors', execution: 'execution not confirmed', 'no-edge-after-costs': 'no edge after costs', illiquid: 'illiquid', 'already-priced': 'already priced', 'stale-news': 'stale news', ambiguous: 'ambiguous rules', settled: 'settled or about to', 'wide-spread': 'very wide spread', unsupported: 'no estimate', 'explained-trade': 'explained smart-money trade' };
    const label = (k) => k.replace(/^Developing: (.+)$/, (_, g) => `Developing (${LABEL[g] || g})`).replace(/^([a-z-]+)$/, (m) => LABEL[m] || m);
    const out = [...groups.entries()].map(([k, list]) => {
      const priced = list.filter((r) => r.sim_return != null);
      const m = meanCI(priced, (r) => r.sim_return, { seed: 43 });
      const w = rate(priced.filter((r) => r.outcome === r.side).length, priced.length);
      const notExecutable = /illiquid|liquidity|wide-spread|execution/.test(k);
      return { reason: k, label: label(k), decisions: list.length, priced: priced.length, noPrice: list.length - priced.length, events: m.events, winRate: w, meanReturn: m, pnlPer100: round(priced.reduce((a, r) => a + 100 * r.sim_return, 0), 2), notExecutable,
        verdict: m.lo != null && m.lo > 0 ? (notExecutable ? 'Would have made money on paper, but the books were too thin to trade at size.' : 'Holding back for this reason has cost money: worth testing a looser gate.') : m.hi != null && m.hi < 0 ? 'Holding back was right: these would have lost money.' : priced.length < 10 ? 'Too few resolved to judge.' : 'No clear cost or benefit yet.',
        examples: priced.sort((a, b) => b.sim_return - a.sim_return).slice(0, 5).map((r) => ({ id: r.id, title: r.title, side: r.side, outcome: r.outcome, simReturn: round(r.sim_return, 4), cost0: r.cost0, resolvedAt: r.resolved_at })) };
    }).sort((a, b) => b.decisions - a.decisions);
    const priced = rows.filter((r) => r.sim_return != null);
    return { total: rows.length, priced: priced.length, all: meanCI(priced, (r) => r.sim_return, { seed: 47 }), winRate: rate(priced.filter((r) => r.outcome === r.side).length, priced.length), byReason: out, note: 'Returns assume a $100 stake at the price DIINE saw when it first looked, after fees, held to resolution. Rejected candidates were recorded from research engine 2.0 on; 1.0 kept only Top and Developing.' };
  }
  return { open, evaluateAll, preview, missed, get: (id) => view(q.get.get(id)), list: (n = 200) => q.all.all(n).map(view), knowledge: () => q.kAll.all().map((k) => ({ ...k, evidence: jsonOr(k.evidence, null) })), ruleKey };
}
export const normRule = (r) => JSON.stringify({ template: r.template, params: Object.fromEntries(Object.entries(r.params || {}).sort(([a], [b]) => a.localeCompare(b))) });
export const STATUS_LABEL = { testing: 'Awaiting historical validation', supported: 'Supported on later decisions', refuted: 'Not supported', inconclusive: 'Inconclusive' };
