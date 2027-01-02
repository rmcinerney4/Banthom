# Banthom prototype

Clickable front-end prototype of the Banthom marketing site and research terminal, built from
`DESIGN_SPEC.md` v1.0 (Signal Terminal handoff). All data is simulated; both venues are fictional.
See `BUILD_NOTES.md` for decisions, spec conflicts and what is not built.

## Build

```
npm install
npm run build        # writes dist/banthom.html (single self-contained page)
```

React 18.3.1 and IBM Plex load from public CDNs at runtime. Everything else is inlined.
`npm run icons` regenerates `src/icons.js` from the Lucide set in `react-icons`.

## Layout

- `src/data/` deterministic fixtures, price histories (5-minute observations, gaps kept as gaps), simulated quote feed
- `src/lib/` ET time handling, number formatting (cents, percentage points, data age), hooks
- `src/ui/` primitives (buttons, badges, status indicators, tabs, sheets, menus, toasts)
- `src/charts/` price chart with crosshair, keyboard reading and table view; sparkline; order-book ladder
- `src/marketing/` public pages; `src/terminal/` shell and terminal screens
- `src/styles/` tokens and styles, concatenated in filename order
- `build/check.mjs` and `build/interact.mjs` are the Playwright checks used during the build (they expect a local React test shim from `build/shim.mjs`)

## Live Kalshi data

Kalshi data is **on** (owner confirmed Kalshi's permission on Nov 9, 2026; keep the written
authorization with the project). The terminal gets a **Kalshi live** section (`#app-live`): a list
of every open Kalshi market (Kalshi's multi-leg combo markets excepted), and a page per market with
live quotes, price history, order book and Kalshi's rule text. All other screens still use the
simulated demo data and say so.

- `server/kalshi.mjs` polls Kalshi's public Trade API v2 (no API key needed) every 3 minutes and
  fetches a market's quote, order book and candles on demand while its page is open. Search,
  category filter, sorting and paging run on the server (`/api/kalshi/markets?q=&category=&sort=&dir=&limit=`),
  because the full set is too large to send to a browser.
- Prices are converted to cents; a missing bid or ask is shown as —, never filled in. Data older
  than 2× the refresh interval plus 2 minutes (8 minutes by default) is labelled Delayed.
- `config/data-sources.mjs` holds the switch. `KALSHI_ENABLED=false` turns Kalshi off.

API: `/api/kalshi/markets`, `/api/kalshi/markets/:ticker`, `…/orderbook`, `…/history?range=1D|1W|1M|ALL`,
`/api/kalshi/status`, plus `/healthz` and `/api/config`.

## Live Polymarket data

Polymarket (polymarket.com) data is **on** (owner reported clearance for the Polymarket APIs on
Nov 6, 2026). The terminal gets a **Polymarket live** section (`#app-poly`) built from the same
pages as Kalshi: every open market, with live quotes, price history, order book and the market's
own resolution text.

- `server/polymarket.mjs` walks Gamma's `/markets/keyset` (v1 and v2 markets, 100 per page) every
  3 minutes; order books come from the CLOB API (`/book`) and price history from the Data API
  (`/v2/prices-history`), fetched on demand. All are public and need no API key.
- Prices are USDC per share, shown in cents. Polymarket US (the CFTC-regulated exchange) is a
  separate venue with its own approved-member API and is not connected.
- `POLYMARKET_ENABLED=false` turns it off. API: `/api/polymarket/…` with the same routes as Kalshi.

## DIINE (research engine, findings and arbitrage)

DIINE is a companion website at `/diine` (or its own domain via `DIINE_HOSTS`), served by the same server.
Model 0.2 looks for unusual positioning *before* repricings on Kalshi and Polymarket, judged against each
market's own history, and sets aside activity that ordinary explanations account for (decided markets,
trend following, broad participation, the other venue moving first, live games and scheduled releases,
market making, thin books). Findings carry six scores (anomaly, false-positive risk, data reliability,
market quality, freshness, confidence), a plain-English summary, evidence, risk factors and a pricing
check. Arbitrage is kept separate: hedged pairs and outcome sets after fees, spreads and depth, which must
beat Treasury bills over their lockup to count as confirmed. It runs on the same public, keyless venue
APIs, through its own slow request lanes. Wallets are shown only as public Polygon addresses.

Model 0.3 adds:

- news timing from GDELT, for candidate findings
- wallet track records from positions closed before the trade
- a calibration of each venue's prices on resolved markets, tested in time order with Brier score, log loss
  and calibration error
- fair probabilities and directional value, shown only where that test passes
- a brief on every opportunity: what, why, money, liquidity, a confidence checklist, time sensitivity,
  steps and links
- live updates: server-sent events, and Polymarket's public order-book WebSocket
- a SQLite store using Node's built-in `node:sqlite`, so there is nothing to install

Research engine 1.0 (`server/research/`) makes DIINE selective: a few recommendations that survive every
test, or "No recommendation".

- **Independent engines** estimate specific markets:
  - Kalshi strike-ladder curves and ladder no-arbitrage
  - a crypto price model on Coinbase data
  - venue calibration
  - verified cross-venue prices
  - official FOMC and BLS facts read from the primary source
- **Only validated engines move the probability.** An engine counts once it beats the market price out of
  sample, in time order, by the weight it earned.
- **Every candidate is tested before publication.** Eleven qualification gates, automatic rejections and an
  adversarial review apply to each one.
- **News intelligence:** tiers, deduplication, freshness and how far linked markets have already moved.
- **A ledger** grades every published recommendation against the market and suspends what underperforms.
- **A latency study** measures how fast markets absorb scheduled releases.
- **Pages:** Top, Developing, News, Smart money, Arbitrage, Watchlist, Performance, Research and Methodology.
- **New sources** are all free and keyless: the Federal Reserve feed, the BLS calendar and data API, and
  Coinbase candles. SEC EDGAR is opt-in, via `DIINE_CONTACT`.

DIINE Lab 2.0 (`server/learning/`) is the learning system around the research engine, at `/diine#lab` and
`/diine#portfolio`:

- **A decision record** of every candidate reviewed in depth, rejected ones included, with what DIINE knew
  at the time, in an append-only, hash-chained journal (SQLite, verified daily). Nothing is edited after
  the outcome; portfolios are never reset.
- **Paper portfolios** for the champion model, challengers and experiments: orders after a simulated
  latency on fresh order books, partial and failed fills, fees, capital locked until settlement, marks at
  the bid, under fixed risk limits no model can change (fractional Kelly on the lower probability bound,
  position, correlated-group, exposure and cash limits, drawdown breaker, daily loss limit).
- **Postmortems** that judge the decision apart from the outcome, **owner feedback** checked against the
  record, **hypotheses** tested only on later decisions (with multiple-comparison control), a knowledge
  base, missed-opportunity tracking, daily, weekly and monthly reviews, autonomy levels 0–2 (3–5 locked),
  and an assistant that answers from the record.
- Full description: `docs/diine-lab.md`. Owner actions use the `REVIEW_KEY` password.

The sports engine 1.0 (`server/sports/`) is the only part of DIINE that evaluates sports markets, at
`/diine#lab-sports`. The general engines (strike ladder, venue calibration, cross-venue pairs, outcome
sets) no longer see them: they had read two teams' "wins by over" strikes as one ladder (the Baltimore
error).

- **Contract interpretation:** every contract as a set on one outcome variable of one game (margin, total;
  period and overtime as the rules say).
- **Deterministic consistency checks** in code, applied in three places:
  - DIINE's own probabilities, where a violation blocks the estimate;
  - estimates against the market, where a breach is investigated;
  - the venue's prices, where a breach is a structural opportunity confirmed on order books.
- **One coherent distribution per game** for every contract on it.
- **Shadow models** (coherent consensus, Elo from settled results, sportsbook consensus with
  `ODDS_API_KEY`) make frozen pregame predictions and replay settled games. A model may publish only once
  it beats the market for that league and market type.
- **A ten-question sanity checker** and the Sports Intelligence Verification block.
- **Live games are suspended.**
- **Contextual Error reports** and permanent regression tests.
- Full description: `docs/diine-sports.md`.

The Intelligence Radar 1.0 (`server/radar/`, `/diine#radar`) is DIINE's early-warning system for
geopolitical, political and economic developments.

- **Public sources:** State Department travel advisories, Federal Register public inspection and documents,
  White House feeds, GDELT volume and headlines, Wikipedia pageviews and the research engine's news. All are
  free, deduplicated into developments, and kept with the time DIINE first saw them.
- **Situations:** developments and markets are read into the same terms (countries, event types, assets) and
  grouped by situation. Discovery runs both ways: from the news and from markets moving or trading unusually.
- **Informed-trading indicators** on Polymarket, always against baselines and with their innocent
  explanations: new accounts on one side, dormant wallets, long shots, single-market accounts, coordinated
  entries, strong records and abnormal volume.
- **Radar level (not a probability),** combining independent kinds of evidence with correlation discounts.
  Four stages, a nine-question skeptical review and opportunity checks. War and military-action contracts
  are signal-only (the DEATH BETS Act).
- **Forward test:** frozen predictions graded at resolution, an unbiased sample of replayed resolved markets,
  historical cases (hindsight-selected, never counted), and owner feedback turned into hypotheses.
- Full description: `docs/diine-radar.md`.

- Code: `server/diine/`, `server/research/`, `server/learning/`, `server/sports/`, `server/radar/` and `src/diine/`.
  - `server/diine/` holds the detection model, statistics, calibration, news timing, live books, briefs,
    opportunity maths, validation, backtest, store, the engine and the optional AI summary.
  - The previous model (0.1) still runs alongside for comparison.
- Health: `/api/diine/health`. Live events: `/api/diine/stream`.
- Detection history and backtest results are saved next to `REVIEWS_FILE` (on the Railway volume in production).
- `DIINE_ENABLED=false` switches it off; `ANTHROPIC_API_KEY` turns on optional AI summaries.
- Full description, scores, classes, validation, backtest, sources and limits: `docs/diine.md`.
- `npm test` runs the model tests and end-to-end tests against `test/fixtures/mock-venues.mjs` (with `MOCK_RESEARCH=1` for the research scenarios, `MOCK_RESOLVE_S` to settle the live Bitcoin ladder partway through, and `MOCK_SPORTS=1` for the sports games, settled results and a stand-in for The Odds API).

## Memory

Both collectors update their snapshot in place and keep only the fields the pages need. A local
test at production scale (160,000 Kalshi and 200,000 Polymarket markets, both refreshing, lists
being queried) peaked at about 400 MB RSS. DIINE keeps bounded state on top: compact digests of its
last 60 market analyses, at most 8 cached trade lists per venue, 30 days of detections. `npm start` lets Node's heap grow to 640 MB, which fits
Railway's 1 GB per-service limit; raise both together if the venues grow a lot. Each collector
logs heap and RSS after every pass, and each research cycle logs heap, external and buffer memory.
`npm start` also sets `MALLOC_ARENA_MAX=2`: in production the heap stayed flat while RSS crept up, which
points at native allocations; fewer malloc arenas keep that fragmentation down. DIINE Lab keeps its record
on disk (SQLite with a 4 MB page cache), not in memory.

## Deploy (Railway)

Railway builds this repo with its default builder (Railpack) and needs no config file: it runs
`npm install`, `npm run build` (writes `dist/banthom.html`) and `npm start` (`node server.mjs`,
listening on `$PORT`).

1. Railway → New project → Deploy from GitHub repo → `rmcinerney4/Banthom`.
2. Service → Settings → Networking → Generate domain.
3. Optional: Settings → Deploy → Healthcheck path `/healthz`.
4. Optional variables: see `.env.example`. No variables are needed for Kalshi to be on.

Railway's old `railway.json` ("Config as Code") is not read for new services and stops being read
on Dec 1, 2026, so this repo doesn't use it.
