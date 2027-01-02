// Synthetic Intelligence Radar scenario for the mock venues (used only when MOCK_RADAR=1). All data is
// invented and generated relative to the current time:
// - Polymarket 2101 "US strikes Iran by …": a week of quiet trading at 12–14¢ by established wallets, then in
//   the last twelve hours 30 accounts created hours before their first trade buy Yes ($500–$6,000 each, most
//   within two hours of each other), a wallet idle for 200 days buys $9,700 of Yes at 21¢, and the price
//   climbs to 34¢.
// - Polymarket 2102 "Israel x Iran ceasefire holds …" falls; 2103 "WTI crude oil $90 …" is the indirect market.
// - Public sources: the State Department raises Bahrain to Level 4 with an ordered departure; a presidential
//   document on Iran is on public inspection at the Federal Register; OFAC publishes a sanctions notice; the
//   White House posts a statement; twenty outlets repeat one report of talks collapsing (one development);
//   GDELT volume on Iran surges; Wikipedia views of "Iran" quadruple.
const H = 3600e3;
const D = 24 * H;
const iso = (t) => new Date(t).toISOString();
const rfc = (t) => new Date(t).toUTCString();
const addr = (prefix, i) => `0x${prefix}${i.toString(16).padStart(40 - prefix.length, '0')}`;

export function radarData(NOW, { pMarket, pEvent }) {
  let seed = 41;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const evStrike = pEvent('92101', 'US strikes Iran by January 31, 2027?', ['Geopolitics', 'Iran']);
  const evCease = pEvent('92102', 'Israel x Iran ceasefire holds through January 15, 2027?', ['Geopolitics', 'Israel']);
  const evOil = pEvent('92103', 'Will WTI crude oil hit $90 in January 2027?', ['Economy', 'Commodities']);
  const markets = [
    pMarket(2101, evStrike, evStrike.title, null, 33, 35, 20, 420000, 90000, NOW + 29 * D),
    pMarket(2102, evCease, evCease.title, null, 60, 62, -15, 180000, 60000, NOW + 13 * D),
    pMarket(2103, evOil, evOil.title, null, 20, 22, 5, 90000, 40000, NOW + 29 * D),
  ];
  // A resolved case for the historical replay: "US strikes Iran by December 31, 2026?", resolved Yes three
  // days ago; 20 new accounts bought Yes in the ten hours before the price jumped.
  const EVT = NOW - 3 * D;
  const closed = { ...pMarket(2199, pEvent('92199', 'US strikes Iran by December 31, 2026?', ['Geopolitics', 'Iran']), 'US strikes Iran by December 31, 2026?', null, 99, 100, 0, 0, 0, NOW - 2 * D),
    closed: true, active: false, acceptingOrders: false, outcomePrices: JSON.stringify(['1', '0']), closedTime: iso(NOW - 2 * D), volumeNum: 3000000, umaResolutionStatus: 'resolved' };
  const cid = (m) => m.conditionId;
  const old = Array.from({ length: 40 }, (_, i) => addr('aa', i + 1));
  const fresh = Array.from({ length: 30 }, (_, i) => addr('fe', i + 1));
  const DORMANT = addr('d0', 1);
  const firstTrade = new Map();
  const caseFresh = [];
  const trades = new Map();
  const mk = (m, wallet, t, yes, buy, usd, px) => ({ proxy_wallet: wallet, side: buy ? 'BUY' : 'SELL', size: Math.round((usd / px) * 100) / 100, price: px, timestamp: Math.floor(t / 1000), transaction_hash: `0x${m.id}${Math.floor(t / 1000).toString(16)}${wallet.slice(-6)}`.padEnd(66, '0').slice(0, 66), condition_id: cid(m), token_id: yes ? `${m.id}1` : `${m.id}2`, outcome: yes ? 'Yes' : 'No', outcome_index: yes ? 0 : 1, name: 'should-not-be-shown', pseudonym: 'Hidden-Pseudonym' });
  for (const m of markets) {
    const list = [];
    const quiet = m.id === '2101' ? 13 : m.id === '2102' ? 75 : 17;
    // Baseline: established wallets on both sides over the week.
    for (let i = 0; i < 260; i++) {
      const t = NOW - 12 * H - rnd() * 6.4 * D;
      const yes = rnd() < 0.5;
      const yp = (quiet + (rnd() - 0.5) * 2) / 100;
      list.push(mk(m, old[i % 40], t, yes, true, 100 + Math.round(rnd() * 900), yes ? yp : 1 - yp));
    }
    // Established wallets keep trading in the window too.
    for (let i = 0; i < 24; i++) {
      const t = NOW - rnd() * 12 * H;
      const yes = rnd() < 0.5;
      const yp = (m.id === '2101' ? 20 + rnd() * 12 : m.id === '2102' ? 62 + rnd() * 8 : 20) / 100;
      list.push(mk(m, old[(i * 7) % 40], t, yes, true, 150 + Math.round(rnd() * 700), yes ? yp : 1 - yp));
    }
    if (m.id === '2101') {
      // The cohort: 30 new accounts, most entering within two hours, buying Yes.
      fresh.forEach((w, i) => {
        const t = i < 22 ? NOW - 5 * H + i * 5 * 60e3 : NOW - 11 * H + (i - 22) * 40 * 60e3;
        firstTrade.set(w, t);
        const px = (14 + (i / 30) * 16) / 100;
        list.push(mk(m, w, t, true, true, 500 + Math.round(rnd() * 5500), px));
      });
      firstTrade.set(DORMANT, NOW - 9 * H);
      list.push(mk(m, DORMANT, NOW - 9 * H, true, true, 9700, 0.21));
    }
    list.sort((a, b) => b.timestamp - a.timestamp);
    trades.set(cid(m), list);
  }
  {
    const list = [];
    for (let i = 0; i < 220; i++) { const t = EVT - 11 * H - rnd() * 6 * D; const yes = rnd() < 0.5; const yp = (9 + rnd() * 2) / 100; list.push(mk(closed, old[i % 40], t, yes, true, 150 + Math.round(rnd() * 800), yes ? yp : 1 - yp)); }
    for (let i = 0; i < 20; i++) { const w = addr('cf', i + 1); const t = EVT - 10 * H + i * 20 * 60e3; firstTrade.set(w, t); caseFresh.push(w); list.push(mk(closed, w, t, true, true, 600 + Math.round(rnd() * 3000), (10 + i * 0.4) / 100)); }
    for (let i = 0; i < 30; i++) { const t = EVT + 10 * 60e3 + i * 5 * 60e3; list.push(mk(closed, old[i % 40], t, true, true, 2000, 0.96)); }
    list.sort((a, b) => b.timestamp - a.timestamp);
    trades.set(cid(closed), list);
  }
  const history = (id) => {
    const out = [];
    if (id === '2199') {
      for (let h = 14 * 24; h >= 0; h--) { const t = Math.floor((NOW - 2 * D - h * H) / H) * H; out.push({ t, v: t < EVT ? 10 : t < EVT + 2 * H ? 80 : 99.5 }); }
      return out;
    }
    for (let h = 7 * 24; h >= 0; h--) {
      const t = Math.floor((NOW - h * H) / H) * H;
      let v;
      if (id === '2101') v = h > 10 ? 13 + ((h % 3) - 1) * 0.4 : 13 + (10 - h) * 2.1;
      else if (id === '2102') v = h > 10 ? 76 : 76 - (10 - h) * 1.5;
      else v = h > 24 ? 16 : 16 + (24 - h) * 0.2;
      out.push({ t, v });
    }
    return out;
  };
  const stats = (u) => {
    if (caseFresh.includes(u)) return { data: { trades: 1, biggest_win: 0, views: 1, join_date: iso(firstTrade.get(u) - 5 * H), all_time_pnl: 0 } };
    if (fresh.includes(u)) return { data: { trades: 1, biggest_win: 0, views: 1, join_date: iso(firstTrade.get(u) - (2 + (parseInt(u.slice(-2), 16) % 20)) * H), all_time_pnl: 0 } };
    if (u === DORMANT) return { data: { trades: 14, biggest_win: 900, views: 40, join_date: iso(NOW - 700 * D), all_time_pnl: 2100 } };
    if (old.includes(u)) return { data: { trades: 200, biggest_win: 4000, views: 500, join_date: iso(NOW - 500 * D), all_time_pnl: 9000 } };
    return null;
  };
  const activity = (u, q) => {
    if (!(fresh.includes(u) || caseFresh.includes(u) || u === DORMANT || old.includes(u))) return null;
    const rows = [];
    for (const list of trades.values()) for (const t of list) if (t.proxy_wallet === u) rows.push({ type: 'TRADE', timestamp: t.timestamp, condition_id: t.condition_id, transaction_hash: t.transaction_hash, size: t.size, usdc_size: t.size * t.price, price: t.price, side: t.side, outcome: t.outcome, proxy_wallet: u });
    if (u === DORMANT) rows.push({ type: 'TRADE', timestamp: Math.floor((NOW - 209 * D) / 1000), condition_id: '0xoldd', size: 10, usdc_size: 5, price: 0.5, side: 'BUY', proxy_wallet: u });
    if (old.includes(u)) rows.push({ type: 'TRADE', timestamp: Math.floor((NOW - 8 * D) / 1000), condition_id: '0xolda', size: 10, usdc_size: 5, price: 0.5, side: 'BUY', proxy_wallet: u });
    let out = rows;
    if (q.get('end')) out = out.filter((r) => r.timestamp <= Number(q.get('end')));
    if (q.get('start') && q.get('start') !== '1') out = out.filter((r) => r.timestamp >= Number(q.get('start')));
    out.sort((a, b) => (q.get('sort_direction') === 'ASC' ? a.timestamp - b.timestamp : b.timestamp - a.timestamp));
    const lim = Number(q.get('limit') || 100);
    return { data: out.slice(0, lim), pagination: { has_more: out.length > lim } };
  };

  // ---------------------------------------------------------------- Public sources
  const today = new Date(NOW).toUTCString().replace(/\d\d:\d\d:\d\d GMT$/, '00:00:00 GMT');
  const advisories = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>travel.state.gov: Travel Advisories</title>
<item><title>Bahrain - Level 4: Do Not Travel</title><link>https://travel.state.gov/destination.bhr.html</link><pubDate>${today}</pubDate><description><![CDATA[<p>Do not travel to Bahrain due to the threat of armed conflict. On ${new Date(NOW).toISOString().slice(0, 10)}, the Department of State ordered the departure of non-emergency U.S. government employees and family members.</p>]]></description><category domain="Threat-Level">Level 4: Do Not Travel</category><category domain="Country-Tag">BA</category><guid>https://travel.state.gov/destination.bhr.html</guid></item>
<item><title>Iran - Level 4: Do Not Travel</title><link>https://travel.state.gov/destination.irn.html</link><pubDate>${rfc(NOW - 40 * D)}</pubDate><description><![CDATA[<p>Do not travel to Iran due to the risk of kidnapping and arbitrary arrest.</p>]]></description><category domain="Threat-Level">Level 4: Do Not Travel</category><category domain="Country-Tag">IR</category><guid>https://travel.state.gov/destination.irn.html</guid></item>
<item><title>Portugal - Level 1: Exercise Normal Precautions</title><link>https://travel.state.gov/destination.prt.html</link><pubDate>${rfc(NOW - 90 * D)}</pubDate><description><![CDATA[<p>Exercise normal precautions.</p>]]></description><category domain="Threat-Level">Level 1: Exercise Normal Precautions</category><category domain="Country-Tag">PO</category><guid>https://travel.state.gov/destination.prt.html</guid></item>
</channel></rss>`;
  const inspection = { count: 2, results: [
    { title: 'Blocking Property of Additional Persons Contributing to the Government of Iran’s Missile Program', type: 'Presidential Document', document_number: '2027-00011', filed_at: iso(NOW - 3 * H), publication_date: new Date(NOW + D).toISOString().slice(0, 10), filing_type: 'special', html_url: 'https://www.federalregister.gov/public-inspection/2027-00011/iran', agencies: [{ name: 'Executive Office of the President', slug: 'executive-office-of-the-president' }], agency_names: ['Executive Office of the President'] },
    { title: 'Agency Information Collection Activities; Food Labeling', type: 'Notice', document_number: '2027-00012', filed_at: iso(NOW - 4 * H), publication_date: new Date(NOW + D).toISOString().slice(0, 10), filing_type: 'regular', html_url: 'https://www.federalregister.gov/public-inspection/2027-00012/food', agencies: [{ name: 'Food and Drug Administration', slug: 'food-and-drug-administration' }] },
  ] };
  const documents = (q) => (String(q.get('conditions[agencies][]') || '') === 'foreign-assets-control-office'
    ? { count: 1, results: [{ title: 'Notice of OFAC Sanctions Actions: Iran-related Designations', type: 'Notice', abstract: 'OFAC is publishing the names of persons designated under Iran-related authorities.', document_number: '2027-00005', publication_date: new Date(NOW - D).toISOString().slice(0, 10), html_url: 'https://www.federalregister.gov/documents/2027/ofac-iran', agencies: [{ name: 'Foreign Assets Control Office', slug: 'foreign-assets-control-office' }] }] }
    : { count: 0, results: [] });
  const wh = (feed) => `<?xml version="1.0"?><rss version="2.0"><channel><title>The White House</title>${feed === 'actions' ? '' : `<item><title>Statement from the Press Secretary on Iran</title><link>https://www.whitehouse.gov/briefings-statements/iran-statement</link><pubDate>${rfc(NOW - 2 * H)}</pubDate><description>The President is reviewing options after Iran ended talks and moved missile units.</description></item>`}</channel></rss>`;
  const pageviews = (article) => {
    const items = [];
    for (let d = 30; d >= 0; d--) { const t = new Date(NOW - d * D); const s = `${t.getUTCFullYear()}${String(t.getUTCMonth() + 1).padStart(2, '0')}${String(t.getUTCDate()).padStart(2, '0')}00`; items.push({ article, timestamp: s, views: article === 'Iran' && d === 0 ? 46000 : 11000 + (d % 5) * 300 }); }
    return { items };
  };
  // GDELT: twenty outlets repeating one report, two other developments, and a volume surge.
  const OUTLETS = ['reuters.com', 'apnews.com', 'bbc.co.uk', 'cnn.com', 'aljazeera.com', 'nytimes.com', 'wsj.com', 'ft.com', 'bloomberg.com', 'theguardian.com', 'npr.org', 'axios.com', 'politico.com', 'dw.com', 'france24.com', 'cbsnews.com', 'nbcnews.com', 'foxnews.com', 'thehill.com', 'semafor.com'];
  const articles = [
    ...OUTLETS.map((d, i) => ({ t: NOW - 7 * H + i * 4 * 60e3, title: i % 3 ? 'Iran nuclear talks collapse in Muscat as Oman mediation fails' : 'Iran nuclear talks collapse in Muscat, Oman mediation fails', domain: d })),
    { t: NOW - 6 * H, title: 'US Embassy in Bahrain orders departure of non-emergency staff amid Iran tensions', domain: 'reuters.com' },
    { t: NOW - 3 * H, title: 'Iran warns of retaliation as US moves bombers to Diego Garcia', domain: 'apnews.com' },
  ];
  const stamp = (t) => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const gdelt = (q) => {
    const query = String(q.get('query') || '');
    if (!query.includes('(')) return null; // not a Radar query
    const at = (s) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14));
    const from = q.get('startdatetime') ? at(q.get('startdatetime')) : 0;
    const to = q.get('enddatetime') ? at(q.get('enddatetime')) : Infinity;
    const iran = /iran/i.test(query);
    if (/timelinevol/i.test(q.get('mode') || '')) {
      const data = [];
      for (let t = Math.ceil(from / (15 * 60e3)) * 15 * 60e3; t <= Math.min(to, NOW); t += 15 * 60e3) data.push({ date: stamp(t), value: iran && t > NOW - 2 * H ? 60 + Math.round(rnd() * 20) : 6 + Math.round(rnd() * 4), norm: 20000 });
      return { timeline: [{ series: 'Article Count', data }] };
    }
    return { articles: iran ? articles.filter((a) => a.t >= from && a.t <= to).map((a, i) => ({ url: `https://${a.domain}/radar/${i}`, title: a.title, seendate: stamp(a.t), domain: a.domain, language: 'English', sourcecountry: 'United States' })) : [] };
  };
  const search = (q) => (/iran/i.test(String(q.get('q') || '')) ? { events: [{ id: '92199', title: closed.question, markets: [closed] }], tags: [], profiles: [] } : { events: [], tags: [], profiles: [] });
  return { markets, closed, search, trades, history, stats, activity, advisories, inspection, documents, wh, pageviews, gdelt, fresh, DORMANT };
}
