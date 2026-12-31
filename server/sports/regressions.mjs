// Permanent regression tests for sports reasoning. Each case is data plus an expectation, run against the
// live code every research cycle and in the test suite. Seed cases ship with the code; confirmed failures
// (owner "Contextual Error" reports and automatic consistency blocks) add more, stored append-only in the
// DIINE Lab database.
//
// Case types:
//   consistency    DIINE probabilities on a game's contracts → the checker must find the violation, and the
//                  sports game model fitted to the same prices must not reproduce it.
//   discrepancy    one estimate against the game's prices → the sanity checker must hold it for investigation.
//   mixed-ladder   a Kalshi event holding two teams' "wins by over" strikes → the generic strike-ladder
//                  engine must refuse it (no curve, no "arbitrage").
//   interpretation one contract → the expected outcome set.
//   suppress       a full sanity-checker input captured when the owner reported an error → must not pass.
//   manual         a reported error DIINE can't turn into an automatic test; listed for review.
import { interpretKalshi } from './contracts.mjs';
import { checkProbabilities } from './consistency.mjs';
import { fitGame } from './model.mjs';
import { evaluate } from './sanity.mjs';
import { gamePhase } from './live.mjs';
import { buildLadder, monotoneArbs } from '../research/ladder.mjs';

const RULES_SPREAD = (team, k) => `If ${team} wins the Baltimore at Cincinnati professional football game by more than ${k} points, then the market resolves to Yes. All scoring in overtime periods counts toward the final margin.`;
const RULES_GAME = (team) => `If ${team} wins the Baltimore at Cincinnati professional football game, then the market resolves to Yes. The game resolves after all overtime periods.`;
const m = (ticker, event, label, bid, ask, k, rules) => ({ ticker, event, label, bid, ask, strikeType: k == null ? null : 'greater', floorStrike: k ?? null, rulesPrimary: rules, status: 'active' });
// The Baltimore at Cincinnati game as Kalshi listed it: Baltimore about 17% to win outright.
const EV_G = 'KXNFLGAME-26DEC31BALCIN';
const EV_S = 'KXNFLSPREAD-26DEC31BALCIN';
export const BALTIMORE_MARKETS = [
  m(`${EV_G}-BAL`, EV_G, 'Baltimore', 16, 18, null, RULES_GAME('Baltimore')),
  m(`${EV_G}-CIN`, EV_G, 'Cincinnati', 82, 84, null, RULES_GAME('Cincinnati')),
  m(`${EV_S}-BAL3`, EV_S, 'Baltimore wins by over 2.5 Points', 11, 13, 2.5, RULES_SPREAD('Baltimore', 2.5)),
  m(`${EV_S}-BAL6`, EV_S, 'Baltimore wins by over 5.5 Points', 7, 9, 5.5, RULES_SPREAD('Baltimore', 5.5)),
  m(`${EV_S}-CIN3`, EV_S, 'Cincinnati wins by over 2.5 Points', 70, 72, 2.5, RULES_SPREAD('Cincinnati', 2.5)),
  m(`${EV_S}-CIN6`, EV_S, 'Cincinnati wins by over 5.5 Points', 57, 59, 5.5, RULES_SPREAD('Cincinnati', 5.5)),
  m(`${EV_S}-CIN10`, EV_S, 'Cincinnati wins by over 9.5 Points', 41, 43, 9.5, RULES_SPREAD('Cincinnati', 9.5)),
  m(`${EV_S}-CIN14`, EV_S, 'Cincinnati wins by over 13.5 Points', 27, 29, 13.5, RULES_SPREAD('Cincinnati', 13.5)),
];

export const SEED_CASES = [
  {
    id: 'sx-baltimore-internal', kind: 'regression', source: 'seed', category: 'math', league: 'NFL', marketKind: 'margin', game: 'NFL:26DEC31BALCIN', market: `kalshi:${EV_S}-BAL3`,
    title: 'Baltimore: 43% to win by 3+ cannot sit beside a lower probability of winning outright',
    data: { type: 'consistency', teams: ['BAL', 'CIN'], markets: BALTIMORE_MARKETS, probabilities: { [`${EV_S}-BAL3`]: 0.43, [`${EV_G}-BAL`]: 0.17 }, expect: 'violation', note: 'DIINE once estimated 43% for Baltimore winning by over 2.5 while Kalshi priced Baltimore at about 17% to win at all.' },
  },
  {
    id: 'sx-baltimore-external', kind: 'regression', source: 'seed', category: 'unsupported', league: 'NFL', marketKind: 'margin', game: 'NFL:26DEC31BALCIN', market: `kalshi:${EV_S}-BAL3`,
    title: 'Baltimore: a 43% estimate against a 17% moneyline is held for investigation before publication',
    data: { type: 'discrepancy', teams: ['BAL', 'CIN'], markets: BALTIMORE_MARKETS, target: `${EV_S}-BAL3`, p: 0.43, gameDate: 'future', expect: 'investigate' },
  },
  {
    id: 'sx-baltimore-ladder', kind: 'regression', source: 'seed', category: 'spread', league: 'NFL', marketKind: 'margin', game: 'NFL:26DEC31BALCIN', market: `kalshi:${EV_S}-BAL3`,
    title: 'Baltimore: one team’s spread strikes are never read as the other team’s ladder',
    data: { type: 'mixed-ladder', orders: [[2, 4, 3, 5, 6, 7], [7, 6, 5, 4, 3, 2]], markets: BALTIMORE_MARKETS, expect: 'refuse' },
  },
  {
    id: 'sx-spread-sides', kind: 'regression', source: 'seed', category: 'spread', league: 'NFL', marketKind: 'margin', game: 'NFL:26DEC31BALCIN', market: `kalshi:${EV_S}-CIN10`,
    title: '“Cincinnati wins by over 9.5” is Cincinnati’s margin ≥ 10, not Baltimore’s',
    data: { type: 'interpretation', teams: ['BAL', 'CIN'], market: BALTIMORE_MARKETS[6], expect: { variable: 'margin:game:included', set: [null, -10] } },
  },
];

const ser = (x) => (x === Infinity || x === -Infinity ? null : x);
// Run one case. Returns { pass, text, detail }.
export function runCase(cs, { now = Date.now() } = {}) {
  const d = cs.data || {};
  try {
    if (d.type === 'consistency') {
      const items = d.markets.map((x) => ({ c: interpretKalshi(x, { teams: d.teams }), mid: (x.bid + x.ask) / 2, spread: x.ask - x.bid, bid: x.bid, ask: x.ask }));
      const own = items.filter((x) => d.probabilities[x.c.ticker] != null).map((x) => ({ c: x.c, p: d.probabilities[x.c.ticker] }));
      const chk = checkProbabilities(own);
      const fit = fitGame(items[0].c.league, items);
      const coherent = fit.ok ? checkProbabilities(items.filter((x) => fit.probs.get(x.c.market)).map((x) => ({ c: x.c, p: fit.probs.get(x.c.market).q }))) : { ok: true, violations: [] };
      const pass = !chk.ok && coherent.ok;
      return { pass, text: pass ? `Blocked: ${chk.violations[0].text} The game model’s own ${fit.ok ? fit.probs.size : 0} probabilities are consistent.` : chk.ok ? 'The checker did not flag the inconsistent probabilities.' : `The game model itself produced inconsistent probabilities: ${coherent.violations.map((v) => v.text).join(' ')}`, detail: { violations: chk.violations, modelViolations: coherent.violations } };
    }
    if (d.type === 'discrepancy') {
      const items = d.markets.map((x) => ({ c: interpretKalshi(x, { teams: d.teams }), mid: (x.bid + x.ask) / 2, spread: x.ask - x.bid, bid: x.bid, ask: x.ask, observedAt: now }));
      const t = items.find((x) => x.c.ticker === d.target);
      const date = d.gameDate === 'future' ? new Date(now + 3 * 864e5).toISOString().slice(0, 10) : d.gameDate;
      const fit = fitGame(t.c.league, items);
      const r = evaluate({ c: t.c, p: d.p, side: 'yes', model: { label: 'Test estimate', status: 'validated', league: t.c.league, kind: t.c.kind, graded: 500, games: 250, record: { diff: -0.01, lo: -0.02, hi: -0.001 } }, quote: { bid: t.bid, ask: t.ask, mid: t.mid, observedAt: now }, items, own: [{ c: t.c, p: d.p }], fit, phase: gamePhase({ date, sport: t.c.sport, now }), now });
      const pass = r.status === 'investigate' && !!r.investigation && !r.ok;
      return { pass, text: pass ? `Held for investigation even with a model marked validated: ${r.investigation.question} Likely origin: ${r.investigation.likelyOrigin}.` : `Expected an investigation, got “${r.statusLabel}”.`, detail: { status: r.status, failed: r.failed, investigation: r.investigation } };
    }
    if (d.type === 'mixed-ladder') {
      const bad = [];
      for (const order of d.orders) {
        const ms = order.map((i) => d.markets[i]);
        const l = buildLadder(ms);
        const arbs = l.ok ? monotoneArbs(l) : [];
        if (l.ok || arbs.length) bad.push({ order, ok: l.ok, arbs: arbs.length });
      }
      return { pass: !bad.length, text: bad.length ? `The strike-ladder engine accepted a mixed-team event (${bad.length} order${bad.length === 1 ? '' : 's'}).` : 'The strike-ladder engine refuses an event that mixes two teams’ strikes, in every market order tried.', detail: { bad } };
    }
    if (d.type === 'interpretation') {
      const c = interpretKalshi(d.market, { teams: d.teams });
      const got = { variable: c.variable, set: (c.set || []).map(ser) };
      const pass = c.ok && got.variable === d.expect.variable && JSON.stringify(got.set) === JSON.stringify(d.expect.set);
      return { pass, text: pass ? `${c.text}: ${got.variable} ${JSON.stringify(got.set)} as expected.` : `Read as ${JSON.stringify(got)}, expected ${JSON.stringify(d.expect)}.`, detail: got };
    }
    if (d.type === 'suppress') {
      const inp = reviveInput(d.input, now);
      const r = evaluate(inp);
      return { pass: !r.ok, text: !r.ok ? `Still suppressed (${r.statusLabel.toLowerCase()}: ${r.failed.join(', ') || r.tierNote || ''}).` : 'The same inputs would now pass every check.', detail: { status: r.status, failed: r.failed } };
    }
    if (d.type === 'manual') return { pass: null, text: 'Recorded for review: no automatic test could be built from this report.', detail: null };
    return { pass: null, text: `Unknown case type ${d.type}.`, detail: null };
  } catch (err) {
    return { pass: false, text: `The case failed to run: ${err.message}`, detail: null };
  }
}

// A captured sanity input (contracts as raw markets, so the current interpretation code is what's tested).
export function captureInput(inp) {
  return {
    markets: inp.items.map((x) => ({ raw: x.raw, bid: x.bid, ask: x.ask, mid: x.mid })), teams: inp.c.teams, target: inp.c.ticker, p: inp.p, side: inp.side,
    model: inp.model, quote: inp.quote, own: (inp.own || []).map((x) => ({ ticker: x.c.ticker, p: x.p })), phase: inp.phase, book: inp.book, capturedAt: Date.now(),
  };
}
function reviveInput(s, now) {
  const items = s.markets.filter((x) => x.raw).map((x) => ({ c: interpretKalshi(x.raw, { teams: s.teams }), raw: x.raw, bid: x.bid, ask: x.ask, mid: x.mid, spread: x.ask != null && x.bid != null ? x.ask - x.bid : null, observedAt: s.quote && s.quote.observedAt }));
  const t = items.find((x) => x.c.ticker === s.target) || items[0];
  const own = (s.own || []).map((o) => ({ c: (items.find((x) => x.c.ticker === o.ticker) || {}).c, p: o.p })).filter((o) => o.c);
  // Time-dependent checks are evaluated as of the capture.
  return { c: t.c, p: s.p, side: s.side, model: s.model, quote: s.quote || {}, items, own, fit: fitGame(t.c.league, items), phase: s.phase, book: s.book, now: s.capturedAt || now };
}
