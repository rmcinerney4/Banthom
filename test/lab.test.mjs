// DIINE Lab 2.0: the learning system's parts, on inputs whose right answers are known.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openLearningDb } from '../server/learning/db.mjs';
import { createDecisionBook, featuresOf } from '../server/learning/decisions.mjs';
import { RULES, ruleMatches, ruleApplies, evaluateFor, SEED_MODELS, sideNumbers } from '../server/learning/models.mjs';
import { RISK, sizeOrder, haltState, groupKeys, correlatedGroups, monteCarlo, riskOfRuin, regimeOf, stressTests, kelly } from '../server/learning/risk.mjs';
import { walkBuy, walkSell, levelsToSell } from '../server/learning/portfolio.mjs';
import { postmortemOf, weaknessesOf } from '../server/learning/postmortem.mjs';
import { interpretFeedback, classifyText } from '../server/learning/feedback.mjs';
import { createInvestigations, TEST } from '../server/learning/investigate.mjs';
import { createAutonomy, readiness } from '../server/learning/autonomy.mjs';
import { lastSlot, etWall } from '../server/learning/director.mjs';
import { parseRule, norm } from '../server/learning/assistant.mjs';
import { meanCI, diffCI, bh, calibration } from '../server/learning/stats.mjs';
import { executionQuality } from '../server/research/execution.mjs';
import { analyzeRules } from '../server/research/resolution.mjs';
import { scoreCandidate } from '../server/research/score.mjs';
import { qualify, developingOk } from '../server/research/qualify.mjs';
import { review } from '../server/research/adversary.mjs';

const H = 3600e3;
const DAY = 24 * H;
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lab-')), 'lab.sqlite');
const quiet = () => {};
const book = (bids, asks, at = Date.now()) => ({ bids: bids.map(([price, size]) => ({ price, size })), asks: asks.map(([price, size]) => ({ price, size })), observedAt: at });
const mkCand = (over = {}, now = Date.UTC(2026, 11, 29, 16)) => {
  const b = book([[49, 5000], [48, 5000]], [[50, 5000], [51, 5000]], now);
  return {
    id: 'kalshi:X|yes', origin: 'ladder-curve', side: 'yes', now,
    market: { id: 'kalshi:X', venue: 'kalshi', ticker: 'X', event: 'EV-X', label: 'Above 105', eventTitle: 'Index', category: 'Economics', bid: 49, ask: 50, mid: 49.5, ch24: 0.5, closes: now + 3 * DAY, status: 'active', usd24: 20000 },
    estimates: [
      { engine: 'ladder-curve', family: 'cross-market', q: 0.62, lo: 0.6, hi: 0.64, status: 'validated', publishWeight: 0.8, weightRange: [0.7, 0.9], text: 'curve' },
      { engine: 'crypto-model', family: 'fundamental', q: 0.61, lo: 0.58, hi: 0.64, status: 'validated', publishWeight: 0.6, weightRange: [0.5, 0.7], text: 'model' },
    ],
    signals: [], news: [], execution: executionQuality(b, 'yes', { venue: 'kalshi', fee: { multiplier: 1 }, now }),
    resolution: analyzeRules({ venue: 'kalshi', rulesPrimary: 'Resolves Yes if the index is above 105 according to the official source.', sources: [{ name: 'Source', url: 'https://x.gov' }] }),
    dataQuality: { errors: [] }, invalidation: [], missing: [], ...over,
  };
};
function evaluate(c) {
  const s = scoreCandidate(c); const q = qualify(c, s, { now: c.now }); const rv = review(c, s, { now: c.now });
  const tier = q.passed && rv.passed ? 'top' : !q.rejects.length && developingOk(q, rv, s) ? 'developing' : 'rejected';
  const view = { title: `${c.market.eventTitle}: ${c.market.label}`, tier, action: `BUY ${c.side.toUpperCase()}`, thesis: 'thesis', probability: s.probability.moved ? s.probability : null, marketProbability: c.market.mid / 100, experimental: s.experimental, edge: null, ev: s.ev, evidence: s.evidence, execution: s.execution, gates: q.gates, rejects: q.rejects, challenges: rv.challenges, counterargument: rv.counterargument, invalidation: rv.invalidation, sensitivity: rv.sensitivity, sources: [], estimates: c.estimates };
  return { c, s, q, rv, tier, view };
}

test('database: the journal is append-only, hash-chained and tamper-evident', async () => {
  const file = tmp();
  const db = await openLearningDb(file, { log: quiet });
  assert.ok(db.ok);
  db.tx(() => { db.append('a', 's1', { x: 1 }); db.append('b', 's1', { x: 2 }); });
  // Nested transactions roll back as one, and the chain head goes back with them.
  const head = db.head();
  assert.throws(() => db.tx(() => { db.append('c', 's2', { x: 3 }); db.tx(() => { throw new Error('boom'); }); }), /boom/);
  assert.equal(db.head(), head);
  assert.equal(db.count(), 2);
  assert.throws(() => db.exec("UPDATE journal SET kind = 'z' WHERE seq = 1"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM journal'), /append-only/);
  assert.throws(() => db.exec("INSERT OR REPLACE INTO journal (seq, at, kind, subject, data, prev, hash) VALUES (1, 0, 'k', 's', x'00', 'p', 'h')"), /append-only/);
  // Orders and equity points (the trading record) can't be edited or deleted either.
  db.exec("INSERT INTO orders (id, portfolio, market, side, action, decided_at, status) VALUES ('o1', 'pf', 'm', 'yes', 'buy', 1, 'filled')");
  db.exec("INSERT INTO equity (portfolio, at, equity, cash, cost_open, mark_open, open_positions) VALUES ('pf', 1, 10000, 10000, 0, 0, 0)");
  assert.throws(() => db.exec("UPDATE orders SET status = 'failed'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM equity'), /append-only/);
  assert.throws(() => db.exec("INSERT OR REPLACE INTO equity (portfolio, at, equity, cash, cost_open, mark_open, open_positions) VALUES ('pf', 1, 20000, 20000, 0, 0, 0)"), /append-only/);
  const ok = db.integrity();
  assert.ok(ok.ok); assert.equal(ok.events, 2); assert.equal(ok.appendOnlyTriggers, ok.expectedTriggers);
  // Someone with file access drops a trigger and edits history: the check finds it.
  db.exec('DROP TRIGGER journal_no_update');
  db.exec("UPDATE journal SET kind = 'edited' WHERE seq = 1");
  const bad = db.integrity();
  assert.equal(bad.ok, false); assert.equal(bad.firstProblem.seq, 1); assert.match(bad.firstProblem.reason, /changed/);
  assert.equal(bad.appendOnlyTriggers, bad.expectedTriggers - 1);
  db.close();
});

test('decisions: episodes, revisions only when published, outcomes and the 1.0 import', async () => {
  const db = await openLearningDb(tmp(), { log: quiet });
  const bookD = createDecisionBook(db);
  const t0 = Date.UTC(2026, 11, 29, 16);
  const e = evaluate(mkCand({}, t0));
  assert.equal(e.tier, 'top');
  const r1 = bookD.record(e, t0);
  assert.ok(r1.created);
  // Same market and side minutes later: the same decision, no new revision while nothing material changed.
  const r2 = bookD.record(evaluate(mkCand({}, t0 + 5 * 60e3)), t0 + 5 * 60e3);
  assert.equal(r2.id, r1.id); assert.equal(r2.created, false);
  assert.equal(db.events(r1.id).filter((x) => x.kind === 'decision.revised').length, 0);
  // A material change (price) for a published decision is a revision.
  const moved = mkCand({ market: { ...mkCand().market, ask: 55, bid: 54, mid: 54.5 }, execution: executionQuality(book([[54, 5000]], [[55, 5000], [56, 5000]], t0 + 2 * H), 'yes', { venue: 'kalshi', fee: { multiplier: 1 }, now: t0 + 2 * H }) }, t0 + 2 * H);
  bookD.record(evaluate(moved), t0 + 2 * H);
  assert.equal(db.events(r1.id).filter((x) => x.kind === 'decision.revised').length, 1);
  // Coming back more than a week later opens a new episode; the old one stays open to be graded.
  const r3 = bookD.record(evaluate(mkCand({}, t0 + 9 * DAY)), t0 + 9 * DAY);
  assert.notEqual(r3.id, r1.id);
  // Resolution: a $1 stake at the opening all-in price.
  const d = bookD.get(r1.id);
  const res = bookD.resolve(r1.id, { outcome: 'yes', at: t0 + 3 * DAY }, t0 + 3 * DAY);
  assert.equal(res.status, 'resolved');
  assert.ok(Math.abs(res.sim_return - (100 - d.cost0) / d.cost0) < 1e-9);
  assert.equal(bookD.resolve(r1.id, { outcome: 'no', at: t0 + 4 * DAY }), null, 'an outcome is never rewritten');
  // A rejected candidate is recorded too (the missed-opportunity record), with one opening snapshot.
  const rej = evaluate(mkCand({ id: 'kalshi:Y|yes', market: { ...mkCand().market, id: 'kalshi:Y', ticker: 'Y' }, resolution: analyzeRules({ venue: 'polymarket', description: 'Resolves at the sole discretion of the team.' }) }, t0));
  assert.equal(rej.tier, 'rejected');
  const rr = bookD.record({ ...rej, view: { ...rej.view, why: ['ambiguous'] } }, t0);
  bookD.record({ ...rej, view: { ...rej.view, why: ['ambiguous'] } }, t0 + 3 * H);
  assert.equal(db.events(rr.id).length, 1);
  // Importing the 1.0 ledger keeps original times and is idempotent.
  const recs = [{ id: 'rabc123', key: 'kalshi:Z|no', publishedAt: t0 - DAY, lastSeenAt: t0 - DAY, evaluations: 2, tier: 'developing', firstTier: 'developing', market: { id: 'kalshi:Z', venue: 'kalshi', ticker: 'Z', label: 'Z', eventTitle: 'Zed', category: 'Crypto', closes: t0 + DAY }, side: 'no', priceAtPublish: 40, execPriceCents: 61, p: 0.4, confidence: 'experimental', experimentalQ: 0.3, ev: 0.1, engines: [], primaryEngine: 'crypto-model', families: [], news: [], outcome: 'no', resolvedAt: t0, simReturn: (100 - 61) / 61, closePrice: 2 }];
  assert.equal(bookD.importLedger(recs, t0), 1);
  assert.equal(bookD.importLedger(recs, t0), 0);
  const imp = db.prepare("SELECT * FROM decisions WHERE rec_id = 'rabc123'").get();
  assert.equal(imp.opened_at, t0 - DAY); assert.equal(imp.imported, 1); assert.equal(imp.status, 'resolved');
  db.close();
});

test('risk: fractional Kelly at the lower bound, then every cap; halts; correlated groups', () => {
  const base = { equity: 10000, cash: 10000, positions: [], pSideLo: 0.6, costCents: 50, depth2cUsd: 1e6, groups: ['event:k:E1'], hoursToClose: 48 };
  const k = sizeOrder(base);
  assert.ok(Math.abs(kelly(0.6, 0.5) - 0.2) < 1e-12);
  assert.equal(k.usd, 500, 'a quarter of 20% Kelly is 5%, which the position cap also allows');
  assert.equal(sizeOrder({ ...base, pSideLo: 0.9 }).usd, (RISK.maxPositionPct / 100) * 10000, 'position cap');
  assert.equal(sizeOrder({ ...base, pSideLo: 0.49 }).usd, 0, 'no edge at the lower bound, no trade');
  assert.equal(sizeOrder({ ...base, depth2cUsd: 80 }).usd, 0, 'liquidity cap takes it under the minimum order');
  assert.equal(sizeOrder({ ...base, depth2cUsd: 1000 }).usd, 250, 'liquidity cap: a quarter of the depth');
  assert.equal(sizeOrder({ ...base, cash: 2600 }).usd, 100, 'cash reserve of 25% of equity');
  const held = [{ id: 'p1', cost: 900, groups: ['event:k:E1'] }];
  assert.equal(sizeOrder({ ...base, positions: held }).usd, 100, 'correlated group limit');
  assert.equal(sizeOrder({ ...base, positions: [{ id: 'p2', cost: 4900, groups: ['event:k:E9'] }] }).usd, 100, 'total exposure limit');
  assert.ok(sizeOrder({ ...base, hoursToClose: 24 * 90 }).blocked.includes('locked'));
  assert.equal(sizeOrder({ ...base, halted: 'halted' }).usd, 0);
  assert.equal(sizeOrder({ ...base, regime: 'turbulent' }).usd, 250);
  assert.equal(sizeOrder({ ...base, modelKelly: 5 }).usd, 500, 'a model cannot loosen the Kelly fraction');
  // Halts: the breaker trips at the drawdown limit and stays until cleared; the daily limit resets daily.
  const pf = { peak: 10000, day_start: 10000, breaker: null };
  assert.ok(haltState(pf, 8400).trip);
  assert.match(haltState({ ...pf, breaker: JSON.stringify({ tripped: true, at: Date.now(), drawdownPct: 16 }) }, 9900).halted, /owner/);
  assert.match(haltState({ ...pf, peak: 9000, day_start: 10000 }, 9550).halted, /today/);
  assert.equal(haltState(pf, 9990).halted, null);
  // The same release on two venues is one group.
  const a = groupKeys({ venue: 'polymarket', event: 'E1', eventTitle: 'Fed decision in December?', label: '25 bps decrease', closes: Date.UTC(2026, 11, 17) });
  const b = groupKeys({ venue: 'kalshi', event: 'KXFED-26DEC', eventTitle: 'Fed decision in December 2026?', label: 'Cut 25bps', closes: Date.UTC(2026, 11, 17) });
  assert.ok(a.some((x) => b.includes(x)));
  assert.equal(correlatedGroups([{ id: 1, cost: 1, groups: a }, { id: 2, cost: 2, groups: b }, { id: 3, cost: 4, groups: ['event:k:other'] }]).length, 2);
  // Monte Carlo: correlated positions move together, so the tail is worse than if they were independent.
  const pos = (id, g) => ({ id, cost: 50, contracts: 100, pSide: 0.6, pSideLo: 0.55, groups: [g] });
  const together = monteCarlo([pos(1, 'g'), pos(2, 'g'), pos(3, 'g')], { sims: 4000 });
  const apart = monteCarlo([pos(1, 'a'), pos(2, 'b'), pos(3, 'c')], { sims: 4000 });
  assert.ok(together.p5 <= apart.p5);
  assert.equal(stressTests([pos(1, 'g')], 1000)[0].pnl, -50);
  assert.equal(riskOfRuin([0.1, -1], 0.05).available, false);
  assert.equal(regimeOf([], { day: 'd', value: 1 }).regime, 'learning');
  const hist = Array.from({ length: 30 }, (_, i) => ({ day: `d${i}`, value: 1 + (i % 5) * 0.1 }));
  assert.equal(regimeOf(hist, { day: 'x', value: 3 }).regime, 'turbulent');
});

test('paper execution: walks the book under a limit and a budget, fees included; partial fills', () => {
  const fee = () => ({ usd: 0.5 });
  const levels = [{ price: 40, size: 100 }, { price: 42, size: 100 }, { price: 45, size: 1000 }];
  const w = walkBuy(levels, { budgetUsd: 70, limitCents: 43, fee });
  assert.equal(w.contracts, 168, 'never above the limit: the 45¢ level is not touched');
  assert.ok(w.spentUsd + w.feesUsd <= 70);
  assert.equal(walkBuy(levels, { budgetUsd: 70, limitCents: 39, fee }).contracts, 0, 'nothing under the limit: a failed order');
  const s = walkSell([{ price: 60, size: 50 }, { price: 58, size: 50 }], { contracts: 200, minCents: 59, fee });
  assert.equal(s.contracts, 50, 'a sale stops at its minimum price: a partial exit');
  const lv = levelsToSell(book([[30, 5]], [[35, 7]]), 'no');
  assert.deepEqual(lv, [{ price: 65, size: 7 }], 'selling No hits the Yes asks at 100 − ask');
});

test('models: rules and per-model gates on the same candidate', () => {
  const e = evaluate(mkCand());
  const champ = SEED_MODELS.find((m) => m.role === 'champion');
  const f = featuresOf(e, e.c.now);
  const same = evaluateFor(champ, e, { now: e.c.now, features: f });
  assert.equal(same.tier, e.tier); assert.equal(same.s, e.s, 'the seed champion reuses the research evaluation');
  const ruled = evaluateFor({ ...champ, config: { ...champ.config, rules: [{ template: 'category_exclude', params: { category: 'Economics' } }] } }, e, { now: e.c.now, features: f });
  assert.equal(ruled.tier, 'rejected'); assert.equal(ruled.ruleHits.length, 1);
  // A rule that needs data the decision lacks never fires (and the decision is left out of its tests).
  assert.equal(ruleApplies({ template: 'already_moved', params: { cents: 5 } }, { ...f, preMove24: null }), false);
  assert.equal(ruleMatches({ template: 'extreme_price', params: { min: 60 } }, f), true);
  // Experimental-quarter: experimental engines move the probability a quarter of the way.
  const ce = mkCand({ estimates: mkCand().estimates.map((x) => ({ ...x, status: 'experimental', publishWeight: 0 })) });
  const ee = evaluate(ce);
  assert.equal(ee.s.probability.moved, false);
  const xq = evaluateFor(SEED_MODELS.find((m) => m.id === 'experimental-quarter'), ee, { now: ce.now, features: featuresOf(ee, ce.now) });
  assert.ok(xq.s.probability.moved && xq.s.probability.p > 0.495 && xq.s.probability.p < 0.56);
  const n = sideNumbers(ce, xq.s);
  assert.ok(n.pSideLo <= n.pSide);
  assert.equal(Object.keys(RULES).length >= 12, true);
});

test('postmortems: decision quality is judged apart from the outcome', () => {
  const base = { id: 'd1', side: 'yes', best_tier: 'top', outcome: 'no', pm0: 0.5, p0: 0.6, cost0: 51, evlo0: 0.05, evaluations: 3, cost_min: 50, mo24: 52, origin: 'ladder-curve', title: 'T', category: 'Economics' };
  const opening = { features: { newsCount: 0, families: ['cross-market', 'fundamental'], against: 0, resolutionLevel: 'low', sidePrice: 51, origin: 'ladder-curve', category: 'Economics' }, evidence: { against: [] }, news: [], estimates: [{ engine: 'ladder-curve', family: 'cross-market', q: 0.62, status: 'validated' }] };
  const gb = postmortemOf(base, { opening });
  assert.equal(gb.quadrant, 'good-bad'); assert.equal(gb.data.proposals.length, 0, 'no change from a sound loss');
  assert.match(gb.data.answers.skill, /variance/);
  const gg = postmortemOf({ ...base, outcome: 'yes' }, { opening });
  assert.equal(gg.quadrant, 'good-good');
  // Weak before the fact (lower-bound EV negative, recycled news, one family): luck if it won, lessons if it lost.
  const weak = { ...opening, features: { ...opening.features, newsCount: 2, newsFreshness: 'recycled', newsSources: 1, families: ['news'] } };
  const bg = postmortemOf({ ...base, evlo0: -0.02, outcome: 'yes' }, { opening: weak });
  assert.equal(bg.quadrant, 'bad-good'); assert.match(bg.data.answers.skill, /Luck/); assert.equal(bg.data.proposals.length, 0);
  const bb = postmortemOf({ ...base, evlo0: -0.02 }, { opening: weak });
  assert.equal(bb.quadrant, 'bad-bad');
  assert.ok(bb.data.proposals.some((p) => p.rule.template === 'recycled_news'));
  assert.ok(bb.data.proposals.some((p) => p.rule.template === 'min_families'));
  // An official fact read the wrong way is a bad decision whatever else held.
  const fe = postmortemOf({ ...base, origin: 'official-facts' }, { opening: { ...opening, fact: { title: 'CPI', implied: 'yes' } } });
  assert.equal(fe.data.factError, true); assert.equal(fe.quality, 'unsound');
  // A market moving hard against DIINE within a day makes even a sound decision unclear.
  assert.equal(postmortemOf({ ...base, mo24: 40 }, { opening }).quality, 'unclear');
  // Passed-over candidates are reviewed as held back.
  assert.equal(postmortemOf({ ...base, best_tier: 'rejected', outcome: 'yes' }, { opening }).quadrant, 'held-won');
  assert.ok(weaknessesOf({ sidePrice: 5, hoursToClose: 2000, depth2cUsd: 100 }).length >= 3);
});

test('feedback: interpreted, checked against the record, never taken as true', () => {
  const text = "You're overweighting this announcement. The company already indicated this was likely during its previous earnings call. Check historical guidance before treating announcements like this as new information.";
  const c = classifyText(text);
  for (const k of ['priced-in', 'stale-info', 'historical-check', 'overconfidence']) assert.ok(c.includes(k), k);
  const f = { newsCount: 1, newsFreshness: 'new', newsSources: 3, reaction: 'not yet', preMove24: 0.2, families: ['news', 'cross-market'], origin: 'news', category: 'Companies', modelConfidence: 'validated', pSide: 0.7, sidePrice: 55 };
  const i = interpretFeedback({ tags: ['priced'], text, features: f, decision: { side: 'yes', pm0: 0.55, best_tier: 'top' } });
  assert.equal(i.stance, -1);
  const pr = i.checks.find((x) => x.concern === 'priced-in');
  assert.equal(pr.agrees, false, 'the price data disagrees that it was priced in');
  assert.equal(i.checks.find((x) => x.concern === 'stale-info').agrees, false);
  assert.ok(i.rules.some((r) => r.template === 'already_moved') && i.rules.some((r) => r.template === 'recycled_news'));
  assert.ok(i.dataRequests.length === 1, 'earnings-call transcripts recorded as a missing source');
  assert.match(i.summary, /disagrees/);
  const agree = interpretFeedback({ tags: ['agree', 'exceptional'], features: f });
  assert.equal(agree.stance, 1); assert.equal(agree.rules.length, 0);
});

test('investigations: only decisions made after the hypothesis can confirm it', async () => {
  const db = await openLearningDb(tmp(), { log: quiet });
  const t0 = Date.UTC(2026, 0, 1);
  let n = 0;
  const add = (opened, category, ret, i) => db.prepare(`INSERT INTO decisions (id, market, event, side, category, origin, opened_at, last_at, best_tier, tier, first_tier, cost0, status, outcome, resolved_at, sim_return, features) VALUES (?, ?, ?, 'yes', ?, 'x', ?, ?, 'developing', 'developing', 'developing', 50, 'resolved', ?, ?, ?, ?)`)
    .run(`d${n++}`, `m${i}`, `e${i}`, category, opened, opened, ret > 0 ? 'yes' : 'no', opened + DAY, ret, JSON.stringify({ category, origin: 'x' }));
  // Before the hypothesis: Crypto lost badly (what suggested looking).
  for (let i = 0; i < 30; i++) add(t0 + i * H, i % 2 ? 'Crypto' : 'Economics', i % 2 ? -1 : 1, `a${i}`);
  let supported = null;
  const inv = createInvestigations({ db, log: quiet, onSupported: (x) => { supported = x.id; return null; } });
  const cutoff = t0 + 40 * H;
  const opened = inv.open({ source: 'test', rule: { template: 'category_exclude', params: { category: 'Crypto' } } }, cutoff);
  assert.equal(opened.status, 'testing'); assert.equal(opened.statusLabel, 'Awaiting historical validation');
  // The discovery data alone, however strong, never supports it.
  inv.evaluateAll(cutoff + H);
  assert.equal(inv.get(opened.id).status, 'testing');
  assert.equal(inv.get(opened.id).discovery.stats.matched, 15);
  // Same hypothesis again: one investigation, with the example attached.
  assert.equal(inv.open({ source: 'test', rule: { template: 'category_exclude', params: { category: 'Crypto' } }, example: { id: 'x' } }, cutoff + 2 * H).id, opened.id);
  // After the cutoff the pattern holds on new decisions: supported, a knowledge entry and a challenger request.
  for (let i = 0; i < 40; i++) add(cutoff + (i + 1) * H, i % 2 ? 'Crypto' : 'Economics', i % 2 ? -1 : 1, `b${i}`);
  const r = inv.evaluateAll(cutoff + 50 * H);
  assert.equal(inv.get(opened.id).status, 'supported', JSON.stringify(inv.get(opened.id).confirmation));
  assert.equal(supported, opened.id); assert.equal(r.changes.length, 1);
  assert.equal(inv.knowledge()[0].status, 'validated');
  // A hypothesis the later record contradicts is refuted.
  const o2 = inv.open({ source: 'test', rule: { template: 'category_exclude', params: { category: 'Economics' } } }, cutoff + 51 * H);
  for (let i = 0; i < 40; i++) add(cutoff + (52 + i) * H, i % 2 ? 'Crypto' : 'Economics', i % 2 ? -1 : 1, `c${i}`);
  inv.evaluateAll(cutoff + 100 * H);
  assert.equal(inv.get(o2.id).status, 'refuted');
  // Never resolved either way: inconclusive after the expiry.
  const o3 = inv.open({ source: 'test', rule: { template: 'extreme_price', params: { min: 3 } } }, cutoff + 101 * H);
  inv.evaluateAll(cutoff + 101 * H + (TEST.expireDays + 1) * DAY);
  assert.equal(inv.get(o3.id).status, 'inconclusive');
  const m = inv.missed();
  assert.ok(m.total > 0 && m.byReason.length > 0);
  db.close();
});

test('statistics: event-resampled intervals and multiple-comparison control', () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({ event: `e${i % 20}`, v: (i * 7) % 5 === 0 ? 1 : (i % 4) / 4 }));
  const m = meanCI(rows, (r) => r.v);
  assert.ok(m.lo < m.mean && m.mean < m.hi); assert.equal(m.events, 20);
  const d = diffCI(rows.map((r) => ({ ...r, v: r.v + 0.5 })), rows, (r) => r.v);
  assert.ok(d.lo > 0 && d.p < 0.05);
  assert.deepEqual(bh([0.01, 0.04, null, 0.03]), [0.03, 0.04, null, 0.04]);
  const cal = calibration([{ p: 0.15, y: 0 }, { p: 0.15, y: 1 }, { p: 0.85, y: 1 }]);
  assert.equal(cal.n, 3); assert.ok(cal.ece > 0);
});

test('autonomy: levels 0–2 only, owner-set, journaled; readiness never unlocks real money', async () => {
  const db = await openLearningDb(tmp(), { log: quiet });
  const a = createAutonomy({ db });
  assert.equal(a.get().level, 2);
  assert.equal(a.set(3, { by: 'owner' }).ok, false);
  assert.equal(a.set(5, { by: 'owner' }).ok, false);
  assert.equal(a.set(1, { by: 'owner', reason: 'pause paper trading' }).ok, true);
  assert.equal(a.allows('paper'), false); assert.equal(a.allows('publish'), true); assert.equal(a.allows('real'), false);
  assert.equal(a.history().length, 2);
  const rd = readiness({ days: 200, events: 300, ret: { mean: 0.1, lo: 0.05, hi: 0.15 }, netVsTbill: 0.1, maxDrawdown: -0.05, ece: 0.02, eceN: 300, brier: { mean: -0.01, lo: -0.02, hi: -0.005 }, thirds: { available: true, positive: 3 }, cycleRate: 0.999, sourceErrorRate: 0.01, violations: 0, integrity: true });
  assert.equal(rd.eligible, true);
  assert.match(rd.note, /explicit authorization/);
  assert.equal(a.set(3, { by: 'owner' }).ok, false, 'still locked when every criterion is met');
  db.close();
});

test('schedule and assistant parsing', () => {
  const now = Date.UTC(2026, 11, 31, 15, 30); // 10:30 Eastern, Thursday
  assert.equal(new Date(lastSlot('daily', now)).toISOString(), '2026-12-31T11:30:00.000Z');
  assert.equal(new Date(lastSlot('weekly', now)).toISOString(), '2026-12-28T12:00:00.000Z');
  assert.equal(new Date(lastSlot('monthly', now)).toISOString(), '2026-12-01T12:30:00.000Z');
  assert.equal(new Date(lastSlot('daily', Date.UTC(2026, 6, 6, 12))).toISOString(), '2026-07-06T10:30:00.000Z', 'daylight time');
  assert.equal(etWall(now).hh, 10);
  assert.deepEqual(parseRule('skip long shots below 10 cents'), { template: 'extreme_price', params: { min: 10 } });
  assert.deepEqual(parseRule('what if we skip markets closing in more than 30 days'), { template: 'long_lockup', params: { hours: 720 } });
  assert.deepEqual(parseRule('require three independent families'), { template: 'min_families', params: { n: 3 } });
  assert.deepEqual(parseRule('skip Crypto markets', { categories: ['Crypto', 'Economics'] }), { template: 'category_exclude', params: { category: 'Crypto' } });
  assert.equal(parseRule('make me rich'), null);
  assert.equal(norm('$94,500 or above'), '$94500 or above');
});
