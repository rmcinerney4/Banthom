// Official and market data sources for DIINE's research engine. All free and keyless except SEC EDGAR,
// which asks automated users to declare a contact (name and email) in the User-Agent: that source stays
// off until DIINE_CONTACT (a name and email) is set.
//
//   Federal Reserve press releases   https://www.federalreserve.gov/feeds/press_all.xml (RSS)
//   BLS release calendar             https://www.bls.gov/schedule/news_release/bls.ics (iCalendar, Eastern Time)
//   BLS published data               https://api.bls.gov/publicAPI/v1/timeseries/data/<series> (v1: no key, small daily quota)
//   SEC EDGAR current 8-K filings    https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&output=atom
//   Coinbase Exchange candles        https://api.exchange.coinbase.com/products/<pair>/candles (public market data)
//
// Each source has its own slow lane, cache and health counters. Failures are reported, never filled in.
const env = process.env;
// A contact for automated access (name and email). The SEC requires one; bls.gov asks for one too and may
// refuse scripted requests without it. DIINE_SEC_CONTACT is the older name.
const CONTACT = (env.DIINE_CONTACT || env.DIINE_SEC_CONTACT || '').trim();
const UA = `Banthom-DIINE/1.0 (prediction-market research; +https://github.com/rmcinerney4/banthom)${CONTACT ? ` ${CONTACT}` : ''}`;
const BASES = {
  fed: env.DIINE_FED_BASE || 'https://www.federalreserve.gov',
  blsWeb: env.DIINE_BLS_WEB_BASE || 'https://www.bls.gov',
  blsApi: env.DIINE_BLS_API_BASE || 'https://api.bls.gov',
  sec: env.DIINE_SEC_BASE || 'https://www.sec.gov',
  coinbase: env.DIINE_COINBASE_BASE || 'https://api.exchange.coinbase.com',
};
export const SOURCES = {
  fed: { label: 'Federal Reserve press releases (RSS)', url: 'https://www.federalreserve.gov/feeds/press_all.xml', tier: 1, enabled: env.DIINE_FED !== 'false' },
  blsCalendar: { label: 'BLS release calendar (iCalendar)', url: 'https://www.bls.gov/schedule/news_release/bls.ics', tier: 1, enabled: env.DIINE_BLS !== 'false' },
  blsData: { label: 'BLS Public Data API v1', url: 'https://www.bls.gov/developers/', tier: 1, enabled: env.DIINE_BLS !== 'false' },
  sec: { label: 'SEC EDGAR current 8-K filings (Atom)', url: 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K', tier: 1, enabled: !!CONTACT && env.DIINE_SEC !== 'false', needs: CONTACT ? null : 'Set DIINE_CONTACT to a name and email: the SEC requires automated users to declare one.' },
  coinbase: { label: 'Coinbase Exchange public candles', url: 'https://docs.cdp.coinbase.com/exchange/reference/exchangerestapi_getproductcandles', tier: 2, enabled: env.DIINE_COINBASE !== 'false' },
};
export const health = Object.fromEntries(Object.keys(SOURCES).map((k) => [k, { ok: 0, errors: 0, lastOkAt: null, lastError: null }]));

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
const caches = new Map();
async function cached(key, ttlMs, fn) {
  const hit = caches.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.v;
  const v = await fn();
  caches.set(key, { at: Date.now(), v });
  if (caches.size > 500) caches.delete(caches.keys().next().value);
  return v;
}

async function get(source, url, { spacingMs = 1000, accept = '*/*', timeoutMs = 20000, method = 'GET', body = null } = {}) {
  return lane(source, spacingMs)(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { method, body, headers: { 'user-agent': UA, accept, ...(body ? { 'content-type': 'application/json' } : {}) }, signal: ctrl.signal });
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

// ---------------------------------------------------------------- Time zones
// Eastern Time to UTC for a wall-clock date and time (handles daylight saving through Intl).
export function easternToUtc(y, mo, d, h = 0, mi = 0, s = 0) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const off = (t) => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(t));
    const v = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    return Date.UTC(+v.year, +v.month - 1, +v.day, +v.hour, +v.minute, +v.second) - t;
  };
  const t1 = guess - off(guess);
  return guess - off(t1);
}

// ---------------------------------------------------------------- Parsers
const decode = (s) => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/<[^>]+>/g, '').trim();
const tag = (xml, name) => { const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(xml); return m ? decode(m[1]) : ''; };
export function parseRss(xml) {
  const items = [];
  for (const m of String(xml).matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
    const x = m[0];
    const t = Date.parse(tag(x, 'pubDate'));
    items.push({ title: tag(x, 'title'), url: tag(x, 'link'), guid: tag(x, 'guid') || tag(x, 'link'), publishedAt: Number.isFinite(t) ? t : null, category: tag(x, 'category') || null, summary: tag(x, 'description').slice(0, 400) });
  }
  return items;
}
export function parseAtom(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<entry[\s>][\s\S]*?<\/entry>/gi)) {
    const x = m[0];
    const link = /<link[^>]*href="([^"]+)"/i.exec(x);
    const t = Date.parse(tag(x, 'updated'));
    out.push({ title: tag(x, 'title'), url: link ? link[1].replace(/&amp;/g, '&') : '', publishedAt: Number.isFinite(t) ? t : null, summary: tag(x, 'summary').slice(0, 400), category: (/<category[^>]*term="([^"]+)"/i.exec(x) || [])[1] || null });
  }
  return out;
}
// iCalendar VEVENTs: DTSTART (TZID=US-Eastern / America/New_York, UTC "Z", or a floating time read as Eastern) and SUMMARY.
export function parseIcs(text) {
  const lines = String(text).replace(/\r\n[ \t]/g, '').split(/\r?\n/);
  const out = [];
  let ev = null;
  for (const l of lines) {
    if (l === 'BEGIN:VEVENT') ev = {};
    else if (l === 'END:VEVENT') { if (ev && ev.at && ev.summary) out.push(ev); ev = null; }
    else if (ev) {
      const i = l.indexOf(':');
      if (i < 0) continue;
      const key = l.slice(0, i); const val = l.slice(i + 1);
      if (key.startsWith('DTSTART')) {
        const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(val.trim());
        if (m) {
          ev.at = m[7] ? Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) : easternToUtc(+m[1], +m[2], +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
          ev.date = [+m[1], +m[2], +m[3]];
          ev.allDay = m[4] == null;
        }
      } else if (key.startsWith('SUMMARY')) ev.summary = val.replace(/\\,/g, ',').replace(/\\;/g, ';').trim();
      else if (key.startsWith('DESCRIPTION')) ev.description = val.replace(/\\n/g, ' ').replace(/\\,/g, ',').trim().slice(0, 300);
    }
  }
  return out;
}

// ---------------------------------------------------------------- Sources
export async function fedPress() {
  if (!SOURCES.fed.enabled) return [];
  return cached('fed', 4 * 60e3, async () => parseRss(await get('fed', `${BASES.fed}/feeds/press_all.xml`, { spacingMs: 2000, accept: 'application/rss+xml,text/xml' }))
    .filter((x) => x.title && x.url).map((x) => ({ ...x, id: `fed:${x.guid}`, source: 'federalreserve.gov', sourceLabel: 'Federal Reserve Board', tier: 1, kind: /monetary/i.test(x.category || '') || /FOMC|federal funds|monetary policy/i.test(x.title) ? 'monetary-policy' : 'official' })));
}

// BLS releases: name and reference period from the SUMMARY ("Consumer Price Index for November 2026").
const BLS_KEYS = [
  ['cpi', /consumer price index/i], ['jobs', /employment situation/i], ['ppi', /producer price index/i], ['jolts', /job openings/i],
  ['eci', /employment cost index/i], ['productivity', /productivity and costs/i], ['import-prices', /import and export price/i], ['real-earnings', /real earnings/i],
];
export async function blsCalendar() {
  if (!SOURCES.blsCalendar.enabled) return [];
  return cached('bls-ics', 6 * 3600e3, async () => parseIcs(await get('blsCalendar', `${BASES.blsWeb}/schedule/news_release/bls.ics`, { spacingMs: 3000, accept: 'text/calendar,*/*' }))
    .map((e) => {
      const k = BLS_KEYS.find(([, re]) => re.test(e.summary));
      // An all-day entry has no time: these releases come out at 8:30 am Eastern (BLS schedule), marked as assumed.
      const at = e.allDay && k ? easternToUtc(e.date[0], e.date[1], e.date[2], 8, 30) : e.at;
      return { at, title: e.summary, description: e.description || '', key: k ? k[0] : null, source: 'bls.gov', tier: 1, timeAssumed: !!(e.allDay && k) };
    })
    .filter((e) => e.key).sort((a, b) => a.at - b.at));
}

// Seasonally adjusted series DIINE reads after their releases.
export const BLS_SERIES = { cpi: 'CUSR0000SA0', coreCpi: 'CUSR0000SA0L1E', unemployment: 'LNS14000000', payrolls: 'CES0000000001' };
export async function blsSeries(id) {
  if (!SOURCES.blsData.enabled) return null;
  return cached(`bls:${id}`, 3 * 3600e3, async () => {
    const data = JSON.parse(await get('blsData', `${BASES.blsApi}/publicAPI/v1/timeseries/data/${encodeURIComponent(id)}`, { spacingMs: 5000, accept: 'application/json' }));
    if (data.status && data.status !== 'REQUEST_SUCCEEDED') throw new Error(`BLS: ${(data.message || []).join(' ') || data.status}`);
    const s = data.Results && data.Results.series && data.Results.series[0];
    const pts = ((s && s.data) || []).filter((d) => /^M(0[1-9]|1[0-2])$/.test(d.period)).map((d) => ({ year: +d.year, month: +d.period.slice(1), value: Number(d.value), latest: d.latest === 'true' }))
      .filter((d) => Number.isFinite(d.value)).sort((a, b) => a.year - b.year || a.month - b.month);
    return { id, points: pts };
  });
}

// Several series in one request (v1 counts one query per request; its daily allowance is small, so DIINE
// asks only after a scheduled release and caches the answer for six hours).
export const BLS_SERIES_NSA = { cpiNsa: 'CUUR0000SA0' };
export async function blsMulti(ids, { startYear, endYear } = {}) {
  if (!SOURCES.blsData.enabled) return null;
  const y = new Date().getUTCFullYear();
  const body = JSON.stringify({ seriesid: ids, startyear: String(startYear || y - 1), endyear: String(endYear || y) });
  return cached(`blsm:${ids.join(',')}:${startYear || y - 1}`, 6 * 3600e3, async () => {
    const data = JSON.parse(await get('blsData', `${BASES.blsApi}/publicAPI/v1/timeseries/data/`, { spacingMs: 5000, accept: 'application/json', method: 'POST', body }));
    if (data.status && data.status !== 'REQUEST_SUCCEEDED') throw new Error(`BLS: ${(data.message || []).join(' ') || data.status}`);
    const out = {};
    for (const s of (data.Results && data.Results.series) || []) {
      out[s.seriesID] = (s.data || []).filter((d) => /^M(0[1-9]|1[0-2])$/.test(d.period)).map((d) => ({ year: +d.year, month: +d.period.slice(1), value: Number(d.value) }))
        .filter((d) => Number.isFinite(d.value)).sort((a, b) => a.year - b.year || a.month - b.month);
    }
    return out;
  });
}

export async function secCurrent8K() {
  if (!SOURCES.sec.enabled) return [];
  return cached('sec8k', 5 * 60e3, async () => parseAtom(await get('sec', `${BASES.sec}/cgi-bin/browse-edgar?action=getcurrent&type=8-K&company=&dateb=&owner=include&start=0&count=40&output=atom`, { spacingMs: 1000, accept: 'application/atom+xml' }))
    .map((x) => {
      const m = /^([^-]+?)\s*-\s*(.+?)\s*\((\d{10})\)/.exec(x.title);
      return { ...x, id: `sec:${x.url}`, source: 'sec.gov', sourceLabel: 'SEC EDGAR', tier: 1, kind: 'filing', form: m ? m[1].trim() : '8-K', company: m ? m[2].trim() : null, cik: m ? m[3] : null };
    }));
}

// Coinbase candles: [[start time, low, high, open, close, volume], ...], newest first, at most 300 per request.
export async function coinbaseCandles(pair, { granularity = 3600, startMs, endMs }) {
  if (!SOURCES.coinbase.enabled) return [];
  const out = [];
  let end = endMs;
  for (let page = 0; page < 12 && end > startMs; page++) {
    const start = Math.max(startMs, end - 300 * granularity * 1000);
    const key = `cb:${pair}:${granularity}:${Math.floor(start / (granularity * 1000))}:${Math.floor(end / (granularity * 1000))}`;
    const rows = await cached(key, end > Date.now() - 2 * granularity * 1000 ? 60e3 : 24 * 3600e3, async () => JSON.parse(await get('coinbase', `${BASES.coinbase}/products/${encodeURIComponent(pair)}/candles?granularity=${granularity}&start=${new Date(start).toISOString()}&end=${new Date(end).toISOString()}`, { spacingMs: 250, accept: 'application/json' })));
    if (!Array.isArray(rows)) break;
    // t is the candle's close time (start + granularity), so a close is never used before it existed.
    for (const r of rows) if (Array.isArray(r) && r.length >= 5) out.push({ t: (r[0] + granularity) * 1000, low: r[1], high: r[2], open: r[3], close: r[4], volume: r[5] });
    end = start;
  }
  const seen = new Set();
  return out.filter((c) => (seen.has(c.t) ? false : seen.add(c.t))).sort((a, b) => a.t - b.t);
}
export const sourceStatus = () => Object.fromEntries(Object.entries(SOURCES).map(([k, v]) => [k, { ...v, ...health[k] }]));
