// Informed-trading indicators for one market, from its public trades and the public history of the wallets
// that made them. Nothing here says a trade was informed. Each indicator measures one pattern that, in the
// documented cases (Iran, February 2026 and January 2027; Venezuela, January 2026; Cuba, December 2026),
// came before announcements, and each is judged against a baseline and listed with its innocent
// explanations. The same patterns also appear before events that never happened (a new account lost
// $40,000 betting on a strike on Iran by January 14, 2026), which is why the Radar measures how often they
// are right before it trusts them.
//
// The method follows the published analyses of those cases: a wallet is "new" when its first Polymarket
// activity was under 48 hours before its first trade in this market; the share of a side's buyers who are
// new is compared with the other side and with the same market earlier (a one-sided Fisher exact test),
// as in the January 2027 analysis that found 29.3% new accounts on the No side against 17.3% in a control.
//
// Wallets are public pseudonymous addresses. DIINE shows addresses only and never links one to a person.

const H = 3600e3;
const D = 24 * H;
const round = (x, d = 3) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const ramp = (x, a, b) => (x == null || !Number.isFinite(x) ? 0 : x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a));
const sum = (a) => a.reduce((s, x) => s + x, 0);

export const WALLET = {
  newHours: 48, dormantDays: 60, longShotCents: 15, longShotUsd: 1000, minUsd: 100, clusterHours: 2, clusterMin: 5,
  minBuyers: 8, minNew: 4, lookupsPerMarket: 40, skilledMinN: 15, skilledWinLo: 0.6,
};

// ---------------------------------------------------------------- Statistics
const LOGF = [0];
function logFact(n) { for (let i = LOGF.length; i <= n; i++) LOGF[i] = LOGF[i - 1] + Math.log(i); return LOGF[n]; }
const logChoose = (n, k) => (k < 0 || k > n ? -Infinity : logFact(n) - logFact(k) - logFact(n - k));
// One-sided Fisher exact test: P(X ≥ a) for the 2×2 table [[a, b], [c, d]] with fixed margins
// (is the first row's share of "new" larger than the second row's?).
export function fisherGreater(a, b, c, d) {
  const r1 = a + b; const c1 = a + c; const n = a + b + c + d;
  if (!r1 || !c1 || r1 === n) return 1;
  const lo = Math.max(0, r1 + c1 - n); const hi = Math.min(r1, c1);
  const denom = logChoose(n, r1);
  let p = 0;
  for (let x = Math.max(a, lo); x <= hi; x++) p += Math.exp(logChoose(c1, x) + logChoose(n - c1, r1 - x) - denom);
  return Math.min(1, Math.max(0, p));
}
// Lower bound of a Wilson interval (90%).
export function wilsonLo(k, n, z = 1.645) {
  if (!n) return null;
  const p = k / n; const z2 = z * z;
  return (p + z2 / (2 * n) - z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / (1 + z2 / n);
}

// ---------------------------------------------------------------- Who to look up
// The wallets worth a history lookup: first-time buyers in the window with at least $100, largest first,
// then an equal number from the baseline window (so the comparison is measured on looked-up wallets
// in both periods), up to the budget.
export function walletsToLookUp(trades, { window, baseline, budget = WALLET.lookupsPerMarket, known = new Set() }) {
  const first = firstTrades(trades);
  const pick = (from, to, n) => [...first.values()].filter((f) => f.t >= from && f.t <= to && f.usd >= WALLET.minUsd && !known.has(f.wallet))
    .sort((a, b) => b.usd - a.usd).slice(0, n).map((f) => f.wallet);
  const inWindow = pick(window.from, window.to, Math.ceil(budget * 0.7));
  const inBase = baseline ? pick(baseline.from, baseline.to, budget - inWindow.length) : [];
  return [...new Set([...inWindow, ...inBase])];
}
// Each wallet's first trade in this market (with the total it put in on that side within the next hour).
export function firstTrades(trades) {
  const asc = [...trades].filter((x) => x.wallet).sort((a, b) => a.t - b.t);
  const first = new Map();
  for (const x of asc) {
    const f = first.get(x.wallet);
    if (!f) first.set(x.wallet, { wallet: x.wallet, t: x.t, dir: x.dir, price: x.price, usd: x.usd, trades: 1 });
    else if (x.dir === f.dir && x.t - f.t <= H) { f.usd += x.usd; f.trades++; }
  }
  return first;
}

// ---------------------------------------------------------------- The indicators
// trades: [{t, dir (+1 toward Yes, −1 toward No), price (¢ paid), priceYes, usd, wallet}]
// info: Map wallet -> { firstSeen, marketsTraded, allTimePnl, prevActivity, record: {n, wins} }
// window: {from, to} the period examined; baseline: {from, to} the same market earlier.
// pool: { newShare } the typical new-account share across the markets the Radar watches (optional).
export function analyzeWallets({ trades, info = new Map(), window, baseline = null, pool = null, names = null }) {
  const first = firstTrades(trades);
  const inW = (t) => t >= window.from && t <= window.to;
  const inB = (t) => baseline && t >= baseline.from && t <= baseline.to;
  const isNew = (f) => { const w = info.get(f.wallet); return w && w.firstSeen != null ? f.t - w.firstSeen <= WALLET.newHours * H : null; };
  const sideName = (s) => (s > 0 ? (names && names.yes) || 'Yes' : (names && names.no) || 'No');

  // Buyers per side, in the window and in the baseline; "new" only among wallets DIINE could look up.
  const tally = (pred) => {
    const out = { 1: { buyers: 0, known: 0, fresh: 0, usd: 0, freshUsd: 0, list: [] }, '-1': { buyers: 0, known: 0, fresh: 0, usd: 0, freshUsd: 0, list: [] } };
    for (const f of first.values()) {
      if (!pred(f.t) || f.usd < WALLET.minUsd) continue;
      const o = out[f.dir];
      o.buyers++; o.usd += f.usd;
      const n = isNew(f);
      if (n != null) { o.known++; if (n) { o.fresh++; o.freshUsd += f.usd; o.list.push(f); } }
    }
    return out;
  };
  const W = tally(inW);
  const B = baseline ? tally(inB) : null;
  const winTrades = trades.filter((x) => inW(x.t));
  const volUsd = { 1: sum(winTrades.filter((x) => x.dir > 0).map((x) => x.usd)), '-1': sum(winTrades.filter((x) => x.dir < 0).map((x) => x.usd)) };
  // The side under examination: the one with more new-account money, or more money if no new accounts.
  const side = W[1].freshUsd !== W[-1].freshUsd ? (W[1].freshUsd > W[-1].freshUsd ? 1 : -1) : volUsd[1] >= volUsd[-1] ? 1 : -1;
  const S = W[side]; const O = W[-side];
  const signals = [];
  const share = (x) => (x.known ? x.fresh / x.known : null);

  // 1. New accounts concentrated on one side.
  const pSides = S.known && O.known ? fisherGreater(S.fresh, S.known - S.fresh, O.fresh, O.known - O.fresh) : null;
  const bS = B ? B[side] : null;
  const pBase = bS && bS.known && S.known ? fisherGreater(S.fresh, S.known - S.fresh, bS.fresh, bS.known - bS.fresh) : null;
  const vsBase = bS && share(bS) != null && share(S) != null ? (share(S) + 0.02) / (share(bS) + 0.02) : null;
  const vsPool = pool && pool.newShare != null && share(S) != null ? (share(S) + 0.02) / (pool.newShare + 0.02) : null;
  const pBest = [pSides, pBase].filter((x) => x != null).sort((a, b) => a - b)[0] ?? null;
  if (S.fresh >= WALLET.minNew && S.buyers >= WALLET.minBuyers && pBest != null) {
    const strength = ramp(-Math.log10(pBest), 1.3, 4) * Math.max(ramp(vsBase ?? vsPool ?? 1.5, 1.2, 3), pBase == null ? 0.6 : 0) * ramp(S.known / Math.max(1, S.buyers), 0.3, 0.8);
    const t0 = S.list.length ? Math.min(...S.list.map((f) => f.t)) : null;
    signals.push({
      key: 'newCohort', label: 'New accounts on one side', strength: round(strength, 2), at: t0, side,
      text: `${S.fresh} of ${S.known} looked-up ${sideName(side)} buyers (${Math.round(share(S) * 100)}%) were new accounts (first activity under ${WALLET.newHours} h before their first trade here), $${Math.round(S.freshUsd).toLocaleString('en-US')} in all; ${O.known ? `${Math.round(share(O) * 100)}% on the other side` : 'no comparison on the other side'}${bS && bS.known ? `, ${Math.round(share(bS) * 100)}% in this market before` : ''}. One-sided Fisher test p ${pBest < 0.0001 ? '< 0.0001' : `= ${round(pBest, 4)}`}.`,
      data: { fresh: S.fresh, known: S.known, buyers: S.buyers, freshUsd: round(S.freshUsd, 2), share: round(share(S)), otherShare: round(share(O)), baseShare: bS ? round(share(bS)) : null, poolShare: pool ? pool.newShare : null, pSides: round(pSides, 5), pBase: round(pBase, 5), vsBase: round(vsBase, 2), vsPool: round(vsPool, 2) },
    });
  }
  // 2. Dormant wallets waking up on the same side.
  const dormant = [...first.values()].filter((f) => inW(f.t) && f.dir === side && f.usd >= 1000).map((f) => ({ f, w: info.get(f.wallet) }))
    .filter(({ f, w }) => w && w.prevActivity != null && f.t - w.prevActivity >= WALLET.dormantDays * D);
  if (dormant.length) {
    const usd = sum(dormant.map((x) => x.f.usd));
    signals.push({
      key: 'dormant', label: 'Dormant wallets returning', strength: round(ramp(dormant.length, 0, 3) * ramp(Math.log10(usd), 3, 4.3), 2), at: Math.min(...dormant.map((x) => x.f.t)), side,
      text: `${dormant.length} wallet${dormant.length === 1 ? '' : 's'} inactive for ${WALLET.dormantDays}+ days returned to buy ${sideName(side)} ($${Math.round(usd).toLocaleString('en-US')}).`,
      data: { wallets: dormant.slice(0, 6).map(({ f, w }) => ({ wallet: f.wallet, t: f.t, usd: round(f.usd, 2), price: f.price, idleDays: round((f.t - w.prevActivity) / D, 0) })) },
    });
  }
  // 3. Long-shot buying: large purchases at low prices (cheap, high-payoff bets).
  const longs = winTrades.filter((x) => x.dir === side && x.price <= WALLET.longShotCents && x.usd >= WALLET.longShotUsd);
  if (longs.length) {
    const usd = sum(longs.map((x) => x.usd));
    signals.push({ key: 'longShot', label: 'Large long-shot purchases', strength: round(ramp(usd, WALLET.longShotUsd, 20000) * ramp(longs.length, 0, 3), 2), at: Math.min(...longs.map((x) => x.t)), side,
      text: `${longs.length} purchase${longs.length === 1 ? '' : 's'} of ${sideName(side)} at ${WALLET.longShotCents}¢ or less of $${WALLET.longShotUsd.toLocaleString('en-US')}+ ($${Math.round(usd).toLocaleString('en-US')} in all).`, data: { n: longs.length, usd: round(usd, 2), top: longs.sort((a, b) => b.usd - a.usd).slice(0, 5).map((x) => ({ wallet: x.wallet, t: x.t, usd: x.usd, price: x.price })) } });
  }
  // 4. Single-market accounts: wallets that have traded almost nothing else.
  const narrow = [...first.values()].filter((f) => inW(f.t) && f.dir === side && f.usd >= 500).filter((f) => { const w = info.get(f.wallet); return w && w.marketsTraded != null && w.marketsTraded <= 2; });
  if (narrow.length >= 2) {
    signals.push({ key: 'narrow', label: 'Accounts that trade little else', strength: round(ramp(narrow.length, 1, 6), 2), at: Math.min(...narrow.map((f) => f.t)), side,
      text: `${narrow.length} ${sideName(side)} buyers of $500+ have traded two markets or fewer in all.`, data: { n: narrow.length, usd: round(sum(narrow.map((f) => f.usd)), 2) } });
  }
  // 5. Coordinated entries: many new accounts entering the same side within two hours.
  const freshT = S.list.map((f) => f.t).sort((a, b) => a - b);
  let cluster = 0; let clusterAt = null;
  for (let i = 0, j = 0; j < freshT.length; j++) { while (freshT[j] - freshT[i] > WALLET.clusterHours * H) i++; if (j - i + 1 > cluster) { cluster = j - i + 1; clusterAt = freshT[i]; } }
  if (cluster >= WALLET.clusterMin) {
    signals.push({ key: 'cluster', label: 'Many new accounts within two hours', strength: round(ramp(cluster, WALLET.clusterMin - 1, 20), 2), at: clusterAt, side,
      text: `${cluster} new accounts bought ${sideName(side)} within ${WALLET.clusterHours} hours. Consistent with coordination, or with many people reacting to the same public post.`, data: { n: cluster } });
  }
  // 6. Traders with a strong record entering.
  const skilled = [...first.values()].filter((f) => inW(f.t) && f.dir === side).map((f) => ({ f, w: info.get(f.wallet) }))
    .filter(({ w }) => w && w.record && w.record.n >= WALLET.skilledMinN && wilsonLo(w.record.wins, w.record.n) >= WALLET.skilledWinLo);
  if (skilled.length) {
    signals.push({ key: 'skilled', label: 'Traders with strong records', strength: round(ramp(skilled.length, 0, 3), 2), at: Math.min(...skilled.map((x) => x.f.t)), side,
      text: `${skilled.length} wallet${skilled.length === 1 ? '' : 's'} with a strong record (90% lower bound on win rate ≥ ${WALLET.skilledWinLo * 100}% over ${WALLET.skilledMinN}+ closed positions before this trade) bought ${sideName(side)}.`, data: { wallets: skilled.slice(0, 5).map(({ f, w }) => ({ wallet: f.wallet, n: w.record.n, wins: w.record.wins, usd: round(f.usd, 2) })) } });
  }
  // 7. Volume against the market's own rate.
  const hoursW = Math.max(1, (window.to - window.from) / H);
  const baseTrades = baseline ? trades.filter((x) => inB(x.t)) : [];
  const hoursB = baseline ? Math.max(1, (baseline.to - baseline.from) / H) : null;
  const rateW = sum(winTrades.map((x) => x.usd)) / hoursW;
  const rateB = baseline && baseTrades.length >= 10 ? sum(baseTrades.map((x) => x.usd)) / hoursB : null;
  const volRatio = rateB ? (rateW + 1) / (rateB + 1) : null;
  if (volRatio != null && volRatio >= 2) {
    const big = winTrades.filter((x) => x.usd >= 500).sort((a, b) => a.t - b.t)[0];
    signals.push({ key: 'volume', label: 'Trading well above its usual rate', strength: round(ramp(Math.log(volRatio), Math.log(2), Math.log(10)), 2), at: big ? big.t : window.from, side: volUsd[1] >= volUsd[-1] ? 1 : -1,
      text: `$${Math.round(rateW).toLocaleString('en-US')} an hour against $${Math.round(rateB).toLocaleString('en-US')} an hour before (${round(volRatio, 1)}×).`, data: { rateW: round(rateW, 2), rateB: round(rateB, 2), ratio: round(volRatio, 2) } });
  }

  // Concentration in one wallet (thin-market manipulation or a single large trader).
  const byWallet = new Map();
  for (const x of winTrades) if (x.dir === side && x.wallet) byWallet.set(x.wallet, (byWallet.get(x.wallet) || 0) + x.usd);
  const top = [...byWallet.entries()].sort((a, b) => b[1] - a[1])[0] || null;
  const topShare = top && volUsd[side] > 0 ? top[1] / volUsd[side] : null;
  // Both sides bought by the same new wallets: hedging or wash trading rather than a view.
  const both = S.list.filter((f) => trades.some((x) => x.wallet === f.wallet && x.dir === -side && inW(x.t))).length;

  const coverage = S.buyers ? S.known / S.buyers : null;
  return {
    side, sideName: sideName(side), signals: signals.filter((s) => s.strength > 0).sort((a, b) => b.strength - a.strength),
    stats: {
      window: { from: window.from, to: window.to }, baseline: baseline ? { from: baseline.from, to: baseline.to } : null,
      buyers: { yes: W[1].buyers, no: W[-1].buyers }, looked: { yes: W[1].known, no: W[-1].known }, fresh: { yes: W[1].fresh, no: W[-1].fresh },
      usd: { yes: round(volUsd[1], 2), no: round(volUsd[-1], 2) }, freshUsd: { yes: round(W[1].freshUsd, 2), no: round(W[-1].freshUsd, 2) },
      topWallet: top ? { wallet: top[0], usd: round(top[1], 2), share: round(topShare, 3) } : null, bothSides: both, coverage: round(coverage, 2),
      trades: winTrades.length,
    },
    fresh: S.list.sort((a, b) => a.t - b.t).slice(0, 60).map((f) => ({ wallet: f.wallet, t: f.t, usd: round(f.usd, 2), price: f.price })),
  };
}

// Innocent explanations for the pattern, each with what the data says about it.
export function alternativesFor(w, { publicBefore = null, scheduled = null, depthUsd = null, usd24 = null } = {}) {
  const out = [];
  const st = w.stats;
  out.push({ key: 'speculation', label: 'Speculation on public news', text: publicBefore ? `Matching public coverage began ${publicBefore.text} the unusual buying, so traders could have been reacting to it.` : 'No matching public coverage was found before the buying, which makes a reaction to news less likely (DIINE’s news coverage is not complete).', weight: publicBefore ? (publicBefore.before ? 0.7 : 0.2) : 0.2 });
  out.push({ key: 'herding', label: 'Copying a trade made public', text: 'New accounts often follow a large trade after it is posted on social media; the January 2027 case was mostly that. A cohort that starts after a viral post says less than one before it.', weight: 0.35 });
  if (st.bothSides > 0) out.push({ key: 'hedging', label: 'Hedging or wash trading', text: `${st.bothSides} of the new accounts also traded the other side in the same window.`, weight: 0.5 });
  if (st.topWallet && st.topWallet.share >= 0.5) out.push({ key: 'single', label: 'One large trader', text: `One wallet made ${Math.round(st.topWallet.share * 100)}% of the side’s volume: one trader’s view, or an attempt to move a thin market.`, weight: 0.45 });
  if (depthUsd != null && depthUsd < 2000 && !(usd24 >= 25000)) out.push({ key: 'thin', label: 'Thin market', text: `Only about $${Math.round(depthUsd).toLocaleString('en-US')} rests near the price in a quiet market: a few thousand dollars can move it, so a price move says less.`, weight: 0.4 });
  if (scheduled) out.push({ key: 'scheduled', label: 'A scheduled event', text: `${scheduled} is scheduled in this period: positioning before a known date is normal.`, weight: 0.5 });
  out.push({ key: 'coincidence', label: 'Coincidence', text: 'Bursts of new accounts also happen with no news at all; most fade. DIINE counts how often they come before an outcome in its forward test.', weight: 0.25 });
  return out;
}
