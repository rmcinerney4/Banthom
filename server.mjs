// Banthom web server: serves the single-page app and the live-data API. No dependencies.
import http from 'node:http';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { dataSources, sourceFlags } from './config/data-sources.mjs';
import * as kalshi from './server/kalshi.mjs';
import * as polymarket from './server/polymarket.mjs';
import * as hub from './server/hub.mjs';
import { createMatcher } from './server/matcher.mjs';
import * as reviews from './server/reviews.mjs';
import * as diine from './server/diine/engine.mjs';
import { explainWithLLM, llmConfigured } from './server/diine/explain.mjs';
import { createResearch } from './server/research/index.mjs';
import path from 'node:path';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT) || 3000;
// Live venues: each module exposes the same interface (start, status, listQuery, marketDetail,
// orderbook, history, clientConfig).
const VENUES = {
  kalshi: { mod: kalshi, enabled: dataSources.kalshi.enabled, id: /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, name: 'Kalshi' },
  polymarket: { mod: polymarket, enabled: dataSources.polymarket.enabled, id: /^[0-9]{1,20}$/, name: 'Polymarket' },
};
const config = { dataSources: sourceFlags() };
for (const [k, v] of Object.entries(VENUES)) config[k] = v.enabled ? v.mod.clientConfig() : null;

// Cross-venue layer and the Kalshi–Polymarket pair finder (needs both venues).
const matcher = VENUES.kalshi.enabled && VENUES.polymarket.enabled
  ? createMatcher({ kalshi, polymarket, usd24: hub.usd24, minUsd: Number(process.env.PAIRS_MIN_USD) || 100, reviews })
  : null;
reviews.load();
hub.init(VENUES, matcher);
diine.init(hub, VENUES, matcher);
// The research engine (DIINE 1.0): independent engines, qualification, adversarial review and the ledger.
const research = createResearch({ venues: VENUES, hub, diine, file: path.join(path.dirname(diine.CONFIG.file), 'diine-research.json'), enabled: diine.CONFIG.enabled && process.env.DIINE_RESEARCH !== 'false' });
diine.onAnalysis(research.onAnalysis);
config.diine = { enabled: diine.CONFIG.enabled, llm: llmConfigured(), research: research.CONFIG.enabled };

// ---- Pages: each built site wrapped in a full document, with the runtime config injected.
// DIINE is its own site: at /diine on Banthom's address, and at / on any host listed in DIINE_HOSTS
// (for example a custom domain such as diine.example.com pointed at this service).
const DIINE_HOSTS = new Set(String(process.env.DIINE_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean));
const BANTHOM_URL = String(process.env.BANTHOM_URL || '').replace(/\/+$/, '');
function readFragment(file) {
  try { return fs.readFileSync(new URL(`./dist/${file}`, import.meta.url), 'utf8'); } catch {
    console.error(`dist/${file} is missing. Run \`npm run build\` first.`);
    process.exit(1);
  }
}
function page(fragment, cfg) {
  const cut = fragment.indexOf('<div id="root"');
  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<script>window.__BANTHOM__ = ${JSON.stringify(cfg).replace(/</g, '\\u003c')};</script>
${cut >= 0 ? fragment.slice(0, cut) : fragment}
</head>
<body>
${cut >= 0 ? fragment.slice(cut) : ''}
</body>
</html>
`;
  return { body, gz: zlib.gzipSync(body) };
}
const banthomFragment = readFragment('banthom.html');
const diineFragment = readFragment('diine.html');
const banthomOnDiineHost = BANTHOM_URL ? `${BANTHOM_URL}/` : null;
const PAGES = {
  // Banthom on its own address links to DIINE at /diine; on a DIINE host, DIINE sits at /.
  banthom: page(banthomFragment, { ...config, diineUrl: '/diine', banthomUrl: '/' }),
  diine: page(diineFragment, { ...config, diineUrl: '/diine', banthomUrl: '/' }),
  diineHost: page(diineFragment, { ...config, diineUrl: '/', banthomUrl: banthomOnDiineHost || '/banthom' }),
  banthomOnDiineHost: page(banthomFragment, { ...config, diineUrl: '/', banthomUrl: '/banthom' }),
};
const hostOf = (req) => String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');

const BASE_HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin' };
const wantsGzip = (req) => /\bgzip\b/.test(req.headers['accept-encoding'] || '');

function send(req, res, status, body, type, extra = {}, gz = null) {
  const headers = { ...BASE_HEADERS, 'content-type': type, ...extra };
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  if (buf.length > 1024 && wantsGzip(req)) {
    buf = gz || zlib.gzipSync(buf);
    headers['content-encoding'] = 'gzip';
    headers.vary = 'accept-encoding';
  }
  headers['content-length'] = buf.length;
  res.writeHead(status, headers);
  res.end(req.method === 'HEAD' ? undefined : buf);
}
const json = (req, res, status, obj, extra = {}) => send(req, res, status, JSON.stringify(obj), 'application/json; charset=utf-8',
  { 'cache-control': 'no-store', 'x-server-time': String(Date.now()), ...extra });

// ---- Cached JSON bodies (lists, overview), revalidated with an ETag and gzipped once.
const gzCache = new Map();
function sendCached(req, res, { body, etag }) {
  const extra = { 'cache-control': 'no-cache', etag, 'x-server-time': String(Date.now()) };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ...BASE_HEADERS, ...extra });
    return res.end();
  }
  let gz = gzCache.get(etag);
  if (!gz) {
    gz = zlib.gzipSync(body);
    if (gzCache.size > 300) gzCache.clear();
    gzCache.set(etag, gz);
  }
  return send(req, res, 200, body, 'application/json; charset=utf-8', extra, gz);
}

const venueError = (req, res, venue, err, where) => {
  const notFound = err && err.status === 404;
  if (!notFound) console.warn(`[${venue.name.toLowerCase()}] ${where}: ${err && err.message}`);
  return json(req, res, notFound ? 404 : 502, { error: notFound ? `${venue.name} has no market or event with this id.` : `${venue.name} did not respond. Try again shortly.` });
};

async function marketRoute(req, res, vk, rawId, sub, params) {
  const venue = VENUES[vk];
  if (!venue || !venue.enabled) return json(req, res, 503, { error: 'This venue is switched off.' });
  let id = '';
  try { id = decodeURIComponent(rawId); } catch { /* invalid escape */ }
  if (!venue.id.test(id)) return json(req, res, 400, { error: 'Invalid market id.' });
  try {
    if (sub === 'orderbook') return json(req, res, 200, await venue.mod.orderbook(id));
    if (sub === 'history') return json(req, res, 200, await venue.mod.history(id, params.get('range')));
    const data = await venue.mod.marketDetail(id);
    const full = `${vk}:${id}`;
    return json(req, res, 200, { ...data, venue: vk, id: full, category: hub.categoryOf(data.event), pair: hub.pairForMarket(full) });
  } catch (err) {
    return venueError(req, res, venue, err, `market ${id}`);
  }
}

// ---- Pair review (password-protected). The password is the REVIEW_KEY variable; without it review is off.
const REVIEW_KEY = process.env.REVIEW_KEY || '';
const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();
const failures = new Map(); // ip -> { n, until }
function reviewAuth(req) {
  if (!REVIEW_KEY || !matcher) return { status: 503, error: 'Pair review is not set up on this server.' };
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const f = failures.get(ip);
  if (f && f.n >= 10 && f.until > Date.now()) return { status: 429, error: 'Too many wrong passwords. Try again in ten minutes.' };
  if (crypto.timingSafeEqual(digest(req.headers['x-review-key'] || ''), digest(REVIEW_KEY))) { failures.delete(ip); return null; }
  if (failures.size > 5000) failures.clear();
  failures.set(ip, { n: f && f.until > Date.now() ? f.n + 1 : 1, until: Date.now() + 10 * 60e3 });
  return { status: 401, error: 'Wrong password.' };
}
function readBody(req, max = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > max) { reject(new Error('Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}
const pairName = (r) => (r ? (r.multi ? `${r.eventTitle}: ${r.label}` : r.eventTitle || r.label) : '');

async function reviewRoute(req, res, p) {
  const denied = reviewAuth(req);
  if (denied) return json(req, res, denied.status, { error: denied.error });
  if (req.method === 'GET' && p === '/api/review/pairs') return json(req, res, 200, { ...hub.reviewQueue(reviews), store: reviews.status() });
  let m = p.match(/^\/api\/review\/pairs\/([a-f0-9]{16})$/);
  if (m && req.method === 'GET') {
    const d = await hub.matchDetail(m[1], reviews.get(m[1]));
    return d ? json(req, res, 200, d) : json(req, res, 404, { error: 'One of these markets has closed.' });
  }
  if (m && req.method === 'POST') {
    let body;
    try { body = await readBody(req); } catch (err) { return json(req, res, 400, { error: err.message }); }
    if (!['verified', 'wrong', 'clear'].includes(body.status)) return json(req, res, 400, { error: 'status must be verified, wrong or clear.' });
    const known = hub.rawPair(m[1]) || reviews.get(m[1]);
    if (!known) return json(req, res, 404, { error: 'Unknown pair. It may no longer be suggested.' });
    try {
      const saved = await reviews.set({ id: m[1], k: known.k, p: known.p, status: body.status, note: body.note, score: known.score,
        kName: pairName(hub.rowById(known.k)) || known.kName, pName: pairName(hub.rowById(known.p)) || known.pName });
      console.log(`[reviews] ${m[1]} -> ${body.status}`);
      // A pair marked wrong frees both markets, so look for their next-best match now.
      if (body.status !== 'verified') matcher.build();
      return json(req, res, 200, { ok: true, review: saved, store: reviews.status() });
    } catch (err) {
      return json(req, res, 500, { error: err.message });
    }
  }
  return json(req, res, 404, { error: 'Not found.' });
}

// ---- Simple per-IP rate limit for routes that fetch from the venues on demand.
const buckets = new Map();
function limited(req, name, perMinute) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const key = `${name}|${ip}`;
  const now = Date.now();
  const b = buckets.get(key) || { tokens: perMinute, at: now };
  b.tokens = Math.min(perMinute, b.tokens + ((now - b.at) / 60e3) * perMinute);
  b.at = now;
  if (b.tokens < 1) { buckets.set(key, b); return true; }
  b.tokens -= 1;
  buckets.set(key, b);
  if (buckets.size > 10000) buckets.clear();
  return false;
}

// ---- DIINE: prediction-market intelligence (anomaly scanner and opportunity engine)
async function diineRoute(req, res, p, url) {
  if (!diine.CONFIG.enabled) return json(req, res, 503, { error: 'DIINE is switched off on this server.' });
  if (p === '/api/diine/status') return json(req, res, 200, diine.status());
  if (p === '/api/diine/findings') return json(req, res, 200, diine.findings(url.searchParams));
  if (p === '/api/diine/signals') return json(req, res, 200, diine.signals(url.searchParams));
  if (p === '/api/diine/opportunities') return json(req, res, 200, diine.opportunities(url.searchParams));
  if (p === '/api/diine/validation') return json(req, res, 200, diine.validation());
  if (p === '/api/diine/backtest') return json(req, res, 200, diine.backtestReport() || { markets: 0 });
  if (p === '/api/diine/calibration') return json(req, res, 200, diine.calibrationReport() || { venues: {} });
  if (p === '/api/diine/health') return json(req, res, 200, diine.health());
  if (p === '/api/diine/stream') return diine.subscribe(req, res);
  if (p.startsWith('/api/diine/research')) {
    if (!research.CONFIG.enabled) return json(req, res, 503, { error: 'The research engine is switched off (DIINE_RESEARCH=false).' });
    if (p === '/api/diine/research') return json(req, res, 200, research.overview());
    if (p === '/api/diine/research/news') return json(req, res, 200, research.news());
    if (p === '/api/diine/research/arbitrage') return json(req, res, 200, research.arbitrage());
    if (p === '/api/diine/research/performance') return json(req, res, 200, research.performance());
    if (p === '/api/diine/research/latency') return json(req, res, 200, research.latency());
    if (p === '/api/diine/research/methodology') return json(req, res, 200, research.methodology());
    if (p === '/api/diine/research/health') return json(req, res, 200, research.health());
    const r = p.match(/^\/api\/diine\/research\/rec\/(r[a-z0-9]{6,20})$/);
    if (r) { const v = research.rec(r[1]); return v ? json(req, res, 200, v) : json(req, res, 404, { error: 'No recommendation with this id.' }); }
    return json(req, res, 404, { error: 'Not found.' });
  }
  let m = p.match(/^\/api\/diine\/opportunities\/([a-f0-9]{14})$/);
  if (m) { const o = diine.opportunity(m[1]); return o ? json(req, res, 200, o) : json(req, res, 404, { error: 'This opportunity is no longer current. Opportunities are re-checked every scan.' }); }
  m = p.match(/^\/api\/diine\/(markets|explain)\/(kalshi|polymarket)\/([^/]+)$/);
  if (m) {
    const venue = VENUES[m[2]];
    if (!venue.enabled) return json(req, res, 503, { error: `${venue.name} data is switched off.` });
    let id = '';
    try { id = decodeURIComponent(m[3]); } catch { /* invalid escape */ }
    if (!venue.id.test(id)) return json(req, res, 400, { error: 'Invalid market id.' });
    if (m[1] === 'explain') {
      if (req.method !== 'POST') return json(req, res, 405, { error: 'Use POST.' });
      if (limited(req, 'explain', 4)) return json(req, res, 429, { error: 'Too many requests. Try again in a minute.' });
      try { return json(req, res, 200, await explainWithLLM(await diine.market(m[2], id))); } catch (err) { return json(req, res, err.status || 502, { error: err.message }); }
    }
    if (limited(req, 'diine-market', 20)) return json(req, res, 429, { error: 'Too many analyses requested. Try again in a minute.' });
    try { return json(req, res, 200, await diine.market(m[2], id, { refresh: url.searchParams.get('refresh') === '1' })); } catch (err) { return venueError(req, res, venue, err, `diine ${id}`); }
  }
  m = p.match(/^\/api\/diine\/wallets\/(0x[0-9a-fA-F]{40})$/);
  if (m) {
    if (!VENUES.polymarket.enabled) return json(req, res, 503, { error: 'Polymarket data is switched off.' });
    if (limited(req, 'diine-wallet', 20)) return json(req, res, 429, { error: 'Too many requests. Try again in a minute.' });
    try { return json(req, res, 200, { ...(await polymarket.walletPage(m[1])), ...diine.walletInfoFor(m[1]) }); } catch (err) { return venueError(req, res, VENUES.polymarket, err, `wallet ${m[1]}`); }
  }
  return json(req, res, 404, { error: 'Not found.' });
}

async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  if (p.startsWith('/api/review/') && (req.method === 'GET' || req.method === 'POST')) return reviewRoute(req, res, p);
  if (p.startsWith('/api/diine/explain/') && req.method === 'POST') return diineRoute(req, res, p, url);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return send(req, res, 405, 'Method not allowed', 'text/plain; charset=utf-8', { allow: 'GET, HEAD' });
  }
  if (p === '/healthz') return send(req, res, 200, 'ok', 'text/plain; charset=utf-8', { 'cache-control': 'no-store' });
  if (p === '/api/config') return json(req, res, 200, config);
  if (p.startsWith('/api/diine/')) return diineRoute(req, res, p, url);

  // ---- Cross-venue API
  if (p === '/api/status') return json(req, res, 200, { venues: hub.venueStatus(), pairs: matcher ? matcher.status() : null });
  if (p === '/api/markets') return sendCached(req, res, hub.marketsQuery(url.searchParams));
  if (p === '/api/overview') {
    const scope = hub.scopeOf(url.searchParams.get('scope'));
    return sendCached(req, res, { body: hub.overview(scope), etag: `"o${scope || 'all'}${hub.version()}"` });
  }
  if (p === '/api/quotes') return json(req, res, 200, hub.quotes(url.searchParams));
  if (p === '/api/matches') return json(req, res, 200, hub.matchesList(url.searchParams));
  let m = p.match(/^\/api\/matches\/([A-Za-z0-9_-]{1,64})$/);
  if (m) {
    const d = await hub.matchDetail(m[1]);
    return d ? json(req, res, 200, d) : json(req, res, 404, { error: 'This pair is no longer suggested.' });
  }
  m = p.match(/^\/api\/markets\/(kalshi|polymarket)\/([^/]+)(?:\/(orderbook|history))?$/);
  if (m) return marketRoute(req, res, m[1], m[2], m[3], url.searchParams);
  m = p.match(/^\/api\/events\/(kalshi|polymarket)\/([^/]+)$/);
  if (m) {
    const venue = VENUES[m[1]];
    if (!venue.enabled) return json(req, res, 503, { error: `${venue.name} data is switched off.` });
    let id = '';
    try { id = decodeURIComponent(m[2]); } catch { /* invalid escape */ }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) return json(req, res, 400, { error: 'Invalid event id.' });
    try { return json(req, res, 200, await hub.eventPage(m[1], id)); } catch (err) { return venueError(req, res, venue, err, `event ${id}`); }
  }

  // ---- Per-venue routes (kept for existing links)
  const vm = p.match(/^\/api\/(kalshi|polymarket)(\/.*)?$/);
  if (vm) {
    const venue = VENUES[vm[1]];
    const rest = vm[2] || '';
    if (!venue.enabled) return json(req, res, 503, { error: `${venue.name} data is switched off.` });
    if (rest === '/status') return json(req, res, 200, venue.mod.status());
    if (rest === '/markets') {
      const params = new URLSearchParams(url.searchParams);
      params.set('venue', vm[1]);
      return sendCached(req, res, hub.marketsQuery(params));
    }
    const mm = rest.match(/^\/markets\/([^/]+)(?:\/(orderbook|history))?$/);
    if (mm) return marketRoute(req, res, vm[1], mm[1], mm[2], url.searchParams);
    return json(req, res, 404, { error: 'Not found.' });
  }
  if (p.startsWith('/api/')) return json(req, res, 404, { error: 'Not found.' });
  if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }

  // Everything else is the single-page app; its routes live in the URL hash.
  const onDiineHost = DIINE_HOSTS.has(hostOf(req));
  const pg = onDiineHost ? (p === '/banthom' || p === '/banthom/' ? PAGES.banthomOnDiineHost : PAGES.diineHost) : p === '/diine' || p === '/diine/' ? PAGES.diine : PAGES.banthom;
  return send(req, res, 200, pg.body, 'text/html; charset=utf-8', { 'cache-control': 'no-cache' }, pg.gz);
}

const server = http.createServer((req, res) => {
  route(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) json(req, res, 500, { error: 'Server error.' });
    else res.end();
  });
});

server.listen(PORT, () => {
  console.log(`Banthom listening on :${PORT} · data sources ${JSON.stringify(config.dataSources)}`);
  for (const v of Object.values(VENUES)) if (v.enabled) v.mod.start();
  if (matcher) matcher.start();
  diine.start().catch((err) => console.warn(`[diine] failed to start: ${err.message}`));
  research.start().catch((err) => console.warn(`[research] failed to start: ${err.message}`));
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    diine.closeStreams();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
