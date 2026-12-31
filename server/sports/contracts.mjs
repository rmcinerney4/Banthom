// Contract interpretation: every sports market translated into a standard mathematical statement before
// any probability is computed. A contract that can't be read with certainty is "unverified" and DIINE
// abstains on it.
//
// The statement is a set on one outcome variable of one game:
//   margin  = score of team A − score of team B (A = the first team code alphabetically), over a stated
//             period and overtime basis; "Baltimore wins" is margin ≥ 1 if A is BAL, margin ≤ −1 if not;
//             "Baltimore wins by over 2.5" is margin ≥ 3; "Baltimore +7.5" is margin ≥ −7.
//   total   = both teams' points (goals, runs) over the period: "over 44.5" is total ≥ 45.
//   teamtotal:<team>, prop:<player>:<stat>, and winner-only variables for sports with no score margin.
// Sets are integer intervals [lo, hi] (scores are whole numbers), so containment and disjointness are
// exact: "wins by 10+" ⊂ "wins by 3+" ⊂ "wins" ⊂ "covers +7.5".
//
// Kalshi is read from its series and ticker structure (KX<LEAGUE><TYPE>-<YYMONDD><TEAMS>-<SUFFIX>), the
// strike fields and the rules text. Per Kalshi's contract terms, game winner, spread and total markets
// count overtime (football, basketball) and extra innings (baseball); rules that say "regulation" or name
// a half or quarter are read as such. Hockey and soccer winners are kept on their own variable because
// shootouts and three-way results make their relation to goal margins sport-specific.

export const LEAGUES = {
  NFL: { sport: 'football', label: 'NFL' }, NCAAF: { sport: 'football', label: 'College football' }, CFL: { sport: 'football', label: 'CFL' }, UFL: { sport: 'football', label: 'UFL' },
  NBA: { sport: 'basketball', label: 'NBA' }, WNBA: { sport: 'basketball', label: 'WNBA' }, NCAAMB: { sport: 'basketball', label: 'College basketball (men)' }, NCAAWB: { sport: 'basketball', label: 'College basketball (women)' },
  MLB: { sport: 'baseball', label: 'MLB' }, NHL: { sport: 'hockey', label: 'NHL' },
  EPL: { sport: 'soccer', label: 'Premier League' }, LALIGA: { sport: 'soccer', label: 'LaLiga' }, SERIEA: { sport: 'soccer', label: 'Serie A' }, BUNDESLIGA: { sport: 'soccer', label: 'Bundesliga' }, LIGUE1: { sport: 'soccer', label: 'Ligue 1' }, MLS: { sport: 'soccer', label: 'MLS' }, UCL: { sport: 'soccer', label: 'Champions League' }, UEL: { sport: 'soccer', label: 'Europa League' },
  ATP: { sport: 'tennis', label: 'ATP' }, WTA: { sport: 'tennis', label: 'WTA' }, UFC: { sport: 'mma', label: 'UFC' }, PFL: { sport: 'mma', label: 'PFL' },
};
const LEAGUE_RE = new RegExp(`^KX(${Object.keys(LEAGUES).sort((a, b) => b.length - a.length).join('|')})(.*)$`);
const MONTHS = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
// Kalshi type suffixes (after the league) and what they mean.
const TYPES = [
  [/^(GAME|MATCH|FIGHT|WINNER)$/, { kind: 'winner', period: 'game' }],
  [/^SPREAD$/, { kind: 'margin', period: 'game' }],
  [/^TOTAL$/, { kind: 'total', period: 'game' }],
  [/^TEAMTOTAL$/, { kind: 'teamtotal', period: 'game' }],
  [/^(1H|H1)(GAME|WINNER)$/, { kind: 'winner', period: '1H' }], [/^(1H|H1)SPREAD$/, { kind: 'margin', period: '1H' }], [/^(1H|H1)TOTAL$/, { kind: 'total', period: '1H' }],
  [/^(2H|H2)(GAME|WINNER)$/, { kind: 'winner', period: '2H' }], [/^(2H|H2)SPREAD$/, { kind: 'margin', period: '2H' }], [/^(2H|H2)TOTAL$/, { kind: 'total', period: '2H' }],
  [/^(1Q|Q1)(GAME|WINNER)$/, { kind: 'winner', period: 'Q1' }], [/^(1Q|Q1)SPREAD$/, { kind: 'margin', period: 'Q1' }], [/^(1Q|Q1)TOTAL$/, { kind: 'total', period: 'Q1' }],
  [/^(PTS|REB|AST|3PT|PRA|PASSYDS|RUSHYDS|RECYDS|REC|ANYTD|PASSTD|HR|HITS|TB|KS|RBI|SOG|GOALS|SAVES)$/, { kind: 'player', period: 'game' }],
];
const UNIT = { football: 'points', basketball: 'points', baseball: 'runs', hockey: 'goals', soccer: 'goals', tennis: 'sets', mma: 'rounds' };

export const seriesOf = (eventTicker) => String(eventTicker || '').split('-')[0];
export function leagueOf(series) {
  const m = LEAGUE_RE.exec(String(series || '').toUpperCase());
  return m ? { league: m[1], sport: LEAGUES[m[1]].sport, typeCode: m[2] } : null;
}
// Is this market a sports market? By series, or by the venue's category.
export const isSportsRow = (row) => !!(row && ((row.category && /^sports$/i.test(row.category)) || (row.venue === 'kalshi' && leagueOf(seriesOf(row.event)))));

// "26DEC31BALCIN" → { date: '2026-12-31', teamsCode: 'BALCIN', game: 2 if a doubleheader suffix }
export function gameCodeOf(eventTicker) {
  const parts = String(eventTicker || '').split('-');
  const code = parts[1] || '';
  const m = /^(\d{2})([A-Z]{3})(\d{2})(?:\d{4})?([A-Z]+?)(\d?)$/.exec(code);
  if (!m || !(m[2] in MONTHS)) return null;
  const date = new Date(Date.UTC(2000 + Number(m[1]), MONTHS[m[2]], Number(m[3])));
  if (Number.isNaN(date.getTime())) return null;
  return { code, date: date.toISOString().slice(0, 10), teamsCode: m[4], gameNo: m[5] || '' };
}
// The two team codes of a game, from the winner markets' suffixes when known, else from the title.
export function splitTeams(teamsCode, known = []) {
  for (const t of known) {
    if (teamsCode.startsWith(t) && teamsCode.length > t.length) return [t, teamsCode.slice(t.length)];
    if (teamsCode.endsWith(t) && teamsCode.length > t.length) return [teamsCode.slice(0, teamsCode.length - t.length), t];
  }
  return null;
}
const suffixOf = (ticker) => { const p = String(ticker || '').split('-'); return p.length >= 3 ? p[p.length - 1] : ''; };
const alphaOf = (s) => (/^([A-Z]+)/.exec(s) || [null, ''])[1];

function periodFromRules(text, fallback) {
  const t = String(text || '').toLowerCase();
  if (/first half|1st half/.test(t)) return { period: '1H', overtime: 'excluded' };
  if (/second half|2nd half/.test(t)) return { period: '2H', overtime: /overtime/.test(t) && !/excluding overtime|not count/.test(t) ? 'included' : 'unknown' };
  if (/first quarter|1st quarter/.test(t)) return { period: 'Q1', overtime: 'excluded' };
  if (/extra time|penalt|shootout/.test(t) && !/excluding (extra time|penalties)|not count/.test(t)) return { period: fallback, overtime: 'included' };
  if (/90 minutes|stoppage time|injury time/.test(t)) return { period: fallback, overtime: 'excluded' };
  if (/regulation(?! (and|or|plus) overtime)/.test(t) && !/including overtime|overtime periods? (count|are included)|all overtime|after all overtime/.test(t)) return { period: fallback, overtime: 'excluded' };
  if (/overtime|extra innings/.test(t)) return { period: fallback, overtime: /not count|excluding overtime|excluded/.test(t) ? 'excluded' : 'included' };
  return { period: fallback, overtime: 'unknown' };
}

// Interpret one Kalshi market. m: market detail (ticker, event, label, strikeType, floorStrike,
// capStrike, rulesPrimary, rulesSecondary). ctx: { title (event title), teams: [codeA, codeB] if known }.
export function interpretKalshi(m, ctx = {}) {
  const reasons = [];
  const series = seriesOf(m.event);
  const lg = leagueOf(series);
  if (!lg) return { ok: false, sports: false, reasons: ['Not a recognised sports series.'] };
  const gc = gameCodeOf(m.event);
  const base = { ok: false, sports: true, venue: 'kalshi', market: `kalshi:${m.ticker}`, ticker: m.ticker, event: m.event, series, league: lg.league, sport: lg.sport, unit: UNIT[lg.sport], label: m.label, reasons };
  const type = TYPES.find(([re]) => re.test(lg.typeCode));
  if (!lg.typeCode) return { ...base, kind: 'futures', gameKey: null, reasons: ['Season-long market: checked only against related futures.'] };
  if (!type) return { ...base, kind: 'other', reasons: [`Market type "${lg.typeCode}" is not one DIINE can read yet.`] };
  if (!gc) return { ...base, kind: type[1].kind, reasons: ['The game could not be identified from the ticker.'] };
  const { kind } = type[1];
  const rules = `${m.rulesPrimary || ''} ${m.rulesSecondary || ''}`;
  const pr = periodFromRules(rules, type[1].period);
  if (type[1].period !== 'game' && pr.period !== type[1].period && pr.period !== 'game') reasons.push(`The ticker says ${type[1].period} but the rules say ${pr.period}.`);
  const period = type[1].period !== 'game' ? type[1].period : pr.period;
  // Football, basketball and baseball winner/spread/total markets count overtime on Kalshi unless the rules
  // say regulation; when the rules don't mention it, that default is used and noted.
  let overtime = pr.overtime;
  if (overtime === 'unknown' && period === 'game' && ['football', 'basketball', 'baseball'].includes(lg.sport)) { overtime = 'included'; reasons.push('Overtime basis not stated in the rules text read; Kalshi’s published terms for this sport count overtime.'); }
  if (overtime === 'unknown' && period === 'game') reasons.push('Overtime basis unknown: the rules text does not say whether overtime, extra time or a shootout counts.');
  const gameKey = `${lg.league}:${gc.code}`;
  const teams = ctx.teams || null;
  const out = { ...base, kind, period, overtime, gameKey, date: gc.date, teamsCode: gc.teamsCode, teams, title: ctx.title || null, rulesRead: !!String(m.rulesPrimary || '').trim() };
  const sfx = suffixOf(m.ticker);
  const k = Number.isFinite(m.floorStrike) ? m.floorStrike : Number.isFinite(m.capStrike) ? m.capStrike : null;
  const strict = m.strikeType === 'greater' || m.strikeType === 'less';
  const above = m.strikeType === 'greater' || m.strikeType === 'greater_or_equal';
  const below = m.strikeType === 'less' || m.strikeType === 'less_or_equal';
  // Lower bound for "more than k" / "at least k" on an integer score.
  const lowFor = (x, isStrict) => (isStrict ? Math.floor(x) + 1 : Math.ceil(x));
  const highFor = (x, isStrict) => (isStrict ? Math.ceil(x) - 1 : Math.floor(x));
  const basis = `${period}:${overtime}`;
  if (kind === 'winner') {
    const team = sfx;
    // Winning is a margin statement on the same basis as the spreads (soccer: the regulation result, with a
    // draw at margin 0; hockey: overtime and shootout counted only when the rules say so). Tennis and MMA
    // have no score margin DIINE models, so their winners stay on a variable of their own.
    const v = ['tennis', 'mma'].includes(lg.sport) ? `winner:${basis}` : `margin:${basis}`;
    if (team === 'TIE' || team === 'DRAW') {
      if (!teams) return { ...out, reasons: [...reasons, 'Teams unknown.'] };
      return { ...out, ok: true, team: null, variable: v, set: [0, 0], text: 'Tie (draw)' };
    }
    if (!teams || !teams.includes(team)) return { ...out, team, reasons: [...reasons, 'The team code could not be matched to the game.'] };
    const isA = team === teams[0];
    return { ...out, ok: true, team, variable: v, set: isA ? [1, Infinity] : [-Infinity, -1], text: `${team} wins${period !== 'game' ? ` the ${period}` : ''}${overtime === 'excluded' ? ' (regulation)' : ''}` };
  }
  if (kind === 'margin') {
    const team = alphaOf(sfx);
    if (!teams || !teams.includes(team)) return { ...out, team, reasons: [...reasons, 'The team in the spread market could not be matched to the game.'] };
    if (k == null || !(above || below)) return { ...out, team, reasons: [...reasons, 'No strike, so the line is unknown.'] };
    const isA = team === teams[0];
    // "<team> wins by over k": team margin ≥ lowFor(k). In A's terms: M ≥ L for A, M ≤ −L for B.
    let set;
    if (above) { const L = lowFor(k, strict); set = isA ? [L, Infinity] : [-Infinity, -L]; } else { const U = highFor(k, strict); set = isA ? [-Infinity, U] : [-U, Infinity]; }
    const line = above ? `${strict ? 'over' : 'at least'} ${k}` : `${strict ? 'under' : 'at most'} ${k}`;
    return { ...out, ok: true, team, line: k, variable: `margin:${basis}`, set, text: `${team} wins by ${line}` };
  }
  if (kind === 'total' || kind === 'teamtotal') {
    if (k == null || !(above || below)) return { ...out, reasons: [...reasons, 'No strike, so the line is unknown.'] };
    const team = kind === 'teamtotal' ? alphaOf(sfx) : null;
    if (kind === 'teamtotal' && (!teams || !teams.includes(team))) return { ...out, reasons: [...reasons, 'The team in the team-total market could not be matched.'] };
    const set = above ? [lowFor(k, strict), Infinity] : [-Infinity, highFor(k, strict)];
    return { ...out, ok: true, team, line: k, variable: kind === 'total' ? `total:${basis}` : `teamtotal:${team}:${basis}`, set, text: `${team ? `${team} ` : ''}total ${above ? (strict ? 'over' : 'at least') : (strict ? 'under' : 'at most')} ${k}` };
  }
  if (kind === 'player') {
    if (k == null || !(above || below)) return { ...out, reasons: [...reasons, 'No strike, so the line is unknown.'] };
    // One player's lines share the event and the suffix's letters; anything else is kept apart.
    const who = alphaOf(sfx);
    if (!who) return { ...out, reasons: [...reasons, 'The player could not be identified from the ticker.'] };
    const set = above ? [lowFor(k, strict), Infinity] : [-Infinity, highFor(k, strict)];
    return { ...out, ok: true, player: who, line: k, variable: `prop:${m.event}:${who}:${lg.typeCode}:${basis}`, set, text: `${m.label || who} ${lg.typeCode} ${above ? (strict ? 'over' : 'at least') : (strict ? 'under' : 'at most')} ${k}` };
  }
  return { ...out, reasons: [...reasons, 'Not interpreted.'] };
}

// Set relations on integer intervals.
export const subset = (a, b) => a[0] >= b[0] && a[1] <= b[1];
export const disjoint = (a, b) => a[1] < b[0] || b[1] < a[0];

// Season-long contracts ("wins the Super Bowl", "wins the AFC", "makes the playoffs") as a stage reached by
// one team in one season: stage ≥ 3 (champion) ⊆ stage ≥ 2 (reaches the final) ⊆ stage ≥ 1 (playoffs).
// Read from the event title and the market label only, so these contracts are checked against each other
// (championship ≤ reaching the final) and never used for a recommendation.
const STAGE_PATTERNS = [
  [/super bowl/i, 'NFL', 3], [/\b(afc|nfc)\b.*(champion|championship|title|winner)|win the (afc|nfc)\b/i, 'NFL', 2],
  [/nba (finals|champion|championship|title)/i, 'NBA', 3], [/stanley cup/i, 'NHL', 3], [/world series/i, 'MLB', 3],
  [/\b(al|nl|american league|national league)\b.*(pennant|champion)/i, 'MLB', 2], [/wnba (finals|champion|championship)/i, 'WNBA', 3],
  [/(eastern|western) conference.*(champion|finals|title|winner)/i, null, 2], [/conference (champion|title|winner)/i, null, 2],
  [/make (the )?(\w+ )?playoffs|playoff (berth|appearance)|qualify for the playoffs/i, null, 1],
  [/\b(champion|championship|title)\b/i, null, 3],
];
const normName = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
export function interpretFutures(event, market) {
  const lg = leagueOf(event.series || seriesOf(event.ticker));
  const title = `${event.title || ''} ${event.sub || ''}`;
  const hit = STAGE_PATTERNS.find(([re]) => re.test(title));
  if (!hit) return { ok: false, reasons: ['The season-long contract’s stage could not be read from its title.'] };
  const league = hit[1] || (lg && lg.league);
  if (!league) return { ok: false, reasons: ['League unknown.'] };
  const season = String(event.ticker || '').split('-')[1] || '';
  const team = normName(market.label);
  if (!team || !season) return { ok: false, reasons: ['Team or season unknown.'] };
  return { ok: true, sports: true, kind: 'futures', venue: 'kalshi', market: `kalshi:${market.ticker}`, ticker: market.ticker, event: event.ticker, league, season, team, stage: hit[2], overtime: 'n/a', gameKey: `${league}:season:${season}`, variable: `stage:${league}:${season}:${team}`, set: [hit[2], Infinity], text: `${market.label}: ${['', 'makes the playoffs', 'reaches the final', 'wins the title'][hit[2]]}`, label: market.label };
}
// Team names across events differ ("Baltimore" vs "Baltimore Ravens"): one canonical name per team when
// exactly one other name extends it word by word; ambiguous names are left apart.
export function canonicalTeams(items) {
  const names = [...new Set(items.map((x) => x.c.team))];
  const canon = new Map();
  for (const n of names) {
    const ext = names.filter((m) => m !== n && (m.startsWith(`${n} `) || n.startsWith(`${m} `)));
    const short = [n, ...ext].sort((a, b) => a.length - b.length)[0];
    canon.set(n, ext.length <= 1 ? short : n);
  }
  return items.map((x) => (canon.get(x.c.team) !== x.c.team ? { ...x, c: { ...x.c, team: canon.get(x.c.team), variable: `stage:${x.c.league}:${x.c.season}:${canon.get(x.c.team)}` } } : x));
}
