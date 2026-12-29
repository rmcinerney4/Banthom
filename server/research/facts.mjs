// Official facts: structured values from primary sources, and the markets whose resolution they decide.
//
//   FOMC statements (federalreserve.gov): the decision on the federal funds target range, read from the
//   statement's own sentence ("decided to lower the target range ... by 1/4 percentage point to 3-1/2 to
//   3-3/4 percent").
//   BLS releases (bls.gov): CPI month-over-month and year-over-year percent changes, core CPI month over
//   month, the unemployment rate and the change in nonfarm payrolls, computed from the published series
//   exactly as the release rounds them (one decimal for percentages, thousands for payrolls).
//
// A fact implies an outcome for a market only when the market's own wording names the same measure, the
// same period and a threshold DIINE can read; everything else is left unmatched rather than guessed.
// Implications never use sentiment or a language model.
import { round } from './math.mjs';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MON3 = MONTHS.map((m) => m.slice(0, 3));
export const monthName = (m) => MONTHS[m - 1][0].toUpperCase() + MONTHS[m - 1].slice(1);

// "3-1/2" → 3.5, "1/4" → 0.25, "4" → 4.
export function parseFraction(s) {
  const t = String(s).trim().replace(/[–—]/g, '-');
  let m = /^(\d+)-(\d+)\/(\d+)$/.exec(t);
  if (m) return +m[1] + +m[2] / +m[3];
  m = /^(\d+)\/(\d+)$/.exec(t);
  if (m) return +m[1] / +m[2];
  m = /^(\d+(?:\.\d+)?)$/.exec(t);
  return m ? +m[1] : null;
}

// The decision sentence of an FOMC statement (HTML or text).
export function parseFomcStatement(html, { url = null, publishedAt = null } = {}) {
  // Fed statements write ranges with non-breaking hyphens (U+2011: "3‑1/2 to 3‑3/4 percent"), as characters or entities.
  const text = String(html).replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&#82(0[89]|1[0-3]);|&#x201[0-5];|&minus;/gi, '-').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ');
  const FR = '(\\d+(?:-\\d+\\/\\d+)?|\\d+\\/\\d+)';
  let m = new RegExp(`decided to (lower|raise|reduce|increase) the target range for the federal funds rate by ${FR} percentage point(?:s)? to ${FR} to ${FR} percent`, 'i').exec(text);
  if (m) {
    const size = parseFraction(m[2]);
    const lower = parseFraction(m[3]); const upper = parseFraction(m[4]);
    const cut = /lower|reduce/i.test(m[1]);
    return { kind: 'fomc', action: cut ? 'cut' : 'hike', bps: Math.round(size * 100), lower, upper, sentence: m[0], url, publishedAt };
  }
  m = new RegExp(`decided to maintain the target range for the federal funds rate at ${FR} to ${FR} percent`, 'i').exec(text);
  if (m) return { kind: 'fomc', action: 'hold', bps: 0, lower: parseFraction(m[1]), upper: parseFraction(m[2]), sentence: m[0], url, publishedAt };
  return null;
}

// BLS values for a reference month from series points [{year, month, value}] (ascending).
export function blsValues({ cpi, cpiNsa, core, unemployment, payrolls }, { year, month }) {
  const at = (s, y, mo) => (s ? s.find((p) => p.year === y && p.month === mo) : null);
  const prev = (y, mo) => (mo === 1 ? [y - 1, 12] : [y, mo - 1]);
  const [py, pm] = prev(year, month);
  const out = {};
  const pct = (a, b) => (a && b ? round((a.value / b.value - 1) * 100, 1) : null);
  out.cpiMoM = pct(at(cpi, year, month), at(cpi, py, pm));
  out.cpiYoY = pct(at(cpiNsa, year, month), at(cpiNsa, year - 1, month));
  out.coreMoM = pct(at(core, year, month), at(core, py, pm));
  const u = at(unemployment, year, month); out.unemployment = u ? round(u.value, 1) : null;
  const p1 = at(payrolls, year, month); const p0 = at(payrolls, py, pm);
  out.payrolls = p1 && p0 ? Math.round(p1.value - p0.value) : null;
  return out;
}

// ---------------------------------------------------------------- Reading a market's wording
const mentionsMonth = (text, month, year) => {
  const t = text.toLowerCase();
  const name = MONTHS[month - 1]; const short = MON3[month - 1];
  const hasMonth = new RegExp(`\\b(${name}|${short})\\b`).test(t);
  const years = t.match(/\b20\d\d\b/g);
  return hasMonth && (!years || years.includes(String(year)));
};
// A threshold comparison in the text: { op: '>' | '>=' | '<' | '<=' | '=', value }.
export function thresholdOf(text) {
  const t = String(text).toLowerCase().replace(/,/g, '');
  const n = '(-?\\d+(?:\\.\\d+)?)';
  const tests = [
    [new RegExp(`(?:above|more than|greater than|higher than|over|exceeds?|>)\\s*${n}`), '>'],
    [new RegExp(`(?:at least|or more|or higher|or above|≥|>=)\\s*${n}`), '>='],
    [new RegExp(`${n}\\s*%?\\s*(?:or more|or higher|or above|\\+)`), '>='],
    [new RegExp(`(?:below|less than|lower than|under|<)\\s*${n}`), '<'],
    [new RegExp(`(?:at most|or less|or lower|or below|≤|<=)\\s*${n}`), '<='],
    [new RegExp(`${n}\\s*%?\\s*(?:or less|or lower|or below)`), '<='],
    [new RegExp(`(?:exactly|be)\\s*${n}\\s*%`), '='],
  ];
  for (const [re, op] of tests) { const m = re.exec(t); if (m) return { op, value: Number(m[1]), unitK: /\d\s*k\b|thousand/.test(t) }; }
  return null;
}
const holds = (v, th) => (th.op === '>' ? v > th.value : th.op === '>=' ? v >= th.value : th.op === '<' ? v < th.value : th.op === '<=' ? v <= th.value : Math.abs(v - th.value) < 1e-9);

// What an FOMC decision implies for one market: 'yes', 'no' or null (not this meeting, or unreadable).
export function fomcImplication(fact, row) {
  const title = `${row.eventTitle || ''} · ${row.label || ''}`;
  const t = title.toLowerCase();
  if (!/\b(fed|fomc|federal reserve|federal funds|interest rates?)\b/.test(t)) return null;
  const d = new Date(fact.publishedAt);
  const month = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'numeric' }).format(d));
  const year = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric' }).format(d));
  if (!mentionsMonth(title, month, year)) return null;
  const label = String(row.label || '').toLowerCase();
  const bpsIn = (s) => { const m = /(\d+)\s*\+?\s*(?:bps|basis points?|bp)\b/.exec(s); return m ? { bps: +m[1], plus: /\d+\s*\+|or more|\+\s*bps/.test(s) } : null; };
  const subject = `${label} ${t}`;
  // Target-rate thresholds ("above 3.75%", "upper bound 4.00% or higher").
  if (/\b(rate|upper bound|target)\b/.test(subject) && /%/.test(label) && !/bps|basis/.test(label)) {
    const th = thresholdOf(label);
    return th ? (holds(fact.upper, th) ? 'yes' : 'no') : null;
  }
  const isCut = /\b(cut|cuts|decrease|decreases|lower|lowers|reduce)\b/.test(label);
  const isHike = /\b(hike|hikes|increase|increases|raise|raises)\b/.test(label);
  const isHold = /\b(no change|hold|holds|unchanged|maintain|pause)\b/.test(label);
  if ([isCut, isHike, isHold].filter(Boolean).length !== 1) return null;
  if (isHold) return fact.action === 'hold' ? 'yes' : 'no';
  const want = isCut ? 'cut' : 'hike';
  const b = bpsIn(label);
  if (fact.action !== want) return 'no';
  if (!b) return 'yes'; // "Fed cuts rates in December?" with any size
  return b.plus ? (fact.bps >= b.bps ? 'yes' : 'no') : (fact.bps === b.bps ? 'yes' : 'no');
}

// What a BLS release implies for one market.
export function blsImplication(fact, row) {
  const title = `${row.eventTitle || ''} · ${row.label || ''}`;
  const t = title.toLowerCase();
  if (!mentionsMonth(title, fact.month, fact.year)) return null;
  let key = null;
  if (/\bcore\b/.test(t) && /\b(cpi|inflation|consumer price)/.test(t)) key = /year|yoy|annual|12-month/.test(t) ? null : /month|mom|m\/m/.test(t) ? 'coreMoM' : null;
  else if (/\b(cpi|inflation|consumer price)/.test(t)) key = /year[- ]over[- ]year|yoy|annual|12-month|y\/y/.test(t) ? 'cpiYoY' : /month[- ]over[- ]month|mom|m\/m|monthly/.test(t) ? 'cpiMoM' : null;
  else if (/unemployment rate/.test(t)) key = 'unemployment';
  else if (/\b(payrolls?|nonfarm|jobs (report|added)|jobs)\b/.test(t)) key = 'payrolls';
  if (!key || fact.values[key] == null) return null;
  const th = thresholdOf(row.label || '') || thresholdOf(row.eventTitle || '');
  if (!th) return null;
  let v = th.value;
  if (key === 'payrolls' && !th.unitK && th.value >= 1000) v = th.value / 1000; // BLS publishes payrolls in thousands
  return { implied: holds(fact.values[key], { ...th, value: v }) ? 'yes' : 'no', key, value: fact.values[key], threshold: th };
}
