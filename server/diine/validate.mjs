// DIINE validation: pure functions that turn tracked findings into performance figures. No labelled set
// of insider cases exists for these venues, so every figure here is a proxy, described as such:
// - Forward move: how far the Yes price moved afterwards in the flagged direction (percentage points).
// - Resolution agreement: how often the flagged side went on to win.
// - Edge over the price: what buying the flagged side at the price when flagged would have made per
//   contract once the market resolved (cents). Zero means the flag carried no information beyond the
//   price; positive means the flagged side was underpriced. A random sample of ordinary markets, following
//   their largest recent position, is the control.
// - Late share: flags raised when the flagged side already cost 90¢ or more, i.e. after the outcome was
//   largely priced in (the false-positive pattern model 0.2 was built to remove).
// Small samples are reported with 95% intervals so early numbers aren't read as settled.
import { round, wilson, meanCI } from './stats.mjs';

export const LATE_CENTS = 90;
export const HORIZONS = [['h1', 1], ['h6', 6], ['h24', 24], ['h72', 72]];

const ci = (m, d = 2) => ({ n: m.n, mean: round(m.mean, d), lo: round(m.lo, d), hi: round(m.hi, d) });
// The flagged side's price at detection, in cents (Yes price for Yes flags, 100 − Yes for No flags).
export const flaggedPrice = (r) => (r.mid == null || !r.dir ? null : r.dir > 0 ? r.mid : 100 - r.mid);

export function summarize(list) {
  const out = { n: list.length };
  for (const [k] of HORIZONS) {
    const xs = list.filter((d) => d.follow && d.follow[k] != null);
    const signed = xs.map((d) => (d.dir || 1) * d.follow[k]);
    const hits = signed.filter((s) => s >= 2).length;
    const w = wilson(hits, xs.length);
    out[k] = { ...ci(meanCI(signed)), hitRate: xs.length ? round(hits / xs.length, 3) : null, hitLo: round(w[0], 3), hitHi: round(w[1], 3) };
  }
  const res = list.filter((d) => d.resolution && (d.resolution.outcome === 'yes' || d.resolution.outcome === 'no') && d.dir);
  const won = res.filter((d) => (d.resolution.outcome === 'yes') === (d.dir > 0));
  const wr = wilson(won.length, res.length);
  out.resolved = { n: res.length, agree: res.length ? round(won.length / res.length, 3) : null, lo: round(wr[0], 3), hi: round(wr[1], 3) };
  const edges = res.map((d) => { const p = flaggedPrice(d); return p == null ? null : ((d.resolution.outcome === 'yes') === (d.dir > 0) ? 100 - p : -p); }).filter((x) => x != null);
  out.edge = ci(meanCI(edges), 1);
  const priced = list.filter((d) => flaggedPrice(d) != null);
  const late = priced.filter((d) => flaggedPrice(d) >= LATE_CENTS).length;
  const lw = wilson(late, priced.length);
  out.late = { n: priced.length, share: priced.length ? round(late / priced.length, 3) : null, lo: round(lw[0], 3), hi: round(lw[1], 3) };
  const extreme = priced.filter((d) => d.mid >= 90 || d.mid <= 10).length;
  out.extremeShare = priced.length ? round(extreme / priced.length, 3) : null;
  return out;
}

// Groups for the validation page: model 0.2 findings by pattern and priority band, its control sample,
// and the legacy model's detections over the same period.
export function validationReport({ findings = [], controls = [], legacy = [], since, now = Date.now() }) {
  const bands = [['Priority 60+', 60, 101], ['Priority 40–59', 40, 60], ['Priority under 40', 0, 40]];
  const days = Math.max(1 / 24, (now - since) / 86400e3);
  return {
    since, now, days: round(days, 2),
    note: 'Proxies, not proof: there is no labelled set of insider cases for these venues. Moves are Yes midpoints from Banthom’s market snapshot, in percentage points toward the flagged side. Edge is what buying the flagged side at the price when flagged made per contract once the market resolved, before fees.',
    current: {
      all: summarize(findings),
      byPattern: ['unusual-positioning', 'ahead-of-repricing'].map((p) => ({ pattern: p, ...summarize(findings.filter((f) => f.pattern === p)) })),
      byPriority: bands.map(([label, lo, hi]) => ({ label, ...summarize(findings.filter((f) => (f.priority ?? 0) >= lo && (f.priority ?? 0) < hi)) })),
      byGrade: GRADES.map(([label]) => ({ label, ...summarize(findings.filter((f) => gradeOf(f.confidence) === label)) })),
      control: summarize(controls),
      perDay: days >= 1 ? round(findings.length / days, 2) : null,
    },
    legacy: legacyBlock(legacy, now),
  };
}
function legacyBlock(legacy, now) {
  if (!legacy.length) return { ...summarize([]), perDay: null, since: null };
  let since = Infinity;
  for (const d of legacy) if (d.t < since) since = d.t;
  const days = (now - since) / 86400e3;
  return { ...summarize(legacy), since, perDay: days >= 1 ? round(legacy.length / days, 2) : null };
}

// Confidence grades as shown on findings, and what past findings of each grade went on to do. This is the
// empirical side of a confidence grade: how often a High (or Medium, Low) finding's price moved at least
// 2 pp toward the flagged side within 24 hours, with a 95% interval, once enough have been followed up.
export const GRADES = [['High', 65], ['Medium', 40], ['Low', 0]];
export const gradeOf = (c) => (c == null ? null : (GRADES.find(([, lo]) => c >= lo) || GRADES[GRADES.length - 1])[0]);
export function gradeRecords(findings) {
  const out = {};
  for (const [label] of GRADES) {
    const xs = findings.filter((f) => gradeOf(f.confidence) === label && f.follow && f.follow.h24 != null);
    const hits = xs.filter((f) => (f.dir || 1) * f.follow.h24 >= 2).length;
    const w = wilson(hits, xs.length);
    out[label] = { n: xs.length, hits, rate: xs.length ? round(hits / xs.length, 3) : null, lo: round(w[0], 3), hi: round(w[1], 3), enough: xs.length >= 20 };
  }
  return out;
}
