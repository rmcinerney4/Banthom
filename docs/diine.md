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

**Research engine 1.0 (December 29, 2026)** turns DIINE from a scanner into a selective research desk.
Quality over quantity: a handful of opportunities a week that survive every test, and "No recommendation"
when nothing does. It runs beside the anomaly scanner (which now feeds it as one family of evidence, "smart
money") and is described in full under [Research engine](#research-engine-10).

## Where it lives

DIINE is its own website, served by the Banthom server and sharing its live venue data:

- **`/diine`** on Banthom's address (for example `https://web-production-171094a8.up.railway.app/diine`).
- **Its own domain**, once one is pointed at the Railway service: list it in `DIINE_HOSTS` and DIINE is
  served at `/` there. Set `BANTHOM_URL` to Banthom's address so DIINE's links back to Banthom are
  absolute; without it they go to `/banthom` on the DIINE domain.

| Route (hash) | What it shows |
| --- | --- |
| `#top` (default) | Top opportunities: recommendations that passed every gate and the adversarial review, or "No recommendation" with the reasons |
| `#developing` | Candidates with an edge after costs that still miss a gate (usually validation or independent confirmation) |
| `#news` | News intelligence: stories deduplicated and tiered, official facts, scheduled releases, linked markets and their reaction |
| `#watchlist` | Recommendations and markets the visitor follows (this browser only) |
| `#performance` | The ledger of every published recommendation, graded against the market price |
| `#r-<id>` | One recommendation's full research: estimates by engine, scores, adversarial review, gates, sensitivity, invalidation, resolution rules, sources, ledger record |
| `#findings` (shown as "Smart money"; `#anomalies`, `#smart-money` still work) | Suspicious activity (ranked cards), moves explained by public information, unusual-but-set-aside positioning, and what was screened out before analysis |
| `#arbitrage` (`#opportunities` still works) | Arbitrage and mispricing, each with a plain-English summary |
| `#markets` (shown as "Research") | Every market analyzed in the last two days, with both models' results |
| `#model` (shown as "Methodology") | How recommendations are made, engine validation, the latency study; how findings are made and scored, validation since launch, the backtest, data-source health |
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
server/research/sources.mjs                Federal Reserve feed, BLS calendar and data, SEC EDGAR 8-K (opt-in), Coinbase candles
server/research/newsintel.mjs              stories: tiers, deduplication, freshness, links to markets, reaction
server/research/facts.mjs                  FOMC and BLS facts, and the markets whose wording they decide
server/research/ladder.mjs, crypto.mjs     strike-ladder curve and no-arbitrage; crypto price model
server/research/validation.mjs             chronological validation and shrinkage weights for engines
server/research/score.mjs, qualify.mjs     separate scores; qualification gates and automatic rejections
server/research/adversary.mjs              adversarial review and sensitivity
server/research/ledger.mjs                 recommendation ledger, performance, suspensions
server/research/latency.mjs                release-latency study
server/research/index.mjs                  the research cycle, background jobs, persistence and read APIs
src/diine/*.jsx, src/styles/55-diine.css   the pages
```

The models only see normalized trades: `{ id, t, dir (+1 bought Yes, −1 bought No), price (cents paid
for the side bought), priceYes, size, usd, wallet, tx }`. A Polymarket sell of Yes is treated as a buy of
No at 100 − price, which has the same payoff.

## Research engine 1.0

`server/research/`, wired into `server.mjs`, with its pages in `src/diine/DiineResearch.jsx`.

### Audit that led to it (production, December 28–29, 2026)

In 17 hours of model 0.3 in production (about 106 cycles), DIINE produced 10 suspicious findings, mostly
large sports positions. It also listed 18–19 "unconfirmed" cross-venue opportunities. The widest pair gaps
were not opportunities: they were different questions paired by the matcher, for example "Who will run for
president in 2028?" against "Presidential Election Winner 2028" (77¢ against 2¢), and "MVP finalist"
against "MVP winner".

The findings record was too small to judge: 10 findings, 4 resolved.

The calibration had 157 resolved markets and had not yet passed its gates. Nothing in DIINE estimated a
probability independently of the market's own price. Only the calibration (a function of the price) and
the other venue's price (often a different question) did.

Two production problems are also fixed here:

- Memory grew from 480 to 600 MB a day.
- Production ran Node 20, so the SQLite store and the live WebSocket books were off.

### Pipeline (every five minutes)

1. **News intelligence** (`newsintel.mjs`, `sources.mjs`, `facts.mjs`).
   - **Sources.** The Federal Reserve press feed and the BLS release calendar. The BLS data API is read once
     after each CPI or jobs release. SEC EDGAR 8-K filings are read only when `DIINE_SEC_CONTACT` is set,
     because the SEC requires automated users to declare a contact. The GDELT articles the scanner already
     fetched are reused.
   - **Normalizing.** Every story keeps its source, its original publication time and when DIINE first saw it.
   - **Tiers.** Tier 1 is official primary sources, tier 2 is established wires and national outlets, tier 3
     is everything else.
   - **Deduplication.** Headlines more than 55% alike (word pairs) within 48 hours are one story, timed by
     its earliest report.
   - **New or recycled.** A story is new if its earliest report is under 6 hours old when DIINE first sees
     it, and recycled if over 24 hours old.
   - **Official facts.** FOMC decisions are read from the statement's own sentence. CPI m/m and y/y, core
     CPI m/m, the unemployment rate and payrolls are computed from BLS series, rounded as published.
   - **Matching facts to markets.** A fact implies an outcome only for markets whose wording names the same
     measure, the same period and a readable threshold.
   - **Reaction.** For each linked market, DIINE reports the price before and after the first report. When
     a fact implies the outcome, it also reports how much of the distance to it the price has covered:
     priced, partly priced or not yet.
   - No sentiment scoring and no language model.
2. **Independent engines**, each giving a probability for specific markets. Families group engines that
   share information.

   | Engine | Family | Method | Validation |
   | --- | --- | --- | --- |
   | Strike-ladder curve (`ladder.mjs`) | cross-market | Each strike of a Kalshi threshold ladder estimated from up to two neighbours on each side (weighted line through their probits; exact for a normal underlying) | Replay of settled ladders 1, 4 and 12 hours before close, plus forward test |
   | Crypto price model (`crypto.mjs`) | fundamental | Student-t (ν = 5) in log price, hourly EWMA volatility (λ = 0.97), Coinbase spot; Kalshi crypto threshold markets | Replay of settled Kalshi crypto ladders with Coinbase prices known at the time, plus forward test |
   | Venue calibration (DIINE 0.3) | statistical | Bayesian logistic recalibration of the price by time to close | Its own time-ordered test (unchanged) |
   | Other venue on a verified pair | cross-market | The other venue's price, verified pairs only, polarity checked | Forward test only |
   | Official facts (`facts.mjs`) | information | As above | Structural: correct if the wording match is (shown) and the venue resolves as its rules say |
   | Unusual positioning (findings) | smart money | Model 0.3 findings | Finding outcomes against the price when flagged; needs 40 resolved with the edge interval above zero |
   | Ladder no-arbitrage | cross-market | Yes on a lower strike + No on a higher one for under $1 after fees | Structural; confirmed on live books |

3. **Validation** (`validation.mjs`).
   - **Shrinkage.** An engine's estimate q moves DIINE's probability only through a fitted shrinkage:
     `logit p = logit(market) + w·(logit q − logit market)`.
   - **Fitting w.** w is fitted chronologically. Markets are ordered by close time, and each block is
     predicted with a w fitted on markets that closed at least a day earlier.
   - **Scoring.** The blend's Brier score and log loss are compared with the market price's on the same
     samples. The intervals come from resampling whole events.
   - **Status.** "Validated" needs 40+ out-of-sample events, 120+ samples, a log-loss improvement whose
     interval is clear of zero, and a lower Brier score. With enough data and no improvement, the status is
     "no skill". Otherwise it is "experimental", and w = 0: the estimate is shown but never used.
   - **Forward test.** Live estimates are logged before resolution (at most one per market per 6 hours) and
     graded afterwards. An engine whose forward record is worse than the market, with the interval clear of
     zero, is suspended.
4. **Scoring** (`score.mjs`). Six answers, never folded together:
   - **Probability**, with an interval. Within a family only the strongest validated engine counts. Across
     families the weights add up to at most 1, so correlated signals can't stack.
   - **Expected value** per dollar, at the price a $500 order pays on the live book, after the taker fee.
   - **Model confidence**: validated, structural or experimental.
   - **Evidence quality**, A–D: independent families agreeing, how many of them validated, and evidence
     against.
   - **Execution quality**, A–F: spread, depth within 2¢, slippage.
   - **Ranking**: the lower bound of EV × an execution factor. A likely outcome is not a good investment
     unless it is cheap, so EV ranks, not probability.
5. **Qualification** (`qualify.mjs`). Thresholds are starting hypotheses, set by environment variable, and
   never lowered to fill the page. All of these gates must pass:
   - edge of 5+ points after costs, and expected return of 8%+ per dollar after costs;
   - 2+ independent families agreeing;
   - $500+ within 2¢ of the best price, and a spread of 6¢ or less;
   - an order book under 180 seconds old;
   - resolution ambiguity not high;
   - open, with at least 1 hour to close, and priced 3–97¢;
   - no data errors;
   - a validated, unsuspended model;
   - execution confirmed on the live book.

   Any one of these rejects a candidate automatically:
   - settled or resolving;
   - a very wide spread, or no depth;
   - ambiguous rules;
   - unreliable data;
   - no edge after costs;
   - already priced in (90%+ of a fact's implied move done);
   - stale news;
   - trades with an ordinary explanation.
6. **Adversarial review** (`adversary.mjs`). Each challenge is a fixed test with a pass, concern or fail
   verdict:
   - Has the market already reacted?
   - Is the news new?
   - Are the signals independent?
   - Does anything point the other way?
   - Could the trades be hedging?
   - Could the wording decide it differently?
   - Does the conclusion survive each input moving against it (sensitivity)?
   - What does the other venue say?
   - Why might the market be right? (the venue's historical calibration in the category)
   - What information is missing?
   - Is there time to act?

   The review also produces the strongest counterargument and the invalidation conditions. Where it can, it
   computes a break-even level, for example the spot price at which the crypto model agrees with the
   market. A failed challenge keeps a candidate out of Top.
7. **Tiers**.
   - **Top**: every gate passes, nothing rejects it, and the review passes.
   - **Developing**: the best available estimate (validated, or experimental if that's all there is) clears
     the edge and EV thresholds, and it fails only gates that more evidence or more validation could
     satisfy.
   - **Rejected**: everything else, kept with its reasons for the page.
   - Conviction is HIGH when two validated families agree, the EV lower bound is 8%+, and evidence and
     execution are A or B. Otherwise it is MEDIUM.
8. **Ledger** (`ledger.mjs`).
   - Every Top and Developing recommendation is recorded at first publication, with everything DIINE knew
     then: price, executable price, probability, experimental estimate, EV, confidence, evidence, sources,
     engines and model version.
   - A recommendation still live within 24 hours is re-evaluated, not duplicated. A promotion to Top is noted.
   - Follow-up prices are recorded at +1, +6, +24 and +72 hours. The outcome is recorded at resolution, with
     the return on a $100 stake.
   - Nothing is deleted or rewritten, losers included.
   - **Performance** reports Brier score and log loss against the market price at publication, win rate,
     net simulated return, maximum drawdown, closing-line value and calibration, by tier, engine, category
     and conviction.
   - An engine, or engine-in-category, with 30+ resolved recommendations is suspended when it is worse than
     the market with the interval clear of zero, or when its return interval is wholly below zero.
9. **Background jobs**, inside a small request budget:
   - the replay of settled ladders (3 events a cycle);
   - grading of forward estimates and ledger outcomes (12 resolution look-ups a cycle);
   - the **release-latency study** (`latency.mjs`).

   The latency study takes BLS CPI and jobs releases (exact times from the BLS calendar) and FOMC statements
   (the Fed feed). For each, it reads Kalshi KXFED rate markets that were trading at 10–90¢ beforehand, in
   1-minute candles from 30 minutes before to 4 hours after. It reports the share of the 4-hour move done
   at +1, +2, +5, +15, +30, +60 and +120 minutes, the half-life, and whether the move still to come after
   1, 5 and 15 minutes beat the spread plus fees.

   A verdict needs 8 material reactions (2¢+) per release type. It measures the market, not DIINE. It does
   not yet say whether DIINE could trade the window.

### Data sources added

| Source | Use | Cost and terms |
| --- | --- | --- |
| Federal Reserve press feed (`/feeds/press_all.xml`) and statement pages | FOMC facts, official stories, release times | Free, public |
| BLS release calendar (`bls.ics`) | Scheduled release times (Eastern Time) | Free, public |
| BLS Public Data API v1 | CPI, core CPI, unemployment, payrolls after a release | Free, no key; small daily allowance (DIINE asks only after a release, one request for all series, cached six hours). v2 with a free key allows more |
| SEC EDGAR current 8-K feed | Company filings as official stories | Free; requires a declared contact in the User-Agent (`DIINE_SEC_CONTACT`); 10 requests a second at most. Off until set |
| Coinbase Exchange public candles | Spot and volatility for the crypto model | Free, public market data. Kalshi settles on the CF Benchmarks index, not Coinbase; the basis is in the interval |
| Kalshi `/markets?event_ticker`, `?series_ticker`, candlesticks (1-minute and hourly, live and `/historical`) | Ladders with strikes and rules, the replay, the latency study | Already used; same public API |

Considered and not used:

- **Reuters/AP**: paid.
- **NewsAPI**: the free tier is for development only.
- **Google News RSS**: its terms don't allow this use.
- **Kalshi's CF Benchmarks pass-through and Kalshi's WebSocket**: both need Kalshi API credentials.
- **FRED**: no series it adds is needed yet.
- **New npm packages** (charting, NLP): the server stays dependency-free, and package installs are blocked
  in the build sandbox.

### Fixes in the same release

- **Matcher.** Pairs must ask about the same stage of a contest when both name one: candidacy, shortlist,
  nomination or winning. Regression cases from the production pairs are in `test/matcher.test.mjs`; the
  old matcher fails two of them.
- **Memory.**
  - Scan results older than 12 hours drop their chart points.
  - At most `DIINE_MAX_SCANNED` results are kept (default 3,500). Suspicious ones are always kept.
- **Node.** `package.json` pins `"node": "22.x"` (and `.node-version` says 22). This turns on the SQLite
  store and the live Polymarket books in production after the next deploy.

### What is and isn't validated (at release)

- **Nothing has a live track record yet.**
- **The ladder and crypto engines start experimental.** They become validated only when the replay of
  settled Kalshi ladders, which fills in over the first days, shows they beat the market price out of
  sample. Until then, Top Opportunities will usually say "No recommendation". Developing lists their
  candidates, with DIINE's probability left at the market price.
- **Official facts are structural**, but they reach only Developing until a second family agrees, for
  example the other venue repricing.
- **The integration tests use synthetic data.** They use synthetic replay rows (`test/fixtures/research-seed.mjs`)
  to exercise the Top path. No figure on the live site comes from them.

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
| `GET /api/diine/research` | Top and Developing recommendations (summaries), "No recommendation" with reasons, last cycle's rejections, gate thresholds |
| `GET /api/diine/research/rec/:id` | one recommendation: full view (estimates, scores, gates, challenges, sensitivity, resolution, sources) and its ledger record |
| `GET /api/diine/research/news` | stories, official facts, release calendar, source status |
| `GET /api/diine/research/arbitrage` | confirmed strike-ladder arbitrage |
| `GET /api/diine/research/performance` | ledger, performance by tier/engine/category/conviction, engine validation, suspensions |
| `GET /api/diine/research/latency` | release-latency study: episodes, aggregates, verdict |
| `GET /api/diine/research/methodology`, `/health` | engines with validation reports, gates, sources; replay and forward-test progress, recent errors |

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
