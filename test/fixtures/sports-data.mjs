// Test fixture for DIINE's sports engine (loaded by mock-venues.mjs when MOCK_SPORTS=1). Synthetic data only,
// generated relative to the mock's start time:
// - Baltimore at Cincinnati tomorrow (Eastern): Kalshi winner, spread and total events priced as one
//   coherent game (Baltimore about 17% to win), the shape that the old strike-ladder engine misread.
// - Pittsburgh at Cleveland tomorrow: a planted structural inconsistency, "Pittsburgh wins by over 6.5"
//   bid at 50¢ while "Pittsburgh wins by over 2.5" (which happens whenever it does) is offered at 42¢.
// - Los Angeles at Boston today, start time unknown: must be suspended.
// - 90 settled KXNFLGAME games among eight teams over the last 120 days (hidden strengths, home edge) for
//   the Elo model.
// - The Odds API: three bookmakers pricing both NFL games (moneyline, spread, total).
export function sportsData(NOW) {
  const H = 3600e3; const D = 24 * H;
  const iso = (t) => new Date(t).toISOString();
  const d4 = (c) => (c / 100).toFixed(4);
  const etDay = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
  const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const code = (t) => { const d = etDay(t); return `${d.slice(2, 4)}${MON[Number(d.slice(5, 7)) - 1]}${d.slice(8, 10)}`; };
  const tomorrow = code(NOW + D); const today = code(NOW);
  const tomorrowStart = Date.parse(`${etDay(NOW + D)}T18:00:00Z`);
  const series = [
    { ticker: 'KXNFLGAME', title: 'Pro football game', category: 'Sports', fee_type: 'quadratic', fee_multiplier: 1, settlement_sources: [] },
    { ticker: 'KXNFLSPREAD', title: 'Pro football spread', category: 'Sports', fee_type: 'quadratic', fee_multiplier: 1, settlement_sources: [] },
    { ticker: 'KXNFLTOTAL', title: 'Pro football total points', category: 'Sports', fee_type: 'quadratic', fee_multiplier: 1, settlement_sources: [] },
    { ticker: 'KXNBAGAME', title: 'Pro basketball game', category: 'Sports', fee_type: 'quadratic', fee_multiplier: 1, settlement_sources: [] },
  ];
  const mk = (ticker, event, label, bid, ask, extra = {}) => ({
    ticker, event_ticker: event, status: 'active', yes_sub_title: label, market_type: 'binary',
    yes_bid_dollars: d4(bid), yes_ask_dollars: d4(ask), yes_bid_size_fp: '2000.00', yes_ask_size_fp: '2000.00', previous_yes_bid_dollars: d4(bid), previous_yes_ask_dollars: d4(ask),
    last_price_dollars: d4((bid + ask) / 2), volume_24h_fp: '40000.00', volume_fp: '300000.00', open_interest_fp: '50000.00', open_time: iso(NOW - 6 * D), close_time: iso(NOW + 4 * D), ...extra,
  });
  const gameRules = (team, game) => ({ rules_primary: `If ${team} wins the ${game} professional football game originally scheduled for ${etDay(NOW + D)}, then the market resolves to Yes. The game resolves after all overtime periods.` });
  const spreadRules = (team, k, game) => ({ strike_type: 'greater', floor_strike: k, rules_primary: `If ${team} wins the ${game} professional football game by more than ${k} points, then the market resolves to Yes. All scoring in overtime periods counts toward the final margin.` });
  const totalRules = (k, game) => ({ strike_type: 'greater', floor_strike: k, rules_primary: `If more than ${k} points are scored in the ${game} professional football game, then the market resolves to Yes. All statistics accumulated during regulation and overtime periods count.` });
  const ev = (ticker, seriesTicker, title, exclusive, markets) => ({ event_ticker: ticker, series_ticker: seriesTicker, title, mutually_exclusive: exclusive, markets });
  const BC = `${tomorrow}BALCIN`; const G1 = 'Baltimore at Cincinnati';
  const PC = `${tomorrow}PITCLE`; const G2 = 'Pittsburgh at Cleveland';
  const events = [
    ev(`KXNFLGAME-${BC}`, 'KXNFLGAME', G1, true, [mk(`KXNFLGAME-${BC}-BAL`, `KXNFLGAME-${BC}`, 'Baltimore', 16, 18, gameRules('Baltimore', G1)), mk(`KXNFLGAME-${BC}-CIN`, `KXNFLGAME-${BC}`, 'Cincinnati', 82, 84, gameRules('Cincinnati', G1))]),
    ev(`KXNFLSPREAD-${BC}`, 'KXNFLSPREAD', `${G1}: spread`, false, [
      ['BAL3', 'Baltimore', 2.5, 11, 13], ['BAL6', 'Baltimore', 5.5, 7, 9], ['CIN3', 'Cincinnati', 2.5, 70, 72], ['CIN6', 'Cincinnati', 5.5, 57, 59], ['CIN10', 'Cincinnati', 9.5, 41, 43], ['CIN14', 'Cincinnati', 13.5, 27, 29],
    ].map(([s, team, k, b, a]) => mk(`KXNFLSPREAD-${BC}-${s}`, `KXNFLSPREAD-${BC}`, `${team} wins by over ${k} Points`, b, a, spreadRules(team, k, G1)))),
    ev(`KXNFLTOTAL-${BC}`, 'KXNFLTOTAL', `${G1}: total points`, false, [[41, 40.5, 62, 64], [45, 44.5, 48, 50], [48, 47.5, 36, 38]].map(([s, k, b, a]) => mk(`KXNFLTOTAL-${BC}-${s}`, `KXNFLTOTAL-${BC}`, `Over ${k} points scored`, b, a, totalRules(k, G1)))),
    ev(`KXNFLGAME-${PC}`, 'KXNFLGAME', G2, true, [mk(`KXNFLGAME-${PC}-PIT`, `KXNFLGAME-${PC}`, 'Pittsburgh', 55, 57, gameRules('Pittsburgh', G2)), mk(`KXNFLGAME-${PC}-CLE`, `KXNFLGAME-${PC}`, 'Cleveland', 43, 45, gameRules('Cleveland', G2))]),
    ev(`KXNFLSPREAD-${PC}`, 'KXNFLSPREAD', `${G2}: spread`, false, [
      ['PIT3', 'Pittsburgh', 2.5, 40, 42], ['PIT7', 'Pittsburgh', 6.5, 50, 52], ['CLE3', 'Cleveland', 2.5, 30, 32], ['CLE7', 'Cleveland', 6.5, 17, 19],
    ].map(([s, team, k, b, a]) => mk(`KXNFLSPREAD-${PC}-${s}`, `KXNFLSPREAD-${PC}`, `${team} wins by over ${k} Points`, b, a, spreadRules(team, k, G2)))),
    ev(`KXNBAGAME-${today}LALBOS`, 'KXNBAGAME', 'Los Angeles L at Boston', true, [mk(`KXNBAGAME-${today}LALBOS-LAL`, `KXNBAGAME-${today}LALBOS`, 'Los Angeles L', 40, 42, { rules_primary: 'If Los Angeles L wins the game, the market resolves to Yes. Overtime counts.' }), mk(`KXNBAGAME-${today}LALBOS-BOS`, `KXNBAGAME-${today}LALBOS`, 'Boston', 58, 60, { rules_primary: 'If Boston wins the game, the market resolves to Yes. Overtime counts.' })]),
  ];
  // Settled games for Elo.
  let s = 5;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const strength = { BAL: -60, CIN: 120, PIT: 70, CLE: -40, KC: 140, BUF: 100, DAL: -20, PHI: 80 };
  const names = { BAL: 'Baltimore', CIN: 'Cincinnati', PIT: 'Pittsburgh', CLE: 'Cleveland', KC: 'Kansas City', BUF: 'Buffalo', DAL: 'Dallas', PHI: 'Philadelphia' };
  const teams = Object.keys(strength);
  const settled = [];
  for (let i = 0; i < 90; i++) {
    const t = NOW - (120 - i * 1.3) * D;
    const home = teams[Math.floor(rnd() * teams.length)]; let away = teams[Math.floor(rnd() * teams.length)];
    if (away === home) away = teams[(teams.indexOf(home) + 1) % teams.length];
    const pHome = 1 / (1 + 10 ** (-(strength[home] - strength[away] + 48) / 400));
    const homeWon = rnd() < pHome;
    const gc = `${code(t)}${away}${home}`; const et = `KXNFLGAME-${gc}`;
    const closed = (team, won) => ({ ...mk(`${et}-${team}`, et, names[team], 0, 0), status: 'settled', result: won ? 'yes' : 'no', close_time: iso(t + 4 * H) });
    settled.push({ event_ticker: et, series_ticker: 'KXNFLGAME', title: `${names[away]} at ${names[home]}`, mutually_exclusive: true, status: 'settled', markets: [closed(away, !homeWon), closed(home, homeWon)] });
  }
  // The Odds API.
  const book = (key, title, h2h, spread, total) => ({ key, title, last_update: iso(NOW - 10 * 60e3), markets: [
    { key: 'h2h', outcomes: h2h.map(([name, price]) => ({ name, price })) },
    { key: 'spreads', outcomes: spread.map(([name, price, point]) => ({ name, price, point })) },
    { key: 'totals', outcomes: total.map(([name, price, point]) => ({ name, price, point })) },
  ] });
  const odds = {
    americanfootball_nfl: [
      { id: 'g1', sport_key: 'americanfootball_nfl', commence_time: iso(tomorrowStart), home_team: 'Cincinnati Bengals', away_team: 'Baltimore Ravens', bookmakers: [
        book('draftkings', 'DraftKings', [['Baltimore Ravens', 380], ['Cincinnati Bengals', -500]], [['Baltimore Ravens', -110, 9.5], ['Cincinnati Bengals', -110, -9.5]], [['Over', -110, 44.5], ['Under', -110, 44.5]]),
        book('fanduel', 'FanDuel', [['Baltimore Ravens', 390], ['Cincinnati Bengals', -520]], [['Baltimore Ravens', -108, 9.5], ['Cincinnati Bengals', -112, -9.5]], [['Over', -112, 44.5], ['Under', -108, 44.5]]),
        book('betmgm', 'BetMGM', [['Baltimore Ravens', 375], ['Cincinnati Bengals', -500]], [['Baltimore Ravens', -110, 9.5], ['Cincinnati Bengals', -110, -9.5]], [['Over', -110, 44.5], ['Under', -110, 44.5]]),
      ] },
      { id: 'g2', sport_key: 'americanfootball_nfl', commence_time: iso(tomorrowStart + 3 * H), home_team: 'Cleveland Browns', away_team: 'Pittsburgh Steelers', bookmakers: [
        book('draftkings', 'DraftKings', [['Pittsburgh Steelers', -130], ['Cleveland Browns', 110]], [['Pittsburgh Steelers', -110, -1.5], ['Cleveland Browns', -110, 1.5]], [['Over', -110, 38.5], ['Under', -110, 38.5]]),
      ] },
    ],
  };
  return { series, events, settled, odds, tomorrow, today };
}
