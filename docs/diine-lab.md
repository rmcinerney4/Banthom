# DIINE Lab 2.0: the learning system

DIINE Lab records every decision DIINE's research engine makes, trades each model's decisions on paper
against live order books, reviews every outcome, takes the owner's feedback, and tests proposed
improvements on later decisions before anything changes. It runs inside the Banthom server next to the
research engine. Code: `server/learning/` (server) and `src/diine/DiineLab.jsx`, `src/diine/labkit.jsx`
(pages). Pages: `/diine#lab` (with sections) and `/diine#portfolio`.

Nothing here can place a real order. Paper portfolios are simulated; autonomy levels above 2 are locked.

## The loop

```
markets → research engines → probability → adversarial review → qualified?
   ├─ yes → paper portfolios (champion, challengers, experiments)
   └─ no  → rejected archive (kept and graded like the rest)
outcome → postmortem → knowledge base ← owner feedback
        → hypotheses (investigations) → prospective test on later decisions
        → challenger model → beats the champion? → owner approval → new champion
```

## 1. The decision record

Every candidate the research engine reviews in depth becomes a **decision**: one market and side, one
episode of attention. Top, Developing and rejected candidates are all recorded.

- **Opening record** (in the journal, compressed): prices, the order-book read, every engine's estimate and
  status, the scores, all gates and automatic rejections, the adversarial challenges, sensitivity cases,
  linked news with original publication and first-seen times and the market's reaction, resolution rules,
  the official fact (if any), the thesis, counterargument and invalidation conditions, and a feature set
  used for similarity and rule tests. Rejected candidates keep a shorter record.
- **Revisions** for published decisions: when the verdict changes (full record), when the probability,
  price or failed gates change materially (at most hourly), and otherwise every 12 hours.
- **Price trail:** the Yes mid 1, 6 and 24 hours after the first look (markouts), and the latest mid every
  30 minutes until ten minutes before the close.
- **Outcome:** when the market resolves, the outcome, the last price seen and the simulated return of a
  $1 stake at the all-in price DIINE first saw (fees included), held to resolution. Voided markets are
  recorded as void.
- **Episodes:** the same market and side is one decision while DIINE keeps looking at it; coming back after
  more than seven days opens a new one (the old one stays open until it resolves and is graded too).
- **Research engine 1.0:** its ledger (Top and Developing only; 1.0 kept no rejected candidates) is imported
  once at first start, keeping the original publication times, marked "from 1.0". Those already resolved
  are reviewed at import.

### Integrity: nothing can be silently reset or selectively edited

- One SQLite file (Node's built-in `node:sqlite`) on the Railway volume: `diine-lab.sqlite` next to the
  other DIINE files (override with `DIINE_LAB_FILE`).
- The **journal** is append-only and hash-chained: each entry stores the SHA-256 of its contents and of the
  entry before it. The tables of record (journal, orders, equity points, postmortems, feedback, reports,
  model verdicts, sports cases) have database triggers that refuse UPDATE and DELETE (`INSERT OR REPLACE` too).
  Sports shadow predictions can't be changed once made, and their outcome can be set only once.
- The whole chain is re-verified at start-up and in every daily review, without blocking the server; the
  result and the head hash go to the server log every day, so a later rewrite of the file would contradict
  the logs.
- A portfolio is never reset. The owner can close one (with a reason, once nothing is open) and start a
  new, separately numbered epoch; the old one stays visible.

## 2. Paper portfolios and execution

Each model has its own $10,000 paper portfolio (`DIINE_PAPER_START`). A model trades the decisions its
policy rates Top. Orders are simulated as they would happen, never with hindsight:

- The order is decided when the model's verdict is formed, then sent after `DIINE_PAPER_LATENCY_MS`
  (2.5 s); the fill walks a **fresh order book** fetched at that moment, not the one the decision saw.
- A limit price caps the fill: the lower end of the side's probability less 1¢, and at most
  `DIINE_PAPER_LIMIT_SLACK_CENTS` (1¢) above the price the decision saw. What the book can't fill under it
  stays unfilled (partial fill); an empty book is a failed order. Both are recorded with their reasons.
- The venue's taker fee is charged on every fill (buys and sells).
- Cash paid is locked until the market resolves or the position is sold. A winning contract pays $1.
- Open positions are marked at the **best bid** for their side, from the fill onwards.
- Exits: a position is sold when its bid, after the fee, reaches the model's own current probability (no
  edge left). Everything else is held to resolution.
- Orders within one portfolio run one at a time (each is sized from the state the last one left);
  portfolios run side by side.

The dashboard shows value, cash, invested, realized and unrealized P&L, daily, weekly, monthly and
cumulative returns, maximum drawdown, utilization, exposure by category and by strategy, the equity curve
against starting cash and Treasury bills (4.3%), every open and closed position and every order. Sharpe and
Sortino ratios appear only with at least 30 daily returns and 20 closed positions.

## 3. Risk controls (deterministic, fixed at start-up)

Read once from environment variables when the server starts and frozen. No model, review, assistant or
API call can change them; a model can only be stricter (its Kelly fraction is capped by the limit).

| Control | Default | Variable |
|---|---|---|
| Fractional Kelly, on the **lower** probability bound | 0.25 | `DIINE_RISK_KELLY` |
| Per position | 5% of equity | `DIINE_RISK_POSITION_PCT` |
| Per correlated group | 10% | `DIINE_RISK_GROUP_PCT` |
| Total exposure | 50% | `DIINE_RISK_EXPOSURE_PCT` |
| Cash reserve | 25% | `DIINE_RISK_CASH_PCT` |
| Open positions | 25 | `DIINE_RISK_MAX_POSITIONS` |
| Lock-up (days to close) | 60 | `DIINE_RISK_LOCKUP_DAYS` |
| Share of depth within 2¢ | 25% | `DIINE_RISK_DEPTH_SHARE` |
| Minimum order | $25 | `DIINE_RISK_MIN_ORDER_USD` |
| Drawdown circuit breaker (owner clears) | 15% | `DIINE_RISK_DRAWDOWN_PCT` |
| Daily loss limit (clears next Eastern day) | 4% | `DIINE_RISK_DAILY_LOSS_PCT` |
| Stake scale in a turbulent regime | 0.5 | `DIINE_RISK_TURBULENT_SCALE` |

- **Correlated groups:** positions on one event, one verified cross-venue pair, one crypto asset and day,
  or one macro release (FOMC, CPI, jobs, by month) form one group.
- **Regime:** the median absolute 24-hour move across liquid markets, against its last 60 days
  (turbulent above the 90th percentile). Needs 20 days of history.
- **Stress tests:** everything loses; the largest group loses; forced exit at half the bid; every
  probability 10 points worse (Monte Carlo, 5th percentile). **Monte Carlo** of settlement with correlated
  positions sharing one draw; **risk of ruin** once 20 positions have closed.
- Staying in cash is the default whenever a check fails.

## 4. Models: champion, challengers, experiments

All models evaluate the same candidates at the same moment, from the same data. A model is a policy:
how probabilities may move, gate overrides, extra rules, which tiers it trades and its Kelly fraction.

| Model | Role | Policy |
|---|---|---|
| `champion-1.0.0` | champion | Research engine 1.0 as published: validated engines only, all gates, trades Top. |
| `challenger-1.1.0-facts` | challenger | An official fact that the market hasn't priced, with nothing against it, counts as enough evidence on its own. |
| `experimental-quarter` | experimental | Experimental engines move the probability a quarter of the way (validation gate waived); Kelly 0.15. |

The champion's policy decides what DIINE publishes as Top and Developing. Owners can start experiments
(champion plus one rule) from the Strategy lab; a hypothesis that holds creates a challenger automatically.

**Promotion** needs every criterion, measured on the forward record since both models existed, and then
the owner's approval: at least 50 independent resolved events where either model traded; the paired net
return difference per opportunity with its 90% interval above zero; log loss no worse (when the
probabilities differ); drawdown no more than 1.25 times the champion's; ahead in at least two of three
time-thirds. DIINE refuses to promote a model that hasn't met them, even on request. **Rollback** to a
model that was champion before is always available to the owner. Every creation and promotion is in the
journal.

## 5. Postmortems

When a decision resolves, DIINE reviews it against its opening record. **Decision quality is judged
apart from the outcome.** A decision was sound before the fact when the lower end of its expected value
was positive, nothing validated pointed the other way, the news behind it had not already been priced,
the resolution wording was clear, and (for official facts) the fact's reading matched how the market
resolved. A 24-hour markout more than 5¢ against DIINE makes a sound decision "unclear".

| | Won | Lost |
|---|---|---|
| Sound | good decision, good outcome | good decision, bad outcome: **no change proposed** |
| Unsound | bad decision, good outcome: **luck**, not counted as support | bad decision, bad outcome: hypotheses |

Developing and rejected decisions are reviewed as "held back; it would have won / lost".

Each postmortem answers: was the thesis correct; was the probability reasonable (and DIINE's log loss
against the market's, with the caveat that one event says little); skill or luck; was it already priced
in; was contrary evidence overlooked; were the sources reliable (an official fact read the wrong way is
the most serious error); was a better entry available; was it sized appropriately (sizing is judged on the
portfolio, not one outcome); which signals helped or misled; what to check before similar decisions.

Weak points visible at the time (recycled news, one source, already moved, priced in, unclear rules, thin
book, long lock-up, long shot, contrary signals, one family of evidence, thin edge, the engine in that
category) become hypotheses only from decisions that were weak before the outcome **and** lost.

## 6. Feedback

On every recommendation card, recommendation page and decision page, and in the Feedback center: the
quick options (strong or weak recommendation, agree or disagree, already priced in, outdated, missing
information, misread news, wrong probability, excessive risk, insufficient evidence, misread market,
exceptional opportunity) and free text. Feedback needs the owner password (`REVIEW_KEY`); without it, the
site shows only that feedback exists. On sports markets there is also **Contextual error (sports)**, with one
of nine categories; each report becomes a permanent regression case in the sports engine
(`docs/diine-sports.md`).

What DIINE does with it:

1. **Interprets** the tags and the text (fixed patterns: priced in, stale, check history, overweighting,
   resolution wording, liquidity, risk, single source, contradiction, missing information).
2. **Checks each concern against what it recorded at the time** and says where the record agrees,
   disagrees, or can't tell. Example: "You're overweighting this announcement; the company already
   indicated this on its previous earnings call" → DIINE reports whether the price had already moved and
   whether the linked news was recycled, says it has no source for earnings-call transcripts (recorded
   under Weaknesses as a missing source), and tests the closest measurable rules.
3. **Retrieves similar resolved decisions** and the in-sample record of each proposed rule; when that record
   contradicts the concern, it says so and expects the test to fail.
4. **Opens hypotheses** (investigations), judged only on later decisions.
5. Changes nothing directly. Over time it reports how the owner's calls fared against outcomes, by concern.

An optional LLM interpretation is not used; the assistant below has an optional conversational mode.

## 7. Hypotheses and the knowledge base

Every proposed improvement (from postmortems, feedback, the weekly screens or the assistant) is a rule from
a fixed library (skip recycled news, skip one-outlet news, skip news the market already reacted to, skip
when the price already moved N¢, skip unclear rules, skip thin books, skip long lock-ups, skip long shots,
skip a category, an engine, or an engine in a category, require more evidence families, skip anything
contradicted, require a larger edge).

- **Prospective test:** the decisions that existed when the hypothesis was raised (discovery set)
  suggested it and can't confirm it. The verdict uses only published decisions opened afterwards whose
  markets resolved (confirmation set). Decisions without the data a rule reads are left out of its test.
- **Statistic:** mean simulated return of decisions the rule would keep minus those it would skip,
  resampled by event (markets on one event are not independent).
- **Supported** when both groups have at least 10 decisions, the 90% interval of the difference is above
  zero, the skipped group lost money on average, and the Benjamini–Hochberg q-value across all open
  hypotheses is at most 0.05 (stricter than the usual 0.10 because tests are repeated as data arrives).
  **Refuted** when the interval is below zero, or 30+ decisions each side show no benefit.
  **Inconclusive** after 180 days.
- Settled hypotheses become **knowledge entries** (holds, doesn't hold, undecided). A supported rule
  becomes a **challenger**, which must then beat the champion before the owner can promote it.

## 8. Missed opportunities

Everything DIINE didn't recommend at Top that has resolved, grouped by the main reason it held back, with
the would-have return of a $100 stake at the price it saw (fees included), win rate and interval.
Reasons involving thin books are flagged as not executable at size. Near misses (decisions that failed
exactly one gate) are checked in the weekly review for gates that may be too strict.

## 9. Scheduled reviews

Daily at 06:30, Mondays at 07:00 and the 1st at 07:30 (Eastern). A review missed while the server was down
runs when it comes back; on first start each runs once ("initial run").

- **Daily:** decisions resolved and how; unusual errors (outcomes DIINE gave under 10%, facts misread);
  data quality (research cycles, source errors); feedback; engines deteriorating (last 14 days against the
  60 before, 10+ each); passed-over candidates that would have more than doubled; hypotheses re-tested;
  the integrity check and head hash.
- **Weekly:** the daily content over 7 days, plus each paper portfolio; news sources on resolved decisions;
  DIINE against the market (Brier); recurring weak points; an in-sample screen of simple splits (the
  strongest few open as hypotheses); near-miss analysis of each gate.
- **Monthly:** the weekly content over 30 days, plus champion against every other model; regimes; the
  missed-opportunity summary; improvements (hypotheses and findings); methods considered and what they
  need.

Reviews read the record and may open hypotheses. They have no access to models, autonomy, risk limits or
security settings.

## 10. Autonomy

| Level | Name | Status |
|---|---|---|
| 0 | Research only: records decisions, publishes nothing | implemented |
| 1 | Recommendations: publishes; the owner decides | implemented |
| 2 | Paper trading: runs its paper portfolios on its own | implemented (set at installation) |
| 3 | Assisted trading: prepares real orders for approval one at a time | locked |
| 4 | Limited autonomy: small real orders inside tight limits, owner veto | locked |
| 5 | Autonomous within owner-set limits | locked |

Only the owner changes the level (journaled). Levels 3–5 can't be set: there is no code that can place a
real order. The **readiness assessment** for level 3 is computed live: 90+ days of forward testing; 100+
independent resolved positions; return per position with its interval above zero; net profit above
Treasury bills; maximum drawdown within 15%; calibration error within 5 points on 100+ resolved
probabilities; Brier better than the market with the interval below zero; positive in two of three
thirds; 99%+ of research cycles completed; source error rate under 5%; zero risk-limit violations; a
verified record. Meeting them all only makes level 3 eligible for the owner to consider.

## 11. Ask DIINE

Questions about DIINE's own record, answered from the record with the decisions, reports and hypotheses
they rest on: why it recommended something; what would change its mind; what it learned; its biggest
weakness; which strategy is doing best; why it lost money yesterday; whether it is getting more accurate;
what it missed; which of the owner's assumptions hold up (owner only); what a shock would do to the
portfolio; and "test a rule …", which shows the in-sample record and lets the owner open it as a
hypothesis. Questions it doesn't recognize get a list of what it can answer; it never makes up a figure.

**Conversational mode** (optional, owner only) uses Claude with the same lookups as tools. It is off unless
both `ANTHROPIC_API_KEY` and `DIINE_LAB_LLM=on` are set, because each question then costs API usage.

## 12. Continuous improvement

7, 30 and 90 days against the period before: net return of Top recommendations and of everything published
(with intervals), Brier against the market, the champion's maximum drawdown, average edge at publication,
recommendations issued, profitable share, and the false positive rate (resolved Top recommendations whose
postmortem found the decision unsound). Each figure shows its sample; notes flag small samples, a changed
category mix and a change of champion.

## 13. Technology choices

The brief listed MLflow, Optuna, Evidently AI, River, XGBoost, LightGBM, PyMC, scikit-learn, SHAP,
VectorBT, DuckDB, PostgreSQL with pgvector, LangGraph, MCP servers and Claude skills. The server is
dependency-free Node (only esbuild to build), with a 1 GB memory limit and a 500 MB volume.

| Tool | Decision | Why |
|---|---|---|
| SQLite (`node:sqlite`, built into Node 22) | **Used** for the record | No install, one file on the volume, transactions and triggers for append-only tables. Still marked experimental in Node 22 (a release candidate since Node 25.7); the server already uses it for the calibration store. |
| DuckDB | Not now | Fast for analytics, but the Node package ships native binaries and the record is small enough for SQLite. Revisit for heavy offline analysis. |
| PostgreSQL + pgvector | Not now | A second service to run and pay for; similarity is a structured match on recorded features, which is explainable. |
| MLflow | Not used; its ideas are built in | Model registry (versions, roles, promotions, rollback) and experiment tracking (forward records per model) live in the same database. MLflow is a Python server. |
| Evidently AI | Not used; its checks are built in | Drift and calibration checks (deteriorating engines, calibration bins, Brier against the market) run in the reviews. Evidently is Python. |
| River | Partly covered | The daily deteriorating-engine check plays the role of drift detection. |
| XGBoost, LightGBM, scikit-learn, SHAP | Deferred | They need hundreds of resolved decisions with full features to be worth more than noise; the monthly review lists the data threshold and current count. They'd run in a Python worker. |
| PyMC | Deferred | Hierarchical calibration by category needs 30+ resolved per category. |
| Optuna | Deliberately not used | Tuning thresholds against the record is what the prospective testing is designed to prevent (optimizing against the same test set). |
| VectorBT | Not used | A Python backtester whose active development moved to a commercial edition; DIINE's paper trading must use live books forward, not vectorized history. |
| LangGraph | Not used | A plain tool loop over read-only lookups is enough for the assistant. |
| MCP servers, Claude skills | Not part of the runtime | Useful for whoever develops DIINE, not for the server itself. |

## 14. Limitations

- Everything starts empty: findings need later decisions to resolve, so the first verdicts on hypotheses
  take weeks, and promotions need at least 50 independent events.
- Paper fills assume the order would have been filled at the book DIINE read after the latency; queue
  position, hidden liquidity and the market impact of a real order are not modelled.
- Markouts and the last price come from DIINE's own snapshots (Kalshi refreshes about every 9 minutes in
  production); intraday paths between them are not recorded.
- Resolution checks rely on venue APIs; a void market is recorded as void and refunds cost, not fees.
- Text feedback is interpreted with fixed patterns; DIINE cannot read sources it doesn't collect (earnings
  calls, company guidance).
- Similarity is a weighted match on recorded features, not semantic.
- The test statistics are approximate under repeated looks; the stricter q-value and the champion
  comparison are the safeguards, not a guarantee.

## API

Reads (no password; the owner's feedback text needs it): `GET /api/diine/lab`, `/lab/portfolio?model=`,
`/lab/decisions?tier=&status=&q=&limit=&offset=`, `/lab/decisions/:id`, `/lab/postmortems?kind=&quadrant=`,
`/lab/postmortems/:id`, `/lab/feedback`, `/lab/investigations`, `/lab/investigations/:id`, `/lab/knowledge`,
`/lab/weaknesses`, `/lab/missed`, `/lab/models`, `/lab/reports`, `/lab/reports/:id`, `/lab/risk?model=`,
`/lab/autonomy`, `/lab/integrity`, `/lab/history?kinds=&limit=`, `/lab/intelligence`.

`POST /api/diine/lab/ask` `{question, decisionId?, mode?, confirm?}` (open; conversational mode and opening a
hypothesis need the password).

Owner only (`x-review-key` header, the `REVIEW_KEY` password, with the same lockout as pair review):
`POST /lab/feedback` `{targetType, targetId, tags, text}`, `/lab/models` `{name, rules, kelly}`,
`/lab/models/:id/promote` `{reason, rollback}`, `/lab/autonomy` `{level, reason}`,
`/lab/portfolio/:model/breaker`, `/lab/portfolio/:model/epoch` `{reason}`, `/lab/login`.

## Configuration

`DIINE_LAB=false` switches the Lab off (the research engine is unaffected). `DIINE_LAB_FILE` sets the
database path. `DIINE_LAB_RESOLUTIONS` (25) caps resolution look-ups per cycle. `DIINE_LAB_VOLUME_MB` (500)
is used for the storage warning. Risk and paper-trading variables are listed above. `DIINE_LAB_LLM=on`
with `ANTHROPIC_API_KEY` enables conversational mode.

Storage: compressed opening records and capped revisions; expect tens to a few hundred MB a year
depending on how many candidates the research engine reviews. The Lab overview projects a year's growth
and warns when it would pass 60% of the volume.
