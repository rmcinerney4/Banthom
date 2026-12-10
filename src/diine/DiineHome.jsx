// DIINE home: status header and three views (anomaly screener, opportunity scanner, model and validation).
import React from 'react';
import { Icon, Button, Badge, Panel, EmptyState, Banner, PageHeader, Skeleton, Segmented, VenueBadge, Delta, InfoTip } from '../ui/core.jsx';
import { usePolled, useRealNow, LIVE_VENUES, VENUE_KEYS, venueName, marketHref } from '../data/live.js';
import { useStored, useMedia, go } from '../lib/hooks.js';
import { fmtAge, fmtInt, fmtCentsAuto, fmtDateTimeShort, fmtTimeSec, cx, isNum, DASH } from '../lib/format.js';
import { useTitle, SortHeader, rowKeyNav } from '../terminal/kit.jsx';
import {
  DAPI, diineHref, useDiineStatus, fmtUsd, fmtPct, fmtDays, ScoreBadge, ConfidenceBadge, TypeChips, ClassBadge, CLASS_HELP,
  StatusStrip, ResearchNote,
} from './common.jsx';

const { useState, useEffect, useMemo } = React;

const VIEWS = [
  { id: 'anomalies', label: 'Anomalies', icon: 'radar', href: diineHref.home },
  { id: 'opportunities', label: 'Opportunities', icon: 'scale', href: diineHref.opportunities },
  { id: 'model', label: 'Model & validation', icon: 'microscope', href: diineHref.model },
];

export function DiineHome({ view = 'anomalies' }) {
  useTitle(view === 'anomalies' ? 'DIINE · Anomalies' : view === 'opportunities' ? 'DIINE · Opportunities' : 'DIINE · Model');
  const { data: status, error } = useDiineStatus();
  return (
    <div className="page-stack diine">
      <PageHeader title="DIINE"
        sub="Prediction-market intelligence for Kalshi and Polymarket: unusual trading activity and pricing gaps, scored from public venue data with the evidence behind every number." />
      <StatusStrip status={status} error={error} />
      {status && status.monitoring === 'waiting for venue data' && (
        <Banner tone="info" icon="hourglass" title="Waiting for the first market snapshot.">DIINE starts scanning once Banthom has loaded every open market from both venues. This takes a few minutes after the server starts.</Banner>
      )}
      {status && status.monitoring === 'starting' && (
        <Banner tone="info" icon="hourglass" title="The first scan hasn’t finished yet.">Markets you open are analyzed on demand in the meantime.</Banner>
      )}
      {status && status.monitoring === 'delayed' && (
        <Banner tone="warning" icon="clock" title="Scanning is behind schedule.">The last cycle finished {status.lastScanAt ? fmtDateTimeShort(status.lastScanAt) : 'a while ago'}. Scores below may be out of date.</Banner>
      )}
      {status && status.saveError && <Banner tone="warning" title="Detection history isn’t being saved.">{status.saveError}</Banner>}
      <nav className="d-views" aria-label="DIINE views">
        {VIEWS.map((v) => (
          <a key={v.id} href={v.href} className={cx('d-view', view === v.id && 'is-active')} aria-current={view === v.id ? 'page' : undefined}>
            <Icon n={v.icon} size={16} />{v.label}
            {v.id === 'anomalies' && status ? <span className="d-view-n">{status.activeSignals}</span> : null}
            {v.id === 'opportunities' && status ? <span className="d-view-n">{(status.opportunities.executable || 0) + (status.opportunities.potential || 0) + (status.opportunities.statistical || 0)}</span> : null}
          </a>
        ))}
      </nav>
      {view === 'anomalies' && <Screener />}
      {view === 'opportunities' && <Opportunities />}
      {view === 'model' && <ModelView status={status} />}
      <ResearchNote />
    </div>
  );
}

// ---------------------------------------------------------------- Anomaly screener
const SCORE_OPTS = [[25, 'Score 25+ (elevated)'], [40, 'Score 40+ (signals)'], [60, 'Score 60+'], [80, 'Score 80+'], [0, 'Any score']];
const VOL_OPTS = [['', 'Any 24h volume'], ['1000', '24h volume $1K+'], ['10000', '$10K+'], ['100000', '$100K+'], ['1000000', '$1M+']];
const LIQ_OPTS = [['', 'Any liquidity'], ['500', 'Liquidity $500+'], ['5000', '$5K+'], ['50000', '$50K+']];
const TIME_OPTS = [['', 'Any time'], ['1', 'Last hour'], ['6', 'Last 6 hours'], ['24', 'Last 24 hours'], ['168', 'Last 7 days']];
const CONF_OPTS = [['all', 'Any confidence'], ['Low', 'Low or better'], ['Medium', 'Medium or better'], ['High', 'High only']];
const DEFAULTS = { q: '', venue: 'all', category: 'all', minScore: 25, minUsd: '', minLiq: '', hours: '', type: 'all', confidence: 'all', sort: 'score', dir: 'desc' };

function useDebounced(value, ms) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

function Screener() {
  const [f, setF] = useStored('diine-filters', DEFAULTS);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v && v.target ? v.target.value : v }));
  const [qInput, setQInput] = useState(f.q || '');
  const q = useDebounced(qInput, 250);
  useEffect(() => { if (q !== f.q) setF((x) => ({ ...x, q })); }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  const [limit, setLimit] = useState(100);
  const url = DAPI.signals({ ...f, q, limit });
  const { data, error, loading, retry } = usePolled(url, 30000, { keep: true });
  const phone = useMedia('(max-width: 767px)');
  const now = useRealNow();
  const sort = { key: f.sort, dir: f.dir };
  const setSort = (s) => setF((x) => ({ ...x, sort: s.key, dir: s.dir }));
  const rows = data ? data.rows : [];
  const cats = (data && data.categories) || [];
  const types = (data && [...new Set(data.types)]) || [];
  const changed = Object.entries(DEFAULTS).filter(([k, v]) => !['sort', 'dir', 'q', 'venue'].includes(k) && String(f[k]) !== String(v)).length;
  const active = changed > 0 || !!f.q || f.venue !== 'all';
  const [more, setMore] = useState(false);
  const showSelects = !phone || more;
  const stale = loading && !!data;
  const sel = (id, label, value, onChange, opts) => (
    <>
      <label className="sr-only" htmlFor={id}>{label}</label>
      <select id={id} className="select live-cat" value={value} onChange={onChange}>
        {opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </>
  );
  return (
    <Panel flush className="live-table-panel d-screener" title="Anomaly screener" level={2}
      sub="Markets ranked by DIINE Anomaly Score. Click a row for the evidence: trades, wallets, order book, price chart and alternative explanations.">
      <div className="live-toolbar d-toolbar">
        <div className="input-wrap live-search">
          <Icon n="search" size={16} />
          <input className="input" type="search" value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder="Search markets, events, tickers" aria-label="Search analyzed markets" />
        </div>
        <Segmented label="Exchange" value={f.venue} onChange={set('venue')}
          options={[{ id: 'all', label: 'All' }, ...VENUE_KEYS.filter((k) => LIVE_VENUES[k].enabled).map((k) => ({ id: k, label: venueName(k) }))]} />
        {phone && (
          <Button size="sm" variant="secondary" icon="sliders-horizontal" aria-expanded={more} aria-controls="d-filter-set" onClick={() => setMore((x) => !x)}>
            {more ? 'Hide filters' : `Filters${changed ? ` (${changed})` : ''}`}
          </Button>
        )}
        {showSelects && (
          <div id="d-filter-set" className="d-filter-set">
            {sel('d-cat', 'Category', f.category, set('category'), [['all', 'All categories'], ...cats.map((c) => [c.label, `${c.label} (${c.n})`])])}
            {sel('d-score', 'Minimum anomaly score', f.minScore, (e) => set('minScore')(Number(e.target.value)), SCORE_OPTS)}
            {sel('d-type', 'Signal type', f.type, set('type'), [['all', 'Any signal type'], ...types.map((t) => [t, t])])}
            {sel('d-conf', 'Confidence', f.confidence, set('confidence'), CONF_OPTS)}
            {sel('d-vol', 'Minimum 24h volume', f.minUsd, set('minUsd'), VOL_OPTS)}
            {sel('d-liq', 'Minimum liquidity near the best prices', f.minLiq, set('minLiq'), LIQ_OPTS)}
            {sel('d-time', 'Detected or analyzed within', f.hours, set('hours'), TIME_OPTS)}
          </div>
        )}
        {active && <Button size="sm" variant="ghost" icon="x" onClick={() => { setQInput(''); setF(DEFAULTS); }}>Clear filters</Button>}
        <span className="muted small live-count" aria-live="polite">{data ? `${fmtInt(data.matched)} ${data.matched === 1 ? 'market' : 'markets'}${stale ? ' · updating…' : ''}` : ''}</span>
      </div>
      {error && data && <Banner tone="warning" icon="wifi-off" title="Couldn’t refresh." actions={<Button size="sm" variant="secondary" icon="refresh-cw" onClick={retry}>Retry</Button>}>Showing the last results. {error.message}</Banner>}
      {!data && loading ? (
        <div className="live-skeleton" aria-busy="true" aria-label="Loading signals">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} h={40} />)}</div>
      ) : !data && error ? (
        <EmptyState title="DIINE is unreachable." action={<Button variant="secondary" icon="refresh-cw" onClick={retry}>Try again</Button>}>{error.message}</EmptyState>
      ) : !rows.length ? (
        data.status.scannedMarkets === 0 ? (
          <EmptyState title="No markets analyzed yet.">DIINE’s first scan runs a few minutes after the server starts. You can still open any market and choose “Analyze in DIINE”.</EmptyState>
        ) : (
          <EmptyState title="No markets match these filters." action={active ? <Button variant="secondary" size="sm" onClick={() => { setQInput(''); setF(DEFAULTS); }}>Clear filters</Button> : null}>
            {f.minScore >= 25 && !active ? `None of the ${fmtInt(data.status.scannedMarkets)} analyzed markets scores ${f.minScore} or more right now. That reflects the markets scanned so far, not every market.` : 'Try a lower score, a longer time window or another category.'}
          </EmptyState>
        )
      ) : phone ? (
        <ul className="d-cards">
          {rows.map((r) => (
            <li key={r.id}>
              <a href={diineHref.market(r.id)} className="d-card">
                <span className="d-card-top"><VenueBadge venue={r.venue} /><ScoreBadge score={r.score} /><ConfidenceBadge level={r.confidence} /></span>
                <span className="d-card-title">{r.multi ? <><span className="muted">{r.eventTitle} · </span>{r.label}</> : r.eventTitle || r.label}</span>
                <span className="d-card-meta"><span className="num">{fmtCentsAuto(r.mid)}</span><Delta value={r.ch24} /><span className="muted">{fmtUsd(r.usd24, { compact: true })} 24h</span><span className="muted">{fmtAge(Math.max(0, now - (r.detectedAt || r.scannedAt)))} ago</span></span>
                <TypeChips types={r.types} max={3} />
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <div className={cx('table-scroll', stale && 'is-stale')}>
          <table className="table d-table">
            <caption className="sr-only">Markets ranked by DIINE Anomaly Score. Column headers sort the list.</caption>
            <thead>
              <tr>
                <SortHeader col="label" sort={sort} setSort={setSort}>Market</SortHeader>
                <th scope="col">Platform</th>
                <SortHeader col="mid" sort={sort} setSort={setSort} num tip="Yes midpoint in cents, read as a percentage chance.">Probability</SortHeader>
                <SortHeader col="ch24" sort={sort} setSort={setSort} num>24H change</SortHeader>
                <SortHeader col="usd24" sort={sort} setSort={setSort} num tip="Approximate dollars traded in 24 hours (Kalshi contracts × price; Polymarket USDC).">24H volume</SortHeader>
                <SortHeader col="score" sort={sort} setSort={setSort} tip="0–100. A weighted blend of the factors with data, each measured against the market’s own recent history. 40+ with a strong factor is a signal.">Anomaly score</SortHeader>
                <th scope="col">Signal type</th>
                <th scope="col">Confidence<InfoTip text="How much of the model had data. Low confidence lowers trust in the score; it never lowers the score itself." label="Confidence" pos="bottom" /></th>
                <SortHeader col="detectedAt" sort={sort} setSort={setSort} num tip="When DIINE first flagged the market in this episode, or when it was last analyzed if it isn’t flagged.">Detected</SortHeader>
                <th scope="col"><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const open = () => go(diineHref.market(r.id).slice(1));
                return (
                  <tr key={r.id} tabIndex={0} onClick={open} onKeyDown={(e) => { if (e.target === e.currentTarget) rowKeyNav(e, open); }} aria-label={`${r.multi ? `${r.eventTitle}, ${r.label}` : r.eventTitle || r.label}, score ${r.score}`}>
                    <td className="d-mkt">
                      <span className="d-mkt-title">{r.multi ? r.label : r.eventTitle || r.label}</span>
                      {r.multi && <span className="d-mkt-sub">{r.eventTitle}</span>}
                    </td>
                    <td><VenueBadge venue={r.venue} /></td>
                    <td className="num">{fmtCentsAuto(r.mid)}</td>
                    <td className="num"><Delta value={r.ch24} /></td>
                    <td className="num">{fmtUsd(r.usd24, { compact: true })}</td>
                    <td><ScoreBadge score={r.score} /></td>
                    <td><TypeChips types={r.types} /></td>
                    <td><ConfidenceBadge level={r.confidence} /></td>
                    <td className="num"><span data-tip={r.detectedAt ? `Flagged ${fmtDateTimeShort(r.detectedAt)}` : `Analyzed ${fmtDateTimeShort(r.scannedAt)} (not flagged)`} data-tip-pos="left">{fmtAge(Math.max(0, now - (r.detectedAt || r.scannedAt)))}{r.detectedAt ? '' : '*'}</span></td>
                    <td className="cell-tight"><Button size="sm" variant="ghost" href={diineHref.market(r.id)} iconRight="arrow-right" onClick={(e) => e.stopPropagation()} aria-label={`Analyze ${r.multi ? `${r.eventTitle}: ${r.label}` : r.eventTitle || r.label}`}>Analyze</Button></td>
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
      {data && rows.length > 0 && !phone && <p className="muted small d-foot">* Not flagged: time since the market was last analyzed.</p>}
    </Panel>
  );
}

// ---------------------------------------------------------------- Opportunity scanner
const CLASS_OPTS = [['all', 'All'], ['executable', 'Executable'], ['potential', 'Potential'], ['statistical', 'Statistical'], ['signal', 'Signals']];
const KIND = { pair: 'Kalshi–Polymarket pair', basket: 'Outcome set', lag: 'Cross-venue lag', signal: 'Related signal' };

function Opportunities() {
  const [cls, setCls] = useState('all');
  const [venue, setVenue] = useState('all');
  const [qInput, setQInput] = useState('');
  const q = useDebounced(qInput, 250);
  const { data, error, loading, retry } = usePolled(DAPI.opportunities({ class: cls, venue, q }), 30000, { keep: true });
  const now = useRealNow();
  const phone = useMedia('(max-width: 767px)');
  const rows = data ? data.rows : [];
  return (
    <>
      <Panel flush className="live-table-panel" title="Opportunity scanner" level={2}
        sub="Price gaps between the same question on both venues, and outcome sets on one venue that cost less than they pay. Every figure is after the venues’ published taker fees, at the depth in the order books.">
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
          <div className="live-skeleton" aria-busy="true">{[0, 1, 2, 3].map((i) => <Skeleton key={i} h={44} />)}</div>
        ) : !data && error ? (
          <EmptyState title="DIINE is unreachable." action={<Button variant="secondary" icon="refresh-cw" onClick={retry}>Try again</Button>}>{error.message}</EmptyState>
        ) : !rows.length ? (
          <EmptyState title={data.status.lastOpportunityAt ? 'Nothing found in the last check.' : 'The first check hasn’t run yet.'}>
            {data.status.lastOpportunityAt ? 'Most of the time prices on the two venues sit within fees of each other. DIINE checks again every scan cycle.' : 'Opportunities are checked after each anomaly scan.'}
          </EmptyState>
        ) : phone ? (
          <ul className="d-cards">
            {rows.map((o) => (
              <li key={o.id}>
                <a href={diineHref.opportunity(o.id)} className="d-card">
                  <span className="d-card-top"><ClassBadge cls={o.class} label={o.classLabel} />{o.venues.map((v) => <VenueBadge key={v} venue={v} />)}</span>
                  <span className="d-card-title">{o.title}</span>
                  <span className="d-card-meta">
                    <span>{KIND[o.kind]}</span>
                    {isNum(o.netUsd) && <span className={o.netUsd > 0 ? 'pos' : 'neg'}>{fmtUsd(o.netUsd, { cents: true })} net</span>}
                    {isNum(o.capitalUsd) && <span className="muted">on {fmtUsd(o.capitalUsd)}</span>}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <div className="table-scroll">
            <table className="table d-table">
              <caption className="sr-only">Opportunities, most actionable first.</caption>
              <thead>
                <tr>
                  <th scope="col">Opportunity</th>
                  <th scope="col">Classification</th>
                  <th scope="col">Venues</th>
                  <th scope="col" className="num">Gap<InfoTip text="For pairs: Kalshi midpoint minus Polymarket midpoint, in percentage points. For outcome sets: how far the best prices across outcomes sit from $1." label="Gap" pos="bottom" /></th>
                  <th scope="col" className="num">Net after fees<InfoTip text="Payout minus cost minus modeled taker fees, for the number of sets the order books can fill before the edge runs out." label="Net after fees" pos="bottom" /></th>
                  <th scope="col" className="num">Capital</th>
                  <th scope="col" className="num">Return</th>
                  <th scope="col" className="num">Lockup</th>
                  <th scope="col">Confidence</th>
                  <th scope="col" className="num">Checked</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((o) => {
                  const open = () => go(diineHref.opportunity(o.id).slice(1));
                  return (
                    <tr key={o.id} tabIndex={0} onClick={open} onKeyDown={(e) => { if (e.target === e.currentTarget) rowKeyNav(e, open); }} aria-label={`${o.title}, ${o.classLabel}`}>
                      <td className="d-mkt"><span className="d-mkt-title">{o.title}</span><span className="d-mkt-sub">{KIND[o.kind]}{o.linkedSignal ? ' · linked to a DIINE signal' : ''}</span></td>
                      <td><ClassBadge cls={o.class} label={o.classLabel} /></td>
                      <td><span className="row-tight">{o.venues.map((v) => <VenueBadge key={v} venue={v} />)}</span></td>
                      <td className="num">{isNum(o.priceDiffPp) ? `${o.priceDiffPp > 0 ? '+' : o.priceDiffPp < 0 ? '−' : ''}${Math.abs(o.priceDiffPp).toFixed(1)} pp` : DASH}</td>
                      <td className={cx('num', isNum(o.netUsd) && (o.netUsd > 0 ? 'pos' : 'neg'))}>{fmtUsd(o.netUsd, { cents: true })}</td>
                      <td className="num">{fmtUsd(o.capitalUsd)}</td>
                      <td className="num">{fmtPct(o.returnPct, 2)}</td>
                      <td className="num">{fmtDays(o.lockupDays)}</td>
                      <td><ConfidenceBadge level={o.confidence} /></td>
                      <td className="num">{fmtAge(Math.max(0, now - o.evaluatedAt))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <Panel title="How opportunities are classified" level={2}>
        <dl className="d-classes">
          {Object.entries(CLASS_HELP).map(([k, v]) => (
            <div key={k}><dt><ClassBadge cls={k} label={data ? data.classes[k] : k} /></dt><dd>{v}</dd></div>
          ))}
        </dl>
        <p className="muted small">Nothing here is guaranteed. Orders can fail to fill at the prices shown, venues can settle similar-sounding questions differently, and moving money between Kalshi (US dollars) and Polymarket (USDC) takes time and can cost more than the edge. Polymarket’s international exchange doesn’t accept orders from the United States. Banthom never places orders.</p>
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------- Model and validation
function ModelView({ status }) {
  const { data: val, error, loading } = usePolled(DAPI.validation, 120000);
  if (!status) return <Panel><div className="live-skeleton">{[0, 1, 2].map((i) => <Skeleton key={i} h={40} />)}</div></Panel>;
  const factors = Object.entries(status.weights).map(([k, w]) => ({ k, w, ...(status.factors[k] || {}) })).sort((a, b) => b.w - a.w);
  const now = Date.now();
  const cell = (s) => (s && s.n ? <><span>{isNum(s.meanSignedMove) ? `${s.meanSignedMove > 0 ? '+' : ''}${s.meanSignedMove.toFixed(2)} pp` : DASH}</span><span className="muted"> · {fmtPct(s.hitRate * 100, 0)} · n={s.n}</span></> : <span className="muted">no data yet</span>);
  return (
    <div className="grid">
      <Panel className="s-7" title="How the DIINE Anomaly Score works" level={2} sub={`Model ${status.model}. Weights are initial settings and haven’t yet been validated against history; the forward check on the right is collecting the evidence to tune them.`}>
        <div className="table-scroll">
          <table className="table table-compact">
            <caption className="sr-only">Factors and weights</caption>
            <thead><tr><th scope="col">Factor</th><th scope="col">Signal type</th><th scope="col" className="num">Weight</th><th scope="col">Venues</th></tr></thead>
            <tbody>
              {factors.map((f) => (
                <tr key={f.k}>
                  <td>{f.label}</td>
                  <td>{f.type}</td>
                  <td className="num">{Math.round(f.w * 100)}%</td>
                  <td className="muted">{f.k === 'walletProfile' || f.k === 'walletConcentration' ? 'Polymarket' : 'Both'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="d-bullets">
          <li>Each factor gives a strength from 0 to 1, measured against the same market’s own history (robust statistics: median and median absolute deviation), plus a data-quality figure.</li>
          <li>The score is the weighted average of strengths over the factors that have data, scaled to 0–100. A factor without data is left out, never counted as zero.</li>
          <li>Confidence comes from how much weight had good data: High at 60% or more, Medium at 40%, Low at 20%, otherwise Insufficient and not scored as a signal.</li>
          <li>A market is a <strong>signal</strong> at {status.config.signalMin}+ with at least one factor at half strength or more, and <strong>elevated</strong> at {status.config.elevatedMin}–{status.config.signalMin - 1}.</li>
          <li>Kalshi’s public data has no account identifiers, so the two wallet factors apply only to Polymarket. Kalshi scores therefore rest on fewer factors.</li>
          <li>There is no news feed yet. “Pre-event” activity is measured against the scheduled close and against later price moves, not against announcements.</li>
        </ul>
      </Panel>
      <Panel className="s-5" title="Forward validation" level={2}
        sub="How flagged markets moved afterwards, in the direction of the flagged buying, against a random sample of unflagged markets. Mean move · share that moved 2 pp or more that way · count.">
        {loading && !val ? <Skeleton h={120} /> : error && !val ? <p className="muted">{error.message}</p> : (
          <>
            <div className="table-scroll">
              <table className="table table-compact d-val">
                <caption className="sr-only">Forward moves after detection by score band</caption>
                <thead><tr><th scope="col">Group</th><th scope="col">1 hour</th><th scope="col">6 hours</th><th scope="col">24 hours</th></tr></thead>
                <tbody>
                  {val.bands.map((b) => <tr key={b.label}><th scope="row">Score {b.label}</th><td>{cell(b.h1)}</td><td>{cell(b.h6)}</td><td>{cell(b.h24)}</td></tr>)}
                  <tr><th scope="row">All signals</th><td>{cell(val.all.h1)}</td><td>{cell(val.all.h6)}</td><td>{cell(val.all.h24)}</td></tr>
                  <tr className="d-val-control"><th scope="row">Control sample</th><td>{cell(val.control.h1)}</td><td>{cell(val.control.h6)}</td><td>{cell(val.control.h24)}</td></tr>
                </tbody>
              </table>
            </div>
            <p className="muted small">{fmtInt(val.detections)} detections and {fmtInt(val.controls)} control observations since {fmtDateTimeShort(val.since)}. Small samples say little; treat early figures as anecdotes.</p>
          </>
        )}
      </Panel>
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
          <li><strong>Kalshi</strong> public Trade API v2: markets, events, hourly candlesticks, order books and the public trade tape (no account identifiers).</li>
          <li><strong>Polymarket</strong> Gamma API (markets, fee schedules), CLOB (order books) and Data API v2 (trade tape with public wallet addresses, price history, wallet activity, positions and profile statistics).</li>
          <li>Not connected yet: a news or announcement feed, historical order-book snapshots, and venue-side account data. Analytics that would need them are shown as unavailable rather than estimated.</li>
        </ul>
      </Panel>
    </div>
  );
}
const SOURCE_LABEL = {
  'kalshi-trades': 'Kalshi trades', 'kalshi-history': 'Kalshi candlesticks', 'kalshi-book': 'Kalshi order books',
  'polymarket-trades': 'Polymarket trades (Data API)', 'polymarket-history': 'Polymarket price history', 'polymarket-book': 'Polymarket order books (CLOB)', 'polymarket-wallets': 'Polymarket wallet profiles (Data API)',
};

export function DiineOff() {
  useTitle('DIINE');
  return (
    <div className="page-stack">
      <PageHeader title="DIINE" crumbs={[{ label: 'DIINE' }]} />
      <EmptyState title="DIINE isn’t running on this server." action={<Button variant="secondary" href="#app-dashboard">Back to overview</Button>}>
        DIINE needs the Banthom server with live venue data and DIINE_ENABLED left on. This copy runs without it.
      </EmptyState>
    </div>
  );
}
