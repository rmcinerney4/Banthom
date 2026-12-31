// The research director: scheduled reviews that read the record and report. Daily at 06:30, weekly on
// Mondays at 07:00 and monthly on the 1st at 07:30, Eastern time; a review missed while the server was
// down runs when it comes back. Reviews may open investigations (hypotheses to test); they cannot change
// models, trading permissions, risk limits or security settings, and nothing here has access to them.
import { round } from '../research/math.mjs';
import { jsonOr, newId } from './db.mjs';
import { meanCI, diffCI, rate } from './stats.mjs';
import { RULES, ruleMatches } from './models.mjs';

const DAY = 86400e3;
const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
export function etWall(t) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, hh: +p.hour, mm: +p.minute, dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
export function etToEpoch(y, m, d, hh, mm) {
  let t = Date.UTC(y, m - 1, d, hh, mm);
  for (let i = 0; i < 2; i++) { const w = etWall(t); const asUtc = Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm); t += Date.UTC(y, m - 1, d, hh, mm) - asUtc; }
  return t;
}
// The most recent scheduled time at or before `now` for each kind.
export function lastSlot(kind, now) {
  const w = etWall(now);
  if (kind === 'daily') { let t = etToEpoch(w.y, w.m, w.d, 6, 30); if (t > now) { const y = etWall(now - DAY); t = etToEpoch(y.y, y.m, y.d, 6, 30); } return t; }
  if (kind === 'weekly') { for (let k = 0; k < 8; k++) { const x = etWall(now - k * DAY); if (x.dow === 1) { const t = etToEpoch(x.y, x.m, x.d, 7, 0); if (t <= now) return t; } } return null; }
  if (kind === 'monthly') { let t = etToEpoch(w.y, w.m, 1, 7, 30); if (t > now) { const pm = w.m === 1 ? { y: w.y - 1, m: 12 } : { y: w.y, m: w.m - 1 }; t = etToEpoch(pm.y, pm.m, 1, 7, 30); } return t; }
  return null;
}
export const SPAN = { daily: DAY, weekly: 7 * DAY, monthly: 30 * DAY };

export function createDirector(ctx) {
  const { db, log = () => {} } = ctx;
  const qRes = db.prepare("SELECT * FROM decisions WHERE status IN ('resolved', 'void') AND resolved_at >= ? AND resolved_at < ? ORDER BY resolved_at");
  const qPub = db.prepare("SELECT * FROM decisions WHERE status = 'resolved' AND sim_return IS NOT NULL AND best_tier IN ('top', 'developing')");
  const qPm = db.prepare('SELECT * FROM postmortems WHERE at >= ? AND at < ? ORDER BY at');
  const qFb = db.prepare('SELECT * FROM feedback WHERE at >= ? AND at < ? ORDER BY at');
  const qCycles = db.prepare('SELECT * FROM cycles WHERE at >= ? AND at < ?');
  const qIns = db.prepare('INSERT INTO reports (id, at, kind, period_start, period_end, data) VALUES (?, ?, ?, ?, ?, ?)');
  const qList = db.prepare('SELECT id, at, kind, period_start, period_end FROM reports ORDER BY at DESC LIMIT ?');
  const qGet = db.prepare('SELECT * FROM reports WHERE id = ?');
  const qLatest = db.prepare('SELECT * FROM reports WHERE kind = ? ORDER BY at DESC LIMIT 1');
  const qInvWindow = db.prepare('SELECT id, status, title, opened_at, updated_at, source FROM investigations WHERE updated_at >= ? OR opened_at >= ?');
  const qKnow = db.prepare('SELECT * FROM knowledge WHERE at >= ?');
  const rows = (list) => list.map((r) => ({ ...r, features: jsonOr(r.features, {}), event: r.event || r.market }));

  function resolvedSection(from, to) {
    const list = rows(qRes.all(from, to));
    const pms = new Map(qPm.all(from - 2 * DAY, to + DAY).map((p) => [p.decision, p]));
    const kindOf = (d) => (d.best_tier === 'top' ? 'recommendation' : d.best_tier === 'developing' ? 'watch' : 'rejected');
    const by = {};
    for (const k of ['recommendation', 'watch', 'rejected']) {
      const xs = list.filter((d) => kindOf(d) === k && d.sim_return != null);
      by[k] = { n: list.filter((d) => kindOf(d) === k).length, priced: xs.length, won: xs.filter((d) => d.outcome === d.side).length, meanReturn: xs.length ? round(xs.reduce((a, d) => a + d.sim_return, 0) / xs.length, 4) : null };
    }
    return { total: list.length, voided: list.filter((d) => d.status === 'void').length, byKind: by,
      items: list.filter((d) => d.best_tier !== 'rejected').slice(-25).map((d) => ({ id: d.id, title: d.title, side: d.side, outcome: d.outcome, tier: d.best_tier, simReturn: d.sim_return, quadrant: pms.get(d.id) ? pms.get(d.id).quadrant : null })) };
  }
  function errorsSection(from, to) {
    return qPm.all(from, to).map((p) => ({ ...p, data: jsonOr(p.data, {}) })).filter((p) => p.data.factError || (p.data.surprise != null && p.data.surprise < 0.1 && p.kind !== 'rejected'))
      .map((p) => ({ decision: p.decision, title: p.data.title, kind: p.kind, surprise: p.data.surprise, factError: p.data.factError, quadrant: p.quadrant }));
  }
  function dataSection(from, to) {
    const cs = qCycles.all(from, to);
    const ok = cs.filter((c) => c.ok).length;
    let sources = null; let errors = [];
    try { const h = ctx.researchHealth(); sources = h.sources; errors = (h.errors || []).filter((e) => e.at >= from); } catch { /* research off */ }
    return { cycles: cs.length, ok, successRate: cs.length ? round(ok / cs.length, 4) : null, medianSeconds: cs.length ? round([...cs].sort((a, b) => a.ms - b.ms)[cs.length >> 1].ms / 1000, 1) : null, researchErrors: errors.length, sampleErrors: errors.slice(-5), sources };
  }
  function feedbackSection(from, to) {
    const fb = qFb.all(from, to).map((f) => ({ ...f, tags: jsonOr(f.tags, []), concerns: jsonOr(f.concerns, []) }));
    const count = new Map();
    for (const f of fb) for (const c of f.concerns) count.set(c, (count.get(c) || 0) + 1);
    return { n: fb.length, concerns: [...count.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ concern: k, n })) };
  }
  // Engines whose recent published decisions did clearly worse than their own longer record.
  function deteriorating(now) {
    const all = rows(qPub.all());
    const by = new Map();
    for (const d of all) { const k = d.origin || 'other'; if (!by.has(k)) by.set(k, []); by.get(k).push(d); }
    const out = [];
    for (const [k, list] of by) {
      const recent = list.filter((d) => d.resolved_at >= now - 14 * DAY); const prior = list.filter((d) => d.resolved_at < now - 14 * DAY && d.resolved_at >= now - 74 * DAY);
      if (recent.length < 10 || prior.length < 10) { out.push({ engine: k, recent: recent.length, prior: prior.length, status: 'too few to compare' }); continue; }
      const dd = diffCI(recent, prior, (d) => d.sim_return, { seed: 53 });
      out.push({ engine: k, recent: recent.length, prior: prior.length, diff: dd.diff, lo: dd.lo, hi: dd.hi, status: dd.hi != null && dd.hi < 0 ? 'deteriorating' : dd.lo != null && dd.lo > 0 ? 'improving' : 'no clear change' });
    }
    return out;
  }
  function missedSection(from, to) {
    return rows(qRes.all(from, to)).filter((d) => d.best_tier !== 'top' && d.sim_return != null && d.sim_return > 0.5).slice(-15)
      .map((d) => ({ id: d.id, title: d.title, side: d.side, tier: d.best_tier, cost0: d.cost0, simReturn: d.sim_return, reason: (d.features.rejects || [])[0] || (d.features.failedGates || [])[0] || null }));
  }
  function performanceSection(now, span) {
    return ctx.models().map((m) => { const x = ctx.portfolioMetrics(m); const v = x.equityCurve.filter((p) => p.t <= now - span).slice(-1)[0]; return { model: m.id, role: m.role, value: x.value, periodReturn: v ? round(x.value / v.equity - 1, 5) : null, totalReturn: x.totalReturn, maxDrawdown: x.maxDrawdown, open: x.open.length, closed: x.closedCount }; });
  }
  function newsSourcesSection(from) {
    const list = rows(qPub.all()).filter((d) => d.resolved_at >= from && (d.features.newsCount || 0) > 0);
    const by = new Map();
    for (const d of list) {
      const opening = ctx.openingOf(d.id);
      for (const n of (opening && opening.news) || []) { const k = n.domain || 'unknown'; const e = by.get(k) || { domain: k, tier: n.tier, decisions: 0, won: 0, ret: 0 }; e.decisions++; if (d.outcome === d.side) e.won++; e.ret += d.sim_return; by.set(k, e); }
    }
    return [...by.values()].map((e) => ({ ...e, winRate: round(e.won / e.decisions, 3), meanReturn: round(e.ret / e.decisions, 4) })).sort((a, b) => b.decisions - a.decisions).slice(0, 25);
  }
  function mistakesSection(from, to) {
    const count = new Map();
    for (const p of qPm.all(from, to)) {
      if (p.outcome !== 'lost' || p.kind === 'rejected') continue;
      for (const w of (jsonOr(p.data, {}).weaknesses || [])) { const e = count.get(w.tag) || { tag: w.tag, label: w.label, n: 0 }; e.n++; count.set(w.tag, e); }
    }
    return [...count.values()].sort((a, b) => b.n - a.n).slice(0, 12);
  }
  // In-sample screen of simple splits; the strongest few become prospective investigations.
  function screen(now, { open = true, limit = 3 } = {}) {
    const all = rows(qPub.all());
    const cands = [];
    const cats = [...new Set(all.map((d) => d.category).filter(Boolean))];
    for (const c of cats) cands.push({ template: 'category_exclude', params: { category: c } });
    for (const min of [5, 10, 20]) cands.push({ template: 'extreme_price', params: { min } });
    for (const hours of [168, 720]) cands.push({ template: 'long_lockup', params: { hours } });
    for (const usd of [500, 2000]) cands.push({ template: 'thin_depth', params: { usd } });
    cands.push({ template: 'min_families', params: { n: 2 } }, { template: 'contradiction', params: {} }, { template: 'recycled_news', params: {} }, { template: 'already_moved', params: { cents: 5 } }, { template: 'resolution_medium', params: {} });
    const res = cands.map((r) => {
      const ap = all.filter((d) => RULES[r.template] && (RULES[r.template].needs || []).every((k) => d.features[k] != null));
      const m = ap.filter((d) => ruleMatches(r, d.features)); const k = ap.filter((d) => !ruleMatches(r, d.features));
      if (m.length < 15 || k.length < 15) return null;
      return { rule: r, ...diffCI(k, m, (d) => d.sim_return, { seed: 59 }), matched: m.length, kept: k.length };
    }).filter(Boolean).sort((a, b) => (b.lo ?? -9) - (a.lo ?? -9));
    const opened = [];
    if (open) for (const x of res.filter((x) => x.lo != null && x.lo > 0 && x.meanB < 0).slice(0, limit)) { const inv = ctx.invest.open({ source: 'weekly', rule: x.rule }, now); if (inv) opened.push(inv.id); }
    return { screened: cands.length, testable: res.length, top: res.slice(0, 8).map((x) => ({ rule: x.rule, matched: x.matched, kept: x.kept, diff: x.diff, lo: x.lo, hi: x.hi })), opened, note: 'In-sample screen: these splits are only hypotheses. Each one opened as an investigation is judged on decisions made after today.' };
  }
  function thresholdsSection() {
    const all = rows(qPub.all());
    const nearMiss = new Map();
    for (const d of all) { const fg = d.features.failedGates || []; if (fg.length === 1 && d.best_tier !== 'top') { const k = fg[0]; if (!nearMiss.has(k)) nearMiss.set(k, []); nearMiss.get(k).push(d); } }
    return [...nearMiss.entries()].map(([g, list]) => { const m = meanCI(list, (d) => d.sim_return, { seed: 61 }); return { gate: g, decisions: list.length, meanReturn: m, suggestion: m.lo != null && m.lo > 0 ? `Decisions that failed only the ${g} gate would have made money: a challenger with a looser ${g} gate is worth testing.` : m.hi != null && m.hi < 0 ? `The ${g} gate is doing its job: decisions that failed only it lost money.` : 'No clear evidence either way yet.' }; });
  }
  function modelVsMarket(from) {
    const list = rows(qPub.all()).filter((d) => d.resolved_at >= from && d.p0 != null && d.pm0 != null);
    const y = (d) => (d.outcome === 'yes' ? 1 : 0);
    const m = meanCI(list, (d) => (d.p0 - y(d)) ** 2 - (d.pm0 - y(d)) ** 2, { seed: 67 });
    return { n: list.length, events: m.events, brierDiff: m, note: list.length < 30 ? 'Fewer than 30 resolved decisions with DIINE probabilities: no conclusion.' : m.hi != null && m.hi < 0 ? 'DIINE’s probabilities beat the market’s on these.' : m.lo != null && m.lo > 0 ? 'The market’s probabilities beat DIINE’s on these.' : 'No clear difference from the market.' };
  }

  function build(kind, now) {
    const span = SPAN[kind];
    const from = now - span;
    const data = { kind, at: now, from, to: now };
    data.resolved = resolvedSection(from, now);
    data.unusualErrors = errorsSection(from, now);
    data.dataQuality = dataSection(from, now);
    data.feedback = feedbackSection(from, now);
    data.missed = missedSection(from, now);
    data.deteriorating = deteriorating(now);
    data.investigations = ctx.evaluate(now);
    data.integrity = ctx.integrity();
    if (kind !== 'daily') {
      data.performance = performanceSection(now, span);
      data.newsSources = newsSourcesSection(from);
      data.modelVsMarket = modelVsMarket(from);
      data.recurringMistakes = mistakesSection(from, now);
      data.newIndicators = screen(now, { open: true, limit: kind === 'monthly' ? 5 : 3 });
      data.thresholds = thresholdsSection();
    }
    if (kind === 'monthly') {
      data.models = ctx.models().filter((m) => m.role !== 'champion').map((m) => ({ model: m.id, comparison: ctx.compare(m) }));
      data.regimes = ctx.regimeHistory().slice(-31);
      data.methods = ctx.methods();
      data.improvements = { investigations: qInvWindow.all(from, from).map((i) => ({ id: i.id, title: i.title, status: i.status, source: i.source })), knowledge: qKnow.all(from).map((k) => ({ id: k.id, statement: k.statement, status: k.status })) };
      data.missedSummary = ctx.invest.missed();
    }
    data.headline = headline(kind, data);
    return data;
  }
  function headline(kind, d) {
    const r = d.resolved;
    const parts = [`${r.total} decision${r.total === 1 ? '' : 's'} resolved`];
    if (r.byKind.recommendation.n) parts.push(`${r.byKind.recommendation.won} of ${r.byKind.recommendation.priced} Top recommendations won`);
    if (d.missed.length) parts.push(`${d.missed.length} passed-over candidate${d.missed.length === 1 ? '' : 's'} would have more than doubled`);
    if (d.unusualErrors.length) parts.push(`${d.unusualErrors.length} surprise${d.unusualErrors.length === 1 ? '' : 's'} to review`);
    const det = d.deteriorating.filter((x) => x.status === 'deteriorating');
    if (det.length) parts.push(`deteriorating: ${det.map((x) => x.engine).join(', ')}`);
    if (!d.integrity.ok) parts.push('THE DECISION RECORD FAILED ITS INTEGRITY CHECK');
    return `${kind[0].toUpperCase()}${kind.slice(1)} review: ${parts.join('; ')}.`;
  }
  function run(kind, now = Date.now(), { note = null } = {}) {
    const t0 = Date.now();
    const data = build(kind, now);
    if (note) data.note = note;
    const id = newId('rep', kind);
    db.tx(() => { qIns.run(id, now, kind, now - SPAN[kind], now, JSON.stringify(data)); db.append('report.created', id, { kind, headline: data.headline, integrity: { ok: data.integrity.ok, head: data.integrity.head, events: data.integrity.events } }, now); db.meta.set(`report.${kind}.last`, now); });
    log(`[lab] ${data.headline} (${Date.now() - t0} ms; journal head ${String(data.integrity.head).slice(0, 16)}, ${data.integrity.events} events)`);
    return id;
  }
  // Run whatever is due. A fresh database runs each review once, labelled as the initial run.
  function tick(now = Date.now()) {
    const ran = [];
    for (const kind of ['daily', 'weekly', 'monthly']) {
      const last = db.meta.get(`report.${kind}.last`, null);
      const slot = lastSlot(kind, now);
      if (last == null) { ran.push(run(kind, now, { note: 'Initial run when the learning system first started; scheduled runs follow.' })); continue; }
      if (slot != null && last < slot) ran.push(run(kind, now, { note: now - slot > 3600e3 ? `Catch-up: the scheduled time (${new Date(slot).toISOString()}) passed while the server was down or busy.` : null }));
    }
    return ran;
  }
  const next = (now = Date.now()) => Object.fromEntries(['daily', 'weekly', 'monthly'].map((k) => { const s = lastSlot(k, now); const step = k === 'daily' ? DAY : k === 'weekly' ? 7 * DAY : null; let n = s + (step || 0); if (k === 'monthly') { const w = etWall(s + 2 * DAY); const nm = w.m === 12 ? { y: w.y + 1, m: 1 } : { y: w.y, m: w.m + 1 }; n = etToEpoch(nm.y, nm.m, 1, 7, 30); } return [k, n]; }));
  return { tick, run, build, next, list: (n = 60) => qList.all(n), get: (id) => { const r = qGet.get(id); return r ? { ...r, data: jsonOr(r.data, null) } : null; }, latest: (kind) => { const r = qLatest.get(kind); return r ? { ...r, data: jsonOr(r.data, null) } : null; }, screen, deteriorating };
}
void rate;
