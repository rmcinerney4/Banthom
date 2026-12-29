// Test fixture: a research-engine state file whose replay rows make the ladder and crypto engines pass
// validation, so integration tests and browser checks can see a Top opportunity. Synthetic, for tests only:
// production never starts from this file.
import fs from 'node:fs';

export function seedRows(now = Date.now(), { events = 240, perEvent = 3, skill = true, seed = 21 } = {}) {
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const out = { ladder: [], crypto: [] };
  for (const kind of ['ladder', 'crypto']) {
    for (let e = 0; e < events; e++) {
      const closes = now - (events - e) * 3 * 3600e3 - 86400e3;
      for (let j = 0; j < perEvent; j++) {
        const z = (rnd() - 0.5) * 4;
        const pTrue = 1 / (1 + Math.exp(-z));
        const y = rnd() < pTrue ? 1 : 0;
        const pm = 1 / (1 + Math.exp(-(z + (rnd() - 0.5) * 2.5)));
        const q = skill ? pTrue * 0.9 + 0.05 : pm;
        out[kind].push({ venue: 'kalshi', market: `kalshi:SEED-${kind}-${e}-${j}`, event: `kalshi:SEED-${kind}-${e}`, category: kind === 'crypto' ? 'Crypto' : 'Finance', closes, t: closes - 4 * 3600e3, h: 4, pm, q, y, bid: Math.max(1, pm * 100 - 1), ask: Math.min(99, pm * 100 + 1) });
      }
    }
  }
  return out;
}
export function writeSeed(file, now = Date.now()) {
  const rows = seedRows(now);
  fs.writeFileSync(file, JSON.stringify({ savedAt: now, version: 'seed', ledger: [], news: [], facts: [], shadow: [], replay: { ladder: rows.ladder, crypto: rows.crypto, events: [], series: {} }, latency: { episodes: [], processed: [] }, resolved: [] }));
}
