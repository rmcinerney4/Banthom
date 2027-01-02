// Test fixture: a stand-in for the Kalshi and Polymarket public APIs, used by the integration tests and
// browser checks (never by the production server). All data is synthetic and generated at start-up,
// relative to the current time, with a few planted scenarios:
// - Polymarket 501: a wallet first seen two days ago buys $40,000 of Yes at 30¢ twelve hours ago; seven
//   hours later the price jumps 30¢ → 55¢ (positioned ahead of a repricing).
// - Kalshi KXTXSEN-26-R: one order of 40,000 Yes contracts at 34¢ fourteen hours ago, then the price
//   jumps 34¢ → 48¢ and a burst of buying follows the jump.
// - Polymarket 1001: decided. The price jumped 40¢ → 98.5¢ twelve hours ago and dozens of wallets have
//   been buying Yes at 97–99¢ since (the pattern model 0.1 flagged as unusual).
// - Bitcoin above $100,000 on Dec 31: Kalshi's Yes ask (40¢) plus Polymarket's No (54¢) costs 94¢.
// - Polymarket event 9300 (best AI model): Yes bids across three outcomes sum to 104¢.
// - Resolved markets for the backtest: Kalshi KXCPI-26NOV-T3 (resolved Yes, positioned ahead of a jump)
//   and Polymarket 1101 (resolved No, decided a day before close and then bought at 97–99¢).
// Usage: node test/fixtures/mock-venues.mjs [kalshiPort=4999] [polymarketPort=4998]
import http from 'node:http';
import crypto from 'node:crypto';
import { researchData } from './research-data.mjs';
import { sportsData } from './sports-data.mjs';
import { radarData } from './radar-data.mjs';

const KPORT = Number(process.argv[2]) || 4999;
const PPORT = Number(process.argv[3]) || 4998;
const NOW = Date.now();
const H = 3600e3;
const D = 24 * H;
const iso = (t) => new Date(t).toISOString();
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const d4 = (c) => (c / 100).toFixed(4);
// The Fed meeting markets name the current month (the research tests link an FOMC statement from two hours
// ago to the market for this month's meeting).
const FED_MONTH = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'long' }).format(NOW);
const FED_YEAR = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric' }).format(NOW);

// ---------------------------------------------------------------- Kalshi
const kSeries = [
  { ticker: 'KXFED', title: 'Fed decision', category: 'Economics', fee_type: 'quadratic', fee_multiplier: 1, settlement_sources: [{ name: 'Federal Reserve', url: 'https://www.federalreserve.gov' }] },
  { ticker: 'KXTXSEN', title: 'Texas Senate', category: 'Elections', fee_type: 'quadratic', fee_multiplier: 1, settlement_sources: [] },
  { ticker: 'KXBTCMAXY', title: 'Bitcoin year end', category: 'Crypto', fee_type: 'quadratic', fee_multiplier: 1, settlement_sources: [] },
  { ticker: 'KXNBA', title: 'NBA games', category: 'Sports', fee_type: 'quadratic_with_maker_fees', fee_multiplier: 1, settlement_sources: [] },
];
const kMarket = (ticker, event, label, bid, ask, prevBid, prevAsk, vol24, oi, closes) => ({
  ticker, event_ticker: event, status: 'active', yes_sub_title: label, market_type: 'binary',
  yes_bid_dollars: d4(bid), yes_ask_dollars: d4(ask), yes_bid_size_fp: '300.00', yes_ask_size_fp: '300.00',
  previous_yes_bid_dollars: d4(prevBid), previous_yes_ask_dollars: d4(prevAsk), last_price_dollars: d4((bid + ask) / 2),
  volume_24h_fp: `${vol24}.00`, volume_fp: `${vol24 * 9}.00`, open_interest_fp: `${oi}.00`, open_time: iso(NOW - 60 * D), close_time: iso(closes),
  rules_primary: `If ${label} for ${event}, the market resolves to Yes.`, rules_secondary: '',
});
const kEvents = [
  { event_ticker: 'KXFED-26DEC', series_ticker: 'KXFED', title: `Fed decision in ${FED_MONTH} ${FED_YEAR}?`, mutually_exclusive: true, markets: [
    kMarket('KXFED-26DEC-CUT25', 'KXFED-26DEC', 'Cut 25bps', 61, 63, 60, 62, 30000, 90000, NOW + 8 * D),
    kMarket('KXFED-26DEC-HOLD', 'KXFED-26DEC', 'Hold', 35, 37, 36, 38, 22000, 70000, NOW + 8 * D),
  ] },
  { event_ticker: 'KXTXSEN-26', series_ticker: 'KXTXSEN', title: 'Texas Senate special election winner?', mutually_exclusive: true, markets: [
    kMarket('KXTXSEN-26-R', 'KXTXSEN-26', 'Republican', 47, 49, 33, 35, 220000, 60000, NOW + 40 * H),
  ] },
  { event_ticker: 'KXBTCMAXY-26DEC31', series_ticker: 'KXBTCMAXY', title: 'Bitcoin price on Dec 31, 2026?', mutually_exclusive: false, markets: [
    kMarket('KXBTCMAXY-26DEC31-T100000', 'KXBTCMAXY-26DEC31', '$100,000 or above', 38, 40, 37, 39, 50000, 120000, NOW + 22 * D),
  ] },
  { event_ticker: 'KXNBA-26DEC10LALBOS', series_ticker: 'KXNBA', title: 'Lakers vs Celtics', mutually_exclusive: true, markets: [
    kMarket('KXNBA-26DEC10LALBOS-LAL', 'KXNBA-26DEC10LALBOS', 'Lakers', 54, 56, 53, 55, 9000, 15000, NOW + 2 * D),
  ] },
];
// Research-engine scenarios (test/fixtures/research-data.mjs), only when MOCK_RESEARCH=1 so the other tests' counts hold.
const R = process.env.MOCK_RESEARCH === '1' ? researchData(NOW) : null;
if (R) { kSeries.push(...R.series); kEvents.push(...R.events); }
// Sports-engine scenarios (test/fixtures/sports-data.mjs), only when MOCK_SPORTS=1.
const SP = process.env.MOCK_SPORTS === '1' ? sportsData(NOW) : null;
if (SP) { kSeries.push(...SP.series); kEvents.push(...SP.events); }
const kMarkets = new Map(kEvents.flatMap((e) => e.markets.map((m) => [m.ticker, m])));
const kEventOf = (t) => kEvents.find((e) => e.event_ticker === t);
// MOCK_RESOLVE_S=n (research scenarios only): n seconds after start, the live Bitcoin ladder settles. Each
// strike resolves Yes if it is at or below the spot price, and the markets leave the active list, as on
// Kalshi, so the learning system has to find their outcomes.
if (R && Number(process.env.MOCK_RESOLVE_S) > 0) {
  setTimeout(() => {
    const e = kEventOf('KXBTCD-LIVE');
    for (const m of e.markets) { m.status = 'settled'; m.result = Number(m.floor_strike) <= R.spot ? 'yes' : 'no'; m.close_time = new Date().toISOString(); m.settlement_ts = new Date().toISOString(); }
    console.log(`[mock] KXBTCD-LIVE settled at spot ${Math.round(R.spot)}: ${e.markets.map((m) => `${m.floor_strike} ${m.result}`).join(', ')}`);
  }, Number(process.env.MOCK_RESOLVE_S) * 1000);
}

// Hourly candles for 7 days: [{t, bid, ask, vol}]
function kCandles(ticker) {
  const out = [];
  for (let h = 7 * 24; h >= 0; h--) {
    const t = Math.floor((NOW - h * H) / H) * H;
    let mid = { 'KXFED-26DEC-CUT25': 62, 'KXFED-26DEC-HOLD': 36, 'KXTXSEN-26-R': h <= 3 ? 48 : 34, 'KXBTCMAXY-26DEC31-T100000': 39, 'KXNBA-26DEC10LALBOS-LAL': 55 }[ticker] ?? 50;
    mid += ((h % 3) - 1) * 0.4;
    const vol = ticker === 'KXTXSEN-26-R' ? (h <= 24 ? 9000 : 900) : 400 + (h % 5) * 20;
    out.push({ end_period_ts: Math.floor(t / 1000), yes_bid: { close_dollars: d4(mid - 1) }, yes_ask: { close_dollars: d4(mid + 1) }, price: { close_dollars: d4(mid) }, volume_fp: `${vol}.00` });
  }
  return out;
}
const kTrades = new Map();
const TX_JUMP = NOW - 4 * H; // KXTXSEN reprices 34¢ → 48¢ here
for (const m of kMarkets.values()) {
  const list = [];
  for (let i = 0; i < 300; i++) {
    const t = NOW - rnd() * 7 * D;
    const level = m.ticker === 'KXTXSEN-26-R' && t < TX_JUMP ? 33 : Number(m.yes_bid_dollars) * 100;
    const yes = Math.round(level + rnd() * 2);
    list.push({ trade_id: `${m.ticker}-${i}`, ticker: m.ticker, count_fp: `${(20 + Math.floor(rnd() * 180))}.00`, yes_price_dollars: d4(yes), no_price_dollars: d4(100 - yes), taker_outcome_side: rnd() < 0.5 ? 'yes' : 'no', taker_book_side: 'ask', created_time: iso(t), is_block_trade: false });
  }
  if (m.ticker === 'KXTXSEN-26-R') {
    // One order sweeping three price levels (same timestamp), ten hours before the jump.
    for (const [j, [n, p]] of [[16000, 34], [14000, 34.5], [10000, 35]].entries()) list.push({ trade_id: `KXTXSEN-big-${j}`, ticker: m.ticker, count_fp: `${n}.00`, yes_price_dollars: d4(p), no_price_dollars: d4(100 - p), taker_outcome_side: 'yes', taker_book_side: 'ask', created_time: iso(NOW - 14 * H), is_block_trade: false });
    for (let i = 0; i < 40; i++) list.push({ trade_id: `KXTXSEN-burst-${i}`, ticker: m.ticker, count_fp: '900.00', yes_price_dollars: d4(44 + i * 0.1), no_price_dollars: d4(56 - i * 0.1), taker_outcome_side: 'yes', taker_book_side: 'ask', created_time: iso(TX_JUMP + (0.2 + i * 0.07) * H), is_block_trade: false });
  }
  list.sort((a, b) => Date.parse(b.created_time) - Date.parse(a.created_time));
  kTrades.set(m.ticker, list);
}
// A settled Kalshi market for the backtest: resolved Yes, positioned ahead of a jump three days before close.
const K_CLOSE = NOW - 2 * D;
const K_JUMP = K_CLOSE - 3 * D;
const kSettled = {
  ticker: 'KXCPI-26NOV-T3', event_ticker: 'KXCPI-26NOV', status: 'settled', result: 'yes', market_type: 'binary', yes_sub_title: 'Above 3.0%', title: 'CPI in November 2026?',
  close_time: iso(K_CLOSE), expected_expiration_time: iso(K_CLOSE), volume_fp: '90000.00', open_time: iso(NOW - 40 * D),
};
const kSettledTrades = [];
for (let i = 0; i < 600; i++) {
  const t = K_CLOSE - rnd() * 12 * D;
  const lvl = t < K_JUMP ? 30 : t < K_CLOSE - D ? 70 : 95;
  const yes = Math.round(lvl + rnd() * 2);
  kSettledTrades.push({ trade_id: `KXCPI-${i}`, ticker: kSettled.ticker, count_fp: `${20 + Math.floor(rnd() * 180)}.00`, yes_price_dollars: d4(yes), no_price_dollars: d4(100 - yes), taker_outcome_side: rnd() < 0.5 ? 'yes' : 'no', created_time: iso(t), is_block_trade: false });
}
kSettledTrades.push({ trade_id: 'KXCPI-big', ticker: kSettled.ticker, count_fp: '30000.00', yes_price_dollars: '0.3000', no_price_dollars: '0.7000', taker_outcome_side: 'yes', created_time: iso(K_JUMP - 10 * H), is_block_trade: false });
kSettledTrades.sort((a, b) => Date.parse(b.created_time) - Date.parse(a.created_time));
const kBooks = {
  'KXBTCMAXY-26DEC31-T100000': { yes_dollars: [['0.3700', '200.00'], ['0.3800', '500.00']], no_dollars: [['0.5800', '400.00'], ['0.6000', '300.00']] },
};
if (R) Object.assign(kBooks, R.books);
const kBook = (m) => kBooks[m.ticker] || {
  yes_dollars: [[d4(Number(m.yes_bid_dollars) * 100 - 2), '800.00'], [m.yes_bid_dollars, '300.00']],
  no_dollars: [[d4(100 - Number(m.yes_ask_dollars) * 100 - 2), '800.00'], [d4(100 - Number(m.yes_ask_dollars) * 100), '300.00']],
};

function kalshi(url, res) {
  const p = url.pathname.replace(/^\/trade-api\/v2/, '');
  const q = url.searchParams;
  const send = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (p === '/series') return send({ series: kSeries });
  let m = p.match(/^\/series\/([^/]+)$/);
  if (m) { const s = kSeries.find((x) => x.ticker === m[1]); return s ? send({ series: s }) : send({ error: 'not found' }, 404); }
  if (p === '/events') {
    if (SP && q.get('series_ticker') && q.get('status') === 'settled') {
      const lo = q.get('min_close_ts') ? Number(q.get('min_close_ts')) * 1000 : -Infinity;
      return send({ events: SP.settled.filter((e) => e.series_ticker === q.get('series_ticker') && e.markets.some((x) => Date.parse(x.close_time) >= lo)), cursor: '' });
    }
    if (q.get('tickers')) return send({ events: q.get('tickers').split(',').map(kEventOf).filter(Boolean), cursor: '' });
    return send({ events: kEvents.map(({ markets, ...e }) => e), cursor: '' });
  }
  m = p.match(/^\/events\/([^/]+)$/);
  if (m) { const e = kEventOf(m[1]); return e ? send({ event: e }) : send({ error: 'not found' }, 404); }
  if (p === '/markets/trades') {
    const all = q.get('ticker') === kSettled.ticker ? kSettledTrades : (kTrades.get(q.get('ticker')) || []);
    const maxTs = q.get('max_ts') ? Number(q.get('max_ts')) * 1000 : Infinity;
    const list = all.filter((t) => Date.parse(t.created_time) >= Number(q.get('min_ts') || 0) * 1000 && Date.parse(t.created_time) <= maxTs);
    const start = Number(q.get('cursor') || 0);
    const lim = Math.min(1000, Number(q.get('limit') || 100));
    return send({ trades: list.slice(start, start + lim), cursor: start + lim < list.length ? String(start + lim) : '' });
  }
  if (p === '/markets') {
    if ((R || SP) && q.get('event_ticker')) { const e = kEventOf(q.get('event_ticker')); return send({ markets: e ? e.markets : [], cursor: '' }); }
    if (R && q.get('series_ticker')) {
      const lo = q.get('min_close_ts') ? Number(q.get('min_close_ts')) * 1000 : -Infinity;
      const hi = q.get('max_close_ts') ? Number(q.get('max_close_ts')) * 1000 : Infinity;
      const pool = q.get('status') === 'settled' ? R.settled : [...kMarkets.values(), ...R.settled];
      return send({ markets: pool.filter((x) => x.event_ticker.startsWith(`${q.get('series_ticker')}-`) && Date.parse(x.close_time) >= lo && Date.parse(x.close_time) <= hi), cursor: '' });
    }
    if (q.get('status') === 'settled') return send({ markets: [kSettled], cursor: '' });
    return send({ markets: [...kMarkets.values()].filter((x) => x.status === 'active'), cursor: '' });
  }
  m = p.match(/^\/markets\/([^/]+)\/orderbook$/);
  if (m) { const mk = kMarkets.get(m[1]); return mk ? send({ orderbook_fp: kBook(mk) }) : send({ error: 'not found' }, 404); }
  m = p.match(/^\/markets\/([^/]+)$/);
  if (m) { const mk = m[1] === kSettled.ticker ? kSettled : kMarkets.get(m[1]); return mk ? send({ market: mk }) : send({ error: 'not found' }, 404); }
  m = p.match(/^\/series\/([^/]+)\/markets\/([^/]+)\/candlesticks$/);
  if (m) {
    const from = Number(q.get('start_ts')) * 1000;
    const to = Number(q.get('end_ts')) * 1000;
    if (R && q.get('period_interval') === '1') return send({ candlesticks: R.minuteCandles(m[2], from, to) });
    if (R && R.settledCandles.has(m[2])) return send({ candlesticks: R.settledCandles.get(m[2]).filter((c) => c.end_period_ts * 1000 >= from && c.end_period_ts * 1000 <= to) });
    return send({ candlesticks: kCandles(m[2]).filter((c) => c.end_period_ts * 1000 >= from && c.end_period_ts * 1000 <= to) });
  }
  return send({ error: 'not found' }, 404);
}

// ---------------------------------------------------------------- Polymarket
const tag = (label) => ({ label, slug: label.toLowerCase().replace(/\s+/g, '-') });
const pEvent = (id, title, tags, negRisk = false) => ({ id, title, slug: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), tags: tags.map(tag), negRisk });
const pMarket = (id, ev, q, group, bid, ask, ch, vol24, liq, closes, fee = { rate: 0.04, exponent: 1, takerOnly: true }) => ({
  id: String(id), question: q, groupItemTitle: group || undefined, bestBid: bid / 100, bestAsk: ask / 100, lastTradePrice: (bid + ask) / 200,
  oneDayPriceChange: ch / 100, volume24hr: vol24, liquidityNum: liq, volumeNum: vol24 * 20, endDate: iso(closes), startDate: iso(NOW - 60 * D),
  outcomes: JSON.stringify(['Yes', 'No']), clobTokenIds: JSON.stringify([`${id}1`, `${id}2`]), conditionId: `0x${String(id).padStart(64, 'c')}`,
  active: true, closed: false, enableOrderBook: true, acceptingOrders: true, description: `This market resolves to Yes if: ${q}`,
  feesEnabled: fee.rate > 0, feeSchedule: fee, events: [ev], tags: ev.tags,
});
const evApple = pEvent('9100', 'Will Apple announce a foldable iPhone by December 31, 2026?', ['Tech']);
const evBtc = pEvent('9200', 'Will Bitcoin be above $100,000 on December 31, 2026?', ['Crypto']);
const evAI = pEvent('9300', 'Which company has the best AI model end of 2026?', ['Tech'], true);
const evFed = pEvent('9400', `Fed decision in ${FED_MONTH}?`, ['Economy'], true);
const evGame = pEvent('9500', 'Lakers vs. Celtics', ['NBA', 'Sports']);
const evSenate = pEvent('9600', 'Will the Senate confirm the Fed chair nominee by December 20?', ['Politics']);
const pMarkets = [
  pMarket(501, evApple, evApple.title, null, 54, 56, 25, 95000, 30000, NOW + 22 * D),
  pMarket(601, evBtc, evBtc.title, null, 46, 48, 1, 80000, 120000, NOW + 22 * D, { rate: 0.07, exponent: 1, takerOnly: true }),
  pMarket(701, evAI, 'Will Google have the best AI model end of 2026?', 'Google', 40, 42, 0.5, 30000, 50000, NOW + 22 * D),
  pMarket(702, evAI, 'Will OpenAI have the best AI model end of 2026?', 'OpenAI', 35, 37, -0.5, 26000, 50000, NOW + 22 * D),
  pMarket(703, evAI, 'Will Anthropic have the best AI model end of 2026?', 'Anthropic', 29, 31, 0.2, 22000, 50000, NOW + 22 * D),
  pMarket(801, evFed, `Fed decreases interest rates by 25 bps after ${FED_MONTH} ${FED_YEAR} meeting?`, '25 bps decrease', 60, 62, 1, 60000, 200000, NOW + 8 * D),
  pMarket(802, evFed, `No change in Fed interest rates after ${FED_MONTH} ${FED_YEAR} meeting?`, 'No change', 36, 38, -1, 40000, 150000, NOW + 8 * D),
  pMarket(901, evGame, 'Lakers vs. Celtics', null, 53, 55, 1, 70000, 90000, NOW + 2 * D, { rate: 0.05, exponent: 1, takerOnly: true }),
  pMarket(1001, evSenate, evSenate.title, null, 98, 99, 58.5, 400000, 60000, NOW + 2 * D),
];
// Intelligence Radar scenario (test/fixtures/radar-data.mjs), only when MOCK_RADAR=1.
const RD = process.env.MOCK_RADAR === '1' ? radarData(NOW, { pMarket, pEvent }) : null;
if (RD) pMarkets.push(...RD.markets);
const DECIDED_AT = NOW - 12 * H; // 1001 jumps 40¢ → 98.5¢ here
pMarkets.find((m) => m.id === '901').outcomes = JSON.stringify(['Lakers', 'Celtics']);
if (R) for (const x of R.pExtra) { const ev = pEvent(`9${x.id}`, x.title, x.tags); pMarkets.push(pMarket(Number(x.id), ev, x.q, null, x.bid, x.ask, 0, 50000, 80000, NOW + 10 * D)); }
const pById = new Map(pMarkets.map((m) => [m.id, m]));
const midOf = (m) => (m.bestBid + m.bestAsk) * 50;

const FRESH = '0x1111111111111111111111111111111111111111';
const wallets = Array.from({ length: 9 }, (_, i) => `0x${String(i + 2).repeat(40)}`.slice(0, 42));
const pTrades = new Map();
for (const m of pMarkets) {
  const list = [];
  const mid = midOf(m);
  for (let i = 0; i < 250; i++) {
    const t = Math.floor((NOW - rnd() * 7 * D) / 1000);
    const buy = rnd() < 0.5;
    const yesTok = rnd() < 0.5;
    const base = m.id === '501' && t * 1000 < NOW - 5 * H ? 30 : m.id === '1001' && t * 1000 < DECIDED_AT ? 40 : mid;
    const price = (yesTok ? base : 100 - base) / 100;
    list.push({ proxy_wallet: wallets[i % 9], side: buy ? 'BUY' : 'SELL', size: 40 + Math.floor(rnd() * 200), price, timestamp: t, transaction_hash: `0x${m.id}${String(i).padStart(60, '0')}`, condition_id: m.conditionId, token_id: yesTok ? `${m.id}1` : `${m.id}2`, outcome: yesTok ? 'Yes' : 'No', outcome_index: yesTok ? 0 : 1, name: 'should-not-be-shown', pseudonym: 'Hidden-Pseudonym' });
  }
  if (m.id === '501') {
    list.push({ proxy_wallet: FRESH, side: 'BUY', size: 133000, price: 0.30, timestamp: Math.floor((NOW - 12 * H) / 1000), transaction_hash: `0x${'f'.repeat(64)}`, condition_id: m.conditionId, token_id: '5011', outcome: 'Yes', outcome_index: 0, name: 'should-not-be-shown' });
  }
  if (m.id === '1001') {
    // After the outcome became evident: dozens of wallets buying Yes at 97–99¢ in sizes up to $30,000.
    for (let i = 0; i < 120; i++) {
      const t = Math.floor((DECIDED_AT + 10 * 60e3 + i * 5.5 * 60e3) / 1000);
      const px = 0.97 + rnd() * 0.02;
      list.push({ proxy_wallet: `0x${(1000 + i % 60).toString(16).padStart(40, 'b')}`, side: 'BUY', size: Math.round((500 + rnd() * 30000) / px), price: px, timestamp: t, transaction_hash: `0xbond${String(i).padStart(59, '0')}`, condition_id: m.conditionId, token_id: '10011', outcome: 'Yes', outcome_index: 0 });
    }
  }
  list.sort((a, b) => b.timestamp - a.timestamp);
  pTrades.set(m.conditionId, list);
}
if (RD) for (const [k, v] of RD.trades) pTrades.set(k, v);
const pHistory = (token) => {
  const id = token.slice(0, -1);
  const m = pById.get(id);
  const yes = token.endsWith('1');
  const out = [];
  if (RD && (RD.markets.some((x) => x.id === id) || id === RD.closed.id)) return RD.history(id).map((p) => ({ timestamp: Math.floor(p.t / 1000), price: (yes ? p.v : 100 - p.v) / 100 }));
  if (id === '1101') {
    // The resolved market: 45¢ until a day before close, then 2¢.
    for (let h = 7 * 24; h >= 0; h--) {
      const t = Math.floor((NOW - h * H) / H) * H;
      if (t > P_CLOSE) break;
      const v = t < P_CLOSE - D ? 45 : 2;
      out.push({ timestamp: Math.floor(t / 1000), price: (yes ? v : 100 - v) / 100 });
    }
    return out;
  }
  if (!m) return out;
  for (let h = 7 * 24; h >= 0; h--) {
    let v = m.id === '501' ? (h <= 5 ? 55 : 30) : m.id === '1001' ? (h <= 12 ? 98.5 : 40) : midOf(m);
    v += ((h % 3) - 1) * 0.3;
    out.push({ timestamp: Math.floor((Math.floor((NOW - h * H) / H) * H) / 1000), price: (yes ? v : 100 - v) / 100 });
  }
  return out;
};
const pBook = (token) => {
  const id = token.slice(0, -1);
  const m = pById.get(id);
  if (!m) return null;
  const bid = m.bestBid;
  const ask = m.bestAsk;
  // CLOB order: bids ascending and asks descending, best last.
  return { bids: [{ price: String(Math.max(0.001, bid - 0.02)), size: '1000' }, { price: String(bid), size: '400' }], asks: [{ price: String(Math.min(0.999, ask + 0.02)), size: '1000' }, { price: String(ask), size: '400' }] };
};
function activityFor(user, q) {
  const rows = [];
  for (const list of pTrades.values()) for (const t of list) if (t.proxy_wallet === user) rows.push({ type: 'TRADE', timestamp: t.timestamp, condition_id: t.condition_id, transaction_hash: t.transaction_hash, size: t.size, usdc_size: t.size * t.price, price: t.price, side: t.side, token_id: t.token_id, outcome: t.outcome, outcome_index: t.outcome_index, proxy_wallet: user, title: 'Market', slug: 'market', event_slug: 'event', name: 'should-not-be-shown' });
  if (user !== FRESH) rows.push({ type: 'TRADE', timestamp: Math.floor((NOW - 400 * D) / 1000), condition_id: '0xold', transaction_hash: '0xold', size: 10, usdc_size: 5, price: 0.5, side: 'BUY', proxy_wallet: user, title: 'Old market' });
  let out = rows;
  if (q.get('type') && q.get('type') !== 'TRADE') out = [];
  if (q.get('start') && q.get('start') !== '1') out = out.filter((r) => r.timestamp >= Number(q.get('start')));
  if (q.get('end')) out = out.filter((r) => r.timestamp <= Number(q.get('end')));
  out.sort((a, b) => (q.get('sort_direction') === 'ASC' ? a.timestamp - b.timestamp : b.timestamp - a.timestamp));
  const lim = Number(q.get('limit') || 100);
  return { data: out.slice(0, lim), pagination: { has_more: out.length > lim, limit: lim, offset: 0, next_cursor: null } };
}

// A resolved Polymarket market for the backtest: decided (No) a day before close, then bought at 97–99¢.
const P_CLOSE = NOW - 3 * D;
const pClosed = {
  ...pMarket(1101, pEvent('9700', 'Will the bill pass the House by December 15?', ['Politics']), 'Will the bill pass the House by December 15?', null, 0, 1, 0, 0, 0, P_CLOSE),
  closed: true, active: false, acceptingOrders: false, outcomePrices: JSON.stringify(['0', '1']), closedTime: iso(P_CLOSE), volumeNum: 600000, umaResolutionStatus: 'resolved',
};
{
  const list = [];
  for (let i = 0; i < 700; i++) {
    const t = Math.floor((P_CLOSE - rnd() * 12 * D) / 1000);
    const yesP = t * 1000 < P_CLOSE - D ? 45 : 2;
    const yesTok = rnd() < 0.5;
    list.push({ proxy_wallet: wallets[i % 9], side: rnd() < 0.5 ? 'BUY' : 'SELL', size: 40 + Math.floor(rnd() * 200), price: (yesTok ? yesP : 100 - yesP) / 100, timestamp: t, transaction_hash: `0x1101${String(i).padStart(60, '0')}`, condition_id: pClosed.conditionId, token_id: yesTok ? '11011' : '11012', outcome: yesTok ? 'Yes' : 'No', outcome_index: yesTok ? 0 : 1 });
  }
  for (let i = 0; i < 80; i++) {
    const t = Math.floor((P_CLOSE - D + 20 * 60e3 + i * 15 * 60e3) / 1000);
    list.push({ proxy_wallet: `0x${(3000 + i % 40).toString(16).padStart(40, 'c')}`, side: 'BUY', size: Math.round((500 + rnd() * 20000) / 0.98), price: 0.98, timestamp: t, transaction_hash: `0xlate${String(i).padStart(59, '0')}`, condition_id: pClosed.conditionId, token_id: '11012', outcome: 'No', outcome_index: 1 });
  }
  list.sort((a, b) => b.timestamp - a.timestamp);
  pTrades.set(pClosed.conditionId, list);
}

function polymarket(url, res) {
  const p = url.pathname;
  const q = url.searchParams;
  const send = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (p === '/markets/keyset') return send({ markets: pMarkets, next_cursor: '' });
  if (p === '/markets') return send(q.get('closed') === 'true' && Number(q.get('offset') || 0) === 0 ? [pClosed, ...(RD ? [RD.closed] : [])] : []);
  if (p === '/markets/1101') return send(pClosed);
  let m = p.match(/^\/markets\/(\d+)$/);
  if (m) return pById.get(m[1]) ? send(pById.get(m[1])) : send({ error: 'not found' }, 404);
  m = p.match(/^\/events\/(\d+)$/);
  if (m) { const ms = pMarkets.filter((x) => x.events[0].id === m[1]); return ms.length ? send({ ...ms[0].events[0], markets: ms }) : send({ error: 'not found' }, 404); }
  if (p === '/book') { const b = pBook(q.get('token_id') || ''); return b ? send(b) : send({ error: 'not found' }, 404); }
  if (p === '/v2/prices-history') return send({ data: pHistory(q.get('token_id') || ''), pagination: { has_more: false, next_cursor: null } });
  if (p === '/v2/trades') {
    const list = pTrades.get(q.get('condition')) || [];
    const start = Number(q.get('cursor') || 0);
    const lim = Math.min(1000, Number(q.get('limit') || 100));
    const more = start + lim < list.length;
    return send({ data: list.slice(start, start + lim), pagination: { has_more: more, limit: lim, offset: start, next_cursor: more ? String(start + lim) : null } });
  }
  if (RD && p === '/v2/activity') { const a = RD.activity(String(q.get('user') || '').toLowerCase(), q); if (a) return send(a); }
  if (RD && p === '/v2/user-stats') { const a = RD.stats(String(q.get('user') || '').toLowerCase()); if (a) return send(a); }
  if (p === '/v2/activity') return send(activityFor(String(q.get('user') || '').toLowerCase(), q));
  if (p === '/v2/user-stats') {
    const u = String(q.get('user') || '').toLowerCase();
    if (u === FRESH) return send({ data: { trades: 1, biggest_win: 0, views: 3, join_date: iso(NOW - 2 * D), all_time_pnl: 0 } });
    if (wallets.includes(u)) return send({ data: { trades: 240, biggest_win: 5000, views: 900, join_date: iso(NOW - 500 * D), all_time_pnl: 12000 } });
    return send({ data: null });
  }
  if (p === '/v2/positions') {
    const u = String(q.get('user') || '').toLowerCase();
    if (u === FRESH && q.get('status') !== 'CLOSED') return send({ data: [{ proxy_wallet: u, title: evApple.title, outcome: 'Yes', condition_id: pById.get('501').conditionId, current_size: 133000, avg_price: 0.30, current_price: 0.55, current_value: 73150, total_cost_usdc: 39900, unrealized_pnl: 33250, realized_pnl: 0, total_pnl: 33250, first_entry_at: iso(NOW - 5 * H), event_slug: evApple.slug }], pagination: { has_more: false } });
    if (q.get('status') === 'CLOSED' && wallets.includes(u)) {
      // A long, ordinary record: 30 closed positions, 14 of them profitable, all before the end bound.
      const end = Number(q.get('end') || 0) || Infinity;
      const rows = Array.from({ length: 30 }, (_, i) => ({ proxy_wallet: u, condition_id: `0xclosed${i}`, realized_pnl: i < 14 ? 40 + i : -(30 + i), total_cost_usdc: 200, last_event_at: Math.floor((NOW - (20 + i) * D) / 1000), name: 'should-not-be-shown' }))
        .filter((r) => r.last_event_at <= end);
      return send({ data: rows, pagination: { has_more: false } });
    }
    return send({ data: [], pagination: { has_more: false } });
  }
  if (RD && p === '/gdelt') { const g = RD.gdelt(q); if (g) return send(g); }
  if (RD && p === '/public-search') return send(RD.search(q));
  if (RD && p === `/markets/${RD.closed.id}`) return send(RD.closed);
  if (p === '/gdelt') return send(gdelt(q));
  if (RD) {
    const text = (body, type) => { res.writeHead(200, { 'content-type': type }); res.end(body); };
    if (p === '/_res/rss/TAsTWs.xml') return text(RD.advisories, 'application/rss+xml');
    if (p === '/api/v1/public-inspection-documents/current.json') return send(RD.inspection);
    if (p === '/api/v1/documents.json') return send(RD.documents(q));
    if (p === '/presidential-actions/feed/') return text(RD.wh('actions'), 'application/rss+xml');
    if (p === '/news/feed/') return text(RD.wh('news'), 'application/rss+xml');
    const pv = p.match(/^\/api\/rest_v1\/metrics\/pageviews\/per-article\/en\.wikipedia\/all-access\/user\/([^/]+)\//);
    if (pv) return send(RD.pageviews(decodeURIComponent(pv[1])));
  }
  if (SP) {
    // The Odds API, for the sports tests.
    m = p.match(/^\/v4\/sports\/([a-z_]+)\/odds$/);
    if (m) { if (!q.get('apiKey')) return send({ message: 'missing key' }, 401); res.writeHead(200, { 'content-type': 'application/json', 'x-requests-remaining': '497' }); return res.end(JSON.stringify(SP.odds[m[1]] || [])); }
  }
  if (R) {
    // Official sources and Coinbase, served from the same port for the research tests.
    const text = (body, type) => { res.writeHead(200, { 'content-type': type }); res.end(body); };
    if (p === '/feeds/press_all.xml') return text(R.rss, 'application/rss+xml');
    if (p.startsWith('/newsevents/pressreleases/monetary')) return text(R.statement, 'text/html');
    if (p === '/schedule/news_release/bls.ics') return text(R.ics, 'text/calendar');
    m = p.match(/^\/products\/([A-Z-]+)\/candles$/);
    if (m) return send(R.coinbase(m[1], Number(q.get('granularity')), q.get('start'), q.get('end')));
  }
  return send({ error: 'not found' }, 404);
}

// A stand-in for the GDELT DOC 2.0 API (ArtList, JSON): articles for the planted markets.
// - Apple foldable (501): coverage only after the positions (they came before any news).
// - Senate confirms Fed chair (1001): coverage half an hour before the price jumped.
const seen = (t) => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const ARTICLES = [
  ...[4.5, 4.2, 3.9, 3.1].map((h, i) => ({ t: NOW - h * H, title: `Apple unveils foldable iPhone at surprise event (${i + 1})`, domain: ['example-news.com', 'tech.example.org', 'wire.example.net', 'daily.example.com'][i] })),
  { t: NOW - 6 * D, title: 'Apple supplier hints at foldable iPhone screens', domain: 'rumors.example.com' },
  ...[12.6, 12.5, 12.4, 12.3, 12.2].map((h, i) => ({ t: DECIDED_AT - (12.7 - h) * H, title: `Senate confirms Fed chair nominee in final vote (${i + 1})`, domain: ['wire.example.net', 'capitol.example.com', 'daily.example.com', 'markets.example.org', 'example-news.com'][i] })),
];
function gdelt(q) {
  const terms = String(q.get('query') || '').replace(/sourcelang:\S+/g, '').replace(/"/g, '').trim().split(/\s+/).filter(Boolean).map((t) => t.toLowerCase());
  const at = (s) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14));
  const from = q.get('startdatetime') ? at(q.get('startdatetime')) : 0;
  const to = q.get('enddatetime') ? at(q.get('enddatetime')) : Infinity;
  const articles = ARTICLES.filter((a) => a.t >= from && a.t <= to && terms.filter((t) => a.title.toLowerCase().includes(t)).length >= Math.min(2, terms.length))
    .map((a, i) => ({ url: `https://${a.domain}/story/${i}`, title: a.title, seendate: seen(a.t), domain: a.domain, language: 'English', sourcecountry: 'United States' }));
  return { articles };
}

http.createServer((req, res) => kalshi(new URL(req.url, 'http://x'), res)).listen(KPORT, () => console.log(`mock Kalshi on :${KPORT}`));
// A stand-in for the Anthropic Messages API, so the optional AI explanation can be tested without a key.
function messages(req, res) {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    let ok = false;
    try { ok = JSON.parse(body).messages[0].content.includes('Evidence (JSON)'); } catch { /* bad body */ }
    res.writeHead(ok && req.headers['x-api-key'] ? 200 : 400, { 'content-type': 'application/json' });
    res.end(JSON.stringify(ok ? { model: 'mock-model', content: [{ type: 'text', text: 'Mock summary citing trades [1] and price history [2].\n\nOrdinary explanations remain possible [1].' }] } : { error: { message: 'bad request' } }));
  });
}

function blsApi(req, res) {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => { let ids = []; try { ids = JSON.parse(body).seriesid || []; } catch { /* empty */ } res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(R.blsResponse(ids))); });
}
const pServer = http.createServer((req, res) => (req.method === 'POST' && req.url === '/v1/messages' ? messages(req, res) : R && req.method === 'POST' && req.url.startsWith('/publicAPI/') ? blsApi(req, res) : polymarket(new URL(req.url, 'http://x'), res)));
pServer.listen(PPORT, () => console.log(`mock Polymarket on :${PPORT}`));

// A minimal stand-in for Polymarket's market WebSocket: after a subscription it sends a book snapshot for
// each token, then one price change that lowers Bitcoin's (601) best Yes ask by a cent.
function wsFrame(text) {
  const body = Buffer.from(text);
  const head = body.length < 126 ? Buffer.from([0x81, body.length]) : body.length < 65536 ? Buffer.from([0x81, 126, body.length >> 8, body.length & 255]) : null;
  return head ? Buffer.concat([head, body]) : Buffer.alloc(0);
}
function wsRead(buf) {
  const out = [];
  let i = 0;
  while (i + 2 <= buf.length) {
    const op = buf[i] & 15;
    let len = buf[i + 1] & 127;
    let j = i + 2;
    if (len === 126) { len = buf.readUInt16BE(j); j += 2; } else if (len === 127) { len = Number(buf.readBigUInt64BE(j)); j += 8; }
    const mask = buf.slice(j, j + 4); j += 4;
    if (j + len > buf.length) break;
    const data = Buffer.from(buf.slice(j, j + len)).map((b, k) => b ^ mask[k % 4]);
    out.push({ op, text: data.toString('utf8') });
    i = j + len;
  }
  return out;
}
pServer.on('upgrade', (req, socket) => {
  if (!req.url.startsWith('/ws/market')) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.on('data', (buf) => {
    for (const f of wsRead(buf)) {
      if (f.op === 8) { socket.end(); return; }
      if (f.text === 'PING') { socket.write(wsFrame('PONG')); continue; }
      let msg;
      try { msg = JSON.parse(f.text); } catch { continue; }
      const ids = msg.assets_ids || [];
      const snaps = ids.map((tok) => { const b = pBook(tok); return b ? { event_type: 'book', asset_id: tok, market: '0x', timestamp: String(Date.now()), hash: '0x', bids: b.bids, asks: b.asks } : null; }).filter(Boolean);
      socket.write(wsFrame(JSON.stringify(snaps)));
      if (ids.includes('6011')) {
        const m = pById.get('601');
        setTimeout(() => { try { socket.write(wsFrame(JSON.stringify({ event_type: 'price_change', market: m.conditionId, timestamp: String(Date.now()), price_changes: [{ asset_id: '6011', price: String(m.bestAsk - 0.01), size: '250', side: 'SELL', hash: '0x', best_bid: String(m.bestBid), best_ask: String(m.bestAsk - 0.01) }] }))); } catch { /* closed */ } }, 300);
      }
    }
  });
  socket.on('error', () => {});
});
