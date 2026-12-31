// DIINE research views: Top and Developing opportunities, news intelligence, watchlist, performance, the
// research half of the methodology page, and the full research page of one recommendation.
// Everything here reads /api/diine/research*; nothing is computed in the browser except formatting.
import React from 'react';
import { Icon, Button, Badge, Panel, EmptyState, PageHeader, Skeleton, InfoTip, VenueBadge, Banner, Segmented } from '../ui/core.jsx';
import { usePolled, useRealNow } from '../data/live.js';
import { fmtAge, fmtInt, fmtCentsAuto, fmtDateTimeShort, cx, isNum, DASH } from '../lib/format.js';
import { DAPI, diineHref, fmtUsd, fmtDays, useDiineTitle, useLive } from './common.jsx';
import { LAB_ON, FeedbackPanel, labHref } from './labkit.jsx';

const { useState, useEffect } = React;

// ---------------------------------------------------------------- Formatting
const pct = (p, d = 1) => (isNum(p) ? `${(p * 100).toFixed(d)}%` : DASH);
const signed = (x, d = 1, unit = '') => (isNum(x) ? `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(d)}${unit}` : DASH);
const retPct = (x, d = 1) => (isNum(x) ? signed(x * 100, d, '%') : DASH);
const sideP = (r, p) => (r.market && r.action === 'BUY NO' ? 1 - p : p);
const sideMid = (r) => (r.action === 'BUY NO' ? 100 - r.market.mid : r.market.mid);
const ago = (now, t) => (isNum(t) ? `${fmtAge(Math.max(0, now - t))} ago` : DASH);
const untilText = (h) => (!isNum(h) ? DASH : h < 0 ? 'closed' : fmtDays(h / 24));

const GATE_LABEL = {
  edge: 'Edge of 5+ points', ev: 'Expected return of 8%+ after costs', independent: 'Two independent signals', liquidity: 'Enough depth',
  spread: 'Tight spread', fresh: 'Fresh data', resolution: 'Clear resolution rules', active: 'Open and uncertain', data: 'Data quality',
  validated: 'A validated model', execution: 'Execution confirmed',
};
const STATUS = {
  validated: ['success', 'Validated'], structural: ['info', 'Structural'], experimental: ['warning', 'Experimental'],
  'no-skill': ['muted', 'No skill shown'], suspended: ['danger', 'Suspended'], 'validated (Polymarket)': ['success', 'Validated (Polymarket)'],
};
export function StatusChip({ status }) {
  const [tone, label] = STATUS[status] || ['muted', status || 'Unknown'];
  return <Badge tone={tone} size="sm">{label}</Badge>;
}
const VERDICT = { pass: ['circle-check', 'is-ok', 'Pass'], concern: ['circle-alert', 'is-warn', 'Concern'], fail: ['circle-x', 'is-no', 'Fail'], unknown: ['circle-help', 'is-warn', 'Unknown'] };
const TIER = { 1: ['success', 'Official'], 2: ['info', 'Major outlet'], 3: ['muted', 'Other'] };
const REACTION = { priced: ['muted', 'Priced in'], partly: ['warning', 'Partly priced'], 'not yet': ['success', 'Not yet priced'], moved: ['info', 'Moved'], 'little change': ['muted', 'Little change'] };

// ---------------------------------------------------------------- Watchlist (this browser only)
const WL_KEY = 'diine-watchlist';
const wl = { items: (() => { try { const v = JSON.parse(window.localStorage.getItem(WL_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } })(), subs: new Set() };
function wlWrite(items) {
  wl.items = items;
  try { window.localStorage.setItem(WL_KEY, JSON.stringify(items)); } catch { /* storage unavailable: kept for this visit */ }
  for (const f of wl.subs) f(items);
}
export function useWatchlist() {
  const [items, set] = useState(wl.items);
  useEffect(() => { wl.subs.add(set); return () => { wl.subs.delete(set); }; }, []);
  return {
    items,
    has: (id) => items.some((x) => x.id === id),
    toggle: (item) => wlWrite(wl.items.some((x) => x.id === item.id) ? wl.items.filter((x) => x.id !== item.id) : [...wl.items, { ...item, at: Date.now() }]),
    remove: (id) => wlWrite(wl.items.filter((x) => x.id !== id)),
  };
}
function WatchButton({ item, size = 'sm' }) {
  const w = useWatchlist();
  const on = w.has(item.id);
  return <Button size={size} variant="ghost" icon="bookmark" aria-pressed={on} onClick={() => w.toggle(item)}>{on ? 'On watchlist' : 'Add to watchlist'}</Button>;
}

// ---------------------------------------------------------------- Cards
function Kpi({ k, v, sub, tone, tip }) {
  return (
    <div className="rc-kpi">
      <dt>{k}{tip && <InfoTip text={tip} label={k} />}</dt>
      <dd><span className={cx('num rc-kpi-v', tone)}>{v}</span>{sub && <span className="rc-kpi-sub">{sub}</span>}</dd>
    </div>
  );
}
function RecKpis({ r }) {
  const top = r.tier === 'top';
  const prob = r.probability;
  const expQ = r.experimental && r.experimental.q;
  const edge = top || prob ? r.edge : r.edgeExperimental;
  const ev = top || prob ? (r.ev ? r.ev.perDollar : null) : r.edgeExperimental && r.edgeExperimental.perDollar;
  const exp = !(top || prob);
  return (
    <dl className="rc-kpis">
      <Kpi k={`Market price · ${r.sideLabel}`} v={fmtCentsAuto(sideMid(r))} sub={isNum(r.price.allIn) ? `${fmtCentsAuto(r.price.allIn)} all-in for a $500 order` : 'no executable price'} tip="The midpoint for the recommended side, and what a $500 order would pay per contract on the live book including the taker fee." />
      <Kpi k={`DIINE probability · ${r.sideLabel}`} v={prob ? pct(sideP(r, prob.p)) : 'At market'} tone={prob ? null : 'muted'}
        sub={prob ? `90% ${pct(sideP(r, r.action === 'BUY NO' ? prob.hi : prob.lo), 0)}–${pct(sideP(r, r.action === 'BUY NO' ? prob.lo : prob.hi), 0)} · ${r.modelConfidence && r.modelConfidence.level === 'structural' ? 'from an official figure' : 'validated engines'}` : isNum(expQ) ? `experimental estimate ${pct(sideP(r, expQ))}, not validated` : 'no validated engine'}
        tip="DIINE moves the market price only by models that beat it out of sample, by the weight they earned. An experimental estimate is shown, never used." />
      <Kpi k="Edge after costs" v={edge ? signed(edge.cents, 1, ' pts') : DASH} tone={edge && edge.cents > 0 ? 'pos' : edge ? 'neg' : null} sub={edge ? `lower bound ${signed(edge.lo, 1)}${exp ? ' · experimental' : ''}` : null} tip="Probability of the side in percentage points minus its all-in price." />
      <Kpi k="Expected return" v={retPct(ev)} tone={isNum(ev) && ev > 0 ? 'pos' : null} sub={exp ? 'experimental, after costs' : r.ev ? `after fees · ${retPct(r.ev.grossPerDollar)} before` : null} tip="Per dollar staked at the executable price, held to resolution, if the probability is right." />
      <Kpi k="Liquidity" v={isNum(r.liquidity.depth2cUsd) ? fmtUsd(r.liquidity.depth2cUsd, { compact: true }) : DASH} sub={`within 2¢ · spread ${isNum(r.liquidity.spread) ? `${r.liquidity.spread}¢` : DASH} · grade ${r.liquidity.grade || DASH}`} />
      <Kpi k="Resolves in" v={untilText(r.hoursToClose)} sub={r.market.closes ? fmtDateTimeShort(r.market.closes) : null} />
    </dl>
  );
}
function actionText(r) { return r.tier === 'top' ? `${r.action} · ${r.conviction} CONVICTION` : `${r.action} · DEVELOPING`; }
function sourcesOf(r) { return (r.sources || []).filter((s) => s.url); }

export function RecCard({ r, now }) {
  const top = r.tier === 'top';
  const [fb, setFb] = useState(false);
  const srcs = sourcesOf(r);
  return (
    <article className={cx('rc', top ? 'rc-top' : 'rc-dev')} aria-labelledby={`rc-${r.id}`}>
      <header className="rc-head">
        <span className="rc-kicker">{(r.category || 'Market').toUpperCase()} — {(r.originLabel || '').toUpperCase()}</span>
        <span className={cx('rc-action', r.action === 'BUY NO' ? 'is-no' : 'is-yes', !top && 'is-dev')}>{actionText(r)}</span>
      </header>
      <h3 className="rc-title" id={`rc-${r.id}`}><a href={diineHref.rec(r.id)}>{r.title}</a> <VenueBadge venue={r.market.venue} /></h3>
      <RecKpis r={r} />
      <div className="rc-body">
        <section><h4 className="rc-h">Thesis</h4><p>{r.thesis || DASH}</p></section>
        <section>
          <h4 className="rc-h">Supporting evidence</h4>
          {r.supporting && r.supporting.length ? <ul className="rc-list">{r.supporting.slice(0, 4).map((x, i) => <li key={i}><strong>{x.familyLabel || x.family}:</strong> {x.text} <StatusChip status={x.status} /></li>)}</ul> : <p className="muted">None beyond the estimate itself.</p>}
        </section>
        <section><h4 className="rc-h">Counterargument</h4><p>{r.counterargument}</p></section>
        <section>
          <h4 className="rc-h">Invalidation</h4>
          <ul className="rc-list">{(r.invalidation || []).slice(0, 3).map((x) => <li key={x}>{x}</li>)}</ul>
        </section>
        {!top && r.failedGates && r.failedGates.length > 0 && (
          <section className="rc-needs">
            <h4 className="rc-h">Still needs</h4>
            <ul className="rc-chips">{r.failedGates.map((g) => <li key={g}><Icon n="circle-x" size={14} />{GATE_LABEL[g] || g}</li>)}</ul>
          </section>
        )}
      </div>
      <footer className="rc-foot">
        <p className="rc-meta muted small">
          <span>Gates {r.gatesPassed}/{r.gatesTotal}</span>
          {r.concerns && r.concerns.length > 0 && <span>{r.concerns.length} {r.concerns.length === 1 ? 'concern' : 'concerns'} raised in review</span>}
          <span>Re-evaluated {ago(now, r.lastEvaluatedAt)}</span>
          {r.publishedAt && <span>First published {fmtDateTimeShort(r.publishedAt)}</span>}
          <span>Model {r.modelVersion}</span>
        </p>
        <div className="rc-actions">
          <Button size="sm" variant="secondary" href={diineHref.rec(r.id)} iconRight="arrow-right">View full research</Button>
          {srcs.length > 0 && (
            <details className="rc-sources">
              <summary className="btn btn-ghost btn-sm">View sources ({srcs.length})</summary>
              <ul className="rc-srclist">{srcs.map((s) => <li key={s.url + s.label}><a href={s.url} target="_blank" rel="noopener noreferrer nofollow">{s.label}</a>{isNum(s.at) && <span className="muted small"> · {fmtDateTimeShort(s.at)}</span>}</li>)}</ul>
            </details>
          )}
          {r.market.url && <Button size="sm" variant="ghost" href={r.market.url} target="_blank" rel="noopener noreferrer" iconRight="external-link">Open market</Button>}
          <WatchButton item={{ id: r.id, kind: 'rec', title: r.title }} />
          {LAB_ON && <Button size="sm" variant="ghost" icon="message-square" aria-expanded={fb} onClick={() => setFb(!fb)}>Feedback</Button>}
        </div>
        {LAB_ON && fb && <FeedbackPanel compact targetType={r.decisionId ? 'decision' : 'recommendation'} targetId={r.decisionId || r.id} title={r.title} />}
      </footer>
    </article>
  );
}

function CycleStrip({ data, now }) {
  const st = data && data.status;
  return (
    <div className="d-strip" role="status">
      <dl className="d-strip-stats">
        <div className="d-strip-stat"><dt>Top opportunities</dt><dd>{data ? fmtInt(data.top.length) : DASH}</dd></div>
        <div className="d-strip-stat"><dt>Developing</dt><dd>{data ? fmtInt(data.developing.length) : DASH}</dd></div>
        <div className="d-strip-stat"><dt>Markets with estimates</dt><dd>{data ? fmtInt(data.counts.examined) : DASH}</dd></div>
        <div className="d-strip-stat"><dt>Reviewed in depth</dt><dd>{data ? fmtInt(data.counts.reviewed) : DASH}</dd></div>
        <div className="d-strip-stat"><dt>Last run</dt><dd>{st && st.lastRunAt ? ago(now, st.lastRunAt) : DASH}</dd></div>
      </dl>
      <span className="muted small">{st ? (st.running ? 'Research cycle running now' : st.nextRunAt ? `Next run in ${fmtAge(Math.max(0, st.nextRunAt - now))}` : 'Starting') : ''} · engine {st ? st.version : DASH}</span>
    </div>
  );
}

function NoRecommendation({ n, data }) {
  return (
    <section className="rc-none" aria-labelledby="rc-none-h">
      <Icon n="shield-check" size={28} />
      <div>
        <h2 id="rc-none-h" className="rc-none-title">No recommendation</h2>
        <p>{n.text}</p>
        <p className="muted small">This is a normal result. DIINE would rather show nothing than lower its standards; the gates are listed on the <a href={diineHref.model}>methodology page</a>.{data.developing.length ? <> {data.developing.length} {data.developing.length === 1 ? 'candidate is' : 'candidates are'} <a href={diineHref.developing}>developing</a>.</> : null}</p>
      </div>
    </section>
  );
}

function Rejected({ rows }) {
  if (!rows || !rows.length) return null;
  return (
    <details className="rc-rejected">
      <summary>Rejected in the last cycle ({rows.length})</summary>
      <ul>{rows.map((r) => <li key={r.id}><strong>{r.action}</strong> {LAB_ON && r.decisionId ? <a href={labHref.decision(r.decisionId)}>{r.title}</a> : r.title} <span className="muted small">({r.origin})</span><ul className="muted small">{r.why.slice(0, 3).map((w) => <li key={w}>{w}</li>)}</ul></li>)}</ul>
      {LAB_ON && <p className="muted small">Rejected candidates stay on the record and are graded when their markets resolve: see <a href={labHref.lab('weaknesses')}>missed opportunities</a>.</p>}
    </details>
  );
}

// ---------------------------------------------------------------- Views
const HEAD = {
  top: ['Top opportunities', 'Recommendations that passed every qualification gate and DIINE’s own adversarial review. Few by design; often none.'],
  developing: ['Developing opportunities', 'Candidates with an edge after costs that still miss a gate, most often because the model behind them hasn’t been validated yet or nothing independent confirms them. Watch, don’t act.'],
  news: ['News intelligence', 'Official releases and news DIINE has read, deduplicated and tiered by source, with the markets each one bears on and whether those markets have already moved.'],
  watchlist: ['Watchlist', 'Recommendations and markets you’re following, kept in this browser only.'],
  performance: ['Performance', 'Every recommendation DIINE has published, followed up and graded against the market price. Losers stay on the record.'],
};

export function DiineResearch({ view }) {
  useDiineTitle(HEAD[view][0]);
  return (
    <div className="page-stack diine">
      <PageHeader title={HEAD[view][0]} sub={HEAD[view][1]} />
      {view === 'top' && <TopView />}
      {view === 'developing' && <DevelopingView />}
      {view === 'news' && <NewsView />}
      {view === 'watchlist' && <WatchlistView />}
      {view === 'performance' && <PerformanceView />}
    </div>
  );
}

function useResearch() {
  const q = usePolled(DAPI.research, 60000, { keep: true });
  useLive(['cycle'], () => q.retry());
  return q;
}
function Loading({ h = 220, n = 2 }) { return <div className="live-skeleton" aria-busy="true" aria-label="Loading">{Array.from({ length: n }, (_, i) => <Skeleton key={i} h={h} />)}</div>; }
function Unreachable({ error, retry }) { return <EmptyState title="DIINE’s research engine is unreachable." action={<Button variant="secondary" icon="refresh-cw" onClick={retry}>Try again</Button>}>{error.message}</EmptyState>; }

function TopView() {
  const { data, error, loading, retry } = useResearch();
  const now = useRealNow();
  if (!data && loading) return <Loading />;
  if (!data && error) return <Unreachable error={error} retry={retry} />;
  return (
    <>
      <CycleStrip data={data} now={now} />
      {data.top.length ? <ol className="rc-grid">{data.top.map((r) => <li key={r.id}><RecCard r={r} now={now} /></li>)}</ol> : <NoRecommendation n={data.noRecommendation} data={data} />}
      <Rejected rows={data.rejected} />
    </>
  );
}

function DevelopingView() {
  const { data, error, loading, retry } = useResearch();
  const now = useRealNow();
  if (!data && loading) return <Loading />;
  if (!data && error) return <Unreachable error={error} retry={retry} />;
  return (
    <>
      <CycleStrip data={data} now={now} />
      <Banner tone="info" icon="hourglass" title="Not recommendations.">Each candidate below fails at least one gate. Where the only support is an experimental model, its estimate is shown but DIINE’s probability stays at the market price. They’re on the ledger all the same, so the record shows how they turn out.</Banner>
      {data.developing.length ? <ol className="rc-grid">{data.developing.map((r) => <li key={r.id}><RecCard r={r} now={now} /></li>)}</ol> : <EmptyState title="Nothing developing right now.">DIINE reviewed {fmtInt(data.counts.reviewed)} candidates in the last cycle.</EmptyState>}
    </>
  );
}

function NewsView() {
  const { data, error, loading, retry } = usePolled(DAPI.researchNews, 60000, { keep: true });
  const now = useRealNow();
  const [tier, setTier] = useState(3);
  if (!data && loading) return <Loading h={80} n={4} />;
  if (!data && error) return <Unreachable error={error} retry={retry} />;
  const stories = data.stories.filter((s) => s.tier <= tier);
  return (
    <div className="grid">
      <Panel className="s-8" title="Stories" level={2} sub="Each story is the earliest report of a development; later reports of the same headline are counted, not repeated. Times are the original publication times.">
        <div className="d-toolbar-row">
          <Segmented label="Source tier" value={String(tier)} onChange={(v) => setTier(Number(v))} options={[{ id: '1', label: 'Official only' }, { id: '2', label: 'Official and major' }, { id: '3', label: 'All sources' }]} />
          <span className="muted small">{fmtInt(stories.length)} in the last 72 hours</span>
        </div>
        {!stories.length ? <EmptyState compact title="No stories in this window." /> : (
          <ol className="nw-list">
            {stories.map((s) => (
              <li key={s.id} className="nw-item">
                <div className="nw-meta">
                  <Badge tone={TIER[s.tier][0]} size="sm">{TIER[s.tier][1]}</Badge>
                  <span className="nw-src">{s.source}</span>
                  <span className="num muted small" title={`First seen by DIINE ${fmtDateTimeShort(s.firstSeenAt)}`}>{fmtDateTimeShort(s.originalAt)}</span>
                  <Badge tone={s.freshness === 'new' ? 'success' : s.freshness === 'recycled' ? 'muted' : 'neutral'} size="sm">{s.freshness === 'new' ? 'New' : s.freshness === 'recycled' ? 'Recycled' : 'Recent'}</Badge>
                  {s.repeats > 1 && <span className="muted small">{s.repeats} reports from {s.sources} {s.sources === 1 ? 'outlet' : 'outlets'}</span>}
                </div>
                <a className="nw-title" href={s.url} target="_blank" rel="noopener noreferrer nofollow">{s.title}</a>
                {s.fact && <p className="nw-fact"><Icon n="landmark" size={14} /> {s.fact.text}{s.fact.sentence ? <span className="muted"> — “{s.fact.sentence}”</span> : null}</p>}
                {s.links.length > 0 && (
                  <ul className="nw-links">
                    {s.links.slice(0, 6).map((l) => (
                      <li key={l.marketId}>
                        <a href={diineHref.market(l.marketId)}>{l.eventTitle && l.eventTitle !== l.label ? `${l.eventTitle}: ${l.label}` : l.label}</a>
                        {l.implied && <span className="muted small"> · implies {l.implied === 'yes' ? 'Yes' : 'No'}</span>}
                        {l.reaction && l.reaction.known && <> <Badge tone={(REACTION[l.reaction.verdict] || ['muted'])[0]} size="sm">{(REACTION[l.reaction.verdict] || [null, l.reaction.verdict])[1]}</Badge> <span className="num small">{fmtCentsAuto(l.reaction.before)} → {fmtCentsAuto(l.reaction.now)}</span></>}
                        <span className="muted small"> · {l.how === 'official fact' ? 'matched by wording' : `matched by keywords${l.terms ? ` (${l.terms.join(', ')})` : ''}`}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        )}
      </Panel>
      <div className="s-4 stack">
        <Panel title="Official facts" level={2} sub="Read from the primary source; used only where a market’s wording names the same measure, period and threshold.">
          {!data.facts.length ? <p className="muted small">None in the last 60 days.</p> : <ul className="nw-facts">{data.facts.map((f) => <li key={f.id}><a href={f.url} target="_blank" rel="noopener noreferrer">{f.text}</a><span className="muted small"> · {fmtDateTimeShort(f.publishedAt)}</span></li>)}</ul>}
        </Panel>
        <Panel title="Scheduled releases" level={2} sub="From the BLS release calendar (Eastern Time).">
          {!data.calendar.length ? <p className="muted small">Calendar not loaded.</p> : <ul className="nw-cal">{data.calendar.slice(0, 10).map((e) => <li key={`${e.key}${e.at}`}><span className="num">{fmtDateTimeShort(e.at)}</span> {e.title}{e.at < now && <span className="muted small"> · released</span>}</li>)}</ul>}
        </Panel>
        <Panel title="Sources" level={2}>
          <ul className="nw-sources">{Object.entries(data.sources).map(([k, s]) => <li key={k}><Badge tone={!s.enabled ? 'muted' : s.errors && !s.ok ? 'danger' : s.ok ? 'success' : 'neutral'} size="sm">{!s.enabled ? 'Off' : s.ok ? 'OK' : s.errors ? 'Errors' : 'Waiting'}</Badge> <a href={s.url} target="_blank" rel="noopener noreferrer">{s.label}</a>{s.needs && <p className="muted small">{s.needs}</p>}{s.lastError && <p className="muted small">Last error: {s.lastError.message}</p>}</li>)}</ul>
          <p className="muted small">{data.gdelt} Paid wires (Reuters, AP) and NewsAPI are not used: they need paid or non-commercial licences.</p>
        </Panel>
      </div>
    </div>
  );
}

function WatchRec({ id, title, onRemove, now }) {
  const { data, error } = usePolled(DAPI.rec(id), 60000, { keep: true });
  const v = data && data.view;
  const L = data && data.ledger;
  return (
    <li className="wl-item">
      <div className="wl-main">
        <a href={diineHref.rec(id)} className="wl-title">{(v && v.title) || (L && (L.market.eventTitle || L.market.label)) || title}</a>
        {error && !data ? <span className="muted small">No longer on record.</span> : (
          <span className="muted small">
            {L ? <>{L.side === 'yes' ? 'BUY YES' : 'BUY NO'} · published {fmtDateTimeShort(L.publishedAt)} at {fmtCentsAuto(L.priceAtPublish)} · {L.outcome ? <strong>resolved {L.outcome.toUpperCase()} · {L.won ? 'won' : 'lost'} ({retPct(L.simReturn)})</strong> : data.current ? `current: ${v.tier === 'top' ? 'Top' : 'Developing'}` : 'not in the latest cycle'}</> : 'Loading…'}
            {v && v.lastEvaluatedAt ? ` · re-evaluated ${ago(now, v.lastEvaluatedAt)}` : ''}
          </span>
        )}
      </div>
      <Button size="sm" variant="ghost" icon="x" onClick={onRemove}>Remove</Button>
    </li>
  );
}
function WatchlistView() {
  const w = useWatchlist();
  const now = useRealNow();
  const recs = w.items.filter((x) => x.kind === 'rec');
  const markets = w.items.filter((x) => x.kind === 'market');
  if (!w.items.length) return <EmptyState title="Your watchlist is empty.">Use “Add to watchlist” on any recommendation. The list is stored in this browser only; DIINE keeps no accounts.</EmptyState>;
  return (
    <>
      {recs.length > 0 && <Panel title="Recommendations" level={2}><ul className="wl-list">{recs.map((x) => <WatchRec key={x.id} id={x.id} title={x.title} now={now} onRemove={() => w.remove(x.id)} />)}</ul></Panel>}
      {markets.length > 0 && <Panel title="Markets" level={2}><ul className="wl-list">{markets.map((x) => <li key={x.id} className="wl-item"><a className="wl-title" href={diineHref.market(x.id)}>{x.title}</a><Button size="sm" variant="ghost" icon="x" onClick={() => w.remove(x.id)}>Remove</Button></li>)}</ul></Panel>}
    </>
  );
}

// ---------------------------------------------------------------- Performance
function Block({ b }) {
  return (
    <dl className="d-strip-stats pf-stats">
      <div className="d-strip-stat"><dt>Published</dt><dd>{fmtInt(b.published)}</dd></div>
      <div className="d-strip-stat"><dt>Resolved</dt><dd>{fmtInt(b.resolved)}</dd></div>
      <div className="d-strip-stat"><dt>Win rate</dt><dd>{pct(b.winRate, 0)}</dd>{isNum(b.winLo) && <span className="muted small">95% {pct(b.winLo, 0)}–{pct(b.winHi, 0)}</span>}</div>
      <div className="d-strip-stat"><dt>Net simulated return</dt><dd className={cx(b.roi && b.roi.mean > 0 ? 'pos' : b.roi && b.roi.mean < 0 ? 'neg' : null)}>{b.roi ? retPct(b.roi.mean) : DASH}</dd>{b.roi && isNum(b.roi.lo) && <span className="muted small">90% {retPct(b.roi.lo)} to {retPct(b.roi.hi)}</span>}</div>
      <div className="d-strip-stat"><dt>Brier vs market</dt><dd className={cx(b.brier && b.brier.diff < 0 ? 'pos' : b.brier && b.brier.diff > 0 ? 'neg' : null)}>{b.brier ? signed(b.brier.diff, 4) : DASH}</dd>{b.brier && <span className="muted small">{b.brier.diine} vs {b.brier.market}</span>}</div>
      <div className="d-strip-stat"><dt>Max drawdown</dt><dd>{isNum(b.maxDrawdownUsd) ? fmtUsd(b.maxDrawdownUsd) : DASH}</dd><span className="muted small">$100 per recommendation</span></div>
      <div className="d-strip-stat"><dt>Closing line</dt><dd>{b.closingLine ? signed(b.closingLine.meanCents, 1, '¢') : DASH}</dd>{b.closingLine && <span className="muted small">{pct(b.closingLine.positive, 0)} beat the close</span>}</div>
    </dl>
  );
}
function BreakdownTable({ rows, label }) {
  if (!rows || !rows.length) return null;
  return (
    <div className="table-scroll">
      <table className="table table-compact">
        <caption className="sr-only">{label}</caption>
        <thead><tr><th scope="col">{label}</th><th scope="col" className="num">Published</th><th scope="col" className="num">Resolved</th><th scope="col" className="num">Win rate</th><th scope="col" className="num">Net return</th><th scope="col" className="num">Brier vs market</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.key}><th scope="row">{r.key}</th><td className="num">{fmtInt(r.published)}</td><td className="num">{fmtInt(r.resolved)}</td><td className="num">{pct(r.winRate, 0)}</td><td className="num">{r.roi ? retPct(r.roi.mean) : DASH}</td><td className="num">{r.brier ? signed(r.brier.diff, 4) : DASH}</td></tr>)}</tbody>
      </table>
    </div>
  );
}
function BinsChart({ bins, label }) {
  const S = 180; const P = 22; const sc = (v) => P + v * (S - 2 * P);
  return (
    <svg viewBox={`0 0 ${S} ${S}`} className="d-rel" role="img" aria-label={label}>
      <rect x={P} y={P} width={S - 2 * P} height={S - 2 * P} className="d-rel-frame" />
      <line x1={sc(0)} y1={S - sc(0)} x2={sc(1)} y2={S - sc(1)} className="d-rel-diag" />
      {[0, 0.5, 1].map((v) => <text key={`x${v}`} x={sc(v)} y={S - 5} className="d-rel-tick" textAnchor="middle">{Math.round(v * 100)}</text>)}
      {[0, 0.5, 1].map((v) => <text key={`y${v}`} x={5} y={S - sc(v) + 3} className="d-rel-tick">{Math.round(v * 100)}</text>)}
      {bins.map((b) => <circle key={b.lo} className="d-rel-mod" cx={sc(b.predicted)} cy={S - sc(b.observed)} r={Math.max(3, Math.min(9, Math.sqrt(b.n) * 1.5))} />)}
    </svg>
  );
}
export function PerformanceView() {
  const { data, error, loading, retry } = usePolled(DAPI.researchPerformance, 120000, { keep: true });
  if (!data && loading) return <Loading h={120} n={3} />;
  if (!data && error) return <Unreachable error={error} retry={retry} />;
  return (
    <div className="grid">
      {data.note && <div className="s-12"><Banner tone="info" icon="history" title="No track record yet.">{data.note} Figures appear here as recommendations resolve; nothing is back-filled or simulated after the fact.</Banner></div>}
      <Panel className="s-12" title="Top opportunities" level={2} sub="Recommendations that reached Top at any point."><Block b={data.top} /></Panel>
      <Panel className="s-12" title="Developing" level={2} sub="Candidates that never reached Top: a check on whether the gates keep out the right ones."><Block b={data.developing} /></Panel>
      <Panel className="s-6" title="By engine" level={2}><BreakdownTable rows={data.byEngine} label="Engine" /></Panel>
      <Panel className="s-6" title="By category" level={2}><BreakdownTable rows={data.byCategory} label="Category" /></Panel>
      <Panel className="s-6" title="By conviction" level={2}><BreakdownTable rows={data.byConviction} label="Conviction" /></Panel>
      <Panel className="s-6" title="Calibration of published probabilities" level={2} sub="Resolved recommendations, by DIINE probability (across) against how often Yes happened (up).">
        {data.calibration.length ? <BinsChart bins={data.calibration} label="Calibration of DIINE’s published probabilities" /> : <p className="muted small">Appears once recommendations resolve.</p>}
      </Panel>
      {data.suspensions.length > 0 && <Panel className="s-12" title="Suspended" level={2}><ul className="d-bullets">{data.suspensions.map((s) => <li key={s.key}><strong>{s.label}</strong>: {s.reason} ({s.resolved} resolved)</li>)}</ul></Panel>}
      <Panel className="s-12" flush title="Ledger" level={2} sub="Every published recommendation, newest first, as it was recorded when first published.">
        {!data.records.length ? <EmptyState compact title="Nothing published yet." /> : (
          <div className="table-scroll">
            <table className="table table-compact pf-ledger">
              <caption className="sr-only">Recommendation ledger</caption>
              <thead><tr><th scope="col">Published</th><th scope="col">Market</th><th scope="col">Action</th><th scope="col">Tier</th><th scope="col" className="num">Side price</th><th scope="col" className="num">All-in</th><th scope="col" className="num">DIINE p (Yes)</th><th scope="col" className="num">Yes +24 h</th><th scope="col">Outcome</th><th scope="col" className="num">Return</th></tr></thead>
              <tbody>{data.records.map((r) => (
                <tr key={r.id}>
                  <td className="num">{fmtDateTimeShort(r.publishedAt)}</td>
                  <td><a href={diineHref.rec(r.id)}>{r.market.eventTitle && r.market.eventTitle !== r.market.label ? `${r.market.eventTitle}: ${r.market.label}` : r.market.label}</a> <VenueBadge venue={r.market.venue} /></td>
                  <td>{r.side === 'yes' ? 'BUY YES' : 'BUY NO'}</td>
                  <td>{r.firstTier === 'top' || r.tier === 'top' ? 'Top' : 'Developing'}{r.conviction && r.conviction !== 'WATCH' ? ` · ${r.conviction}` : ''}</td>
                  <td className="num">{fmtCentsAuto(r.side === 'yes' ? r.priceAtPublish : 100 - r.priceAtPublish)}</td>
                  <td className="num">{fmtCentsAuto(r.execPriceCents)}</td>
                  <td className="num">{pct(r.p, 0)}{r.confidence === 'experimental' ? <span className="muted small"> (market)</span> : null}</td>
                  <td className="num">{isNum(r.follow && r.follow[24]) ? fmtCentsAuto(r.follow[24]) : DASH}</td>
                  <td>{r.outcome ? `${r.outcome.toUpperCase()} · ${r.won ? 'won' : 'lost'}` : 'open'}</td>
                  <td className={cx('num', r.simReturn > 0 ? 'pos' : r.simReturn < 0 ? 'neg' : null)}>{retPct(r.simReturn)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- Methodology (research half)
function EngineValidation({ e }) {
  const r = e.report;
  const o = r && r.oos;
  return (
    <div className="mt-engine">
      <h3 className="d-h3">{e.label} <StatusChip status={e.status} /><span className="muted small">{e.family}</span></h3>
      <p className="small">{e.method}</p>
      <p className="muted small">Validation: {e.validation}</p>
      {r && (
        <p className="small">
          {o ? <>Out of sample: {fmtInt(o.n)} samples, {fmtInt(o.events)} events. Log loss {o.logLoss.blend} vs market {o.logLoss.market} (difference {signed(o.logLoss.diff, 4)}, 90% {signed(o.logLoss.lo, 4)} to {signed(o.logLoss.hi, 4)}); Brier {o.brier.blend} vs {o.brier.market}. {isNum(e.publishWeight) && e.publishWeight > 0 ? `Publishing weight ${e.publishWeight}.` : ''}</> : <>{fmtInt(r.samples)} samples from {fmtInt(r.markets)} resolved markets so far.</>}
          {r.returns && r.returns.bets > 0 && <> Simulated bets: {fmtInt(r.returns.bets)}, mean {retPct(r.returns.meanReturn)} per dollar (90% {retPct(r.returns.lo)} to {retPct(r.returns.hi)}).</>}
          {r.forward && r.forward.n > 0 && <> Forward test: {fmtInt(r.forward.n)} graded live estimates.</>}
        </p>
      )}
      {r && r.reasons && r.reasons.length > 0 && <ul className="d-bullets d-bullets-muted">{r.reasons.map((x) => <li key={x}>{x}</li>)}</ul>}
      {e.record && <p className="muted small">Findings resolved so far: {fmtInt((e.record.resolved || {}).n || 0)}; edge per contract {isNum((e.record.edge || {}).mean) ? `${e.record.edge.mean}¢` : DASH} (needs 40 resolved with the interval above zero).</p>}
    </div>
  );
}
function LatencyPanel() {
  const { data } = usePolled(DAPI.researchLatency, 300000, { keep: true });
  return (
    <Panel className="s-12" title="News-to-market latency study" level={2} sub={data ? data.method : 'How fast markets absorb scheduled official releases.'}>
      {!data ? <Skeleton h={80} /> : (
        <>
          <p><strong>{data.verdict.status === 'window' ? 'A window exists: ' : data.verdict.status === 'fast' ? 'No usable window: ' : 'Not enough data yet: '}</strong>{data.verdict.text}</p>
          {data.aggregate.length > 0 && (
            <div className="table-scroll">
              <table className="table table-compact">
                <caption className="sr-only">Reaction to releases</caption>
                <thead><tr><th scope="col">Release</th><th scope="col" className="num">Releases</th><th scope="col" className="num">Material reactions</th><th scope="col" className="num">Median 4 h move</th><th scope="col" className="num">Half-life</th><th scope="col" className="num">Done at +1 / +5 / +15 / +60 min</th><th scope="col" className="num">Move left after 5 min beat costs</th></tr></thead>
                <tbody>{data.aggregate.map((a) => <tr key={a.type}><th scope="row">{a.type}</th><td className="num">{a.releases}</td><td className="num">{a.material} of {a.episodes}</td><td className="num">{isNum(a.medianMove) ? `${a.medianMove}¢` : DASH}</td><td className="num">{isNum(a.medianHalfLifeMin) ? `${a.medianHalfLifeMin} min` : DASH}</td><td className="num">{[1, 5, 15, 60].map((c) => pct(a.fractions[c], 0)).join(' / ')}</td><td className="num">{a.windows[5] ? `${pct(a.windows[5].tradableShare, 0)} (n ${a.windows[5].n})` : DASH}</td></tr>)}</tbody>
              </table>
            </div>
          )}
          <p className="muted small">It measures the market, not DIINE: whether a latency edge exists, and how long it lasts. A conclusion needs at least 8 material reactions per release type.</p>
        </>
      )}
    </Panel>
  );
}
export function ResearchMethodology() {
  const { data } = usePolled(DAPI.researchMethodology, 300000, { keep: true });
  if (!data) return <Panel className="s-12" title="How recommendations are made"><Skeleton h={120} /></Panel>;
  const G = data.gates;
  return (
    <>
      <Panel className="s-12" title="How recommendations are made" level={2} sub={`Research engine ${data.version}. Quality over quantity: three exceptional opportunities a week beat a hundred mediocre ones a day, and “no recommendation” is a valid answer.`}>
        <ol className="d-steps">
          <li><strong>Independent engines</strong> estimate specific markets (below). Each engine’s estimate is shown; only engines that beat the market price out of sample, in time order, may move DIINE’s probability, by the weight they earned.</li>
          <li><strong>No double counting.</strong> Engines are grouped into families that share information. Within a family only the strongest validated engine counts; across families the weights are capped at one in total, in log-odds.</li>
          <li><strong>Qualification gates</strong>, all required: edge of {G.minEdgePP}+ points and expected return of {Math.round(G.minEV * 100)}%+ after the ask, slippage for a ${G.stakeUsd} order and the taker fee; {G.minFamilies}+ independent families of evidence agreeing; ${G.minDepthUsd}+ within 2¢ of the best price; spread up to {G.maxSpread}¢; data under {G.maxBookAgeS} seconds old; clear resolution rules; open with at least {G.minHoursToClose} hour to close and priced {G.priceRange[0]}–{G.priceRange[1]}¢; no data errors; a validated, unsuspended model; execution confirmed on the live book. These are starting hypotheses and are never lowered to fill the page.</li>
          <li><strong>Automatic rejections:</strong> settled or resolving, very wide spreads or no depth, ambiguous rules, unreliable data, no edge after costs, information already priced in, stale news, and unusual trades with an ordinary explanation.</li>
          <li><strong>Adversarial review:</strong> has the market already reacted, is the news new, are the signals independent, does anything disagree, could trades be hedges, could the wording decide it differently, does the conclusion survive changes to each input, what does the other venue say, why might the market be right, what’s missing. A failed challenge keeps a candidate out of Top.</li>
          <li><strong>Separate scores:</strong> probability with an interval, expected value, model confidence, evidence quality, execution quality, and a ranking by the lower bound of expected value times an execution factor. A likely outcome is not a good investment unless it is cheap.</li>
          <li><strong>The ledger</strong> records every Top and Developing recommendation at publication, follows it up at 1, 6, 24 and 72 hours and at close, grades it at resolution, and suspends any engine or category whose record, after 30 resolved, is worse than the market.</li>
        </ol>
      </Panel>
      <Panel className="s-12" title="Engines and their validation" level={2} sub="Status: validated (beat the market out of sample), experimental (not enough history yet), no skill shown (enough history, not better), structural (no statistical model; correct by construction if the inputs are), suspended (underperformed live).">
        <div className="mt-engines">{data.engines.map((e) => <EngineValidation key={e.key} e={e} />)}</div>
      </Panel>
      <LatencyPanel />
    </>
  );
}

// ---------------------------------------------------------------- One recommendation
export function DiineRecommendation({ id }) {
  const { data, error, loading, retry } = usePolled(DAPI.rec(id), 60000, { keep: true });
  const now = useRealNow();
  const v = data && data.view;
  const L = data && data.ledger;
  useDiineTitle(v ? v.title : 'Recommendation');
  if (!data && loading) return <div className="page-stack diine"><Loading h={160} n={3} /></div>;
  if (!data && error) return <div className="page-stack diine"><PageHeader title="Recommendation" crumbs={[{ label: 'Top opportunities', href: diineHref.top }]} /><EmptyState title={error.status === 404 ? 'No recommendation with this address.' : 'DIINE is unreachable.'} action={<Button variant="secondary" href={diineHref.top}>Top opportunities</Button>}>{error.message}</EmptyState></div>;
  if (!v) {
    return (
      <div className="page-stack diine">
        <PageHeader title={L.market.eventTitle || L.market.label} crumbs={[{ label: 'Performance', href: diineHref.performance }]} />
        <Banner tone="info" icon="history" title="Only the ledger record is available.">The full research for this recommendation is no longer in memory (it is kept for the most recent cycles). What was recorded when it was published:</Banner>
        <LedgerPanel L={L} />
      </div>
    );
  }
  const top = v.tier === 'top';
  return (
    <div className="page-stack diine rec-page">
      <PageHeader title={v.title} crumbs={[{ label: top ? 'Top opportunities' : 'Developing', href: top ? diineHref.top : diineHref.developing }]}
        sub={`${v.category} · ${v.originLabel} · ${v.market.venue === 'kalshi' ? 'Kalshi' : 'Polymarket'} ${v.market.ticker}`}
        actions={<><WatchButton item={{ id: v.id, kind: 'rec', title: v.title }} />{v.market.url && <Button size="sm" variant="secondary" href={v.market.url} target="_blank" rel="noopener noreferrer" iconRight="external-link">Open market</Button>}</>} />
      {!data.current && <Banner tone="warning" icon="clock" title="Not in the latest research cycle.">This view is from {fmtDateTimeShort(v.lastEvaluatedAt)}. The opportunity may have gone, or failed a gate since.</Banner>}
      <article className={cx('rc rc-full', top ? 'rc-top' : 'rc-dev')}>
        <header className="rc-head">
          <span className="rc-kicker">{(v.category || '').toUpperCase()} — {(v.originLabel || '').toUpperCase()}</span>
          <span className={cx('rc-action', v.action === 'BUY NO' ? 'is-no' : 'is-yes', !top && 'is-dev')}>{actionText(v)}</span>
        </header>
        <RecKpis r={v} />
        <p className="rc-thesis">{v.thesis}</p>
      </article>
      <div className="grid">
        <Panel className="s-7" title="Probability and its sources" level={2} sub={v.methodology}>
          <div className="table-scroll">
            <table className="table table-compact">
              <caption className="sr-only">Estimates by engine</caption>
              <thead><tr><th scope="col">Engine</th><th scope="col">Status</th><th scope="col" className="num">Yes estimate</th><th scope="col" className="num">90% interval</th><th scope="col" className="num">Weight used<InfoTip text="The share of the distance from the market price to the engine’s estimate that DIINE’s probability moves, in log-odds. Zero for experimental engines. Weights across families add up to at most 1." label="Weight used" /></th></tr></thead>
              <tbody>
                <tr><th scope="row">Market price</th><td><span className="muted small">benchmark</span></td><td className="num">{pct(v.marketProbability)}</td><td className="num">{DASH}</td><td className="num">{DASH}</td></tr>
                {v.estimates.map((e) => { const fw = v.probability && v.probability.families ? v.probability.families.find((f) => f.engine === e.engine) : null; return <tr key={e.engine}><th scope="row">{e.label}<span className="muted small"> · {e.family}</span></th><td><StatusChip status={e.status} /></td><td className="num">{pct(e.q)}</td><td className="num">{pct(e.lo, 0)}–{pct(e.hi, 0)}</td><td className="num">{fw ? fw.weight : 0}</td></tr>; })}
                <tr className="is-total"><th scope="row">DIINE probability</th><td>{v.probability ? <StatusChip status="validated" /> : <span className="muted small">at market</span>}</td><td className="num">{v.probability ? pct(v.probability.p) : pct(v.marketProbability)}</td><td className="num">{v.probability ? `${pct(v.probability.lo, 0)}–${pct(v.probability.hi, 0)}` : DASH}</td><td className="num">{DASH}</td></tr>
              </tbody>
            </table>
          </div>
          <ul className="rc-list">{v.estimates.map((e) => <li key={e.engine}><strong>{e.label}:</strong> {e.text}</li>)}</ul>
        </Panel>
        <Panel className="s-5" title="Scores" level={2} sub="Kept separate on purpose.">
          <dl className="d-classes rec-scores">
            <div><dt>Model confidence</dt><dd><StatusChip status={v.modelConfidence.level} /> {v.modelConfidence.note || `${v.modelConfidence.engines.map((e) => e.engine).join(', ')}.`}</dd></div>
            <div><dt>Evidence quality</dt><dd><strong>{v.evidence.grade}</strong> · {v.evidence.independent} independent {v.evidence.independent === 1 ? 'family agrees' : 'families agree'}{v.evidence.trustedFamilies ? ` (${v.evidence.trustedFamilies} validated)` : ''}{v.evidence.against.length ? `; ${v.evidence.against.length} against` : ''}.</dd></div>
            <div><dt>Execution quality</dt><dd><strong>{v.execution.grade}</strong> · {v.execution.fill && v.execution.fill.ok ? `$500 fills ${v.execution.fill.filled ? 'fully' : 'partly'} at ${fmtCentsAuto(v.execution.fill.avgCents)} average, ${fmtCentsAuto(v.execution.fill.slippageCents)} slippage, $${v.execution.fill.feesUsd} fees; $${fmtInt(v.execution.fill.depth2cUsd)} within 2¢` : 'no fill'}; spread {isNum(v.execution.spread) ? `${v.execution.spread}¢` : DASH}.</dd></div>
            <div><dt>Expected value</dt><dd>{v.ev ? `${retPct(v.ev.perDollar)} per dollar after costs (lower bound ${retPct(v.ev.perDollarLo)})` : 'Not computed'}{v.edgeExperimental ? ` · experimental ${retPct(v.edgeExperimental.perDollar)}` : ''}.</dd></div>
            <div><dt>Ranking key</dt><dd className="num">{v.rank}</dd></div>
          </dl>
        </Panel>
        <Panel className="s-6" title="Adversarial review" level={2} sub="DIINE’s own case against the recommendation.">
          <p><strong>Strongest counterargument.</strong> {v.counterargument}</p>
          <ul className="o-checks rec-checks">{v.challenges.map((c) => { const [ic, cls, word] = VERDICT[c.verdict] || VERDICT.unknown; return <li key={c.key} className={cls}><Icon n={ic} size={14} /><span><strong>{c.question}</strong> <span className="muted small">{word}.</span> {c.finding}</span></li>; })}</ul>
        </Panel>
        <Panel className="s-6" title="Qualification gates" level={2} sub={`${v.gates.filter((g) => g.status === 'pass').length} of ${v.gates.length} pass${v.rejects.length ? `; ${v.rejects.length} automatic rejection${v.rejects.length === 1 ? '' : 's'}` : ''}.`}>
          <ul className="o-checks rec-checks">{v.gates.map((g) => { const [ic, cls] = VERDICT[g.status] || VERDICT.unknown; return <li key={g.key} className={cls}><Icon n={ic} size={14} /><span><strong>{g.label}.</strong> {g.text}</span></li>; })}</ul>
          {v.rejects.length > 0 && <ul className="d-bullets">{v.rejects.map((x) => <li key={x.key}>{x.text}</li>)}</ul>}
        </Panel>
        <Panel className="s-6" title="Sensitivity" level={2} sub="Expected return when each input moves against the recommendation.">
          <div className="table-scroll"><table className="table table-compact"><caption className="sr-only">Sensitivity</caption><thead><tr><th scope="col">Case</th><th scope="col" className="num">Yes probability</th><th scope="col" className="num">Edge</th><th scope="col" className="num">Return</th></tr></thead>
            <tbody>{v.sensitivity.cases.map((c) => <tr key={c.label}><th scope="row">{c.label}</th><td className="num">{pct(c.p)}</td><td className="num">{signed(c.edge, 1)}</td><td className={cx('num', c.ev > 0 ? 'pos' : 'neg')}>{retPct(c.ev)}</td></tr>)}</tbody></table></div>
        </Panel>
        <Panel className="s-6" title="Invalidation conditions" level={2} sub="What would make DIINE drop this.">
          <ul className="d-bullets">{v.invalidation.map((x) => <li key={x}>{x}</li>)}</ul>
        </Panel>
        <Panel className="s-6" title="Resolution" level={2} sub={v.resolution ? `Ambiguity ${v.resolution.level}. A reading aid with fixed rules, not a legal opinion.` : null}>
          {!v.resolution ? <p className="muted">Rules not read.</p> : (
            <>
              {v.resolution.source && <p className="small">Source of truth: {v.resolution.source}</p>}
              {v.resolution.flags.length ? <ul className="d-bullets">{v.resolution.flags.map((f) => <li key={f.key}><strong>{f.why}</strong>{f.quote ? <span className="muted small"> “{f.quote}”</span> : null}</li>)}</ul> : <p className="small">No ambiguous phrases found.</p>}
              {v.resolution.rules && <details className="o-more"><summary>Rules as published</summary><p className="small rec-rules">{v.resolution.rules}</p></details>}
            </>
          )}
        </Panel>
        <Panel className="s-6" title="News and sources" level={2} sub="With original publication times.">
          {v.news.length > 0 && <ul className="nw-facts">{v.news.map((n) => <li key={n.id}><Badge tone={TIER[n.tier][0]} size="sm">{TIER[n.tier][1]}</Badge> <a href={n.url} target="_blank" rel="noopener noreferrer nofollow">{n.title}</a><span className="muted small"> · {n.source} · {fmtDateTimeShort(n.originalAt)}{n.reaction && n.reaction.known ? ` · market ${fmtCentsAuto(n.reaction.before)} → ${fmtCentsAuto(n.reaction.now)}` : ''}</span></li>)}</ul>}
          <ul className="rc-srclist" id="sources">{sourcesOf(v).map((s) => <li key={s.url + s.label}><a href={s.url} target="_blank" rel="noopener noreferrer nofollow">{s.label}</a>{isNum(s.at) && <span className="muted small"> · {fmtDateTimeShort(s.at)}</span>}</li>)}</ul>
          {v.missing && v.missing.length > 0 && <p className="muted small">Not available: {v.missing.join(' ')}</p>}
        </Panel>
        {LAB_ON && (
          <Panel className="s-12" title="Feedback and learning" level={2} sub="Tell DIINE what you think of this recommendation. It checks your view against what it recorded and tests what it can; your view never changes a recommendation directly.">
            {v.decisionId && <p className="small"><a href={labHref.decision(v.decisionId)}>Decision record in DIINE Lab</a>: what DIINE knew, every revision, each model’s verdict, paper orders and, after resolution, the postmortem.</p>}
            <FeedbackPanel targetType={v.decisionId ? 'decision' : 'recommendation'} targetId={v.decisionId || v.id} title={v.title} />
          </Panel>
        )}
        {L && <div className="s-12"><LedgerPanel L={L} /></div>}
      </div>
      <p className="muted small">Last re-evaluated {fmtDateTimeShort(v.lastEvaluatedAt)} ({ago(now, v.lastEvaluatedAt)}) · research engine {v.modelVersion}. Analysis, not financial advice; DIINE never places orders.</p>
    </div>
  );
}
function LedgerPanel({ L }) {
  return (
    <Panel title="Ledger record" level={2} sub="As recorded at first publication; follow-ups and the outcome are added, nothing is changed.">
      <dl className="rc-kpis">
        <Kpi k="Published" v={fmtDateTimeShort(L.publishedAt)} sub={`${L.firstTier === 'top' ? 'Top' : 'Developing'}${L.promotedAt ? `, promoted to Top ${fmtDateTimeShort(L.promotedAt)}` : ''}`} />
        <Kpi k="Price at publication" v={fmtCentsAuto(L.priceAtPublish)} sub={`all-in ${fmtCentsAuto(L.execPriceCents)} for ${L.side === 'yes' ? 'Yes' : 'No'}`} />
        <Kpi k="DIINE probability" v={pct(L.p)} sub={L.confidence === 'experimental' ? `market price; experimental ${pct(L.experimentalQ)}` : `${pct(L.pLo, 0)}–${pct(L.pHi, 0)}`} />
        <Kpi k="Follow-ups (Yes)" v={[1, 6, 24, 72].map((h) => (isNum(L.follow[h]) ? fmtCentsAuto(L.follow[h]) : DASH)).join(' · ')} sub="at +1, +6, +24 and +72 hours" />
        <Kpi k="Outcome" v={L.outcome ? L.outcome.toUpperCase() : 'Open'} sub={L.outcome ? `${L.won ? 'won' : 'lost'} · ${retPct(L.simReturn)} on $100` : `re-evaluated ${L.evaluations} times`} tone={L.outcome ? (L.won ? 'pos' : 'neg') : null} />
      </dl>
    </Panel>
  );
}

// ---------------------------------------------------------------- Ladder arbitrage (shown on the Arbitrage page)
export function LadderArbs() {
  const { data } = usePolled(DAPI.researchArbitrage, 60000, { keep: true });
  const now = useRealNow();
  const rows = data ? data.ladders.filter((a) => a.sets > 0 && a.netUsd > 0) : [];
  return (
    <Panel flush title="Strike-ladder arbitrage" level={2} sub="Within one Kalshi event, “above” a lower strike can’t be less likely than “above” a higher one. When the lower strike’s Yes ask is under the higher strike’s Yes bid, buying both legs pays at least $1 in every outcome. Confirmed on live order books, after Kalshi’s taker fee on every fill.">
      {!data ? <div className="live-skeleton"><Skeleton h={60} /></div> : !rows.length ? (
        <EmptyState compact title="None in the last research cycle.">{data.at ? `Checked ${ago(now, data.at)}.` : 'The first research cycle hasn’t run yet.'}</EmptyState>
      ) : (
        <ul className="o-list">
          {rows.map((a) => (
            <li key={a.id}>
              <article className="o-card o-card-arbitrage">
                <header className="o-card-head"><Badge tone="success" size="sm">Arbitrage</Badge><span className="muted small">Kalshi strike ladder · {a.category}</span><VenueBadge venue="kalshi" /><span className="muted small o-age">confirmed {ago(now, a.confirmedAt)}</span></header>
                <h3 className="o-card-title">{a.eventTitle}</h3>
                <p className="o-what">{a.explanation}</p>
                <dl className="o-kpis">
                  <div className="o-kpi"><dt>Legs</dt><dd><span className="o-kpi-sub">{a.legs.map((l) => `Buy ${l.side === 'yes' ? 'Yes' : 'No'} “${l.label}” at ${fmtCentsAuto(l.price)}`).join(' + ')}</span></dd></div>
                  <div className="o-kpi"><dt>Net after fees</dt><dd><span className="num o-kpi-v pos">{fmtUsd(a.netUsd, { cents: true })}</span><span className="o-kpi-sub">{fmtInt(Math.floor(a.sets))} sets · {fmtUsd(a.costUsd, { compact: true })} capital</span></dd></div>
                  <div className="o-kpi"><dt>Per $1 set</dt><dd><span className="num o-kpi-v">{fmtCentsAuto(a.netCents)}</span><span className="o-kpi-sub">at the best prices, after fees</span></dd></div>
                </dl>
                <p className="muted small">Both legs settle on the same index at the same time under the same rules. Fills can still fail at these prices.</p>
              </article>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
