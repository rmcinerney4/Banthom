// DIINE home: status strip and four views: findings (suspicious activity, moves explained by public
// information, what was set aside), arbitrage (kept separate from activity monitoring), all analyzed
// markets, and the model with its validation and backtest.
import React from 'react';
import { Icon, Button, Badge, Panel, EmptyState, Banner, PageHeader, Skeleton, Segmented, VenueBadge, Delta, InfoTip } from '../ui/core.jsx';
import { usePolled, useRealNow, LIVE_VENUES, VENUE_KEYS, venueName } from '../data/live.js';
import { useStored, useMedia, go } from '../lib/hooks.js';
import { fmtAge, fmtInt, fmtCentsAuto, fmtDateTimeShort, fmtTimeSec, cx, isNum, DASH } from '../lib/format.js';
import { SortHeader, rowKeyNav } from '../terminal/kit.jsx';
import {
  DAPI, diineHref, fmtUsd, fmtPct, fmtDays, ClassBadge, CLASS_HELP, ActivityBadge, Dimensions, PriorityPill, FindingSpark, PricingCheck, DIM_INFO,
  StatusStrip, useDiineTitle, bMarket, useLive, FairValue, UrgencyBadge, RESEARCH_ON,
} from './common.jsx';
import { ResearchMethodology, LadderArbs } from './DiineResearch.jsx';
import { SportsArbs } from './DiineSports.jsx';

const { useState, useEffect } = React;

const VIEW_HEAD = {
  findings: ['Smart money', 'Trading that looks unusual against each market’s own history, after DIINE rules out the ordinary explanations it can check. Research leads, ranked; not accusations. A finding counts toward a recommendation only as one family of evidence.'],
  arbitrage: ['Arbitrage', 'Hedged price gaps between the same question on both venues, and outcome sets on one venue that cost less than they pay, after fees, spreads and order-book depth. Kept separate from activity monitoring.'],
  markets: ['Research: all analyzed markets', 'Every market DIINE analyzed in the last two days, with its classification and scores under both the current model and the previous one.'],
  model: ['Methodology', 'How recommendations are made, which engines are validated, the qualification gates, the release-latency study, and how anomaly findings are scored and have turned out.'],
};

export function DiineHome({ view = 'findings', status, error }) {
  useDiineTitle(VIEW_HEAD[view][0]);
  const [title, sub] = VIEW_HEAD[view];
  return (
    <div className="page-stack diine">
      <PageHeader title={title} sub={sub} />
      <StatusStrip status={status} error={error} />
      {status && status.monitoring === 'waiting for venue data' && (
        <Banner tone="info" icon="hourglass" title="Waiting for the first market snapshot.">DIINE starts scanning once every open market from both venues has loaded. This takes a few minutes after the server starts.</Banner>
      )}
      {status && status.monitoring === 'starting' && (
        <Banner tone="info" icon="hourglass" title="The first scan hasn’t finished yet.">Markets you open are analyzed on demand in the meantime.</Banner>
      )}
      {status && status.monitoring === 'delayed' && (
        <Banner tone="warning" icon="clock" title="Scanning is behind schedule.">The last cycle finished {status.lastScanAt ? fmtDateTimeShort(status.lastScanAt) : 'a while ago'}. Results below may be out of date.</Banner>
      )}
      {status && status.saveError && <Banner tone="warning" title="Detection history isn’t being saved.">{status.saveError}</Banner>}
      {view === 'findings' && <Findings status={status} />}
      {view === 'arbitrage' && <Arbitrage />}
      {view === 'markets' && <Screener />}
      {view === 'model' && <ModelView status={status} />}
    </div>
  );
}

function useDebounced(value, ms) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}
const titleOf = (r) => (r.multi ? `${r.eventTitle}: ${r.label}` : r.eventTitle || r.label);

// ---------------------------------------------------------------- Findings
function Findings({ status }) {
  const [venue, setVenue] = useStored('diine-findings-venue', 'all');
  const { data, error, loading, retry } = usePolled(DAPI.findings({ venue }), 30000, { keep: true });
  useLive(['cycle'], () => retry());
  const now = useRealNow();
  const sus = data ? data.suspicious : [];
  return (
    <>
      <div className="d-toolbar-row">
        <Segmented label="Exchange" value={venue} onChange={setVenue}
          options={[{ id: 'all', label: 'Both venues' }, ...VENUE_KEYS.filter((k) => LIVE_VENUES[k].enabled).map((k) => ({ id: k, label: venueName(k) }))]} />
        <span className="muted small" aria-live="polite">{data ? `${fmtInt(sus.length)} suspicious ${sus.length === 1 ? 'finding' : 'findings'} among ${fmtInt(data.status.scannedMarkets)} markets analyzed` : ''}</span>
      </div>
      {!data && loading ? (
        <div className="live-skeleton" aria-busy="true" aria-label="Loading findings">{[0, 1, 2].map((i) => <Skeleton key={i} h={180} />)}</div>
      ) : !data && error ? (
        <EmptyState title="DIINE is unreachable." action={<Button variant="secondary" icon="refresh-cw" onClick={retry}>Try again</Button>}>{error.message}</EmptyState>
      ) : (
        <>
          <section aria-labelledby="f-sus" className="d-section">
            <h2 id="f-sus" className="d-section-title"><Icon n="radar" size={18} />Suspicious activity<InfoTip text="Ranked by priority: anomaly × (1 − false-positive risk), weighted by data reliability, market quality and freshness. Every score is an index for ranking evidence, not a probability." label="Suspicious activity" /></h2>
            {!sus.length ? (
              <EmptyState title={data.status.scannedMarkets ? 'No suspicious activity right now.' : 'No markets analyzed yet.'}>
                {data.status.scannedMarkets ? `That is the usual state. DIINE analyzed ${fmtInt(data.status.scannedMarkets)} markets in the last two days; ${fmtInt((data.status.classes || {})['public-info'] || 0)} moved on public signals and ${fmtInt(data.status.explained || 0)} showed unusual positioning with an ordinary explanation (both listed below).` : 'The first scan runs a few minutes after the server starts. You can still open any market from Banthom and choose “Analyze in DIINE”.'}
              </EmptyState>
            ) : (
              <ol className="f-list">{sus.map((r, i) => <li key={r.id}><FindingCard r={r} rank={i + 1} now={now} grades={data.gradeRecords} /></li>)}</ol>
            )}
          </section>
          <PublicMoves rows={data.publicInfo} now={now} />
          <SetAside rows={data.setAside} now={now} />
          <Excluded status={data.status} />
        </>
      )}
    </>
  );
}

function Fact({ k, v, sub, tip }) {
  return (
    <div className="f-fact">
      <dt>{k}{tip && <InfoTip text={tip} label={k} />}</dt>
      <dd><span className="num">{v}</span>{sub && <span className="f-fact-sub">{sub}</span>}</dd>
    </div>
  );
}

export function FindingFacts({ r, prices }) {
  const p = prices || (r.card && r.card.prices) || {};
  const rem = p.remaining;
  const side = r.side || 'flagged side';
  return (
    <dl className="f-facts">
      <Fact k="Current probability" v={fmtCentsAuto(r.mid)} sub={`Yes midpoint · bid ${fmtCentsAuto(r.bid)} / ask ${fmtCentsAuto(r.ask)}`} />
      <Fact k="At detection" v={fmtCentsAuto(r.priceAtDetection)} sub={r.detectedAt ? fmtDateTimeShort(r.detectedAt) : 'not yet recorded'} tip="Yes midpoint when DIINE first flagged this episode." />
      <Fact k="Before the activity" v={fmtCentsAuto(p.before)} sub={isNum(p.movedTowardFlagged) ? `${p.movedTowardFlagged >= 0 ? '+' : '−'}${Math.abs(p.movedTowardFlagged).toFixed(1)} pp toward ${side} since` : null} tip="Yes price just before the flagged positions were built (for a repricing, where it started)." />
      <Fact k="Remaining if right" v={rem ? `${fmtCentsAuto(rem.payout)}` : DASH} sub={rem ? `${side} costs ${fmtCentsAuto(rem.ask)} now (${fmtPct(rem.maxReturnPct, 0)} max return before fees)` : null} tip="What one contract of the flagged side bought at today’s ask would gain if that side wins. Not advice: the flag may be wrong, and fees apply." />
      {r.fair && !r.fair.outOfDomain && <Fact k="Fair probability" v={`${r.fair.q.toFixed(1)}%`} sub={`Yes, 90% ${r.fair.lo.toFixed(1)}–${r.fair.hi.toFixed(1)}% · calibration on ${fmtInt(r.fair.markets)} resolved markets`} tip="The calibration model’s estimate from the price and time to close alone, shown because it beat the raw price out of sample for this venue. It knows nothing about the activity flagged here." />}
    </dl>
  );
}

function GradeRecord({ grade, rec }) {
  if (!grade || !rec) return null;
  return (
    <p className="muted small f-note">
      {rec.enough ? <>{grade}-confidence findings so far: <span className="num">{rec.hits}</span> of <span className="num">{rec.n}</span> moved 2 pp or more toward the flagged side within 24 h ({Math.round(rec.rate * 100)}%, 95% interval {Math.round(rec.lo * 100)}–{Math.round(rec.hi * 100)}%).</>
        : <>The track record of {grade.toLowerCase()}-confidence findings builds as they’re followed up ({rec.n} of 20 needed so far).</>}
    </p>
  );
}

function NewsBlock({ news }) {
  if (!news || !news.articles || !news.articles.length) return null;
  return (
    <div className="f-block">
      <h4 className="d-h3">News coverage <span className="muted small">“{news.terms.join(', ')}” · GDELT</span></h4>
      <ul className="f-news">{news.articles.map((a) => <li key={a.url}><span className="num muted">{fmtDateTimeShort(a.t)}</span> <a href={a.url} target="_blank" rel="noopener noreferrer nofollow">{a.title}</a> <span className="muted small">{a.domain}</span></li>)}</ul>
    </div>
  );
}

function FindingCard({ r, rank, now, grades }) {
  const c = r.card || {};
  const phone = useMedia('(max-width: 767px)');
  return (
    <article className="f-card" aria-labelledby={`f-${r.id}`}>
      <header className="f-card-head">
        <span className="f-rank num" aria-label={`Rank ${rank}`}>{rank}</span>
        <div className="f-card-badges">
          <ActivityBadge cls={r.cls} label={r.classLabel} />
          <span className="f-pattern">{r.patternLabel}</span>
          <VenueBadge venue={r.venue} full />
          <Badge tone="muted">{r.category}</Badge>
          <span className="muted small">{r.detectedAt ? `flagged ${fmtAge(Math.max(0, now - r.detectedAt))} ago` : ''}</span>
        </div>
        <span className="f-prio">Priority <PriorityPill value={r.dims.priority} /></span>
      </header>
      <h3 className="f-card-title" id={`f-${r.id}`}><a href={diineHref.market(r.id)}>{titleOf(r)}</a></h3>
      <p className="f-signal">{r.headline}</p>
      <div className="f-card-grid">
        <div className="f-card-main">
          <p className="f-summary">{c.summary}</p>
          <FindingFacts r={r} />
          {c.evidence && c.evidence.length > 0 && (
            <div className="f-block">
              <h4 className="d-h3">Evidence</h4>
              <ul className="d-bullets">{c.evidence.slice(0, phone ? 2 : 4).map((e) => <li key={e.key}><strong>{e.label}.</strong> {e.text}</li>)}</ul>
            </div>
          )}
          {c.risks && c.risks.length > 0 && (
            <div className="f-block">
              <h4 className="d-h3">Risk factors</h4>
              <ul className="d-bullets d-bullets-muted">{c.risks.slice(0, phone ? 3 : 5).map((x) => <li key={x}>{x}</li>)}</ul>
            </div>
          )}
          <NewsBlock news={c.news} />
          <div className="f-block">
            <h4 className="d-h3">Pricing check</h4>
            <PricingCheck pricing={r.pricing} compact />
          </div>
        </div>
        <aside className="f-card-side" aria-label="Scores and links">
          <FindingSpark points={c.spark} focus={c.focus} repricing={c.repricing} top={c.top} label={`Yes price over the last three days${c.repricing ? `, with the repricing from ${Math.round(c.repricing.pA)}¢ to ${Math.round(c.repricing.pB)}¢ shaded` : ''}`} />
          <p className="f-spark-key muted small"><span className="f-key f-key-focus" />positions examined {c.repricing && <><span className="f-key f-key-move" />repricing</>}</p>
          <Dimensions dims={r.dims} compact />
          <p className="muted small f-note">Scores are indices for ranking evidence, not probabilities.</p>
          <GradeRecord grade={r.dims.grade} rec={grades && r.dims.grade ? grades[r.dims.grade] : null} />
          <div className="f-links">
            <Button size="sm" variant="secondary" href={diineHref.market(r.id)} iconRight="arrow-right">Full analysis</Button>
            <Button size="sm" variant="ghost" href={r.url} target="_blank" rel="noopener noreferrer" iconRight="external-link">{venueName(r.venue)}</Button>
            <Button size="sm" variant="ghost" href={bMarket(r.id)}>Banthom</Button>
          </div>
        </aside>
      </div>
    </article>
  );
}

function PublicMoves({ rows, now }) {
  return (
    <Panel title="Moves explained by public information" level={2} flush
      sub="Markets that repriced with ordinary positioning beforehand, alongside public signals (the other venue moving too, broad buying once the move began, a live game or scheduled release), or whose outcome is already reflected in the price. Not leads; listed so you can see why they aren’t.">
      {!rows || !rows.length ? <p className="muted d-pad">None in the markets analyzed recently.</p> : (
        <ul className="f-rows">
          {rows.map((r) => (
            <li key={r.id} className="f-row">
              <div className="f-row-main">
                <a href={diineHref.market(r.id)} className="f-row-title">{titleOf(r)}</a>
                <span className="f-row-sub">{r.headline}</span>
              </div>
              <div className="f-row-meta">
                <VenueBadge venue={r.venue} />
                <span className="num">{fmtCentsAuto(r.mid)}</span>
                <span className="muted small">{fmtAge(Math.max(0, now - r.scannedAt))} ago</span>
                {r.legacy && r.legacy.signal && <Badge tone="muted" size="sm" tip={`The previous model (0.1) scored this ${r.legacy.score} and would have listed it as an unusual-activity signal.`}>Flagged by model 0.1</Badge>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function SetAside({ rows, now }) {
  return (
    <Panel title="Unusual but set aside" level={2} flush
      sub="Positioning that looked unusual but has an ordinary explanation (market making, trend following, the other venue moving first, a live game, a near-certain price) or didn’t clearly lead a lasting move.">
      {!rows || !rows.length ? <p className="muted d-pad">None in the markets analyzed recently.</p> : (
        <ul className="f-rows">
          {rows.map((r) => (
            <li key={r.id} className="f-row">
              <div className="f-row-main">
                <a href={diineHref.market(r.id)} className="f-row-title">{titleOf(r)}</a>
                <span className="f-row-sub">{r.headline}</span>
              </div>
              <div className="f-row-meta">
                <VenueBadge venue={r.venue} />
                <span className="small">Anomaly <span className="num">{r.dims.anomaly}</span>{isNum(r.dims.fpRisk) ? <> · false-positive risk <span className="num">{r.dims.fpRisk}</span></> : null}</span>
                <span className="muted small">{fmtAge(Math.max(0, now - r.scannedAt))} ago</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

const EXCLUDE_LABEL = {
  insignificant: ['Too little volume', 'Under the minimum 24-hour volume (DIINE_MIN_USD24).'],
  settledInPrice: ['Decided in price', 'At 99¢ or more (or 1¢ or less) both now and a day ago: less than 0.08 bits of uncertainty left, so no trade can carry information.'],
  halted: ['Halted or resolving', 'The venue isn’t accepting orders, or a resolution is proposed, disputed or done.'],
  unpriced: ['No quote', 'No two-sided quote to read a price from.'],
  stale: ['Stale data', 'The market’s snapshot is older than the venue’s freshness limit.'],
};
function Excluded({ status }) {
  const ex = status && status.excluded;
  if (!ex || !Object.keys(ex).length) return null;
  const venues = Object.keys(ex);
  return (
    <Panel title="Set aside before analysis" level={2} sub="Each cycle screens every open market from the live snapshot before fetching anything. These were left out in the last cycle; the rest were ranked by uncertainty-weighted volume and recent movement.">
      <div className="table-scroll">
        <table className="table table-compact">
          <caption className="sr-only">Markets set aside before analysis, by reason and venue</caption>
          <thead><tr><th scope="col">Reason</th>{venues.map((v) => <th key={v} scope="col" className="num">{venueName(v)}</th>)}</tr></thead>
          <tbody>
            {Object.entries(EXCLUDE_LABEL).map(([k, [label, tip]]) => (
              <tr key={k}><td>{label}<InfoTip text={tip} label={label} /></td>{venues.map((v) => <td key={v} className="num">{fmtInt((ex[v] || {})[k] || 0)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- Arbitrage
const CLASS_OPTS = [['all', 'All'], ['arbitrage', 'Arbitrage'], ['unconfirmed', 'Unconfirmed'], ['value', 'Directional'], ['mispricing', 'Mispricing']];
const KIND = { pair: 'Kalshi–Polymarket pair', basket: 'Outcome set', lag: 'Cross-venue lag', value: 'Single market, directional' };
const mins = (m) => (!isNum(m) ? DASH : m < 1 ? '<1 min' : m < 90 ? `${Math.round(m)} min` : m < 2880 ? `${(m / 60).toFixed(m < 600 ? 1 : 0)} h` : `${Math.round(m / 1440)} d`);

function Kpi({ k, v, sub, tone, tip }) {
  return (
    <div className="o-kpi">
      <dt>{k}{tip && <InfoTip text={tip} label={k} />}</dt>
      <dd><span className={cx('num o-kpi-v', tone)}>{v}</span>{sub && <span className="o-kpi-sub">{sub}</span>}</dd>
    </div>
  );
}

function probText(o) {
  if (o.kind === 'value') return fmtCentsAuto(o.markets[0] && o.markets[0].mid);
  if (o.kind === 'basket') { const m = o.brief && o.brief.marketProb; return m && isNum(m.sumAsks) ? `Σ ${fmtCentsAuto(m.sumAsks)}` : DASH; }
  const k = o.markets.find((m) => m.venue === 'kalshi');
  const p = o.markets.find((m) => m.venue === 'polymarket');
  return `${fmtCentsAuto(k && k.mid)} / ${fmtCentsAuto(p && p.mid)}`;
}

export function OpportunityCard({ o, now }) {
  const b = o.brief || {};
  const t = b.time || null;
  const conf = b.confidence || { checks: [] };
  const passed = conf.checks.filter((c) => c.ok).length;
  const value = o.kind === 'value' ? o.value : null;
  const net = value ? { v: `${value.edgeCents > 0 ? '+' : ''}${value.edgeCents.toFixed(1)}¢`, sub: `per contract (90% ${value.edgeLo.toFixed(1)} to ${value.edgeHi.toFixed(1)}¢)`, tone: value.edgeCents > 0 ? 'pos' : 'neg' }
    : { v: fmtUsd(o.netUsd, { cents: true }), sub: !isNum(o.netUsd) ? 'no profitable set' : b.net && isNum(b.net.perSetCents) ? `${fmtCentsAuto(b.net.perSetCents)} per $1 set, all-in` : 'at the depth available', tone: isNum(o.netUsd) ? (o.netUsd > 0 ? 'pos' : 'neg') : null };
  const liq = b.liquidity || {};
  return (
    <article className={cx('o-card', `o-card-${o.class}`)} aria-labelledby={`o-${o.id}`}>
      <header className="o-card-head">
        <ClassBadge cls={o.class} label={o.classLabel} />
        <span className="muted small">{KIND[o.kind]}</span>
        <span className="row-tight">{o.venues.map((v) => <VenueBadge key={v} venue={v} />)}</span>
        <UrgencyBadge time={t} />
        {o.live && !o.live.gone && <Badge tone="success" icon="radio" tip={`Re-priced from Polymarket’s live order book ${fmtAge(Math.max(0, now - o.live.at))} ago.`}>Live book</Badge>}
        {o.live && o.live.gone && <Badge tone="warning" icon="triangle-alert" tip="The live Polymarket book no longer supports this set. It drops off at the next check if it doesn’t come back.">Gone on live book</Badge>}
        <span className="muted small o-age">checked {fmtAge(Math.max(0, now - o.evaluatedAt))} ago</span>
      </header>
      <h3 className="o-card-title" id={`o-${o.id}`}><a href={diineHref.opportunity(o.id)}>{o.title}</a></h3>
      {b.what && <p className="o-what">{b.what}</p>}
      {b.why && <p className="o-why">{b.why}</p>}
      <dl className="o-kpis">
        <Kpi k={value ? 'Modeled edge' : 'Net after fees'} v={net.v} sub={net.sub} tone={net.tone} tip={value ? 'Fair value minus the ask and taker fee, per contract, from the calibration model. An expectation over many such bets, not a locked-in profit.' : 'Payout minus the cost of every leg and the venues’ taker fees, at the depth in the books when checked.'} />
        <Kpi k="Return" v={fmtPct(o.returnPct, value ? 1 : 2)} sub={isNum(o.annualizedPct) ? <>{fmtPct(o.annualizedPct, 1)} a year{o.beatsRiskFree === false ? <span className="o-flag"> · below bills</span> : null}</> : value ? 'of the cost, if the model is right' : null} />
        <Kpi k="Liquidity" v={isNum(liq.sets) && liq.sets > 0 ? `${fmtInt(Math.floor(liq.sets))} sets` : isNum(o.depthUsd) ? fmtUsd(o.depthUsd, { compact: true }) : DASH} sub={isNum(o.capitalUsd) ? `${fmtUsd(o.capitalUsd, { compact: true })} capital` : value ? 'within 1¢ of the ask' : null} />
        <Kpi k={o.kind === 'pair' ? 'Kalshi / Polymarket' : value ? 'Market / fair' : o.kind === 'basket' ? 'Outcome prices' : 'Probability'} v={probText(o)} sub={value ? <FairValue fair={value.fair} compact /> : o.kind === 'pair' && isNum(o.priceDiffPp) ? `${Math.abs(o.priceDiffPp).toFixed(1)} pp apart` : o.kind === 'basket' && b.marketProb && isNum(b.marketProb.sumBids) ? `Yes asks summed; bids ${fmtCentsAuto(b.marketProb.sumBids)}` : null} />
        <Kpi k="Seen for" v={t ? mins(t.persistedMinutes) : DASH} sub={t ? `${t.checks} ${t.checks === 1 ? 'check' : 'checks'}${isNum(t.typicalLifeMinutes) ? ` · similar lasted ${mins(t.typicalLifeMinutes)}` : ''}` : null} tip={t ? t.text : null} />
      </dl>
      <div className="o-card-foot">
        <details className="o-more">
          <summary>Confidence: <strong>{conf.label || DASH}</strong> · {passed} of {conf.checks.length} checks pass</summary>
          <ul className="o-checks">{conf.checks.map((c) => <li key={c.text} className={c.ok ? 'is-ok' : 'is-no'}><Icon n={c.ok ? 'circle-check' : 'circle-x'} size={14} /><span>{c.text}</span></li>)}</ul>
          <p className="muted small">{conf.basis}</p>
        </details>
        {b.steps && b.steps.length > 0 && (
          <details className="o-more">
            <summary>How to evaluate or execute ({b.steps.length} steps)</summary>
            <ol className="o-steps">{b.steps.map((x) => <li key={x}>{x}</li>)}</ol>
            <p className="muted small">Banthom never places orders. These are checks for a person to make.</p>
          </details>
        )}
        <div className="o-links">
          <Button size="sm" variant="secondary" href={diineHref.opportunity(o.id)} iconRight="arrow-right">Full analysis</Button>
          {o.markets.filter((m) => m.url).slice(0, o.kind === 'basket' ? 1 : 2).map((m) => <Button key={m.id} size="sm" variant="ghost" href={m.url} target="_blank" rel="noopener noreferrer" iconRight="external-link">{venueName(m.venue)}</Button>)}
        </div>
      </div>
    </article>
  );
}

function Arbitrage() {
  const [cls, setCls] = useState('all');
  const [venue, setVenue] = useState('all');
  const [qInput, setQInput] = useState('');
  const q = useDebounced(qInput, 250);
  const { data, error, loading, retry } = usePolled(DAPI.opportunities({ class: cls, venue, q }), 30000, { keep: true });
  useLive(['cycle', 'opportunity'], () => retry());
  const now = useRealNow();
  const rows = data ? data.rows : [];
  const cal = data && data.calibration;
  return (
    <>
      {RESEARCH_ON && <LadderArbs />}
      {RESEARCH_ON && <SportsArbs />}
      <Panel flush className="live-table-panel" title="Opportunities" level={2}
        sub={`Every figure is after the venues’ published taker fees, at the depth in the order books when checked. Confirmed arbitrage also has to earn more than Treasury bills${data ? ` (${data.riskFreePct}% a year)` : ''} over the time the capital is locked up.`}>
        <div className="live-toolbar">
          <div className="input-wrap live-search">
            <Icon n="search" size={16} />
            <input className="input" type="search" value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder="Search opportunities" aria-label="Search opportunities" />
          </div>
          <Segmented label="Classification" value={cls} onChange={setCls} options={CLASS_OPTS.map(([id, label]) => ({ id, label }))} />
          <Segmented label="Exchange" value={venue} onChange={setVenue} options={[{ id: 'all', label: 'Both' }, ...VENUE_KEYS.filter((k) => LIVE_VENUES[k].enabled).map((k) => ({ id: k, label: venueName(k) }))]} />
          <span className="muted small live-count" aria-live="polite">{data ? `${fmtInt(data.matched)} found${data.status.lastOpportunityAt ? ` · checked ${fmtAge(Math.max(0, now - data.status.lastOpportunityAt))} ago` : ''}` : ''}</span>
        </div>
        {!data && loading ? (
          <div className="live-skeleton" aria-busy="true">{[0, 1, 2, 3].map((i) => <Skeleton key={i} h={60} />)}</div>
        ) : !data && error ? (
          <EmptyState title="DIINE is unreachable." action={<Button variant="secondary" icon="refresh-cw" onClick={retry}>Try again</Button>}>{error.message}</EmptyState>
        ) : !rows.length ? (
          <EmptyState title={data.status.lastOpportunityAt ? 'Nothing found in the last check.' : 'The first check hasn’t run yet.'}>
            {data.status.lastOpportunityAt ? 'Most of the time prices on the two venues sit within fees of each other. DIINE checks again every scan cycle.' : 'Opportunities are checked after each scan.'}
          </EmptyState>
        ) : (
          <ul className="o-list">
            {rows.map((o) => <li key={o.id}><OpportunityCard o={o} now={now} /></li>)}
          </ul>
        )}
      </Panel>
      {cal && !Object.values(cal.value || {}).some(Boolean) && (
        <p className="muted small d-pad-x"><Icon n="sigma" size={14} /> Directional value opportunities are off: no venue’s calibration has yet passed both out-of-sample tests (better than the raw price, and profitable after costs). {fmtInt(cal.markets || 0)} resolved markets sampled so far. <a href={diineHref.model}>Details</a></p>
      )}
      {data && data.sportsExcluded && data.sportsExcluded.length > 0 && (
        <Banner tone="info" icon="trophy" title={`${data.sportsExcluded.length} sports ${data.sportsExcluded.length === 1 ? 'pair' : 'pairs'} left out.`}>
          {data.sportsExcluded[0].reason} Sports contracts are compared only by the sports engine (DIINE Lab, Sports): {data.sportsExcluded.slice(0, 3).map((m) => m.markets.map((x) => `${venueName(x.venue)} “${x.multi ? x.label : x.eventTitle}”`).join(' vs ')).join('; ')}{data.sportsExcluded.length > 3 ? '; …' : ''}.
        </Banner>
      )}
      {data && data.mismatched && data.mismatched.length > 0 && (
        <Banner tone="info" icon="git-compare" title={`${data.mismatched.length} suggested ${data.mismatched.length === 1 ? 'pair looks' : 'pairs look'} mismatched.`}>
          Their prices add up to about $1 while far apart, so the two contracts probably pay on opposite outcomes. They are left out of opportunities until a reviewer fixes them: {data.mismatched.slice(0, 3).map((m) => m.markets.map((x) => `${venueName(x.venue)} “${x.multi ? x.label : x.eventTitle}”`).join(' vs ')).join('; ')}{data.mismatched.length > 3 ? '; …' : ''}.
        </Banner>
      )}
      <Panel title="How opportunities are classified" level={2}>
        <dl className="d-classes">
          {Object.entries(CLASS_HELP).map(([k, v]) => (
            <div key={k}><dt><ClassBadge cls={k} label={data ? data.classes[k] : k} /></dt><dd>{v}</dd></div>
          ))}
        </dl>
        <p className="muted small">Nothing here is guaranteed. Orders can fail to fill at the prices shown, venues can settle similar-sounding questions differently, and moving money between Kalshi (US dollars) and Polymarket (USDC) takes time and can cost more than the edge. Polymarket’s international exchange doesn’t accept orders from the United States. Unusual trading activity is reported under Findings, never here. Banthom never places orders.</p>
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------- All analyzed markets
const CLS_OPTS = [['all', 'Any class'], ['suspicious', 'Suspicious activity'], ['public-info', 'Public information'], ['set-aside', 'Unusual but set aside'], ['ordinary', 'Ordinary trading'], ['resolved', 'Resolved or resolving'], ['insufficient', 'Too little data']];
const ANOM_OPTS = [[0, 'Any anomaly'], [25, 'Anomaly 25+'], [45, 'Anomaly 45+'], [70, 'Anomaly 70+']];
const DEFAULTS = { q: '', venue: 'all', category: 'all', cls: 'all', minAnomaly: 0, sort: 'priority', dir: 'desc' };

function Screener() {
  const [f, setF] = useStored('diine-markets-filters', DEFAULTS);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v && v.target ? v.target.value : v }));
  const [qInput, setQInput] = useState(f.q || '');
  const q = useDebounced(qInput, 250);
  useEffect(() => { if (q !== f.q) setF((x) => ({ ...x, q })); }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  const [limit, setLimit] = useState(100);
  const { data, error, loading, retry } = usePolled(DAPI.signals({ q, venue: f.venue, category: f.category, class: f.cls, minAnomaly: f.minAnomaly, sort: f.sort, dir: f.dir, limit }), 30000, { keep: true });
  const phone = useMedia('(max-width: 767px)');
  const now = useRealNow();
  const sort = { key: f.sort, dir: f.dir };
  const setSort = (s) => setF((x) => ({ ...x, sort: s.key, dir: s.dir }));
  const rows = data ? data.rows : [];
  const cats = (data && data.categories) || [];
  const active = f.q || f.venue !== 'all' || f.category !== 'all' || f.cls !== 'all' || Number(f.minAnomaly) > 0;
  const stale = loading && !!data;
  const sel = (id, label, value, onChange, opts) => (
    <>
      <label className="sr-only" htmlFor={id}>{label}</label>
      <select id={id} className="select live-cat" value={value} onChange={onChange}>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
    </>
  );
  return (
    <Panel flush className="live-table-panel d-screener" title="Analyzed markets" level={2}
      sub="Sorted by classification, then priority. The legacy column shows what the previous model (0.1) scored the same market, for comparison.">
      <div className="live-toolbar d-toolbar">
        <div className="input-wrap live-search">
          <Icon n="search" size={16} />
          <input className="input" type="search" value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder="Search markets, events, tickers" aria-label="Search analyzed markets" />
        </div>
        <Segmented label="Exchange" value={f.venue} onChange={set('venue')}
          options={[{ id: 'all', label: 'All' }, ...VENUE_KEYS.filter((k) => LIVE_VENUES[k].enabled).map((k) => ({ id: k, label: venueName(k) }))]} />
        <div className="d-filter-set">
          {sel('d-cls', 'Classification', f.cls, set('cls'), CLS_OPTS)}
          {sel('d-cat', 'Category', f.category, set('category'), [['all', 'All categories'], ...cats.map((c) => [c.label, `${c.label} (${c.n})`])])}
          {sel('d-anom', 'Minimum anomaly', f.minAnomaly, (e) => set('minAnomaly')(Number(e.target.value)), ANOM_OPTS)}
        </div>
        {active && <Button size="sm" variant="ghost" icon="x" onClick={() => { setQInput(''); setF(DEFAULTS); }}>Clear filters</Button>}
        <span className="muted small live-count" aria-live="polite">{data ? `${fmtInt(data.matched)} ${data.matched === 1 ? 'market' : 'markets'}${stale ? ' · updating…' : ''}` : ''}</span>
      </div>
      {error && data && <Banner tone="warning" icon="wifi-off" title="Couldn’t refresh." actions={<Button size="sm" variant="secondary" icon="refresh-cw" onClick={retry}>Retry</Button>}>Showing the last results. {error.message}</Banner>}
      {!data && loading ? (
        <div className="live-skeleton" aria-busy="true" aria-label="Loading markets">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} h={40} />)}</div>
      ) : !data && error ? (
        <EmptyState title="DIINE is unreachable." action={<Button variant="secondary" icon="refresh-cw" onClick={retry}>Try again</Button>}>{error.message}</EmptyState>
      ) : !rows.length ? (
        <EmptyState title={data.status.scannedMarkets ? 'No markets match these filters.' : 'No markets analyzed yet.'} action={active ? <Button variant="secondary" size="sm" onClick={() => { setQInput(''); setF(DEFAULTS); }}>Clear filters</Button> : null}>
          {data.status.scannedMarkets ? 'Try another class or category.' : 'DIINE’s first scan runs a few minutes after the server starts.'}
        </EmptyState>
      ) : phone ? (
        <ul className="d-cards">
          {rows.map((r) => (
            <li key={r.id}>
              <a href={diineHref.market(r.id)} className="d-card">
                <span className="d-card-top"><VenueBadge venue={r.venue} /><ActivityBadge cls={r.cls} label={r.classLabel} size="sm" />{r.cls === 'suspicious' && <span className="small">Priority <span className="num">{r.dims.priority}</span></span>}</span>
                <span className="d-card-title">{titleOf(r)}</span>
                <span className="d-card-sub">{r.headline}</span>
                <span className="d-card-meta"><span className="num">{fmtCentsAuto(r.mid)}</span><Delta value={r.ch24} /><span className="muted">anomaly {r.dims.anomaly}</span><span className="muted">{fmtAge(Math.max(0, now - (r.detectedAt || r.scannedAt)))} ago</span></span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <div className={cx('table-scroll', stale && 'is-stale')}>
          <table className="table d-table">
            <caption className="sr-only">Analyzed markets. Column headers sort the list.</caption>
            <thead>
              <tr>
                <SortHeader col="label" sort={sort} setSort={setSort}>Market</SortHeader>
                <th scope="col">Platform</th>
                <SortHeader col="priority" sort={sort} setSort={setSort} tip="Classification first, then priority (a ranking index, not a probability).">Class</SortHeader>
                <SortHeader col="anomaly" sort={sort} setSort={setSort} num tip={DIM_INFO.anomaly.tip}>Anomaly</SortHeader>
                <th scope="col" className="num">FP risk<InfoTip text={DIM_INFO.fpRisk.tip} label="False-positive risk" pos="bottom" /></th>
                <th scope="col" className="num">Confidence<InfoTip text={DIM_INFO.confidence.tip} label="Confidence" pos="bottom" /></th>
                <SortHeader col="mid" sort={sort} setSort={setSort} num tip="Yes midpoint in cents, read as a percentage chance.">Probability</SortHeader>
                <SortHeader col="usd24" sort={sort} setSort={setSort} num tip="Approximate dollars traded in 24 hours (Kalshi contracts × price; Polymarket USDC).">24H volume</SortHeader>
                <SortHeader col="legacy" sort={sort} setSort={setSort} num tip="The previous model’s 0–100 anomaly score for the same data. 40+ with a strong factor was listed as a signal.">Model 0.1</SortHeader>
                <SortHeader col="scannedAt" sort={sort} setSort={setSort} num>Analyzed</SortHeader>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const open = () => go(diineHref.market(r.id).slice(1));
                return (
                  <tr key={r.id} tabIndex={0} onClick={open} onKeyDown={(e) => { if (e.target === e.currentTarget) rowKeyNav(e, open); }} aria-label={`${titleOf(r)}, ${r.classLabel}`}>
                    <td className="d-mkt">
                      <span className="d-mkt-title">{r.multi ? r.label : r.eventTitle || r.label}</span>
                      <span className="d-mkt-sub">{r.multi ? `${r.eventTitle} · ` : ''}{r.headline}</span>
                    </td>
                    <td><VenueBadge venue={r.venue} /></td>
                    <td><ActivityBadge cls={r.cls} label={r.classLabel} size="sm" />{r.pattern === 'explained' || r.pattern === 'unconfirmed' ? <span className="d-mkt-sub">{r.patternLabel}</span> : null}</td>
                    <td className="num">{r.dims.anomaly}</td>
                    <td className="num">{isNum(r.dims.fpRisk) ? r.dims.fpRisk : DASH}</td>
                    <td className="num">{isNum(r.dims.confidence) ? `${r.dims.confidence} ${r.dims.grade ? r.dims.grade[0] : ''}` : DASH}</td>
                    <td className="num">{fmtCentsAuto(r.mid)}</td>
                    <td className="num">{fmtUsd(r.usd24, { compact: true })}</td>
                    <td className="num">{r.legacy ? <span className={cx(r.legacy.signal && 'd-legacy-sig')} data-tip={r.legacy.signal ? 'Model 0.1 listed this market as an unusual-activity signal' : null} tabIndex={r.legacy.signal ? 0 : undefined}>{r.legacy.score}{r.legacy.signal ? <span className="sr-only"> (listed as a signal)</span> : null}</span> : DASH}</td>
                    <td className="num">{fmtAge(Math.max(0, now - r.scannedAt))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data && data.matched > rows.length && (
        <div className="live-more">
          {limit < 500 ? <Button variant="secondary" size="sm" loading={stale} onClick={() => setLimit((n) => Math.min(500, n + 100))}>Show 100 more</Button> : <span className="muted small">Showing the first 500.</span>}
        </div>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------- Model and validation
const pctCI = (x, lo, hi) => (isNum(x) ? <>{fmtPct(x * 100, 0)}{isNum(lo) && isNum(hi) ? <span className="muted"> ({fmtPct(lo * 100, 0)}–{fmtPct(hi * 100, 0)})</span> : null}</> : <span className="muted">{DASH}</span>);
const numCI = (m, unit = '', d = 1) => (m && isNum(m.mean) ? <>{m.mean > 0 ? '+' : ''}{m.mean.toFixed(d)}{unit}{isNum(m.lo) && isNum(m.hi) ? <span className="muted"> ({m.lo.toFixed(d)} to {m.hi.toFixed(d)})</span> : null}</> : <span className="muted">{DASH}</span>);

function ModelView({ status }) {
  const { data: val, error, loading } = usePolled(DAPI.validation, 120000);
  const { data: bt } = usePolled(DAPI.backtest, 300000);
  if (!status) return <Panel><div className="live-skeleton">{[0, 1, 2].map((i) => <Skeleton key={i} h={40} />)}</div></Panel>;
  const P = status.config.policy || {};
  const lines = Object.entries(status.lines || {});
  const now = Date.now();
  return (
    <div className="grid">
      {RESEARCH_ON && <ResearchMethodology />}
      <Panel className="s-12" title="How a finding is made" level={2} sub={`Model ${status.model}. Every comparison is against the same market’s own history; the cut-offs below are policy, to be tuned as the validation record grows.`}>
        <ol className="d-steps">
          <li><strong>Screen every open market</strong> from the live snapshot, without fetching anything: markets with too little volume, no quote, stale data, halted trading or a resolution under way, and markets decided in price long ago are set aside. The rest are ranked by volume weighted by remaining uncertainty and by recent movement in log-odds.</li>
          <li><strong>Find repricings</strong> in seven days of hourly prices: windows of 1–24 hours whose log-odds move is large against the market’s own hourly volatility, above the level that scanning that many windows would produce by chance.</li>
          <li><strong>Examine positioning</strong> in the {P.focusHours || 24} hours <em>before</em> each recent repricing, and live positioning since the last one settled. Trading during and after a move is reaction and is never a lead; a market whose outcome is evident gets no live analysis at all.</li>
          <li><strong>Weigh the evidence</strong> (below). Position size is measured by potential payout and judged against the market’s earlier positions with a tail model corrected for how many positions there were. Size alone can’t make a finding.</li>
          <li><strong>Check ordinary explanations</strong> (below). Each one found raises a separate false-positive risk.</li>
          <li><strong>Classify:</strong> suspicious when the anomaly is {P.suspiciousAnomaly ?? 45}+ and the false-positive risk at most {Math.round((P.suspiciousFpMax ?? 0.5) * 100)}, with data reliability at least {Math.round((P.minReliability ?? 0.35) * 100)} and, after a repricing, positions clearly ahead of it. Unusual but explained or unconfirmed positioning is set aside with its reason; repricings with ordinary positioning and public signals are public information.</li>
        </ol>
      </Panel>
      <Panel className="s-6" title="Evidence of unusual positioning" level={2}>
        <ul className="d-linelist">{lines.filter(([, l]) => l.kind === 'evidence').map(([k, l]) => <li key={k}><strong>{l.label}.</strong> {l.help}</li>)}</ul>
      </Panel>
      <Panel className="s-6" title="Ordinary explanations checked" level={2}>
        <ul className="d-linelist">{lines.filter(([, l]) => l.kind === 'ordinary').map(([k, l]) => <li key={k}><strong>{l.label}.</strong> {l.help}</li>)}</ul>
      </Panel>
      <Panel className="s-12" title="Scores" level={2} sub="Six dimensions, each an index from 0 to 100 shown with the parts behind it on every market page. None is a probability.">
        <dl className="d-classes">
          {Object.entries(DIM_INFO).map(([k, d]) => <div key={k}><dt><strong>{d.label}</strong></dt><dd>{d.tip}</dd></div>)}
          <div><dt><strong>Priority</strong></dt><dd>The ranking of suspicious findings: anomaly × (1 − false-positive risk) × √reliability, scaled down by up to half for low market quality and for staleness.</dd></div>
        </dl>
      </Panel>
      <Panel className="s-12" title="Validation since launch" level={2}
        sub={val ? val.note : 'How findings turned out: later price moves toward the flagged side, how markets resolved, and how many flags came after the outcome was priced in.'}>
        {loading && !val ? <Skeleton h={160} /> : error && !val ? <p className="muted">{error.message}</p> : val && (
          <>
            <div className="table-scroll">
              <table className="table table-compact d-val">
                <caption className="sr-only">Validation of findings against a control sample and the previous model</caption>
                <thead>
                  <tr>
                    <th scope="col">Group</th><th scope="col" className="num">Count</th><th scope="col" className="num">Per day<InfoTip text="Shown once a full day has been observed." label="Per day" pos="bottom" /></th>
                    <th scope="col">Late<InfoTip text="Share flagged when the flagged side already cost 90¢ or more, i.e. after the outcome was largely priced in. 95% interval in brackets." label="Late" pos="bottom" /></th>
                    <th scope="col">Move after 24 h<InfoTip text="Mean change in the Yes price toward the flagged side 24 hours later, in percentage points (95% interval)." label="Move after 24 hours" pos="bottom" /></th>
                    <th scope="col">Flagged side won<InfoTip text="Share of resolved markets where the flagged side won (95% interval)." label="Flagged side won" pos="bottom" /></th>
                    <th scope="col">Edge over the price<InfoTip text="Mean gain per contract, in cents, from buying the flagged side at the price when flagged and holding to resolution, before fees. Zero means no information beyond the price." label="Edge over the price" pos="bottom" /></th>
                  </tr>
                </thead>
                <tbody>
                  <ValRow label={`Model ${val.model}: all findings`} s={val.current.all} perDay={val.current.perDay} />
                  {val.current.byPattern.map((b) => <ValRow key={b.pattern} label={`  ${status.patterns[b.pattern]}`} s={b} sub />)}
                  {val.current.byPriority.map((b) => <ValRow key={b.label} label={`  ${b.label}`} s={b} sub />)}
                  <ValRow label="Control: ordinary markets, following their largest position" s={val.current.control} control />
                  <ValRow label="Model 0.1 (previous) detections" s={val.legacy} perDay={val.legacy.perDay} control />
                </tbody>
              </table>
            </div>
            <p className="muted small">{fmtInt(val.findingsOnFile)} findings, {fmtInt(val.controlsOnFile)} control observations and {fmtInt(val.legacyOnFile)} model 0.1 detections on file (30 days). Small samples say little; the intervals show how little.</p>
          </>
        )}
      </Panel>
      <Panel className="s-12" title="Backtest on resolved markets" level={2}
        sub="Both models replayed over recently resolved Kalshi and Polymarket markets, every six hours through each market’s last five days, using only trades made before each checkpoint. Flags are counted once per episode.">
        {!bt ? <Skeleton h={120} /> : !bt.markets ? (
          <EmptyState compact title={bt.running ? 'The first backtest is running.' : 'No backtest results yet.'}>{bt.lastError ? `Last error: ${bt.lastError}` : 'It runs shortly after start-up and then once a day.'}</EmptyState>
        ) : (
          <>
            <div className="table-scroll">
              <table className="table table-compact d-val">
                <caption className="sr-only">Backtest results by model</caption>
                <thead>
                  <tr><th scope="col">Model</th><th scope="col" className="num">Flags</th><th scope="col" className="num">Per 100 market-days</th><th scope="col">Late</th><th scope="col">Move after 24 h</th><th scope="col">Flagged side won</th><th scope="col">Edge over the price</th><th scope="col">Net return<InfoTip text="Simulated return per dollar of buying the flagged side at the checkpoint price plus an assumed 1¢ half-spread and the venue’s taker fee, held to resolution (90% interval). The replay has no historical order books, so the spread is an assumption." label="Net return" pos="bottom" /></th></tr>
                </thead>
                <tbody>
                  <BtRow label={`Model ${status.model}`} s={bt.current} />
                  <BtRow label="Model 0.1 (previous)" s={bt.legacy} />
                  <BtRow label="Control: every ordinary checkpoint, following its largest position" s={bt.control} control />
                </tbody>
              </table>
            </div>
            <p className="muted small">{fmtInt(bt.markets)} resolved markets, {fmtInt(bt.checkpoints)} checkpoints ({fmtInt(bt.marketDays)} market-days); last run {bt.lastRunAt ? `${fmtAge(Math.max(0, now - bt.lastRunAt))} ago` : DASH}. The replay can’t see historical order books, wallet profiles as they stood then, or the other venue, so those checks are skipped; prices are rebuilt from trades. Control rows are checkpoints, not episodes, so their intervals are too narrow.</p>
            {bt.sample && bt.sample.length > 0 && (
              <details className="d-details">
                <summary>Markets in the backtest (latest {bt.sample.length})</summary>
                <div className="table-scroll">
                  <table className="table table-compact">
                    <caption className="sr-only">Resolved markets replayed</caption>
                    <thead><tr><th scope="col">Market</th><th scope="col">Venue</th><th scope="col">Resolved</th><th scope="col" className="num">Checkpoints</th><th scope="col" className="num">Model 0.1 flagged</th><th scope="col" className="num">Model {status.model} flagged</th></tr></thead>
                    <tbody>{bt.sample.map((m) => <tr key={m.id}><td>{m.eventTitle && m.eventTitle !== m.label ? `${m.eventTitle}: ${m.label}` : m.label}</td><td><VenueBadge venue={m.venue} /></td><td>{String(m.outcome).toUpperCase()}</td><td className="num">{m.checkpoints}</td><td className="num">{m.legacyFlags}</td><td className="num">{m.currentFlags}</td></tr>)}</tbody>
                  </table>
                </div>
              </details>
            )}
          </>
        )}
      </Panel>
      <CalibrationPanel />
      <HealthPanel />
      <Panel className="s-12" title="Data sources" level={2} sub="Every figure in DIINE comes from these public, keyless endpoints, called at a slow pace that stays well inside each venue’s published rate limits.">
        <div className="table-scroll">
          <table className="table table-compact">
            <caption className="sr-only">Data source health</caption>
            <thead><tr><th scope="col">Source</th><th scope="col" className="num">Calls</th><th scope="col" className="num">Failures</th><th scope="col">Last success</th><th scope="col">Last error</th></tr></thead>
            <tbody>
              {Object.entries(status.sources || {}).sort().map(([k, s]) => (
                <tr key={k}>
                  <td>{SOURCE_LABEL[k] || k}</td>
                  <td className="num">{fmtInt(s.ok + s.errors)}</td>
                  <td className="num">{fmtInt(s.errors)}</td>
                  <td>{s.lastOkAt ? `${fmtAge(now - s.lastOkAt)} ago` : DASH}</td>
                  <td className="muted">{s.lastError ? `${s.lastError.message} (${fmtTimeSec(s.lastError.at)})` : DASH}</td>
                </tr>
              ))}
              {!Object.keys(status.sources || {}).length && <tr><td colSpan={5} className="muted">No calls yet.</td></tr>}
            </tbody>
          </table>
        </div>
        <ul className="d-bullets">
          <li><strong>Kalshi</strong> public Trade API v2: markets (status, schedule, results), events, hourly candlesticks, order books and the public trade tape (no account identifiers).</li>
          <li><strong>Polymarket</strong> Gamma API (markets, resolution state, fee schedules), CLOB (order books) and Data API v2 (trade tape with public wallet addresses, price history, wallet activity, positions and profile statistics).</li>
          <li><strong>News timing</strong>: the GDELT DOC 2.0 API (free, keyless), searched with keywords from the market’s title for candidate findings and large repricings only, at one request every few seconds.</li>
          <li><strong>Live order books</strong>: Polymarket’s public market WebSocket, for the Polymarket legs of current opportunities. Kalshi’s WebSocket needs an API key and isn’t connected.</li>
          <li>Not connected: historical order-book snapshots, and account data behind Kalshi trades. Checks that would need them are shown as unavailable rather than estimated.</li>
        </ul>
      </Panel>
    </div>
  );
}
function ValRow({ label, s, perDay, sub, control }) {
  return (
    <tr className={cx(control && 'd-val-control', sub && 'd-val-sub')}>
      <th scope="row">{label}</th>
      <td className="num">{fmtInt(s.n)}</td>
      <td className="num">{isNum(perDay) ? perDay.toFixed(1) : DASH}</td>
      <td>{pctCI(s.late && s.late.share, s.late && s.late.lo, s.late && s.late.hi)}</td>
      <td>{numCI(s.h24, ' pp')}{s.h24 && s.h24.n ? <span className="muted"> · n={s.h24.n}</span> : null}</td>
      <td>{pctCI(s.resolved && s.resolved.agree, s.resolved && s.resolved.lo, s.resolved && s.resolved.hi)}{s.resolved && s.resolved.n ? <span className="muted"> · n={s.resolved.n}</span> : null}</td>
      <td>{numCI(s.edge, '¢')}</td>
    </tr>
  );
}
function BtRow({ label, s, control }) {
  return (
    <tr className={cx(control && 'd-val-control')}>
      <th scope="row">{label}</th>
      <td className="num">{fmtInt(s.n)}</td>
      <td className="num">{isNum(s.per100MarketDays) ? s.per100MarketDays.toFixed(1) : DASH}</td>
      <td>{pctCI(s.late, s.lateLo, s.lateHi)}</td>
      <td>{numCI(s.move24, ' pp')}</td>
      <td>{pctCI(s.agree, s.agreeLo, s.agreeHi)}</td>
      <td>{numCI(s.edge, '¢')}</td>
      <td>{s.netReturn && isNum(s.netReturn.mean) ? <>{(s.netReturn.mean * 100).toFixed(1)}%{isNum(s.netReturn.lo) ? <span className="muted"> ({(s.netReturn.lo * 100).toFixed(1)} to {(s.netReturn.hi * 100).toFixed(1)})</span> : null}</> : DASH}</td>
    </tr>
  );
}

// ---------------------------------------------------------------- Calibration
const VN2 = { kalshi: 'Kalshi', polymarket: 'Polymarket' };
const f4 = (x) => (isNum(x) ? x.toFixed(4) : DASH);
function Reliability({ bins, label }) {
  const S = 200;
  const P = 24;
  const sc = (v) => P + v * (S - 2 * P);
  const pts = (list, cls, shape) => (list || []).map((b) => {
    const r = Math.max(2.5, Math.min(9, Math.sqrt(b.weight) * 1.2));
    const cx0 = sc(b.predicted);
    const cy0 = S - sc(b.observed);
    return shape === 'sq' ? <rect key={`${cls}${b.lo}`} className={cls} x={cx0 - r} y={cy0 - r} width={2 * r} height={2 * r} /> : <circle key={`${cls}${b.lo}`} className={cls} cx={cx0} cy={cy0} r={r} />;
  });
  return (
    <svg viewBox={`0 0 ${S} ${S}`} className="d-rel" role="img" aria-label={label}>
      <rect x={P} y={P} width={S - 2 * P} height={S - 2 * P} className="d-rel-frame" />
      <line x1={sc(0)} y1={S - sc(0)} x2={sc(1)} y2={S - sc(1)} className="d-rel-diag" />
      {[0, 0.5, 1].map((v) => <text key={`x${v}`} x={sc(v)} y={S - 6} className="d-rel-tick" textAnchor="middle">{Math.round(v * 100)}</text>)}
      {[0, 0.5, 1].map((v) => <text key={`y${v}`} x={6} y={S - sc(v) + 3} className="d-rel-tick">{Math.round(v * 100)}</text>)}
      {pts(bins.market, 'd-rel-mkt', 'c')}
      {pts(bins.model, 'd-rel-mod', 'sq')}
    </svg>
  );
}
function CalVenue({ venue, r }) {
  const o = r.oos;
  const g = r.gate;
  const ret = r.returns;
  const ci = (x) => (isNum(x.lo) ? ` (90% ${f4(x.lo)} to ${f4(x.hi)})` : '');
  return (
    <section className="d-cal-venue" aria-labelledby={`cal-${venue}`}>
      <h3 className="d-h3" id={`cal-${venue}`}>{VN2[venue]}
        <Badge tone={g.fairValue ? 'success' : 'muted'} size="sm">{g.fairValue ? 'Fair probabilities on' : 'Fair probabilities off'}</Badge>
        <Badge tone={g.value ? 'success' : 'muted'} size="sm">{g.value ? 'Directional value on' : 'Directional value off'}</Badge>
      </h3>
      <p className="muted small">{fmtInt(r.samples)} samples from {fmtInt(r.markets)} resolved {r.markets === 1 ? 'market' : 'markets'} in {fmtInt(r.events)} {r.events === 1 ? 'event' : 'events'}.{o ? ` Out of sample: ${fmtInt(o.markets)} markets, ${fmtInt(o.events)} events; ${Math.round(o.baseRate * 100)}% resolved Yes.` : ''}</p>
      {o ? (
        <div className="d-cal-grid">
          <div className="table-scroll">
            <table className="table table-compact">
              <caption className="sr-only">{VN2[venue]} out-of-sample scores, lower is better</caption>
              <thead><tr><th scope="col">Score (lower is better)</th><th scope="col" className="num">Market price</th><th scope="col" className="num">Corrected</th><th scope="col">Difference</th></tr></thead>
              <tbody>
                <tr><th scope="row">Brier score</th><td className="num">{f4(o.brier.market)}</td><td className="num">{f4(o.brier.model)}</td><td className={cx(o.brier.hi < 0 && 'pos')}>{isNum(o.brier.diff) ? o.brier.diff.toFixed(4) : DASH}<span className="muted">{ci(o.brier)}</span></td></tr>
                <tr><th scope="row">Log loss</th><td className="num">{f4(o.logLoss.market)}</td><td className="num">{f4(o.logLoss.model)}</td><td className={cx(o.logLoss.hi < 0 && 'pos')}>{isNum(o.logLoss.diff) ? o.logLoss.diff.toFixed(4) : DASH}<span className="muted">{ci(o.logLoss)}</span></td></tr>
                <tr><th scope="row">Calibration error (ECE)</th><td className="num">{f4(o.ece.market)}</td><td className="num">{f4(o.ece.model)}</td><td className="muted">{DASH}</td></tr>
                <tr><th scope="row">Base rate only (Brier)</th><td className="num">{f4(o.brier.climatology)}</td><td colSpan={2} className="muted small">the same rate of Yes for every market, for scale</td></tr>
              </tbody>
            </table>
            {ret && <p className="small">Simulated bets out of sample: <span className="num">{fmtInt(ret.bets)}</span>{ret.bets ? <>, {Math.round(ret.hitRate * 100)}% won, mean net return <span className={cx('num', ret.lo > 0 ? 'pos' : ret.hi < 0 ? 'neg' : null)}>{(ret.meanReturn * 100).toFixed(1)}%</span> per dollar{isNum(ret.lo) ? ` (90% ${(ret.lo * 100).toFixed(1)}% to ${(ret.hi * 100).toFixed(1)}%)` : ''}.</> : '.'} <span className="muted">{ret.rule}</span></p>}
          </div>
          <figure className="d-cal-fig">
            <Reliability bins={o.bins} label={`Reliability diagram for ${VN2[venue]}: how often markets resolved Yes against the probability given, for the raw price and the corrected one.`} />
            <figcaption className="muted small"><span className="d-rel-key d-rel-mkt" /> market price <span className="d-rel-key d-rel-mod is-sq" /> corrected · predicted (across) against resolved Yes (up), %; on the diagonal is perfectly calibrated</figcaption>
          </figure>
        </div>
      ) : null}
      {!g.fairValue && g.reasons.length > 0 && <ul className="d-bullets d-bullets-muted">{g.reasons.map((x) => <li key={x}>{x}</li>)}</ul>}
      {g.fairValue && !g.value && g.valueReasons.length > 0 && <ul className="d-bullets d-bullets-muted">{g.valueReasons.map((x) => <li key={x}>{x}</li>)}</ul>}
    </section>
  );
}
function CalibrationPanel() {
  const { data, error, loading } = usePolled(DAPI.calibration, 300000, { keep: true });
  const venues = data ? Object.entries(data.venues || {}) : [];
  return (
    <Panel className="s-12" title="Calibration and fair probabilities" level={2}
      sub="Does a price mean what it says? Resolved markets are sampled 6, 24, 72 and 168 hours before close. A Bayesian logistic correction of the price (centred on “the price is right”) is tested in time order: each block of markets is predicted by a model fitted only on markets that closed at least a day earlier. Fair probabilities appear only for a venue where the correction beat the raw price out of sample with its interval clear of zero; directional value also needs simulated bets that made money after spreads and fees.">
      {loading && !data ? <Skeleton h={140} /> : error && !data ? <p className="muted">{error.message}</p> : !venues.length ? <p className="muted">No calibration yet.</p> : (
        <>
          {venues.map(([v, r]) => <CalVenue key={v} venue={v} r={r} />)}
          <p className="muted small">Last sampled {data.lastRunAt ? fmtDateTimeShort(data.lastRunAt) : 'not yet'}{data.running ? ' (running now)' : ''}. Samples are weighted so each market counts once and each event by the square root of its markets; intervals come from resampling whole events. {data.lastError ? `Last error: ${data.lastError}` : ''}</p>
        </>
      )}
    </Panel>
  );
}

function HealthPanel() {
  const { data } = usePolled(DAPI.health, 60000, { keep: true });
  if (!data) return null;
  const lb = data.liveBooks || {};
  const nw = data.news || {};
  const st = data.store || {};
  return (
    <Panel className="s-12" title="Live data and services" level={2} sub="The pieces that keep DIINE current, and how they’re doing right now.">
      <dl className="d-health">
        <div><dt>Live order books</dt><dd>{lb.enabled === false ? <span className="muted">{lb.reason || 'Off'}</span> : <>{lb.connected ? <Badge tone="success" size="sm" icon="radio">Connected</Badge> : <Badge tone="muted" size="sm">Not connected</Badge>} <span className="muted small">{fmtInt(lb.assets || 0)} Polymarket tokens · {fmtInt(lb.messages || 0)} messages · {fmtInt(lb.reconnects || 0)} reconnects</span></>}</dd></div>
        <div><dt>News timing</dt><dd>{nw.enabled ? <><Badge tone={nw.pausedUntil > Date.now() ? 'warning' : 'success'} size="sm">{nw.pausedUntil > Date.now() ? 'Paused after errors' : 'On'}</Badge> <span className="muted small">{fmtInt(nw.ok || 0)} lookups, {fmtInt(nw.errors || 0)} errors{nw.lastError ? ` · last: ${nw.lastError.message}` : ''}</span></> : <span className="muted">Off</span>}</dd></div>
        <div><dt>Store</dt><dd>{st.ok ? <><Badge tone="success" size="sm">SQLite</Badge> <span className="muted small">{fmtInt(st.samples || 0)} calibration samples{isNum(st.bytes) ? ` · ${st.bytes >= 1048576 ? `${(st.bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(st.bytes / 1024))} KB`}` : ''}</span></> : <span className="muted small">JSON files{st.reason ? ` (${st.reason})` : ''}</span>}</dd></div>
        <div><dt>Server</dt><dd><span className="muted small">Node {data.node} · {fmtInt(data.memory.rssMb)} MB in use · up {fmtAge(data.uptimeSeconds * 1000)} · {fmtInt(data.stream.clients)} live page connections</span></dd></div>
      </dl>
    </Panel>
  );
}
const SOURCE_LABEL = {
  'kalshi-trades': 'Kalshi trades', 'kalshi-history': 'Kalshi candlesticks', 'kalshi-book': 'Kalshi order books', 'kalshi-state': 'Kalshi market status', 'kalshi-results': 'Kalshi results',
  'polymarket-trades': 'Polymarket trades (Data API)', 'polymarket-history': 'Polymarket price history', 'polymarket-book': 'Polymarket order books (CLOB)', 'polymarket-wallets': 'Polymarket wallet profiles (Data API)', 'polymarket-state': 'Polymarket market status (Gamma)', 'polymarket-results': 'Polymarket results (Gamma)',
  'polymarket-wallet-record': 'Polymarket closed positions (Data API)', news: 'News coverage (GDELT DOC 2.0)',
};
