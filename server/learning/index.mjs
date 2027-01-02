// DIINE Lab 2.0: the learning system around the research engine.
//
//   research cycle ──► decision record (every reviewed candidate, Top, Developing or rejected)
//        │                 │
//        │                 ├─► each model's verdict (champion, challengers, experiments) ─► paper portfolios
//        │                 │        (latency, fresh book, partial fills, fees, locked capital, fixed risk limits)
//        ▼                 ▼
//   market resolves ──► outcome ─► postmortem (decision quality vs outcome) ─► hypotheses (investigations)
//                                                       ▲                         │
//   owner feedback ─► interpretation, checked against the record ─────────────────┤
//   scheduled reviews (daily, weekly, monthly) ─► screens and reports ────────────┤
//                                                                                 ▼
//                      prospective test on later decisions ─► knowledge + challenger model
//                      ─► champion comparison ─► promotion only with the owner's approval
//
// Everything is in one SQLite file on the volume, with an append-only, hash-chained journal.
import { openLearningDb, jsonOr, newId } from './db.mjs';
import { createDecisionBook, TIER_RANK, featuresOf } from './decisions.mjs';
import { SEED_MODELS, evaluateFor, sideNumbers, RULES, ruleText } from './models.mjs';
import { createPortfolios } from './portfolio.mjs';
import { RISK, stressTests, monteCarlo, riskOfRuin, regimeOf, regimeValue, correlatedGroups, etDayKey, haltState } from './risk.mjs';
import { postmortemOf, QUADRANTS } from './postmortem.mjs';
import { interpretFeedback, QUICK, CONCERNS } from './feedback.mjs';
import { createInvestigations, STATUS_LABEL, normRule, TEST } from './investigate.mjs';
import { createDirector } from './director.mjs';
import { createAutonomy, readiness, LEVELS } from './autonomy.mjs';
import { createAssistant, llmEnabled, norm as normText } from './assistant.mjs';
import { meanCI, diffCI, calibration, rate, drawdown, thirds, logLoss, eventOf } from './stats.mjs';
import { round, mean } from '../research/math.mjs';
import * as S from '../research/sources.mjs';

export const LAB_VERSION = '2.0.0';
const fmtPct = (x) => (x == null ? '—' : `${x < 0 ? '−' : ''}${Math.abs(round(x * 100, 1))}%`);
const DAY = 86400e3;
const H = 3600e3;
const env = process.env;
const int = (v, d, lo, hi) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
export const LAB = {
  resolutionsPerCycle: int(env.DIINE_LAB_RESOLUTIONS, 25, 0, 200),
  volumeBytes: int(env.DIINE_LAB_VOLUME_MB, 500, 50, 1e6) * 1048576,
};
const ROLE_ORDER = { champion: 0, challenger: 1, experimental: 2, 'former-champion': 3 };

export function createLearning({ research, hub, venues, sports = null, radar = null, file, log = console.log, enabled = true }) {
  const L = { ready: false, reason: enabled ? 'starting' : 'switched off (DIINE_LAB=false)', db: null, busy: false, queue: [], entered: 0, beliefs: new Map(), lastSkip: new Map(), checked: new Map(), errors: [], integrity: null, startedAt: null, regimeAt: 0 };
  const err = (where, e) => { L.errors.push({ at: Date.now(), where, message: String((e && e.message) || e).slice(0, 300) }); if (L.errors.length > 50) L.errors.splice(0, L.errors.length - 50); log(`[lab] ${where}: ${(e && e.stack) || e}`); };
  let db; let book; let pf; let invest; let director; let autonomy; let assistant; let q;

  // ---------------------------------------------------------------- Models
  const modelView = (r) => r && ({ id: r.id, version: r.version, name: r.name, role: r.role, parent: r.parent, createdAt: r.created_at, config: jsonOr(r.config, {}), origin: r.origin, notes: r.notes, retiredAt: r.retired_at });
  const models = () => q.modelsActive.all().map(modelView).sort((a, b) => (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9) || a.createdAt - b.createdAt);
  const model = (id) => modelView(q.modelGet.get(id));
  const champion = () => models().find((m) => m.role === 'champion');
  function insertModel(m, now, by = 'system') {
    db.tx(() => {
      q.modelIns.run(m.id, m.version, m.name, m.role, m.parent || null, now, JSON.stringify(m.config), m.origin || null, m.notes || null);
      db.append('model.created', m.id, { ...m, by }, now);
    });
    pf.ensure(model(m.id), now);
    return model(m.id);
  }
  function rulesOf(cfg) { return (cfg.rules || []).map((r) => ruleText(r)); }
  // A supported investigation becomes a challenger: the champion's policy plus the rule.
  function challengerFromInvestigation(inv, conf, now) {
    const ch = champion();
    if (!ch || !inv.rule) return null;
    const n = q.modelCount.get().n + 1;
    const id = `challenger-${ch.version.split('.').slice(0, 2).join('.')}.${n}`;
    const cfg = { ...ch.config, rules: [...(ch.config.rules || []), inv.rule] };
    insertModel({ id, version: `${ch.version.split('.').slice(0, 2).join('.')}.${n}`, role: 'challenger', parent: ch.id, name: `${ch.name} + ${RULES[inv.rule.template].label.toLowerCase()}`, origin: `investigation ${inv.id}`, notes: `Created when investigation ${inv.id} was supported on later decisions (difference ${round(conf.diff * 100, 1)} points, q = ${conf.q}). It must beat the champion on its own forward record before it can be proposed for promotion.`, config: cfg }, now, 'investigation');
    return id;
  }
  function createExperiment({ name, rules = [], base = null, kelly = null, by = 'owner', notes = null }, now = Date.now()) {
    const parent = (base && model(base)) || champion();
    const clean = rules.filter((r) => r && RULES[r.template]).map((r) => ({ template: r.template, params: r.params || {} }));
    if (!clean.length) return { ok: false, error: 'An experiment needs at least one rule DIINE knows how to apply.' };
    const n = q.modelCount.get().n + 1;
    const id = `experimental-${n}`;
    const cfg = { ...parent.config, rules: [...(parent.config.rules || []), ...clean], ...(kelly != null ? { kelly: Math.min(RISK.kellyMax, Math.max(0, Number(kelly))) } : {}) };
    return { ok: true, model: insertModel({ id, version: `0.${n}.0`, role: 'experimental', parent: parent.id, name: String(name || `${parent.name} + ${clean.map((r) => RULES[r.template].label.toLowerCase()).join(', ')}`).slice(0, 120), origin: by, notes: notes ? String(notes).slice(0, 500) : null, config: cfg }, now, by) };
  }

  // ---------------------------------------------------------------- Research hooks
  // The published verdict is the champion's: with the seed champion (research engine 1.0 as published)
  // this returns the research engine's own evaluation unchanged.
  function championPolicy(x) {
    if (!L.ready) return null;
    try {
      const ch = champion();
      if (!ch) return null;
      const cfg = ch.config || {};
      const features = (cfg.rules || []).length ? featuresOf({ c: x.c, s: x.s, q: x.q, rv: x.rv, tier: x.tier }, x.now) : null;
      return evaluateFor(ch, x, { suspended: x.suspended, now: x.now, features });
    } catch (e) { err('champion policy', e); return null; }
  }
  // base: the research engine's own evaluation; pub: the champion's (what was published).
  function onEvaluated({ c, base, pub = null, view, rec = null, now = Date.now(), suspended = new Set() }) {
    if (!L.ready) return null;
    try {
      const P = pub || base;
      const r = book.record({ c, s: P.s, q: P.q, rv: P.rv, view, tier: P.tier, recId: rec ? rec.id : null }, now);
      const { s, q: qual, rv, tier } = base;
      const paper = autonomy.allows('paper');
      db.tx(() => {
        for (const m of models()) {
          const ev = evaluateFor(m, { c, s, q: qual, rv, tier }, { suspended, now, features: r.features });
          const n = sideNumbers(c, ev.s);
          q.verdictIns.run(m.id, r.id, ev.tier, now, n.pYes, n.pSide, n.pSideLo, n.cost, n.ev);
          if (!L.beliefs.has(m.id)) L.beliefs.set(m.id, new Map());
          L.beliefs.get(m.id).set(`${c.market.id}|${c.side}`, { pSide: n.pSide, pSideLo: n.pSideLo });
          const trades = (m.config.trades || ['top']).includes(ev.tier);
          if (!paper || !trades || n.pSideLo == null || n.cost == null || m.role === 'former-champion') continue;
          if (pf.holds(m.id, c.market.id)) continue;
          const skip = L.lastSkip.get(`${m.id}|${r.id}`);
          if (skip && now - skip < 6 * H) continue;
          const fill = c.execution && c.execution.fill && c.execution.fill.ok ? c.execution.fill : null;
          const pair = hub && hub.pairForMarket ? hub.pairForMarket(c.market.id) : null;
          L.queue.push({ model: m, opp: { decisionId: r.id, market: c.market, side: c.side, pSide: n.pSide, pSideLo: n.pSideLo, costCents: n.cost, depth2cUsd: fill ? fill.depth2cUsd : null, hoursToClose: c.market.closes ? (c.market.closes - now) / H : null, pairId: pair && pair.status === 'verified' ? pair.id || null : null, origin: c.origin, title: view.title, decidedAt: Date.now() } });
        }
      });
      if (L.queue.length) drain();
      return { decisionId: r.id, created: r.created };
    } catch (e) { err('record evaluation', e); return null; }
  }
  // Paper orders go out as soon as a model decides, in the background, so the research cycle never waits
  // for them; each one waits the simulated latency and then reads a fresh book.
  let draining = null;
  function drain() {
    if (draining) return draining;
    // One order at a time within a portfolio (each is sized from the state the previous one left, so the
    // limits hold); portfolios run side by side.
    const one = async (x) => {
      try {
        const r = await pf.enter(x.model, x.opp, { regime: regimeNow().regime, now: Date.now() });
        if (r && r.status === 'skipped') L.lastSkip.set(`${x.model.id}|${x.opp.decisionId}`, Date.now());
        if (r && (r.status === 'filled' || r.status === 'partial')) L.entered++;
      } catch (e) { err(`paper entry ${x.model.id} ${x.opp.market.id}`, e); }
    };
    draining = (async () => {
      try {
        while (L.queue.length) {
          const batch = L.queue.splice(0);
          const by = new Map();
          for (const x of batch) { if (!by.has(x.model.id)) by.set(x.model.id, []); by.get(x.model.id).push(x); }
          await Promise.all([...by.values()].map(async (list) => { for (const x of list) await one(x); }));
        }
      } finally { draining = null; }
    })();
    return draining;
  }
  function onCycle({ now = Date.now(), rowOf, ok = true, ms = null, info = null }) {
    if (!L.ready) return;
    try { q.cycleIns.run(now, ms, ok ? 1 : 0, info ? JSON.stringify(info) : null); } catch (e) { err('cycle record', e); }
    if (L.busy) { log('[lab] previous learning pass still running; skipping this one'); return; }
    L.busy = true;
    const beliefs = L.beliefs; L.beliefs = new Map();
    (async () => {
      const t0 = Date.now();
      let resolvedN = 0;
      try {
        await drain();
        for (const m of models()) { try { await pf.manage(m, { rowOf, beliefs: beliefs.get(m.id) || new Map(), now: Date.now() }); } catch (e) { err(`portfolio ${m.id}`, e); } }
        try { book.track(rowOf, Date.now()); } catch (e) { err('track', e); }
        resolvedN = await resolutions(rowOf, Date.now());
        if (Date.now() - L.regimeAt > H) { L.regimeAt = Date.now(); recordRegime(); }
        director.tick(Date.now());
      } catch (e) { err('learning pass', e); } finally {
        L.busy = false;
        if (L.lastSkip.size > 5000) L.lastSkip.clear();
        if (L.entered || resolvedN) log(`[lab] pass: ${L.entered} paper position${L.entered === 1 ? '' : 's'} opened since the last pass, ${resolvedN} decision${resolvedN === 1 ? '' : 's'} resolved; ${Date.now() - t0} ms`);
        L.entered = 0;
      }
    })();
  }

  // ---------------------------------------------------------------- Resolution and postmortems
  async function resolutions(rowOf, now) {
    let budget = LAB.resolutionsPerCycle;
    const due = book.dueOpen(now, 400);
    const vanished = [];
    if (budget > due.length) for (const d of q.openAll.all()) { if (vanished.length >= 40) break; if ((d.closes == null || d.closes >= now) && !rowOf(d.market)) { const t = L.checked.get(d.market) || 0; if (now - t > 6 * H) vanished.push(d); } }
    let n = 0;
    const seen = new Set();
    for (const d of [...due, ...vanished]) {
      if (seen.has(d.market)) continue;
      seen.add(d.market);
      let res = research && research.state && research.state.resolved ? research.state.resolved.get(d.market) : null;
      if (!res) {
        if (budget <= 0) continue;
        const last = L.checked.get(d.market) || 0;
        if (now - last < (d.closes && now - d.closes < 6 * H ? 10 * 60e3 : 60 * 60e3)) continue;
        budget--;
        L.checked.set(d.market, now);
        const [venue, ...rest] = d.market.split(':');
        try {
          const r = await venues[venue].mod.resolutionOf(rest.join(':'));
          if (r.outcome) { res = { outcome: r.outcome, at: r.at || now }; if (research && research.state && research.state.resolved) research.state.resolved.set(d.market, res); }
          else if (r.closed && d.closes && now - d.closes > 30 * DAY) res = { outcome: 'void', at: now };
        } catch (e) { if (!/404/.test(String(e.status || e.message))) err(`resolution ${d.market}`, e); else if (d.closes && now - d.closes > 30 * DAY) res = { outcome: 'void', at: now }; }
      }
      if (!res) continue;
      n += settleMarket(d.market, res, now);
    }
    if (L.checked.size > 20000) L.checked.clear();
    return n;
  }
  function settleMarket(marketId, res, now = Date.now()) {
    let n = 0;
    for (const d of q.openOnMarket.all(marketId)) {
      const row = book.resolve(d.id, { outcome: res.outcome, at: res.at || now }, now);
      if (row) { n++; try { postmortem(row, now); } catch (e) { err(`postmortem ${d.id}`, e); } }
    }
    try { pf.settle(marketId, res, now); } catch (e) { err(`settle ${marketId}`, e); }
    return n;
  }
  function openingOf(id) {
    const evs = db.events(id);
    const op = evs.find((e) => e.kind === 'decision.opened') || evs.find((e) => e.kind === 'decision.revised' && e.data && e.data.features);
    if (op) return op.data;
    const imp = evs.find((e) => e.kind === 'decision.imported');
    return imp ? { imported: true, features: jsonOr((q.decGet.get(id) || {}).features, {}), ledger: imp.data.ledgerRecord } : null;
  }
  function postmortem(d, now = Date.now()) {
    if (q.pmFor.get(d.id)) return null;
    const opening = openingOf(d.id);
    const features = (opening && opening.features) || jsonOr(d.features, {});
    const pmx = postmortemOf(d, {
      opening: opening && !opening.imported ? opening : null, features,
      verdicts: q.verdictsFor.all(d.id), orders: q.ordersFor.all(d.id).map((o) => ({ ...o, detail: jsonOr(o.detail, {}) })),
      feedback: q.feedbackFor.all(d.id).map((f) => ({ ...f, tags: jsonOr(f.tags, []) })), similar: book.similar(features, { exclude: d.id, before: d.opened_at }), now,
    });
    const id = newId('pm', d.id);
    db.tx(() => {
      q.pmIns.run(id, d.id, now, pmx.kind, pmx.quality, pmx.outcome, pmx.quadrant, JSON.stringify(pmx.data));
      db.append('postmortem.created', id, { decision: d.id, kind: pmx.kind, quality: pmx.quality, outcome: pmx.outcome, quadrant: pmx.quadrant, proposals: pmx.data.proposals.map((p) => p.rule) }, now);
    });
    for (const p of pmx.data.proposals) invest.open({ source: 'postmortem', sourceId: d.id, rule: p.rule, example: { id: d.id, title: d.title, kind: 'postmortem', postmortem: id } }, now);
    return id;
  }

  // ---------------------------------------------------------------- Market regime
  function recordRegime() {
    try {
      const rows = [];
      for (const v of hub.enabledVenues()) { const s = hub.snapshotOf(v); for (const m of s.markets.values()) rows.push({ usd24: hub.usd24 ? hub.usd24(v, m) : null, ch24: m.ch24, mid: m.mid }); }
      const value = regimeValue(rows);
      if (value == null) return;
      const day = etDayKey(Date.now());
      const hist = db.meta.get('regime.history', []);
      const i = hist.findIndex((h) => h.day === day);
      if (i >= 0) hist[i] = { day, value: round(value, 3) }; else hist.push({ day, value: round(value, 3) });
      db.meta.set('regime.history', hist.slice(-400));
    } catch (e) { err('regime', e); }
  }
  function regimeNow() {
    if (!db) return { regime: 'learning' };
    const hist = db.meta.get('regime.history', []);
    const today = hist.find((h) => h.day === etDayKey(Date.now())) || { day: etDayKey(Date.now()), value: null };
    return regimeOf(hist, today);
  }

  // ---------------------------------------------------------------- Feedback
  function decisionForTarget(type, id) {
    if (!id) return null;
    if (type === 'decision') return q.decGet.get(id) || null;
    if (type === 'recommendation') return q.decByRec.get(id) || null;
    if (type === 'postmortem') { const p = q.pmGet.get(id); return p ? q.decGet.get(p.decision) : null; }
    return null;
  }
  function submitFeedback({ targetType = 'general', targetId = null, tags = [], text = '', category = null }, now = Date.now()) {
    const okTags = (Array.isArray(tags) ? tags : []).filter((t) => QUICK.some((x) => x.key === t)).slice(0, 8);
    const body = String(text || '').trim().slice(0, 2000);
    if (!okTags.length && !body) return { ok: false, status: 400, error: 'Choose at least one option or write a comment.' };
    if (!['decision', 'recommendation', 'postmortem', 'general', 'sports'].includes(targetType)) return { ok: false, status: 400, error: 'Unknown target.' };
    if (targetType === 'sports' && !/^kalshi:[A-Z0-9._-]{3,80}$/.test(String(targetId || ''))) return { ok: false, status: 400, error: 'A sports report needs the market it is about.' };
    if (okTags.includes('contextual') && !category) return { ok: false, status: 400, error: 'Choose what kind of contextual error it was.' };
    const d = decisionForTarget(targetType, targetId);
    if (targetType !== 'general' && targetType !== 'sports' && !d) return { ok: false, status: 404, error: 'DIINE has no decision record for this item yet (it is created at the next research cycle).' };
    const opening = d ? openingOf(d.id) : null;
    const features = (opening && opening.features) || (d ? jsonOr(d.features, {}) : null);
    const interp = interpretFeedback({ tags: okTags, text: body, features, decision: d, opening: opening && !opening.imported ? opening : null });
    const id = newId('f', `${targetType}|${targetId}`);
    const tests = interp.rules.map((r) => ({ rule: { template: r.template, params: r.params }, text: r.text, concern: r.concern, record: invest.preview({ template: r.template, params: r.params }) }));
    const counter = tests.filter((t) => t.record.matched >= 10 && t.record.kept >= 10 && t.record.lo != null && t.record.hi < 0);
    const similar = d ? book.similar(features, { exclude: d.id }) : null;
    const opened = interp.rules.map((r) => invest.open({ source: 'feedback', sourceId: id, rule: { template: r.template, params: r.params }, example: d ? { id: d.id, title: d.title, kind: 'feedback', feedback: id } : { kind: 'feedback', feedback: id } }, now)).filter(Boolean);
    const record = ownerRecord();
    const response = [
      interp.summary,
      counter.length ? `The record so far argues against part of this: ${counter.map((t) => `decisions where ${RULES[t.rule.template].describe(t.rule.params)} have done better than the rest (${fmtPct(t.record.matchedMean)} vs ${fmtPct(t.record.keptMean)}, ${t.record.matched} and ${t.record.kept} decisions)`).join('; ')}. DIINE will still test it, but on this evidence it expects the test to fail.` : null,
      similar && similar.n ? `${similar.n} similar decision${similar.n === 1 ? ' has' : 's have'} resolved: ${similar.won} went DIINE’s way${similar.meanReturn != null ? `, mean simulated return ${similar.meanReturn < 0 ? '−' : ''}${Math.abs(round(similar.meanReturn * 100, 1))}%` : ''}.` : null,
      opened.length ? `Testing ${opened.length === 1 ? 'one hypothesis' : `${opened.length} hypotheses`} on decisions made from now on: ${opened.map((i) => `“${i.ruleText}” (${i.statusLabel.toLowerCase()})`).join('; ')}. Nothing in DIINE’s recommendations changes unless a test holds, a challenger built on it beats the champion, and you approve the promotion.` : 'No testable rule follows from this, so it is recorded for the track record of your views.',
      interp.dataRequests.length ? `Data DIINE doesn’t have: ${interp.dataRequests.join('; ')}. Listed under Weaknesses as a missing source.` : null,
      record.n >= 5 ? `For calibration: on ${record.n} resolved decisions you gave a view on, your call matched the outcome ${round(record.accuracy.rate * 100, 0)}% of the time.` : null,
    ].filter(Boolean).join('\n\n');
    // A contextual error on a sports market becomes a permanent regression case in the sports engine.
    let sportsCase = null;
    if (okTags.includes('contextual') && sports) {
      try { sportsCase = sports.contextual({ feedbackId: id, category: String(category).slice(0, 40), text: body || null, marketId: targetType === 'sports' ? targetId : d ? d.market : null, decision: d ? d.id : null }, now); } catch (e) { err('sports report', e); }
    }
    const response2 = sportsCase ? `${response}\n\n${sportsCase.category}: ${sportsCase.text}` : response;
    const interpretation = { ...interp, tests, similar: similar ? { n: similar.n, won: similar.won, meanReturn: similar.meanReturn, cases: similar.cases.slice(0, 5) } : null, investigations: opened.map((i) => i.id), response: response2, sports: sportsCase };
    db.tx(() => {
      q.fbIns.run(id, now, targetType, targetId, d ? d.id : null, JSON.stringify(okTags), body || null, interp.stance, JSON.stringify(interp.concerns), JSON.stringify(opened.map((i) => i.id)), JSON.stringify(interpretation));
      db.append('feedback.received', id, { targetType, targetId, decision: d ? d.id : null, tags: okTags, text: body || null, stance: interp.stance, concerns: interp.concerns, investigations: opened.map((i) => i.id) }, now);
    });
    return { ok: true, id, decision: d ? d.id : null, interpretation };
  }
  function ownerRecord() {
    const rows = q.fbResolved.all().map((r) => ({ ...r, concerns: jsonOr(r.concerns, []) }));
    const withStance = rows.filter((r) => r.stance);
    const right = withStance.filter((r) => (r.stance > 0) === (r.outcome === r.side)).length;
    const diineRows = withStance.filter((r) => r.best_tier !== 'developing');
    const diineRight = diineRows.filter((r) => (r.best_tier === 'top') === (r.outcome === r.side)).length;
    const by = new Map();
    for (const r of rows) for (const c of r.concerns) { const e = by.get(c) || { concern: c, label: CONCERNS[c] || c, n: 0, lost: 0 }; e.n++; if (r.outcome !== r.side) e.lost++; by.set(c, e); }
    return { n: withStance.length, accuracy: rate(right, withStance.length), diine: rate(diineRight, diineRows.length), byConcern: [...by.values()].sort((a, b) => b.n - a.n), note: 'A view counts as right when a positive view (agree, strong, exceptional) went with a win or a negative one with a loss. DIINE’s own verdict counts Top as positive and rejected as negative; Developing is left out.' };
  }

  // ---------------------------------------------------------------- Comparison of models
  const ret = (d, cost) => (cost > 0 && cost < 100 ? ((d.outcome === d.side ? 100 : 0) - cost) / cost : null);
  function compare(m) {
    const ch = champion();
    if (!m || !ch || m.id === ch.id) return null;
    const since = Math.max(m.createdAt, ch.createdAt);
    const rows = q.compareRows.all(m.id, ch.id, since).map((r) => ({ ...r, event: r.event || r.market }));
    for (const r of rows) { const a = r.m_taken ? ret(r, r.m_cost ?? r.cost0) : 0; const b = r.c_taken ? ret(r, r.c_cost ?? r.cost0) : 0; r.diff = a == null || b == null ? null : a - b; r.mRet = r.m_taken ? ret(r, r.m_cost ?? r.cost0) : null; r.cRet = r.c_taken ? ret(r, r.c_cost ?? r.cost0) : null; }
    const net = meanCI(rows, (r) => r.diff, { seed: 71 });
    const probs = q.probPairs.all(m.id, ch.id, since).filter((r) => r.mp != null && r.cp != null);
    const y = (r) => (r.outcome === 'yes' ? 1 : 0);
    const same = probs.every((r) => Math.abs(r.mp - r.cp) < 1e-9);
    const ll = meanCI(probs.map((r) => ({ ...r, event: r.event || r.market })), (r) => logLoss(r.mp, y(r)) - logLoss(r.cp, y(r)), { seed: 73 });
    const seq = (key, taken) => rows.filter((r) => r[taken]).sort((a, b) => a.resolved_at - b.resolved_at).map((r) => r[key]).filter((x) => x != null);
    const ddM = drawdown(seq('mRet', 'm_taken')); const ddC = drawdown(seq('cRet', 'c_taken'));
    const th = thirds(rows, (r) => r.diff, (r) => r.resolved_at);
    const events = new Set(rows.map((r) => r.event)).size;
    const crit = [
      { key: 'events', label: 'Independent resolved events where either model traded', value: events, threshold: '≥ 50', pass: events >= 50 },
      { key: 'net', label: 'Net return difference per opportunity (90% interval)', value: net.lo != null ? `${round(net.mean * 100, 2)} points (${round(net.lo * 100, 2)} to ${round(net.hi * 100, 2)})` : net.mean != null ? `${round(net.mean * 100, 2)} points (too few for an interval)` : '—', threshold: 'lower bound > 0', pass: net.lo != null && net.lo > 0 },
      { key: 'logloss', label: 'Log-loss difference (negative is better)', value: same ? 'same probabilities as the champion' : ll.lo != null ? `${round(ll.mean, 4)} (${round(ll.lo, 4)} to ${round(ll.hi, 4)})` : '—', threshold: same ? 'not applicable' : 'upper bound ≤ 0', pass: same ? true : ll.hi != null && ll.hi <= 0 },
      { key: 'drawdown', label: 'Drawdown of $1 stakes, model vs champion', value: `${round(ddM, 2)} vs ${round(ddC, 2)}`, threshold: '≤ 1.25 × champion’s', pass: Math.abs(ddM) <= 1.25 * Math.abs(ddC) + 1e-9 },
      { key: 'consistency', label: 'Ahead in each third of the record', value: th.available ? `${th.positive} of 3` : 'not enough data', threshold: '≥ 2 of 3', pass: th.available && th.positive >= 2 },
    ];
    return { model: m.id, champion: ch.id, since, opportunities: rows.length, events, takenByModel: rows.filter((r) => r.m_taken).length, takenByChampion: rows.filter((r) => r.c_taken).length, net, logLoss: same ? null : ll, sameProbabilities: same, drawdown: { model: ddM, champion: ddC }, thirds: th, criteria: crit, eligible: crit.every((c) => c.pass), note: crit.every((c) => c.pass) ? 'Eligible for promotion; the owner decides.' : 'Not eligible: promotion needs every criterion met, and then the owner’s approval.' };
  }
  function promote(id, { by = 'owner', reason = null, rollback = false } = {}, now = Date.now()) {
    const m = model(id);
    const ch = champion();
    if (!m || m.retiredAt) return { ok: false, status: 404, error: 'No such active model.' };
    if (m.role === 'champion') return { ok: false, status: 400, error: 'Already the champion.' };
    const wasChampion = db.recent(['model.promoted'], 0, 500).some((e) => e.data.to === id) || SEED_MODELS.some((s) => s.id === id && s.role === 'champion');
    if (rollback && !wasChampion) return { ok: false, status: 400, error: 'Rollback can only return to a model that was champion before.' };
    const cmp = rollback ? null : compare(m);
    if (!rollback && !(cmp && cmp.eligible)) return { ok: false, status: 409, error: 'Not eligible: the challenger has not beaten the champion on enough independent evidence. DIINE does not promote unvalidated models, even on request.', comparison: cmp };
    db.tx(() => {
      q.modelRole.run('former-champion', ch.id);
      q.modelRole.run('champion', id);
      db.append('model.promoted', id, { from: ch.id, to: id, by, reason: reason ? String(reason).slice(0, 500) : null, rollback, comparison: cmp }, now);
    });
    log(`[lab] model ${id} promoted to champion (${rollback ? 'rollback' : 'evidence met'}; by ${by})`);
    return { ok: true, champion: model(id) };
  }

  // ---------------------------------------------------------------- Read views
  const decRow = (d) => d && ({ id: d.id, market: d.market, venue: d.venue, ticker: d.ticker, event: d.event, category: d.category, side: d.side, title: d.title, origin: d.origin, openedAt: d.opened_at, lastAt: d.last_at, closes: d.closes, firstTier: d.first_tier, bestTier: d.best_tier, tier: d.tier, evaluations: d.evaluations, p0: d.p0, pm0: d.pm0, q0: d.q0, cost0: d.cost0, ev0: d.ev0, evLo0: d.evlo0, edge0: d.edge0, pLast: d.p_last, costLast: d.cost_last, costMin: d.cost_min, midLast: d.mid_last, markouts: { h1: d.mo1, h6: d.mo6, h24: d.mo24 }, recId: d.rec_id, imported: !!d.imported, status: d.status, outcome: d.outcome, resolvedAt: d.resolved_at, closeMid: d.close_mid, simReturn: d.sim_return });
  function decisionsList(params) {
    const lim = Math.min(500, Math.max(1, parseInt(params.get('limit') || '100', 10) || 100));
    const off = Math.max(0, parseInt(params.get('offset') || '0', 10) || 0);
    const where = []; const args = [];
    const st = params.get('status'); if (st === 'open' || st === 'resolved' || st === 'void') { where.push('status = ?'); args.push(st); }
    const tier = params.get('tier'); if (tier === 'top' || tier === 'developing' || tier === 'rejected') { where.push('best_tier = ?'); args.push(tier); }
    const s = (params.get('q') || '').trim().slice(0, 80); if (s) { where.push('title LIKE ?'); args.push(`%${s.replace(/[%_]/g, '')}%`); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS n FROM decisions ${w}`).get(...args).n;
    const rows = db.prepare(`SELECT d.*, (SELECT quadrant FROM postmortems p WHERE p.decision = d.id LIMIT 1) AS quadrant FROM decisions d ${w} ORDER BY d.last_at DESC LIMIT ? OFFSET ?`).all(...args, lim, off);
    return { total, rows: rows.map((d) => ({ ...decRow(d), quadrant: d.quadrant, quadrantLabel: d.quadrant ? QUADRANTS[d.quadrant] : null })) };
  }
  function decisionDetail(id) {
    const d = q.decGet.get(id);
    if (!d) return null;
    const events = db.events(id).map((e) => ({ seq: e.seq, at: e.at, kind: e.kind, data: e.data }));
    const features = jsonOr(d.features, {});
    const pm = q.pmFor.get(id);
    return {
      decision: decRow(d), features, events, opening: openingOf(id),
      verdicts: q.verdictsFor.all(id), orders: q.ordersFor.all(id).map((o) => ({ ...o, detail: jsonOr(o.detail, null) })), positions: q.positionsFor.all(id),
      postmortem: pm ? { ...pm, data: jsonOr(pm.data, null), quadrantLabel: QUADRANTS[pm.quadrant] } : null,
      feedback: q.feedbackFor.all(id).map((f) => ({ ...f, tags: jsonOr(f.tags, []), concerns: jsonOr(f.concerns, []), investigation: jsonOr(f.investigation, []), interpretation: jsonOr(f.interpretation, null) })),
      similar: book.similar(features, { exclude: id }),
    };
  }
  function postmortemsList(params) {
    const kind = params.get('kind'); const quad = params.get('quadrant');
    const lim = Math.min(300, Math.max(1, parseInt(params.get('limit') || '100', 10) || 100));
    const rows = q.pmAll.all(lim * 4).filter((p) => (!kind || p.kind === kind) && (!quad || p.quadrant === quad)).slice(0, lim).map((p) => { const x = jsonOr(p.data, {}); return { id: p.id, decision: p.decision, at: p.at, kind: p.kind, quality: p.quality, outcome: p.outcome, quadrant: p.quadrant, quadrantLabel: QUADRANTS[p.quadrant], title: x.title, side: x.side, simReturn: x.simReturn, surprise: x.surprise, markout: x.markout, factError: x.factError, weaknesses: x.weaknesses, proposals: (x.proposals || []).length }; });
    const counts = {};
    for (const r of q.pmCounts.all()) counts[r.quadrant] = r.n;
    return { rows, counts, quadrants: QUADRANTS };
  }
  function feedbackList() {
    return { quick: QUICK, rows: q.fbAll.all(200).map((f) => ({ ...f, tags: jsonOr(f.tags, []), concerns: jsonOr(f.concerns, []), investigation: jsonOr(f.investigation, []), interpretation: jsonOr(f.interpretation, null) })), record: ownerRecord() };
  }
  function weaknesses() {
    const map = new Map();
    for (const p of q.pmPublished.all()) {
      const x = jsonOr(p.data, {});
      for (const w of x.weaknesses || []) { const e = map.get(w.tag) || { tag: w.tag, label: w.label.replace(/\d[\d.,$¢ ]*/g, '').replace(/\s+/g, ' ').trim(), n: 0, losses: 0, wins: 0, rule: null }; e.n++; if (p.outcome === 'lost') e.losses++; if (p.outcome === 'won') e.wins++; map.set(w.tag, e); }
      for (const pr of x.proposals || []) { const e = map.get(pr.tag); if (e && !e.rule) e.rule = pr.rule; }
    }
    const out = [...map.values()].map((e) => {
      const inv = e.rule ? q.invByRule.get(normRule(e.rule)) : null;
      return { ...e, kind: 'postmortems', investigation: inv ? inv.id : null, investigationStatus: inv ? STATUS_LABEL[inv.status] : 'Not under test', lossShare: e.n ? round(e.losses / e.n, 3) : null };
    }).sort((a, b) => b.losses - a.losses || b.n - a.n);
    const m = invest.missed();
    for (const r of m.byReason.filter((x) => x.meanReturn.lo != null && x.meanReturn.lo > 0)) out.push({ tag: `missed:${r.reason}`, label: `Passing on candidates because ${r.label.toLowerCase()} has cost money`, n: r.priced, losses: 0, kind: 'missed', investigationStatus: r.notExecutable ? 'Not executable at size' : 'Candidate for a looser gate', meanReturn: r.meanReturn });
    const cal = calibration(q.pubWithP.all().map((d) => ({ p: d.p0, y: d.outcome === 'yes' ? 1 : 0 })));
    for (const b of cal.bins.filter((x) => x.n >= 20 && Math.abs(x.predicted - x.observed) > 0.1)) out.push({ tag: `calibration:${b.lo}`, label: `Probabilities between ${b.lo * 100}% and ${b.hi * 100}% came true ${round(b.observed * 100, 0)}% of the time (predicted ${round(b.predicted * 100, 0)}%)`, n: b.n, losses: null, kind: 'calibration', investigationStatus: 'Calibration' });
    try { for (const s of (research.performance().suspensions || [])) out.push({ tag: `suspended:${s.key}`, label: `${s.label} suspended from Top: ${s.reason}`, n: s.resolved, losses: null, kind: 'suspension', investigationStatus: 'Suspended' }); } catch { /* research off */ }
    const reqs = new Map();
    for (const f of q.fbAll.all(500)) { const it = jsonOr(f.interpretation, {}); for (const r of (it && it.dataRequests) || []) reqs.set(r, (reqs.get(r) || 0) + 1); }
    for (const [r, n] of reqs) out.push({ tag: `data:${r}`, label: `Missing data source: ${r}`, n, losses: null, kind: 'data', investigationStatus: 'Needs a new source' });
    return out;
  }
  function intelligence(now = Date.now()) {
    const ch = champion();
    const series = ch ? pf.metrics(ch, now).equityCurve : [];
    const pubResolved = q.pubResolvedAll.all().map((d) => ({ ...d, event: d.event || d.market }));
    const pubOpened = q.pubOpenedAll.all();
    const pmTop = q.pmTop.all();
    const promotions = db.recent(['model.promoted'], 0, 100);
    const windows = [7, 30, 90].map((days) => {
      const cur = [now - days * DAY, now]; const pri = [now - 2 * days * DAY, now - days * DAY];
      const inR = (r, [a, b]) => r.resolved_at >= a && r.resolved_at < b;
      const inO = (r, [a, b]) => r.opened_at >= a && r.opened_at < b;
      const m = (w) => {
        const res = pubResolved.filter((r) => inR(r, w));
        const top = res.filter((r) => r.best_tier === 'top');
        const withP = res.filter((r) => r.p0 != null && r.pm0 != null);
        const y = (r) => (r.outcome === 'yes' ? 1 : 0);
        const ser = series.filter((p) => p.t >= w[0] && p.t < w[1]);
        let pk = -Infinity; let dd = 0; for (const p of ser) { pk = Math.max(pk, p.equity); dd = Math.min(dd, p.equity / pk - 1); }
        const opened = pubOpened.filter((r) => inO(r, w));
        const pms = pmTop.filter((p) => p.at >= w[0] && p.at < w[1]);
        return {
          resolved: res.length, events: new Set(res.map(eventOf)).size,
          roiTop: meanCI(top, (r) => r.sim_return, { seed: 81 }), roiPublished: meanCI(res, (r) => r.sim_return, { seed: 83 }),
          brier: meanCI(withP, (r) => (r.p0 - y(r)) ** 2 - (r.pm0 - y(r)) ** 2, { seed: 85 }),
          maxDrawdown: ser.length ? round(dd, 5) : null,
          avgEdge: opened.length ? round(mean(opened.map((r) => r.edge0).filter((x) => x != null)) ?? null, 2) : null,
          issued: { published: opened.length, top: opened.filter((r) => r.best_tier === 'top').length },
          profitable: rate(res.filter((r) => r.sim_return > 0).length, res.length),
          falsePositive: rate(pms.filter((p) => p.quality === 'unsound').length, pms.length),
          categories: [...res.reduce((mm, r) => mm.set(r.category || 'Other', (mm.get(r.category || 'Other') || 0) + 1), new Map()).entries()].sort((a, b) => b[1] - a[1]).slice(0, 4),
        };
      };
      const a = m(cur); const b = m(pri);
      const notes = [];
      if (a.resolved < 30 || b.resolved < 30) notes.push(`Small samples (${a.resolved} now, ${b.resolved} before): differences of this size are mostly noise.`);
      const share = (x) => (x.resolved ? (x.categories[0] || [null, 0])[1] / x.resolved : 0);
      if (a.categories[0] && b.categories[0] && (a.categories[0][0] !== b.categories[0][0] || Math.abs(share(a) - share(b)) > 0.2)) notes.push(`The mix changed (mostly ${a.categories[0][0]} now, ${b.categories[0][0]} before), so the periods are not like for like.`);
      if (promotions.some((e) => e.at >= pri[0] && e.at < now)) notes.push('The champion model changed during these periods.');
      if (!b.resolved) notes.push('No earlier period to compare with yet.');
      const pair = (k) => ({ current: a[k], prior: b[k] });
      return { days, from: cur[0], metrics: { resolved: pair('resolved'), events: pair('events'), roiTop: pair('roiTop'), roiPublished: pair('roiPublished'), brier: pair('brier'), maxDrawdown: pair('maxDrawdown'), avgEdge: pair('avgEdge'), issued: pair('issued'), profitable: pair('profitable'), falsePositive: pair('falsePositive') }, notes };
    });
    return {
      at: now, windows,
      definitions: {
        roiTop: 'Mean simulated return per dollar of Top recommendations that resolved in the period: a $1 stake at the all-in price DIINE first saw, held to resolution, after fees.',
        roiPublished: 'The same for everything DIINE published (Top and Developing).',
        brier: 'Mean Brier score of DIINE’s published probability minus the market price’s, on resolved decisions where DIINE published one. Below zero: better than the market.',
        maxDrawdown: 'Largest fall from a peak in the champion’s paper portfolio during the period.',
        avgEdge: 'Mean edge after costs, in points, of decisions DIINE published that opened in the period.',
        issued: 'Decisions opened in the period that DIINE published (Top or Developing).',
        profitable: 'Share of resolved published decisions whose simulated return was positive (90% Wilson interval).',
        falsePositive: 'Share of resolved Top recommendations whose postmortem found the decision unsound before the outcome.',
        intervals: 'Intervals are 90%, from resampling whole events.',
      },
      findings: { knowledge: invest.knowledge().slice(0, 6), investigations: invest.list(8) },
    };
  }
  function strategies() {
    const rows = q.pubResolvedAll.all().map((d) => ({ ...d, event: d.event || d.market }));
    const by = new Map();
    for (const r of rows) { const k = r.origin || 'other'; if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
    return { byOrigin: [...by.entries()].map(([origin, list]) => ({ origin, n: list.length, meanReturn: meanCI(list, (r) => r.sim_return, { seed: 87 }), winRate: rate(list.filter((r) => r.outcome === r.side).length, list.length) })), models: models().map((m) => { const x = pf.metrics(m); return { id: m.id, name: m.name, role: m.role, value: x.value, totalReturn: x.totalReturn, since: x.portfolio.createdAt }; }) };
  }
  function riskView(modelId) {
    const m = (modelId && model(modelId)) || champion();
    const x = pf.metrics(m);
    const open = x.open.map((p) => ({ ...p, pSide: p.pSide ?? (p.markCents != null ? p.markCents / 100 : null), pSideLo: p.pSideLo ?? null }));
    const closed = x.closed.filter((p) => p.cost > 0);
    const rets = closed.map((p) => p.pnl / p.cost);
    const avgStake = closed.length ? mean(closed.map((p) => p.cost)) / RISK.startCash : null;
    const groups = correlatedGroups(open).map((g) => ({ key: g.key, positions: g.positions.map((p) => ({ id: p.id, title: p.title, side: p.side, cost: round(p.cost, 2) })), cost: round(g.cost, 2), share: x.value > 0 ? round(g.cost / x.value, 4) : 0 }));
    const pfRow = q.pfOpen.get(m.id);
    return {
      model: m.id, limits: RISK, frozen: true, regime: regimeNow(), equity: x.value, cash: x.cash, invested: x.invested, utilization: x.utilization, exposureByCategory: x.exposureByCategory,
      groups, stress: stressTests(open, x.value), monteCarlo: monteCarlo(open), monteCarloLower: monteCarlo(open, { useLower: true, seed: 9 }), ruin: riskOfRuin(rets, avgStake),
      halt: pfRow ? haltState(pfRow, x.value) : { halted: null }, breaker: x.portfolio.breaker,
      note: 'These limits are read from Railway variables when the server starts and frozen. No model, review, assistant or API call can change them; a model can only be stricter. Changing one means changing the variable and restarting.',
      methods: [
        { name: 'Fractional Kelly on the lower probability bound', status: 'in use', note: `${RISK.kellyMax} × Kelly, computed at the lower end of DIINE’s interval, so uncertainty shrinks the stake.` },
        { name: 'Position, correlated-group, total-exposure and cash-reserve limits', status: 'in use', note: `${RISK.maxPositionPct}% / ${RISK.maxGroupPct}% / ${RISK.maxExposurePct}% of equity; at least ${RISK.minCashPct}% kept in cash.` },
        { name: 'Liquidity-adjusted sizing', status: 'in use', note: `At most ${RISK.maxDepthShare * 100}% of the depth within 2¢; orders walk a fresh book after ${RISK.latencyMs / 1000}s.` },
        { name: 'Drawdown circuit breaker and daily loss limit', status: 'in use', note: `${RISK.maxDrawdownPct}% from peak (owner clears it); ${RISK.dailyLossPct}% in a day (clears the next Eastern day).` },
        { name: 'Regime detection', status: regimeNow().regime === 'learning' ? 'collecting history' : 'in use', note: `Median absolute 24-hour move across liquid markets against its last 60 days; turbulent regimes halve new stakes.` },
        { name: 'Stress tests, Monte Carlo and risk of ruin', status: 'in use', note: 'Correlated positions share one draw; risk of ruin needs 20 closed positions.' },
        { name: 'Shared-event recognition', status: 'in use', note: 'Positions on one event, one verified cross-venue pair, one crypto asset and day, or one macro release are one group.' },
      ],
    };
  }
  function autonomyView(now = Date.now()) {
    const st = autonomy.get();
    const ch = champion();
    const x = ch ? pf.metrics(ch, now) : null;
    const closed = x ? x.closed.filter((p) => p.status === 'settled' || p.status === 'closed') : [];
    const posRows = closed.map((p) => ({ event: p.event || p.market, r: p.cost > 0 ? p.pnl / p.cost : null, t: p.closedAt }));
    const withP = q.pubWithP.all();
    const cal = calibration(withP.map((d) => ({ p: d.p0, y: d.outcome === 'yes' ? 1 : 0 })));
    const y = (d) => (d.outcome === 'yes' ? 1 : 0);
    const brier = meanCI(withP.map((d) => ({ ...d, event: d.event || d.market })), (d) => (d.p0 - y(d)) ** 2 - (d.pm0 - y(d)) ** 2, { seed: 89 });
    const cyc = q.cyclesSince.get(now - 30 * DAY);
    const src = Object.values(S.sourceStatus()).reduce((a, s) => ({ ok: a.ok + (s.ok || 0), errors: a.errors + (s.errors || 0) }), { ok: 0, errors: 0 });
    const violations = q.violations.get().n;
    const rd = readiness({
      days: x ? round((now - x.portfolio.createdAt) / DAY, 1) : null, events: new Set(posRows.map((r) => r.event)).size, ret: meanCI(posRows, (r) => r.r, { seed: 91 }),
      netVsTbill: x ? round(x.totalReturn - x.benchmarks.tbill, 5) : null, maxDrawdown: x ? x.maxDrawdown : null, ece: cal.n ? cal.ece : null, eceN: cal.n, brier,
      thirds: thirds(posRows, (r) => r.r, (r) => r.t), cycleRate: cyc.n ? cyc.ok / cyc.n : null, sourceErrorRate: src.ok + src.errors ? src.errors / (src.ok + src.errors) : null, violations, integrity: L.integrity ? L.integrity.ok : null,
    });
    return { level: st.level, name: LEVELS[st.level].name, set: st, levels: LEVELS, history: autonomy.history().map((e) => ({ at: e.at, ...e.data })), readiness: rd, realMoney: 'No code path can place a real order. Levels 3–5 are locked; meeting the readiness criteria does not unlock them.' };
  }
  function overview(now = Date.now()) {
    if (!L.ready) return { version: LAB_VERSION, ready: false, reason: L.reason, errors: L.errors.slice(-5) };
    const c = q.counts.get();
    const inv = Object.fromEntries(q.invCounts.all().map((r) => [r.status, r.n]));
    const size = db.sizeBytes();
    const ageDays = Math.max(1, (now - L.createdAt) / DAY);
    const perYear = size != null && ageDays >= 3 ? Math.round((size / ageDays) * 365) : null;
    const warnings = [];
    if (perYear != null && perYear > 0.6 * LAB.volumeBytes) warnings.push(`At the current rate the learning database grows by about ${Math.round(perYear / 1048576)} MB a year; the volume holds ${Math.round(LAB.volumeBytes / 1048576)} MB. Plan to enlarge the Railway volume.`);
    if (L.integrity && !L.integrity.ok) warnings.push(`The decision record failed its integrity check at event ${L.integrity.firstProblem && L.integrity.firstProblem.seq}: ${L.integrity.firstProblem && L.integrity.firstProblem.reason}.`);
    const ms = models().map((m) => { const x = pf.metrics(m, now); return { id: m.id, name: m.name, role: m.role, version: m.version, value: x.value, totalReturn: x.totalReturn, open: x.open.length, closed: x.closedCount, maxDrawdown: x.maxDrawdown, rules: rulesOf(m.config), breaker: x.portfolio.breaker }; });
    return {
      version: LAB_VERSION, ready: true, startedAt: L.startedAt, createdAt: L.createdAt,
      db: { sizeBytes: size, events: db.count(), head: db.head(), integrity: L.integrity, projectedBytesPerYear: perYear, volumeBytes: LAB.volumeBytes },
      counts: { decisions: c.decisions, open: c.open, resolved: c.resolved, voided: c.voided, rejectedTracked: c.rejected, imported: c.imported, postmortems: c.postmortems, feedback: c.feedback, knowledge: c.knowledge, investigations: { testing: inv.testing || 0, supported: inv.supported || 0, refuted: inv.refuted || 0, inconclusive: inv.inconclusive || 0 } },
      autonomy: { level: autonomy.get().level, name: LEVELS[autonomy.get().level].name }, models: ms, schedule: director.next(now), reports: director.list(6),
      llm: llmEnabled(), regime: regimeNow(), warnings, errors: L.errors.slice(-5), test: TEST,
    };
  }
  function history(params, owner = false) {
    const kinds = (params.get('kinds') || '').split(',').filter(Boolean);
    const all = ['decision.opened', 'decision.revised', 'decision.resolved', 'decision.imported', 'order.filled', 'order.partial', 'order.failed', 'order.skipped', 'position.settled', 'postmortem.created', 'feedback.received', 'investigation.opened', 'investigation.closed', 'investigation.example', 'model.created', 'model.promoted', 'portfolio.created', 'portfolio.epoch', 'risk.breaker', 'risk.breaker.cleared', 'autonomy.set', 'report.created'];
    const use = kinds.length ? kinds.filter((k) => all.includes(k)) : all.filter((k) => k !== 'decision.revised' && k !== 'order.skipped');
    const lim = Math.min(500, Math.max(1, parseInt(params.get('limit') || '150', 10) || 150));
    const rows = db.recent(use, 0, lim).map((e) => ({ seq: e.seq, at: e.at, kind: e.kind, subject: e.subject, summary: e.kind === 'feedback.received' && !owner ? 'Owner feedback (visible with the owner password)' : summarize(e) }));
    const byKind = Object.fromEntries(q.journalKinds.all().map((r) => [r.kind, r.n]));
    return { rows, byKind, integrity: L.integrity, head: db.head() };
  }
  function summarize(e) {
    const d = e.data || {};
    switch (e.kind) {
      case 'decision.opened': return `${d.tier === 'top' ? 'Top' : d.tier === 'developing' ? 'Developing' : 'Rejected'}: ${d.action || ''} ${d.market ? (d.market.eventTitle && d.market.label && d.market.eventTitle !== d.market.label ? `${d.market.eventTitle}: ${d.market.label}` : d.market.eventTitle || d.market.label) : ''}`.trim();
      case 'decision.resolved': return `Resolved ${String(d.outcome).toUpperCase()}${d.simReturn != null ? `; simulated return ${round(d.simReturn * 100, 1)}%` : ''}`;
      case 'decision.imported': return `Imported from research engine 1.0: ${d.ledgerRecord ? d.ledgerRecord.market.eventTitle || d.ledgerRecord.market.label : ''}`;
      case 'order.filled': case 'order.partial': case 'order.failed': return d.action === 'sell' ? `${d.model}: sold ${round(d.contracts, 0)} (${d.reason || ''})` : `${d.model}: ${e.kind.split('.')[1]} ${round(d.contracts, 0)} ${String(d.side).toUpperCase()} at ${round(d.avgCents, 2) ?? '—'}¢${d.reason ? ` — ${d.reason}` : ''}`;
      case 'order.skipped': return `Skipped: ${d.reason}`;
      case 'position.settled': return `Settled ${String(d.outcome).toUpperCase()}: ${d.pnlUsd >= 0 ? '+' : '−'}$${Math.abs(round(d.pnlUsd, 2))}`;
      case 'postmortem.created': return `${QUADRANTS[d.quadrant] || d.quadrant}${(d.proposals || []).length ? `; ${d.proposals.length} hypothesis${d.proposals.length === 1 ? '' : 'es'}` : ''}`;
      case 'feedback.received': return `Feedback (${(d.tags || []).join(', ') || 'comment'})${d.text ? `: “${String(d.text).slice(0, 80)}”` : ''}`;
      case 'investigation.opened': return `Hypothesis (${d.source}): ${d.title}`;
      case 'investigation.closed': return `Hypothesis ${d.status}`;
      case 'investigation.example': return `Another example (${d.source})`;
      case 'model.created': return `Model created: ${d.name} (${d.role})`;
      case 'model.promoted': return `${d.to} promoted to champion${d.rollback ? ' (rollback)' : ''} by ${d.by}`;
      case 'portfolio.created': return `Paper portfolio started with $${d.startCash}`;
      case 'portfolio.epoch': return `Portfolio closed for a new epoch by ${d.by}: ${d.reason}`;
      case 'risk.breaker': return `Circuit breaker tripped at ${d.drawdownPct}% drawdown`;
      case 'risk.breaker.cleared': return `Circuit breaker cleared by ${d.by}`;
      case 'autonomy.set': return `Autonomy level ${d.from ?? '—'} → ${d.to} (${d.by})`;
      case 'report.created': return d.headline;
      default: return e.kind;
    }
  }
  function learnedSince(t) {
    const pms = q.pmSince.all(t);
    return { resolved: pms.length, postmortems: { good: pms.filter((p) => p.quality === 'sound' && p.kind === 'recommendation').length, bad: pms.filter((p) => p.quality === 'unsound' && p.kind !== 'rejected').length, held: pms.filter((p) => p.kind !== 'recommendation').length }, knowledge: invest.knowledge().filter((k) => k.at >= t), opened: invest.list(300).filter((i) => i.openedAt >= t) };
  }
  function losses(days) {
    const w = days === 0 ? [etStart(Date.now()), Date.now()] : days === 1 ? [etStart(Date.now()) - DAY, etStart(Date.now())] : [Date.now() - days * DAY, Date.now()];
    const items = q.lossesIn.all(w[0], w[1]).map((p) => { const pm = p.decision ? q.pmFor.get(p.decision) : null; const dd = pm ? jsonOr(pm.data, {}) : {}; return { decision: p.decision, title: p.title, side: p.side, model: p.portfolio.replace(/^pf-/, '').replace(/-\d+$/, ''), pnl: round(p.proceeds_usd - p.cost_usd - p.fees_usd, 2), quadrant: pm ? QUADRANTS[pm.quadrant] : null, reason: dd.answers ? dd.answers.skill : null }; }).filter((p) => p.pnl < 0);
    return { items, total: items.reduce((a, p) => a + p.pnl, 0) };
  }
  const etStart = (t) => { const k = etDayKey(t); const [y, m, d] = k.split('-').map(Number); let g = Date.UTC(y, m - 1, d, 5); while (etDayKey(g) !== k) g += H; while (etDayKey(g - H) === k) g -= H; return g; };
  function stress() {
    const ch = champion();
    const r = riskView(ch && ch.id);
    return { positions: pf.metrics(ch).open.length, cost: r.invested, equity: r.equity, scenarios: r.stress, mc: r.monteCarlo };
  }
  function methods() {
    const n = q.counts.get().resolved;
    return [
      { method: 'Gradient-boosted classifier on decision features (LightGBM or XGBoost, via a Python worker)', prerequisite: 'About 500 resolved published decisions with full features', status: n >= 500 ? 'Data threshold met; not built yet' : `Waiting for data (${n} resolved)` },
      { method: 'Hierarchical Bayesian calibration by category (PyMC)', prerequisite: '30+ resolved decisions in each of several categories', status: 'Not built; the event-bootstrap intervals cover the current need' },
      { method: 'Online drift detection on engine errors (River-style ADWIN)', prerequisite: 'A steady stream of resolved decisions per engine', status: 'Partly covered by the daily deteriorating-engine check' },
      { method: 'Feature attribution (SHAP) for a learned model', prerequisite: 'A learned model to explain', status: 'Not applicable until a learned model exists' },
      { method: 'Embedding search over news for similar situations (pgvector)', prerequisite: 'A text-similarity need beyond the structured match', status: 'Structured similarity in use; revisit if it proves too coarse' },
    ];
  }
  function categories() { return q.categories.all().map((r) => r.category).filter(Boolean); }
  function searchDecision(words) {
    const rows = q.searchRecent.all(800);
    let best = null; let score = 0;
    for (const r of rows) { const t = normText(r.title); const s = words.filter((w) => t.includes(w)).length; if (s > score) { best = r; score = s; } }
    return best && score >= Math.max(1, Math.ceil(words.length / 3)) ? { ...best, opening: openingOf(best.id), features: jsonOr(best.features, {}) } : null;
  }

  // The whole chain is re-verified at start-up and by each daily review, without blocking the server.
  let checking = null;
  function checkIntegrity() {
    if (checking) return checking;
    checking = db.integrityAsync().then((r) => {
      L.integrity = r;
      log(`[lab] journal integrity ${r.ok ? 'verified' : `FAILED at ${JSON.stringify(r.firstProblem)}`}: ${r.events} events, head ${r.head.slice(0, 24)}, ${r.appendOnlyTriggers}/${r.expectedTriggers} protections, ${r.ms} ms`);
      return r;
    }).catch((e) => { err('integrity', e); return null; }).finally(() => { checking = null; });
    return checking;
  }
  // Research engine 1.0 recommendations that had already resolved when they were imported get the same
  // review as later ones, with what 1.0 recorded (it kept no full opening snapshot).
  function importedPostmortems(now) {
    let n = 0;
    for (const d of db.prepare("SELECT * FROM decisions WHERE imported = 1 AND status = 'resolved' AND id NOT IN (SELECT decision FROM postmortems)").all()) { try { if (postmortem(d, now)) n++; } catch (e) { err(`postmortem ${d.id}`, e); } }
    return n;
  }

  // ---------------------------------------------------------------- Start
  async function start() {
    if (!enabled) return;
    const opened = await openLearningDb(file, { log });
    if (!opened.ok) { L.reason = opened.reason; log(`[lab] not started: ${opened.reason}`); return; }
    db = opened; L.db = db;
    if (sports) sports.attachDb(db);
    if (radar) radar.attachDb(db);
    const now = Date.now();
    q = {
      modelsActive: db.prepare('SELECT * FROM models WHERE retired_at IS NULL'), modelGet: db.prepare('SELECT * FROM models WHERE id = ?'), modelCount: db.prepare('SELECT COUNT(*) AS n FROM models'),
      modelIns: db.prepare('INSERT INTO models (id, version, name, role, parent, created_at, config, origin, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'), modelRole: db.prepare('UPDATE models SET role = ? WHERE id = ?'),
      verdictIns: db.prepare('INSERT OR IGNORE INTO model_verdicts (model, decision, tier, at, p, p_side, p_side_lo, cost, ev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
      verdictsFor: db.prepare('SELECT * FROM model_verdicts WHERE decision = ? ORDER BY at'),
      ordersFor: db.prepare('SELECT * FROM orders WHERE decision = ? ORDER BY decided_at'), positionsFor: db.prepare('SELECT * FROM positions WHERE decision = ? ORDER BY opened_at'),
      feedbackFor: db.prepare('SELECT * FROM feedback WHERE decision = ? ORDER BY at'),
      decGet: db.prepare('SELECT * FROM decisions WHERE id = ?'), decByRec: db.prepare('SELECT * FROM decisions WHERE rec_id = ? ORDER BY opened_at DESC LIMIT 1'),
      openAll: db.prepare("SELECT id, market, closes FROM decisions WHERE status = 'open'"), openOnMarket: db.prepare("SELECT * FROM decisions WHERE market = ? AND status = 'open'"),
      cycleIns: db.prepare('INSERT OR IGNORE INTO cycles (at, ms, ok, info) VALUES (?, ?, ?, ?)'), cyclesSince: db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(ok), 0) AS ok FROM cycles WHERE at >= ?'),
      pmIns: db.prepare('INSERT INTO postmortems (id, decision, at, kind, quality, outcome, quadrant, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'), pmFor: db.prepare('SELECT * FROM postmortems WHERE decision = ? LIMIT 1'), pmGet: db.prepare('SELECT * FROM postmortems WHERE id = ?'),
      pmAll: db.prepare('SELECT * FROM postmortems ORDER BY at DESC LIMIT ?'), pmCounts: db.prepare('SELECT quadrant, COUNT(*) AS n FROM postmortems GROUP BY quadrant'), pmPublished: db.prepare("SELECT outcome, data FROM postmortems WHERE kind != 'rejected'"),
      pmTop: db.prepare("SELECT at, quality FROM postmortems WHERE kind = 'recommendation'"), pmSince: db.prepare('SELECT kind, quality, outcome FROM postmortems WHERE at >= ?'),
      fbIns: db.prepare('INSERT INTO feedback (id, at, target_type, target_id, decision, tags, text, stance, concerns, investigation, interpretation) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
      fbAll: db.prepare('SELECT * FROM feedback ORDER BY at DESC LIMIT ?'),
      fbResolved: db.prepare("SELECT f.stance, f.concerns, d.outcome, d.side, d.best_tier FROM feedback f JOIN decisions d ON d.id = f.decision WHERE d.status = 'resolved'"),
      invByRule: db.prepare('SELECT * FROM investigations WHERE rule = ? ORDER BY opened_at DESC LIMIT 1'), invCounts: db.prepare('SELECT status, COUNT(*) AS n FROM investigations GROUP BY status'),
      pubWithP: db.prepare("SELECT market, event, p0, pm0, outcome FROM decisions WHERE status = 'resolved' AND p0 IS NOT NULL AND pm0 IS NOT NULL AND best_tier IN ('top', 'developing')"),
      pubResolvedAll: db.prepare("SELECT id, market, event, side, category, origin, opened_at, resolved_at, best_tier, sim_return, outcome, p0, pm0 FROM decisions WHERE status = 'resolved' AND sim_return IS NOT NULL AND best_tier IN ('top', 'developing')"),
      pubOpenedAll: db.prepare("SELECT opened_at, best_tier, edge0 FROM decisions WHERE best_tier IN ('top', 'developing')"),
      compareRows: db.prepare(`SELECT d.id, d.market, d.event, d.side, d.outcome, d.resolved_at, d.cost0,
        (SELECT cost FROM model_verdicts v WHERE v.decision = d.id AND v.model = ?1 AND v.tier = 'top') AS m_cost, EXISTS (SELECT 1 FROM model_verdicts v WHERE v.decision = d.id AND v.model = ?1 AND v.tier = 'top') AS m_taken,
        (SELECT cost FROM model_verdicts v WHERE v.decision = d.id AND v.model = ?2 AND v.tier = 'top') AS c_cost, EXISTS (SELECT 1 FROM model_verdicts v WHERE v.decision = d.id AND v.model = ?2 AND v.tier = 'top') AS c_taken
        FROM decisions d WHERE d.status = 'resolved' AND d.opened_at >= ?3 AND EXISTS (SELECT 1 FROM model_verdicts v WHERE v.decision = d.id AND v.model IN (?1, ?2) AND v.tier = 'top')`),
      probPairs: db.prepare(`SELECT d.market, d.event, d.outcome, (SELECT p FROM model_verdicts v WHERE v.decision = d.id AND v.model = ?1 ORDER BY at LIMIT 1) AS mp, (SELECT p FROM model_verdicts v WHERE v.decision = d.id AND v.model = ?2 ORDER BY at LIMIT 1) AS cp FROM decisions d WHERE d.status = 'resolved' AND d.opened_at >= ?3`),
      counts: db.prepare(`SELECT (SELECT COUNT(*) FROM decisions) AS decisions, (SELECT COUNT(*) FROM decisions WHERE status = 'open') AS open, (SELECT COUNT(*) FROM decisions WHERE status = 'resolved') AS resolved, (SELECT COUNT(*) FROM decisions WHERE status = 'void') AS voided,
        (SELECT COUNT(*) FROM decisions WHERE best_tier = 'rejected') AS rejected, (SELECT COUNT(*) FROM decisions WHERE imported = 1) AS imported, (SELECT COUNT(*) FROM postmortems) AS postmortems, (SELECT COUNT(*) FROM feedback) AS feedback, (SELECT COUNT(*) FROM knowledge) AS knowledge`),
      violations: db.prepare("SELECT COUNT(*) AS n FROM orders WHERE action = 'buy' AND status IN ('filled', 'partial') AND -cash_usd > budget_usd + 0.5"),
      pfOpen: db.prepare('SELECT * FROM portfolios WHERE model = ? AND closed_at IS NULL ORDER BY epoch DESC LIMIT 1'),
      journalKinds: db.prepare('SELECT kind, COUNT(*) AS n FROM journal GROUP BY kind'),
      lossesIn: db.prepare("SELECT * FROM positions WHERE status != 'open' AND closed_at >= ? AND closed_at < ?"),
      categories: db.prepare('SELECT DISTINCT category FROM decisions'), searchRecent: db.prepare('SELECT * FROM decisions ORDER BY last_at DESC LIMIT ?'),
    };
    book = createDecisionBook(db);
    pf = createPortfolios({ db, venues, log });
    invest = createInvestigations({ db, log, onSupported: (inv, conf, t) => challengerFromInvestigation(inv, conf, t) });
    autonomy = createAutonomy({ db });
    L.createdAt = db.meta.get('createdAt', null) || (db.meta.set('createdAt', now), now);
    autonomy.init(now);
    for (const m of SEED_MODELS) if (!q.modelGet.get(m.id)) insertModel(m, now, 'seed');
    for (const m of models()) pf.ensure(m, now);
    if (!db.meta.get('import.ledger.v1', null) && research && research.state && research.state.ledger) {
      try { const n = book.importLedger(research.state.ledger.toJSON(), now); db.meta.set('import.ledger.v1', { at: now, records: n }); log(`[lab] imported ${n} recommendations from the research engine 1.0 ledger`); } catch (e) { err('ledger import', e); }
    }
    try { const n = importedPostmortems(now); if (n) log(`[lab] reviewed ${n} imported recommendations that had already resolved`); } catch (e) { err('imported postmortems', e); }
    director = createDirector({
      db, log, invest, models, portfolioMetrics: (m) => pf.metrics(m), compare, openingOf, evaluate: (t) => invest.evaluateAll(t),
      integrity: () => { checkIntegrity(); return L.integrity || { ok: true, events: db.count(), head: db.head(), pending: true }; }, regimeHistory: () => db.meta.get('regime.history', []), methods,
      researchHealth: () => research.health(),
    });
    assistant = createAssistant({
      decision: (id) => { const d = q.decGet.get(id); return d ? { ...d, opening: openingOf(id), features: jsonOr(d.features, {}) } : null; }, decisionDetail, searchDecision,
      searchDecisions: (words) => q.searchRecent.all(800).filter((r) => words.some((w) => String(r.title || '').toLowerCase().includes(String(w).toLowerCase()))).slice(0, 20).map(decRow),
      learnedSince, weaknesses, strategies, losses, intelligence: () => intelligence(), missed: () => invest.missed(), ownerRecord, stress, preview: (r) => invest.preview(r), categories,
      openInvestigation: (r, source) => invest.open({ source, rule: r }), status: () => { const o = overview(); const ch = o.models.find((m) => m.role === 'champion') || {}; return { autonomy: o.autonomy, autonomyName: o.autonomy.name, decisions: o.counts.decisions, resolved: o.counts.resolved, openInvestigations: o.counts.investigations.testing, knowledge: o.counts.knowledge, champion: ch, integrity: o.db.integrity || { ok: true } }; },
    });
    L.ready = true; L.reason = null; L.startedAt = now;
    log(`[lab] DIINE Lab ${LAB_VERSION} ready: ${q.counts.get().decisions} decisions, ${models().length} models, autonomy level ${autonomy.get().level}; journal ${db.count()} events (head ${db.head().slice(0, 16)}); risk limits frozen: Kelly ${RISK.kellyMax}, position ${RISK.maxPositionPct}%, group ${RISK.maxGroupPct}%, exposure ${RISK.maxExposurePct}%, cash ${RISK.minCashPct}%, drawdown ${RISK.maxDrawdownPct}%`);
    await checkIntegrity();
    try { director.tick(Date.now()); } catch (e) { err('first review', e); }
    const timer = setInterval(() => { if (!L.busy) { try { director.tick(Date.now()); } catch (e) { err('scheduled review', e); } } }, 60e3);
    if (timer.unref) timer.unref();
  }

  const guard = (fn) => (...a) => { if (!L.ready) return { error: `DIINE Lab is not available: ${L.reason}`, status: 503 }; return fn(...a); };
  return {
    start, state: L, hooks: { onEvaluated, onCycle, championPolicy },
    overview, ready: () => L.ready,
    portfolio: guard((id) => { const m = (id && model(id)) || champion(); if (!m) return { status: 404, error: 'No such model.' }; return { model: m, ...pf.metrics(m), positions: pf.positions(pf.ensure(m).id, 300), comparison: m.role === 'champion' ? null : compare(m) }; }),
    decisions: guard(decisionsList), decision: guard((id) => decisionDetail(id) || { status: 404, error: 'No decision with this id.' }),
    postmortems: guard(postmortemsList), postmortem: guard((id) => { const p = q.pmGet.get(id) || q.pmFor.get(id); return p ? { ...p, data: jsonOr(p.data, null), quadrantLabel: QUADRANTS[p.quadrant] } : { status: 404, error: 'No postmortem with this id.' }; }),
    feedback: guard(feedbackList), investigations: guard(() => ({ rows: invest.list(300), test: TEST, labels: STATUS_LABEL })), investigation: guard((id) => invest.get(id) || { status: 404, error: 'No investigation with this id.' }),
    knowledge: guard(() => ({ rows: invest.knowledge() })), weaknesses: guard(() => ({ rows: weaknesses() })), missed: guard(() => invest.missed()),
    models: guard(() => ({ rows: models().map((m) => ({ ...m, rules: rulesOf(m.config), portfolio: (({ value, totalReturn, maxDrawdown, closedCount, open }) => ({ value, totalReturn, maxDrawdown, closed: closedCount, open: open.length }))(pf.metrics(m)), comparison: m.role === 'champion' ? null : compare(m) })), promotions: db.recent(['model.promoted', 'model.created'], 0, 100).map((e) => ({ at: e.at, kind: e.kind, ...e.data, comparison: undefined })), rules: Object.entries(RULES).map(([k, r]) => ({ template: k, label: r.label })) })),
    reports: guard(() => ({ rows: director.list(120), next: director.next() })), report: guard((id) => director.get(id) || { status: 404, error: 'No report with this id.' }),
    risk: guard((id) => riskView(id)), autonomy: guard(() => autonomyView()), integrity: guard(() => ({ ...L.integrity, head: db.head(), sizeBytes: db.sizeBytes() })), history: guard((params, owner) => history(params, owner)), intelligence: guard(() => intelligence()),
    ask: guard(async (body, owner) => { const o = { decisionId: body.decisionId || null, owner, confirm: !!body.confirm }; return body.mode === 'llm' && owner ? assistant.askLLM(body.question, o) : assistant.ask(body.question, o); }),
    submitFeedback: guard((body) => submitFeedback(body)),
    promote: guard((id, body) => promote(id, { by: 'owner', reason: body.reason, rollback: !!body.rollback })),
    createExperiment: guard((body) => createExperiment({ name: body.name, rules: body.rules || (body.rule ? [body.rule] : []), base: body.base, kelly: body.kelly, notes: body.notes, by: 'owner' })),
    setAutonomy: guard((body) => autonomy.set(body.level, { by: 'owner', reason: body.reason ? String(body.reason).slice(0, 300) : null })),
    clearBreaker: guard((id) => { const m = model(id) || champion(); return pf.clearBreaker(m, 'owner'); }),
    newEpoch: guard((id, body) => { const m = model(id); if (!m) return { ok: false, status: 404, error: 'No such model.' }; if (!body.reason || String(body.reason).trim().length < 10) return { ok: false, status: 400, error: 'Give a reason (at least 10 characters); it is kept with the closed portfolio.' }; return pf.newEpoch(m, { by: 'owner', reason: String(body.reason).slice(0, 300) }); }),
    autonomyLevel: () => (L.ready ? autonomy.get().level : 2),
    settleMarket: (id, res) => (L.ready ? settleMarket(id, res) : 0),
  };
}
void mean; void diffCI; void TIER_RANK;
