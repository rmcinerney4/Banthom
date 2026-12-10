// Test fixture: a stand-in for the Kalshi and Polymarket public APIs, used by the integration tests and
// browser checks (never by the production server). All data is synthetic and generated at start-up,
// relative to the current time, with a few planted scenarios:
// - Polymarket 501: a fresh wallet buys $40,000 of Yes five hours ago and the price jumps 30¢ → 55¢.
// - Kalshi KXTXSEN-26-R: a volume spike and one very large Yes trade three hours ago.
// - Bitcoin above $100,000 on Dec 31: Kalshi's Yes ask (40¢) plus Polymarket's No (54¢) costs 94¢.
// - Polymarket event 9300 (best AI model): Yes bids across three outcomes sum to 104¢.
// Usage: node test/fixtures/mock-venues.mjs [kalshiPort=4999] [polymarketPort=4998]
import http from 'node:http';

const KPORT = Number(process.argv[2]) || 4999;
const PPORT = Number(process.argv[3]) || 4998;
const NOW = Date.now();
const H = 3600e3;
const D = 24 * H;
const iso = (t) => new Date(t).toISOString();
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const d4 = (c) => (c / 100).toFixed(4);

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
  { event_ticker: 'KXFED-26DEC', series_ticker: 'KXFED', title: 'Fed decision in December 2026?', mutually_exclusive: true, markets: [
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
const kMarkets = new Map(kEvents.flatMap((e) => e.markets.map((m) => [m.ticker, m])));
const kEventOf = (t) => kEvents.find((e) => e.event_ticker === t);

// Hourly candles for 7 days: [{t, bid, ask, vol}]
function kCandles(ticker) {
  const out = [];
  for (let h = 7 * 24; h >= 0; h--) {
    const t = Math.floor((NOW - h * H) / H) * H;
    let mid = { 'KXFED-26DEC-CUT25': 62, 'KXFED-26DEC-HOLD': 36, 'KXTXSEN-26-R': h <= 4 ? 48 : 34, 'KXBTCMAXY-26DEC31-T100000': 39, 'KXNBA-26DEC10LALBOS-LAL': 55 }[ticker] ?? 50;
    mid += ((h % 3) - 1) * 0.4;
    const vol = ticker === 'KXTXSEN-26-R' ? (h <= 24 ? 9000 : 900) : 400 + (h % 5) * 20;
    out.push({ end_period_ts: Math.floor(t / 1000), yes_bid: { close_dollars: d4(mid - 1) }, yes_ask: { close_dollars: d4(mid + 1) }, price: { close_dollars: d4(mid) }, volume_fp: `${vol}.00` });
  }
  return out;
}
const kTrades = new Map();
for (const m of kMarkets.values()) {
  const list = [];
  for (let i = 0; i < 300; i++) {
    const t = NOW - rnd() * 7 * D;
    const yes = Math.round(Number(m.yes_bid_dollars) * 100 + rnd() * 2);
    list.push({ trade_id: `${m.ticker}-${i}`, ticker: m.ticker, count_fp: `${(20 + Math.floor(rnd() * 180))}.00`, yes_price_dollars: d4(yes), no_price_dollars: d4(100 - yes), taker_outcome_side: rnd() < 0.5 ? 'yes' : 'no', taker_book_side: 'ask', created_time: iso(t), is_block_trade: false });
  }
  if (m.ticker === 'KXTXSEN-26-R') {
    list.push({ trade_id: 'KXTXSEN-big', ticker: m.ticker, count_fp: '40000.00', yes_price_dollars: '0.4100', no_price_dollars: '0.5900', taker_outcome_side: 'yes', taker_book_side: 'ask', created_time: iso(NOW - 3 * H), is_block_trade: false });
    for (let i = 0; i < 40; i++) list.push({ trade_id: `KXTXSEN-burst-${i}`, ticker: m.ticker, count_fp: '900.00', yes_price_dollars: d4(42 + i * 0.15), no_price_dollars: d4(58 - i * 0.15), taker_outcome_side: 'yes', taker_book_side: 'ask', created_time: iso(NOW - (2.9 - i * 0.06) * H), is_block_trade: false });
  }
  list.sort((a, b) => Date.parse(b.created_time) - Date.parse(a.created_time));
  kTrades.set(m.ticker, list);
}
const kBooks = {
  'KXBTCMAXY-26DEC31-T100000': { yes_dollars: [['0.3700', '200.00'], ['0.3800', '500.00']], no_dollars: [['0.5800', '400.00'], ['0.6000', '300.00']] },
};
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
    if (q.get('tickers')) return send({ events: q.get('tickers').split(',').map(kEventOf).filter(Boolean), cursor: '' });
    return send({ events: kEvents.map(({ markets, ...e }) => e), cursor: '' });
  }
  m = p.match(/^\/events\/([^/]+)$/);
  if (m) { const e = kEventOf(m[1]); return e ? send({ event: e }) : send({ error: 'not found' }, 404); }
  if (p === '/markets/trades') {
    const list = (kTrades.get(q.get('ticker')) || []).filter((t) => Date.parse(t.created_time) >= Number(q.get('min_ts') || 0) * 1000);
    const start = Number(q.get('cursor') || 0);
    const lim = Math.min(1000, Number(q.get('limit') || 100));
    return send({ trades: list.slice(start, start + lim), cursor: start + lim < list.length ? String(start + lim) : '' });
  }
  m = p.match(/^\/markets\/([^/]+)\/orderbook$/);
  if (m) { const mk = kMarkets.get(m[1]); return mk ? send({ orderbook_fp: kBook(mk) }) : send({ error: 'not found' }, 404); }
  m = p.match(/^\/markets\/([^/]+)$/);
  if (m) { const mk = kMarkets.get(m[1]); return mk ? send({ market: mk }) : send({ error: 'not found' }, 404); }
  m = p.match(/^\/series\/([^/]+)\/markets\/([^/]+)\/candlesticks$/);
  if (m) {
    const from = Number(q.get('start_ts')) * 1000;
    const to = Number(q.get('end_ts')) * 1000;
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
const evFed = pEvent('9400', 'Fed decision in December?', ['Economy'], true);
const evGame = pEvent('9500', 'Lakers vs. Celtics', ['NBA', 'Sports']);
const pMarkets = [
  pMarket(501, evApple, evApple.title, null, 54, 56, 25, 95000, 30000, NOW + 22 * D),
  pMarket(601, evBtc, evBtc.title, null, 46, 48, 1, 80000, 120000, NOW + 22 * D, { rate: 0.07, exponent: 1, takerOnly: true }),
  pMarket(701, evAI, 'Will Google have the best AI model end of 2026?', 'Google', 40, 42, 0.5, 30000, 50000, NOW + 22 * D),
  pMarket(702, evAI, 'Will OpenAI have the best AI model end of 2026?', 'OpenAI', 35, 37, -0.5, 26000, 50000, NOW + 22 * D),
  pMarket(703, evAI, 'Will Anthropic have the best AI model end of 2026?', 'Anthropic', 29, 31, 0.2, 22000, 50000, NOW + 22 * D),
  pMarket(801, evFed, 'Fed decreases interest rates by 25 bps after December 2026 meeting?', '25 bps decrease', 60, 62, 1, 60000, 200000, NOW + 8 * D),
  pMarket(802, evFed, 'No change in Fed interest rates after December 2026 meeting?', 'No change', 36, 38, -1, 40000, 150000, NOW + 8 * D),
  pMarket(901, evGame, 'Lakers vs. Celtics', null, 53, 55, 1, 70000, 90000, NOW + 2 * D, { rate: 0.05, exponent: 1, takerOnly: true }),
];
pMarkets.find((m) => m.id === '901').outcomes = JSON.stringify(['Lakers', 'Celtics']);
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
    const base = m.id === '501' && t * 1000 < NOW - 5 * H ? 30 : mid;
    const price = (yesTok ? base : 100 - base) / 100;
    list.push({ proxy_wallet: wallets[i % 9], side: buy ? 'BUY' : 'SELL', size: 40 + Math.floor(rnd() * 200), price, timestamp: t, transaction_hash: `0x${m.id}${String(i).padStart(60, '0')}`, condition_id: m.conditionId, token_id: yesTok ? `${m.id}1` : `${m.id}2`, outcome: yesTok ? 'Yes' : 'No', outcome_index: yesTok ? 0 : 1, name: 'should-not-be-shown', pseudonym: 'Hidden-Pseudonym' });
  }
  if (m.id === '501') {
    list.push({ proxy_wallet: FRESH, side: 'BUY', size: 133000, price: 0.30, timestamp: Math.floor((NOW - 5 * H) / 1000), transaction_hash: `0x${'f'.repeat(64)}`, condition_id: m.conditionId, token_id: '5011', outcome: 'Yes', outcome_index: 0, name: 'should-not-be-shown' });
  }
  list.sort((a, b) => b.timestamp - a.timestamp);
  pTrades.set(m.conditionId, list);
}
const pHistory = (token) => {
  const id = token.slice(0, -1);
  const m = pById.get(id);
  const yes = token.endsWith('1');
  const out = [];
  for (let h = 7 * 24; h >= 0; h--) {
    let v = m.id === '501' ? (h <= 5 ? 55 : 30) : midOf(m);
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
  return { bids: [{ price: String(bid - 0.02), size: '1000' }, { price: String(bid), size: '400' }], asks: [{ price: String(ask + 0.02), size: '1000' }, { price: String(ask), size: '400' }] };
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

function polymarket(url, res) {
  const p = url.pathname;
  const q = url.searchParams;
  const send = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (p === '/markets/keyset') return send({ markets: pMarkets, next_cursor: '' });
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
    return send({ data: [], pagination: { has_more: false } });
  }
  return send({ error: 'not found' }, 404);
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

http.createServer((req, res) => (req.method === 'POST' && req.url === '/v1/messages' ? messages(req, res) : polymarket(new URL(req.url, 'http://x'), res))).listen(PPORT, () => console.log(`mock Polymarket on :${PPORT}`));
