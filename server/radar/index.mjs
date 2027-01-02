// DIINE Intelligence Radar 1.0: an early-warning system for geopolitical, political and economic
// developments. Every cycle (ten minutes by default) it
//   1. polls public sources that are due (travel advisories, the Federal Register, the White House, GDELT
//      coverage for a rotating set of countries, and the research engine's news), deduplicating what it
//      reads into developments;
//   2. reads every open market in the relevant categories into the same terms (countries, event types,
//      assets) and links markets to situations, directly and through indirect implications;
//   3. for the situations that matter most, reads their Polymarket markets' trades and the public history of
//      the wallets behind them (new accounts, dormant wallets, long shots, coordinated entries);
//   4. combines the evidence by independent group, runs the skeptical review, checks each affected market
//      for an executable price, and sets each situation's stage;
//   5. records every development, signal and stage change permanently, and when a situation first reaches
//      Developing, freezes a prediction for each market it bears on, graded when the market resolves;
//   6. reviews resolved predictions, tests the owner's hypotheses and replays one historical case.
// The Radar never trades and places no orders. It claims no edge without a method validated in its forward
// test, and a war or military-action contract is always signal-only.
import fs from 'node:fs';
import path from 'node:path';
import * as SRC from './sources.mjs';
import { createDevelopments } from './developments.mjs';
import { COUNTRIES, GDELT_TERM, FAMILY_QUERY, WIKI_ARTICLE, implicationsFor, nameOf, FAMILIES, extract } from './entities.mjs';
import { analyzeWallets, walletsToLookUp, firstTrades, WALLET } from './wallets.mjs';
import { createMarketIndex, createSituationBook, evidenceFor, combine, skepticalReview, stageFor, checkMarket, reportFor, STAGES, GROUPS, POLICY, RANK, KIND_LABEL } from './situations.mjs';
import { createRadarStore } from './store.mjs';
import { metrics, statusOf, testHypothesis, CASES, replayMarket, bestMatch, inScope, repricingTime, VALIDATION } from './validation.mjs';
import * as NEWS from '../diine/news.mjs';

export const RADAR_VERSION = '1.0.0';
const env = process.env;
const H = 3600e3;
const D = 24 * H;
const MIN = 60e3;
const int = (v, d, lo, hi) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const round = (x, d = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const logit = (c) => { const p = Math.min(0.995, Math.max(0.005, c / 100)); return Math.log(p / (1 - p)); };
const RELEVANT = new Set(['Politics', 'Elections', 'Geopolitics', 'World', 'Economics', 'Finance', 'Financials', 'Commodities', 'Other']);

export function createRadar({ venues, hub, diine = null, research = null, log = console.log, enabled = true, file = null, fetchImpl }) {
  const CONFIG = {
    enabled, cycleMin: int(env.DIINE_RADAR_CYCLE_MIN, 10, 1, 240), walletMarkets: int(env.DIINE_RADAR_WALLET_MARKETS, 3, 0, 12),
    walletLookups: int(env.DIINE_RADAR_WALLET_LOOKUPS, 60, 0, 400), gdeltQueries: int(env.DIINE_RADAR_GDELT_QUERIES, 3, 0, 12),
    replay: env.DIINE_RADAR_REPLAY !== 'false', file,
    cycleMs: env.DIINE_RADAR_CYCLE_S ? int(env.DIINE_RADAR_CYCLE_S, 600, 5, 86400) * 1000 : null,
    cases: env.DIINE_RADAR_CASES ? (env.DIINE_RADAR_CASES === 'none' ? [] : env.DIINE_RADAR_CASES.split(',').map((x) => x.trim())) : null,
    sampleEvery: int(env.DIINE_RADAR_SAMPLE_EVERY, 3, 1, 100),
  };
  const cycleMs = () => CONFIG.cycleMs || CONFIG.cycleMin * MIN;
  const store = createRadarStore();
  const devs = createDevelopments();
  const book = createSituationBook();
  const index = createMarketIndex();
  const st = {
    cycle: 0, running: false, lastRunAt: null, lastRunMs: null, nextRunAt: null, startedAt: Date.now(), errors: [],
    polled: {}, advisory: {}, rotation: 0, pool: [], attention: new Map(), wallets: new Map(), views: new Map(), histories: new Map(),
    markets: { direct: 0, indexed: 0 }, unlinked: new Set(), books: new Map(), replay: { running: false, last: null, queue: [], sampled: new Set() }, metrics: null, lastSaveError: null,
  };
  const errorsPush = (where, e) => { st.errors.push({ where, message: String((e && e.message) || e).slice(0, 240), at: Date.now() }); if (st.errors.length > 40) st.errors.shift(); };
  const P = () => venues.polymarket && venues.polymarket.enabled ? venues.polymarket.mod : null;
  const K = () => venues.kalshi && venues.kalshi.enabled ? venues.kalshi.mod : null;

  // ---------------------------------------------------------------- Persistence (working state; the permanent record is the Lab database)
  function load() {
    if (!file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      devs.load(raw.devs); book.load(raw.situations);
      st.advisory = raw.advisory || {}; st.polled = raw.polled || {}; st.rotation = raw.rotation || 0; st.pool = raw.pool || [];
      st.replay.sampled = new Set(raw.sampled || []); st.unlinked = new Set(raw.unlinked || []);
      log(`[radar] loaded ${devs.size()} developments, ${book.sits.size} situations`);
    } catch (e) { if (e.code !== 'ENOENT') errorsPush('load', e); }
  }
  function save() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ savedAt: Date.now(), version: RADAR_VERSION, devs: devs.toJSON(), situations: book.toJSON(), advisory: st.advisory, polled: st.polled, rotation: st.rotation, pool: st.pool.slice(-200), sampled: [...st.replay.sampled].slice(-500), unlinked: [...st.unlinked].slice(-500) }));
      fs.renameSync(tmp, file);
      st.lastSaveError = null;
    } catch (e) { st.lastSaveError = e.message; errorsPush('save', e); }
  }

  // ---------------------------------------------------------------- 1. Public sources
  const due = (k, now) => SRC.sourceEnabled(k) && (!st.polled[k] || now - st.polled[k] >= SRC.SOURCE_INFO[k].everyMin * MIN);
  function ingest(item, now) {
    const r = devs.add({ ...item, firstSeenAt: item.firstSeenAt || now }, now);
    if (r && r.isNew) store.item({ source: item.source, kind: item.kind, title: item.title, url: item.url, publishedAt: item.publishedAt, countries: r.dev.countries, themes: r.dev.themes, meta: item.meta || null }, now);
    return r;
  }
  async function pollSources(now) {
    if (due('advisories', now)) {
      st.polled.advisories = now;
      try {
        const items = await SRC.advisories({ fetchImpl });
        const first = !Object.keys(st.advisory).length;
        for (const a of items) {
          const key = a.tag || a.name;
          const prev = st.advisory[key];
          st.advisory[key] = { level: a.level, departure: a.departure, publishedAt: a.publishedAt, seenAt: now };
          const changed = prev && (prev.level !== a.level || (!prev.departure && a.departure));
          const recent = a.publishedAt && now - a.publishedAt <= 3 * D && a.level >= 3;
          if (!changed && !(recent && (first || !prev)) && !(a.departure && !prev)) continue;
          ingest({ ...a, title: changed && prev.level !== a.level ? `${a.name}: travel advisory raised from Level ${prev.level} to Level ${a.level}` : a.title, url: `${a.url}#${a.level}${a.departure ? 'd' : ''}${a.publishedAt || ''}`, publishedAt: a.publishedAt ? Math.min(now, a.publishedAt + 12 * H) : now, meta: { name: a.name, level: a.level, raisedFrom: changed && prev ? prev.level : null, departure: a.departure, link: a.url }, countries: a.countries, themes: ['evacuation'] }, now);
        }
      } catch (e) { errorsPush('advisories', e); }
    }
    for (const [k, fn] of [['inspection', SRC.inspection], ['presidential', SRC.presidential], ['whitehouse', SRC.whiteHouse]]) {
      if (!due(k, now)) continue;
      st.polled[k] = now;
      try {
        for (const it of await fn({ fetchImpl })) {
          if (!it.countries.length && !it.themes.length) continue;
          ingest({ ...it, sourceLabel: SRC.SOURCE_INFO[k].label, meta: { docType: it.docType || it.feed || null, agencies: it.agencies || [], agencyNames: it.agencyNames || [], filing: it.filing || null, documentNumber: it.documentNumber || null, publicationDate: it.publicationDate || null } }, now);
        }
      } catch (e) { errorsPush(k, e); }
    }
    // The research engine's news (Federal Reserve, SEC, BLS, and GDELT articles for scanned markets).
    if (research && research.state && research.state.news) {
      try {
        for (const s of research.state.news.list({ now, maxAgeH: 96 })) ingest({ source: 'research', kind: s.tier === 1 && s.kind !== 'article' ? 'official' : 'article', title: s.title, url: s.url, domain: s.domain, tier: s.tier, publishedAt: s.originalAt, firstSeenAt: s.firstSeenAt, sourceLabel: s.source }, now);
      } catch (e) { errorsPush('research news', e); }
    }
  }
  // Intelligence-first discovery: GDELT headlines for the situations that matter most, plus one country
  // from a rotation through every country in the gazetteer (so DIINE looks without being told where).
  async function sweepNews(now) {
    if (!NEWS.NEWS.enabled || !CONFIG.gdeltQueries || !SRC.sourceEnabled('gdelt')) return;
    const top = [...book.sits.values()].filter((s) => s.level >= 20).sort((a, b) => b.level - a.level).slice(0, Math.max(0, CONFIG.gdeltQueries - 1));
    const rot = COUNTRIES.filter((c) => c.id !== 'US');
    const pick = rot[st.rotation % rot.length]; st.rotation++;
    const queries = [...top.map((s) => ({ focal: s.focal, family: s.family })), { focal: [pick.id], family: 'security' }];
    for (const q of queries.slice(0, CONFIG.gdeltQueries)) {
      const terms = q.focal.map((c) => GDELT_TERM[c]).filter(Boolean);
      if (!terms.length) continue;
      const query = `${terms.length > 1 ? `(${terms.join(' OR ')})` : terms[0]} ${FAMILY_QUERY[q.family] || FAMILY_QUERY.security}`;
      try {
        const h = await NEWS.headlines(query, { from: now - D, to: now, max: 75 });
        SRC.health.gdelt.ok++; SRC.health.gdelt.lastOkAt = Date.now(); SRC.health.gdelt.lastItems = h.articles.length;
        for (const a of h.articles) ingest({ source: 'gdelt', kind: 'article', title: a.title, url: a.url, domain: a.domain, publishedAt: a.t }, now);
      } catch (e) { SRC.health.gdelt.errors++; SRC.health.gdelt.lastError = { message: String(e.message).slice(0, 200), at: Date.now() }; errorsPush('gdelt', e); break; }
    }
  }
  // Attention series for the top situations (GDELT volume every 30 minutes, page views every six hours).
  async function attentionFor(sits, now) {
    for (const s of sits.slice(0, 2)) {
      const a = st.attention.get(s.id) || {};
      const terms = s.focal.map((c) => GDELT_TERM[c]).filter(Boolean);
      if (NEWS.NEWS.enabled && SRC.sourceEnabled('gdelt') && terms.length && (!a.gdeltAt || now - a.gdeltAt >= SRC.SOURCE_INFO.gdelt.everyMin * MIN)) {
        try {
          const tl = await NEWS.timeline(`${terms.length > 1 ? `(${terms.join(' OR ')})` : terms[0]} ${FAMILY_QUERY[s.family] || ''}`.trim(), { from: now - 7 * D, to: now });
          a.gdelt = SRC.surge(tl.points, { windowN: 8 }); a.gdeltAt = now; a.gdeltPoints = tl.points.slice(-96);
        } catch (e) { errorsPush('gdelt timeline', e); a.gdeltAt = now; }
      }
      const art = WIKI_ARTICLE[s.focal[0]];
      if (art && SRC.sourceEnabled('pageviews') && (!a.wikiAt || now - a.wikiAt >= SRC.SOURCE_INFO.pageviews.everyMin * MIN)) {
        try { const pv = await SRC.pageviews(art, { days: 30, now, fetchImpl }); a.pageviews = { ...SRC.surge(pv.points, { windowN: 1, key: 'views', minBaseline: 14 }), article: art.replace(/_/g, ' ') }; a.wikiAt = now; } catch (e) { errorsPush('pageviews', e); a.wikiAt = now; }
      }
      st.attention.set(s.id, a);
    }
  }

  // ---------------------------------------------------------------- 2. Markets
  function marketRows() {
    const rows = [];
    for (const vk of ['kalshi', 'polymarket']) {
      const v = venues[vk];
      if (!v || !v.enabled) continue;
      const s = hub.snapshotOf(vk);
      if (!s || !s.markets) continue;
      for (const m of s.markets.values()) {
        const ev = s.events.get(m.event);
        const cat = hub.categoryOf(ev);
        if (!RELEVANT.has(cat)) continue;
        if (m.closes != null && m.closes < Date.now()) continue;
        const row = hub.rowOf(vk, m, s, ev);
        if ((row.usd24 || 0) < 200 && (row.oi || 0) < 1000) continue;
        const r = index.read(row);
        if (!r.family && !r.assets.length) continue;
        rows.push(r);
      }
    }
    st.markets.indexed = rows.length;
    return rows;
  }
  const moveOf = (m) => (m.mid != null && m.ch24 != null ? logit(m.mid) - logit(m.mid - m.ch24) : null);

  // ---------------------------------------------------------------- 3. Wallets (Polymarket)
  async function walletAnalysis(m, now) {
    const pm = P();
    if (!pm || m.venue !== 'polymarket') return null;
    const tr = await pm.trades(m.ticker, { sinceMs: now - 7 * D, maxPages: 3 });
    const trades = tr.trades || [];
    const window = { from: now - 12 * H, to: now }; const baseline = { from: now - 7 * D, to: now - 12 * H };
    const info = new Map();
    const known = new Set();
    for (const f of firstTrades(trades).values()) { const w = store.wallet(f.wallet); if (w && w.firstSeen != null) { info.set(f.wallet, w); known.add(f.wallet); } }
    const need = walletsToLookUp(trades, { window, baseline, budget: Math.min(WALLET.lookupsPerMarket, st.lookupBudget), known });
    for (const a of need) {
      if (st.lookupBudget <= 0) break;
      st.lookupBudget--;
      try { const s = await pm.walletStats(a); info.set(a, s); if (s.firstSeen != null) store.putWallet(a, s, now); } catch (e) { errorsPush('wallet stats', e); break; }
    }
    // Dormancy for the larger first-time buyers in the window.
    for (const f of [...firstTrades(trades).values()].filter((x) => x.t >= window.from && x.usd >= 1000).sort((a, b) => b.usd - a.usd).slice(0, 4)) {
      const w = info.get(f.wallet) || {};
      if (w.prevActivity !== undefined || st.lookupBudget <= 0) continue;
      st.lookupBudget--;
      try { w.prevActivity = await pm.walletPrevActivity(f.wallet, f.t); info.set(f.wallet, w); } catch { w.prevActivity = null; }
    }
    const poolShare = st.pool.length >= 10 ? [...st.pool].sort((a, b) => a - b)[Math.floor(st.pool.length / 2)] : null;
    const res = analyzeWallets({ trades, info, window, baseline, pool: poolShare != null ? { newShare: poolShare } : null });
    const S = res.stats; const lk = S.looked.yes + S.looked.no;
    if (lk >= 10) { st.pool.push((S.fresh.yes + S.fresh.no) / lk); if (st.pool.length > 300) st.pool.shift(); }
    res.analyzedAt = now; res.truncated = !!tr.truncated; res.trades = trades.length;
    res.recent = trades.filter((x) => x.t >= now - 3 * D && x.usd >= 500).slice(0, 80).map((x) => ({ t: x.t, dir: x.dir, usd: x.usd, price: x.price, wallet: x.wallet, fresh: (() => { const w = info.get(x.wallet); return w && w.firstSeen != null ? x.t - w.firstSeen <= WALLET.newHours * H : null; })() }));
    return res;
  }
  async function historyOf(m, now) {
    const c = st.histories.get(m.id);
    if (c && now - c.at < 20 * MIN) return c.points;
    const mod = venues[m.venue] && venues[m.venue].mod;
    if (!mod) return [];
    const h = await mod.history(m.ticker, '1W', { research: true });
    const points = (h.points || []).filter((p) => p.mid != null).map((p) => ({ t: p.t, mid: p.mid }));
    st.histories.set(m.id, { at: now, points });
    while (st.histories.size > 40) st.histories.delete(st.histories.keys().next().value);
    return points;
  }
  const priceAt = (points, t) => { let v = null; for (const p of points) { if (p.t > t) break; v = p.mid; } return v; };

  // ---------------------------------------------------------------- 4–5. Situations
  function researchFor(marketId, side) {
    if (!research) return null;
    try {
      const o = research.overview();
      const r = [...(o.top || []), ...(o.developing || [])].find((x) => x.market && x.market.id === marketId && x.action === `BUY ${side.toUpperCase()}`);
      if (!r || !r.edge) return null;
      return { source: 'research', evDirect: r.edge.cents, validated: !!r.probability && !r.experimental, recId: r.id };
    } catch { return null; }
  }
  async function assess(now) {
    const rows = marketRows();
    const byId = new Map(rows.map((r) => [r.id, r]));
    const findings = new Map();
    if (diine && diine.scannedOf) for (const r of rows) { const f = diine.scannedOf(r.id); if (f && (f.cls === 'suspicious' || f.cls === 'public-info')) findings.set(r.id, f); }
    // Developments → situations (intelligence-first).
    // Oldest first, so a situation's first members define it and later items join the largest match.
    // Market gravity: how many open markets are about each country.
    const grav = new Map();
    for (const r of rows) for (const c of r.focal || []) if (c !== 'US') grav.set(c, (grav.get(c) || 0) + 1);
    book.setGravity(grav);
    // Two passes: the first builds each situation's countries, the second settles items whose match only
    // became clear once later items were placed.
    const recent = devs.list({ now, maxAgeH: 120 }).reverse();
    for (let pass = 0; pass < 2; pass++) {
      for (const d of recent) {
        if (!d.family || !d.focal.length) continue;
        const s = book.assign(d.family, d.focal, now, { countries: d.countries });
        if (!s.origin) s.origin = 'intelligence';
        if (book.place('devs', d.id, s, d.countries) && pass === 0) s.updatedAt = now;
      }
    }
    // Markets → situations (market-first: create one only for a market moving or trading unusually).
    let direct = 0;
    for (const r of rows) {
      if (!r.family || !r.focal.length) continue;
      const mv = moveOf(r);
      const decided = r.mid != null && (r.mid >= 97 || r.mid <= 3);
      const loud = !decided && ((mv != null && Math.abs(mv) >= 0.5 && (r.usd24 || 0) >= 5000) || (findings.get(r.id) && findings.get(r.id).cls === 'suspicious'));
      if (st.unlinked.has(r.id)) continue;
      const s = book.assign(r.family, r.focal, now, { create: !!loud, countries: r.countries });
      if (!s) continue;
      if (!s.origin) s.origin = 'market';
      book.place('markets', r.id, s, r.countries);
      if (loud) s.updatedAt = now;
      direct++;
    }
    st.markets.direct = direct;
    for (const s of book.sits.values()) book.retitle(s);
    const live = [...book.sits.values()].filter((s) => now - s.updatedAt <= 5 * D && (s.devs.size || s.markets.size));
    // Rough level first (no wallets) to choose where to spend wallet lookups and attention queries.
    for (const s of live) {
      const dv = [...s.devs].map((id) => devs.devs.get(id)).filter(Boolean).map((d) => devs.view(d, now));
      const mk = [...s.markets].map((id) => byId.get(id)).filter((m) => m && !(m.mid != null && (m.mid >= 97 || m.mid <= 3)));
      s.score = combine(evidenceFor({ devs: dv, markets: mk, findings, now })).level;
    }
    live.sort((a, b) => b.score - a.score);
    await attentionFor(live, now);
    // Wallet analyses for the Polymarket markets of the top situations (and any the scanner flagged).
    st.lookupBudget = CONFIG.walletLookups;
    const targets = [];
    for (const s of live.slice(0, 4)) for (const id of [...s.markets].filter((id) => id.startsWith('polymarket:')).map((id) => byId.get(id)).filter(Boolean).sort((a, b) => (b.usd24 || 0) - (a.usd24 || 0)).slice(0, 2).map((m) => m.id)) targets.push(id);
    for (const [id, f] of findings) if (f.cls === 'suspicious' && id.startsWith('polymarket:') && live.some((s) => s.markets.has(id))) targets.push(id);
    for (const id of [...new Set(targets)].slice(0, CONFIG.walletMarkets)) {
      const m = byId.get(id);
      const prev = st.wallets.get(id);
      if (prev && now - prev.analyzedAt < 20 * MIN) continue;
      try { const w = await walletAnalysis(m, now); if (w) st.wallets.set(id, w); } catch (e) { errorsPush('wallets', e); }
    }
    while (st.wallets.size > 24) st.wallets.delete(st.wallets.keys().next().value);
    // When each top situation's main markets began to move (from hourly prices), so the timeline and the
    // earliest signal use the real start of a move rather than "some time in the last 24 hours".
    const moves = new Map();
    for (const s of live.slice(0, 6)) {
      for (const m of [...s.markets].map((id) => byId.get(id)).filter((x) => x && x.polarity && Math.abs(moveOf(x) || 0) >= POLICY.marketMoveMin).sort((a, b) => (b.usd24 || 0) - (a.usd24 || 0)).slice(0, 2)) {
        try {
          const pts = await historyOf(m, now);
          const base = pts.filter((p) => p.t <= now - D).map((p) => p.mid);
          if (base.length < 6 || m.mid == null) continue;
          const b0 = [...base].sort((a, b) => a - b)[Math.floor(base.length / 2)];
          const thr = b0 + 0.3 * (m.mid - b0);
          let since = null;
          for (let i = pts.length - 1; i >= 0; i--) { if ((m.mid > b0 ? pts[i].mid > thr : pts[i].mid < thr)) since = pts[i].t; else break; }
          moves.set(m.id, { since, dLogOdds: logit(m.mid) - logit(b0), from: b0 });
        } catch (e) { errorsPush('history', e); }
      }
    }
    const valStatus = st.metrics ? st.metrics.status : statusOf(null);
    // Full assessment.
    for (const s of live) {
      const dv = [...s.devs].map((id) => devs.devs.get(id)).filter(Boolean).map((d) => devs.view(d, now)).sort((a, b) => a.originalAt - b.originalAt);
      // Markets whose price already says the outcome (97¢+ or 3¢−) tell nothing about what might happen next.
      const direct = [...s.markets].map((id) => byId.get(id)).filter((m) => m && !(m.mid != null && (m.mid >= 97 || m.mid <= 3))).sort((a, b) => (b.usd24 || 0) - (a.usd24 || 0)).slice(0, 12);
      const wal = new Map(direct.map((m) => [m.id, st.wallets.get(m.id)]).filter(([, w]) => w && now - w.analyzedAt < 3 * H));
      const att = st.attention.get(s.id) || {};
      const items = evidenceFor({ devs: dv, markets: direct, wallets: wal, findings, attention: att, moves, now });
      const combo = combine(items);
      const lean = Math.sign(items.reduce((x, it) => x + (it.direction || 0) * it.strength * (GROUPS[it.group] ? GROUPS[it.group].weight : 0.5), 0));
      const main = direct.find((m) => m.polarity) || direct[0] || null;
      const timed = items.filter((x) => !x.approx && x.at);
      const earliest = (timed.length ? timed : items).length ? Math.min(...(timed.length ? timed : items).map((x) => x.at || now)) : null;
      // Reaction on the main market since the earliest signal (price history, only for situations above Monitoring).
      let reaction = null; let reactions = [];
      if (main && earliest && (s.stage && RANK[s.stage] >= 1 || combo.level >= POLICY.developing)) {
        try {
          const pts = await historyOf(main, now);
          const p0 = priceAt(pts, earliest);
          if (p0 != null && main.mid != null) {
            const side = lean * (main.polarity || 1) >= 0 ? 1 : -1;
            const a = side > 0 ? p0 : 100 - p0; const b = side > 0 ? main.mid : 100 - main.mid;
            reaction = { move: round(b - a, 1), covered: a < 100 ? round(Math.max(0, (b - a) / (100 - a)), 2) : 0, from: round(a, 1), to: round(b, 1), side: side > 0 ? 'yes' : 'no' };
            reactions = [{ market: main.id, title: main.title, ...reaction, since: earliest }];
          }
        } catch (e) { errorsPush('history', e); }
      }
      // Indirect markets: assets the situation would move.
      const imps = implicationsFor(s.family, s.focal);
      const indirect = [];
      for (const im of imps) {
        const cands = rows.filter((r) => r.assets.includes(im.asset) && !s.markets.has(r.id)).sort((a, b) => (b.usd24 || 0) - (a.usd24 || 0)).slice(0, 2);
        for (const r of cands) indirect.push({ ...r, asset: im.assetName, why: im.why, dir: im.dir });
      }
      // Opportunity checks on the side the evidence points to.
      const opps = [];
      if (lean) {
        for (const m of [...direct.filter((x) => x.polarity), ...indirect.filter((x) => x.dir)].slice(0, 6)) {
          const sideSign = m.polarity ? lean * m.polarity : lean * m.dir;
          // Order books for the two main markets of situations at Developing or above (or about to be), kept
          // for 30 minutes so the checks do not change from one cycle to the next for lack of a book.
          let bk = null;
          const cachedBook = st.books.get(m.id);
          if (cachedBook && now - cachedBook.at < 30 * MIN) bk = cachedBook.book;
          else if ((RANK[s.stage || 'monitoring'] >= 1 || combo.level >= POLICY.developing) && opps.length < 2 && venues[m.venue]) {
            try { bk = await venues[m.venue].mod.orderbook(m.ticker, { research: true }); st.books.set(m.id, { at: now, book: bk }); while (st.books.size > 40) st.books.delete(st.books.keys().next().value); } catch { /* checked as unavailable */ }
          }
          const pts = st.histories.get(m.id);
          opps.push({ title: m.title, venue: m.venue, how: m.polarity ? 'direct' : 'indirect', ...checkMarket({ row: m, side: sideSign, sinceAt: earliest, priceAtSignal: pts ? priceAt(pts.points, earliest) : null, book: bk, research: researchFor(m.id, sideSign > 0 ? 'yes' : 'no'), now }) });
        }
      }
      const depth = opps.find((o) => o.market === (main && main.id)) ? opps.find((o) => o.market === main.id).depthUsd : null;
      const review = skepticalReview({ items, combo, devs: dv, markets: direct, wallets: wal, reaction, validation: valStatus, rules: null, depth, attention: att });
      const bestOpp = opps.find((o) => o.qualified) || null;
      const stg = stageFor({ combo, review, prevStage: s.stage, opportunity: bestOpp, validation: valStatus });
      const prevStage = s.stage;
      s.level = combo.level; s.score = combo.level; s.lean = lean;
      // Record new evidence and stage changes permanently.
      for (const it of items) store.signal(s.id, it, now);
      if (stg.stage !== prevStage) {
        store.assess({ situation: s.id, stage: stg.stage, prevStage, level: combo.level, groups: combo.discounted, verdict: review.verdict, lean, title: s.title, family: s.family, data: { why: stg.why, top: items.sort((a, b) => b.strength - a.strength).slice(0, 3).map((x) => x.text) } }, now);
        s.history.push({ at: now, stage: stg.stage, level: combo.level });
        if (s.history.length > 60) s.history.shift();
        s.stage = stg.stage;
      }
      // Forward test: freeze a prediction for each direct market the first time the situation is at a stage.
      if (RANK[stg.stage] >= 1 && lean) {
        const first = [...items].sort((a, b) => (a.at || now) - (b.at || now))[0];
        for (const m of direct.filter((x) => x.polarity && x.mid != null).slice(0, 6)) {
          const side = lean * m.polarity > 0 ? 'yes' : 'no';
          store.predict({ situation: s.id, family: s.family, stage: stg.stage, level: combo.level, market: m.id, venue: m.venue, title: m.title, category: m.category, side, price: m.mid, ask: side === 'yes' ? m.ask : m.bid != null ? 100 - m.bid : null, closes: m.closes, firstSignalAt: earliest, firstGroup: first ? first.group : null, groups: combo.independent, kinds: [...new Set(items.filter((x) => x.group === 'trading').map((x) => x.kind))], restricted: m.restricted, method: `radar-${RADAR_VERSION}` }, now);
        }
      }
      const report = reportFor({ sit: s, items, combo, review, stage: stg.stage, devs: dv, direct, indirect, wallets: wal, reactions, opportunities: opps, validation: valStatus });
      st.views.set(s.id, { id: s.id, key: s.key, title: s.title, family: s.family, familyLabel: FAMILIES[s.family], focal: s.focal, focalNames: s.focal.map(nameOf), origin: s.origin, createdAt: s.createdAt, updatedAt: s.updatedAt, stage: stg.stage, stageWhy: stg.why, level: combo.level, groups: combo.groups, discounted: combo.discounted, independent: combo.independent, lean, evidence: [...items].sort((a, b) => (GROUPS[b.group].weight * b.strength) - (GROUPS[a.group].weight * a.strength)), related: live.filter((o) => o.id !== s.id && o.focal.some((c) => s.countries.includes(c) || s.focal.includes(c))).slice(0, 5).map((o) => ({ id: o.id, title: o.title, level: o.level, stage: o.stage })), report, earliest, history: s.history, attention: { gdelt: att.gdelt || null, pageviews: att.pageviews || null, gdeltPoints: att.gdeltPoints || null }, restricted: direct.some((m) => m.restricted), wallets: [...wal.entries()].map(([id, w]) => ({ market: id, title: byId.get(id) ? byId.get(id).title : id, side: w.sideName, signals: w.signals, stats: w.stats, fresh: w.fresh, recent: w.recent, analyzedAt: w.analyzedAt, truncated: w.truncated })), computedAt: now });
    }
    for (const id of [...st.views.keys()]) if (!book.sits.has(id) || !live.some((s) => s.id === id)) st.views.delete(id);
    book.prune(now);
  }

  // ---------------------------------------------------------------- 6. Grading, reviews, hypotheses
  async function grade(now) {
    for (const p of store.toGrade(now, 20)) {
      const [vk, ...rest] = String(p.market).split(':');
      const mod = venues[vk] && venues[vk].enabled ? venues[vk].mod : null;
      if (!mod || !mod.resolutionOf) continue;
      try {
        const r = await mod.resolutionOf(rest.join(':'));
        if (!r.closed) continue;
        if (!r.outcome) { if (p.closes && now - p.closes > 5 * D) store.grade(p.id, -1, r.at || now, now); continue; }
        const y = r.outcome === p.side ? 1 : 0;
        store.grade(p.id, y, r.at || now, now);
        const sidePx = p.side === 'yes' ? p.price : 100 - p.price;
        const leadH = r.at ? round((r.at - p.at) / H, 1) : null;
        const quadrant = y ? (RANK[p.stage] >= 2 ? 'caught-early' : 'caught') : 'false-alarm';
        const sigs = store.signalsFor(p.situation);
        const firstBy = {}; for (const x of sigs) if (!firstBy[x.grp] || (x.source_at || x.at) < firstBy[x.grp]) firstBy[x.grp] = x.source_at || x.at;
        const fastest = Object.entries(firstBy).sort((a, b) => a[1] - b[1])[0] || null;
        store.review(p, {
          quadrant, y, sidePrice: sidePx, leadHours: leadH, reactionHours: p.reaction_at ? round((p.reaction_at - p.at) / H, 1) : null,
          indicators: p.kinds || [], groups: p.groups || [], fastestGroup: fastest ? { group: fastest[0], at: fastest[1], label: GROUPS[fastest[0]] ? GROUPS[fastest[0]].label : fastest[0] } : null,
          simulated: p.restricted ? null : { cost: round((p.ask ?? sidePx) + 1, 2), pnlPer100: round(y ? (100 * 100) / ((p.ask ?? sidePx) + 1) - 100 : -100, 2) },
          text: y ? `The ${p.side} side won${leadH != null ? ` ${leadH} hours after DIINE’s prediction` : ''}. It was priced at ${round(sidePx, 1)}¢ when the Radar reached ${p.stage}.` : `The ${p.side} side lost. The Radar had reached ${p.stage} at ${round(sidePx, 1)}¢; signals: ${(p.groups || []).join(', ') || 'none recorded'}. Recorded as a false alarm for these signals.`,
          improvements: y ? [] : ['Check whether the same signals (recorded above) keep failing in this kind of situation; DIINE tests that automatically as predictions accumulate.'],
        }, now);
      } catch (e) { errorsPush('grade', e); }
    }
    // Prices after 1, 6 and 24 hours, and when the side first covered half its distance to certainty.
    for (const p of store.needPrices(now, 5)) {
      const [vk, ...rest] = String(p.market).split(':');
      const mod = venues[vk] && venues[vk].enabled ? venues[vk].mod : null;
      if (!mod) continue;
      try {
        const h = await mod.history(rest.join(':'), '1W', { research: true });
        const pts = (h.points || []).filter((x) => x.mid != null);
        const at = (t) => (now >= t ? priceAt(pts, t) : null);
        const s0 = p.side === 'yes' ? p.price : 100 - p.price;
        const sp = (v) => (v == null ? null : p.side === 'yes' ? v : 100 - v);
        const react = pts.find((x) => x.t > p.at && sp(x.mid) - s0 >= 0.5 * (100 - s0));
        store.prices(p.id, { p1: at(p.at + H), p6: at(p.at + 6 * H), p24: at(p.at + D), reactionAt: react ? react.t : null }, now);
      } catch (e) { errorsPush('prices', e); }
    }
    const preds = store.predictions();
    st.metrics = metrics(preds, { now });
    for (const h of store.hypotheses(100).filter((x) => x.status === 'collecting' && x.test && x.test.field)) {
      const r = testHypothesis(h, preds);
      if (r.status !== 'collecting' || JSON.stringify(r.result) !== JSON.stringify(h.result)) store.updateHypothesis(h.id, r.status, r.result, now);
    }
  }

  // ---------------------------------------------------------------- Historical replays (one at a time, in the background)
  const replayIo = () => {
    const pm = P();
    return {
      history: (id, o) => pm.resolvedHistory(id, o),
      trades: async (id, o) => ({ ...(await pm.closedTradesLarge(id, { ...o, minUsd: 100, maxPages: 25 })), minUsd: 100 }),
      walletStats: (a) => pm.walletStats(a),
      prevActivity: (a, t) => pm.walletPrevActivity(a, t),
      headlines: NEWS.NEWS.enabled ? (q, o) => NEWS.headlines(q, { ...o, max: 200 }) : null,
    };
  };
  async function replayOne(now) {
    if (!CONFIG.replay || st.replay.running || !P() || !P().searchClosed) return;
    const done = new Set(store.latestCases().filter((c) => c.version === RADAR_VERSION).map((c) => c.case_id));
    const next = CASES.filter((c) => !CONFIG.cases || CONFIG.cases.includes(c.id)).find((c) => !done.has(c.id));
    st.replay.running = true;
    const run = async () => {
      try {
        if (next) {
          const found = bestMatch(await P().searchClosed(next.query), next.query);
          if (!found) { store.caseResult(next.id, RADAR_VERSION, 'casebook', { status: 'not-found', summary: `No resolved Polymarket market matched “${next.query}”.`, case: next }, Date.now()); return; }
          const r = await replayMarket({ market: found, side: next.side, eventAt: next.eventAt, newsQuery: next.newsQuery, io: replayIo(), log });
          store.caseResult(next.id, RADAR_VERSION, 'casebook', { ...r, case: next, match: found.match }, Date.now());
          return;
        }
        // The unbiased sample: resolved markets in scope from the last 30 days, with and without a late repricing.
        if (st.cycle % CONFIG.sampleEvery !== 0) return;
        const list = await P().closedMarkets({ fromMs: now - 30 * D, toMs: now, limit: 30, minVolume: 50000 });
        const m = list.find((x) => !st.replay.sampled.has(x.id) && inScope(`${x.eventTitle || ''} ${x.label || ''}`));
        if (!m) return;
        st.replay.sampled.add(m.id);
        const pts = await P().resolvedHistory(m.id, { closes: m.closes });
        const t = repricingTime(pts, m.outcome, { jump: 30, withinH: 24 });
        const question = m.label && m.eventTitle && m.label !== m.eventTitle ? `${m.eventTitle}: ${m.label}` : m.eventTitle || m.label;
        const r = await replayMarket({ market: { id: m.id, question, outcome: m.outcome, closes: m.closes, volume: m.volume }, side: m.outcome, eventAt: t || (m.closes ? m.closes - D : null), newsQuery: null, io: replayIo(), log });
        store.caseResult(`sample:${m.id}`, RADAR_VERSION, t ? 'sample-repricing' : 'sample-control', { ...r, sample: { repricing: !!t } }, Date.now());
      } catch (e) { errorsPush('replay', e); } finally { st.replay.running = false; st.replay.last = Date.now(); }
    };
    run();
  }
  function sampleSummary() {
    const rows = store.latestCases().filter((c) => c.kind === 'sample-repricing' || c.kind === 'sample-control').map((c) => ({ kind: c.kind, d: c.data }));
    const rep = rows.filter((r) => r.kind === 'sample-repricing' && r.d.status === 'done');
    const ctl = rows.filter((r) => r.kind === 'sample-control' && r.d.status === 'done');
    const hit = rep.filter((r) => r.d.detection && r.d.detection.developing).length;
    const fp = ctl.filter((r) => r.d.detection && r.d.detection.developing).length;
    const leads = rep.map((r) => r.d.detection && r.d.detection.developing && r.d.detection.developing.leadHours).filter((x) => x != null).sort((a, b) => a - b);
    return {
      repricings: rep.length, controls: ctl.length, detected: hit, falseAlarms: fp,
      recall: rep.length ? round(hit / rep.length, 3) : null, falsePositiveRate: ctl.length ? round(fp / ctl.length, 3) : null,
      precision: hit + fp ? round(hit / (hit + fp), 3) : null, medianLeadHours: leads.length ? leads[Math.floor((leads.length - 1) / 2)] : null,
      note: rep.length + ctl.length < 20 ? `Only ${rep.length + ctl.length} resolved markets replayed so far: too few to draw conclusions.` : 'Resolved markets from the last 30 days in the Radar’s scope, replayed with data from before each checkpoint only.',
    };
  }

  // ---------------------------------------------------------------- The cycle
  async function cycle() {
    if (st.running) return;
    st.running = true;
    const now = Date.now();
    const t0 = Date.now();
    try {
      st.cycle++;
      await pollSources(now);
      await sweepNews(now);
      await assess(now);
      await grade(now);
      replayOne(now);
      save();
      st.lastRunAt = now; st.lastRunMs = Date.now() - t0;
      const counts = stageCounts();
      log(`[radar] cycle ${st.cycle}: ${devs.size()} developments, ${st.markets.indexed} markets indexed (${st.markets.direct} linked), ${book.sits.size} situations (monitoring ${counts.monitoring}, developing ${counts.developing}, elevated ${counts.elevated}, qualified ${counts.qualified}); wallets analyzed ${st.wallets.size}; record: ${store.itemCount()} items, ${store.signalCount()} signals, ${store.assessmentCount()} stage changes, ${st.metrics ? st.metrics.predictions : 0} predictions (${st.metrics ? st.metrics.graded : 0} graded); ${Math.round(st.lastRunMs / 1000)}s`);
    } catch (e) { errorsPush('cycle', e); log(`[radar] cycle failed: ${e.stack || e.message}`); } finally { st.running = false; st.nextRunAt = Date.now() + cycleMs(); }
  }
  const stageCounts = () => { const c = { monitoring: 0, developing: 0, elevated: 0, qualified: 0 }; for (const v of st.views.values()) c[v.stage]++; return c; };
  let timer = null;
  async function start() {
    if (!CONFIG.enabled) return;
    load();
    const loop = async () => { await cycle(); timer = setTimeout(loop, cycleMs()); if (timer.unref) timer.unref(); };
    timer = setTimeout(loop, int(env.DIINE_RADAR_DELAY_S, 90, 0, 3600) * 1000);
    if (timer.unref) timer.unref();
  }

  // ---------------------------------------------------------------- Views
  const card = (v) => ({
    id: v.id, title: v.title, family: v.family, familyLabel: v.familyLabel, focal: v.focal, focalNames: v.focalNames, stage: v.stage, level: v.level, lean: v.lean, origin: v.origin,
    reasons: v.evidence.slice(0, 2).map((x) => x.text), groups: v.independent, earliest: v.earliest, updatedAt: v.updatedAt, computedAt: v.computedAt, restricted: v.restricted,
    developments: v.report.publicInformation.length, trading: v.report.unusualTrading.length, markets: v.report.affectedMarkets.length, reacted: v.report.marketReacted[0] || null,
    reliability: v.report.reliability.level, verdict: v.report.review.filter((q) => q.verdict === 'concern' || q.verdict === 'fail').length,
  });
  function status() {
    return { enabled: CONFIG.enabled, version: RADAR_VERSION, cycle: st.cycle, running: st.running, lastRunAt: st.lastRunAt, lastRunSeconds: st.lastRunMs == null ? null : Math.round(st.lastRunMs / 1000), nextRunAt: st.nextRunAt, persistent: store.persistent(), errors: st.errors.slice(-8), saveError: st.lastSaveError };
  }
  function overview() {
    const list = [...st.views.values()].sort((a, b) => RANK[b.stage] - RANK[a.stage] || b.level - a.level);
    const m = st.metrics;
    return {
      status: status(), stages: STAGES, counts: stageCounts(), situations: list.map(card),
      record: { items: store.itemCount(), signals: store.signalCount(), assessments: store.assessmentCount(), predictions: m ? m.predictions : 0, graded: m ? m.graded : 0, cases: store.caseCount(), wallets: store.walletCount() },
      validation: m ? { status: m.status, all: m.all } : { status: statusOf(null) },
      recent: store.recentAssessments(12).map((a) => ({ at: a.at, situation: a.situation, title: a.title, stage: a.stage, prevStage: a.prev_stage, level: a.level })),
      developments: devs.list({ now: Date.now(), maxAgeH: 48 }).slice(0, 14).map((d) => devs.view(d)),
      markets: st.markets, sources: SRC.sourceStatus(), groups: GROUPS, policy: POLICY, kinds: KIND_LABEL,
      notes: NOTES,
    };
  }
  async function situation(id) {
    const v = st.views.get(id);
    if (!v) return null;
    const now = Date.now();
    const main = v.report.affectedMarkets.find((m) => m.how === 'direct' && m.polarity) || v.report.affectedMarkets.find((m) => m.how === 'direct') || null;
    let price = null;
    if (main) { try { const r = hub.rowById(main.id); if (r) price = { market: main.id, title: main.title, side: v.lean * (main.polarity || 1) >= 0 ? 'yes' : 'no', points: await historyOf({ ...r, id: main.id }, now) }; } catch (e) { errorsPush('situation history', e); } }
    return { ...v, assessments: store.assessmentsFor(id), predictions: store.predictionsFor(id).map((p) => ({ ...p, review: store.reviewFor(p.id) })), feedback: store.feedbackFor(id).map((f) => ({ id: f.id, at: f.at, tags: f.tags, text: f.text, hypothesis: f.hypothesis })), timeline: timelineFor(v, price), price, stages: STAGES, groups: GROUPS, notes: NOTES };
  }
  // The chronological record: public information, trading, price moves and DIINE's changing assessment.
  function timelineFor(v, price) {
    const ev = [];
    for (const d of v.report.publicInformation) ev.push({ t: d.at, seen: d.firstSeenAt, lane: d.kind === 'advisory' || d.kind === 'official' ? 'official' : 'news', title: d.title, url: d.url, source: d.source, tier: d.tier, repeats: d.repeats });
    for (const s of store.signalsFor(v.id)) if (s.grp === 'trading' || s.grp === 'market' || s.grp === 'attention') ev.push({ t: s.source_at || s.at, seen: s.at, lane: s.grp, title: s.text, strength: s.strength, kind: s.kind });
    for (const w of v.wallets) {
      const byHour = new Map();
      for (const f of w.fresh || []) { const h = Math.floor(f.t / H) * H; const e = byHour.get(h) || { n: 0, usd: 0 }; e.n++; e.usd += f.usd; byHour.set(h, e); }
      for (const [t, e] of byHour) ev.push({ t, lane: 'trading', title: `${e.n} new account${e.n === 1 ? '' : 's'} bought ${w.side} ($${Math.round(e.usd).toLocaleString('en-US')})`, kind: 'fresh', market: w.market });
    }
    for (const a of store.assessmentsFor(v.id)) ev.push({ t: a.at, lane: 'diine', title: `DIINE: ${STAGES.find((s) => s.id === a.stage).label} (level ${a.level})${a.prev_stage ? `, from ${STAGES.find((s) => s.id === a.prev_stage).label}` : ''}`, stage: a.stage, level: a.level });
    ev.sort((a, b) => a.t - b.t);
    return { events: ev.slice(-300), price };
  }
  function validation() {
    const m = st.metrics || metrics(store.predictions());
    return {
      status: status(), metrics: m, thresholds: VALIDATION,
      cases: store.latestCases().filter((c) => c.kind === 'casebook').map((c) => ({ id: c.case_id, at: c.at, version: c.version, ...pickCase(c.data) })),
      pending: CASES.filter((c) => (!CONFIG.cases || CONFIG.cases.includes(c.id)) && !store.latestCases().some((x) => x.case_id === c.id && x.version === RADAR_VERSION)).map((c) => ({ id: c.id, title: c.title, kind: c.kind, summary: c.summary, refs: c.refs })),
      sample: sampleSummary(), reviews: store.reviews(30), hypotheses: store.hypotheses(40), notes: NOTES,
    };
  }
  const pickCase = (d) => ({ title: d.case && d.case.title, kind: d.case && d.case.kind, caseSummary: d.case && d.case.summary, refs: d.case && d.case.refs, status: d.status, summary: d.summary, market: d.market, match: d.match, side: d.side, eventAt: d.eventAt, eventFrom: d.eventFrom, detection: d.detection, prices: d.prices, ils: d.ils, won: d.won, warnings: d.warnings, tradesRead: d.tradesRead, lookups: d.lookups, trajectory: (d.trajectory || []).map((p) => ({ t: p.t, level: p.level, stage: p.stage, price: p.price })) });
  function sources() {
    return { status: status(), sources: SRC.sourceStatus(), items: devs.list({ now: Date.now(), maxAgeH: 96 }).slice(0, 80).map((d) => devs.view(d)), advisories: Object.entries(st.advisory).filter(([, a]) => a.level >= 3).map(([k, a]) => ({ key: k, ...a })).sort((a, b) => b.level - a.level || (b.publishedAt || 0) - (a.publishedAt || 0)).slice(0, 40), rotation: COUNTRIES.filter((c) => c.id !== 'US')[st.rotation % (COUNTRIES.length - 1)].name };
  }

  // ---------------------------------------------------------------- Owner feedback → hypotheses
  // Tags map to hypotheses DIINE can test on later predictions. None changes anything by itself; a
  // supported hypothesis can be applied by the owner, and applying is recorded.
  const FEEDBACK = {
    'false-alarm': { label: 'False alarm', hyp: (v) => ({ text: `Situations about ${(FAMILIES[v.family] || '').toLowerCase()} led by ${(GROUPS[v.evidence[0] ? v.evidence[0].group : 'news'] || {}).label || 'this evidence'} are wrong more often than the rest.`, test: { field: 'first_group', value: v.evidence[0] ? v.evidence[0].group : 'news', expect: 'worse', minN: 20 }, action: { kind: 'discount-group', group: v.evidence[0] ? v.evidence[0].group : 'news', family: v.family } }) },
    herding: { label: 'Copycat trading after a public post', hyp: () => ({ text: 'New-account bursts (many accounts within two hours) follow public posts and add no information.', test: { field: 'kinds', value: 'cluster', expect: 'worse', minN: 20 }, action: { kind: 'ignore-indicator', indicator: 'cluster' } }) },
    'already-public': { label: 'It was already public', hyp: () => ({ text: 'Situations whose earliest evidence is news reports have no edge over the price.', test: { field: 'first_group', value: 'news', expect: 'worse', minN: 20 }, action: { kind: 'discount-group', group: 'news' } }) },
    'wrong-market': { label: 'A market is linked wrongly', hyp: null },
    missed: { label: 'DIINE missed something', hyp: null },
    'good-call': { label: 'Good call', hyp: null },
  };
  function feedback({ situation: sid = null, tags = [], text = '', market = null }, now = Date.now()) {
    const ok = tags.filter((t) => FEEDBACK[t]);
    const body = String(text || '').trim().slice(0, 2000);
    if (!ok.length && !body) return { ok: false, status: 400, error: 'Choose at least one option or write a comment.' };
    const v = sid ? st.views.get(sid) : null;
    if (sid && !v && !book.get(sid)) return { ok: false, status: 404, error: 'No situation with this id.' };
    const made = [];
    for (const t of ok) {
      const f = FEEDBACK[t];
      if (!f.hyp || !v) continue;
      const h = f.hyp(v);
      made.push(store.hypothesis({ source: `feedback:${t}`, text: h.text, test: h.test, action: h.action }, now));
    }
    // A wrong link is a data correction, not a model change: the market is unlinked at once (and recorded).
    if (ok.includes('wrong-market') && market && sid) { const s = book.get(sid); if (s) s.markets.delete(market); st.unlinked.add(market); }
    const id = store.feedback({ situation: sid, tags: ok, text: body || null, hypothesis: made[0] || null, data: { market, hypotheses: made } }, now);
    return { ok: true, id, hypotheses: made.map((h) => store.hypothesisGet(h)), text: made.length ? `Recorded. DIINE turned it into ${made.length} hypothesis${made.length === 1 ? '' : 'es'}, tested only on predictions made from now on; nothing changes unless one is supported and you apply it.` : 'Recorded in DIINE’s permanent record.' };
  }
  function applyHypothesis(id, now = Date.now()) {
    const h = store.hypothesisGet(id);
    if (!h) return { ok: false, status: 404, error: 'No hypothesis with this id.' };
    if (h.status !== 'supported') return { ok: false, status: 409, error: `Only a supported hypothesis can be applied (this one is ${h.status}).` };
    if (!store.applyHypothesis(id, now)) return { ok: false, status: 409, error: 'Already applied.' };
    return { ok: true, hypothesis: store.hypothesisGet(id), text: 'Applied and recorded. The change takes effect from the next cycle.' };
  }

  return {
    CONFIG, start, cycle, state: st, store, devs, book, status, overview, situation, validation, sources, feedback, applyHypothesis,
    attachDb: (db) => { try { store.attach(db); } catch (e) { errorsPush('attach db', e); } },
    health: () => ({ status: status(), sources: SRC.sourceStatus(), markets: st.markets, replay: { running: st.replay.running, last: st.replay.last } }),
    feedbackTags: Object.fromEntries(Object.entries(FEEDBACK).map(([k, v]) => [k, v.label])),
  };
}

export const NOTES = [
  'The Radar level (0–100) measures how much independent evidence points the same way. It is not a probability that anything will happen.',
  'Unusual trading is not proof of insider trading. Speculation, copying a public post, hedging, manipulation of thin markets and coincidence produce the same patterns; each report lists them.',
  'DIINE shows wallet addresses only and never links a wallet to a person.',
  'War and military-action contracts are signal-only: U.S. law (the DEATH BETS Act, December 2026) bars them on CFTC-registered platforms, and DIINE never proposes trading them. Opportunities are looked for in markets the situation would move indirectly.',
  'No stage is a trading recommendation. Qualified opportunity requires a method validated in DIINE’s forward test, an executable price after fees and slippage, and a market the owner may trade; until the forward test validates a method, nothing reaches it.',
  'Historical cases were chosen because they are famous (hindsight): their replays illustrate what the detector would have seen and never count toward validation.',
];
