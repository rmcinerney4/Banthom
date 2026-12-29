// News intelligence: one place for every piece of news DIINE reads, with where it came from, when it was
// first published, how many outlets repeated it, which markets it bears on and whether those markets have
// already moved.
//
//   Normalizing. Every item keeps its source, its own publication time and the time DIINE first saw it.
//   Credibility. Tier 1: official primary sources (.gov, the Federal Reserve, the SEC, the BLS). Tier 2:
//     established wires and national outlets. Tier 3: everything else. A tier says how much a source's
//     word counts, not whether a story is true.
//   Deduplication. Headlines are compared as sets of word pairs; two items more than 55% alike within 48
//     hours are one story. The story's time is its earliest item's, so a story repeated by many outlets is
//     neither new nor stronger evidence: it is one source repeated.
//   New or recycled. A story is new when its earliest report is under six hours old when DIINE first sees
//     it, recycled when that report is over 24 hours old.
//   Already priced? For each linked market, the move since the first report, and, when an official fact
//     implies the outcome, how much of the distance to that outcome the price has covered.
import { round } from './math.mjs';

const H = 3600e3;
const TIER2 = new Set(`reuters.com apnews.com bloomberg.com wsj.com ft.com nytimes.com washingtonpost.com cnbc.com bbc.com bbc.co.uk economist.com
politico.com axios.com theguardian.com npr.org marketwatch.com barrons.com nbcnews.com cbsnews.com abcnews.go.com cnn.com foxnews.com latimes.com
usatoday.com espn.com theathletic.com nytimes.com coindesk.com theblock.co fortune.com forbes.com businessinsider.com thehill.com semafor.com
aljazeera.com france24.com dw.com nikkei.com asia.nikkei.com scmp.com yahoo.com finance.yahoo.com investing.com morningstar.com`.split(/\s+/));
export function tierOf(domain) {
  const d = String(domain || '').toLowerCase().replace(/^www\./, '');
  if (!d) return 3;
  if (/\.gov$|\.gov\.[a-z]{2}$|(^|\.)federalreserve\.gov$|(^|\.)sec\.gov$|(^|\.)bls\.gov$|(^|\.)europa\.eu$|(^|\.)bankofengland\.co\.uk$|(^|\.)ecb\.europa\.eu$/.test(d)) return 1;
  for (const t of TIER2) if (d === t || d.endsWith(`.${t}`)) return 2;
  return 3;
}
const STOP = new Set('a an the of in on at by to for from with and or but is are was were be will as its it this that after over amid says said new us u.s'.split(' '));
export function shingles(title) {
  const w = String(title || '').toLowerCase().replace(/[^a-z0-9%$. ]+/g, ' ').split(/\s+/).filter((x) => x && !STOP.has(x));
  const out = new Set();
  for (let i = 0; i < w.length - 1; i++) out.add(`${w[i]} ${w[i + 1]}`);
  if (w.length === 1) out.add(w[0]);
  return out;
}
export function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let k = 0;
  for (const x of a) if (b.has(x)) k++;
  return k / (a.size + b.size - k);
}

export function createNewsBook({ maxStories = 400, windowMs = 48 * H, sameStory = 0.55 } = {}) {
  const stories = new Map(); // id -> story
  let seq = 0;
  function add(item, now = Date.now()) {
    if (!item || !item.title || !item.url) return null;
    const publishedAt = item.publishedAt || now;
    const sh = shingles(item.title);
    const domain = item.domain || hostOf(item.url);
    for (const s of stories.values()) {
      if (s.items.some((x) => x.url === item.url)) return s;
      if (Math.abs(s.originalAt - publishedAt) > windowMs) continue;
      if (jaccard(sh, s.sh) >= sameStory) {
        s.items.push({ title: item.title, url: item.url, domain, tier: item.tier || tierOf(domain), publishedAt });
        if (publishedAt < s.originalAt) { s.originalAt = publishedAt; s.title = item.title; s.url = item.url; }
        s.tier = Math.min(s.tier, item.tier || tierOf(domain));
        s.sources = new Set(s.items.map((x) => x.domain)).size;
        if (item.fact && !s.fact) s.fact = item.fact;
        for (const l of item.links || []) link(s, l);
        s.updatedAt = now;
        return s;
      }
    }
    const tier = item.tier || tierOf(domain);
    const s = {
      id: `n${(++seq).toString(36)}${Math.floor(publishedAt / 1000).toString(36)}`, title: item.title, url: item.url, sh, kind: item.kind || 'article',
      source: item.sourceLabel || domain, domain, tier, originalAt: publishedAt, firstSeenAt: now, updatedAt: now, fact: item.fact || null,
      items: [{ title: item.title, url: item.url, domain, tier, publishedAt }], sources: 1, links: new Map(),
    };
    for (const l of item.links || []) link(s, l);
    stories.set(s.id, s);
    prune(now);
    return s;
  }
  function link(s, l) {
    const prev = s.links.get(l.marketId);
    s.links.set(l.marketId, { ...(prev || {}), ...l });
  }
  function prune(now) {
    for (const [id, s] of stories) if (now - s.updatedAt > 4 * windowMs) stories.delete(id);
    if (stories.size > maxStories) {
      const old = [...stories.values()].sort((a, b) => a.updatedAt - b.updatedAt).slice(0, stories.size - maxStories);
      for (const s of old) stories.delete(s.id);
    }
  }
  const freshness = (s) => { const age = s.firstSeenAt - s.originalAt; return age <= 6 * H ? 'new' : age > 24 * H ? 'recycled' : 'recent'; };
  function view(s, now = Date.now()) {
    return {
      id: s.id, title: s.title, url: s.url, kind: s.kind, source: s.source, domain: s.domain, tier: s.tier,
      originalAt: s.originalAt, firstSeenAt: s.firstSeenAt, freshness: freshness(s), ageHours: round((now - s.originalAt) / H, 1),
      repeats: s.items.length, sources: s.sources, outlets: [...new Set(s.items.map((x) => x.domain))].slice(0, 8),
      fact: s.fact, links: [...s.links.values()].slice(0, 12),
    };
  }
  return {
    add, link, stories, view, freshness,
    list: ({ now = Date.now(), maxAgeH = 72, tier = 3 } = {}) => [...stories.values()].filter((s) => now - s.originalAt <= maxAgeH * H && s.tier <= tier).sort((a, b) => b.originalAt - a.originalAt).map((s) => view(s, now)),
    forMarket: (id, now = Date.now()) => [...stories.values()].filter((s) => s.links.has(id)).sort((a, b) => b.originalAt - a.originalAt).map((s) => view(s, now)),
    toJSON: () => [...stories.values()].map((s) => ({ ...s, sh: undefined, links: [...s.links.values()] })),
    load(list) {
      for (const s of list || []) {
        if (!s || !s.id || !s.title) continue;
        stories.set(s.id, { ...s, sh: shingles(s.title), links: new Map((s.links || []).map((l) => [l.marketId, l])) });
        const n = parseInt(String(s.id).slice(1), 36); if (Number.isFinite(n) && n > seq) seq = n;
      }
    },
  };
}
export const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

// The market's reaction to a story. points: ascending [{t, mid}] in Yes cents; implied: 'yes' | 'no' | null.
export function reactionOf(points, t0, { now = Date.now(), implied = null, midNow = null } = {}) {
  const before = points.filter((p) => p.t <= t0 && p.mid != null);
  const after = points.filter((p) => p.t > t0 && p.mid != null);
  const p0 = before.length ? before[before.length - 1] : null;
  if (!p0 || t0 - p0.t > 3 * H) return { known: false, reason: 'No price from just before the first report.' };
  const last = midNow != null ? midNow : after.length ? after[after.length - 1].mid : p0.mid;
  const at = (dtH) => { let v = null; for (const p of after) { if (p.t > t0 + dtH * H) break; v = p.mid; } return v; };
  const out = { known: true, before: round(p0.mid, 2), now: round(last, 2), move: round(last - p0.mid, 2), after1h: at(1) != null ? round(at(1) - p0.mid, 2) : null, after6h: at(6) != null ? round(at(6) - p0.mid, 2) : null };
  if (implied === 'yes' || implied === 'no') {
    const target = implied === 'yes' ? 100 : 0;
    const dist = target - p0.mid;
    out.implied = implied;
    out.remaining = round(target - last, 2);
    out.incorporated = Math.abs(dist) > 0.5 ? round((last - p0.mid) / dist, 3) : 1;
    out.verdict = out.incorporated >= 0.9 ? 'priced' : out.incorporated >= 0.5 ? 'partly' : 'not yet';
  } else {
    out.verdict = Math.abs(out.move) >= 3 ? 'moved' : 'little change';
  }
  return out;
}
