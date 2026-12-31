# DIINE sports engine 1.0

The sports engine is the only part of DIINE that may reason about sports markets. Its rule is correctness over coverage.

A sports recommendation is published only when two things hold:

- the model behind it beats the market's price out of sample, in that league and market type;
- every critical check passes.

At launch no model meets that standard, so DIINE publishes **no** sports recommendations. It records shadow predictions instead.

Code: `server/sports/`. Pages: DIINE Lab → Sports (`/diine#lab-sports`), and each game at `/diine#sports-<league>:<code>`. API: `/api/diine/sports`, `/api/diine/sports/game/<key>`, `/api/diine/sports/market/<id>` and `/api/diine/sports/regressions` (export).

## The error this replaces

DIINE once estimated a 43% probability that Baltimore would win by more than 2.5 points. At the same time, Kalshi priced Baltimore at about 17% to win at all.

**Origin.** The research engine's general strike-ladder engine (`server/research/ladder.mjs`) treated every Kalshi event that had several "greater than" strikes as a ladder on one quantity. That quantity would be an index level, a temperature or a price.

**Why spread events broke it.** A Kalshi NFL spread event such as `KXNFLSPREAD-26DEC31BALCIN` holds both teams' "wins by over X" markets. Their tickers name the team (`…-BAL3`, `…-CIN14`). The engine did three things with them:

1. It sorted the markets by strike.
2. It kept the first market it saw at each strike, so the result depended on the order the API returned them.
3. It drew a curve through the result.

**The result.** Cincinnati's strikes were mixed with Baltimore's. The "leave one out" estimate for one team's contract came from the other team's prices: a reproduction gives about 43%. Reversed orders also produced false "ladder arbitrage", for example Yes on "Baltimore by 10+" with No on "Cincinnati by 14+". That pair is not riskless: it loses whenever Cincinnati wins by 14 or more.

**Other general engines touched sports too:**

- the venue calibration's fair value;
- the other venue's price on matched pairs;
- DIINE's outcome sets.

None of them knows about teams, spreads, ties or overtime.

**The fix is a change of method, not a patch:**

- `buildLadder` refuses any event whose strikes belong to more than one underlying, judged by the letter prefix of the ticker's last part. It also refuses every sports event.
- The research engine no longer gives sports markets to the strike-ladder, calibration or cross-venue engines, or to their validation replays.
- At start-up, sports rows already in those engines' validation data are dropped and logged.
- DIINE 0.3 leaves sports out of its calibration fair values, value picks, outcome sets and Kalshi–Polymarket pairs. Excluded sports pairs are listed on the Arbitrage page.
- A gate in the research cycle rejects any sports candidate that did not come through the sports engine with every check passed.

## Pipeline (every research cycle)

1. **Games.** Kalshi's winner (`…GAME`), spread (`…SPREAD`) and total (`…TOTAL`) events for one game share the code after the series, for example `26DEC31BALCIN`. Up to 40 open games are assembled, pregame first. Their contracts are read in detail, 10 events per cycle, then cached for 6 hours and refreshed when a new market appears.
2. **Contract interpretation** (`contracts.mjs`). Every contract becomes a set of whole numbers on one outcome variable of one game.
   - **Variables:**
     - the margin: team A's score minus team B's, with A first alphabetically;
     - the combined total;
     - a team total;
     - a player's statistic;
     - a stage reached in a season (futures).
   - **Margin examples:**
     - "Baltimore wins by over 2.5" is margin ≥ 3;
     - "Cincinnati wins by over 9.5" is margin ≤ −10;
     - "Baltimore wins" is margin ≥ 1;
     - a draw is margin = 0.
   - **Strikes.** Strict and inclusive strikes are read from Kalshi's `strike_type`.
   - **Period and overtime** come from the rules text: regulation, overtime, extra time, shootout, first half and so on.
     - Kalshi's published terms count overtime in football and basketball and extra innings in baseball. When the rules text read is silent for those sports, that default is used and noted.
     - In other sports an unknown basis makes the contract unreadable, and DIINE abstains.
   - Contracts relate to each other only on the same game, variable and overtime basis.
   - Anything that can't be read with certainty is listed as unread, and DIINE abstains on it:
     - an unknown team;
     - an unknown market type;
     - no strike;
     - an unknown overtime basis.
3. **Deterministic consistency** (`consistency.mjs`): containment and disjointness of those sets. No model and no language model is involved.
   - **The relations:**
     - wins by 10+ ≤ wins by 3+ ≤ wins ≤ covers +7.5;
     - player 30+ ≤ 20+;
     - total over 55 ≤ over 45;
     - champion ≤ reaches the final ≤ makes the playoffs;
     - two outcomes that can't both happen sum to at most 100%.
   - **Where they apply:**
     - *DIINE's own probabilities.* A violation blocks the model on that game, is logged (`[sports] blocked …`) and becomes a regression case.
     - *An estimate against the market's prices for related contracts.* A breach of more than 5 points opens an investigation before anything is published.
     - *The venue's own prices.* A breach larger than Kalshi's fees, pregame, on contracts whose rules were read, is a structural opportunity, confirmed on live order books. It is shown on the Arbitrage page and in the Lab.
4. **Coherent game model** (`model.mjs`): one outcome distribution per game, fitted to all of its prices. Every contract is then priced from that single distribution, so the probabilities agree with one another by construction.
   - **Football and basketball:** a discretized normal margin, with standard deviation 13.5 (NFL), 15.5 (college football), 12 (NBA), 11 (WNBA and men's college); it is fitted within ±30% when the game has four or more spread prices. The total is also a discretized normal.
   - **Baseball, hockey and soccer:** independent Poisson scores, so the margin is a Skellam distribution.
   - **Ties** are split between one-score wins where overtime or extra innings decide the game.
   - **This is the market made coherent, not a forecast.** It is used for:
     - the reference probability;
     - the "consensus" shadow model, which tests whether contracts priced away from the rest of their game are mispriced.
5. **Game status** (`live.mjs`). Only games that have not started are evaluated.
   - A game is pregame if its date (from the ticker, Eastern time) is after today, or if the sportsbook feed's start time is more than 10 minutes away.
   - A game dated today with no known start time counts as possibly live.
   - DIINE has no live-score feed. Live games are therefore suspended: it never evaluates a game in progress with pregame assumptions.
6. **Shadow models**, recorded pregame and never published until validated. Each prediction is frozen when it is made, and the database refuses any change. Each is graded once, at settlement.
   - **Coherent consensus:** the fitted distribution above.
   - **Elo:** walk-forward ratings from settled Kalshi game results, with these settings:
     - rating 1500 and logistic scale 400;
     - a home-field bonus;
     - a K-factor per sport;
     - a third of the way back to the mean after 120 days off.

     It has no margin of victory, injuries or lineups. Spreads are derived from the win probability through the sport's margin distribution.
   - **Sportsbook consensus:** only with `ODDS_API_KEY`, as described below.
   - **Which contracts are recorded:** one prediction per model, contract and Eastern day — the first team's winner contract, up to 6 spreads and 4 totals nearest 50%.
7. **Historical replay.** Settled games of the last 90 days are re-run, one per cycle, as of 6 pm Eastern the day before each game. That is before any start, in any sport.
   - **Inputs:** the venue's hourly quotes at that time, the coherent fit of those quotes, and the Elo probability from earlier games only.
   - **No outcome or later price enters a prediction.**
   - Replayed predictions are stored with their outcomes as source `replay`, kept apart from forward ones.
8. **Validation, per league × market type × model.** The statuses:

   | Status | Meaning |
   |---|---|
   | Under development | Not modeled: tennis, MMA, player props, halves, team totals and futures |
   | Insufficient data | Under 50 graded predictions |
   | Testing | 50 or more graded predictions |
   | Validated | At least 200 graded predictions on 100 games, and a Brier score below the market price's, with the 90% interval of the difference below zero (bootstrapped by game) |
   | Suspended | A failing regression case for that league and market type, an owner report that could not become an automatic test in the last 30 days, or a forward record worse than the market (90% interval above zero, at least 30 games) |

   - A flat-stake shadow portfolio (3-point edge after the ask and Kalshi's fee) is reported with each record.
   - Only a validated model may give the research engine an estimate (engine `sports-model`).
9. **Sanity checker** (`sanity.mjs`). Ten questions for every model probability that is 3 points or more from the price:
   1. mathematical sense;
   2. the exact contract understood;
   3. whether the game is in progress;
   4. score and game state;
   5. related markets;
   6. sportsbook consensus;
   7. why the market would be wrong;
   8. verifiable support;
   9. programming or data error;
   10. a cheaper contract that pays in every winning case.

   - Any critical failure suppresses the recommendation.
   - Required evidence grows with the disagreement:

     | Disagreement from the reference | Evidence required |
     |---|---|
     | Up to 3 points | A validated model |
     | 3 to 8 points | At least 200 graded predictions |
     | 8 to 15 points | The sportsbook consensus on the same side |
     | Over 15 points | Never published; always investigated |

   - Sportsbook consensus is required (fail-closed). Without an odds feed there are no sports recommendations.
   - Investigations check the likely origins in order: DIINE's own contradictions, unread contracts, the venue's own inconsistency, an outlier estimate, stale data. Until shown otherwise, the discrepancy is treated as DIINE's error.
10. **Sports Intelligence Verification.** Every checked estimate carries eight rows:
    - contract interpretation;
    - game status;
    - injury reports;
    - related market consistency;
    - sportsbook comparison;
    - mathematical consistency;
    - data freshness;
    - model validation.

    Each row expands to its calculation, sources, timestamps and related contracts. The block appears in the Lab and on any sports recommendation.

## Sportsbook consensus (`sportsbook.mjs`)

**Source.** The Odds API (`ODDS_API_KEY`), with books such as DraftKings, FanDuel, BetMGM and Caesars in the US region. Other regions carry other books and cost more credits per call. SportsDataIO's free tier covers past seasons only and is not licensed for commercial use, so it is not used.

**From odds to probabilities:**

- Each book's American odds are converted to probabilities.
- The margin is removed within each pair of opposite outcomes on one line, by the power method. Multiplicative and Shin methods are also implemented.
- The consensus is the median across books.

**Matching to contracts.** A sportsbook line is compared only with the Kalshi contract that is the same set: same team, line, period and overtime basis.

- Whole-number lines can push (the stake is refunded), so they are not compared.
- A two-way moneyline is the probability of winning given no tie.

**Line movement.** DIINE records the first consensus it sees for each contract ("opening as observed"). True opening lines need a paid historical feed.

**Cost.** One odds call for one league costs 3 credits (moneyline, spread, total). `ODDS_API_DAILY_CREDITS` defaults to 15 a day, which stays within the free plan's 500 credits a month. Paid plans cost money and need the owner's approval.

## Contextual Error reports and regression tests

The owner reports errors through a "Contextual error (sports)" option in DIINE Lab feedback, available on every checked sports disagreement in the Lab. Each report names one category:

- misunderstood sporting event;
- incorrect spread interpretation;
- mathematical inconsistency;
- ignored live game conditions;
- incorrect player availability;
- outdated information;
- incorrect market matching;
- unsupported probability estimate;
- misunderstood settlement rules.

**How a report is stored.** Every report is stored permanently: the `sports_cases` table is append-only and journaled.

- **When DIINE had an analysis of that market,** the inputs are captured as a regression test. The test requires that those inputs never pass the checks again, and the current interpretation code is the code tested.
- **Otherwise,** the report is recorded for review, and that league and market type are suspended for 30 days.

**Running the tests.** Regression cases run against the live code every cycle and in `npm test`. A failing case suspends its league and market type.

**The seed cases are the Baltimore error:**

- **`sx-baltimore-internal`:** DIINE cannot hold 43% for "Baltimore by 3+" beside a lower probability that Baltimore wins. The checker blocks it, and the game model never produces it (also fuzzed across sports in `test/sports.test.mjs`).
- **`sx-baltimore-external`:** a 43% estimate against a 17% moneyline is held for investigation before publication, even from a model marked validated.
- **`sx-baltimore-ladder`:** the strike-ladder engine refuses an event that mixes two teams' strikes, in every market order tried.
- **`sx-spread-sides`:** "Cincinnati wins by over 9.5" is Cincinnati's margin.

## What DIINE does not know (and so does not do)

- **No live scores, clock, possession, red cards, pitch counts or in-game injuries.** No licensed free feed exists, and ESPN's public endpoints are unofficial. Live recommendations are suspended.
- **No injury reports or lineups.** Sportsbook lines, when the feed is on, reflect them only indirectly, so DIINE stays close to the books.
- **No models yet for tennis (surface Elo), MMA, player props, halves, team totals or futures.** Futures are checked against each other only.
- **Polymarket sports markets are not interpreted yet.** They are excluded from sports pairs and arbitrage.
- **The Elo model ignores margin of victory, rest, travel and weather.** Its historical record here is against a coin flip; against the market it has only its forward and replayed shadow record.
