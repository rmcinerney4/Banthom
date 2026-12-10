# DIINE: prediction-market intelligence

DIINE is Banthom's research section for unusual trading activity and pricing gaps on Kalshi and
Polymarket. Release 1 has two parts:

- **Insider Activity and Market Anomaly Scanner**: scores markets 0–100 on how unusual their recent
  trading is compared with their own history, and shows the evidence behind each score.
- **Market Opportunity Engine**: finds Kalshi–Polymarket price gaps and single-venue outcome sets
  that cost less than they pay, after fees and order-book depth, and classifies each one.

Every detection is a research signal, not proof that anyone did anything wrong. Nothing in DIINE is
trading advice, and DIINE never places orders.

## Where it lives

DIINE is its own website, served by the Banthom server and sharing its live venue data:

- **`/diine`** on Banthom's address (for example `https://web-production-171094a8.up.railway.app/diine`).
- **Its own domain**, once one is pointed at the Railway service: list it in `DIINE_HOSTS` and DIINE is
  served at `/` there. Set `BANTHOM_URL` to Banthom's address so DIINE's links back to Banthom are
  absolute; without it they go to `/banthom` on the DIINE domain.

| Route (hash) | What it shows |
| --- | --- |
| `#anomalies` (default) | Status strip and the anomaly screener |
| `#opportunities` | Opportunity scanner and the four classes |
| `#model` | Factors and weights, forward validation, data-source health |
| `#m-<venue>-<id>` | Market workspace: score, chart with markers, factors, explanation, trades, wallets, order book, timeline, related markets, sources |
| `#w-<address>` | Wallet page (Polymarket addresses only) |
| `#o-<id>` | Opportunity detail: legs, fills, fees, net, capital, lockup, maximum loss, risks |

DIINE has its own header, navigation and footer. Banthom links to it from the terminal's top bar, the
public site's header, the search palette and every market page ("Analyze in DIINE"); old
`#app-diine…` links forward to the matching DIINE page. The two sites are built from one source tree
(`build/build.mjs` writes `dist/banthom.html` and `dist/diine.html`; the DIINE entry is
`src/diine/main.jsx`, its shell `src/diine/DiineApp.jsx`).

## Architecture

```
server/kalshi.mjs, server/polymarket.mjs   venue adapters (existing), plus trades, fees and wallet lookups
server/diine/model.mjs                     pure scoring functions (factors, composite, confidence)
server/diine/opportunity.mjs               pure fee and arbitrage maths (depth walk, classification)
server/diine/engine.mjs                    scan scheduler, state, persistence, validation, read APIs
server/diine/explain.mjs                   optional AI summary through Anthropic's Messages API
src/diine/*.jsx, src/styles/55-diine.css   the pages
```

A new venue plugs in by giving its adapter the same functions (`trades`, `history`, `orderbook`,
`feeInfo`, and for venues with public accounts `walletBase`/`walletPrevActivity`/`walletPage`) and
adding its fee formula to `opportunity.mjs`. The model only sees normalized trades:
`{ id, t, dir (+1 bought Yes, −1 bought No), price, priceYes, size, usd, wallet, tx }`.

### Scan cycle

Every `DIINE_SCAN_SECONDS` (10 minutes by default) the engine picks up to 30 Kalshi and 60 Polymarket
markets, in this order: markets people opened in DIINE and markets linked to signals, the largest
24-hour movers, the most traded, markets closing within 48 hours, then a rotation through the rest
(no category takes more than 40% of the budget). Markets under `DIINE_MIN_USD24` of 24-hour volume
are skipped. For each it fetches seven days of trades, seven days of hourly prices and the order
book, profiles the wallets behind the largest Polymarket trades (40 wallets per cycle at most), and
scores it. Then the opportunity pass checks verified pairs, the busiest suggested pairs, pairs of
flagged markets and exclusive events whose top-of-book prices hint at a gap.

DIINE calls the venues through its own one-at-a-time lanes (Kalshi every 500 ms, Polymarket every
150 ms), separate from the lanes that keep the rest of Banthom current. A full cycle makes roughly
300–450 requests, far below both venues' published limits.

Opening a market's DIINE page analyzes it on demand (cached for 10 minutes; "Re-analyze" forces a
fresh one at most once a minute).

## The DIINE Anomaly Score

Each factor returns a **strength** (0–1), a **data quality** (0–1) and the evidence it used. All
comparisons are against the same market's own recent history, with robust statistics (median and
median absolute deviation, on a log scale for trade sizes), so a busy market and a quiet one are each
judged by their own normal.

| Factor | Weight | Signal type | Full strength when |
| --- | --- | --- | --- |
| Unusual trade size | 22% | Large trade | a 24h trade is 6+ robust SDs above the market's typical trade (starts at 2); a trade that is most of the day's value scores up to 60% |
| Volume spike | 16% | Volume spike | 24h traded value runs ~11× the earlier daily rate, starting at 2× (Kalshi: hourly candles; Polymarket: the trade tape) |
| Sharp repricing | 12% | Sharp repricing | the 24h move is 6+ times the move the market's typical hourly volatility implies |
| New, dormant or narrow wallet | 14% | Wallet anomaly | a large trade comes from a wallet under 3 days old, idle 180+ days before, active in ≤ 3 markets, or putting 95%+ of its 30-day trading here (Polymarket only) |
| Wallet concentration | 10% | Wallet concentration | one wallet is 80%+ of 24h taker value (Polymarket only) |
| One-sided flow | 8% | One-sided flow | about 97% of 24h taker value bought the same side (net imbalance 0.95; starts at 0.5) |
| Large trades before repricing | 8% | Preceded repricing | large trades were followed within 24h by a move in their direction several times the usual size (judged in hindsight; needs trades at least 6h old) |
| Large trade close to scheduled close | 6% | Late trading | a large trade comes within 48 hours of the scheduled close, strongest in the last 6 |
| Order-book imbalance | 4% | Book imbalance | about 97% of resting value within 5¢ of the best prices sits on one side (imbalance 0.95; starts at 0.6; one snapshot, no book history) |

The score is the quality-weighted average of strengths over the factors **that have data**, scaled
to 0–100. A factor without data is left out of the score, never counted as "nothing unusual", and it
lowers confidence instead.

- **Coverage** = Σ weight × quality over available factors (0–1).
- **Confidence**: Insufficient if the available weight is under 0.2; otherwise High at coverage ≥ 0.6,
  Medium ≥ 0.4, else Low.
- **Signal**: score ≥ 40, at least one factor at strength ≥ 0.5, confidence not Insufficient.
  **Elevated**: 25–39.
- A detection is recorded the first time a market becomes a signal; a re-flag within 6 hours counts
  as the same episode.

Each alert shows the score, confidence, contributing factors with their points, the supporting trades
and wallets, timestamps and sources (numbered, with fetch times), the market's own baseline, the
ordinary explanations that could produce the same pattern (news, market makers rebalancing, a whale
with public information, hedging, scheduled events, thin markets), and the analysis's limits.

### Validation status

The weights and thresholds above are **initial settings and have not been validated against
history**: the venues' historical trade tapes couldn't be pulled from the build environment, and no
labelled set of known insider cases exists for these venues. Instead DIINE runs a **forward check**:
for every detection, and for a random 15% sample of unflagged markets scoring under 25 (the control
group), it records the midpoint and then measures the move 1, 6 and 24 hours later in the direction of
the flagged buying. The Model & validation page shows mean move, share that moved 2+ pp that way, and
counts, by score band against the control group. Weights should be tuned once a few hundred detections
have accumulated.

## Opportunity engine

For each candidate DIINE walks the order books level by level, adding one "set" at a time (a set is one
contract or share on every leg), and stops where the next set would cost more than it pays after fees.
Fees are computed per fill level with the venues' published formulas:

- **Kalshi** taker fee = round up to the cent (0.07 × contracts × P × (1 − P)) × the series'
  `fee_multiplier`; series marked `flat` aren't modeled and block an "executable" label.
- **Polymarket** taker fee = shares × rate × P × (1 − P), with the market's own `feeSchedule` from
  Gamma, or the published category rate (marked "estimated") when the market doesn't carry one.
- Makers pay nothing on either venue in these formulas; DIINE assumes taker orders throughout.

Classes:

| Class | Meaning |
| --- | --- |
| Executable arbitrage (modeled) | Positive after fees at the depth shown, the pair verified by a reviewer as the same question, both books under two minutes old, fees modeled exactly. Still a model: prices can move before orders fill. |
| Potential arbitrage | Positive after fees on paper, but something is unconfirmed (unverified pair, stale book, estimated fee, or an outcome set that relies on venue rules). Outcome sets on one venue are never "executable". |
| Statistical mispricing | Midpoints differ by 3 pp or more (or a move on one venue hasn't reached the other), but no hedged set is profitable after spreads and fees. |
| Unusual trading signal | A related market was flagged by the scanner; context only. |

Each opportunity shows the strategy, legs with fills and fees, payout, cost, fees, net, capital,
return, annualized return, lockup until the latest close, maximum loss if the legs settle differently,
settlement compatibility and restrictions (Polymarket international's US geoblock, Kalshi's account
eligibility, USD vs USDC settlement and transfer costs that aren't modeled).

## Data sources

All public and keyless, called within published rate limits:

| Source | Used for | Verified real data |
| --- | --- | --- |
| Kalshi Trade API v2: markets, events, series (`fee_type`, `fee_multiplier`) | snapshot, fees | yes |
| Kalshi `GET /markets/trades` | trade size, volume, flow, pre-repricing, late trading | yes (no account identifiers) |
| Kalshi candlesticks (hourly, 7 days) | price moves, volume spikes, chart | yes |
| Kalshi order book | book imbalance, liquidity, arbitrage depth | yes (one snapshot) |
| Polymarket Gamma: markets (`feesEnabled`, `feeSchedule`, `conditionId`) | snapshot, fees | yes |
| Polymarket CLOB `GET /book` | book imbalance, liquidity, arbitrage depth | yes (one snapshot) |
| Polymarket Data API v2: `/v2/trades`, `/v2/prices-history` | trade factors, chart | yes |
| Polymarket Data API v2: `/v2/activity`, `/v2/user-stats`, `/v2/positions` | wallet profiles, wallet page | yes (addresses only; names, pseudonyms and bios are dropped on the server) |

Not connected: a news or announcement feed (so "pre-event" means "before a later repricing" and
"before the scheduled close", not "before the news"), historical order-book snapshots (so book
imbalance is a single snapshot), and Polymarket US (a separate exchange with its own member API).

## API

| Endpoint | Notes |
| --- | --- |
| `GET /api/diine/status` | monitoring state, counts, last scan, weights, source health |
| `GET /api/diine/signals?q&venue&category&minScore&minUsd&minLiq&hours&type&confidence&sort&dir&limit&offset` | screener |
| `GET /api/diine/markets/:venue/:id[?refresh=1]` | full analysis; 20 per minute per IP |
| `POST /api/diine/explain/:venue/:id` | optional AI summary; 4 per minute per IP; 503 when not configured |
| `GET /api/diine/wallets/:address` | Polymarket wallet; 20 per minute per IP |
| `GET /api/diine/opportunities?class&venue&q&market`, `GET /api/diine/opportunities/:id` | opportunity scanner |
| `GET /api/diine/validation` | forward-validation summary |

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `DIINE_ENABLED` | `true` | `false` hides DIINE and stops the scanner |
| `DIINE_SCAN_SECONDS` | `600` | time between scan cycles (120–7200) |
| `DIINE_SCAN_KALSHI`, `DIINE_SCAN_POLYMARKET` | `30`, `60` | markets scored per cycle per venue |
| `DIINE_WALLETS_PER_CYCLE` | `40` | Polymarket wallets profiled per cycle |
| `DIINE_MIN_USD24` | `1000` | skip markets with less 24h volume |
| `DIINE_PAIRS_PER_CYCLE`, `DIINE_BASKETS_PER_CYCLE` | `25`, `8` | opportunity checks per cycle |
| `DIINE_KALSHI_SPACING_MS`, `DIINE_POLYMARKET_SPACING_MS` | `500`, `150` | gap between DIINE's venue calls |
| `DIINE_FIRST_SCAN_SECONDS` | `240` | delay before the first cycle after start-up |
| `DIINE_FILE` | `diine.json` next to `REVIEWS_FILE` | detection history (put it on the Railway volume) |
| `DIINE_HOSTS` | unset | comma-separated domains that serve DIINE at `/` (for a custom domain) |
| `BANTHOM_URL` | unset | Banthom's address, used for links from a DIINE domain back to Banthom |
| `ANTHROPIC_API_KEY` | unset | turns on "Write a summary with Claude" on market pages |
| `DIINE_LLM_MODEL` | `claude-sonnet-5-5` | model for those summaries |

The AI summary is optional. It only rewrites the evidence already on the page, must cite the numbered
sources, and is told never to accuse anyone or guess identities. Without a key the button is hidden
and the rule-based explanation is shown.

## Tests

- `test/diine-model.test.mjs`: statistics, every factor on calm vs planted data, missing-data
  behaviour of the composite, Kalshi and Polymarket fee tables, depth walk, pair and outcome-set
  arbitrage, classification, cross-venue lag.
- `test/diine-integration.test.mjs`: starts the real server against `test/fixtures/mock-venues.mjs`
  (synthetic venue APIs with planted anomalies, a mispriced pair, an outcome set that sums over $1 and
  a stand-in for the Messages API) and checks status, ranking, filters, evidence, privacy (profile
  names never reach the client), conservative classification, wallet pages, input checks, the AI
  route and that the existing Banthom APIs still answer.
- `npm test` runs these and the pair-matcher regressions.

## Known limits

- Kalshi's public data has no account identifiers: wallet factors don't apply there and Kalshi
  scores rest on fewer factors (lower confidence, never a lower score).
- Trade history is the latest 3,000 trades within seven days per market; very busy markets are
  truncated, which the page says.
- Order-book imbalance and liquidity come from one snapshot per analysis.
- The scanner covers about 90 markets per cycle (around 13,000 a day), prioritized by activity, not
  every open market every cycle.
- Detection history is kept for 30 days (5,000 detections, 3,000 control observations).
