// DIINE research engine: finds a few opportunities worth acting on, or says plainly that there are none.
//
// Every cycle (five minutes by default):
//   1. News intelligence: official feeds (Federal Reserve, BLS, SEC when configured) and the news DIINE's
//      scanner already fetched (GDELT), deduplicated, tiered, linked to markets, with official facts parsed.
//   2. Independent engines produce probability estimates for specific markets: strike-ladder curves and
//      the crypto price model (Kalshi), venue calibration, the other venue's price on verified pairs, and
//      official facts that decide a market. Unusual positioning (DIINE's findings) adds directional
//      signals. Each engine's validation status decides whether it may move the published probability.
//   3. Candidates are scored (score.mjs), qualified against fixed gates (qualify.mjs) and argued against
//      (adversary.mjs). Top Opportunities pass everything; Developing Opportunities clear the edge and
//      cost tests but miss gates such as validation or independent confirmation; the rest are rejected,
//      with reasons, and kept for inspection.
//   4. Every Top and Developing recommendation is written to the ledger, followed up and graded.
//   5. Background jobs, within a small request budget: the replay of settled strike ladders (validation
//      data for the ladder and crypto engines), the grading of forward estimates, and the release-latency
//      study.
import fs from 'node:fs';
import path from 'node:path';
import * as S from './sources.mjs';
import { createNewsBook, reactionOf, tierOf, hostOf } from './newsintel.mjs';
import { parseFomcStatement, blsValues, fomcImplication, blsImplication, monthName } from './facts.mjs';
import { buildLadder, monotoneArbs, looEstimates, replayRows } from './ladder.mjs';
import { pairOf, marketEstimate } from './crypto.mjs';
import { analyzeRules } from './resolution.mjs';
import { executionQuality } from './execution.mjs';
import { scoreCandidate, convictionOf, FAMILY_LABEL, TRUSTED } from './score.mjs';
import { qualify, GATES, developingOk } from './qualify.mjs';
import { review } from './adversary.mjs';
import { createLedger, performance, suspensions } from './ledger.mjs';
import { evaluateEngine, evaluateForward, VAL } from './validation.mjs';
import { episodeOf, aggregate, verdictOf } from './latency.mjs';
import { round } from './math.mjs';
import { leagueOf, seriesOf } from '../sports/contracts.mjs';
import { levelsToBuy, feeFor, basketDepth, pairPolarity } from '../diine/opportunity.mjs';

export const RESEARCH_VERSION = '1.0.0';
const env = process.env;
const int = (v, d, lo, hi) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const H = 3600e3;
const DAY = 24 * H;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const ENGINES = {
  'ladder-curve': { family: 'cross-market', label: 'Strike-ladder curve', method: 'Each strike of a Kalshi threshold ladder estimated from its neighbours only (probit line through up to two strikes each side).', validation: 'Replay of settled ladders at 1, 4 and 12 hours before close, plus forward test.' },
  'crypto-model': { family: 'fundamental', label: 'Crypto price model', method: 'Student-t (ν = 5) random walk in log price, hourly EWMA volatility (λ = 0.97), Coinbase spot; for Kalshi crypto threshold markets.', validation: 'Replay of settled Kalshi crypto ladders with Coinbase prices known at the time, plus forward test.' },
  calibration: { family: 'statistical', label: 'Venue calibration', method: 'Bayesian logistic recalibration of the venue’s price by time to close (DIINE 0.3).', validation: 'Time-ordered five-fold test on resolved markets with a one-day embargo.' },
  'cross-venue': { family: 'cross-market', label: 'Other venue on a verified pair', method: 'The other venue’s price for the same question, on reviewer-verified pairs whose prices don’t look like opposite outcomes.', validation: 'Forward test only: estimates logged live and graded at resolution.' },
  'official-facts': { family: 'information', label: 'Official facts', method: 'FOMC decisions and BLS figures read from the primary source and matched to markets whose wording names the same measure, period and threshold.', validation: 'Structural: no statistical model. Correctness depends on the wording match, which is shown, and on the venue resolving as its rules say.' },
  'smart-money': { family: 'smart-money', label: 'Unusual positioning', method: 'DIINE’s anomaly findings (model 0.3): large, early, concentrated positions not explained by public news.', validation: 'Finding outcomes against the price when flagged (edge per contract), with a 95% interval.' },
  'ladder-arb': { family: 'cross-market', label: 'Ladder no-arbitrage', method: 'Buying Yes on a lower strike and No on a higher one when that costs less than $1 after fees, within one underlying (sports events excluded).', validation: 'Structural: a guaranteed payoff within one event, confirmed on live order books.' },
  'sports-model': { family: 'statistical', label: 'Sports engine', method: 'Sport-specific models on interpreted contracts (one coherent outcome distribution per game, Elo from settled results, sportsbook consensus), behind deterministic consistency checks and the ten-question sanity checker. The only engine allowed on sports markets.', validation: 'Shadow predictions frozen when made and graded at settlement, per league and market type; validated only when the Brier score beats the market price out of sample (90% interval below zero, at least 200 predictions on 100 games).' },
};
// Sports markets: the general-purpose engines (strike ladder, venue calibration, cross-venue pairs) know
// nothing about teams, spreads or overtime, so they never see them. The sports engine handles them.
const isSportsEvent = (series, category) => !!(leagueOf(series) || (category && /^sports$/i.test(category)));
const isSportsRowR = (row) => !!(row && isSportsEvent(row.venue === 'kalshi' ? seriesOf(row.event) : '', row.category));
const sportsId = (id) => /^kalshi:/.test(id || '') && !!leagueOf(seriesOf(String(id).slice(7)));

export function createResearch({ venues, hub, diine, sports = null, log = console.log, file = null, enabled = env.DIINE_RESEARCH !== 'false' }) {
  const CONFIG = {
    enabled, file: env.DIINE_RESEARCH_FILE || file,
    intervalS: int(env.DIINE_RESEARCH_SECONDS, 300, 60, 3600), firstDelayMs: int(env.DIINE_RESEARCH_DELAY_S, 240, 0, 3600) * 1000,
    laddersPerCycle: int(env.DIINE_RESEARCH_LADDERS, 8, 0, 40), booksPerCycle: int(env.DIINE_RESEARCH_BOOKS, 12, 0, 60),
    resolutionsPerCycle: int(env.DIINE_RESEARCH_RESOLUTIONS, 12, 0, 100), replayEventsPerCycle: int(env.DIINE_RESEARCH_REPLAY, 3, 0, 20),
    latencyPerCycle: int(env.DIINE_RESEARCH_LATENCY, 2, 0, 10), replayDays: int(env.DIINE_RESEARCH_REPLAY_DAYS, 30, 3, 120),
  };
  const st = {
    cycle: 0, running: false, lastRunAt: null, lastRunMs: null, nextRunAt: null, errors: [],
    ledger: createLedger({ modelVersion: RESEARCH_VERSION }), news: createNewsBook(),
    facts: [], factUrls: new Set(), blsDone: new Set(),
    current: { top: [], developing: [], rejected: [], examined: 0, at: null, arbitrage: [] },
    recViews: new Map(), // ledger id -> latest full view
    shadow: [], // forward-test rows
    replay: { ladder: [], crypto: [], events: new Set(), series: {}, queue: [] },
    latency: { episodes: [], processed: new Set() },
    resolved: new Map(), // market id -> { outcome, at }
    tape: new Map(), // market id -> [{t, mid}]
    validation: {}, // engine -> report
    ladderCursor: 0, ruleCache: new Map(), calendar: [], suspended: new Set(), suspensions: [],
  };
  const V = venues;
  let hooks = null; // DIINE Lab (learning system): championPolicy, onEvaluated, onCycle
  const errorsPush = (where, err) => { st.errors.push({ at: Date.now(), where, message: String((err && err.message) || err).slice(0, 200) }); if (st.errors.length > 40) st.errors.splice(0, st.errors.length - 40); };

  // ---------------------------------------------------------------- Persistence
  function load() {
    if (!CONFIG.file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(CONFIG.file, 'utf8'));
      st.ledger.load(raw.ledger); st.news.load(raw.news);
      st.facts = raw.facts || []; for (const f of st.facts) if (f.url) st.factUrls.add(f.url);
      st.blsDone = new Set(raw.blsDone || []);
      st.shadow = raw.shadow || [];
      st.replay.ladder = raw.replay?.ladder || []; st.replay.crypto = raw.replay?.crypto || []; st.replay.events = new Set(raw.replay?.events || []); st.replay.series = raw.replay?.series || {};
      st.latency.episodes = raw.latency?.episodes || []; st.latency.processed = new Set(raw.latency?.processed || []);
      for (const [k, v] of raw.resolved || []) st.resolved.set(k, v);
      // Sports rows in the general engines' validation data came from treating spread events as strike
      // ladders (two teams' strikes mixed into one curve). They are dropped, and those engines' records are
      // recomputed without them.
      const before = { ladder: st.replay.ladder.length, shadow: st.shadow.length };
      st.replay.ladder = st.replay.ladder.filter((r) => !sportsId(r.event) && !sportsId(r.market));
      st.shadow = st.shadow.filter((r) => !(sportsId(r.market) || (r.category && /^sports$/i.test(r.category))));
      const dropped = { ladder: before.ladder - st.replay.ladder.length, shadow: before.shadow - st.shadow.length };
      if (dropped.ladder || dropped.shadow) log(`[research] dropped sports rows from general-engine validation data: ${dropped.ladder} replay rows, ${dropped.shadow} forward estimates`);
      st.sportsDropped = dropped;
      log(`[research] loaded ${st.ledger.recs.size} recommendations, ${st.news.stories.size} stories, ${st.facts.length} facts, ${st.shadow.length} forward estimates, ${st.replay.ladder.length}/${st.replay.crypto.length} replay rows, ${st.latency.episodes.length} latency episodes`);
    } catch (err) { if (err.code !== 'ENOENT') log(`[research] could not read ${CONFIG.file}: ${err.message}`); }
  }
  async function save() {
    if (!CONFIG.file) return;
    const data = {
      savedAt: Date.now(), version: RESEARCH_VERSION, ledger: st.ledger.toJSON(), news: st.news.toJSON(), facts: st.facts.slice(-200), blsDone: [...st.blsDone].slice(-200),
      shadow: st.shadow.slice(-20000),
      replay: { ladder: st.replay.ladder.slice(-15000), crypto: st.replay.crypto.slice(-15000), events: [...st.replay.events].slice(-6000), series: st.replay.series },
      latency: { episodes: st.latency.episodes.slice(-3000), processed: [...st.latency.processed].slice(-3000) },
      resolved: [...st.resolved.entries()].slice(-8000),
    };
    try {
      await fs.promises.mkdir(path.dirname(CONFIG.file), { recursive: true });
      await fs.promises.writeFile(`${CONFIG.file}.tmp`, JSON.stringify(data));
      await fs.promises.rename(`${CONFIG.file}.tmp`, CONFIG.file);
    } catch (err) { errorsPush('save', err); }
  }

  // ---------------------------------------------------------------- Helpers
  const kalshi = () => (V.kalshi && V.kalshi.enabled ? V.kalshi.mod : null);
  const poly = () => (V.polymarket && V.polymarket.enabled ? V.polymarket.mod : null);
  const rowOf = (id) => hub.rowById(id);
  function allRows(filter) {
    const out = [];
    for (const v of hub.enabledVenues()) {
      const s = hub.snapshotOf(v);
      for (const m of s.markets.values()) {
        const e = s.events.get(m.event);
        const title = e ? e.title : m.event;
        if (filter && !filter(`${title} · ${m.label}`)) continue;
        out.push(hub.rowOf(v, m, s, e));
      }
    }
    return out;
  }
  const marketUrl = (venue, ticker, event) => (venue === 'kalshi' ? `https://kalshi.com/markets/${String(event || ticker).split('-')[0].toLowerCase()}` : 'https://polymarket.com');
  function tapeNote(id, mid, t = Date.now()) {
    if (mid == null) return;
    let l = st.tape.get(id);
    if (!l) { l = []; st.tape.set(id, l); if (st.tape.size > 400) st.tape.delete(st.tape.keys().next().value); }
    if (!l.length || t - l[l.length - 1].t > 4 * 60e3) l.push({ t, mid });
    if (l.length > 120) l.splice(0, l.length - 120);
  }
  async function fee(venue, ticker) {
    try { return await V[venue].mod.feeInfo(ticker); } catch { return venue === 'kalshi' ? { type: 'quadratic', multiplier: 1, estimated: true } : { rate: 0.05, exponent: 1, enabled: true, estimated: true }; }
  }

  // ---------------------------------------------------------------- 1. News intelligence
  async function collectNews(now) {
    const fed = await S.fedPress().catch((err) => { errorsPush('fed', err); return []; });
    for (const it of fed) {
      const links = [];
      const story = st.news.add({ ...it, domain: 'federalreserve.gov', kind: it.kind === 'monetary-policy' ? 'official' : 'official', links }, now);
      if (story && /FOMC statement/i.test(it.title) && it.url && !st.factUrls.has(it.url) && now - (it.publishedAt || 0) < 21 * DAY) {
        st.factUrls.add(it.url);
        try {
          const html = await fetchText(it.url);
          const fact = parseFomcStatement(html, { url: it.url, publishedAt: it.publishedAt });
          if (fact) { fact.id = `fomc:${it.publishedAt}`; fact.title = it.title; fact.text = `FOMC ${fact.action === 'hold' ? `held the target range at ${fact.lower}–${fact.upper}%` : `${fact.action === 'cut' ? 'cut' : 'raised'} by ${fact.bps} bp to ${fact.lower}–${fact.upper}%`}`; st.facts.push(fact); story.fact = fact; }
        } catch (err) { errorsPush('fomc statement', err); st.factUrls.delete(it.url); }
      }
    }
    const sec = await S.secCurrent8K().catch((err) => { errorsPush('sec', err); return []; });
    for (const it of sec) st.news.add({ ...it, domain: 'sec.gov' }, now);
    // BLS: once a CPI or jobs release has happened, read the figures (one v1 query for all series).
    const cal = await S.blsCalendar().catch((err) => { errorsPush('bls calendar', err); return []; });
    st.calendar = cal.filter((e) => e.at > now - 2 * DAY && e.at < now + 45 * DAY).slice(0, 40);
    for (const e of cal.filter((x) => x.at <= now - 10 * 60e3 && x.at > now - 4 * DAY && (x.key === 'cpi' || x.key === 'jobs'))) {
      const key = `${e.key}:${e.at}`;
      if (st.blsDone.has(key)) continue;
      try {
        const ids = [S.BLS_SERIES.cpi, S.BLS_SERIES_NSA.cpiNsa, S.BLS_SERIES.coreCpi, S.BLS_SERIES.unemployment, S.BLS_SERIES.payrolls];
        const data = await S.blsMulti(ids);
        const ref = refPeriod(e);
        const values = blsValues({ cpi: data[ids[0]], cpiNsa: data[ids[1]], core: data[ids[2]], unemployment: data[ids[3]], payrolls: data[ids[4]] }, ref);
        const wanted = e.key === 'cpi' ? ['cpiMoM', 'cpiYoY', 'coreMoM'] : ['unemployment', 'payrolls'];
        if (wanted.every((k) => values[k] == null)) continue; // not published in the API yet; try next cycle
        const fact = { id: `bls:${key}`, kind: 'bls', release: e.key, title: e.title, publishedAt: e.at, year: ref.year, month: ref.month, values: Object.fromEntries(wanted.map((k) => [k, values[k]])), url: e.key === 'cpi' ? 'https://www.bls.gov/cpi/' : 'https://www.bls.gov/ces/', source: 'bls.gov' };
        fact.text = e.key === 'cpi' ? `${monthName(ref.month)} ${ref.year} CPI: ${fmtPct(values.cpiMoM)} m/m, ${fmtPct(values.cpiYoY)} y/y; core ${fmtPct(values.coreMoM)} m/m` : `${monthName(ref.month)} ${ref.year} jobs: payrolls ${values.payrolls == null ? '—' : `${values.payrolls > 0 ? '+' : ''}${values.payrolls}K`}, unemployment ${values.unemployment ?? '—'}%`;
        st.facts.push(fact);
        st.blsDone.add(key);
        st.news.add({ title: `${e.title}: ${fact.text}`, url: fact.url, domain: 'bls.gov', sourceLabel: 'Bureau of Labor Statistics', tier: 1, kind: 'release', publishedAt: e.at, fact }, now);
      } catch (err) { errorsPush('bls data', err); break; }
    }
    st.facts = st.facts.filter((f) => now - f.publishedAt < 60 * DAY);
  }
  async function fetchText(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const u = env.DIINE_FED_BASE ? url.replace('https://www.federalreserve.gov', env.DIINE_FED_BASE) : url;
      const res = await fetch(u, { headers: { 'user-agent': 'Banthom-DIINE/1.0', accept: 'text/html' }, signal: ctrl.signal });
      if (!res.ok) throw new Error(`${res.status}`);
      return await res.text();
    } finally { clearTimeout(timer); }
  }
  const fmtPct = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(1)}%`);
  function refPeriod(e) {
    const m = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})\b/.exec(`${e.title} ${e.description || ''}`);
    const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
    if (m && months.includes(m[1].toLowerCase())) return { year: +m[2], month: months.indexOf(m[1].toLowerCase()) + 1 };
    const d = new Date(e.at);
    const y = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric' }).format(d));
    const mo = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'numeric' }).format(d));
    return mo === 1 ? { year: y - 1, month: 12 } : { year: y, month: mo - 1 };
  }
  // Articles DIINE's scanner already fetched for a market (GDELT), linked to that market.
  function onAnalysis(an) {
    const cov = an && an.result && an.result.news;
    if (!cov || cov.error || !cov.articles || !an.row) return;
    const now = Date.now();
    for (const a of cov.articles.slice(-8)) {
      if (now - a.t > 72 * H) continue;
      st.news.add({ title: a.title, url: a.url, domain: a.domain, tier: tierOf(a.domain), publishedAt: a.t, kind: 'article', links: [{ marketId: an.row.id, label: an.row.label, eventTitle: an.row.eventTitle, how: 'keywords', terms: cov.terms }] }, now);
    }
  }
  // Official facts → the open markets whose wording they decide, and the market's reaction so far.
  function factLinks(now) {
    const recent = st.facts.filter((f) => now - f.publishedAt < 10 * DAY);
    if (!recent.length) return [];
    const rows = allRows((t) => /\b(fed|fomc|federal reserve|federal funds|interest rate|cpi|inflation|consumer price|unemployment|payroll|nonfarm|jobs)\b/i.test(t));
    const out = [];
    for (const f of recent) {
      for (const r of rows) {
        let implied = null; let detail = null;
        if (f.kind === 'fomc') implied = fomcImplication(f, r);
        else if (f.kind === 'bls') { const x = blsImplication(f, r); if (x) { implied = x.implied; detail = x; } }
        if (!implied) continue;
        out.push({ fact: f, row: r, implied, detail });
        const story = [...st.news.stories.values()].find((s) => s.fact && s.fact.id === f.id);
        if (story) st.news.link(story, { marketId: r.id, label: r.label, eventTitle: r.eventTitle, how: 'official fact', implied });
      }
    }
    return out;
  }
  async function reactionsFor(storyViews, now, budget) {
    let used = 0;
    for (const sv of storyViews) {
      for (const l of sv.links) {
        const row = rowOf(l.marketId);
        if (!row) continue;
        tapeNote(row.id, row.mid, now);
        let pts = st.tape.get(row.id) || [];
        if ((!pts.length || pts[0].t > sv.originalAt - 30 * 60e3) && used < budget && now - sv.originalAt < 6 * DAY) {
          used++;
          try {
            const h = await V[row.venue].mod.history(row.ticker, '1W', { research: true });
            pts = [...(h.points || []).map((p) => ({ t: p.t, mid: p.mid ?? (p.bid != null && p.ask != null ? (p.bid + p.ask) / 2 : p.last) })).filter((p) => p.mid != null), ...pts].sort((a, b) => a.t - b.t);
            st.tape.set(row.id, pts.slice(-200));
          } catch (err) { errorsPush(`history ${row.id}`, err); }
        }
        l.reaction = reactionOf(pts, sv.originalAt, { now, implied: l.implied || null, midNow: row.mid });
        const story = st.news.stories.get(sv.id);
        if (story && story.links.get(l.marketId)) story.links.get(l.marketId).reaction = l.reaction;
      }
    }
  }

  // ---------------------------------------------------------------- 2. Engines
  const engineStatus = (name) => {
    if (name === 'official-facts' || name === 'ladder-arb') return { status: 'structural', publishWeight: 1, weightRange: [1, 1] };
    const v = st.validation[name];
    if (!v) return { status: 'experimental', publishWeight: 0, weightRange: null };
    return { status: v.suspended ? 'suspended' : v.status, publishWeight: v.suspended ? 0 : v.publishWeight, weightRange: v.weightRange, validation: v.summary };
  };
  function estimate(name, q, lo, hi, extra = {}) {
    const es = engineStatus(name);
    return { engine: name, family: ENGINES[name].family, label: ENGINES[name].label, q, lo: lo ?? q, hi: hi ?? q, ...es, ...extra };
  }
  function logShadow(name, row, q, now, p = null) {
    if (!row || row.mid == null || q == null || !row.closes) return;
    const key = `${name}|${row.id}`;
    if (!st.shadowLast) { st.shadowLast = new Map(); for (const r of st.shadow) st.shadowLast.set(`${r.engine}|${r.market}`, r.t); }
    const last = st.shadowLast.get(key);
    if (last && now - last < 6 * H) return;
    st.shadowLast.set(key, now);
    if (st.shadowLast.size > 40000) st.shadowLast.delete(st.shadowLast.keys().next().value);
    st.shadow.push({ engine: name, market: row.id, venue: row.venue, ticker: row.ticker, event: `${row.venue}:${row.event}`, category: row.category, closes: row.closes, t: now, pm: row.mid / 100, q, p, bid: row.bid, ask: row.ask });
    if (st.shadow.length > 21000) st.shadow.splice(0, st.shadow.length - 20000);
  }

  async function ladderPass(now, est, arbs) {
    const k = kalshi();
    if (!k || !k.ladderCandidates) return;
    const list = k.ladderCandidates({ minMarkets: 4, limit: 40 }).filter((l) => (!l.exclusive || pairOf(l.series)) && !isSportsEvent(l.series, l.category));
    if (!list.length) return;
    const crypto = list.filter((l) => pairOf(l.series)).slice(0, 3);
    const rest = list.filter((l) => !pairOf(l.series));
    const picks = [...crypto];
    for (let i = 0; i < rest.length && picks.length < CONFIG.laddersPerCycle; i++) picks.push(rest[(st.ladderCursor + i) % rest.length]);
    st.ladderCursor = (st.ladderCursor + Math.max(1, CONFIG.laddersPerCycle - crypto.length)) % Math.max(1, rest.length);
    const candleCache = new Map();
    for (const l of picks) {
      let ms;
      try { ms = await k.eventMarketsDetail(l.event); } catch (err) { errorsPush(`ladder ${l.event}`, err); continue; }
      const ladder = buildLadder(ms);
      const rules = new Map(ms.map((m) => [`kalshi:${m.ticker}`, m]));
      const evSnap = hub.snapshotOf('kalshi').events.get(l.event);
      const evSources = (evSnap && evSnap.sources) || [];
      for (const [id, m] of rules) st.ruleCache.set(id, { venue: 'kalshi', rulesPrimary: m.rulesPrimary, rulesSecondary: m.rulesSecondary, canCloseEarly: m.canCloseEarly, earlyCloseCondition: m.earlyCloseCondition, status: m.status, sources: evSources, at: now });
      if (ladder.ok) {
        const f = await fee('kalshi', ms[0].ticker);
        for (const a of monotoneArbs(ladder, { multiplier: f.multiplier ?? 1 })) arbs.push({ ...a, eventTitle: l.title, category: hub.categoryOf ? hub.categoryOf({ category: l.category }) : l.category, fee: f });
        for (const e of looEstimates(ladder)) {
          const row = rowOf(`kalshi:${e.ticker}`);
          if (!row) continue;
          const x = estimate('ladder-curve', e.q, e.lo, e.hi, { text: `Neighbouring strikes imply ${round(e.q * 100, 1)}% (${e.neighbours.map((n) => `${fmtK(n.k)}: ${n.mid}¢`).join(', ')}).`, detail: e, invalidation: [`Neighbouring strikes reprice toward ${round(row.mid, 0)}¢, which would remove the curve's disagreement.`] });
          add(est, row.id, x);
          logShadow('ladder-curve', row, e.q, now, null);
        }
      }
      const pc = pairOf(l.series);
      if (pc) {
        let candles = candleCache.get(pc.pair);
        if (!candles) {
          try { candles = await S.coinbaseCandles(pc.pair, { granularity: 3600, startMs: now - 8 * DAY, endMs: now }); const recent = await S.coinbaseCandles(pc.pair, { granularity: 60, startMs: now - 20 * 60e3, endMs: now }); candles = [...candles, ...recent.slice(-1)].sort((a, b) => a.t - b.t); candleCache.set(pc.pair, candles); } catch (err) { errorsPush(`coinbase ${pc.pair}`, err); candles = []; }
        }
        for (const m of ms) {
          const row = rowOf(`kalshi:${m.ticker}`);
          if (!row || row.mid == null) continue;
          const e = marketEstimate(m, candles, now);
          if (!e) continue;
          const be = breakEven(m, candles, now, row, e);
          add(est, row.id, estimate('crypto-model', e.q, e.lo, e.hi, { text: `${pc.name} ${e.side} ${fmtK(e.strike)} at ${new Date(m.closes).toISOString().slice(11, 16)} UTC: ${round(e.q * 100, 1)}% from spot $${fmtK(e.spot)} (Coinbase) and ${round(e.annualVol * 100, 0)}% annualized volatility, ${e.hours} h to settlement.`, detail: { ...e, pair: pc.pair }, invalidation: be ? [be] : [], sources: [{ label: `Coinbase ${pc.pair} candles`, url: 'https://docs.cdp.coinbase.com/exchange/reference/exchangerestapi_getproductcandles', at: now }] }));
          logShadow('crypto-model', row, e.q, now, null);
        }
      }
    }
  }
  function breakEven(m, candles, now, row, e) {
    // The spot at which the model's probability equals the market's: where the thesis stops holding.
    const target = row.mid / 100;
    let lo = e.spot * 0.8; let hi = e.spot * 1.2;
    const f = (sp) => { const c = candles.map((x) => ({ ...x })); c[c.length - 1] = { ...c[c.length - 1], close: sp, t: now }; const r = marketEstimate(m, c, now); return r ? r.q : null; };
    const flo = f(lo); const fhi = f(hi);
    if (flo == null || fhi == null || (flo - target) * (fhi - target) > 0) return null;
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; const v = f(mid); if ((v - target) * (flo - target) > 0) lo = mid; else hi = mid; }
    return `The price model reaches the market's ${round(row.mid, 0)}% if spot moves to about $${fmtK((lo + hi) / 2)} (now $${fmtK(e.spot)}).`;
  }
  const fmtK = (k) => (k == null ? '—' : Math.abs(k) >= 100 ? Math.round(k).toLocaleString('en-US') : String(round(k, 4)));
  const add = (est, id, x) => { if (!est.has(id)) est.set(id, []); const l = est.get(id); if (!l.some((y) => y.engine === x.engine)) l.push(x); };

  function crossVenuePass(now, est) {
    let res;
    try { res = hub.matchesList(new URLSearchParams('status=verified&limit=300')); } catch { return; }
    for (const pr of res.pairs || []) {
      if (!pr.k || !pr.p || pr.k.mid == null || pr.p.mid == null) continue;
      if (isSportsRowR(pr.k) || isSportsRowR(pr.p)) continue;
      const pol = pairPolarity({ k: pr.k, p: pr.p });
      if (pol.suspect) continue;
      for (const [a, b, other] of [[pr.k, pr.p, 'Polymarket'], [pr.p, pr.k, 'Kalshi']]) {
        add(est, a.id, estimate('cross-venue', round(b.mid / 100, 4), round(Math.max(0, (b.bid ?? b.mid - 2) / 100), 4), round(Math.min(1, (b.ask ?? b.mid + 2) / 100), 4), { text: `${other} prices the same question at ${round(b.mid, 1)}¢ (bid ${b.bid ?? '—'}, ask ${b.ask ?? '—'}).`, detail: { other: b.id, otherMid: b.mid, otherVenueLabel: other }, invalidation: [`${other}'s price converges to this market's.`] }));
        logShadow('cross-venue', a, round(b.mid / 100, 4), now, null);
      }
    }
  }
  function calibrationEstimate(row) {
    if (isSportsRowR(row)) return null;
    const f = diine.fairOfRow(row.venue, row);
    if (!f || f.outOfDomain || f.q == null) return null;
    const gate = diine.calibrationGate(row.venue);
    const status = gate && gate.fairValue ? 'validated' : 'experimental';
    return { engine: 'calibration', family: 'statistical', label: ENGINES.calibration.label, q: f.q / 100, lo: f.lo / 100, hi: f.hi / 100, status, publishWeight: status === 'validated' ? 1 : 0, weightRange: [0.6, 1], validation: gate && gate.oos ? { markets: gate.oos.markets, events: gate.oos.events, logLossDiff: gate.oos.logLoss.diff, lo: gate.oos.logLoss.lo, hi: gate.oos.logLoss.hi } : null, text: `Calibrated ${row.venue === 'kalshi' ? 'Kalshi' : 'Polymarket'} price at this time to close: ${f.q}% (90% ${f.lo}–${f.hi}%).` };
  }
  function smartMoneySignals(now) {
    const out = new Map();
    let f;
    try { f = diine.findings(new URLSearchParams()); } catch { return out; }
    const val = (() => { try { return diine.validation().current.all; } catch { return null; } })();
    const validated = !!(val && val.edge && val.edge.n >= 40 && val.edge.lo > 0);
    for (const x of f.suspicious || []) {
      if (!x.direction || now - (x.detectedAt || x.scannedAt) > 2 * DAY) continue;
      const caveats = ((x.card && x.card.checks) || []).filter((c) => c.available && (c.strength || 0) >= 0.5).map((c) => c.text).slice(0, 3);
      out.set(x.id, { family: 'smart-money', engine: 'smart-money', direction: x.direction, strength: (x.dims && x.dims.priority) / 100, validated, at: x.detectedAt || x.scannedAt, text: x.headline || (x.card && x.card.summary) || 'Unusual positioning', caveats, findingId: x.id, explained: x.pattern === 'explained' ? 'DIINE set this activity aside as explained by public information.' : null });
    }
    return out;
  }

  // ---------------------------------------------------------------- 3. Candidates
  async function rulesFor(row) {
    const c = st.ruleCache.get(row.id);
    if (c && Date.now() - c.at < 6 * H) return c;
    try {
      const d = await V[row.venue].mod.marketDetail(row.ticker, row.venue === 'kalshi' ? { research: true } : undefined);
      const m = d.market;
      const v = row.venue === 'kalshi'
        ? { venue: 'kalshi', rulesPrimary: m.rulesPrimary, rulesSecondary: m.rulesSecondary, canCloseEarly: m.canCloseEarly, earlyCloseCondition: m.earlyCloseCondition, status: m.status, sources: d.event && d.event.sources, at: Date.now() }
        : { venue: 'polymarket', description: m.rules, resolutionSource: m.resolutionSource ? m.resolutionSource.url || m.resolutionSource.name : '', status: m.status, at: Date.now() };
      st.ruleCache.set(row.id, v);
      if (st.ruleCache.size > 600) st.ruleCache.delete(st.ruleCache.keys().next().value);
      return v;
    } catch (err) { errorsPush(`rules ${row.id}`, err); return null; }
  }

  async function buildCandidate(row, side, origin, estimates, signals, now, factInfo) {
    const errors = [];
    const missing = [];
    const book = await V[row.venue].mod.orderbook(row.ticker, { research: true, depth: 30 }).catch((err) => { errors.push(`Order book: ${err.message}`); return null; });
    const f = await fee(row.venue, row.ticker);
    const execution = book ? executionQuality(book, side, { venue: row.venue, fee: f, stakeUsd: GATES.stakeUsd, now: Math.max(Date.now(), book.observedAt || 0) }) : { ok: false, grade: 'F', reason: 'Order book unavailable.' };
    const rules = await rulesFor(row);
    const resolution = rules ? analyzeRules(rules) : null;
    if (!rules) missing.push('Resolution rules could not be read.');
    let effectivelySettled = null;
    if (row.venue === 'polymarket' && poly() && poly().marketMeta) {
      try { const meta = await poly().marketMeta(row.ticker); if (meta.resolving) effectivelySettled = `Resolution is under way (${meta.resolving}).`; else if (meta.halted) effectivelySettled = 'Trading is paused.'; } catch { /* rules check covers it */ }
    }
    if (rules && rules.status && !['active', 'open'].includes(rules.status)) effectivelySettled = `Market status is ${rules.status}.`;
    const pair = estimates.find((e) => e.engine === 'cross-venue');
    if (!estimates.some((e) => e.engine === 'calibration')) missing.push('No calibrated fair value (outside the calibration’s domain or the venue model is off).');
    if (!pair) missing.push('No verified pair on the other venue.');
    const story = st.news.forMarket(row.id, now).slice(0, 6);
    const names = (diine.scannedOf && diine.scannedOf(row.id) && diine.scannedOf(row.id).names) || null;
    return {
      id: `${row.id}|${side}`, origin, side, now, factInfo,
      market: { ...row, url: marketUrl(row.venue, row.ticker, row.event), status: rules && rules.status, names },
      estimates, signals, news: story.map((s) => ({ ...s, reaction: (s.links.find((l) => l.marketId === row.id) || {}).reaction || null })),
      execution, fee: f, resolution, effectivelySettled,
      pair: pair ? { otherVenueLabel: pair.detail.otherVenueLabel, otherMid: pair.detail.otherMid, otherId: pair.detail.other } : null,
      efficiency: diine.efficiency ? diine.efficiency(row.venue, row.category) : null,
      dataQuality: { errors, stale: row.observedAt && now - row.observedAt > 15 * 60e3 ? `Quote snapshot ${Math.round((now - row.observedAt) / 60e3)} minutes old` : null },
      invalidation: [...new Set(estimates.flatMap((e) => e.invalidation || []))].slice(0, 4),
      missing,
    };
  }
  function sideFor(row, list) {
    // The side the strongest estimate favours at the current quotes (Yes when its estimate is above the ask).
    let best = null;
    for (const e of list) {
      const eY = row.ask != null ? e.q * 100 - row.ask : -Infinity;
      const eN = row.bid != null ? (1 - e.q) * 100 - (100 - row.bid) : -Infinity;
      const s = eY >= eN ? { side: 'yes', edge: eY, e } : { side: 'no', edge: eN, e };
      if (!best || s.edge > best.edge) best = s;
    }
    return best;
  }

  // One or two sentences: the claim, and which independent lines of evidence carry it. The detail of each
  // line is listed separately under supporting evidence.
  function thesisOf(c, s) {
    const sideName = c.side === 'yes' ? 'Yes' : 'No';
    const p = s.probability.moved ? s.probability.p : s.experimental ? s.experimental.q : null;
    const cost = s.ev ? s.ev.costCents : c.side === 'yes' ? c.market.ask : 100 - c.market.bid;
    const head = p == null ? `${sideName} looks mispriced at ${round(cost, 1)}¢.` : `${s.probability.moved ? 'DIINE' : 'An experimental estimate'} puts ${sideName} at ${round(100 * (c.side === 'yes' ? p : 1 - p), 1)}%, against ${round(cost, 1)}¢ all-in for a $${GATES.stakeUsd} order.`;
    const fams = s.evidence.families.map((f) => (FAMILY_LABEL[f.family] || f.family).toLowerCase());
    const why = fams.length >= 2 ? `${fams.slice(0, -1).join(', ')} and ${fams[fams.length - 1]} independently point the same way.` : fams.length === 1 ? `The case rests on one line of evidence (${fams[0]}).` : '';
    const fact = c.factInfo ? ` ${c.factInfo.fact.text}, and this market's wording ties its outcome to that figure.` : '';
    return `${head}${fact} ${why}`.trim();
  }

  function viewOf(c, s, q, rv, tier, rec, now) {
    const m = c.market;
    const sideLabel = c.side === 'yes' ? (m.names && m.names.yes) || 'Yes' : (m.names && m.names.no) || 'No';
    const conviction = convictionOf(tier, s);
    const pShow = s.probability.moved ? s.probability : null;
    const sources = [];
    for (const e of c.estimates) for (const x of e.sources || []) sources.push(x);
    for (const n of c.news) sources.push({ label: `${n.source}: ${n.title}`, url: n.url, at: n.originalAt, tier: n.tier });
    sources.push({ label: `${m.venue === 'kalshi' ? 'Kalshi' : 'Polymarket'} order book`, url: m.url, at: now });
    if (c.factInfo) sources.unshift({ label: `${c.factInfo.fact.source || 'Federal Reserve'}: ${c.factInfo.fact.title}`, url: c.factInfo.fact.url, at: c.factInfo.fact.publishedAt, tier: 1 });
    return {
      id: rec ? rec.id : c.id, candidateId: c.id, tier, conviction, origin: c.origin, originLabel: ENGINES[c.origin] ? ENGINES[c.origin].label : c.origin,
      action: `BUY ${c.side.toUpperCase()}`, sideLabel, title: m.multi ? `${m.eventTitle}: ${m.label}` : m.eventTitle || m.label, category: m.category,
      market: { id: m.id, venue: m.venue, ticker: m.ticker, label: m.label, eventTitle: m.eventTitle, url: m.url, bid: m.bid, ask: m.ask, mid: m.mid, closes: m.closes, usd24: m.usd24 },
      price: { mid: m.mid, sidePrice: c.side === 'yes' ? m.ask : m.bid != null ? round(100 - m.bid, 2) : null, allIn: s.ev ? s.ev.costCents : null, avg: s.execution.fill && s.execution.fill.ok ? s.execution.fill.avgCents : null },
      probability: pShow ? { p: pShow.p, lo: pShow.lo, hi: pShow.hi, families: pShow.families } : null,
      marketProbability: round(m.mid / 100, 4),
      experimental: s.experimental, edge: s.ev ? { cents: s.ev.edgeCents, lo: s.ev.edgeLoCents } : null, edgeExperimental: s.evExperimental ? { cents: s.evExperimental.edgeCents, lo: s.evExperimental.edgeLoCents, perDollar: s.evExperimental.perDollar } : null,
      ev: s.ev, modelConfidence: s.modelConfidence, evidence: s.evidence, execution: s.execution, rank: s.rank,
      liquidity: { depth2cUsd: s.execution.fill && s.execution.fill.ok ? s.execution.fill.depth2cUsd : null, spread: s.execution.spread, usd24: m.usd24, grade: s.execution.grade },
      hoursToClose: m.closes ? round((m.closes - now) / H, 1) : null,
      thesis: thesisOf(c, s), supporting: [...c.estimates.filter((e) => Math.sign(e.q - m.mid / 100) === (c.side === 'yes' ? 1 : -1)).map((e) => ({ family: e.family, familyLabel: FAMILY_LABEL[e.family], engine: e.engine, engineLabel: e.label, status: e.status, text: e.text })), ...c.signals.filter((x) => x.direction === (c.side === 'yes' ? 1 : -1)).map((x) => ({ family: x.family, familyLabel: FAMILY_LABEL[x.family], engine: x.engine, engineLabel: ENGINES[x.engine] ? ENGINES[x.engine].label : x.engine, status: x.validated ? 'validated' : 'experimental', text: x.text, findingId: x.findingId }))],
      estimates: c.estimates.map((e) => ({ engine: e.engine, label: e.label, family: e.family, q: e.q, lo: e.lo, hi: e.hi, status: e.status, publishWeight: e.publishWeight, text: e.text, validation: e.validation || null })),
      counterargument: rv.counterargument, whyMarketRight: rv.whyMarketRight, invalidation: rv.invalidation, challenges: rv.challenges, sensitivity: rv.sensitivity,
      gates: q.gates, rejects: q.rejects, resolution: c.resolution, news: c.news.slice(0, 6), sources: sources.filter((x) => x.url).slice(0, 14), missing: c.missing,
      publishedAt: rec ? rec.publishedAt : null, lastEvaluatedAt: now, modelVersion: RESEARCH_VERSION,
      methodology: `Probability: market price moved only by validated engines (shrinkage weights fitted out of sample), one per family, capped in total. EV: at the price a $${GATES.stakeUsd} order would pay on the live book, after the ${m.venue === 'kalshi' ? 'Kalshi' : 'Polymarket'} taker fee. Gates and challenges as listed.`,
    };
  }

  async function candidatesPass(now) {
    const est = new Map();
    const arbs = [];
    await ladderPass(now, est, arbs);
    crossVenuePass(now, est);
    // Sports: estimates only from the sports engine, and only from models validated for the league and
    // market type with every check passed (none at launch).
    let sportsRes = null;
    if (sports) { try { sportsRes = await sports.pass(now); for (const [id, list] of sportsRes.estimates) for (const x of list) add(est, id, x); } catch (err) { errorsPush('sports', err); } }
    const sm = smartMoneySignals(now);
    const facts = factLinks(now);
    for (const fl of facts) {
      const q = fl.implied === 'yes' ? 0.985 : 0.015;
      add(est, fl.row.id, { ...estimate('official-facts', q, fl.implied === 'yes' ? 0.95 : 0.005, fl.implied === 'yes' ? 0.995 : 0.05), text: `${fl.fact.text}. Read against this market's wording, that means ${fl.implied === 'yes' ? 'Yes' : 'No'}${fl.detail ? ` (${fl.detail.key} ${fl.detail.value} vs ${fl.detail.threshold.op} ${fl.detail.threshold.value})` : ''}.`, detail: { factId: fl.fact.id }, sources: [{ label: fl.fact.title, url: fl.fact.url, at: fl.fact.publishedAt, tier: 1 }], invalidation: ['The venue resolves differently from the official figure (a dispute, or a rule that names another release).'] });
    }
    // Calibration's own directional picks (only when its value test passed).
    try {
      const vo = diine.opportunities(new URLSearchParams('class=value'));
      for (const o of vo.rows || []) for (const m of o.markets || []) { const row = rowOf(m.id); if (row && !isSportsRowR(row)) { const ce = calibrationEstimate(row); if (ce) add(est, row.id, ce); } }
    } catch { /* optional */ }
    // Every market with an estimate also gets the other engines that can speak to it.
    for (const [id, list] of est) {
      const row = rowOf(id);
      if (!row || isSportsRowR(row)) continue;
      if (!list.some((e) => e.engine === 'calibration')) { const ce = calibrationEstimate(row); if (ce) list.push(ce); }
      if (!list.some((e) => e.engine === 'cross-venue')) {
        const pr = hub.pairForMarket(id);
        if (pr && pr.status === 'verified' && pr.other && pr.other.mid != null && !pairPolarity({ k: row, p: pr.other }).suspect) list.push(estimate('cross-venue', round(pr.other.mid / 100, 4), round((pr.other.bid ?? pr.other.mid - 2) / 100, 4), round((pr.other.ask ?? pr.other.mid + 2) / 100, 4), { text: `${pr.other.venue === 'kalshi' ? 'Kalshi' : 'Polymarket'} prices the same question at ${round(pr.other.mid, 1)}¢.`, detail: { other: pr.other.id, otherMid: pr.other.mid, otherVenueLabel: pr.other.venue === 'kalshi' ? 'Kalshi' : 'Polymarket' } }));
      }
    }
    // Pre-screen: the best raw edge any single estimate implies at today's quotes; only those worth a
    // closer look (≥ 3 points before costs) get an order-book read.
    const pre = [];
    for (const [id, list] of est) {
      const row = rowOf(id);
      if (!row || row.mid == null || row.bid == null || row.ask == null) continue;
      const origin = list.find((e) => e.engine !== 'calibration' && e.engine !== 'cross-venue') || list[0];
      const pick = sideFor(row, [origin]);
      if (!pick || pick.edge < 3) continue;
      const signals = [];
      const smx = sm.get(id); if (smx) signals.push(smx);
      pre.push({ row, list, pick, origin: origin.engine, signals, fact: origin.engine === 'official-facts' ? facts.find((f) => f.row.id === id) : null });
    }
    for (const [id, x] of sm) if (est.has(id) && !pre.some((p) => p.row.id === id)) { /* signal with an estimate but no edge: nothing to do */ }
    pre.sort((a, b) => (b.origin === 'official-facts') - (a.origin === 'official-facts') || b.pick.edge - a.pick.edge);
    const out = [];
    for (const p of pre.slice(0, CONFIG.booksPerCycle)) {
      try { out.push(await buildCandidate(p.row, p.pick.side, p.origin, p.list, p.signals, now, p.fact)); } catch (err) { errorsPush(`candidate ${p.row.id}`, err); }
    }
    // Ladder arbitrage: confirm the best few on live books, through the same depth walk as outcome sets.
    const confirmed = [];
    for (const a of arbs.slice(0, 4)) {
      try {
        const [b1, b2] = await Promise.all(a.legs.map((l) => kalshi().orderbook(l.ticker, { research: true, depth: 30 })));
        const f = feeFor('kalshi', a.fee || {});
        const depth = basketDepth([{ levels: levelsToBuy(b1, a.legs[0].side), fee: f }, { levels: levelsToBuy(b2, a.legs[1].side), fee: f }], 100);
        confirmed.push({ ...a, id: `la-${a.legs.map((l) => l.ticker).join('-')}`, confirmedAt: now, sets: depth.sets || 0, netUsd: depth.netUsd ?? null, costUsd: depth.costUsd ?? null, depth });
      } catch (err) { errorsPush(`ladder arb ${a.event}`, err); }
    }
    return { candidates: out, estimates: est, arbitrage: confirmed, examined: est.size, prescreened: pre.length, sports: sportsRes };
  }

  // ---------------------------------------------------------------- 4. Ledger upkeep
  async function upkeep(now) {
    for (const { rec, h } of st.ledger.due(now)) { const r = rowOf(rec.market.id); if (r) st.ledger.note(rec.id, h, r.mid); }
    for (const rec of st.ledger.list({ limit: 500 })) if (!rec.outcome) { const r = rowOf(rec.market.id); if (r && r.mid != null) { tapeNote(rec.market.id, r.mid, now); if (rec.market.closes && now < rec.market.closes) rec.lastMid = r.mid; } }
    let budget = CONFIG.resolutionsPerCycle;
    const need = [...st.ledger.unresolved(now).map((r) => ({ id: r.market.id, rec: r })), ...st.shadow.filter((r) => r.y == null && now > r.closes + 10 * 60e3).map((r) => ({ id: r.market }))];
    const seen = new Set();
    for (const n of need) {
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      let res = st.resolved.get(n.id);
      if (!res && budget > 0) {
        budget--;
        const [venue, ...rest] = n.id.split(':');
        try { const r = await V[venue].mod.resolutionOf(rest.join(':')); if (r.outcome) { res = { outcome: r.outcome, at: r.at || now }; st.resolved.set(n.id, res); } } catch (err) { errorsPush(`resolution ${n.id}`, err); }
      }
      if (!res) continue;
      for (const r of st.ledger.unresolved(now)) if (r.market.id === n.id) st.ledger.resolve(r.id, { outcome: res.outcome, closePrice: r.lastMid ?? null, at: res.at });
      for (const r of st.shadow) if (r.market === n.id && r.y == null) r.y = res.outcome === 'yes' ? 1 : 0;
    }
    if (st.resolved.size > 9000) for (const k of [...st.resolved.keys()].slice(0, 1000)) st.resolved.delete(k);
  }

  // ---------------------------------------------------------------- 5a. Replay of settled ladders
  async function replayPass(now) {
    const k = kalshi();
    if (!k || !k.seriesMarkets || !CONFIG.replayEventsPerCycle) return;
    // Series to replay: the crypto ladders and the most traded other ladders open now.
    const live = k.ladderCandidates ? k.ladderCandidates({ minMarkets: 4, limit: 60 }) : [];
    const series = [...new Set([...live.filter((l) => pairOf(l.series)).map((l) => l.series), ...live.filter((l) => !l.exclusive && !isSportsEvent(l.series, l.category)).map((l) => l.series)])].slice(0, 8);
    for (const s of series) {
      const info = st.replay.series[s];
      if (info && now - info.listedAt < 12 * H) continue;
      try {
        const ms = await k.seriesMarkets(s, { status: 'settled', fromMs: now - CONFIG.replayDays * DAY, toMs: now - H, maxPages: 3 });
        const byEvent = new Map();
        for (const m of ms) { if (!byEvent.has(m.event)) byEvent.set(m.event, []); byEvent.get(m.event).push(m); }
        const events = [...byEvent.entries()].filter(([, l]) => l.length >= 4).map(([ev, l]) => ({ ev, closes: Math.max(...l.map((m) => m.closes || 0)) })).sort((a, b) => b.closes - a.closes);
        st.replay.series[s] = { listedAt: now, events: events.length };
        for (const e of events) if (!st.replay.events.has(e.ev)) st.replay.queue.push({ series: s, event: e.ev, markets: byEvent.get(e.ev) });
      } catch (err) { errorsPush(`replay list ${s}`, err); st.replay.series[s] = { listedAt: now, error: err.message }; }
      break; // one series listing per cycle
    }
    if (st.replay.queue.length > 400) st.replay.queue.splice(0, st.replay.queue.length - 400);
    let done = 0;
    while (st.replay.queue.length && done < CONFIG.replayEventsPerCycle) {
      const job = st.replay.queue.shift();
      if (st.replay.events.has(job.event)) continue;
      done++;
      st.replay.events.add(job.event);
      const ms = job.markets.filter((m) => (m.result === 'yes' || m.result === 'no') && (Number.isFinite(m.floorStrike) || Number.isFinite(m.capStrike))).sort((a, b) => (b.vol || 0) - (a.vol || 0)).slice(0, 12);
      if (ms.length < 4) continue;
      const closes = Math.max(...ms.map((m) => m.closes || 0));
      const series = await Promise.all(ms.map((m) => k.candlesBetween(m.ticker, { event: m.event, fromMs: closes - 13 * H, toMs: closes - 20 * 60e3, interval: 60 }).catch(() => [])));
      const pc = pairOf(job.series);
      let cb = null;
      if (pc) { try { cb = await S.coinbaseCandles(pc.pair, { granularity: 3600, startMs: closes - 9 * DAY, endMs: closes }); } catch (err) { errorsPush(`replay coinbase ${pc.pair}`, err); } }
      const category = hub.categoryOf ? hub.categoryOf({ category: (live.find((l) => l.series === job.series) || {}).category }) : 'Other';
      for (const hh of [1, 4, 12]) {
        const T = closes - hh * H;
        const snap = ms.map((m, i) => {
          let pt = null; for (const p of series[i]) { if (p.t > T) break; pt = p; }
          if (!pt || T - pt.t > 2 * H || pt.bid == null || pt.ask == null) return null;
          if (m.opens && m.opens > T) return null;
          return { ...m, bid: pt.bid, ask: pt.ask, mid: (pt.bid + pt.ask) / 2, bidSize: null, askSize: null };
        }).filter(Boolean);
        if (snap.length >= 3) for (const r of replayRows(snap, { t: T, category })) st.replay.ladder.push({ ...r, h: hh, event: `kalshi:${r.event}`, market: `kalshi:${r.market}` });
        if (cb && cb.length) for (const m of snap) {
          const e = marketEstimate(m, cb, T);
          if (!e) continue;
          st.replay.crypto.push({ venue: 'kalshi', market: `kalshi:${m.ticker}`, event: `kalshi:${m.event}`, category: 'Crypto', closes: m.closes, t: T, h: hh, pm: m.mid / 100, q: e.q, y: m.result === 'yes' ? 1 : 0, bid: m.bid, ask: m.ask });
        }
      }
    }
    if (st.replay.ladder.length > 16000) st.replay.ladder.splice(0, st.replay.ladder.length - 15000);
    if (st.replay.crypto.length > 16000) st.replay.crypto.splice(0, st.replay.crypto.length - 15000);
  }

  function validate(now) {
    const perf = suspensions([...st.ledger.recs.values()]);
    const susp = new Set(perf.map((x) => x.key));
    for (const [name, rows] of [['ladder-curve', st.replay.ladder], ['crypto-model', st.replay.crypto]]) {
      const rep = evaluateEngine(rows, { name });
      const fwd = evaluateForward(st.shadow.filter((r) => r.engine === name && r.y != null));
      const suspended = susp.has(name) || (fwd.events >= VAL.minTestEvents && fwd.logLoss.rawLo != null && fwd.logLoss.rawLo > 0 && rep.status === 'validated');
      st.validation[name] = { ...rep, forward: fwd, suspended, summary: summaryOf(rep, fwd), at: now };
    }
    {
      const rows = st.shadow.filter((r) => r.engine === 'cross-venue' && r.y != null);
      const rep = evaluateEngine(rows, { name: 'cross-venue' });
      st.validation['cross-venue'] = { ...rep, forward: evaluateForward(rows), suspended: susp.has('cross-venue'), summary: summaryOf(rep, null), at: now };
    }
    st.suspended = susp;
    st.suspensions = perf;
  }
  const summaryOf = (rep, fwd) => ({ status: rep.status, samples: rep.oos ? rep.oos.n : 0, events: rep.oos ? rep.oos.events : 0, logLossDiff: rep.oos ? rep.oos.logLoss.diff : null, lo: rep.oos ? rep.oos.logLoss.lo : null, hi: rep.oos ? rep.oos.logLoss.hi : null, weight: rep.publishWeight, forward: fwd ? { n: fwd.n, events: fwd.events, rawDiff: fwd.logLoss ? fwd.logLoss.rawDiff : null } : null });

  // ---------------------------------------------------------------- 5b. Release-latency study
  async function latencyPass(now) {
    const k = kalshi();
    if (!k || !k.seriesMarkets || !CONFIG.latencyPerCycle) return;
    const cal = await S.blsCalendar().catch(() => []);
    const releases = [
      ...cal.filter((e) => (e.key === 'cpi' || e.key === 'jobs') && e.at < now - 5 * H && e.at > now - 400 * DAY).map((e) => ({ type: e.key === 'cpi' ? 'CPI release' : 'Jobs report', at: e.at, title: e.title })),
      ...[...st.news.stories.values()].filter((s) => s.domain === 'federalreserve.gov' && /FOMC statement/i.test(s.title) && s.originalAt < now - 5 * H).map((s) => ({ type: 'FOMC statement', at: s.originalAt, title: s.title })),
    ].filter((r) => !st.latency.processed.has(`${r.type}:${r.at}`)).sort((a, b) => b.at - a.at);
    st.latency.known = { releases: releases.length + st.latency.processed.size, pending: releases.length };
    for (const r of releases.slice(0, CONFIG.latencyPerCycle)) {
      st.latency.processed.add(`${r.type}:${r.at}`);
      try {
        const ms = await k.seriesMarkets('KXFED', { fromMs: r.at + 5 * H, toMs: r.at + 100 * DAY, maxPages: 2 });
        const alive = ms.filter((m) => (!m.opens || m.opens < r.at - 30 * 60e3) && m.closes > r.at + 4 * H);
        const nextClose = Math.min(...alive.map((m) => m.closes));
        const pick = alive.filter((m) => m.closes <= nextClose + 40 * DAY).sort((a, b) => (b.vol || 0) - (a.vol || 0)).slice(0, 3);
        for (const m of pick) {
          const pts = await k.candlesBetween(m.ticker, { event: m.event, fromMs: r.at - 30 * 60e3, toMs: r.at + 4 * H + 60e3, interval: 1 }).catch(() => []);
          const result = episodeOf(pts, r.at);
          st.latency.episodes.push({ type: r.type, releaseAt: r.at, title: r.title, market: `kalshi:${m.ticker}`, label: m.label, result });
        }
      } catch (err) { errorsPush(`latency ${r.type}`, err); }
    }
  }

  // ---------------------------------------------------------------- The cycle
  async function cycle() {
    if (st.running) return;
    st.running = true;
    const now = Date.now();
    try {
      st.cycle++;
      await collectNews(now);
      const res = await candidatesPass(now);
      const top = []; const developing = []; const rejected = [];
      const suspended = st.suspended || new Set();
      for (const c of res.candidates) {
        const s0 = scoreCandidate(c);
        const q0 = qualify(c, s0, { suspended, now });
        const rv0 = review(c, s0, { efficiency: c.efficiency, now });
        let tier0 = 'rejected';
        if (q0.passed && rv0.passed) tier0 = 'top';
        else if (!q0.rejects.length && developingOk(q0, rv0, s0)) tier0 = 'developing';
        // The published verdict is the champion model's (DIINE Lab). With the original champion it is the
        // evaluation above, unchanged.
        const base = { s: s0, q: q0, rv: rv0, tier: tier0 };
        let pub = base;
        if (hooks && hooks.championPolicy) { const ev = hooks.championPolicy({ c, ...base, suspended, now }); if (ev) pub = { s: ev.s, q: ev.q, rv: ev.rv, tier: ev.tier, ruleHits: ev.ruleHits }; }
        // Sports gate: a sports market is published only through the sports engine with every critical
        // check passed. It overrides any tier.
        const sg = sports ? sports.gate(c) : null;
        if (sg && !sg.ok) pub = { ...pub, tier: 'rejected', sportsReasons: sg.reasons };
        const { s, q, rv, tier } = pub;
        const view = viewOf(c, s, q, rv, tier, null, now);
        if (sg) view.sports = { ok: sg.ok, status: sg.status, reasons: sg.reasons, verification: sg.verification };
        if (pub.ruleHits && pub.ruleHits.length) view.modelRules = pub.ruleHits.map((r) => r.text);
        if (tier === 'rejected') {
          const why = [...(pub.sportsReasons || []), ...(pub.ruleHits || []).map((r) => `Champion model rule: ${r.text}`), ...q.rejects.map((r) => r.text), ...q.gates.filter((g) => g.status !== 'pass').map((g) => `${g.label}: ${g.text}`), ...rv.challenges.filter((x) => x.verdict === 'fail').map((x) => `${x.question} ${x.finding}`)].slice(0, 6);
          const rv2 = { ...view, why };
          if (hooks && hooks.onEvaluated) { const h = hooks.onEvaluated({ c, base, pub, view: rv2, rec: null, now, suspended }); if (h) rv2.decisionId = h.decisionId; }
          rejected.push(rv2);
          continue;
        }
        const rec = st.ledger.publish({
          market: { ...c.market }, side: c.side, tier, conviction: view.conviction, execPriceCents: s.ev ? s.ev.costCents : null,
          p: s.probability.moved ? s.probability.p : c.market.mid / 100, pLo: s.probability.lo, pHi: s.probability.hi, experimentalQ: s.experimental ? s.experimental.q : null,
          ev: s.ev ? s.ev.perDollar : null, evLo: s.ev ? s.ev.perDollarLo : null, confidence: s.modelConfidence.level, evidenceGrade: s.evidence.grade, executionGrade: s.execution.grade,
          engines: c.estimates.map((e) => `${e.engine}:${e.status}`), primaryEngine: c.origin, families: s.evidence.families.map((f) => f.family), sources: view.sources, newsIds: c.news.map((n) => n.id), thesis: view.thesis,
        }, now);
        const v = { ...view, id: rec.id, publishedAt: rec.publishedAt, ledger: { evaluations: rec.evaluations, firstTier: rec.firstTier } };
        if (hooks && hooks.onEvaluated) { const h = hooks.onEvaluated({ c, base, pub, view: v, rec, now, suspended }); if (h) v.decisionId = h.decisionId; }
        st.recViews.set(rec.id, v);
        (tier === 'top' ? top : developing).push(v);
      }
      top.sort((a, b) => b.rank - a.rank);
      developing.sort((a, b) => (b.edgeExperimental ? b.edgeExperimental.perDollar : 0) - (a.edgeExperimental ? a.edgeExperimental.perDollar : 0));
      st.current = { top, developing: developing.slice(0, 12), rejected: rejected.slice(0, 40), examined: res.examined, prescreened: res.prescreened, reviewed: res.candidates.length, at: now, arbitrage: res.arbitrage };
      if (st.recViews.size > 600) for (const k2 of [...st.recViews.keys()].slice(0, st.recViews.size - 600)) st.recViews.delete(k2);
      const live = [...top, ...developing];
      await reactionsFor(st.news.list({ now, maxAgeH: 72, tier: 2 }).filter((sv) => sv.links.length).slice(0, 25), now, 4);
      await upkeep(now);
      await replayPass(now);
      await latencyPass(now);
      validate(now);
      st.lastRunAt = now; st.lastRunMs = Date.now() - now;
      if (hooks && hooks.onCycle) { try { hooks.onCycle({ now, rowOf, ok: true, ms: st.lastRunMs, info: { cycle: st.cycle, examined: res.examined, reviewed: res.candidates.length, top: top.length, developing: developing.length, rejected: rejected.length } }); } catch (err) { errorsPush('lab cycle', err); } }
      log(`[research] cycle ${st.cycle}: ${res.examined} markets with estimates, ${res.prescreened} worth a look, ${res.candidates.length} reviewed → ${top.length} top, ${developing.length} developing, ${rejected.length} rejected; ladder arbitrage ${res.arbitrage.filter((a) => a.sets > 0).length}; ledger ${st.ledger.recs.size}; stories ${st.news.stories.size}, facts ${st.facts.length}; replay ${st.replay.ladder.length}/${st.replay.crypto.length} rows (${st.replay.queue.length} events queued); forward ${st.shadow.length} (${st.shadow.filter((r) => r.y != null).length} graded); latency ${st.latency.episodes.length} episodes; engines ${Object.entries(st.validation).map(([k2, v2]) => `${k2} ${v2.suspended ? 'suspended' : v2.status}`).join(', ')}; ${Math.round(st.lastRunMs / 1000)}s; ${(() => { const mu = process.memoryUsage(); return `rss ${Math.round(mu.rss / 1048576)} MB (heap ${Math.round(mu.heapUsed / 1048576)}, external ${Math.round(mu.external / 1048576)}, buffers ${Math.round(mu.arrayBuffers / 1048576)})`; })()}`);
      void live;
    } catch (err) {
      errorsPush('cycle', err);
      log(`[research] cycle failed: ${err.stack || err.message}`);
      if (hooks && hooks.onCycle) { try { hooks.onCycle({ now, rowOf, ok: false, ms: Date.now() - now, info: { cycle: st.cycle, error: String(err.message).slice(0, 200) } }); } catch { /* lab reports its own errors */ } }
    } finally {
      st.running = false;
      await save();
    }
  }

  let started = false;
  async function start() {
    if (started || !CONFIG.enabled) return;
    started = true;
    load();
    validate(Date.now());
    log(`[research] DIINE research engine ${RESEARCH_VERSION} on: every ${CONFIG.intervalS}s after a ${Math.round(CONFIG.firstDelayMs / 1000)}s start delay; sources ${Object.entries(S.SOURCES).map(([k2, v2]) => `${k2} ${v2.enabled ? 'on' : 'off'}`).join(', ')}`);
    (async () => {
      const t0 = Date.now();
      while (Date.now() - t0 < 15 * 60e3 && hub.enabledVenues().some((v) => !hub.snapshotOf(v).lastPassAt)) await sleep(3000);
      await sleep(Math.max(0, CONFIG.firstDelayMs - (Date.now() - t0)));
      for (;;) {
        const t = Date.now();
        st.nextRunAt = null;
        await cycle();
        st.nextRunAt = Date.now() + Math.max(30e3, CONFIG.intervalS * 1000 - (Date.now() - t));
        await sleep(Math.max(30e3, CONFIG.intervalS * 1000 - (Date.now() - t)));
      }
    })();
  }

  // ---------------------------------------------------------------- Read APIs
  function noRecommendation() {
    const c = st.current;
    if (c.top.length) return null;
    const reasons = new Map();
    // The root cause first: an unvalidated model also fails the edge test, because its estimate can't move the price.
    const ORDER = ['validated', 'independent', 'resolution', 'liquidity', 'spread', 'active', 'fresh', 'data', 'execution', 'edge', 'ev'];
    const firstFail = (r) => ORDER.find((k2) => r.gates.some((g) => g.key === k2 && g.status !== 'pass')) || 'other';
    for (const r of c.rejected) { const k2 = (r.rejects[0] && r.rejects[0].key) || firstFail(r); reasons.set(k2, (reasons.get(k2) || 0) + 1); }
    for (const r of c.developing) { const k2 = firstFail(r); reasons.set(k2, (reasons.get(k2) || 0) + 1); }
    const LBL = { validated: 'no validated model behind it', independent: 'no independent confirmation', liquidity: 'too little depth', spread: 'spread too wide', edge: 'edge under 5 points after costs', ev: 'expected return under 8% after costs', resolution: 'ambiguous resolution', active: 'closing too soon or nearly decided', fresh: 'stale data', 'already-priced': 'already priced', illiquid: 'illiquid', settled: 'effectively settled', 'no-edge-after-costs': 'no edge after costs', ambiguous: 'ambiguous resolution', data: 'data errors', execution: 'execution not confirmed' };
    const top3 = [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k2, n]) => `${LBL[k2] || k2} (${n})`);
    return {
      at: c.at, examined: c.examined || 0, reviewed: c.reviewed || 0,
      text: !c.at ? 'The first research cycle hasn’t finished yet.' : `No opportunity passed every test. DIINE checked ${c.examined || 0} markets with independent estimates, reviewed ${c.reviewed || 0} in depth${top3.length ? `; the usual reasons for holding back: ${top3.join(', ')}` : ''}. Holding cash is the recommendation.`,
    };
  }
  const brief = (v) => { const { challenges, sensitivity, gates, rejects, resolution, news, estimates, ...rest } = v; return { ...rest, gatesPassed: gates.filter((g) => g.status === 'pass').length, gatesTotal: gates.length, failedGates: gates.filter((g) => g.status !== 'pass').map((g) => g.key), concerns: challenges.filter((x) => x.verdict !== 'pass').map((x) => x.key), estimates: estimates.map((e) => ({ engine: e.engine, label: e.label, q: e.q, status: e.status })), newsCount: news.length }; };
  return {
    CONFIG, start, cycle, onAnalysis, state: st, setHooks: (h) => { hooks = h; },
    status: () => ({ enabled: CONFIG.enabled, version: RESEARCH_VERSION, cycle: st.cycle, running: st.running, lastRunAt: st.lastRunAt, lastRunSeconds: st.lastRunMs == null ? null : Math.round(st.lastRunMs / 1000), nextRunAt: st.nextRunAt, top: st.current.top.length, developing: st.current.developing.length, ledger: st.ledger.recs.size, errors: st.errors.slice(-5) }),
    overview: () => ({ status: { cycle: st.cycle, lastRunAt: st.lastRunAt, nextRunAt: st.nextRunAt, running: st.running, version: RESEARCH_VERSION }, top: st.current.top.map(brief), developing: st.current.developing.map(brief), noRecommendation: noRecommendation(), counts: { examined: st.current.examined || 0, reviewed: st.current.reviewed || 0, rejected: st.current.rejected.length }, rejected: st.current.rejected.slice(0, 15).map((r) => ({ id: r.candidateId, decisionId: r.decisionId || null, title: r.title, venue: r.market.venue, marketId: r.market.id, action: r.action, origin: r.originLabel, why: r.why })), gates: GATES }),
    rec: (id) => {
      const v = st.recViews.get(id);
      const rec = st.ledger.get(id);
      if (!v && !rec) return null;
      return { view: v || null, ledger: rec, current: v ? v.lastEvaluatedAt === (st.current.at || 0) : false };
    },
    news: () => ({ stories: st.news.list({ maxAgeH: 72 }).slice(0, 120), facts: st.facts.slice(-30).reverse(), calendar: st.calendar || [], sources: S.sourceStatus(), gdelt: 'Articles DIINE’s anomaly scanner fetched from GDELT for the markets it analyzed (keyword match).' }),
    arbitrage: () => ({ ladders: st.current.arbitrage || [], sports: sports ? (sports.state.arbitrage || []) : [], at: st.current.at }),
    performance: () => ({ ...performance(st.ledger), records: st.ledger.list({ limit: 300 }), engines: engineReport(), suspensions: st.suspensions || [] }),
    latency: () => {
      const agg = aggregate(st.latency.episodes);
      return { aggregate: agg, verdict: verdictOf(agg), episodes: st.latency.episodes.slice(-60).reverse(), known: st.latency.known || null, method: 'Kalshi KXFED markets (rate after the next meetings), 1-minute candles from 30 minutes before to 4 hours after each release; release times from the BLS calendar and the Federal Reserve press feed.' };
    },
    methodology: () => ({ version: RESEARCH_VERSION, engines: engineReport(), gates: GATES, validation: VAL, sources: S.sourceStatus() }),
    health: () => ({ sources: S.sourceStatus(), errors: st.errors.slice(-15), sportsDropped: st.sportsDropped || null, cycle: st.cycle, lastRunSeconds: st.lastRunMs == null ? null : Math.round(st.lastRunMs / 1000), replay: { ladder: st.replay.ladder.length, crypto: st.replay.crypto.length, queued: st.replay.queue.length, events: st.replay.events.size, series: st.replay.series }, shadow: { n: st.shadow.length, graded: st.shadow.filter((r) => r.y != null).length } }),
  };
  function engineReport() {
    return Object.entries(ENGINES).map(([k2, e]) => {
      const v = st.validation[k2];
      const es = engineStatus(k2);
      let status = es.status;
      if (k2 === 'calibration') { const g = { kalshi: diine.calibrationGate('kalshi'), polymarket: diine.calibrationGate('polymarket') }; status = g.kalshi && g.kalshi.fairValue ? 'validated' : g.polymarket && g.polymarket.fairValue ? 'validated (Polymarket)' : 'experimental'; return { key: k2, ...e, status, calibration: g }; }
      if (k2 === 'sports-model') { let o = null; try { o = sports ? sports.overview() : null; } catch { /* not ready */ } const rows = o ? o.status.filter((r) => r.status !== 'under-development') : []; return { key: k2, ...e, status: !sports ? 'off' : rows.some((r) => r.status === 'validated') ? 'validated (some leagues)' : 'experimental', leagues: rows.map((r) => ({ league: r.league, kind: r.kind, status: r.status })) }; }
      if (k2 === 'smart-money') { let val = null; try { val = diine.validation().current.all; } catch { /* ignore */ } status = val && val.edge && val.edge.n >= 40 && val.edge.lo > 0 ? 'validated' : 'experimental'; return { key: k2, ...e, status, record: val ? { resolved: val.resolved, edge: val.edge } : null }; }
      return { key: k2, ...e, status, publishWeight: es.publishWeight, weightRange: es.weightRange, report: v ? { samples: v.samples, markets: v.markets, events: v.events, oos: v.oos ? { ...v.oos, bins: v.oos.bins } : null, returns: v.returns, reasons: v.reasons, value: v.value, valueReasons: v.valueReasons, forward: v.forward, folds: v.folds } : null };
    });
  }
}
void hostOf; void TRUSTED;
