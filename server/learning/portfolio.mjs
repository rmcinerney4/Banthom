// Paper portfolios: one per model, each starting with the configured cash (default $10,000), trading on
// live order books under the deterministic risk limits.
//
// Execution is simulated as it would happen, never with hindsight:
//   - an order is decided at the research cycle, then sent after the configured latency; the fill walks a
//     fresh order book fetched at that moment, not the one the decision saw;
//   - a limit price caps what it will pay (the lower end of the side's probability, less one cent, and at
//     most a cent above the price the decision saw); anything the book can't fill under it stays unfilled
//     (a partial fill) and an empty book is a failed order;
//   - the venue's taker fee is charged on every fill, buys and sells;
//   - cash paid is locked until the market resolves (or the position is sold); a winning contract pays $1;
//   - open positions are marked at the best bid for their side (what could be sold now, before fees).
// Exits: a position is sold when the bid for its side, after the fee, reaches the model's own current
// probability for that side (nothing left to gain by holding). Everything else is held to resolution.
// Orders, fills and equity points are append-only; a portfolio can only be closed and replaced by a new
// epoch, which is recorded and leaves the old one visible.
import { levelsToBuy, feeFor } from '../diine/opportunity.mjs';
import { RISK, sizeOrder, haltState, etDayKey, groupKeys } from './risk.mjs';
import { round, mean, quantile } from '../research/math.mjs';
import { jsonOr, newId } from './db.mjs';

const DAY = 86400e3;
export function levelsToSell(book, side) {
  if (!book) return [];
  if (side === 'yes') return (book.bids || []).map((l) => ({ price: l.price, size: l.size })).sort((a, b) => b.price - a.price);
  return (book.asks || []).map((l) => ({ price: Math.round((100 - l.price) * 1e4) / 1e4, size: l.size })).sort((a, b) => b.price - a.price);
}
// Buy up to `budgetUsd` (fees included) at prices no higher than limitCents.
export function walkBuy(levels, { budgetUsd, limitCents, fee }) {
  let spent = 0; let contracts = 0; let fees = 0;
  const fills = [];
  for (const l of levels) {
    if (l.price > limitCents + 1e-9) break;
    const unit = l.price / 100;
    let take = Math.min(l.size, Math.floor((budgetUsd - spent - fees) / unit));
    while (take > 0) {
      const f = fee(take, l.price).usd || 0;
      if (spent + fees + take * unit + f <= budgetUsd + 1e-9) { spent += take * unit; fees += f; contracts += take; fills.push({ price: l.price, contracts: take, feeUsd: round(f, 4) }); break; }
      take = Math.floor(take * 0.98) - (take < 50 ? 1 : 0);
    }
    if (budgetUsd - spent - fees < unit) break;
  }
  return { contracts, spentUsd: round(spent, 4), feesUsd: round(fees, 4), avgCents: contracts ? round((spent / contracts) * 100, 4) : null, fills };
}
export function walkSell(levels, { contracts, minCents, fee }) {
  let left = contracts; let proceeds = 0; let fees = 0; let sold = 0;
  const fills = [];
  for (const l of levels) {
    if (l.price < minCents - 1e-9 || left <= 0) break;
    const take = Math.min(l.size, left);
    const f = fee(take, l.price).usd || 0;
    proceeds += (take * l.price) / 100; fees += f; sold += take; left -= take;
    fills.push({ price: l.price, contracts: take, feeUsd: round(f, 4) });
  }
  return { contracts: sold, proceedsUsd: round(proceeds, 4), feesUsd: round(fees, 4), avgCents: sold ? round((proceeds / sold) * 100, 4) : null, fills };
}

export function createPortfolios({ db, venues, log = console.log, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const q = {
    pfByModel: db.prepare('SELECT * FROM portfolios WHERE model = ? AND closed_at IS NULL ORDER BY epoch DESC LIMIT 1'),
    pfAll: db.prepare('SELECT * FROM portfolios ORDER BY model, epoch'),
    pfGet: db.prepare('SELECT * FROM portfolios WHERE id = ?'),
    pfIns: db.prepare('INSERT INTO portfolios (id, model, epoch, created_at, start_cash, cash, peak, day_key, day_start, breaker, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)'),
    pfCash: db.prepare('UPDATE portfolios SET cash = ? WHERE id = ?'),
    pfPeak: db.prepare('UPDATE portfolios SET peak = ?, day_key = ?, day_start = ? WHERE id = ?'),
    pfBreaker: db.prepare('UPDATE portfolios SET breaker = ? WHERE id = ?'),
    pfClose: db.prepare('UPDATE portfolios SET closed_at = ?, note = ? WHERE id = ?'),
    posOpen: db.prepare("SELECT * FROM positions WHERE portfolio = ? AND status = 'open' ORDER BY opened_at"),
    posAll: db.prepare('SELECT * FROM positions WHERE portfolio = ? ORDER BY opened_at DESC LIMIT ?'),
    posFind: db.prepare("SELECT * FROM positions WHERE portfolio = ? AND market = ? AND side = ? AND status = 'open' LIMIT 1"),
    posOpenMarket: db.prepare("SELECT * FROM positions WHERE market = ? AND status = 'open'"),
    posAllOpen: db.prepare("SELECT * FROM positions WHERE status = 'open'"),
    holds: db.prepare("SELECT 1 FROM positions p JOIN portfolios f ON f.id = p.portfolio WHERE f.model = ? AND f.closed_at IS NULL AND p.market = ? AND p.status = 'open' LIMIT 1"),
    posIns: db.prepare(`INSERT INTO positions (id, portfolio, market, side, decision, venue, ticker, event, title, category, origin, closes, groups, opened_at, contracts, cost_usd, fees_usd, status, p_side, p_side_lo)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`),
    posAdd: db.prepare('UPDATE positions SET contracts = contracts + ?, cost_usd = cost_usd + ?, fees_usd = fees_usd + ?, p_side = ?, p_side_lo = ? WHERE id = ?'),
    posMark: db.prepare('UPDATE positions SET mark_cents = ?, mark_at = ? WHERE id = ?'),
    posBelief: db.prepare('UPDATE positions SET p_side = ?, p_side_lo = ? WHERE id = ?'),
    posClose: db.prepare('UPDATE positions SET status = ?, closed_at = ?, outcome = ?, exit_reason = ?, proceeds_usd = proceeds_usd + ?, fees_usd = fees_usd + ? WHERE id = ?'),
    ordIns: db.prepare(`INSERT INTO orders (id, portfolio, decision, market, side, action, decided_at, executed_at, status, limit_cents, budget_usd, contracts, avg_cents, fees_usd, cash_usd, latency_ms, reason, detail)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    ordList: db.prepare('SELECT * FROM orders WHERE portfolio = ? ORDER BY decided_at DESC LIMIT ?'),
    eqIns: db.prepare('INSERT OR IGNORE INTO equity (portfolio, at, equity, cash, cost_open, mark_open, open_positions) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    eqLast: db.prepare('SELECT * FROM equity WHERE portfolio = ? ORDER BY at DESC LIMIT 1'),
    eqSeries: db.prepare('SELECT at, equity, cash, cost_open, mark_open, open_positions FROM equity WHERE portfolio = ? ORDER BY at'),
    closedPos: db.prepare("SELECT * FROM positions WHERE portfolio = ? AND status != 'open' ORDER BY closed_at"),
  };
  const busy = new Set();

  function ensure(model, now = Date.now(), note = 'created') {
    let pf = q.pfByModel.get(model.id);
    if (pf) return pf;
    const prev = db.prepare('SELECT MAX(epoch) AS e FROM portfolios WHERE model = ?').get(model.id).e || 0;
    const id = `pf-${model.id}-${prev + 1}`;
    db.tx(() => {
      q.pfIns.run(id, model.id, prev + 1, now, RISK.startCash, RISK.startCash, RISK.startCash, etDayKey(now), RISK.startCash, note);
      db.append('portfolio.created', id, { model: model.id, epoch: prev + 1, startCash: RISK.startCash, note }, now);
      q.eqIns.run(id, now, RISK.startCash, RISK.startCash, 0, 0, 0);
    });
    pf = q.pfGet.get(id);
    return pf;
  }
  const posView = (p) => ({ id: p.id, market: p.market, side: p.side, decision: p.decision, venue: p.venue, ticker: p.ticker, event: p.event, title: p.title, category: p.category, origin: p.origin, closes: p.closes,
    groups: jsonOr(p.groups, []), openedAt: p.opened_at, contracts: p.contracts, cost: round(p.cost_usd + p.fees_usd, 4), costUsd: p.cost_usd, feesUsd: p.fees_usd, proceedsUsd: p.proceeds_usd,
    status: p.status, closedAt: p.closed_at, outcome: p.outcome, exitReason: p.exit_reason, markCents: p.mark_cents, markAt: p.mark_at, pSide: p.p_side, pSideLo: p.p_side_lo,
    value: p.status === 'open' ? round((p.contracts * markOf(p)) / 100, 4) : null,
    pnl: p.status === 'open' ? round((p.contracts * markOf(p)) / 100 - (p.cost_usd + p.fees_usd), 4) : round(p.proceeds_usd - (p.cost_usd + p.fees_usd), 4) });
  // Until a position's first mark (normally taken at the fill), it is carried at its average fill price.
  const markOf = (p) => (p.mark_cents != null ? p.mark_cents : p.contracts > 0 ? (p.cost_usd / p.contracts) * 100 : 0);
  function stateOf(pf) {
    const open = q.posOpen.all(pf.id).map(posView);
    const markValue = open.reduce((a, p) => a + (p.value || 0), 0);
    const costOpen = open.reduce((a, p) => a + p.cost, 0);
    return { pf, open, cash: pf.cash, equity: round(pf.cash + markValue, 4), markValue: round(markValue, 4), costOpen: round(costOpen, 4) };
  }
  async function bookOf(venue, ticker) {
    return venues[venue].mod.orderbook(ticker, { research: true, depth: 30 });
  }
  async function feeOf(venue, ticker) {
    try { return await venues[venue].mod.feeInfo(ticker); } catch { return venue === 'kalshi' ? { type: 'quadratic', multiplier: 1, estimated: true } : { rate: 0.05, exponent: 1, enabled: true, estimated: true }; }
  }

  // Enter a position for one model. opp: { decisionId, market (row), side, pSide, pSideLo, costCents, depth2cUsd, hoursToClose, pairId, origin, title, decidedAt }
  async function enter(model, opp, { regime = 'normal', now = Date.now() } = {}) {
    const pf = ensure(model, now);
    const key = `${pf.id}|${opp.market.id}`;
    if (busy.has(key)) return null;
    busy.add(key);
    try {
      const s = stateOf(pf);
      const halt = haltState(pf, s.equity, now);
      if (halt.trip) db.tx(() => { q.pfBreaker.run(JSON.stringify(halt.trip), pf.id); db.append('risk.breaker', pf.id, halt.trip, now); });
      const existing = q.posFind.get(pf.id, opp.market.id, opp.side);
      const opposite = q.posFind.get(pf.id, opp.market.id, opp.side === 'yes' ? 'no' : 'yes');
      const groups = groupKeys(opp.market, { pairId: opp.pairId });
      const sized = opposite ? { usd: 0, blocked: 'Holding the opposite side of this market.', caps: [] }
        : existing ? { usd: 0, blocked: 'Already holding this position; DIINE does not add to positions automatically.', caps: [] }
          : sizeOrder({ equity: s.equity, cash: s.cash, positions: s.open, pSideLo: opp.pSideLo, costCents: opp.costCents, depth2cUsd: opp.depth2cUsd, groups, hoursToClose: opp.hoursToClose, modelKelly: (model.config && model.config.kelly) ?? RISK.kellyMax, regime, halted: halt.halted });
      const decidedAt = opp.decidedAt || now;
      if (!(sized.usd > 0)) {
        const id = newId('o', key);
        db.tx(() => {
          q.ordIns.run(id, pf.id, opp.decisionId, opp.market.id, opp.side, 'buy', decidedAt, null, 'skipped', null, 0, 0, null, 0, 0, null, sized.blocked, JSON.stringify({ caps: sized.caps, kellyFraction: sized.kellyFraction, equity: s.equity }));
          db.append('order.skipped', id, { portfolio: pf.id, decision: opp.decisionId, market: opp.market.id, side: opp.side, reason: sized.blocked }, now);
        });
        return { status: 'skipped', reason: sized.blocked };
      }
      // Latency, then a fresh book.
      if (RISK.latencyMs) await sleep(RISK.latencyMs);
      const t1 = Date.now();
      const limit = Math.min(opp.pSideLo * 100 - 1, opp.costCents + RISK.limitSlackCents);
      let book = null; let err = null;
      try { book = await bookOf(opp.market.venue, opp.market.ticker); } catch (e) { err = e.message; }
      const fee = feeFor(opp.market.venue, await feeOf(opp.market.venue, opp.market.ticker));
      const w = book ? walkBuy(levelsToBuy(book, opp.side), { budgetUsd: sized.usd, limitCents: limit, fee }) : { contracts: 0, spentUsd: 0, feesUsd: 0, avgCents: null, fills: [] };
      const status = !book ? 'failed' : w.contracts <= 0 ? 'failed' : w.spentUsd + w.feesUsd >= sized.usd * 0.98 - 0.5 ? 'filled' : 'partial';
      const reason = !book ? `Order book unavailable: ${err}` : w.contracts <= 0 ? `Nothing offered at ${round(limit, 2)}¢ or less when the order arrived.` : status === 'partial' ? `Filled $${round(w.spentUsd + w.feesUsd, 2)} of $${sized.usd} under the ${round(limit, 2)}¢ limit.` : null;
      const oid = newId('o', key);
      const cashOut = round(w.spentUsd + w.feesUsd, 4);
      db.tx(() => {
        const cur = q.pfGet.get(pf.id);
        q.ordIns.run(oid, pf.id, opp.decisionId, opp.market.id, opp.side, 'buy', decidedAt, t1, status, round(limit, 4), sized.usd, w.contracts, w.avgCents, w.feesUsd, -cashOut, t1 - decidedAt, reason,
          JSON.stringify({ fills: w.fills, caps: sized.caps, kellyFraction: sized.kellyFraction, bookObservedAt: book && book.observedAt, bestAsk: book ? (levelsToBuy(book, opp.side)[0] || {}).price ?? null : null, sawCost: opp.costCents }));
        if (w.contracts > 0) {
          q.pfCash.run(round(cur.cash - cashOut, 4), pf.id);
          const pid = newId('p', key);
          q.posIns.run(pid, pf.id, opp.market.id, opp.side, opp.decisionId, opp.market.venue, opp.market.ticker, opp.market.event || null, opp.title, opp.market.category || null, opp.origin || null, opp.market.closes || null, JSON.stringify(groups), t1, w.contracts, w.spentUsd, w.feesUsd, opp.pSide, opp.pSideLo);
          // Marked at once at the best bid on the same fresh book: what the contracts could be sold for now.
          const bid = (levelsToSell(book, opp.side)[0] || {}).price;
          q.posMark.run(bid ?? 0, t1, pid);
        }
        db.append(`order.${status}`, oid, { portfolio: pf.id, model: model.id, decision: opp.decisionId, market: opp.market.id, side: opp.side, budgetUsd: sized.usd, limitCents: round(limit, 4), contracts: w.contracts, avgCents: w.avgCents, feesUsd: w.feesUsd, cashUsd: -cashOut, latencyMs: t1 - decidedAt, reason, caps: sized.caps }, t1);
      });
      snapshot(model, t1, true);
      return { status, contracts: w.contracts, avgCents: w.avgCents, cashUsd: cashOut, reason };
    } finally { busy.delete(key); }
  }

  async function sell(model, pos, { reason, minCents, now = Date.now() }) {
    const pf = q.pfGet.get(pos.portfolio);
    let book = null; let err = null;
    try { book = await bookOf(pos.venue, pos.ticker); } catch (e) { err = e.message; }
    const fee = feeFor(pos.venue, await feeOf(pos.venue, pos.ticker));
    const w = book ? walkSell(levelsToSell(book, pos.side), { contracts: pos.contracts, minCents, fee }) : { contracts: 0, proceedsUsd: 0, feesUsd: 0, avgCents: null, fills: [] };
    const t1 = Date.now();
    const oid = newId('o', pos.id);
    const status = !book || w.contracts <= 0 ? 'failed' : w.contracts >= pos.contracts ? 'filled' : 'partial';
    const net = round(w.proceedsUsd - w.feesUsd, 4);
    db.tx(() => {
      q.ordIns.run(oid, pf.id, pos.decision, pos.market, pos.side, 'sell', now, t1, status, minCents, null, w.contracts, w.avgCents, w.feesUsd, net, t1 - now, !book ? `Order book unavailable: ${err}` : reason, JSON.stringify({ fills: w.fills }));
      if (w.contracts > 0) {
        q.pfCash.run(round(pf.cash + net, 4), pf.id);
        if (w.contracts >= pos.contracts) q.posClose.run('closed', t1, null, reason, w.proceedsUsd, w.feesUsd, pos.id);
        else {
          // Partial exit: split the remainder into the same position by reducing contracts and cost pro rata.
          const share = w.contracts / pos.contracts;
          db.prepare('UPDATE positions SET contracts = contracts - ?, cost_usd = cost_usd * ?, fees_usd = fees_usd * ? WHERE id = ?').run(w.contracts, 1 - share, 1 - share, pos.id);
          const pid = newId('p', `${pos.id}|part`);
          q.posIns.run(pid, pf.id, pos.market, pos.side, pos.decision, pos.venue, pos.ticker, pos.event, pos.title, pos.category, pos.origin, pos.closes, pos.groups, pos.opened_at, w.contracts, pos.cost_usd * share, pos.fees_usd * share, pos.p_side, pos.p_side_lo);
          q.posClose.run('closed', t1, null, `${reason} (partial)`, w.proceedsUsd, w.feesUsd, pid);
        }
      }
      db.append(`order.${status}`, oid, { portfolio: pf.id, model: model.id, action: 'sell', position: pos.id, market: pos.market, side: pos.side, contracts: w.contracts, avgCents: w.avgCents, feesUsd: w.feesUsd, cashUsd: net, reason }, t1);
    });
    return { status, contracts: w.contracts, net };
  }

  // Marks and model-driven exits. beliefs: Map `${market}|${side}` -> { pSide, pSideLo } from this cycle.
  async function manage(model, { rowOf, beliefs, now = Date.now() }) {
    const pf = ensure(model, now);
    // The drawdown breaker is checked every pass, not only when an order is tried.
    const h0 = haltState(pf, stateOf(pf).equity, now);
    if (h0.trip) db.tx(() => { q.pfBreaker.run(JSON.stringify(h0.trip), pf.id); db.append('risk.breaker', pf.id, h0.trip, now); });
    for (const p of q.posOpen.all(pf.id)) {
      const row = rowOf(p.market);
      if (row) {
        const mark = p.side === 'yes' ? row.bid : row.ask != null ? 100 - row.ask : null;
        if (mark != null) q.posMark.run(mark, now, p.id);
      }
      const b = beliefs.get(`${p.market}|${p.side}`);
      if (b && b.pSide != null) q.posBelief.run(b.pSide, b.pSideLo ?? null, p.id);
      if (b && b.pSide != null && row && model.config.exits !== false) {
        const bid = p.side === 'yes' ? row.bid : row.ask != null ? 100 - row.ask : null;
        const feeEst = bid != null ? 0.07 * bid * (1 - bid / 100) / 100 * 100 : 0; // cents per contract (Kalshi formula as a conservative estimate)
        if (bid != null && bid - feeEst >= b.pSide * 100) {
          await sell(model, p, { reason: `Edge gone: the ${p.side === 'yes' ? 'Yes' : 'No'} bid (${round(bid, 1)}¢) reached DIINE's probability (${round(b.pSide * 100, 1)}%).`, minCents: Math.max(1, bid - 2), now });
        }
      }
    }
    snapshot(model, now);
  }

  // Settle positions on resolved markets. resolution: { outcome: 'yes'|'no', at }
  function settle(marketId, resolution, now = Date.now()) {
    const out = [];
    for (const p of q.posOpenMarket.all(marketId)) {
      const isVoid = resolution.outcome === 'void';
      const payout = isVoid ? p.cost_usd : resolution.outcome === p.side ? p.contracts : 0;
      db.tx(() => {
        const pf = q.pfGet.get(p.portfolio);
        q.pfCash.run(round(pf.cash + payout, 4), pf.id);
        q.posClose.run('settled', resolution.at || now, resolution.outcome, isVoid ? 'market voided: cost refunded, fees not' : resolution.outcome === p.side ? 'won at resolution' : 'lost at resolution', payout, 0, p.id);
        db.append('position.settled', p.id, { portfolio: p.portfolio, market: p.market, side: p.side, outcome: resolution.outcome, payoutUsd: payout, costUsd: round(p.cost_usd + p.fees_usd, 4), pnlUsd: round(payout - p.cost_usd - p.fees_usd, 4) }, now);
      });
      out.push({ portfolio: p.portfolio, position: p.id, payout });
    }
    return out;
  }

  // Equity point: every 30 minutes, after every trade, and at the end of each Eastern day.
  function snapshot(model, now = Date.now(), force = false) {
    const pf = ensure(model, now);
    const s = stateOf(pf);
    const last = q.eqLast.get(pf.id);
    const day = etDayKey(now);
    db.tx(() => {
      const peak = Math.max(pf.peak, s.equity);
      if (pf.day_key !== day) q.pfPeak.run(peak, day, s.equity, pf.id);
      else if (peak !== pf.peak) q.pfPeak.run(peak, pf.day_key, pf.day_start, pf.id);
      if (force || !last || now - last.at >= 30 * 60e3 || etDayKey(last.at) !== day) q.eqIns.run(pf.id, now, round(s.equity, 4), round(s.cash, 4), round(s.costOpen, 4), round(s.markValue, 4), s.open.length);
    });
    return s;
  }

  // ---------------------------------------------------------------- Metrics
  function metrics(model, now = Date.now()) {
    const pf = ensure(model, now);
    const s = stateOf(pf);
    const series = q.eqSeries.all(pf.id);
    const closed = q.closedPos.all(pf.id).map(posView);
    // Daily closes (last point of each Eastern day).
    const daily = [];
    for (const pt of series) { const d = etDayKey(pt.at); if (daily.length && daily[daily.length - 1].day === d) daily[daily.length - 1] = { day: d, equity: pt.equity, at: pt.at }; else daily.push({ day: d, equity: pt.equity, at: pt.at }); }
    const rets = daily.slice(1).map((d, i) => d.equity / daily[i].equity - 1);
    let peak = -Infinity; let mdd = 0;
    for (const pt of series) { peak = Math.max(peak, pt.equity); mdd = Math.min(mdd, pt.equity / peak - 1); }
    const sd = (xs) => { const m = mean(xs); return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(1, xs.length - 1)); };
    const enoughRisk = rets.length >= 30 && closed.length >= 20;
    const sharpe = enoughRisk && sd(rets) > 0 ? round((mean(rets) / sd(rets)) * Math.sqrt(365), 2) : null;
    const down = rets.filter((x) => x < 0);
    const sortino = enoughRisk && down.length > 1 ? round((mean(rets) / Math.sqrt(down.reduce((a, x) => a + x * x, 0) / down.length)) * Math.sqrt(365), 2) : null;
    const back = (days) => { const t = now - days * DAY; let v = null; for (const pt of series) { if (pt.at > t) break; v = pt.equity; } return v; };
    const retOver = (days) => { const v = back(days); return v ? round(s.equity / v - 1, 5) : null; };
    const realized = closed.reduce((a, p) => a + (p.pnl || 0), 0);
    const unrealized = s.open.reduce((a, p) => a + (p.pnl || 0), 0);
    const byCat = new Map();
    for (const p of s.open) byCat.set(p.category || 'Other', (byCat.get(p.category || 'Other') || 0) + p.cost);
    const byOrigin = new Map();
    for (const p of [...closed, ...s.open]) { const k = p.origin || 'other'; const e = byOrigin.get(k) || { origin: k, positions: 0, pnl: 0, open: 0 }; e.positions++; e.pnl += p.pnl || 0; if (p.status === 'open') e.open++; byOrigin.set(k, e); }
    const days = series.length ? (now - series[0].at) / DAY : 0;
    const tbill = round((1 + 0.043) ** (days / 365) - 1, 5);
    return {
      portfolio: { id: pf.id, model: pf.model, epoch: pf.epoch, createdAt: pf.created_at, startCash: pf.start_cash, breaker: jsonOr(pf.breaker, null), note: pf.note },
      value: s.equity, cash: round(s.cash, 2), invested: s.costOpen, markValue: s.markValue, open: s.open, closedCount: closed.length,
      realizedPnl: round(realized, 2), unrealizedPnl: round(unrealized, 2), totalReturn: round(s.equity / pf.start_cash - 1, 5),
      returns: { day: retOver(1), week: retOver(7), month: retOver(30), cumulative: round(s.equity / pf.start_cash - 1, 5) },
      maxDrawdown: round(mdd, 5), sharpe, sortino, riskNote: enoughRisk ? null : `Sharpe and Sortino ratios need 30 daily returns and 20 closed positions (has ${rets.length} and ${closed.length}).`,
      utilization: s.equity > 0 ? round(s.costOpen / s.equity, 4) : 0, exposureByCategory: [...byCat.entries()].map(([k, v]) => ({ category: k, cost: round(v, 2), share: s.equity > 0 ? round(v / s.equity, 4) : 0 })),
      byStrategy: [...byOrigin.values()].map((e) => ({ ...e, pnl: round(e.pnl, 2) })),
      wins: closed.filter((p) => p.pnl > 0).length, losses: closed.filter((p) => p.pnl <= 0).length,
      equityCurve: series.map((pt) => ({ t: pt.at, equity: round(pt.equity, 2), cash: round(pt.cash, 2) })),
      benchmarks: { cash: 0, tbill, days: round(days, 2) }, closed: closed.slice(-200).reverse(), orders: q.ordList.all(pf.id, 100).map((o) => ({ ...o, detail: jsonOr(o.detail, null) })),
      dailyReturns: rets.length, medianDaily: rets.length ? round(quantile(rets, 0.5), 5) : null,
    };
  }
  function clearBreaker(model, by, now = Date.now()) {
    const pf = ensure(model, now);
    const b = jsonOr(pf.breaker, null);
    if (!b || !b.tripped || b.clearedAt) return { ok: false, error: 'The breaker is not tripped.' };
    const s = stateOf(pf);
    db.tx(() => { q.pfBreaker.run(JSON.stringify({ ...b, clearedAt: now, clearedBy: by }), pf.id); q.pfPeak.run(s.equity, pf.day_key, pf.day_start, pf.id); db.append('risk.breaker.cleared', pf.id, { by, equity: s.equity }, now); });
    return { ok: true };
  }
  // A new epoch: the old portfolio is closed (kept, visible) and a fresh one starts. Owner only.
  function newEpoch(model, { by, reason }, now = Date.now()) {
    const pf = ensure(model, now);
    if (q.posOpen.all(pf.id).length) return { ok: false, error: 'Close or settle open positions first; an epoch cannot start with positions open.' };
    db.tx(() => { q.pfClose.run(now, `closed: ${reason}`, pf.id); db.append('portfolio.epoch', pf.id, { by, reason, closedEquity: stateOf(pf).equity }, now); });
    return { ok: true, portfolio: ensure(model, now, `new epoch: ${reason}`) };
  }
  return { ensure, enter, manage, settle, snapshot, metrics, stateOf, clearBreaker, newEpoch, holds: (modelId, marketId) => !!q.holds.get(modelId, marketId), allOpen: () => q.posAllOpen.all().map(posView), all: () => q.pfAll.all(), positions: (pfId, n = 500) => q.posAll.all(pfId, n).map(posView) };
}
