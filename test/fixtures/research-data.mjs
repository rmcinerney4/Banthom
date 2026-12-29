// Test fixture for DIINE's research engine (loaded by mock-venues.mjs when MOCK_RESEARCH=1). Synthetic data
// only, generated relative to the mock's start time, with planted scenarios:
// - Coinbase BTC-USD: a seeded random walk (hourly volatility 0.4%) over the last 40 days.
// - Kalshi KXBTCD today: a "Bitcoin above $K at 5 pm ET" ladder priced by the same price model, except one
//   strike (the second above spot) quoted 15¢ too low. Deep books.
// - Kalshi KXINX: an S&P 500 ladder where "above 7,000" is offered at 40¢ while "above 7,050" is bid at
//   45¢ (a ladder arbitrage).
// - 25 settled KXBTCD events (one a day), results decided by the Coinbase walk, for the replay.
// - Federal Reserve press feed: an FOMC statement two hours ago (cut 25 bp to 3.50–3.75%) and an older one
//   40 days ago; the statement page.
// - BLS: a calendar with CPI releases 1 and 5 days ago and a jobs report 12 days ago; the data API.
// - Kalshi KXFED markets reprice after each release (1-minute candles, half-life about 6 minutes).
import { phi } from '../../server/research/math.mjs';

export function researchData(NOW) {
  const H = 3600e3; const D = 24 * H; const M = 60e3;
  const iso = (t) => new Date(t).toISOString();
  const d4 = (c) => (c / 100).toFixed(4);
  let s = 11;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const gauss = () => { let u = 0; let v = 0; while (u === 0) u = rnd(); while (v === 0) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

  // ---- Coinbase hourly walk (candle start times on the hour)
  const VOL = 0.004;
  const startH = Math.floor((NOW - 40 * D) / H) * H;
  const walk = [];
  let px = 92000;
  for (let t = startH; t <= NOW + H; t += H) { px *= Math.exp(VOL * gauss()); walk.push({ t, close: px }); }
  const closeAt = (t) => { let v = walk[0].close; for (const w of walk) { if (w.t + H > t) break; v = w.close; } return v; }; // last candle closed at or before t
  const pAbove = (S, K, hours) => phi(Math.log(S / K) / (VOL * Math.sqrt(hours)));
  function coinbase(pair, gran, startIso, endIso) {
    if (pair !== 'BTC-USD') return [];
    const a = Date.parse(startIso); const b = Date.parse(endIso);
    if (gran === 60) { const spot = closeAt(NOW); const out = []; for (let t = Math.floor(b / M) * M - 60 * M; t <= b; t += M) if (t >= a) out.push([t / 1000, spot * 0.999, spot * 1.001, spot, spot, 1]); return out.reverse(); }
    return walk.filter((w) => w.t >= a && w.t + gran * 1000 <= b + 1).map((w) => [w.t / 1000, w.close * 0.998, w.close * 1.002, w.close, w.close, 10]).reverse();
  }

  // ---- Kalshi markets
  const series = [
    { ticker: 'KXBTCD', title: 'Bitcoin price today', category: 'Crypto', fee_type: 'quadratic', fee_multiplier: 1, settlement_sources: [{ name: 'CF Benchmarks', url: 'https://www.cfbenchmarks.com' }] },
    { ticker: 'KXINX', title: 'S&P 500 year end', category: 'Financials', fee_type: 'quadratic', fee_multiplier: 1, settlement_sources: [{ name: 'S&P Dow Jones Indices', url: 'https://www.spglobal.com' }] },
  ];
  const market = (ticker, event, label, bid, ask, strike, closes, extra = {}) => ({
    ticker, event_ticker: event, status: 'active', yes_sub_title: label, market_type: 'binary', strike_type: 'greater', floor_strike: strike,
    yes_bid_dollars: d4(bid), yes_ask_dollars: d4(ask), yes_bid_size_fp: '3000.00', yes_ask_size_fp: '3000.00', previous_yes_bid_dollars: d4(bid), previous_yes_ask_dollars: d4(ask),
    last_price_dollars: d4((bid + ask) / 2), volume_24h_fp: '60000.00', volume_fp: '400000.00', open_interest_fp: '90000.00', open_time: iso(NOW - 20 * H), close_time: iso(closes),
    rules_primary: `If the CF Benchmarks Bitcoin Real Time Index average is above ${strike} at the close, the market resolves to Yes.`, rules_secondary: '', ...extra,
  });
  const spot = closeAt(NOW);
  const btcClose = NOW + 5 * H;
  const base = Math.round(spot / 500) * 500;
  const btcMarkets = [];
  for (let i = -4; i <= 4; i++) {
    const K = base + i * 500;
    let mid = 100 * pAbove(spot, K, 5);
    if (i === 1) mid -= 15; // the planted mispricing
    mid = Math.min(97, Math.max(3, mid));
    btcMarkets.push(market(`KXBTCD-LIVE-T${K}`, 'KXBTCD-LIVE', `$${K.toLocaleString('en-US')} or above`, Math.round(mid - 1), Math.round(mid + 1), K, btcClose));
  }
  const inx = [6800, 6850, 6900, 6950, 7000, 7050, 7100, 7150, 7200];
  const inxMid = { 6800: 90, 6850: 84, 6900: 76, 6950: 66, 7000: 39, 7050: 46, 7100: 30, 7150: 20, 7200: 12 };
  const inxMarkets = inx.map((K) => market(`KXINX-26DEC31-T${K}`, 'KXINX-26DEC31', `${K} or above`, K === 7050 ? 45 : inxMid[K] - 1, K === 7000 ? 40 : inxMid[K] + 1, K, NOW + 3 * D, { rules_primary: `If the S&P 500 closes above ${K} on Dec 31, 2026, the market resolves to Yes. Source: S&P Dow Jones Indices.` }));
  const events = [
    { event_ticker: 'KXBTCD-LIVE', series_ticker: 'KXBTCD', title: 'Bitcoin price today at 5pm EST?', mutually_exclusive: false, markets: btcMarkets },
    { event_ticker: 'KXINX-26DEC31', series_ticker: 'KXINX', title: 'S&P 500 on Dec 31, 2026?', mutually_exclusive: false, markets: inxMarkets },
  ];
  const books = {};
  for (const m of [...btcMarkets, ...inxMarkets]) {
    const bid = Number(m.yes_bid_dollars) * 100; const ask = Number(m.yes_ask_dollars) * 100;
    books[m.ticker] = { yes_dollars: [[d4(bid - 2), '6000.00'], [d4(bid), '3000.00']], no_dollars: [[d4(100 - ask - 2), '6000.00'], [d4(100 - ask), '3000.00']] };
  }

  // ---- Settled KXBTCD events for the replay
  const settled = [];
  const settledCandles = new Map();
  for (let d = 1; d <= 25; d++) {
    const closes = Math.floor((NOW - d * D) / H) * H;
    const ref = closeAt(closes - 12 * H);
    const b0 = Math.round(ref / 500) * 500;
    const final = closeAt(closes);
    for (let i = -4; i <= 4; i++) {
      const K = b0 + i * 500;
      const ticker = `KXBTCD-D${d}-T${K}`;
      settled.push({ ...market(ticker, `KXBTCD-D${d}`, `$${K} or above`, 0, 0, K, closes), status: 'settled', result: final > K ? 'yes' : 'no', open_time: iso(closes - 20 * H), volume_fp: `${20000 + i * 100}.00` });
      const cs = [];
      for (let t = closes - 14 * H; t <= closes; t += H) {
        const hrs = (closes - t) / H;
        const S = closeAt(t);
        const truth = hrs > 0 ? 100 * pAbove(S, K, hrs) : (final > K ? 100 : 0);
        const mid = Math.min(97, Math.max(3, truth + 7 * gauss())); // a noisy market
        cs.push({ end_period_ts: Math.floor(t / 1000), yes_bid: { close_dollars: d4(mid - 1) }, yes_ask: { close_dollars: d4(mid + 1) }, price: { close_dollars: d4(mid) }, volume_fp: '500.00' });
      }
      settledCandles.set(ticker, cs);
    }
  }

  // ---- Releases and reactions
  const at = (daysAgo, hUtc, mUtc) => { const d = new Date(NOW - daysAgo * D); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hUtc, mUtc); };
  const releases = [
    { at: at(1, 13, 30), summary: 'Consumer Price Index for November 2026', kind: 'cpi' },
    { at: at(5, 13, 30), summary: 'Consumer Price Index for October 2026', kind: 'cpi' },
    { at: at(12, 13, 30), summary: 'Employment Situation for November 2026', kind: 'jobs' },
    { at: at(60, 13, 30), summary: 'Consumer Price Index for September 2026', kind: 'cpi' },
  ];
  const fomcNow = Math.floor((NOW - 2 * H) / M) * M;
  const fomcOld = at(40, 19, 0);
  const reactAt = [...releases.map((r) => r.at), fomcOld];
  function minuteCandles(ticker, fromMs, toMs) {
    const out = [];
    const baseMid = ticker.includes('HOLD') ? 36 : 62;
    for (let t = Math.ceil(fromMs / M) * M; t <= toMs; t += M) {
      let mid = baseMid;
      for (const r of reactAt) if (t >= r) { const mins = (t - r) / M; mid += (ticker.includes('HOLD') ? -1 : 1) * 8 * (1 - Math.exp(-mins / 8)); }
      out.push({ end_period_ts: Math.floor(t / 1000), yes_bid: { close_dollars: d4(mid - 0.5) }, yes_ask: { close_dollars: d4(mid + 0.5) }, price: { close_dollars: d4(mid) }, volume_fp: '50.00' });
    }
    return out;
  }
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', ...releases.flatMap((r) => { const d = new Date(r.at); const p2 = (n) => String(n).padStart(2, '0'); return ['BEGIN:VEVENT', `DTSTART:${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}T${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}00Z`, `SUMMARY:${r.summary}`, 'END:VEVENT']; }),
    'BEGIN:VEVENT', `DTSTART:${new Date(NOW + 14 * D).toISOString().slice(0, 10).replace(/-/g, '')}T133000Z`, 'SUMMARY:Consumer Price Index for December 2026', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const rssItem = (title, link, t, cat) => `<item><title>${title}</title><link>${link}</link><guid>${link}</guid><pubDate>${new Date(t).toUTCString()}</pubDate><category>${cat}</category><description>${title}</description></item>`;
  const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Fed press releases</title>${[
    rssItem('Federal Reserve issues FOMC statement', 'https://www.federalreserve.gov/newsevents/pressreleases/monetary-now.htm', fomcNow, 'Monetary Policy'),
    rssItem('Federal Reserve Board announces approval of application', 'https://www.federalreserve.gov/newsevents/pressreleases/orders-now.htm', NOW - 6 * H, 'Orders on Banking Applications'),
    rssItem('Federal Reserve issues FOMC statement', 'https://www.federalreserve.gov/newsevents/pressreleases/monetary-old.htm', fomcOld, 'Monetary Policy'),
  ].join('')}</channel></rss>`;
  const statement = '<html><body><div id="article"><p>Recent indicators suggest that economic activity has been expanding at a moderate pace.</p><p>In support of its goals and in light of the shift in the balance of risks, the Committee decided to lower the target range for the federal funds rate by 1/4 percentage point to 3-1/2 to 3-3/4 percent.</p></div></body></html>';
  // BLS series: CPI 0.3% m/m in November, 2.8% y/y; core 0.2%; unemployment 4.4%; payrolls +130K.
  const series12 = (vals, y0, m0) => vals.map((v, i) => { const m = m0 + i; return { year: String(y0 + Math.floor((m - 1) / 12)), period: `M${String(((m - 1) % 12) + 1).padStart(2, '0')}`, value: String(v) }; });
  const bls = {
    CUSR0000SA0: series12([320.0, 320.64, 321.6], 2026, 9), CUUR0000SA0: [...series12([312.9], 2025, 11), ...series12([321.66], 2026, 11)],
    CUSR0000SA0L1E: series12([330.0, 330.33, 330.99], 2026, 9), LNS14000000: series12([4.3, 4.3, 4.4], 2026, 9), CES0000000001: series12([159800, 159900, 160030], 2026, 9),
  };
  const blsResponse = (ids) => ({ status: 'REQUEST_SUCCEEDED', Results: { series: ids.map((id) => ({ seriesID: id, data: (bls[id] || []).slice().reverse() })) } });
  // Polymarket markets the facts decide.
  const pExtra = [
    { id: '1201', title: 'November 2026 CPI month-over-month?', q: 'Will CPI month-over-month in November 2026 be above 0.2%?', bid: 55, ask: 57, tags: ['Economy'] },
  ];
  return { series, events, books, settled, settledCandles, coinbase, minuteCandles, ics, rss, statement, blsResponse, pExtra, releases, fomcNow, spot };
}
