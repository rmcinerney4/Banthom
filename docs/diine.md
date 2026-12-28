# DIINE: prediction-market intelligence

DIINE is Banthom's research section for unusual trading and pricing gaps on Kalshi and Polymarket. It
has two parts, kept separate on purpose:

- **Findings** (activity monitoring): markets where someone took an unusual position, judged against the
  market's own history, that the ordinary explanations DIINE can check don't account for. Each finding
  carries six scores with the parts behind them, a plain-English summary, the evidence, risk factors, a
  pricing check and links.
- **Arbitrage**: hedged Kalshi–Polymarket pairs and single-venue outcome sets that are positive after
  taker fees, spreads and order-book depth, classed by how much of that is confirmed.

A finding is a research lead, not evidence that anyone did anything wrong. Every score is an index for
ranking evidence, never a probability. Nothing in DIINE is trading advice, and DIINE never places orders.

**Model 0.3 (December 28, 2026)** adds, on top of model 0.2:

- **News timing**: GDELT coverage matching the market, checked for candidate findings and large
  repricings. Coverage before the positions is an ordinary explanation; coverage only after them is
  reported as such.
- **Wallet track records**: each profiled wallet's closed positions from before the trade.
- **Calibration and fair probabilities**: a Bayesian recalibration of each venue's prices, tested in time
  order on resolved markets, with Brier score, log loss and calibration error. It is shown only when it
  beats the raw price out of sample.
- **Directional value opportunities**, gated on simulated net returns out of sample.
- **Opportunity briefs**, each with:
  - what was detected and why it matters
  - the probabilities
  - net return, liquidity and a confidence checklist
  - risks and time sensitivity
  - steps and links
- **Live updates**: server-sent events to the browser, and Polymarket's public WebSocket for the books of
  current opportunities.
- **A SQLite store** (Node's built-in `node:sqlite`).
- **Health reporting**, and the empirical track record of each confidence grade.

## Where it lives

DIINE is its own website, served by the Banthom server and sharing its live venue data:

- **`/diine`** on Banthom's address (for example `https://web-production-171094a8.up.railway.app/diine`).
- **Its own domain**, once one is pointed at the Railway service: list it in `DIINE_HOSTS` and DIINE is
  served at `/` there. Set `BANTHOM_URL` to Banthom's address so DIINE's links back to Banthom are
  absolute; without it they go to `/banthom` on the DIINE domain.

| Route (hash) | What it shows |
| --- | --- |
| `#findings` (default; `#anomalies` still works) | Suspicious activity (ranked cards), moves explained by public information, unusual-but-set-aside positioning, and what was screened out before analysis |
| `#arbitrage` (`#opportunities` still works) | Arbitrage and mispricing, each with a plain-English summary |
| `#markets` | Every market analyzed in the last two days, with both models' results |
| `#model` | How findings are made and scored, validation since launch, the backtest, data-source health |
| `#m-<venue>-<id>` | Market analysis: what DIINE found, scores with parts, chart with the examined window and repricings, evidence, ordinary explanations, positions, wallets, book, timeline, related markets, pricing check, sources |
| `#w-<address>` | Wallet page (Polymarket addresses only) |
| `#o-<id>` | Opportunity detail: summary, legs, fills, fees, net, capital, lockup against Treasury bills, maximum loss, risks |

## Architecture

```
server/kalshi.mjs, server/polymarket.mjs   venue adapters: trades, fees, wallets, market state, resolved markets
server/diine/stats.mjs                     statistics: tail model, comparison-corrected rarity, effective N, intervals
server/diine/detect.mjs                    model 0.2 (current): repricings, positioning, evidence, explanations, classes, dimensions, text
server/diine/model.mjs                     model 0.1 (previous), kept running for comparison and the backtest
server/diine/opportunity.mjs               fee and arbitrage maths, mismatch and cost-of-capital checks, summaries
server/diine/validate.mjs                  validation figures from tracked findings
server/diine/backtest.mjs                  replay of both models over resolved markets, and the daily job
server/diine/calibrate.mjs                 calibration: samples, Bayesian recalibration, time-ordered test, fair value, value checks, daily job
server/diine/news.mjs                      news timing from GDELT: keywords, slow lane, circuit breaker, timing against a trade
server/diine/polyws.mjs                    live Polymarket order books over the public market WebSocket
server/diine/brief.mjs                     opportunity briefs: what, why, money, liquidity, confidence checklist, time, steps, links
server/diine/store.mjs                     SQLite store (node:sqlite), with JSON fallback
server/diine/engine.mjs                    scan scheduler, state, persistence, tracking, live re-evaluation, event stream, read APIs
server/diine/explain.mjs                   optional AI summary through Anthropic's Messages API
src/diine/*.jsx, src/styles/55-diine.css   the pages
```

The models only see normalized trades: `{ id, t, dir (+1 bought Yes, −1 bought No), price (cents paid
for the side bought), priceYes, size, usd, wallet, tx }`. A Polymarket sell of Yes is treated as a buy of
No at 100 − price, which has the same payoff.

## Why model 0.1 was replaced

Model 0.1 averaged nine factors with fixed weights and called a market a signal at 40+. In production it
held about 1,560 "active signals" at once. The causes:

1. **Decided markets fired every factor.** When an outcome became known, the price jumped, volume spiked,
   traders bought the winner at 97–99¢ in size, flow went one-sided, and it was close to the scheduled
   close: all nine factors read that as unusual.
2. **The largest trade of the day was compared with single trades.** In a busy market the largest of
   thousands of trades always sits several deviations above the typical one.
3. **Size was measured in dollars spent**, so $50,000 at 99¢ (at most $500 to gain) counted for more than
   $2,000 at 5¢ ($38,000 to gain).
4. **Order of events was ignored.** Buying after a repricing (reacting to news) scored the same as buying
   before it.
5. **A flat average of weak factors** let several mild, unrelated readings add up to a signal.

## How a finding is made (model 0.2, extended in 0.3)

1. **Screen every open market** from the live snapshot before fetching anything. Set aside and counted:
   24-hour volume under `DIINE_MIN_USD24`; no two-sided quote; stale snapshot; trading halted or a
   resolution proposed, disputed or done (Polymarket); and markets decided in price long ago (less than
   0.08 bits of uncertainty both now and a day ago, about 99¢/1¢). The rest are ranked by 24-hour volume
   weighted by remaining uncertainty (binary entropy of the price, or of yesterday's price for markets that
   just moved) and by their 24-hour move in log-odds. The budget is filled from markets people opened,
   the largest moves, unusual turnover (relative to the median), markets closing within two days, then a
   rotation, with no category above 40%.
2. **Fetch** seven days of trades, seven days of hourly prices, the order book and the market's state
   (Kalshi status, result, expected expiration and strike date; Polymarket resolution status, accepting
   orders and game start).
3. **Rebuild orders** from fills: Kalshi fills with the same timestamp and side; Polymarket fills in one
   transaction by one wallet. Each order has its cost, shares, average price and **potential gain**
   (shares × (100¢ − price paid)): what it wins if right.
4. **Find repricings**: windows of 1–24 hours whose log-odds move is large against the market's own
   hourly log-odds volatility (median absolute deviation, floored at a one-cent move). Scanning about
   1,500 windows produces large-looking moves by chance, so a move counts only above √(2 ln M) volatility
   units, M being the number of windows scanned; strength runs from 0 at that bar to 1 three units above.
5. **Market state.** From the venue where it reports one (settled, closed, resolving, halted); otherwise
   *decided* when the price moved into the near-certain zone (under 0.25 bits, about 96¢/4¢) through a
   repricing and has stayed there, or sits there after the scheduled event time; *near-certain* when it is
   in that zone without such a move.
6. **Examine positioning** in two windows:
   - *Retrospective*: the 24 hours **before** each repricing that ended in the last 72 hours. Trading during
     and in the 12 hours after a move is reaction and is left out of both the window and the comparison.
   - *Live*: since the last repricing settled (2 hours after it ended), up to 24 hours, at least 3 hours
     long. Never in a market that is decided, settled, closed, resolving or halted.
   The comparison is the same market's earlier (and, after a repricing, later) windows of the same length.
7. **Weigh the evidence** (each line 0–1):

   | Line | What it measures |
   | --- | --- |
   | Unusually large position | The largest position (Polymarket: one wallet's orders added up; Kalshi: one order) against the comparison windows' positions, by potential gain. Rarity comes from a tail model (empirical below the 90th percentile, a Pareto tail fitted by the Hill estimator above it, tail scale floored), corrected for how many positions there were: P(largest of n ≥ x) = 1 − (1 − q)ⁿ. Strength runs from rarer than 1 in 10 to rarer than 1 in 10,000. It is scaled by the economic weight of the stake, √(cost × potential gain), from $250 to $5,000 on a log scale, so neither a $50,000 buy at 99¢ nor a $20 lottery ticket at 1¢ counts as large |
   | Directional flow above normal | The side's total potential gain in the window against the median of comparison windows (2× → 0, about 11× → 1) |
   | Concentrated in few traders | Effective number of traders (1 / Herfindahl) on the flagged side against its usual value (8× fewer → 1). Kalshi uses orders, at 60% weight, because separate orders may be one trader |
   | Ahead of the repricing | Retrospective only: repricing strength × the share of the move that came after the position's own hour (so it isn't the trade's own impact) × lead time (half weight at zero, full at 3 hours) × √(share of the move that has held since) |
   | Atypical wallet | Polymarket only, from wallet profiles: new (1 day → 1, 30 days → 0, log scale), idle before (14 days → 0, 180 days → 1), few markets traded, most of its 30-day trading here, and a position far larger than the wallet's largest trade elsewhere (3× → 0, 100× → 1), weighted by the wallet's share of the side's buying |
   | Co-timed new wallets | Polymarket only: two or more wallets under a week old that started buying the same side within two hours of each other. A timing pattern only; DIINE never links wallets to people |

   **Anomaly** = 100 × size × (0.35 + 0.65 × corroboration), where corroboration combines lead (weight 1),
   wallet (1), co-timed wallets (0.8), concentration (0.6) and flow (0.5) as a noisy OR. Size alone
   therefore reaches at most 35.
8. **Check ordinary explanations** (each 0–1; false-positive risk is their noisy OR):

   | Explanation | Strength |
   | --- | --- |
   | Near-certain side | The flagged side bought at 85¢ → 0, at 97¢ → 1 (at most 3% to gain: collecting yield) |
   | Following a trend | The price was already moving that way in the 24 hours before (0.7 × ramp from 1 to 3 volatility units) |
   | Broad participation | More traders than usual on the side (0.6 × ramp of log₂ ratio from 0 to 2) |
   | Other venue moved first | The matching market on the other venue moved the same way in the 6 hours before (verified pair at full weight, suggested at 60%) |
   | Live or scheduled event | During a live game (0.85) or around a scheduled release or expected expiration (0.5) |
   | Trades both sides | The largest Polymarket wallet bought both sides here over 7 days (market making or arbitrage) |
   | Thin order book | Wide spread or little depth near the price, ranked against recently scanned markets (at most 0.5) |
   | Block trade | Kalshi: the largest position includes a negotiated block trade (0.4) |

9. **Two stages.** Stage 1 runs on trades, prices, book and state. Only when it finds positioning worth
   checking does stage 2 profile the wallets behind it (up to 3 per market, 40 per cycle) and fetch the
   matching market's prices on the other venue (15 per cycle), then classify again.
10. **Classify:**

    | Class | When |
    | --- | --- |
    | Suspicious activity | Anomaly 45+, false-positive risk at most 0.5, data reliability at least 35 and, after a repricing, the lead line at least 0.3. Pattern: *positioned ahead of a repricing* or *unusual positioning, no repricing yet* |
    | Public information | A significant repricing with ordinary positioning before it and a public signal (broad buying once it began, the other venue moving over the same hours, a live game or scheduled release), or a large move in a market liquid enough to trust its price; or an outcome already evident in the price; or unusual positioning explained by an informational explanation (trend, breadth, the other venue, live or scheduled events) |
    | Ordinary trading | Nothing unusual; unusual positioning explained by trading behaviour (market making, near-certain prices, a thin book, a block trade); or unusual positioning that didn't clearly lead a lasting move (reversed, its own impact, simultaneous) or rests on too little data, set aside with the reason |
    | Resolved or resolving | The venue reports a result, a resolution under way, or no trading (unless positioning before the move was suspicious) |
    | Too little data | Too few trades or prices to judge |

    Arbitrage and mispricing are the opportunity engine's classes (below).

## The six scores

All are 0–100 indices for ranking evidence. None is a probability, and the pages say so.

| Score | Built from |
| --- | --- |
| Anomaly | As above |
| False-positive risk | The explanations found (shown only where positioning was unusual) |
| Data reliability | Geometric mean of: trade-history coverage of the window (cut at the fetch limit counts less), size of the comparison sample, hourly price coverage, whether traders can be told apart (Kalshi 0.6; Polymarket by the share of flagged buying from profiled wallets) and source errors |
| Market quality | Mean of liquidity within 5¢, spread, 24-hour volume and participation, each ranked against the markets scanned in the last two days (fixed log scales until 50 have been scanned) |
| Freshness | Halves every 12 hours after the latest live position, or every 24 hours after a repricing |
| Confidence | √(reliability × (1 − false-positive risk)) for suspicious findings; √(reliability × public-signal strength) for public information. High 65+, Medium 40+, Low below |

**Priority** ranks suspicious findings: anomaly × (1 − false-positive risk) × √reliability × (0.5 + 0.5 ×
quality) × (0.5 + 0.5 × freshness).

Each market page shows the parts behind reliability and quality, how the anomaly score was built, every
evidence line and explanation with its strength and text, and model 0.1's score for the same data.

## Findings fields

Every suspicious finding shows: the market (venue, category, links to DIINE's analysis, the venue and
Banthom), the signal (pattern and headline), a plain-English summary built only from the measured numbers
(what happened, how it compares, what was ruled out), the six scores, the current probability, the price
at detection, the price before the activity and the move since, the remaining opportunity if the flagged
side is right (the flagged side's ask now and what one contract would gain), risk factors, supporting
evidence (orders with transaction links, wallet history, a price chart with the examined window and the
repricing, the public signals checked) and a **pricing check**: whether a hedged price gap survives fees,
spreads and depth against the matching market on the other venue or the rest of the outcome set, or that
there is no independent price to compare against.

## Opportunity engine

DIINE walks the order books level by level, adding one set at a time (one contract or share on every
leg), and stops where the next set would cost more than it pays after fees. Fees per fill level use the
venues' published formulas:

- **Kalshi** taker fee = round up to the cent (0.07 × contracts × P × (1 − P)) × the series'
  `fee_multiplier`; series marked `flat` aren't modeled and block confirmation.
- **Polymarket** taker fee = shares × rate × (P × (1 − P))^exponent, from the market's `feeSchedule`, or
  the published category rate (marked estimated).
- Makers pay nothing on either venue in these formulas; DIINE assumes taker orders throughout.

| Class | Meaning |
| --- | --- |
| Arbitrage (modeled) | Positive after fees at the depth shown, the pair verified by a reviewer as the same question, both books under two minutes old, fees modeled exactly, a net of at least `DIINE_MIN_ARB_USD` and an annualized return above 3-month Treasury bills (`DIINE_RISK_FREE_RATE`, 4.3% in early December 2026) over the lockup |
| Arbitrage, unconfirmed | Positive after fees on paper, but unverified pair, stale book, estimated fee, an outcome set that relies on venue rules, or not worth the capital |
| Potential mispricing | Midpoints differ by 3 pp or more, or a move on one venue hasn't reached the other, but no hedged set is profitable after spreads and fees |

Suggested pairs whose prices add up to about $1 while far apart (40 pp or more, or 20 pp with one title
reading as the negation of the other) are treated as **likely opposite outcomes**, left out of
opportunities and listed for review. This catches pairs such as "Before Dec 31" against "No release by
December 31". Unusual trading is reported only under Findings; the old "unusual trading signal"
opportunity class is gone.

Each opportunity carries a plain-English summary from its own numbers: what the trade would be, what it
nets after fees at the depth shown, the lockup and annualized return against Treasury bills, and what is
unconfirmed.

### Directional value (modeled)

A fourth class, separate from arbitrage: one market whose price differs from the calibration model's fair
value (below) by more than the ask and taker fee.

- **Gating.** It appears only for a venue whose calibration passed both time-ordered tests:
  - better than the raw price
  - simulated bets profitable after costs, with the interval clear of zero
- **Screening.** Liquid markets (`DIINE_VALUE_MIN_USD24`, default $5,000 a day) are screened on the point
  estimate and its interval. The best `DIINE_VALUE_PER_CYCLE` are then checked against their order book
  and 2,000 Monte Carlo draws from the model's parameter uncertainty.
- **Listing.** Only those whose modeled edge stays positive across the 90% interval are listed.
- **Risk.** It is directional: the full stake is at risk.

### Briefs

`server/diine/brief.mjs` builds one brief per opportunity, recomputed on every read, so a reader can judge
it in seconds:

- **What and why**: what was detected and why it matters.
- **Probabilities**: the market's prices, and the fair probability when the calibration supports one (never
  for hedged sets, which pay the same whichever way the question resolves).
- **Money**: net return and liquidity.
- **Confidence**: a checklist of verifiable conditions, not a probability. For a pair:
  - verified pair
  - fresh books
  - exact fees
  - persisted across checks
  - beats Treasury bills and nets $1
- **Evidence and risks.**
- **Time sensitivity**:
  - when DIINE first saw it and in how many checks
  - book age
  - time to close
  - how long similar opportunities lasted in DIINE's own records: a median, once five have finished. A
    lifetime is first to last sighting plus half a cycle.
- **Steps** to evaluate or execute it (for a pair: rules, refresh, size, thinner leg first with limits,
  settlement), and **links** to the venues.

### Live order books

For the Polymarket legs of current arbitrage and unconfirmed opportunities, DIINE subscribes to Polymarket's
public market WebSocket (`wss://ws-subscriptions-clob.polymarket.com/ws/market`, no key). It uses Node's
built-in WebSocket client.

- **Books** are kept from the `book` snapshots and `price_change` updates.
- **Re-evaluation**: an opportunity is re-evaluated at most every 2 seconds when its book changes. The
  Kalshi leg uses its last REST book, and the usual two-minute freshness rule applies.
- **Live flag**: an opportunity priced this way carries `live: { at, source }`, and is marked gone if the
  set no longer pays.
- **Reconnects** use backoff (1 s up to 60 s), and unparseable messages are counted and ignored.
- **Fallback**: when the stream is down, the REST books from each cycle are used as before.
- **Kalshi**: its WebSocket needs an API key and isn't connected.

### Live pages

`GET /api/diine/stream` is a server-sent event stream:

- `hello` on connect
- `cycle` when a scan finishes
- `opportunity` when a live book changes one

The site refetches on these events and keeps 30-second polling as the fallback. A heartbeat comment is
sent every 25 seconds, with up to 200 connections.

## Validation and tracking

No labelled set of insider cases exists for these venues, so DIINE measures proxies and says so.

- **Findings** are recorded the first time a market is classed suspicious (same market and pattern within
  24 hours is one episode) with the price, priority and every score at detection. The Yes price is filled
  in 1, 6, 24 and 72 hours later, and once the market closes DIINE asks the venue how it resolved
  (12 a cycle, for up to 14 days).
- **Control**: a random 10% of ordinary markets, following the side of their largest recent position.
- **Model 0.1** keeps running on the same data and its detections keep being recorded (its original rules)
  for a like-for-like comparison.
- `GET /api/diine/validation` and the Model page report, for each group: count, rate per day (once a
  day has been observed), **late share** (flagged when the flagged side already cost 90¢ or more, i.e.
  after the outcome was priced in), the mean move toward the flagged side, the share where the flagged
  side won, and the **edge over the price** (cents per contract from buying the flagged side at the price
  when flagged and holding to resolution, before fees: zero means no information beyond the price), with
  95% Wilson or normal intervals.

- **Confidence grades** (High 65+, Medium 40+, Low) carry their own record. Each finding card shows how
  often past findings of its grade moved 2 pp or more toward the flagged side within 24 hours, with a 95%
  interval, once 20 have been followed up (`gradeRecords` in `GET /api/diine/findings`). This is the
  empirical meaning of a grade; DIINE doesn't present grades as probabilities.

### Calibration and fair probabilities

`server/diine/calibrate.mjs` answers whether a venue's price means what it says, and whether a simple
correction can be trusted to say more. This follows the favourite–longshot literature on Kalshi and
Polymarket, which fits a logistic recalibration of price on outcome.

**Samples.** Once a day (first run about 8 minutes after start-up), DIINE samples resolved markets. The
first run takes 250 per venue (`DIINE_CALIBRATION_MARKETS` after that, default 120):

- **Which markets**: Kalshi settled markets with 20,000+ contracts, and Polymarket closed markets with
  $20,000+ volume, from the last 28 days.
  - at most four per event and 40% per category
  - parlay-style Kalshi markets excluded
- **What is read**: the Yes price 6, 24, 72 and 168 hours before close.
  - Kalshi: the midpoint of the hourly candle's closing bid and ask
  - Polymarket: the hourly price history
- **No look-ahead**: only a price from the two hours up to each horizon is used.
- **Storage**: samples go in the SQLite store.

**Model.** Per venue: logit(fair) = a + b·logit(price) + c·logit(price)·h + d·h, where h is
log(1 + hours to close) scaled to about 0–1.

- **Prior**: Gaussian, centred on "the price is right" (a = 0, b = 1, c = d = 0; standard deviations 0.5,
  0.35, 0.5 and 0.5). With little data, the model stays at the market price.
- **Fit**: the posterior mode by Newton's method. The Laplace approximation gives the parameter
  covariance, a 90% interval for each fair value, and draws for Monte Carlo.
- **Weights**: each market's samples share a weight of 1, and each event's markets a total of
  √(markets). Markets in one event aren't independent.

**Test, in time order.**

- **Blocks**: markets are split into five blocks by close time. Blocks 2–5 are each predicted by a model
  fitted only on markets that closed at least 24 hours before the block began (an embargo against
  same-event leakage).
- **Scores**: on the pooled out-of-sample predictions, against the raw price:
  - Brier score
  - log loss
  - expected calibration error (10 bins)
  - a reliability diagram
  - a base-rate Brier score for scale
  - the same by horizon
- **Intervals**: 90%, from resampling whole events (400 resamples, seeded).
- **Simulated bets**: one per market, at the earliest horizon where the modeled edge after costs exceeds
  2¢.
  - Kalshi: the candle's ask plus Kalshi's taker fee
  - Polymarket: the price plus an assumed 1¢ half-spread and the category taker fee
  - held to resolution, reported as hit rate and mean net return per dollar with its interval

**Gates** (reported with their reasons):

- **Fair probabilities on** for a venue when out of sample:
  - at least 150 markets in 60 events were predicted
  - the log-loss improvement's interval is below zero
  - the Brier score improved
- **Directional value on** when, in addition, at least 40 simulated bets had a net return interval above
  zero.

On synthetic markets with correctly priced outcomes, the gate opened in none of 40 trials. With a mild bias
(slope 1.3) and 1,000 markets, it opened in 26 of 40.

Fair values are given only inside the fitted domain: 3–240 hours to close, and 2–98¢.

### Backtest

`server/diine/backtest.mjs` replays both models over recently resolved markets: Kalshi settled markets and
Polymarket closed markets from the last 14 days, highest volume first, at most 40% from one category,
30 per venue per run (`DIINE_BACKTEST_MARKETS`), skipping ones already replayed and keeping the last 600.
For each, it fetches the 12 days of trades before the close and evaluates both models every six hours over
the last five days, using only trades made before each checkpoint. Flags are scored once per episode
against the later price, the result and the late threshold, with the control as every ordinary checkpoint
following its largest position.

The replay can't see historical order books, wallet profiles as they stood at the time, or the other
venue's prices, so those checks are skipped; price paths are rebuilt from trades (hourly volume-weighted
Yes price). It runs about 20 minutes after start-up (`DIINE_BACKTEST_FIRST_MINUTES`) and then every
`DIINE_BACKTEST_HOURS`, through the slow research lanes, and saves to `diine-backtest.json` next to
`DIINE_FILE`. Results: `GET /api/diine/backtest` and the Model page.

Each model's flags also get a **simulated net return** per dollar: buying the flagged side at the
checkpoint price plus an assumed 1¢ half-spread and the venue's taker fee, held to resolution. The replay
has no historical order books, so the spread is an assumption.

## Data sources

All public and keyless, called within published rate limits:

| Source | Used for |
| --- | --- |
| Kalshi Trade API v2: markets, events, series | snapshot, market status and schedule, results, fees, settled markets |
| Kalshi `GET /markets/trades` | orders and positions (no account identifiers) |
| Kalshi candlesticks (hourly, 7 days) | repricings, chart |
| Kalshi order book | liquidity, arbitrage depth (one snapshot) |
| Polymarket Gamma: markets | snapshot, resolution status, accepting orders, game start, fees, closed markets and results |
| Polymarket CLOB `GET /book` | liquidity, arbitrage depth (one snapshot) |
| Polymarket Data API v2: `/v2/trades`, `/v2/prices-history` | orders and positions with wallet addresses, repricings, chart |
| Polymarket Data API v2: `/v2/activity`, `/v2/user-stats`, `/v2/positions` | wallet profiles and wallet pages (addresses only; names, pseudonyms and bios are dropped on the server) |
| Kalshi candlesticks of settled markets (hourly, 8 days before close) | calibration samples |
| Polymarket Data API v2: `/v2/positions?status=CLOSED&end=` | wallet track records, positions closed before the trade only |
| Polymarket Data API v2: `/v2/prices-history` of closed markets | calibration samples |
| Polymarket market WebSocket (`/ws/market`) | live order books of current opportunities |
| GDELT DOC 2.0 API (`api.gdeltproject.org/api/v2/doc/doc`, ArtList, JSON) | news timing for candidate findings and large repricings |

**News timing details**:

- **Query**: up to four distinctive words from the market's titles, proper nouns first, with stop words,
  months and numbers dropped, plus `sourcelang:english`.
- **Matching**: an article counts only if its own title contains at least two of the words.
- **Timing**: coverage in the 12 hours before the largest position is compared with the topic's own rate
  over the 72 hours before that. The strength ramps with the count (1→5 articles) and the rate ratio
  (1.5→4×).
- **Limits**: one request every 5.5 seconds (`DIINE_NEWS_SPACING_MS`), 12 checks per cycle
  (`DIINE_NEWS_PER_CYCLE`), and a three-hour cache.
- **Circuit breaker**: three failures in a row pause lookups for 15 minutes.

Not connected: Kalshi's WebSocket (it needs an API key), historical order-book snapshots, and account data
behind Kalshi trades.

## API

| Endpoint | Notes |
| --- | --- |
| `GET /api/diine/status` | monitoring state, counts by class, what was set aside before analysis, policy, line descriptions |
| `GET /api/diine/findings?venue` | suspicious findings (ranked, with cards and pricing checks), public-information moves, set-aside positioning |
| `GET /api/diine/signals?q&venue&category&class&minAnomaly&minUsd&hours&sort&dir&limit&offset` | all analyzed markets (`class=set-aside` for unusual-but-set-aside) |
| `GET /api/diine/markets/:venue/:id[?refresh=1]` | full analysis; 20 per minute per IP |
| `POST /api/diine/explain/:venue/:id` | optional AI summary; 4 per minute per IP; 503 when not configured |
| `GET /api/diine/wallets/:address` | Polymarket wallet; 20 per minute per IP |
| `GET /api/diine/opportunities?class&venue&q&market`, `GET /api/diine/opportunities/:id` | arbitrage (`class` accepts the old names executable, potential and statistical) |
| `GET /api/diine/validation` | validation summary |
| `GET /api/diine/backtest` | backtest summary and sample |
| `GET /api/diine/calibration` | calibration report per venue: samples, out-of-sample scores, reliability bins, simulated bets, gates and reasons |
| `GET /api/diine/health` | sources with error rates, news, live books, store, jobs, memory |
| `GET /api/diine/stream` | server-sent events: `hello`, `cycle`, `opportunity` |

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `DIINE_ENABLED` | `true` | `false` hides DIINE and stops the scanner |
| `DIINE_SCAN_SECONDS` | `600` | time between scan cycles (120–7200) |
| `DIINE_SCAN_KALSHI`, `DIINE_SCAN_POLYMARKET` | `30`, `60` | markets analyzed per cycle per venue |
| `DIINE_WALLETS_PER_CYCLE` | `40` | Polymarket wallets profiled per cycle (stage 2) |
| `DIINE_PAIR_HISTORIES_PER_CYCLE` | `15` | matching markets' price histories fetched per cycle (stage 2) |
| `DIINE_RESOLUTIONS_PER_CYCLE` | `12` | results checked per cycle for tracked findings |
| `DIINE_MIN_USD24` | `1000` | markets with less 24-hour volume are set aside |
| `DIINE_PAIRS_PER_CYCLE`, `DIINE_BASKETS_PER_CYCLE` | `25`, `8` | opportunity checks per cycle (findings' pairs and outcome sets are added) |
| `DIINE_RISK_FREE_RATE` | `4.3` | percent a year a confirmed arbitrage must beat over its lockup |
| `DIINE_MIN_ARB_USD` | `1` | minimum net for a confirmed arbitrage |
| `DIINE_BACKTEST` | `true` | `false` stops the daily backtest |
| `DIINE_BACKTEST_HOURS`, `DIINE_BACKTEST_MARKETS`, `DIINE_BACKTEST_FIRST_MINUTES` | `24`, `30`, `20` | backtest schedule and size per venue |
| `DIINE_KALSHI_SPACING_MS`, `DIINE_POLYMARKET_SPACING_MS` | `500`, `150` | gap between DIINE's venue calls |
| `DIINE_FIRST_SCAN_SECONDS` | `240` | delay before the first cycle after start-up |
| `DIINE_FILE`, `DIINE_BACKTEST_FILE` | next to `REVIEWS_FILE` | detection history and backtest results (on the Railway volume) |
| `DIINE_STORE_FILE` | `diine.sqlite` next to `DIINE_FILE` | SQLite store (calibration samples); JSON fallback if `node:sqlite` is missing |
| `DIINE_CALIBRATION`, `DIINE_CALIBRATION_HOURS`, `DIINE_CALIBRATION_MARKETS`, `DIINE_CALIBRATION_FIRST_MINUTES` | `true`, `24`, `120`, `8` | calibration sampling schedule and size per venue (250 on the first run) |
| `DIINE_VALUE_MIN_USD24`, `DIINE_VALUE_PER_CYCLE` | `5000`, `15` | directional value screening (only when its gate is open) |
| `DIINE_NEWS`, `DIINE_NEWS_PER_CYCLE`, `DIINE_NEWS_SPACING_MS`, `DIINE_NEWS_BASE` | `true`, `12`, `5500`, GDELT | news timing |
| `DIINE_POLY_WS`, `DIINE_POLY_WS_URL` | `true`, Polymarket | live order books for opportunities |
| `DIINE_HOSTS`, `BANTHOM_URL` | unset | DIINE on its own domain |
| `ANTHROPIC_API_KEY`, `DIINE_LLM_MODEL` | unset, `claude-sonnet-5-5` | optional AI summaries on market pages |

The AI summary is optional. It only rewrites the evidence already on the page, must cite the numbered
sources, is told never to accuse anyone or guess identities, and never to describe a score as a
probability.

## Tests

- `test/diine-detect.test.mjs`: statistics; order rebuilding; repricing detection; and planted scenarios
  for the current model against the previous one: a calm market, a decided market with heavy buying at
  97–99¢ (model 0.1 flagged it; model 0.2 classes it as public information), a new wallet ahead of a
  repricing, a public repricing with the other venue moving, a live long-shot position, the largest of
  thousands of ordinary trades, a Kalshi sweep ahead of a repricing, market making, trend following, the
  other venue moving first, a live game, a reversed move, a thin market and venue resolution states;
  mismatch and cost-of-capital checks; validation summaries; backtest replay and scoring.
- `test/diine-model.test.mjs`: model 0.1 factors, fee tables, depth walk, pair and outcome-set arbitrage.
- `test/diine-integration.test.mjs`: the real server against `test/fixtures/mock-venues.mjs` (synthetic
  venue APIs with planted insider patterns on both venues, a decided market, a mispriced pair, an outcome
  set over $1, and resolved markets for the backtest): status, findings and cards, the screener, market
  analysis fields, privacy (profile names never reach the client), opportunity classes and summaries,
  wallet pages, validation, the backtest, input checks, the AI route, and the existing Banthom APIs.
- `test/diine-calibrate.test.mjs`: synthetic markets with known probabilities. Covers:
  - recovering a known miscalibration
  - the time-ordered test opening the gate when the correction helps and keeping it shut when prices are
    already calibrated or data is short
  - simulated bets paying spread and fee once per market
  - samples using only earlier prices
  - the fitted domain
- `test/diine-live.test.mjs`: unit tests for:
  - live book messages and the stream's subscribe and reconnect
  - news keywords and timing
  - briefs (checklist confidence, steps, lifetimes)
  - the SQLite store
  - wallet track records
  - confidence-grade records
- The integration test also covers:
  - news timing (coverage after the planted positions; coverage before the decided market's jump)
  - the live book stream re-pricing a pair, through a stand-in WebSocket in the mock
  - calibration sampling with closed gates
  - the store, health and the event stream
- `npm test` runs these and the pair-matcher regressions.

## Known limits

- **No ground truth.** Validation and the backtest measure proxies (later moves, results, edge over the
  price, lateness). A flag whose side won is not proof of inside information, and a quiet record is not
  proof of none.
- **News matching is by keywords.** GDELT coverage is matched by title words, so relevant coverage can be
  missed (paywalled, non-English or later-indexed articles) and an unrelated article can match. The
  articles are listed so a reader can judge them. News is checked only for candidate findings and large
  repricings.
- **Calibration needs history.** Fair probabilities and directional value stay off until enough resolved
  markets have been sampled and the out-of-sample tests pass. Calibration samples are liquid markets, so
  fair values for thinner markets extrapolate; they are offered only for markets with $5,000+ a day.
  Past calibration may not hold for future markets.
- **The model knows only price and time.** A fair probability uses the price and the time to close alone.
  It knows nothing of the market's news or the activity DIINE flagged.
- **Kalshi has no account identifiers**, so wallet and co-timed-wallet evidence is unavailable there and
  concentration counts orders, not traders.
- **Thresholds are policy.** The evidence scales are relative to each market and the population, but the
  cut-offs for a finding (anomaly 45, false-positive risk 0.5, lead 0.3, reliability 35) and the economic
  stake range are settings to tune once enough findings have resolved.
- **Hourly prices.** Repricings are found at hourly resolution; a trade within the same hour as a move's
  start is treated as ambiguous rather than ahead of it.
- Trade history is the latest 3,000 fills within seven days per market (5,000 in the backtest); busy
  markets are cut short, which lowers reliability.
- Order books are single snapshots. The scanner covers about 90 markets per cycle, chosen by priority.
- Detection history is kept for 30 days (3,000 findings, 3,000 control observations, 5,000 model 0.1
  detections); the backtest keeps 600 markets.
