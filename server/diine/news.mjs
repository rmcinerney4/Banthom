// News timing for DIINE: when did matching news coverage appear, relative to the positions or the price
// move? Source: the GDELT DOC 2.0 API (api.gdeltproject.org, free, no key), which indexes online news in
// 65 languages with the time each article was first seen. GDELT asks for at most one request every five
// seconds, so DIINE checks news only for candidate findings and large repricings, through one slow lane,
// with a cache and a circuit breaker.
//
// Matching is by keywords from the market's title, so it is approximate: the articles found are listed
// with their times and sources so a reader can judge them, and an article counts only if its own title
// contains at least two of the keywords.
import { round, ramp } from './stats.mjs';

const env = process.env;
const BASE = (env.DIINE_NEWS_BASE || 'https://api.gdeltproject.org/api/v2/doc/doc').replace(/\/+$/, '');
export const NEWS = {
  enabled: env.DIINE_NEWS !== 'false',
  spacingMs: Math.max(1000, Number(env.DIINE_NEWS_SPACING_MS) || 5500),
  lookbackHours: 72,
  recentHours: 12,
  source: 'GDELT DOC 2.0 API (api.gdeltproject.org)',
  docs: 'https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/',
};
const HOUR = 3600e3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- Keywords
const STOP = new Set(`a an the of in on at by to for from with and or but not no yes be is are was were will would should could can may might do does did
than then that this these those there their its it as into over under above below between before after during until while about against within without
what who whom which when where why how many much more most less least any all each every some such only own same other another
win wins winning won lose loses beat beats reach reaches hit hits close closes closing open opens price prices market markets odds chance
next first last end ends ending start starts year years month months week weeks day days today tomorrow tonight time times
january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec
monday tuesday wednesday thursday friday saturday sunday high low higher lower least most range between up down out new old
announce announced say says said get gets got make makes made take takes become becomes`.split(/\s+/));
const word = /[A-Za-z][A-Za-z0-9'’.-]*[A-Za-z0-9]|[A-Za-z]{3,}/g;

// Up to four distinctive words from the market's titles, proper nouns first.
export function keywordsFor(m) {
  const text = [m.multi ? m.label : null, m.eventTitle, m.multi ? null : m.label].filter(Boolean).join(' · ');
  const seen = new Map();
  for (const raw of text.match(word) || []) {
    const w = raw.replace(/[’']s$/i, '').replace(/[.'’-]+$/, '');
    const k = w.toLowerCase();
    if (k.length < 3 || STOP.has(k) || /^\d/.test(k)) continue;
    const proper = /^[A-Z]/.test(w);
    const prev = seen.get(k);
    if (!prev) seen.set(k, { w, proper, n: 1, at: seen.size }); else { prev.n++; prev.proper = prev.proper || proper; }
  }
  const ranked = [...seen.values()].sort((a, b) => Number(b.proper) - Number(a.proper) || b.n - a.n || b.w.length - a.w.length || a.at - b.at);
  return ranked.slice(0, 4).map((x) => x.w);
}

const stamp = (ms) => new Date(ms).toISOString().replace(/[-:T]/g, '').slice(0, 14);
// GDELT's seendate: "20261228T143000Z".
export function parseSeen(s) {
  const m = /^(\d{4})(\d{2})(\d{2})T?(\d{2})(\d{2})(\d{2})Z?$/.exec(String(s || ''));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

// ---------------------------------------------------------------- Requests
let last = 0;
let chain = Promise.resolve();
let failures = 0;
let pausedUntil = 0;
const cache = new Map();
export const newsHealth = { ok: 0, errors: 0, lastError: null, lastOkAt: null, pausedUntil: 0 };

function lane(fn) {
  const run = chain.then(async () => {
    const wait = last + NEWS.spacingMs - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    return fn();
  });
  chain = run.catch(() => {});
  return run;
}

async function request(params) {
  if (Date.now() < pausedUntil) throw new Error('News lookups are paused after repeated errors.');
  const url = new URL(BASE);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  return lane(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'Banthom-DIINE/0.3 (research; +https://github.com/rmcinerney4/banthom)' }, signal: ctrl.signal });
      const text = await res.text();
      if (!res.ok) throw new Error(`GDELT ${res.status}`);
      // GDELT answers some problems (rate limits, bad queries) with plain text and status 200.
      let data;
      try { data = text.trim() ? JSON.parse(text) : {}; } catch { throw new Error(`GDELT: ${text.slice(0, 120).replace(/\s+/g, ' ')}`); }
      failures = 0;
      newsHealth.ok++; newsHealth.lastOkAt = Date.now();
      return data;
    } catch (err) {
      failures++;
      newsHealth.errors++; newsHealth.lastError = { message: String(err.message).slice(0, 200), at: Date.now() };
      if (failures >= 3) { pausedUntil = Date.now() + 15 * 60e3; newsHealth.pausedUntil = pausedUntil; failures = 0; }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  });
}

// Articles matching a market in a time window, oldest first.
export async function coverage(market, { from, to }) {
  const terms = keywordsFor(market);
  if (terms.length < 2) return { terms, query: null, articles: [], skipped: 'Too few distinctive words in the title to search news reliably.' };
  const query = `${terms.map((t) => (/[^A-Za-z0-9]/.test(t) ? `"${t}"` : t)).join(' ')} sourcelang:english`;
  const key = `${query}|${Math.floor(from / HOUR)}|${Math.floor(to / (3 * HOUR))}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 3 * HOUR) return hit.v;
  const data = await request({ query, mode: 'ArtList', format: 'json', maxrecords: 250, sort: 'DateAsc', startdatetime: stamp(from), enddatetime: stamp(to) });
  const need = Math.min(2, terms.length);
  const lower = terms.map((t) => t.toLowerCase());
  const articles = (data.articles || []).map((a) => ({ t: parseSeen(a.seendate), title: String(a.title || '').slice(0, 240), domain: String(a.domain || ''), url: String(a.url || ''), country: a.sourcecountry || null }))
    .filter((a) => a.t != null && /^https?:\/\//.test(a.url) && lower.filter((t) => a.title.toLowerCase().includes(t)).length >= need)
    .sort((a, b) => a.t - b.t);
  const v = { terms, query, from, to, articles, fetchedAt: Date.now(), source: NEWS.source };
  cache.set(key, { at: Date.now(), v });
  while (cache.size > 300) cache.delete(cache.keys().next().value);
  return v;
}

// Coverage just before time t0 against the topic's own rate in the days before. strength (0–1) is how
// strongly news arriving before t0 could explain trading at t0.
export function timingAt(cov, t0, { recentHours = NEWS.recentHours } = {}) {
  if (!cov || !cov.query) return null;
  const startRecent = t0 - recentHours * HOUR;
  const base = cov.articles.filter((a) => a.t >= cov.from && a.t < startRecent);
  const recent = cov.articles.filter((a) => a.t >= startRecent && a.t <= t0);
  const baseHours = Math.max(1, (startRecent - cov.from) / HOUR);
  const expected = (base.length / baseHours) * recentHours;
  const spike = (recent.length + 0.5) / (expected + 0.5);
  const strength = ramp(recent.length, 1, 5) * ramp(spike, 1.5, 4);
  const after = cov.articles.filter((a) => a.t > t0);
  return {
    recent: recent.length, expected: round(expected, 1), spike: round(spike, 2), strength: round(strength, 3),
    first: recent[0] || null, firstAfter: after[0] || null,
    examples: [...recent].reverse().slice(0, 4),
  };
}

// ---------------------------------------------------------------- Intelligence Radar queries
// Both go through the same slow lane, cache and circuit breaker as the scanner's lookups.
// Article counts per 15 minutes for a query (timelinevolraw: raw counts plus the total GDELT monitored in
// each interval, so a surge in the topic can be told from a surge in all news).
export async function timeline(query, { from, to }) {
  const key = `tl|${query}|${Math.floor(from / (15 * 60e3))}|${Math.floor(to / (15 * 60e3))}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 15 * 60e3) return hit.v;
  const data = await request({ query, mode: 'TimelineVolRaw', format: 'json', startdatetime: stamp(from), enddatetime: stamp(to) });
  const series = (data.timeline && data.timeline[0] && data.timeline[0].data) || [];
  const points = series.map((p) => ({ t: parseSeen(p.date), n: Number(p.value) || 0, all: Number(p.norm) || null })).filter((p) => p.t != null).sort((a, b) => a.t - b.t);
  const v = { query, from, to, points, fetchedAt: Date.now(), source: NEWS.source };
  cache.set(key, { at: Date.now(), v });
  return v;
}
// Headlines for a query (English), oldest first.
export async function headlines(query, { from, to, max = 75 }) {
  const key = `hl|${query}|${Math.floor(from / HOUR)}|${Math.floor(to / (15 * 60e3))}|${max}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 15 * 60e3) return hit.v;
  const data = await request({ query: `${query} sourcelang:english`, mode: 'ArtList', format: 'json', maxrecords: Math.min(250, max), sort: 'DateDesc', startdatetime: stamp(from), enddatetime: stamp(to) });
  const articles = (data.articles || []).map((a) => ({ t: parseSeen(a.seendate), title: String(a.title || '').slice(0, 240), domain: String(a.domain || ''), url: String(a.url || ''), country: a.sourcecountry || null }))
    .filter((a) => a.t != null && a.title && /^https?:\/\//.test(a.url)).sort((a, b) => a.t - b.t);
  const v = { query, from, to, articles, fetchedAt: Date.now(), source: NEWS.source };
  cache.set(key, { at: Date.now(), v });
  while (cache.size > 300) cache.delete(cache.keys().next().value);
  return v;
}
