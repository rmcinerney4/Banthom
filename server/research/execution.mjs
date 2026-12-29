// Execution quality: what it would actually cost to take a position now, from the live order book.
//
// For a stake in dollars, walks the book on the side to buy (Yes asks, or No at 100 − Yes bids), adds the
// venue's taker fee per fill, and reports the average price paid, slippage beyond the best price, the
// depth available within 2¢ of the best price, the spread, and how old the book is. Nothing is assumed
// about hidden liquidity or about getting filled inside the spread.
import { levelsToBuy, feeFor } from '../diine/opportunity.mjs';
import { round } from './math.mjs';

export function fillFor(book, side, stakeUsd, { venue, fee } = {}) {
  const levels = levelsToBuy(book, side);
  if (!levels.length) return { ok: false, reason: `No ${side === 'yes' ? 'Yes' : 'No'} offers on the book.` };
  const f = feeFor(venue, fee || {});
  let spent = 0; let contracts = 0; let fees = 0;
  for (const l of levels) {
    if (spent >= stakeUsd) break;
    const room = stakeUsd - spent;
    const unit = l.price / 100;
    const take = Math.min(l.size, Math.floor(room / unit));
    if (take <= 0) break;
    spent += take * unit; contracts += take;
    const fe = f(take, l.price);
    fees += fe.usd || 0;
  }
  if (!contracts) return { ok: false, reason: 'The best offer is larger than the stake.' };
  const best = levels[0].price;
  const avg = (spent / contracts) * 100;
  const within2 = levels.filter((l) => l.price <= best + 2).reduce((a, l) => a + (l.size * l.price) / 100, 0);
  return {
    ok: true, side, contracts, spentUsd: round(spent, 2), feesUsd: round(fees, 2), avgCents: round(avg, 2), bestCents: round(best, 2),
    allInCents: round(avg + (fees / contracts) * 100, 3), slippageCents: round(avg - best, 2), filled: spent >= stakeUsd * 0.98, depth2cUsd: round(within2, 0),
  };
}

// Grade from spread, depth near the best price and slippage for the reference stake.
export function executionQuality(book, side, { venue, fee, stakeUsd = 500, now = Date.now() } = {}) {
  if (!book) return { grade: 'F', reason: 'No order book.', ok: false };
  const bestBid = book.bids && book.bids[0] ? book.bids[0].price : null;
  const bestAsk = book.asks && book.asks[0] ? book.asks[0].price : null;
  const spread = bestBid != null && bestAsk != null ? bestAsk - bestBid : null;
  const fill = fillFor(book, side, stakeUsd, { venue, fee });
  const ageS = book.observedAt ? Math.round((now - book.observedAt) / 1000) : null;
  let grade = 'D';
  if (fill.ok && spread != null) {
    if (spread <= 2 && fill.filled && fill.slippageCents <= 1 && fill.depth2cUsd >= 2000) grade = 'A';
    else if (spread <= 4 && fill.filled && fill.slippageCents <= 2 && fill.depth2cUsd >= 750) grade = 'B';
    else if (spread <= 8 && fill.depth2cUsd >= 250) grade = 'C';
  }
  if (!fill.ok) grade = 'F';
  return { ok: fill.ok, grade, spread: round(spread, 2), fill, stakeUsd, bookAgeS: ageS, bestBid, bestAsk };
}
