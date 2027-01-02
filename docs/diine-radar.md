# DIINE Intelligence Radar 1.0

An early-warning system for geopolitical, political and economic developments. It looks for situations on
its own, without being told what to investigate, and asks four questions about each:

1. **What might happen?** Public sources, deduplicated into developments and grouped into situations.
2. **Are market participants anticipating it?** Price moves and the behavior of the wallets trading.
3. **Which markets have not incorporated it?** Direct and indirect markets, with a check of each.
4. **Is there still an executable edge?** Only a method validated in the forward test can say yes.

It runs at `/diine#radar` (API under `/api/diine/radar`), every ten minutes, in the same server as the rest of
DIINE. It never trades, places no orders and claims no edge it has not measured.

## What the research found (January 2, 2027)

The architecture follows the documented episodes, and their failures.

| Episode | What came first | What DIINE takes from it |
|---|---|---|
| U.S.–Israeli strikes on Iran, Feb 28, 2026 | Six new accounts made about $1 million; Yes buying rose 313% in the hour before the strikes at 06:15 UTC; half of the largest Yes holders had joined that month. Public signals in the weeks before: talks in Muscat and Geneva, Iran tripling oil exports, ordered departures from Beirut, and the U.S. Embassy in Israel telling staff to leave "today" on Feb 27. | New-account concentration and embassy evacuations are both early; they are independent evidence. |
| Strikes on Tehran, Jan 1, 2027 | 174 new accounts bought the ceasefire-breaks side, 18.6× a control market; a morning wave (29.3% new accounts against 17.3% in the control, p = 0.015) came before a dormant wallet's trade went viral at 18:00; most of the money came after the post. | Compare against a control and a baseline, and separate informed buying from copycats following a public post. |
| Strike on Cuba, Dec 28, 2026 | 61 accounts created that week; the price sat near 12.9% until the announcement; one $1,127 bet came 70 minutes before it. | A cohort can be large in count and small in money, with no price move at all: trading evidence must not need a price move. |
| Capture of Maduro, Jan 3, 2026 | An account created days earlier put about $32,000 on "out by January 31" at 5.5–7% and made over $400,000. | Single-market accounts and long-shot purchases matter. |
| Nobel Peace Prize, Oct 10, 2025 | Odds went from under 4% to 73% overnight, hours before the announcement; Norway suspected espionage. | Leaks are not only military. |
| U.S.–Iran ceasefire, Apr 7, 2026 | At least 50 new accounts bought a ceasefire hours before it, while rhetoric escalated. | Evidence can point the opposite way to the news: direction is read per market. |
| False alarms, Jan 2026 | A new account bet $40,000 on a strike by January 14 at 9% and lost; "strike by January 31" traded over $142 million and resolved No. | The same patterns precede events that never happen. Nothing is trusted until its hit rate is measured. |

Other findings that shaped the design:

- **The DEATH BETS Act (S.4035), signed in late December 2026,** bars CFTC-registered platforms from war,
  military-operation, terrorism, assassination and death contracts. Kalshi never listed them; Polymarket's
  international platform blocks U.S. users. For a U.S. owner these markets are **signal only**: the Radar reads
  them and looks for tradable opportunities in markets the situation would move indirectly (oil, gold,
  stocks, rates). Ceasefire contracts resolve on whether hostilities resume and are treated the same way.
- **Academic methods.** Mitts and Ofir combine bet-size anomalies, profitability, timing before events and
  directional concentration; Gómez-Cram et al. test accounts with sign randomization; ForesightFlow's
  insider-leakage share (ILS: the move before the news divided by the whole move) comes with honest negative
  pilot results; Bock and Günthör's six gates work after the fact, not in real time. The Radar uses the
  ideas that work live (new-account shares against baselines, dormancy, concentration, long shots, timing
  against public news) and reports ILS for replays.
- **Wallet data limits.** Polymarket's Data API v2 is public. Its market trade feed ignores `start`/`end` and
  pages back from the newest trade, so replays of busy markets filter by size (`filter_type=CASH`). Kalshi
  trades are anonymous: wallet indicators exist only for Polymarket.
- **Free sources** were preferred: State Department travel advisories (RSS), Federal Register public
  inspection and documents (no key), White House feeds, GDELT volume timelines, Wikimedia pageviews. OFAC
  retired its own RSS in January 2025 (its actions reach the Federal Register). X/Twitter and most premium
  OSINT feeds cost money and were left out.
- **Tools evaluated.** Open-source trackers (PolyShadow, polytracker, a poly-scout MCP server) and paid
  services (Bitquery needs a token; Unusual Whales is paid) implement parts of this; none covers public
  sources, situations and a forward test together, and installing third-party code into production needs
  your approval. DIINE implements the methods itself with Node's standard library. The sandbox this was
  built in has no network for package installs, so no package was added.

## How it works

### Sources (`server/radar/sources.mjs`)

| Source | Every | Tier | What it can tell |
|---|---|---|---|
| State Department travel advisories (RSS) | 30 min | 1 | Raised levels and ordered departures. Dates only, no times: lead times use the moment DIINE first saw the change. |
| Federal Register public inspection | 30 min | 1 | Presidential documents and sanctions notices on file the day before publication, with the time filed. |
| Federal Register documents | 30 min | 1 | Presidential documents and OFAC actions, final and late. |
| White House presidential actions and news | 15 min | 1 | The Administration's own announcements, to the minute. |
| GDELT DOC 2.0 (headlines and volume) | 30 min | 2 | Coverage volume per 15 minutes; headlines for the top situations and one rotating country per cycle. |
| Wikipedia pageviews | 6 h | 3 | How widely a topic is already known (used by the skeptical review, not as evidence). |
| Research engine news | each cycle | 1–3 | Federal Reserve, BLS, SEC and the scanner's GDELT articles. |

Each source has its own slow lane, cache and health counters. A failed source is reported, never filled in.
Each item keeps the time the source gives and the time DIINE first saw it.

### Developments (`developments.mjs`)

Items are deduplicated into developments: headlines sharing most word pairs within 48 hours, or about the same
kind of event in the same countries within 12 hours, are one development with one original time. Twenty
outlets repeating one report count once. Official documents and advisories are never merged.

### Vocabulary and connections (`entities.mjs`)

Every headline, document and market title is read into the same terms: 46 countries, 27 public
figures (as search terms only), 17 organizations, 11 assets and 11 kinds of event grouped into four families
(security and conflict; leadership and elections; sanctions, trade and economy; government action). "US" is
read from capitals so the pronoun never counts. Matching is lexical; embeddings would need a paid API.

### Situations (`situations.mjs`)

A situation is one family of events around one primary country: the country with the most open markets about
it (market gravity), then the usual hot spots. An item joins the situation of its primary country, a larger
one whose primary country it mentions, or one whose members already mention all of its countries (an advisory
for Bahrain joins the Iran situation once Iran coverage mentions Bahrain). Discovery runs both ways:

- **Intelligence-first:** a development creates a situation and DIINE looks for its markets.
- **Market-first:** a market moving sharply (0.5 in log-odds with $5,000+ a day) or flagged by the scanner
  creates one, and DIINE looks for news that explains it. Activity without news is itself evidence.

Markets are linked directly (the same kind of event and countries) and indirectly (assets the situation would
move, by economic reasoning DIINE labels as not validated).

### Informed-trading indicators (`wallets.mjs`)

For the Polymarket markets of the top situations (three per cycle, 60 wallet lookups), over the last 12 hours
against the week before:

- **New accounts on one side:** first Polymarket activity under 48 hours before the wallet's first trade in
  the market; the side's share against the other side and the market's own baseline (one-sided Fisher exact
  tests) and against the typical share across watched markets.
- **Dormant wallets returning** (60+ days idle, $1,000+).
- **Large long-shot purchases** (15¢ or less, $1,000+).
- **Accounts that trade little else** (two markets or fewer).
- **Many new accounts within two hours** (coordination, or copycats of a public post).
- **Traders with strong records** (90% lower bound of win rate ≥ 60% over 15+ closed positions before the trade).
- **Trading well above its usual rate.**

Each comes with its innocent explanations: speculation on public news, copying a public post, hedging (the
same accounts on both sides), one large trader, a thin and quiet market, a scheduled event, coincidence.
Wallets are shown by address only. DIINE never shows profile names and never links a wallet to a person.

### Combining evidence

Evidence is grouped into five independent kinds: official sources, news, public attention, price moves,
unusual trading. Each kind counts once (its strongest item plus a little for a second). Price moves and trading
on the same markets are two views of the same traders, so the weaker is discounted by 40%; attention repeats
the news and is halved. The kinds combine as independent evidence into the **Radar level (0–100)**, which
measures how much independent evidence points the same way. **It is not a probability.**

### Stages

| Stage | Rule |
|---|---|
| Monitoring | Any evidence. |
| Developing | Level 35+ with two independent kinds, or one strong official or trading signal. |
| Elevated | Level 60+, three kinds, including public information and market activity. |
| Qualified opportunity | Elevated, plus an executable discrepancy after fees and slippage, on a market the owner may trade, from a method **validated in the forward test**. Until one is validated, nothing reaches it. |

Stages drop with a ten-point margin so they do not flicker.

### Skeptical review

Nine questions, answered from recorded data: an innocent explanation; whether the signals are independent;
whether the news is new (and whether the topic is already widely known); hedging; a thin market moved by one
trader; whether the market already reacted; whether the resolution rules could be misread (DIINE does not
interpret geopolitical rules automatically); whether this kind of signal is historically supported; and the
strongest counter-argument. A failing answer sends the situation back to Monitoring; two concerns lower it one
stage.

### Opportunity checks

For each affected market and the side the evidence points to: open, time left, current quote, executable
price, outcome not already evident, depth and slippage for $250 from the order book, fees, how much of the
move already happened since the earliest signal, whether the owner may trade it, and an edge after costs only
if DIINE's research engine has a validated estimate on that market. Each is labelled as one of: directional
prediction, unusual activity, statistical mispricing, or arbitrage.

### Reports and the timeline

Each situation report answers: what is happening; why DIINE is investigating; the earliest signal; unusual
trading; public information; supporting and contradicting evidence; affected markets; whether the market
reacted; what would invalidate it; and reliability. The interactive timeline shows the main market's price
(on the side the evidence points to) above lanes for official actions, news, trading, price moves, attention
and DIINE's own stage changes.

## Measurement (`validation.mjs`, tables in the Lab database)

- **Permanent record** (append-only, hash-chained with the Lab journal): every development first seen,
  every signal the first time it counted, every stage change, every post-resolution review, all feedback,
  every replay. Integrity now protects 14 tables (28 triggers).
- **Forward test:** when a situation first reaches a stage at or above Developing, DIINE freezes a prediction
  for each directly affected market: the side, the price and ask, the stage, the evidence kinds and the first
  signal's time. A trigger refuses any change; the outcome and the prices 1, 6 and 24 hours later are written
  once each.
- **Metrics,** by stage, fastest source, leading indicator, situation type and venue: hit rate against the
  price at the time (with a cluster bootstrap by situation), false-alarm rate, Brier score and calibration of
  the market's own price on flagged sides, lead time to resolution, time until the market covered half the
  remaining distance, and a simulated $100 trade at the ask plus 1¢ and fees (markets the owner may trade
  only), with maximum drawdown. Predicting, detecting first and profiting are reported separately.
- **Validation:** 30 graded predictions across 15 situations, with the lower bounds of both the excess hit
  rate and the simulated profit above zero. Until then: insufficient data (under 10) or testing.
- **Historical cases:** the eight episodes above, replayed in production one at a time (the build sandbox has
  no network) with only data from before each three-hourly checkpoint. They were chosen because they are
  famous, so they illustrate and never count toward validation.
- **Unbiased sample:** resolved markets in scope from the last 30 days, with and without a late repricing,
  replayed the same way. This measures recall, false alarms and precision.
- **Look-ahead guards:** trades, prices, wallet histories and GDELT articles up to each checkpoint only;
  wallet lookups chosen from trades already seen; wallet records bounded by the trade time.
- **Feedback → hypotheses:** the owner's tags (false alarm, copycat trading, already public, wrong market,
  missed something, good call) become hypotheses tested only on predictions made afterwards. A supported
  hypothesis changes nothing until the owner applies it; a wrong market link is corrected at once.

## Limitations

- Nothing has been validated yet. The forward test starts at deployment; the first figures come as markets
  resolve, and validation needs months.
- The historical replays could not run in the build sandbox (no network). They run in production and appear
  on the Forward test page. A case whose market search finds no close title match is reported as not found.
- Wallet indicators cover Polymarket only. Trade histories of very busy markets may not reach far enough
  back; replays say so when that happens.
- Matching is lexical and English-only: a story phrased without a known country or event word is missed.
- Sources are free and public. No X/Twitter, flight or ship tracking, satellite imagery or paid news.
- Indirect implications (for example, conflict in the Gulf raising oil) are economic reasoning, not measured.
- Geopolitical resolution rules are not interpreted automatically; each report says to read them.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `DIINE_RADAR` | on | `false` switches the Radar off. |
| `DIINE_RADAR_CYCLE_MIN` | 10 | Minutes between cycles. |
| `DIINE_RADAR_WALLET_MARKETS` | 3 | Markets whose wallets are analyzed per cycle. |
| `DIINE_RADAR_WALLET_LOOKUPS` | 60 | Wallet history requests per cycle. |
| `DIINE_RADAR_GDELT_QUERIES` | 3 | GDELT headline searches per cycle (one is the rotating country). |
| `DIINE_RADAR_REPLAY` | on | `false` stops historical replays. |
| `DIINE_RADAR_ADVISORIES`, `_INSPECTION`, `_PRESIDENTIAL`, `_WHITEHOUSE`, `_GDELT`, `_PAGEVIEWS` | on | `false` switches a source off. |
| `DIINE_CONTACT` | — | A name and email for the User-Agent (already used by the research engine). |

Everything the Radar uses is free. It adds no paid API and enables no trading.
