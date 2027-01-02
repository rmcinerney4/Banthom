// Situations: what might happen, assembled from unrelated pieces of information.
//
// A situation is a kind of event (security and conflict, leadership, sanctions and trade, government
// action) in a set of countries. It collects:
//   - developments from public sources (deduplicated news, official documents, travel advisories),
//   - attention (surges in news volume and page views),
//   - the markets that bear on it directly (their titles name the same kind of event and countries) and
//     indirectly (assets the situation would move, by economic reasoning DIINE has not validated),
//   - those markets' price moves and their trading (the wallet indicators in wallets.mjs), and DIINE's
//     scanner findings on them.
// Discovery runs both ways: a development creates a situation and DIINE looks for markets on it
// (intelligence-first); a market moving or trading unusually creates one and DIINE looks for news that
// explains it (market-first). "Activity without news" is itself evidence.
//
// Evidence is combined by independent group, not item by item: twenty articles are one news group, and
// price moves and trading on the same markets are discounted against each other because they are two
// views of the same traders. The result, the Radar level (0–100), says how much independent evidence
// points the same way. It is not a probability that the event will happen.
import { extract, familyOf, focalOf, situationKey, polarityOf, restricted, implicationsFor, nameOf, FAMILIES, themeOf } from './entities.mjs';
import { alternativesFor } from './wallets.mjs';
import { feeCents } from '../diine/calibrate.mjs';
import crypto from 'node:crypto';

const H = 3600e3;
const D = 24 * H;
const round = (x, d = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const ramp = (x, a, b) => (x == null || !Number.isFinite(x) ? 0 : x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a));
const logit = (c) => { const p = Math.min(0.995, Math.max(0.005, c / 100)); return Math.log(p / (1 - p)); };
const idOf = (key) => `s${crypto.createHash('sha1').update(key).digest('hex').slice(0, 10)}`;

export const STAGES = [
  { id: 'monitoring', label: 'Monitoring', text: 'Something is worth watching: a development or market activity on a situation, not yet corroborated.' },
  { id: 'developing', label: 'Developing', text: 'At least two independent kinds of evidence point the same way, or one strong one.' },
  { id: 'elevated', label: 'Elevated', text: 'Public information and market activity agree, from three or more independent kinds of evidence, and the skeptical review found no innocent explanation that fits better.' },
  { id: 'qualified', label: 'Qualified opportunity', text: 'A method validated in DIINE’s forward test finds an executable price discrepancy that survives fees and slippage, on a market the owner may trade.' },
];
const RANK = { monitoring: 0, developing: 1, elevated: 2, qualified: 3 };
export const GROUPS = {
  official: { label: 'Official sources', weight: 0.8 },
  news: { label: 'News reports', weight: 0.6 },
  attention: { label: 'Public attention', weight: 0.35 },
  market: { label: 'Price moves', weight: 0.55 },
  trading: { label: 'Unusual trading', weight: 0.7 },
};
export const POLICY = {
  developing: 35, elevated: 60, hysteresis: 10, minGroupsDeveloping: 2, minGroupsElevated: 3, strongSingle: 0.75,
  marketMoveMin: 0.35, marketMoveFull: 1.6, minUsd24: 2000, newsWindowH: 72, maxSituations: 80,
};
export const RELEVANT_CATEGORIES = new Set(['Politics', 'Elections', 'Geopolitics', 'World', 'Economics', 'Finance', 'Companies', 'Other', 'Commodities', 'Crypto']);

// ---------------------------------------------------------------- Market index
// Every open market in the relevant categories, read into the Radar's terms. Titles are read once per
// market id and title.
export function createMarketIndex() {
  const memo = new Map();
  function read(row) {
    const title = row.multi ? `${row.eventTitle}: ${row.label}` : row.eventTitle || row.label;
    const k = `${row.id}|${title}`;
    let r = memo.get(k);
    if (!r) {
      const ex = extract(title);
      r = { title, countries: ex.countries, themes: ex.themes, assets: ex.assets, entities: ex.entities, family: familyOf(ex.themes), focal: focalOf(ex.countries), polarity: polarityOf(title, ex.themes), restricted: restricted(title, ex.themes) };
      memo.set(k, r);
      if (memo.size > 60000) memo.delete(memo.keys().next().value);
    }
    return { ...row, ...r };
  }
  return { read, size: () => memo.size };
}

// ---------------------------------------------------------------- Situations
export function createSituationBook() {
  const sits = new Map();
  // Which situation an item with this family and focal set belongs to: the same key, or one whose focal
  // set contains or is contained in it (Iran ⊂ Iran+Israel), preferring the largest overlap.
  // Situations organize around one primary country per kind of event: the item's country with the most open
  // markets about it ("market gravity"), then the usual hot spots, then the most-mentioned. An item joins
  // the situation of its primary country, or a larger one whose primary country it mentions, or one whose
  // members already mention all of its countries (an advisory for Bahrain joins the Iran situation once Iran
  // coverage mentions Bahrain). The situation with the most members wins.
  const mass = (s) => s.devs.size + s.markets.size;
  let gravity = new Map();
  const HOT = ['IR', 'RU', 'UA', 'CN', 'TW', 'KP', 'VE', 'CU', 'IL', 'PS', 'LB', 'SY', 'YE', 'IQ', 'GL', 'PA', 'MX', 'CO'];
  const primaryOf = (focal) => [...focal].sort((a, b) => (gravity.get(b) || 0) - (gravity.get(a) || 0) || (HOT.includes(a) ? HOT.indexOf(a) : 99) - (HOT.includes(b) ? HOT.indexOf(b) : 99) || a.localeCompare(b))[0];
  function assign(family, focal, now, { create = true, title = null, countries = null } = {}) {
    if (!family || !focal || !focal.length) return null;
    const primary = primaryOf(focal);
    const key = situationKey(family, [primary]);
    let best = null;
    for (const s of sits.values()) {
      if (s.family !== family) continue;
      const ok = s.primary === primary || (focal.includes(s.primary) && mass(s) >= 2) || (s.countries && focal.every((c) => s.countries.includes(c)) && mass(s) >= 3);
      if (!ok) continue;
      if (!best || mass(s) > mass(best) || (mass(s) === mass(best) && s.key === key)) best = s;
    }
    if (best) { if (countries) for (const c of countries) if (c !== 'US' && !best.countries.includes(c)) best.countries.push(c); return best; }
    if (!create) return null;
    const s = { id: idOf(key), key, family, primary, focal: [primary], countries: [...new Set([...(countries || []), ...focal])].filter((c) => c !== 'US'), title: title || titleFor(family, [primary]), createdAt: now, updatedAt: now, devs: new Set(), markets: new Set(), stage: null, level: 0, score: 0, history: [], origin: null };
    sits.set(s.id, s);
    return s;
  }
  // Membership is recomputed each cycle: an item moves to the situation it now belongs to.
  const owner = new Map();
  function place(kind, itemId, s, countries = []) {
    const k = `${kind}|${itemId}`;
    const prev = owner.get(k);
    if (prev && prev !== s.id && sits.has(prev)) { const o = sits.get(prev); o[kind].delete(itemId); for (const c of countries) if (o.memberCountries && o.memberCountries[c]) o.memberCountries[c]--; }
    owner.set(k, s.id);
    const had = s[kind].has(itemId);
    s[kind].add(itemId);
    if (!had) { s.memberCountries = s.memberCountries || {}; for (const c of new Set(countries)) if (c !== 'US') s.memberCountries[c] = (s.memberCountries[c] || 0) + 1; }
    if (owner.size > 50000) owner.delete(owner.keys().next().value);
    return !had;
  }
  // The title names the primary country and any other country at least half of the members are about.
  const retitle = (s) => {
    const mc = s.memberCountries || {}; const n = Math.max(1, mass(s));
    const others = Object.entries(mc).filter(([c, k]) => c !== s.primary && k >= 0.5 * n).sort((a, b) => b[1] - a[1]).map(([c]) => c).slice(0, 2);
    s.focal = [s.primary, ...others]; s.title = titleFor(s.family, s.focal);
  };
  function prune(now, max = POLICY.maxSituations) {
    for (const [id, s] of sits) if (now - s.updatedAt > 7 * D || (!s.devs.size && !s.markets.size)) sits.delete(id);
    if (sits.size > max) for (const s of [...sits.values()].sort((a, b) => a.score - b.score || a.updatedAt - b.updatedAt).slice(0, sits.size - max)) sits.delete(s.id);
  }
  return {
    sits, assign, place, prune, retitle, setGravity: (g) => { gravity = g; }, get: (id) => sits.get(id) || null,
    toJSON: () => [...sits.values()].map((s) => ({ ...s, devs: [...s.devs], markets: [...s.markets] })),
    load(list) { for (const s of list || []) if (s && s.id && s.key) { sits.set(s.id, { ...s, primary: s.primary || s.focal[0], countries: s.countries || [...s.focal], devs: new Set(s.devs || []), markets: new Set(s.markets || []) }); for (const d of s.devs || []) owner.set(`devs|${d}`, s.id); for (const m of s.markets || []) owner.set(`markets|${m}`, s.id); } },
  };
}
export function titleFor(family, focal) {
  const names = focal.map(nameOf);
  const who = names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${who}: ${(FAMILIES[family] || family).toLowerCase()}`;
}

// ---------------------------------------------------------------- Evidence
// One situation's evidence from its developments, attention series, markets and their trading.
// devs: development views; markets: indexed rows (direct); wallets: Map marketId -> analyzeWallets result;
// findings: DIINE scanner findings by market id; attention: { gdelt, pageviews } surge results.
export function evidenceFor({ devs = [], markets = [], wallets = new Map(), findings = new Map(), attention = {}, moves = new Map(), now = Date.now() }) {
  const items = [];
  const push = (group, it) => items.push({ group, ...it });
  // Official: advisories raised or ordering departures; presidential documents and sanctions naming the countries.
  for (const d of devs.filter((x) => x.kind === 'advisory' || x.kind === 'official')) {
    const m = d.meta || {};
    let s = 0.35;
    if (d.kind === 'advisory') s = m.departure ? 0.85 : m.raisedFrom != null && m.level > m.raisedFrom ? 0.7 : m.level >= 4 ? 0.3 : 0.15;
    else if (/presidential|executive order|proclamation/i.test(`${m.docType || ''} ${d.title}`)) s = 0.55;
    else if (/foreign-assets|ofac|sanction/i.test(`${(m.agencies || []).join(' ')} ${d.title}`)) s = 0.5;
    s *= d.freshness === 'recycled' ? 0.3 : 1;
    push('official', { kind: d.kind, at: d.firstSeenAt, publishedAt: d.originalAt, strength: round(s), direction: d.kind === 'advisory' ? 1 : d.polarity ?? polarityOf(d.title, d.themes), text: d.kind === 'advisory' ? advisoryText(d) : `${d.sourceLabel}: ${d.title}`, ref: { dev: d.id, url: d.url }, tier: 1 });
  }
  // News: independent developments (tier 1–2 count fully, tier 3 half), fresher counts more.
  const news = devs.filter((x) => x.kind !== 'advisory' && x.kind !== 'official' && now - x.originalAt <= POLICY.newsWindowH * H);
  for (const d of news) {
    const s = (d.tier <= 2 ? 0.45 : 0.22) * (d.freshness === 'recycled' ? 0.3 : d.freshness === 'recent' ? 0.7 : 1) * (1 + 0.15 * Math.min(3, Math.log2(Math.max(1, d.outlets))));
    push('news', { kind: 'news', at: d.firstSeenAt, publishedAt: d.originalAt, strength: round(Math.min(0.8, s)), direction: d.polarity ?? polarityOf(d.title, d.themes), text: `${d.title} (${d.sourceLabel}${d.repeats > 1 ? `; ${d.repeats} reports from ${d.outlets} outlet${d.outlets === 1 ? '' : 's'}` : ''})`, ref: { dev: d.id, url: d.url }, tier: d.tier });
  }
  // Attention: coverage volume and page views against their own history.
  if (attention.gdelt && attention.gdelt.known && attention.gdelt.z >= 3 && attention.gdelt.ratio >= 2) {
    push('attention', { kind: 'gdelt', at: attention.gdelt.risingSince || now, strength: round(ramp(attention.gdelt.z, 3, 10) * ramp(attention.gdelt.ratio, 2, 6)), text: `News volume on this topic is ${attention.gdelt.ratio}× its usual level (robust z ${attention.gdelt.z}; GDELT, 15-minute counts).` });
  }
  // Page views are not evidence that something will happen: they measure how widely a topic is already known,
  // which the skeptical review uses ("Is the news genuinely new?").
  // Markets: moves toward escalation (or de-escalation), in log-odds, on direct markets with volume.
  for (const m of markets) {
    const mv = moves.get(m.id);
    const dlo = mv && mv.dLogOdds != null ? mv.dLogOdds : m.mid != null && m.ch24 != null ? logit(m.mid) - logit(m.mid - m.ch24) : null;
    if (dlo == null || (m.usd24 != null && m.usd24 < POLICY.minUsd24)) continue;
    const esc = m.polarity ? dlo * m.polarity : null;
    if (Math.abs(dlo) < POLICY.marketMoveMin) continue;
    push('market', { kind: 'move', at: mv && mv.since ? mv.since : now - D, approx: !(mv && mv.since), strength: round(ramp(Math.abs(dlo), POLICY.marketMoveMin, POLICY.marketMoveFull)), direction: esc == null ? 0 : Math.sign(esc), text: `${m.title}: ${m.ch24 != null ? `${m.ch24 > 0 ? '+' : ''}${round(m.ch24, 1)}¢ in 24 h` : 'moved'} to ${round(m.mid, 1)}¢ (${Math.abs(round(dlo, 2))} in log-odds${esc == null ? '' : esc > 0 ? ', toward escalation' : ', toward de-escalation'}).`, ref: { market: m.id } });
  }
  // Trading: wallet indicators and DIINE's scanner findings on the direct markets.
  for (const m of markets) {
    const w = wallets.get(m.id);
    if (w) for (const s of w.signals) {
      const escSide = m.polarity ? s.side * m.polarity : 0;
      push('trading', { kind: s.key, at: s.at, strength: s.strength, direction: escSide, text: `${m.title}: ${s.text}`, ref: { market: m.id }, label: s.label });
    }
    const f = findings.get(m.id);
    if (f && f.cls === 'suspicious') push('trading', { kind: 'scanner', at: f.detectedAt || f.scannedAt, strength: round(ramp(f.dims && f.dims.priority, 40, 85)), direction: m.polarity ? (f.direction || 0) * m.polarity : 0, text: `${m.title}: DIINE’s scanner flagged ${f.patternLabel ? f.patternLabel.toLowerCase() : 'unusual activity'} — ${f.headline || ''}`.trim(), ref: { market: m.id } });
  }
  return items.filter((x) => x.strength > 0);
}
function advisoryText(d) {
  const m = d.meta || {};
  const lvl = m.level ? `Level ${m.level}` : 'an advisory';
  if (m.departure) return `State Department: ${m.name} at ${lvl}, with the ${m.departure} of U.S. government staff.`;
  if (m.raisedFrom != null && m.level > m.raisedFrom) return `State Department raised ${m.name} from Level ${m.raisedFrom} to Level ${m.level}.`;
  return `State Department: ${m.name} at ${lvl} (updated ${new Date(d.originalAt).toISOString().slice(0, 10)}).`;
}

// Combine by independent group: each group counts once (its strongest item, plus a little for a second
// independent item), then the groups combine as independent pieces of evidence. Price moves and trading
// on the same markets are two views of one thing, and attention repeats the news: the weaker of each pair
// is discounted.
export function combine(items) {
  const by = {};
  for (const it of items) (by[it.group] = by[it.group] || []).push(it);
  const groups = {};
  for (const [g, list] of Object.entries(by)) {
    const s = list.map((x) => x.strength).sort((a, b) => b - a);
    groups[g] = Math.min(1, s[0] + 0.25 * (s[1] || 0) + 0.1 * (s[2] || 0));
  }
  const disc = { ...groups };
  if (disc.market != null && disc.trading != null) { if (disc.market < disc.trading) disc.market *= 0.6; else disc.trading *= 0.6; }
  if (disc.attention != null && disc.news != null) disc.attention *= 0.5;
  let none = 1;
  for (const [g, s] of Object.entries(disc)) none *= 1 - (GROUPS[g] ? GROUPS[g].weight : 0.5) * s;
  const level = Math.round(100 * (1 - none));
  const strongGroups = Object.entries(disc).filter(([, s]) => s >= 0.25).map(([g]) => g);
  return { level, groups: Object.fromEntries(Object.entries(groups).map(([g, s]) => [g, round(s)])), discounted: Object.fromEntries(Object.entries(disc).map(([g, s]) => [g, round(s)])), independent: strongGroups };
}

// ---------------------------------------------------------------- Skeptical review
// The nine questions of the brief, each answered from what DIINE recorded. A failed question rejects the
// situation's stage above Monitoring; two or more concerns lower it one stage.
export function skepticalReview({ items, combo, devs, markets, wallets, reaction, validation, rules, depth, attention = null }) {
  const q = [];
  const add = (key, question, verdict, finding) => q.push({ key, q: question, verdict, finding });
  const trading = items.filter((x) => x.group === 'trading');
  const news = devs.filter((d) => d.kind !== 'advisory' && d.kind !== 'official');
  const firstTrade = trading.length ? Math.min(...trading.map((x) => x.at || Infinity)) : null;
  const firstPublic = devs.length ? Math.min(...devs.map((d) => d.originalAt)) : null;
  const w = [...wallets.values()][0] || null;
  // 1. Innocent explanation.
  const alts = w ? alternativesFor(w, { publicBefore: firstPublic != null && firstTrade != null ? { before: firstPublic < firstTrade, text: firstPublic < firstTrade ? 'before' : 'after' } : null, depthUsd: depth, usd24: markets.length ? Math.max(...markets.map((m) => m.usd24 || 0)) : null }) : [];
  const topAlt = alts.sort((a, b) => b.weight - a.weight)[0] || null;
  if (!trading.length) add('innocent', 'Could an innocent explanation fit better?', 'na', 'No unusual trading to explain; the situation rests on public information.');
  else add('innocent', 'Could an innocent explanation fit better?', topAlt && topAlt.weight >= 0.5 ? 'concern' : 'pass', topAlt ? `${topAlt.label}: ${topAlt.text}` : 'No innocent explanation stands out.');
  // 2. Correlated signals.
  add('correlated', 'Are the signals independent, or one thing counted several times?', combo.independent.length >= 2 ? 'pass' : 'concern', `${combo.independent.length} independent kind${combo.independent.length === 1 ? '' : 's'} of evidence (${combo.independent.map((g) => GROUPS[g].label.toLowerCase()).join(', ') || 'none'}); repeated reports count once and price moves are discounted against trading on the same markets.`);
  // 3. Genuinely new information.
  const fresh = news.filter((d) => d.freshness === 'new').length;
  const pv = attention && attention.pageviews && attention.pageviews.known ? attention.pageviews : null;
  const known = pv && pv.ratio >= 2 ? ` Wikipedia views of ${pv.article} are ${pv.ratio}× their usual daily level: the topic is already widely known.` : '';
  add('new', 'Is the news genuinely new?', !news.length ? 'na' : fresh ? 'pass' : 'concern', `${!news.length ? 'No news reports linked.' : `${fresh} of ${news.length} linked news developments were under six hours old when DIINE first saw them${fresh ? '.' : ': the coverage is recycled.'}`}${known}`);
  // 4. Hedging.
  const both = w ? w.stats.bothSides : 0;
  add('hedging', 'Could it be hedging?', !w ? 'unknown' : both > 0 ? 'concern' : 'pass', !w ? 'No wallet data (Kalshi trades are anonymous).' : both > 0 ? `${both} new accounts traded both sides.` : 'The accounts examined bought one side only. (DIINE cannot see positions held elsewhere, such as oil futures.)');
  // 5. Manipulation of a thin market.
  const top = w && w.stats.topWallet;
  // Thin: little resting near the price and little trading. A busy market with a shallow book is not easy
  // to move for long; a quiet one is.
  const vol = markets.length ? Math.max(...markets.map((m) => m.usd24 || 0)) : null;
  const thin = depth != null && depth < 2000 && (vol == null || vol < 25000);
  add('thin', 'Could someone be moving a thin market?', thin && top && top.share >= 0.5 ? 'fail' : thin || (top && top.share >= 0.5) ? 'concern' : 'pass', `${depth != null ? `About $${Math.round(depth).toLocaleString('en-US')} rests near the price` : 'Order-book depth not checked'}${vol != null ? ` and about $${Math.round(vol).toLocaleString('en-US')} traded in 24 hours` : ''}. ${top ? `The largest wallet made ${Math.round(top.share * 100)}% of the side’s volume.` : ''}`.trim());
  // 6. Already reacted.
  add('reacted', 'Has the market already reacted?', reaction == null ? 'unknown' : reaction.covered >= 0.6 ? 'fail' : reaction.covered >= 0.3 ? 'concern' : 'pass', reaction == null ? 'No price from before the earliest signal.' : `Since the earliest signal the price moved ${reaction.move > 0 ? '+' : ''}${reaction.move}¢, ${Math.round(reaction.covered * 100)}% of the way to certainty on that side.`);
  // 7. Resolution criteria.
  add('rules', 'Could the resolution criteria be misread?', rules == null ? 'unknown' : rules.consistent ? 'pass' : 'concern', rules == null ? 'DIINE has not read this market’s rules. Geopolitical rules often turn on wording (what counts as a strike, which sources confirm it): read them before acting.' : rules.text);
  // 8. Historically supported.
  add('history', 'Is this kind of signal historically supported?', !validation || validation.status !== 'validated' ? 'unknown' : 'pass', validation ? validation.text : 'Not measured yet.');
  // 9. Strongest counter-argument.
  const counter = topAlt ? topAlt.text : news.length && !trading.length ? 'The situation rests on news that markets can read as well as DIINE can: if it is public, the price may already reflect it.' : 'Unusual activity without a confirming public development is the pattern that also came before events that never happened.';
  add('counter', 'What is the strongest argument against?', 'info', counter);
  const fails = q.filter((x) => x.verdict === 'fail').length;
  const concerns = q.filter((x) => x.verdict === 'concern').length;
  const verdict = fails ? 'reject' : concerns >= 2 ? 'downgrade' : 'keep';
  return { verdict, questions: q, fails, concerns, alternatives: alts, counter };
}

// ---------------------------------------------------------------- Stage
export function stageFor({ combo, review, prevStage, opportunity, validation }) {
  const lv = combo.level;
  const groups = combo.independent;
  const hasPublic = groups.includes('official') || groups.includes('news');
  const hasMarket = groups.includes('trading') || groups.includes('market');
  const strong = Object.entries(combo.discounted).some(([g, s]) => (g === 'official' || g === 'trading') && s >= POLICY.strongSingle);
  const hyst = prevStage && RANK[prevStage] >= 1 ? POLICY.hysteresis : 0;
  let stage = 'monitoring';
  if ((lv >= POLICY.developing - (prevStage && RANK[prevStage] >= 1 ? hyst : 0) && groups.length >= POLICY.minGroupsDeveloping) || strong) stage = 'developing';
  if (lv >= POLICY.elevated - (prevStage && RANK[prevStage] >= 2 ? hyst : 0) && groups.length >= POLICY.minGroupsElevated && hasPublic && hasMarket) stage = 'elevated';
  const why = [];
  if (review.verdict === 'reject' && RANK[stage] > 0) { why.push('The skeptical review found a failing check.'); stage = 'monitoring'; }
  else if (review.verdict === 'downgrade' && RANK[stage] > 0) { why.push('The skeptical review raised two or more concerns.'); stage = RANK[stage] === 2 ? 'developing' : 'monitoring'; }
  if (stage === 'elevated' && opportunity && opportunity.qualified && validation && validation.status === 'validated') stage = 'qualified';
  return { stage, why };
}

// ---------------------------------------------------------------- Opportunity checks
// For one affected market and the side the evidence points to: is there an executable price, what does it
// cost, is the outcome already known or priced, may the owner trade it, and does any validated method give
// an edge after costs? The Radar itself produces no probability estimate; without a validated estimate
// there is no claimed edge, only the checks.
export function checkMarket({ row, side, sinceAt = null, priceAtSignal = null, book = null, fee = null, research = null, now = Date.now(), stakeUsd = 250 }) {
  const checks = [];
  const add = (key, label, ok, text) => checks.push({ key, label, ok, text });
  const sideYes = side > 0;
  const open = row.closes == null || row.closes > now;
  add('open', 'Open for trading', open, open ? `Closes ${row.closes ? new Date(row.closes).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : 'date unknown'}.` : 'Closed.');
  const hoursLeft = row.closes ? (row.closes - now) / H : null;
  add('time', 'Time left', hoursLeft == null ? null : hoursLeft >= 2, hoursLeft == null ? 'No close date.' : `${hoursLeft < 48 ? `${Math.round(hoursLeft)} hours` : `${Math.round(hoursLeft / 24)} days`} to close.`);
  const quoteAge = row.observedAt ? now - row.observedAt : null;
  add('fresh', 'Quote is current', quoteAge == null ? null : quoteAge <= 15 * 60e3, quoteAge == null ? 'Quote time unknown.' : `Quoted ${Math.round(quoteAge / 60e3)} minutes ago.`);
  const ask = sideYes ? row.ask : row.bid != null ? 100 - row.bid : null;
  add('price', 'Executable price', ask != null, ask != null ? `${sideYes ? 'Yes' : 'No'} can be bought at ${round(ask, 1)}¢.` : 'No ask on this side.');
  const decided = row.mid != null && (row.mid >= 97 || row.mid <= 3);
  add('known', 'Outcome not already evident', !decided, decided ? `The price (${round(row.mid, 1)}¢) says the outcome is all but known.` : 'Not decided by price.');
  let depthUsd = null; let avg = null; let slip = null;
  if (book) {
    const lv = sideYes ? (book.asks || []).map((l) => ({ p: l.price, s: l.size })) : (book.bids || []).map((l) => ({ p: 100 - l.price, s: l.size }));
    lv.sort((a, b) => a.p - b.p);
    depthUsd = lv.filter((l) => ask != null && l.p <= ask + 3).reduce((s, l) => s + (l.p * l.s) / 100, 0);
    let need = stakeUsd; let cost = 0; let qty = 0;
    for (const l of lv) { if (need <= 0) break; const take = Math.min(l.s, (need * 100) / l.p); cost += (take * l.p) / 100; qty += take; need -= (take * l.p) / 100; }
    if (qty > 0 && need <= 0.01) { avg = (cost * 100) / qty; slip = ask != null ? avg - ask : null; }
  }
  add('depth', `Depth for $${stakeUsd}`, book ? avg != null : null, !book ? 'Order book not checked.' : avg != null ? `$${stakeUsd} fills at an average ${round(avg, 2)}¢ (${round(slip, 2)}¢ slippage); about $${Math.round(depthUsd).toLocaleString('en-US')} within 3¢.` : `Less than $${stakeUsd} available on this side.`);
  const feeC = ask != null ? feeCents(row.venue, avg ?? ask, row.category, fee) : null;
  add('fees', 'Fees', feeC != null ? true : null, feeC == null ? 'No price to compute fees on.' : feeC < 0.005 ? 'No taker fee in this market’s category.' : `Taker fee about ${round(feeC, 2)}¢ a contract${fee && fee.estimated ? ' (estimated from the category)' : ''}.`);
  const all = ask != null && feeC != null ? (avg ?? ask) + feeC : null;
  let reacted = null;
  if (priceAtSignal != null && row.mid != null) {
    const p0 = sideYes ? priceAtSignal : 100 - priceAtSignal; const p1 = sideYes ? row.mid : 100 - row.mid;
    reacted = { from: round(p0, 1), to: round(p1, 1), move: round(p1 - p0, 1), covered: p0 < 100 ? round(Math.max(0, (p1 - p0) / (100 - p0)), 2) : null, since: sinceAt };
    add('priced', 'Not already priced in', reacted.covered == null ? null : reacted.covered < 0.5, `Since the earliest signal the ${sideYes ? 'Yes' : 'No'} price went ${reacted.from}¢ → ${reacted.to}¢ (${reacted.covered != null ? `${Math.round(reacted.covered * 100)}% of the way to certainty` : 'no room left'}).`);
  }
  // Venue eligibility: war, military-operation, terrorism, assassination and death contracts are barred from
  // CFTC-registered platforms (DEATH BETS Act, December 2026) and are signal-only for a U.S. owner.
  const eligibility = row.restricted ? { status: 'signal-only', text: 'A war or military-action contract: signal only. U.S. law (the DEATH BETS Act, December 2026) bars such contracts on CFTC-registered platforms, and DIINE never proposes trading them.' }
    : row.venue === 'polymarket' ? { status: 'check-access', text: 'Polymarket’s international platform blocks U.S. users. DIINE places no trades; confirm your own access before acting.' }
      : { status: 'listed', text: 'Listed on Kalshi, a CFTC-regulated exchange.' };
  add('eligible', 'The owner may trade it', eligibility.status === 'listed' ? true : eligibility.status === 'signal-only' ? false : null, eligibility.text);
  // An edge needs an estimate from a validated method. The research engine's, if it has one on this market.
  let edge = null;
  if (research && research.evDirect != null) {
    edge = { source: research.source || 'research', ev: round(research.evDirect, 2), validated: !!research.validated, recId: research.recId || null };
    add('edge', 'Edge after costs', research.validated ? research.evDirect > 0 : null, `DIINE’s research engine has a ${research.validated ? 'validated' : 'experimental'} recommendation on this side: ${research.evDirect > 0 ? '+' : ''}${round(research.evDirect, 1)}¢ expected per contract after costs.`);
  } else if (research && research.q != null && all != null) {
    const pSide = sideYes ? research.q : 1 - research.q;
    const ev = pSide * 100 - all;
    edge = { source: research.source, p: round(pSide, 3), cost: round(all, 2), ev: round(ev, 2), validated: !!research.validated };
    add('edge', 'Edge after costs', research.validated ? ev > 0 : null, `${research.validated ? 'Validated' : 'Experimental'} estimate ${Math.round(pSide * 100)}% against an all-in cost of ${round(all, 1)}¢: ${ev > 0 ? '+' : ''}${round(ev, 1)}¢ expected per contract.`);
  } else add('edge', 'Edge after costs', null, 'No validated probability estimate for this market: DIINE claims no edge. Unusual activity is not a price discrepancy.');
  const blocking = checks.filter((c) => c.ok === false).map((c) => c.label);
  const qualified = !blocking.length && edge && edge.validated && edge.ev > 0 && eligibility.status === 'listed';
  const kind = edge && edge.source === 'arbitrage' ? 'arbitrage' : edge && edge.validated ? 'statistical-mispricing' : 'unusual-activity';
  return { market: row.id, side: sideYes ? 'yes' : 'no', ask: round(ask, 2), allIn: round(all, 2), depthUsd: round(depthUsd, 0), avg: round(avg, 2), reacted, eligibility, edge, checks, blocking, qualified: !!qualified, kind, kindLabel: KIND_LABEL[kind] };
}
export const KIND_LABEL = {
  'directional': 'Directional prediction (what DIINE expects to happen)',
  'unusual-activity': 'Unusual activity (traders may be anticipating something; not a price discrepancy)',
  'statistical-mispricing': 'Statistical mispricing (a validated estimate differs from the price after costs)',
  arbitrage: 'Arbitrage (prices that cannot all be right, locked in after costs)',
};

// ---------------------------------------------------------------- Report
// The situation report: the eleven items of the brief, each from recorded data.
export function reportFor({ sit, items, combo, review, stage, devs, direct, indirect, wallets, reactions, opportunities, validation }) {
  const esc = items.filter((x) => x.direction > 0).reduce((s, x) => s + x.strength, 0);
  const deesc = items.filter((x) => x.direction < 0).reduce((s, x) => s + x.strength, 0);
  const lean = esc > deesc * 1.3 ? 1 : deesc > esc * 1.3 ? -1 : 0;
  const sorted = [...items].filter((x) => !x.approx || items.every((y) => y.approx)).sort((a, b) => (a.at || Infinity) - (b.at || Infinity));
  const earliest = sorted[0] || null;
  const top = [...items].sort((a, b) => (GROUPS[b.group] ? GROUPS[b.group].weight : 0.5) * b.strength - (GROUPS[a.group] ? GROUPS[a.group].weight : 0.5) * a.strength).slice(0, 4);
  const pub = devs.filter((d) => d.kind !== 'attention');
  const trading = items.filter((x) => x.group === 'trading');
  const contradicting = [];
  for (const x of items) if (lean && x.direction && x.direction !== lean) contradicting.push({ text: x.group === 'news' || x.group === 'official' ? `${x.direction < 0 ? 'De-escalating' : 'Escalating'}: ${x.text}` : x.text, at: x.at, strength: x.strength });
  const quiet = direct.filter((m) => m.usd24 != null && m.usd24 >= POLICY.minUsd24 && m.ch24 != null && Math.abs(m.ch24) < 1);
  if (quiet.length && (trading.length || pub.length)) contradicting.push({ text: `${quiet.length} related market${quiet.length === 1 ? '' : 's'} barely moved in 24 hours (${quiet.slice(0, 2).map((m) => m.title).join('; ')}).`, at: null, strength: 0.2 });
  const famWord = (FAMILIES[sit.family] || '').toLowerCase();
  const leanWord = lean > 0 ? 'toward escalation' : lean < 0 ? 'toward de-escalation' : 'in no clear direction';
  const what = `${sit.title.split(':')[0]}: ${pub.length} public development${pub.length === 1 ? '' : 's'} and ${trading.length ? `${trading.length} trading indicator${trading.length === 1 ? '' : 's'}` : 'no unusual trading'} on ${direct.length} market${direct.length === 1 ? '' : 's'} about ${famWord}, pointing ${leanWord}.`;
  const reliability = reliabilityOf({ combo, review, validation, wallets });
  const invalidation = invalidationFor(sit.family, lean);
  return {
    whatsHappening: what,
    whyInvestigating: top.map((x) => x.text),
    earliestSignal: earliest ? { at: earliest.at, group: earliest.group, kind: earliest.kind, text: earliest.text } : null,
    unusualTrading: trading.map((x) => ({ text: x.text, strength: x.strength, at: x.at, kind: x.kind, market: x.ref && x.ref.market })),
    publicInformation: pub.slice(0, 12).map((d) => ({ id: d.id, title: d.title, url: d.url, source: d.sourceLabel, tier: d.tier, at: d.originalAt, firstSeenAt: d.firstSeenAt, freshness: d.freshness, repeats: d.repeats, outlets: d.outlets, kind: d.kind })),
    supporting: items.filter((x) => !lean || !x.direction || x.direction === lean).sort((a, b) => b.strength - a.strength).slice(0, 10).map((x) => ({ text: x.text, group: x.group, strength: x.strength, at: x.at })),
    contradicting: contradicting.slice(0, 8),
    affectedMarkets: [...direct.map((m) => ({ id: m.id, title: m.title, venue: m.venue, mid: m.mid, ch24: m.ch24, usd24: m.usd24, closes: m.closes, how: 'direct', restricted: m.restricted, polarity: m.polarity })),
      ...indirect.map((m) => ({ id: m.id, title: m.title, venue: m.venue, mid: m.mid, ch24: m.ch24, usd24: m.usd24, closes: m.closes, how: 'indirect', asset: m.asset, why: m.why, restricted: m.restricted }))],
    marketReacted: reactions,
    invalidation, reliability, lean, review: review.questions, stage,
    opportunities,
  };
}
function reliabilityOf({ combo, review, validation, wallets }) {
  const n = combo.independent.length;
  const cover = [...wallets.values()].map((w) => w.stats.coverage).filter((x) => x != null);
  const reasons = [`${n} independent kind${n === 1 ? '' : 's'} of evidence`];
  if (cover.length) reasons.push(`wallet histories found for ${Math.round(Math.min(...cover) * 100)}% or more of the buyers examined`);
  reasons.push(validation && validation.status === 'validated' ? 'a method validated in the forward test' : 'no validated track record yet for this kind of signal');
  if (review.concerns) reasons.push(`${review.concerns} concern${review.concerns === 1 ? '' : 's'} in the skeptical review`);
  const level = !validation || validation.status !== 'validated' ? (n >= 3 && !review.concerns ? 'moderate' : 'low') : n >= 3 ? 'high' : 'moderate';
  return { level, text: `${level[0].toUpperCase()}${level.slice(1)}: ${reasons.join('; ')}.` };
}
function invalidationFor(family, lean) {
  if (family === 'security') return lean >= 0 ? ['An announced agreement, extension of a ceasefire or resumption of talks.', 'Official denials from both governments, with the advisory and evacuation orders lifted.', 'The unusual buying stops and reverses, or turns out to follow a public post.', 'The market’s deadline passes with no action (the pattern then counts as a false positive).']
    : ['Military action or an official breakdown of talks.', 'Ordered departures or raised advisories.', 'Heavy buying on the escalation side by new accounts.'];
  if (family === 'leadership') return ['The leader appears in public or in office after the date.', 'Official statements from the government contradicting the reports.', 'The unusual buying reverses.'];
  if (family === 'economic') return ['The measure is delayed, withdrawn or exempted.', 'A negotiated agreement is announced.', 'The published document differs from what was reported.'];
  return ['An official denial or a different published text.', 'The date passes without action.'];
}
export { implicationsFor, RANK };
