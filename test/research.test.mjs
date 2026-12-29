// DIINE research engine: pure parts, on inputs whose right answers are known.
import test from 'node:test';
import assert from 'node:assert/strict';
import { phi, probit, tCdf, groupBootstrap, rng } from '../server/research/math.mjs';
import { parseRss, parseIcs, parseAtom, easternToUtc } from '../server/research/sources.mjs';
import { parseFomcStatement, parseFraction, fomcImplication, blsImplication, blsValues, thresholdOf } from '../server/research/facts.mjs';
import { buildLadder, monotoneArbs, looEstimates, replayRows } from '../server/research/ladder.mjs';
import { probAbove, ewmaVol, marketEstimate, spotAt } from '../server/research/crypto.mjs';
import { createNewsBook, tierOf, reactionOf, jaccard, shingles } from '../server/research/newsintel.mjs';
import { analyzeRules } from '../server/research/resolution.mjs';
import { fillFor, executionQuality } from '../server/research/execution.mjs';
import { combine, scoreCandidate, expectedValue } from '../server/research/score.mjs';
import { qualify, GATES } from '../server/research/qualify.mjs';
import { review } from '../server/research/adversary.mjs';
import { createLedger, performance, suspensions } from '../server/research/ledger.mjs';
import { evaluateEngine, blend, fitWeight } from '../server/research/validation.mjs';
import { episodeOf, aggregate, verdictOf } from '../server/research/latency.mjs';

const H = 3600e3;
const DAY = 24 * H;
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);

test('math: normal and Student-t distributions', () => {
  near(phi(0), 0.5, 1e-7); near(phi(1.96), 0.975, 1e-4); near(probit(0.975), 1.96, 1e-3); near(probit(phi(-2.3)), -2.3, 1e-3);
  near(tCdf(0, 5), 0.5, 1e-9); near(tCdf(2.015, 5), 0.95, 1e-3); near(tCdf(-2.015, 5), 0.05, 1e-3); near(tCdf(1.96, 1e7), 0.975, 1e-4);
  const rows = Array.from({ length: 200 }, (_, i) => ({ event: `e${i % 50}`, v: i % 2 }));
  const b = groupBootstrap(rows, (r) => r.v);
  assert.ok(b.lo < 0.5 && b.hi > 0.5);
});

test('sources: RSS, Atom and iCalendar parsing; Eastern Time conversion', () => {
  const rss = `<rss><channel><item><title>Federal Reserve issues FOMC statement</title><link>https://www.federalreserve.gov/newsevents/pressreleases/monetary20261209a.htm</link><guid>g1</guid><pubDate>Wed, 09 Dec 2026 19:00:00 GMT</pubDate><category>Monetary Policy</category></item></channel></rss>`;
  const it = parseRss(rss)[0];
  assert.equal(it.title, 'Federal Reserve issues FOMC statement');
  assert.equal(it.publishedAt, Date.UTC(2026, 11, 9, 19));
  const atom = `<feed><entry><title>8-K - ACME CORP (0000123456) (Filer)</title><link rel="alternate" href="https://www.sec.gov/Archives/x.htm"/><updated>2026-12-29T10:15:00-05:00</updated><category term="8-K"/></entry></feed>`;
  assert.equal(parseAtom(atom)[0].publishedAt, Date.UTC(2026, 11, 29, 15, 15));
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;TZID=US-Eastern:20270113T083000\r\nSUMMARY:Consumer Price Index for December 2026\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nDTSTART:20270708T123000Z\r\nSUMMARY:Employment Situation for June 2027\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const ev = parseIcs(ics);
  assert.equal(ev.length, 2);
  assert.equal(ev[0].at, Date.UTC(2027, 0, 13, 13, 30)); // 8:30 EST = 13:30 UTC
  assert.equal(ev[1].at, Date.UTC(2027, 6, 8, 12, 30));
  assert.equal(easternToUtc(2026, 7, 1, 8, 30), Date.UTC(2026, 6, 1, 12, 30)); // EDT
  const allDay = parseIcs('BEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20261210\r\nSUMMARY:Consumer Price Index\r\nDESCRIPTION:November 2026\r\nEND:VEVENT');
  assert.equal(allDay[0].allDay, true);
});

test('facts: FOMC statements and market wording', () => {
  assert.equal(parseFraction('3-1/2'), 3.5); assert.equal(parseFraction('1/4'), 0.25); assert.equal(parseFraction('4'), 4);
  const cut = parseFomcStatement('<p>In support of its goals, the Committee decided to lower the target range for the federal funds rate by 1/4 percentage point to 3-1/2 to 3-3/4 percent.</p>', { publishedAt: Date.UTC(2026, 11, 9, 19) });
  assert.deepEqual([cut.action, cut.bps, cut.lower, cut.upper], ['cut', 25, 3.5, 3.75]);
  const hold = parseFomcStatement('the Committee decided to maintain the target range for the federal funds rate at 3-3/4 to 4 percent.', { publishedAt: Date.UTC(2027, 0, 27, 19) });
  assert.deepEqual([hold.action, hold.lower, hold.upper], ['hold', 3.75, 4]);
  assert.equal(parseFomcStatement('No decision text here.'), null);
  // Wording of 2026 statements (federalreserve.gov), with the non-breaking hyphens they use.
  const mar = parseFomcStatement('In support of its goals, the Committee decided to maintain the target range for the federal funds rate at 3\u20111/2 to 3\u20113/4 percent.');
  assert.deepEqual([mar.action, mar.lower, mar.upper], ['hold', 3.5, 3.75]);
  const sep = parseFomcStatement('The Committee decided to raise the target range for the federal funds rate by 1/4 percentage point to 3-3/4 to 4 percent, in support of the Federal Reserve&#8217;s dual mandate.');
  assert.deepEqual([sep.action, sep.bps, sep.lower, sep.upper], ['hike', 25, 3.75, 4]);
  assert.deepEqual(parseFomcStatement('the Committee decided to lower the target range for the federal funds rate by 1/4 percentage point to 4 to 4&#8209;1/4 percent.').upper, 4.25);
  assert.equal(parseFomcStatement('Voting against this action were X and Y, who preferred to lower the target range for the federal funds rate by 1/4 percentage point at this meeting.'), null, 'dissents are not decisions');
  const ev = 'Fed decision in December 2026?';
  assert.equal(fomcImplication(cut, { eventTitle: ev, label: 'Cut 25bps' }), 'yes');
  assert.equal(fomcImplication(cut, { eventTitle: ev, label: 'Hold' }), 'no');
  assert.equal(fomcImplication(cut, { eventTitle: ev, label: 'Cut 50+ bps' }), 'no');
  assert.equal(fomcImplication(cut, { eventTitle: ev, label: 'Hike 25bps' }), 'no');
  assert.equal(fomcImplication(cut, { eventTitle: 'Fed funds rate after December 2026 meeting', label: 'Above 3.50%' }), 'yes');
  assert.equal(fomcImplication(cut, { eventTitle: 'Fed funds rate after December 2026 meeting', label: 'Above 3.75%' }), 'no');
  assert.equal(fomcImplication(cut, { eventTitle: 'Fed decision in January 2027?', label: 'Cut 25bps' }), null, 'another meeting');
  assert.equal(fomcImplication(cut, { eventTitle: 'Bitcoin above 100k in December?', label: 'Yes' }), null, 'not a Fed market');
});

test('facts: BLS figures and market wording', () => {
  const pts = (vals, y0 = 2025, m0 = 11) => vals.map((v, i) => { const m = m0 + i; return { year: y0 + Math.floor((m - 1) / 12), month: ((m - 1) % 12) + 1, value: v }; });
  const cpi = pts([320.0, 321.0, 322.0]); // Nov 2025, Dec 2025, Jan 2026
  const v = blsValues({ cpi, cpiNsa: [...pts([310], 2025, 1), ...pts([319.1], 2026, 1)], core: cpi, unemployment: pts([4.4, 4.5, 4.3]), payrolls: pts([159000, 159150, 159300]) }, { year: 2026, month: 1 });
  near(v.cpiMoM, 0.3, 1e-9); near(v.cpiYoY, 2.9, 1e-9); assert.equal(v.unemployment, 4.3); assert.equal(v.payrolls, 150);
  const fact = { kind: 'bls', year: 2026, month: 1, values: v };
  assert.equal(blsImplication(fact, { eventTitle: 'CPI month-over-month in January 2026', label: 'Above 0.2%' }).implied, 'yes');
  assert.equal(blsImplication(fact, { eventTitle: 'CPI month-over-month in January 2026', label: 'Above 0.3%' }).implied, 'no');
  assert.equal(blsImplication(fact, { eventTitle: 'CPI year-over-year in January 2026', label: '3.0% or higher' }).implied, 'no');
  assert.equal(blsImplication(fact, { eventTitle: 'January 2026 jobs report: payrolls', label: 'Above 125K' }).implied, 'yes');
  assert.equal(blsImplication(fact, { eventTitle: 'January 2026 nonfarm payrolls', label: 'More than 175,000' }).implied, 'no');
  assert.equal(blsImplication(fact, { eventTitle: 'CPI in January 2026', label: 'Above 0.2%' }), null, 'MoM or YoY unstated');
  assert.equal(blsImplication(fact, { eventTitle: 'CPI month-over-month in February 2026', label: 'Above 0.2%' }), null, 'another month');
  assert.deepEqual(thresholdOf('4.5% or higher'), { op: '>=', value: 4.5, unitK: false });
});

const ladderMkt = (k, bid, ask, extra = {}) => ({ ticker: `KXBTCD-26DEC29-T${k}`, event: 'KXBTCD-26DEC29', label: `$${k} or above`, strikeType: 'greater', floorStrike: k, bid, ask, mid: (bid + ask) / 2, bidSize: 500, askSize: 500, status: 'active', closes: Date.UTC(2026, 11, 29, 22), ...extra });

test('ladder: monotone curve, leave-one-out and no-arbitrage', () => {
  // Normal(100, 10): P(X > k) = 1 − Φ((k − 100) / 10)
  const ks = [80, 85, 90, 95, 100, 105, 110, 115, 120];
  const ms = ks.map((k) => { const p = 100 * (1 - phi((k - 100) / 10)); return ladderMkt(k, p - 1, p + 1); });
  const L = buildLadder(ms);
  assert.ok(L.ok);
  const est = looEstimates(L);
  assert.ok(est.length >= 5);
  for (const e of est) near(e.q * 100, e.marketMid, 1.5, `strike ${e.k}`);
  assert.equal(monotoneArbs(L).length, 0);
  // A mispriced strike: 105 quoted at 55¢ (true 30.9%) stands out from its neighbours.
  const bad = ms.map((m) => (m.floorStrike === 105 ? ladderMkt(105, 54, 56) : m));
  const e2 = looEstimates(buildLadder(bad)).find((e) => e.k === 105);
  assert.ok(e2.q < 0.4 && e2.deviationCents > 15, JSON.stringify(e2));
  // Arbitrage: "above 100" offered at 40¢ while "above 105" is bid at 45¢.
  const arb = ms.map((m) => (m.floorStrike === 100 ? ladderMkt(100, 38, 40) : m.floorStrike === 105 ? ladderMkt(105, 45, 47) : m));
  const a = monotoneArbs(buildLadder(arb));
  assert.ok(a.length >= 1);
  assert.equal(a[0].legs[0].side, 'yes'); assert.equal(a[0].legs[1].side, 'no');
  near(a[0].grossCents, 5, 1e-9);
  assert.ok(a[0].netCents > 0 && a[0].netCents < 5);
  // "Below" ladders mirror: P(X < k) rising in k.
  const below = ks.map((k) => { const p = 100 * phi((k - 100) / 10); return { ...ladderMkt(k, p - 1, p + 1), strikeType: 'less', floorStrike: null, capStrike: k }; });
  const LB = buildLadder(below);
  assert.ok(LB.ok && LB.mirror);
  for (const e of looEstimates(LB)) near(e.q * 100, e.marketMid, 1.5, `below ${e.k}`);
  // Replay rows carry outcomes.
  const settled = ms.map((m) => ({ ...m, result: m.floorStrike < 103 ? 'yes' : 'no' }));
  const rows = replayRows(settled, { t: Date.UTC(2026, 11, 29, 18) });
  assert.ok(rows.length >= 5 && rows.every((r) => r.y === 0 || r.y === 1));
});

test('crypto: price model probabilities and no look-ahead in spot', () => {
  near(probAbove({ spot: 100, strike: 100, hours: 5, volH: 0.01 }), 0.5, 1e-6);
  assert.ok(probAbove({ spot: 102, strike: 100, hours: 1, volH: 0.01 }) > 0.9);
  assert.ok(probAbove({ spot: 98, strike: 100, hours: 1, volH: 0.01 }) < 0.1);
  const t0 = Date.UTC(2026, 11, 20);
  const r = rng(5);
  let px = 90000;
  const candles = Array.from({ length: 200 }, (_, i) => { px *= Math.exp((r() - 0.5) * 0.02); return { t: t0 + (i + 1) * H, close: px }; });
  const v = ewmaVol(candles, t0 + 200 * H);
  assert.ok(v > 0.003 && v < 0.012, String(v));
  assert.equal(spotAt(candles, t0 + 10.5 * H), candles[9].close, 'uses the candle that closed at 10 h, not the one closing at 11 h');
  const m = { strikeType: 'greater', floorStrike: Math.round(px), closes: t0 + 205 * H };
  const e = marketEstimate(m, candles, t0 + 200 * H);
  assert.ok(e.q > 0.4 && e.q < 0.6 && e.lo <= e.q && e.hi >= e.q);
  const below = marketEstimate({ ...m, strikeType: 'less', floorStrike: null, capStrike: Math.round(px) }, candles, t0 + 200 * H);
  near(below.q, 1 - e.q, 1e-3);
});

test('news: tiers, deduplication, freshness and reaction', () => {
  assert.equal(tierOf('www.federalreserve.gov'), 1); assert.equal(tierOf('bls.gov'), 1); assert.equal(tierOf('reuters.com'), 2); assert.equal(tierOf('randomblog.net'), 3);
  assert.ok(jaccard(shingles('Fed cuts rates by a quarter point'), shingles('Fed cuts rates by quarter point, signals pause')) > 0.4);
  const book = createNewsBook();
  const now = Date.UTC(2026, 11, 29, 16);
  const a = book.add({ title: 'Fed cuts interest rates by a quarter point', url: 'https://reuters.com/a', domain: 'reuters.com', publishedAt: now - 2 * H }, now);
  const b = book.add({ title: 'Fed cuts interest rates by a quarter point amid split vote', url: 'https://cnbc.com/b', domain: 'cnbc.com', publishedAt: now - 3 * H }, now);
  assert.equal(a.id, b.id, 'same story');
  const v = book.view(a, now);
  assert.equal(v.repeats, 2); assert.equal(v.sources, 2); assert.equal(v.originalAt, now - 3 * H); assert.equal(v.freshness, 'new');
  const old = book.add({ title: 'Senate passes stopgap spending bill', url: 'https://apnews.com/c', publishedAt: now - 40 * H }, now);
  assert.equal(book.view(old, now).freshness, 'recycled');
  const pts = [{ t: now - 4 * H, mid: 40 }, { t: now - 2.5 * H, mid: 55 }, { t: now - H, mid: 70 }];
  const r = reactionOf(pts, now - 3 * H, { now, implied: 'yes', midNow: 90 });
  assert.equal(r.before, 40); assert.equal(r.move, 50); near(r.incorporated, 50 / 60, 1e-3); assert.equal(r.verdict, 'partly');
  assert.equal(reactionOf(pts, now - 3 * H, { now, implied: 'yes', midNow: 97 }).verdict, 'priced');
  assert.equal(reactionOf([], now - 3 * H, { now }).known, false);
});

test('resolution: ambiguity flags', () => {
  const clear = analyzeRules({ venue: 'kalshi', rulesPrimary: 'If the BLS-reported CPI for November 2026 is above 0.3%, then the market resolves to Yes. Source: Bureau of Labor Statistics.', sources: [{ name: 'BLS', url: 'https://bls.gov' }] });
  assert.equal(clear.level, 'low');
  const murky = analyzeRules({ venue: 'polymarket', description: 'This market resolves Yes if credible reporting indicates the deal is substantially complete, at the sole discretion of the market team. The resolution source will be a consensus of credible reporting.' });
  assert.equal(murky.level, 'high');
  assert.ok(murky.flags.some((f) => f.key === 'discretion'));
  assert.equal(analyzeRules({ venue: 'kalshi' }).level, 'unknown');
});

const book = (bids, asks, at = Date.now()) => ({ bids: bids.map(([price, size]) => ({ price, size })), asks: asks.map(([price, size]) => ({ price, size })), observedAt: at });

test('execution: walking the book with fees', () => {
  const b = book([[48, 1000], [47, 2000]], [[50, 400], [51, 2000], [55, 5000]]);
  const f = fillFor(b, 'yes', 500, { venue: 'kalshi', fee: { multiplier: 1 } });
  assert.ok(f.ok && f.filled);
  assert.equal(f.bestCents, 50);
  assert.ok(f.avgCents > 50 && f.avgCents < 51);
  assert.ok(f.feesUsd > 0 && f.allInCents > f.avgCents);
  const no = fillFor(b, 'no', 200, { venue: 'kalshi', fee: { multiplier: 1 } });
  assert.equal(no.bestCents, 52); // 100 − best Yes bid
  const q = executionQuality(b, 'yes', { venue: 'kalshi', fee: { multiplier: 1 } });
  assert.ok(['A', 'B', 'C'].includes(q.grade));
  assert.equal(executionQuality(book([], []), 'yes', { venue: 'kalshi' }).grade, 'F');
});

const mkCand = (over = {}) => {
  const now = Date.UTC(2026, 12 - 1, 29, 16);
  const b = book([[49, 5000], [48, 5000]], [[50, 5000], [51, 5000]], now);
  const exec = executionQuality(b, 'yes', { venue: 'kalshi', fee: { multiplier: 1 }, now });
  return {
    id: 'kalshi:X|yes', origin: 'ladder-curve', side: 'yes', now,
    market: { id: 'kalshi:X', venue: 'kalshi', ticker: 'X', label: 'Above 105', eventTitle: 'Index', category: 'Economics', bid: 49, ask: 50, mid: 49.5, closes: now + 3 * DAY, status: 'active', usd24: 20000 },
    estimates: [
      { engine: 'ladder-curve', family: 'cross-market', q: 0.62, lo: 0.6, hi: 0.64, status: 'validated', publishWeight: 0.8, weightRange: [0.7, 0.9], text: 'curve' },
      { engine: 'crypto-model', family: 'fundamental', q: 0.61, lo: 0.58, hi: 0.64, status: 'validated', publishWeight: 0.6, weightRange: [0.5, 0.7], text: 'model' },
    ],
    signals: [], news: [], execution: exec, resolution: analyzeRules({ venue: 'kalshi', rulesPrimary: 'Resolves Yes if the index is above 105 according to the official source.', sources: [{ name: 'Source', url: 'https://x.gov' }] }),
    dataQuality: { errors: [] }, invalidation: [], missing: [], ...over,
  };
};

test('scoring: combining families without double counting', () => {
  const pm = 0.5;
  const one = combine(pm, [{ engine: 'a', family: 'f1', q: 0.7, status: 'validated', publishWeight: 1 }]);
  near(one.p, 0.7, 1e-3);
  // Two engines of one family count once (the stronger).
  const same = combine(pm, [{ engine: 'a', family: 'f1', q: 0.7, status: 'validated', publishWeight: 1 }, { engine: 'b', family: 'f1', q: 0.7, status: 'validated', publishWeight: 0.5 }]);
  near(same.p, 0.7, 1e-3);
  // Two families with weight 1 each are capped at a total weight of 1.
  const two = combine(pm, [{ engine: 'a', family: 'f1', q: 0.7, status: 'validated', publishWeight: 1 }, { engine: 'b', family: 'f2', q: 0.7, status: 'validated', publishWeight: 1 }]);
  near(two.p, 0.7, 1e-3);
  // Experimental engines never move the published probability.
  const exp = combine(pm, [{ engine: 'a', family: 'f1', q: 0.9, status: 'experimental', publishWeight: 0 }]);
  assert.equal(exp.p, 0.5); assert.equal(exp.moved, false);
  const s = scoreCandidate(mkCand());
  assert.ok(s.probability.p > 0.55 && s.probability.moved);
  assert.ok(s.ev.perDollar > 0.08, JSON.stringify(s.ev));
  assert.equal(s.evidence.trustedFamilies, 2);
  assert.ok(s.rank > 0);
  assert.equal(expectedValue({ p: 0.6, lo: 0.6, hi: 0.6 }, 'yes', { ok: false }), null);
});

test('qualification and adversarial review: a clean candidate passes, a weak one does not', () => {
  const c = mkCand();
  const s = scoreCandidate(c);
  const q = qualify(c, s, { now: c.now });
  assert.ok(q.passed, JSON.stringify(q.gates.filter((g) => g.status !== 'pass')));
  const rv = review(c, s, { now: c.now });
  assert.ok(rv.passed, JSON.stringify(rv.challenges.filter((x) => x.verdict === 'fail')));
  assert.ok(rv.counterargument.length > 10 && rv.invalidation.length >= 2);
  // Experimental only: fails the validation gate, cannot be Top.
  const ce = mkCand({ estimates: c.estimates.map((e) => ({ ...e, status: 'experimental', publishWeight: 0 })) });
  const se = scoreCandidate(ce);
  const qe = qualify(ce, se, { now: ce.now });
  assert.ok(!qe.passed && qe.failed.includes('validated'));
  assert.equal(se.probability.p, ce.market.mid / 100);
  assert.ok(se.evExperimental.perDollar > 0.08);
  // Ambiguous rules: automatic rejection.
  const ca = mkCand({ resolution: analyzeRules({ venue: 'polymarket', description: 'Resolves at the sole discretion of the market team based on credible reporting.' }) });
  const qa = qualify(ca, scoreCandidate(ca), { now: ca.now });
  assert.ok(qa.rejects.some((r) => r.key === 'ambiguous'));
  // Already priced news: rejected.
  const cp = mkCand({ news: [{ id: 'n1', title: 'Official release', tier: 1, freshness: 'new', repeats: 1, sources: 1, reaction: { known: true, verdict: 'priced', incorporated: 0.95, move: 30, remaining: 2 } }] });
  assert.ok(qualify(cp, scoreCandidate(cp), { now: cp.now }).rejects.some((r) => r.key === 'already-priced'));
  // Suspended engine: fails validation gate.
  const qs = qualify(c, s, { now: c.now, suspended: new Set(['ladder-curve']) });
  assert.ok(qs.failed.includes('validated'));
  // Wide spread and thin book.
  const thin = executionQuality(book([[30, 10]], [[60, 10]], c.now), 'yes', { venue: 'kalshi', fee: { multiplier: 1 }, now: c.now });
  const ct = mkCand({ execution: thin });
  const qt = qualify(ct, scoreCandidate(ct), { now: ct.now });
  assert.ok(qt.rejects.some((r) => r.key === 'wide-spread') || qt.rejects.some((r) => r.key === 'illiquid'));
  assert.equal(GATES.minEdgePP, 5);
});

test('ledger: publish once, follow up, grade, suspend', () => {
  const L = createLedger({ modelVersion: 'test' });
  const t0 = Date.UTC(2026, 10, 1);
  const recs = [];
  for (let i = 0; i < 40; i++) {
    const r = L.publish({ market: { id: `kalshi:M${i}`, venue: 'kalshi', ticker: `M${i}`, label: 'x', eventTitle: 'e', event: `E${i}`, category: 'Crypto', closes: t0 + (i + 2) * DAY, mid: 50 }, side: 'yes', tier: i % 2 ? 'top' : 'developing', conviction: 'MEDIUM', execPriceCents: 52, p: 0.62, pLo: 0.58, pHi: 0.66, ev: 0.19, primaryEngine: 'crypto-model', engines: [], families: [] }, t0 + i * H);
    recs.push(r);
  }
  const again = L.publish({ market: { id: 'kalshi:M0', venue: 'kalshi', ticker: 'M0', closes: t0 + 2 * DAY, mid: 51 }, side: 'yes', tier: 'top', execPriceCents: 52, p: 0.62 }, t0 + 2 * H);
  assert.equal(again.id, recs[0].id, 'a live recommendation is not duplicated');
  assert.equal(again.tier, 'top'); assert.equal(again.evaluations, 2);
  assert.equal(L.due(t0 + 1.5 * H).filter((d) => d.h === 1).length, 1);
  // All lose: the engine is worse than the market and gets suspended after 30 resolved.
  for (const r of recs) L.resolve(r.id, { outcome: 'no', closePrice: 10, at: r.market.closes });
  const perf = performance(L);
  assert.equal(perf.all.resolved, 40); assert.equal(perf.all.winRate, 0);
  assert.ok(perf.all.roi.mean < -0.9); assert.ok(perf.all.maxDrawdownUsd <= -3900);
  assert.ok(perf.all.brier.diff > 0);
  assert.ok(suspensions([...L.recs.values()]).some((x) => x.key === 'crypto-model'));
  // Losers are kept.
  assert.equal(L.list({ limit: 1000 }).length, 40);
});

test('validation: a skilled engine is validated, a noisy one is not, chronologically', () => {
  const r = rng(9);
  const make = (skill) => {
    const rows = [];
    const t0 = Date.UTC(2026, 6, 1);
    for (let e = 0; e < 220; e++) {
      const closes = t0 + e * 4 * H;
      for (let j = 0; j < 3; j++) {
        const zTrue = (r() - 0.5) * 4;
        const pTrue = 1 / (1 + Math.exp(-zTrue));
        const y = r() < pTrue ? 1 : 0;
        const pm = 1 / (1 + Math.exp(-(zTrue + (r() - 0.5) * 2.5)));
        const q = skill ? pTrue * 0.9 + 0.05 : 1 / (1 + Math.exp(-(Math.log(pm / (1 - pm)) + (r() - 0.5) * 3)));
        rows.push({ venue: 'kalshi', market: `M${e}-${j}`, event: `E${e}`, category: 'Crypto', closes, t: closes - 6 * H, pm, q, y, bid: pm * 100 - 1, ask: pm * 100 + 1 });
      }
    }
    return rows;
  };
  const good = evaluateEngine(make(true), { name: 'good' });
  assert.equal(good.status, 'validated', JSON.stringify(good.reasons));
  assert.ok(good.publishWeight > 0.3);
  const bad = evaluateEngine(make(false), { name: 'bad' });
  assert.notEqual(bad.status, 'validated');
  assert.equal(bad.publishWeight, 0);
  const small = evaluateEngine(make(true).slice(0, 30), { name: 'small' });
  assert.equal(small.status, 'experimental');
  near(blend(0.5, 0.8, 0), 0.5, 1e-9); near(blend(0.5, 0.8, 1), 0.8, 1e-3);
  assert.ok(fitWeight(make(true).map((x) => ({ ...x, w: 1 }))) > 0.3);
});

test('latency: episode fractions, half-life and tradable windows', () => {
  const T = Date.UTC(2026, 11, 10, 13, 30);
  const M = 60e3;
  const pts = [];
  for (let m = -30; m <= 240; m++) {
    const mid = m < 0 ? 40 : 40 + 20 * (1 - Math.exp(-m / 10)); // half-life ≈ 7 min
    pts.push({ t: T + m * M, bid: mid - 0.5, ask: mid + 0.5 });
  }
  const e = episodeOf(pts, T);
  assert.ok(e.ok && e.material);
  assert.ok(e.halfLifeMin >= 6 && e.halfLifeMin <= 8, String(e.halfLifeMin));
  assert.ok(e.fractions[1] < 0.15 && e.fractions[60] > 0.99);
  assert.equal(e.windows[5].tradable, true);
  const flat = episodeOf(pts.map((p) => ({ ...p, bid: 39.5, ask: 40.5 })), T);
  assert.equal(flat.material, false);
  assert.equal(episodeOf(pts.map((p) => ({ ...p, bid: 95, ask: 96 })), T).ok, false);
  const agg = aggregate(Array.from({ length: 9 }, (_, i) => ({ type: 'CPI release', releaseAt: T + i * DAY, result: e })));
  assert.equal(agg[0].material, 9);
  assert.equal(verdictOf(agg).status, 'window');
  assert.equal(verdictOf(aggregate([{ type: 'CPI release', releaseAt: T, result: e }])).status, 'insufficient');
});
