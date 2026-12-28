// Live Polymarket order books for the markets in DIINE's current opportunities, from Polymarket's public
// market WebSocket (wss://ws-subscriptions-clob.polymarket.com/ws/market, no key; docs.polymarket.com,
// "Market Channel"). Uses the WebSocket client built into Node, so there is nothing to install.
//
// It keeps a book per subscribed token from the `book` snapshots and `price_change` updates, tells the
// engine when one changes, and reconnects with backoff. Anything it can't parse is ignored and counted; if
// the stream is down, DIINE keeps using the order books it fetches every cycle.
const DEFAULT_URL = 'wss://ws-subscriptions-clob.polymarket.com/ws/market';
const round4 = (v) => Math.round(v * 1e4) / 1e4;
const cents = (p) => { const n = Number(p); return Number.isFinite(n) ? round4(n * 100) : null; };

export function applyMessage(books, msg, now = Date.now()) {
  const changed = new Set();
  const list = Array.isArray(msg) ? msg : [msg];
  for (const m of list) {
    if (!m || typeof m !== 'object') continue;
    const type = m.event_type || m.type;
    if (type === 'book' && m.asset_id) {
      const b = { bids: new Map(), asks: new Map(), at: now, hash: m.hash || null };
      for (const l of m.bids || m.buys || []) { const p = cents(l.price); const s = Number(l.size); if (p != null && s > 0) b.bids.set(p, s); }
      for (const l of m.asks || m.sells || []) { const p = cents(l.price); const s = Number(l.size); if (p != null && s > 0) b.asks.set(p, s); }
      books.set(String(m.asset_id), b);
      changed.add(String(m.asset_id));
    } else if (type === 'price_change') {
      for (const c of m.price_changes || (m.asset_id ? [m] : [])) {
        const id = String(c.asset_id || m.asset_id || '');
        const b = books.get(id);
        if (!b) continue; // no snapshot yet: wait for the book message
        const p = cents(c.price);
        const s = Number(c.size);
        if (p == null || !Number.isFinite(s)) continue;
        const side = String(c.side || '').toUpperCase() === 'BUY' ? b.bids : b.asks;
        if (s <= 0) side.delete(p); else side.set(p, s);
        b.at = now;
        changed.add(id);
      }
    }
  }
  return changed;
}

// A book in DIINE's shape: price levels in cents, best first.
export function bookView(b, depth = 20) {
  if (!b) return null;
  const lv = (m, dir) => [...m.entries()].map(([price, size]) => ({ price, size })).sort((x, y) => dir * (x.price - y.price)).slice(0, depth);
  return { bids: lv(b.bids, -1), asks: lv(b.asks, 1), observedAt: b.at, live: true };
}

export function createBookStream({ url = process.env.DIINE_POLY_WS_URL || DEFAULT_URL, WebSocketImpl = globalThis.WebSocket, log = console.log, onChange = () => {}, maxAssets = 100 } = {}) {
  const books = new Map();
  let assets = [];
  let ws = null;
  let ping = null;
  let retryMs = 1000;
  let timer = null;
  let stopped = false;
  const st = { enabled: !!WebSocketImpl, connected: false, connectedAt: null, messages: 0, ignored: 0, reconnects: 0, lastError: null, lastMessageAt: null, assets: 0 };

  const close = () => {
    if (ping) { clearInterval(ping); ping = null; }
    if (ws) { const w = ws; ws = null; try { w.onopen = w.onmessage = w.onclose = w.onerror = null; w.close(); } catch { /* already closed */ } }
    st.connected = false;
  };
  const schedule = () => {
    if (stopped || timer || !assets.length) return;
    timer = setTimeout(() => { timer = null; connect(); }, retryMs);
    retryMs = Math.min(60000, retryMs * 2);
  };
  function connect() {
    close();
    if (stopped || !assets.length || !WebSocketImpl) return;
    try { ws = new WebSocketImpl(url); } catch (err) { st.lastError = String(err.message || err); schedule(); return; }
    const sock = ws;
    sock.onopen = () => {
      st.connected = true; st.connectedAt = Date.now(); retryMs = 1000;
      sock.send(JSON.stringify({ assets_ids: assets, type: 'market' }));
      ping = setInterval(() => { try { sock.send('PING'); } catch { /* reconnect handles it */ } }, 10000);
    };
    sock.onmessage = (ev) => {
      const text = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8');
      st.lastMessageAt = Date.now();
      if (text === 'PONG' || text === 'pong') return;
      let msg;
      try { msg = JSON.parse(text); } catch { st.ignored++; return; }
      st.messages++;
      const changed = applyMessage(books, msg);
      if (!changed.size) st.ignored++;
      for (const id of changed) onChange(id);
    };
    sock.onerror = (ev) => { st.lastError = String((ev && ev.message) || 'WebSocket error'); };
    sock.onclose = () => { if (ws !== sock) return; st.connected = false; st.reconnects++; close(); schedule(); };
  }

  return {
    // Subscribes to exactly these tokens (reconnecting when the set changes).
    setAssets(list) {
      const next = [...new Set(list.map(String))].slice(0, maxAssets).sort();
      if (next.join() === assets.join()) return;
      assets = next;
      st.assets = assets.length;
      for (const id of [...books.keys()]) if (!assets.includes(id)) books.delete(id);
      if (!assets.length) { close(); return; }
      retryMs = 1000;
      connect();
    },
    // While the connection is up and talking, a book with no changes is still current.
    book: (id, maxAgeMs = 120e3) => {
      const b = books.get(String(id));
      if (!b) return null;
      const live = st.connected && Date.now() - (st.lastMessageAt || 0) < 30000;
      const at = live ? Date.now() : b.at;
      return Date.now() - at <= maxAgeMs ? { ...bookView(b), observedAt: at } : null;
    },
    status: () => ({ ...st, url, books: books.size }),
    stop() { stopped = true; if (timer) clearTimeout(timer); close(); },
  };
}
