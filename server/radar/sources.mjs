// Public sources the Intelligence Radar monitors, beyond those DIINE's research engine already reads
// (Federal Reserve, BLS, SEC, GDELT article lookups). All are free, keyless and public:
//
//   U.S. State Department travel advisories   travel.state.gov/_res/rss/TAsTWs.xml (RSS; public domain)
//   Federal Register public inspection         federalregister.gov/api/v1/public-inspection-documents/current.json
//                                              (documents on file before publication, with the time filed)
//   Federal Register published documents       federalregister.gov/api/v1/documents.json (presidential documents;
//                                              OFAC sanctions actions). OFAC retired its own RSS in January 2025.
//   White House presidential actions and news  whitehouse.gov/presidential-actions/feed/, whitehouse.gov/news/feed/
//   GDELT DOC 2.0 article-volume timelines     through DIINE's existing GDELT lane (15-minute counts)
//   Wikimedia pageviews                        wikimedia.org/api/rest_v1/metrics/pageviews (daily views; CC0)
//
// Each source keeps its own polling interval, slow lane and health counters. A failed source is reported
// as failed; nothing is filled in. Times: DIINE records both the time a source says an item was published
// and the time DIINE first saw it. Lead times are measured from the first-seen time, since a published
// date (travel advisories give only a day) can be earlier than the moment the item was actually visible.
import { parseRss } from '../research/sources.mjs';
import { extract } from './entities.mjs';

const env = process.env;
const CONTACT = (env.DIINE_CONTACT || env.DIINE_SEC_CONTACT || '').trim();
const UA = `Banthom-DIINE-Radar/1.0 (public-source monitoring; +https://github.com/rmcinerney4/banthom)${CONTACT ? ` ${CONTACT}` : ''}`;
const BASES = {
  state: (env.DIINE_RADAR_STATE_BASE || 'https://travel.state.gov').replace(/\/+$/, ''),
  fr: (env.DIINE_RADAR_FR_BASE || 'https://www.federalregister.gov').replace(/\/+$/, ''),
  wh: (env.DIINE_RADAR_WH_BASE || 'https://www.whitehouse.gov').replace(/\/+$/, ''),
  wiki: (env.DIINE_RADAR_WIKI_BASE || 'https://wikimedia.org').replace(/\/+$/, ''),
};
const MIN = 60e3;
const int = (v, d, lo, hi) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

// What the Radar monitors and on what terms. `reliability` is DIINE's own description of what each source
// can and cannot tell; it is not a measured figure (measured lead times per source are in the forward test).
export const SOURCE_INFO = {
  advisories: { label: 'U.S. State Department travel advisories', url: 'https://travel.state.gov/content/travel/en/traveladvisories/traveladvisories.html', feed: 'https://travel.state.gov/_res/rss/TAsTWs.xml', tier: 1, kind: 'advisory', license: 'U.S. government work (public domain)', cost: 'Free, no key', everyMin: int(env.DIINE_RADAR_ADVISORY_MIN, 30, 5, 720), reliability: 'Official. Levels change rarely and publish a date, not a time; a raised level or an ordered departure of embassy staff has preceded several U.S. military actions, but advisories also rise for unrest, crime and health.' },
  inspection: { label: 'Federal Register public inspection', url: 'https://www.federalregister.gov/public-inspection/current', feed: 'https://www.federalregister.gov/api/v1/public-inspection-documents/current.json', tier: 1, kind: 'official', license: 'U.S. government work (public domain)', cost: 'Free, no key', everyMin: int(env.DIINE_RADAR_FR_MIN, 30, 5, 720), reliability: 'Official documents on file the day before publication, with the time they were filed. Executive orders and sanctions notices appear here before the Federal Register prints them, usually after they were announced.' },
  presidential: { label: 'Federal Register presidential documents and OFAC actions', url: 'https://www.federalregister.gov/presidential-documents', feed: 'https://www.federalregister.gov/api/v1/documents.json', tier: 1, kind: 'official', license: 'U.S. government work (public domain)', cost: 'Free, no key', everyMin: int(env.DIINE_RADAR_FR_MIN, 30, 5, 720), reliability: 'Official and final, but published days after signing: confirms rather than anticipates.' },
  whitehouse: { label: 'White House presidential actions and news', url: 'https://www.whitehouse.gov/presidential-actions/', feed: 'https://www.whitehouse.gov/presidential-actions/feed/', tier: 1, kind: 'official', license: 'U.S. government work (public domain)', cost: 'Free, no key', everyMin: int(env.DIINE_RADAR_WH_MIN, 15, 5, 720), reliability: 'Official and timestamped to the minute. The Administration’s own announcements; military actions have been announced on social media first.' },
  gdelt: { label: 'GDELT DOC 2.0 article volume', url: 'https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/', tier: 2, kind: 'attention', license: 'Free with attribution (GDELT Project)', cost: 'Free, no key; one request per five seconds', everyMin: int(env.DIINE_RADAR_GDELT_MIN, 30, 10, 720), reliability: 'Counts of online news articles per 15 minutes, in English, for a topic. Shows when coverage surged; it counts repetition, so it measures attention, not new facts.' },
  pageviews: { label: 'Wikipedia pageviews (Wikimedia REST API)', url: 'https://doc.wikimedia.org/generated-data-platform/aqs/analytics-api/reference/page-views.html', tier: 3, kind: 'attention', license: 'CC0 (Wikimedia)', cost: 'Free, no key', everyMin: int(env.DIINE_RADAR_WIKI_MIN, 360, 60, 1440), reliability: 'Daily page views: a slow measure of how widely a topic is already known. Useful to judge whether news is already public, not to detect it early.' },
};
export const health = Object.fromEntries(Object.keys(SOURCE_INFO).map((k) => [k, { ok: 0, errors: 0, lastOkAt: null, lastError: null, lastItems: null }]));
export const sourceStatus = () => Object.fromEntries(Object.entries(SOURCE_INFO).map(([k, v]) => [k, { ...v, ...health[k], enabled: env[`DIINE_RADAR_${k.toUpperCase()}`] !== 'false' }]));
export const sourceEnabled = (k) => env[`DIINE_RADAR_${k.toUpperCase()}`] !== 'false';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lanes = new Map();
function lane(name, spacingMs) {
  let L = lanes.get(name);
  if (!L) { L = { last: 0, chain: Promise.resolve() }; lanes.set(name, L); }
  return (fn) => {
    const run = L.chain.then(async () => { const w = L.last + spacingMs - Date.now(); if (w > 0) await sleep(w); L.last = Date.now(); return fn(); });
    L.chain = run.catch(() => {});
    return run;
  };
}
async function get(source, url, { accept = '*/*', fetchImpl = fetch, spacingMs = 1500, timeoutMs = 20000 } = {}) {
  return lane(source, spacingMs)(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, { headers: { 'user-agent': UA, accept, 'api-user-agent': UA }, signal: ctrl.signal });
      const text = await res.text();
      if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
      health[source].ok++; health[source].lastOkAt = Date.now();
      return text;
    } catch (err) {
      health[source].errors++; health[source].lastError = { message: String(err.message).slice(0, 200), at: Date.now() };
      throw err;
    } finally { clearTimeout(timer); }
  });
}
const jsonOf = (text, source) => { try { return JSON.parse(text); } catch { throw new Error(`${source}: not JSON (${String(text).slice(0, 80).replace(/\s+/g, ' ')})`); } };

// ---------------------------------------------------------------- Travel advisories
// Titles read "Bahrain - Level 4: Do Not Travel". The country tag is a two-letter code in a category.
export function parseAdvisories(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
    const x = m[0];
    const it = parseRss(x)[0];
    if (!it || !it.title) continue;
    const lv = /Level\s+([1-4])/i.exec(it.title);
    const tagM = /<category[^>]*domain="Country-Tag"[^>]*>([^<]+)<\/category>/i.exec(x);
    const name = it.title.split(/\s+-\s+Level/i)[0].trim();
    const desc = x.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const departure = /ordered (?:the )?departure|authorized (?:the )?departure/i.exec(desc);
    const ex = extract(name);
    out.push({
      source: 'advisories', kind: 'advisory', tier: 1, title: it.title, url: it.url, publishedAt: it.publishedAt, name, tag: tagM ? tagM[1].trim() : null,
      level: lv ? Number(lv[1]) : null, departure: departure ? (/ordered/i.test(departure[0]) ? 'ordered departure' : 'authorized departure') : null, countries: ex.countries.filter((c) => c !== 'US'), summary: it.summary.slice(0, 300),
    });
  }
  return out;
}
export async function advisories({ fetchImpl } = {}) {
  const xml = await get('advisories', `${BASES.state}/_res/rss/TAsTWs.xml`, { accept: 'application/rss+xml, application/xml', fetchImpl });
  const items = parseAdvisories(xml);
  health.advisories.lastItems = items.length;
  return items;
}

// ---------------------------------------------------------------- Federal Register
// Agencies whose documents bear on geopolitics and trade.
const FR_AGENCIES = new Set(['executive-office-of-the-president', 'foreign-assets-control-office', 'state-department', 'industry-and-security-bureau', 'trade-representative-office-of-united-states', 'defense-department', 'treasury-department', 'homeland-security-department', 'international-trade-administration', 'energy-department']);
const frItem = (r, kind) => {
  const agencies = (r.agencies || []).map((a) => a && (a.slug || a.name)).filter(Boolean);
  const names = r.agency_names || (r.agencies || []).map((a) => a && (a.name || a.raw_name)).filter(Boolean);
  const filed = r.filed_at ? Date.parse(r.filed_at) : null;
  const pub = r.publication_date ? Date.parse(`${r.publication_date}T05:00:00Z`) : null;
  const title = String(r.title || '').slice(0, 300);
  const ex = extract(`${title} ${String(r.abstract || r.excerpts || '').slice(0, 400)}`);
  return {
    source: kind === 'inspection' ? 'inspection' : 'presidential', kind: 'official', tier: 1, title, url: r.html_url || r.pdf_url || null,
    publishedAt: Number.isFinite(filed) ? filed : Number.isFinite(pub) ? pub : null, publicationDate: r.publication_date || null,
    docType: r.type || null, filing: r.filing_type || null, documentNumber: r.document_number || null, agencies, agencyNames: names.slice(0, 4),
    countries: ex.countries.filter((c) => c !== 'US'), themes: ex.themes, summary: String(r.abstract || '').slice(0, 300),
  };
};
export function parseInspection(json) {
  const rows = (json && json.results) || [];
  return rows.filter((r) => /presidential/i.test(r.type || '') || (r.agencies || []).some((a) => a && FR_AGENCIES.has(a.slug))).map((r) => frItem(r, 'inspection'));
}
export async function inspection({ fetchImpl } = {}) {
  const items = parseInspection(jsonOf(await get('inspection', `${BASES.fr}/api/v1/public-inspection-documents/current.json`, { accept: 'application/json', fetchImpl }), 'Federal Register'));
  health.inspection.lastItems = items.length;
  return items;
}
export async function presidential({ fetchImpl } = {}) {
  const q1 = `${BASES.fr}/api/v1/documents.json?per_page=20&order=newest&conditions[type][]=PRESDOCU`;
  const q2 = `${BASES.fr}/api/v1/documents.json?per_page=20&order=newest&conditions[agencies][]=foreign-assets-control-office`;
  const a = jsonOf(await get('presidential', q1, { accept: 'application/json', fetchImpl }), 'Federal Register');
  const b = jsonOf(await get('presidential', q2, { accept: 'application/json', fetchImpl }), 'Federal Register');
  const items = [...(a.results || []), ...(b.results || [])].map((r) => frItem(r, 'presidential'));
  health.presidential.lastItems = items.length;
  return items;
}

// ---------------------------------------------------------------- White House
export async function whiteHouse({ fetchImpl } = {}) {
  const out = [];
  for (const path of ['/presidential-actions/feed/', '/news/feed/']) {
    const xml = await get('whitehouse', `${BASES.wh}${path}`, { accept: 'application/rss+xml, application/xml', fetchImpl });
    for (const it of parseRss(xml)) {
      const ex = extract(`${it.title} ${it.summary}`);
      out.push({ source: 'whitehouse', kind: 'official', tier: 1, title: it.title, url: it.url, publishedAt: it.publishedAt, category: it.category, countries: ex.countries.filter((c) => c !== 'US'), themes: ex.themes, summary: it.summary.slice(0, 300), feed: path.includes('presidential') ? 'Presidential actions' : 'News' });
    }
  }
  health.whitehouse.lastItems = out.length;
  return out;
}

// ---------------------------------------------------------------- Wikipedia pageviews
const ymd = (t) => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
export async function pageviews(article, { days = 30, now = Date.now(), fetchImpl } = {}) {
  const url = `${BASES.wiki}/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/${encodeURIComponent(article)}/daily/${ymd(now - days * 86400e3)}00/${ymd(now)}00`;
  const data = jsonOf(await get('pageviews', url, { accept: 'application/json', fetchImpl, spacingMs: 1000 }), 'Wikimedia');
  const points = (data.items || []).map((x) => { const s = String(x.timestamp || ''); const t = Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)); return { t, views: Number(x.views) || 0 }; }).filter((p) => Number.isFinite(p.t)).sort((a, b) => a.t - b.t);
  health.pageviews.lastItems = points.length;
  return { article, points, fetchedAt: Date.now() };
}

// ---------------------------------------------------------------- Surges
// A count series' latest window against its own history: robust z (median and MAD of earlier windows)
// and the ratio to the median. Used for GDELT volume (15-minute counts summed into windows) and pageviews.
export function surge(points, { windowN = 8, key = 'n', minBaseline = 8 } = {}) {
  const v = points.map((p) => Number(p[key]) || 0);
  if (v.length < windowN + minBaseline) return { known: false, reason: 'Too little history to judge a surge.' };
  const sums = [];
  for (let i = 0; i + windowN <= v.length; i++) sums.push(v.slice(i, i + windowN).reduce((a, b) => a + b, 0));
  const latest = sums[sums.length - 1];
  const base = sums.slice(0, Math.max(1, sums.length - windowN));
  const sorted = [...base].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  const mad = [...base.map((x) => Math.abs(x - med))].sort((a, b) => a - b)[Math.floor(base.length / 2)] || 0;
  const z = (latest - med) / (1.4826 * Math.max(mad, 1));
  const ratio = (latest + 1) / (med + 1);
  // Where the latest window began rising: the first point of the window above the baseline rate.
  const rate = med / windowN;
  const startIdx = v.length - windowN;
  let rise = null;
  for (let i = startIdx; i < v.length; i++) if (v[i] > Math.max(1, 2 * rate)) { rise = points[i].t; break; }
  return { known: true, latest, median: med, z: Math.round(z * 100) / 100, ratio: Math.round(ratio * 100) / 100, risingSince: rise, windowMs: points.length > 1 ? (points[1].t - points[0].t) * windowN : null };
}
export const MIN_MS = MIN;
