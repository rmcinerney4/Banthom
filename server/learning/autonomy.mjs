// Autonomy levels. The level says what DIINE may do on its own; only the owner changes it, every change is
// journaled, and performance never raises it. Levels 0–2 are implemented. Levels 3–5 are designed (the
// readiness criteria below are computed live) but locked: there is no code that can send a real order,
// and unlocking them needs a separate, explicit authorization and an execution component that does not
// exist yet.
export const LEVELS = [
  { level: 0, name: 'Research only', does: 'DIINE researches and records decisions, but publishes no recommendations and runs no portfolios.', implemented: true },
  { level: 1, name: 'Recommendations', does: 'DIINE publishes recommendations with full reasoning; the owner decides everything. No portfolios trade.', implemented: true },
  { level: 2, name: 'Paper trading', does: 'DIINE also runs its paper portfolios on its own: entries, exits, sizing and staying in cash, under the fixed risk limits. No real money.', implemented: true },
  { level: 3, name: 'Assisted trading', does: 'DIINE would prepare real orders for the owner to approve one at a time.', implemented: false },
  { level: 4, name: 'Limited autonomy', does: 'DIINE would place small real orders inside tight limits, with the owner able to veto.', implemented: false },
  { level: 5, name: 'Autonomous within limits', does: 'DIINE would manage a real-money allocation within risk limits set by the owner.', implemented: false },
];
export const MAX_IMPLEMENTED = 2;

export function createAutonomy({ db }) {
  const get = () => db.meta.get('autonomy', null);
  function init(now = Date.now()) {
    if (get()) return get();
    const st = { level: 2, at: now, by: 'owner brief', reason: 'Set at installation from the owner’s instruction of 31 Dec 2026: “For now, implement Levels 0–2 fully.” The owner can lower it at any time.' };
    db.tx(() => { db.meta.set('autonomy', st); db.append('autonomy.set', 'autonomy', { from: null, to: 2, by: st.by, reason: st.reason }, now); });
    return st;
  }
  function set(level, { by, reason }, now = Date.now()) {
    const cur = get() || init(now);
    const L = Number(level);
    if (!Number.isInteger(L) || L < 0 || L > 5) return { ok: false, error: 'Levels run from 0 to 5.' };
    if (L > MAX_IMPLEMENTED) return { ok: false, error: `Level ${L} (${LEVELS[L].name}) is locked. There is no execution component that can place real orders, and enabling one needs its own explicit authorization, build and review; meeting the readiness criteria never unlocks it by itself.` };
    if (L === cur.level) return { ok: true, state: cur, unchanged: true };
    const st = { level: L, at: now, by, reason: reason || null };
    db.tx(() => { db.meta.set('autonomy', st); db.append('autonomy.set', 'autonomy', { from: cur.level, to: L, by, reason: reason || null }, now); });
    return { ok: true, state: st };
  }
  const history = () => db.recent(['autonomy.set'], 0, 100);
  return { get: () => get() || init(), init, set, history, allows: (what) => { const l = (get() || init()).level; return what === 'publish' ? l >= 1 : what === 'paper' ? l >= 2 : what === 'real' ? false : false; } };
}

// Readiness for Level 3, computed from the record. Each criterion is shown with its value and threshold;
// passing all of them only makes Level 3 eligible for the owner to consider.
export function readiness(x) {
  const c = [];
  const add = (key, label, value, threshold, pass, note = null) => c.push({ key, label, value, threshold, pass: pass === null ? null : !!pass, note });
  add('days', 'Forward-testing period', x.days != null ? `${x.days} days` : '—', '≥ 90 days', x.days != null && x.days >= 90);
  add('positions', 'Independent resolved positions (champion portfolio)', x.events, '≥ 100 events', x.events >= 100);
  add('significance', 'Return per position, 90% interval', x.ret && x.ret.lo != null ? `${(x.ret.mean * 100).toFixed(1)}% (${(x.ret.lo * 100).toFixed(1)} to ${(x.ret.hi * 100).toFixed(1)})` : 'not enough data', 'lower bound > 0', x.ret && x.ret.lo != null && x.ret.lo > 0);
  add('net', 'Net profit after costs vs. T-bills', x.netVsTbill != null ? `${(x.netVsTbill * 100).toFixed(2)} points` : '—', '> 0', x.netVsTbill != null && x.netVsTbill > 0);
  add('drawdown', 'Maximum drawdown', x.maxDrawdown != null ? `${(Math.abs(x.maxDrawdown) * 100).toFixed(1)}%` : '—', '≤ 15%', x.maxDrawdown != null && Math.abs(x.maxDrawdown) <= 0.15 && x.days >= 90);
  add('calibration', 'Calibration error of published probabilities', x.ece != null ? `${(x.ece * 100).toFixed(1)} points on ${x.eceN}` : '—', '≤ 5 points on ≥ 100', x.ece != null && x.ece <= 0.05 && x.eceN >= 100);
  add('brier', 'Probability quality vs. the market (Brier difference, 90% interval)', x.brier && x.brier.lo != null ? `${x.brier.mean.toFixed(4)} (${x.brier.lo.toFixed(4)} to ${x.brier.hi.toFixed(4)})` : 'not enough data', 'upper bound < 0', x.brier && x.brier.hi != null && x.brier.hi < 0);
  add('consistency', 'Positive in each third of the record', x.thirds && x.thirds.available ? `${x.thirds.positive} of 3` : 'not enough data', '≥ 2 of 3', x.thirds && x.thirds.available && x.thirds.positive >= 2);
  add('stability', 'Research cycles completed (30 days)', x.cycleRate != null ? `${(x.cycleRate * 100).toFixed(1)}%` : '—', '≥ 99%', x.cycleRate != null && x.cycleRate >= 0.99);
  add('data', 'Source error rate', x.sourceErrorRate != null ? `${(x.sourceErrorRate * 100).toFixed(1)}%` : '—', '< 5%', x.sourceErrorRate != null && x.sourceErrorRate < 0.05);
  add('risk', 'Risk-limit violations', x.violations, '0', x.violations === 0);
  add('integrity', 'Decision record integrity', x.integrity ? 'verified' : 'FAILED', 'verified', !!x.integrity);
  const met = c.filter((k) => k.pass).length;
  return { target: 3, criteria: c, met, total: c.length, eligible: met === c.length, note: met === c.length ? 'Every criterion is met. Level 3 still needs the owner’s explicit authorization and an execution component built and reviewed for it.' : `Level 3 is not available: ${c.length - met} of ${c.length} criteria are not met. Even when all are, moving up needs the owner’s explicit authorization.` };
}
