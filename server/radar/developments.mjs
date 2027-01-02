// Developments: what happened, once. Every item the Radar reads (a headline, an official document, a travel
// advisory change) is matched against the developments already on file. Twenty articles repeating one
// report are one development with twenty items and one original time, not twenty pieces of evidence.
//
// Two items are the same development when, within 48 hours, their headlines share most word pairs
// (Jaccard ≥ 0.55, as in DIINE's news intelligence), or when they are about the same kind of event in the
// same countries, within 12 hours, with headlines that still overlap (Jaccard ≥ 0.3). Official documents
// and advisories are never merged with each other: each is its own fact.
import { shingles, jaccard, tierOf, hostOf } from '../research/newsintel.mjs';
import { extract, familyOf, focalOf, polarityOf } from './entities.mjs';

const H = 3600e3;
const OWN = new Set(['advisory', 'official']);

export function createDevelopments({ max = 600, windowMs = 48 * H } = {}) {
  const devs = new Map();
  let seq = 0;
  const urls = new Map(); // url -> development id

  function add(item, now = Date.now()) {
    if (!item || !item.title) return null;
    const url = item.url || `${item.source}:${item.title}`;
    const known = urls.get(url);
    if (known && devs.has(known)) return { dev: devs.get(known), isNew: false, repeat: true };
    const publishedAt = Number.isFinite(item.publishedAt) ? Math.min(item.publishedAt, now) : now;
    const firstSeenAt = Number.isFinite(item.firstSeenAt) ? item.firstSeenAt : now;
    const ex = item.countries && item.themes ? { countries: item.countries, themes: item.themes, entities: item.entities || item.countries } : extract(`${item.title} ${item.summary || ''}`);
    const sh = shingles(item.title);
    const domain = item.domain || hostOf(item.url || '') || item.source;
    const tier = item.tier || tierOf(domain);
    const family = item.family || familyOf(ex.themes);
    const focal = item.focal || focalOf(ex.countries);
    const entry = { title: item.title, url: item.url || null, domain, tier, publishedAt, firstSeenAt, source: item.source };
    if (!OWN.has(item.kind)) {
      let best = null; let bestJ = 0;
      for (const d of devs.values()) {
        if (OWN.has(d.kind) || Math.abs(d.originalAt - publishedAt) > windowMs) continue;
        const j = jaccard(sh, d.sh);
        const near = d.family && d.family === family && focal.length && d.focal.some((c) => focal.includes(c)) && Math.abs(d.originalAt - publishedAt) <= 12 * H && j >= 0.3;
        if ((j >= 0.55 || near) && j > bestJ) { best = d; bestJ = j; }
      }
      if (best) {
        best.items.push(entry);
        if (publishedAt < best.originalAt) { best.originalAt = publishedAt; best.title = item.title; best.url = item.url || best.url; }
        if (firstSeenAt < best.firstSeenAt) best.firstSeenAt = firstSeenAt;
        best.tier = Math.min(best.tier, tier);
        best.outlets = new Set(best.items.map((x) => x.domain)).size;
        for (const c of ex.countries) if (!best.countries.includes(c)) best.countries.push(c);
        best.updatedAt = now;
        urls.set(url, best.id);
        return { dev: best, isNew: false, repeat: false };
      }
    }
    const d = {
      id: `v${(++seq).toString(36)}_${Math.floor(publishedAt / 1000).toString(36)}`, title: item.title, url: item.url || null, kind: item.kind || 'article', source: item.source,
      sourceLabel: item.sourceLabel || domain, domain, tier, originalAt: publishedAt, firstSeenAt, updatedAt: now,
      countries: [...ex.countries], themes: [...ex.themes], family, focal, sh, items: [entry], outlets: 1,
      meta: item.meta || null, polarity: polarityOf(`${item.title} ${item.summary || ''}`, ex.themes),
    };
    devs.set(d.id, d);
    urls.set(url, d.id);
    prune(now);
    return { dev: d, isNew: true, repeat: false };
  }
  function prune(now) {
    for (const [id, d] of devs) if (now - d.updatedAt > 10 * 24 * H) devs.delete(id);
    if (devs.size > max) for (const d of [...devs.values()].sort((a, b) => a.updatedAt - b.updatedAt).slice(0, devs.size - max)) devs.delete(d.id);
    if (urls.size > max * 30) for (const [u, id] of urls) if (!devs.has(id)) urls.delete(u);
  }
  // A development is new when its first item was under six hours old when the Radar first saw it,
  // recycled when over 24 hours old.
  const freshness = (d) => { const age = d.firstSeenAt - d.originalAt; return age <= 6 * H ? 'new' : age > 24 * H ? 'recycled' : 'recent'; };
  const view = (d, now = Date.now()) => ({
    id: d.id, title: d.title, url: d.url, kind: d.kind, source: d.source, sourceLabel: d.sourceLabel, domain: d.domain, tier: d.tier,
    originalAt: d.originalAt, firstSeenAt: d.firstSeenAt, freshness: freshness(d), ageHours: Math.round(((now - d.originalAt) / H) * 10) / 10,
    repeats: d.items.length, outlets: d.outlets, outletList: [...new Set(d.items.map((x) => x.domain))].slice(0, 8),
    countries: d.countries, themes: d.themes, family: d.family, focal: d.focal, meta: d.meta, polarity: d.polarity ?? 0,
  });
  return {
    add, devs, view, freshness, size: () => devs.size,
    list: ({ now = Date.now(), maxAgeH = 96 } = {}) => [...devs.values()].filter((d) => now - d.originalAt <= maxAgeH * H).sort((a, b) => b.originalAt - a.originalAt),
    toJSON: () => [...devs.values()].map((d) => ({ ...d, sh: undefined })),
    load(list) {
      for (const d of list || []) {
        if (!d || !d.id || !d.title) continue;
        devs.set(d.id, { ...d, sh: shingles(d.title) });
        for (const it of d.items || []) if (it.url) urls.set(it.url, d.id);
        const n = parseInt(String(d.id).slice(1).split('_')[0], 36); if (Number.isFinite(n) && n > seq) seq = n;
      }
    },
  };
}
