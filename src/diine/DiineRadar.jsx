// DIINE Intelligence Radar: situations by stage, situation reports with an interactive timeline, the
// forward test and historical replays, and the sources monitored. Every figure comes from
// /api/diine/radar*; the browser only lays it out.
import React from 'react';
import { Icon, Button, Badge, Panel, EmptyState, Skeleton, Banner, VenueBadge, PageHeader, Field, Segmented } from '../ui/core.jsx';
import { useRealNow } from '../data/live.js';
import { fmtAge, fmtInt, fmtCentsAuto, fmtDateTimeShort, cx, isNum, DASH } from '../lib/format.js';
import { fmtUsd, shortAddr, useDiineTitle } from './common.jsx';
import { useLab, useOwner, OwnerSignIn, labFetch } from './labkit.jsx';

const { useState, useEffect, useRef, useMemo } = React;
const CFG = typeof window !== 'undefined' ? window.__BANTHOM__ : null;
export const RADAR_ON = !!(CFG && CFG.diine && CFG.diine.radar);
export const RAPI = { overview: '/api/diine/radar', situation: (id) => `/api/diine/radar/situation/${id}`, validation: '/api/diine/radar/validation', sources: '/api/diine/radar/sources', feedback: '/api/diine/radar/feedback', apply: (id) => `/api/diine/radar/hypotheses/${id}/apply` };
export const radarHref = { board: '#radar', validation: '#radar-validation', sources: '#radar-sources', situation: (id) => `#rs-${id}` };
const STAGE_TONE = { monitoring: 'neutral', developing: 'info', elevated: 'warning', qualified: 'success' };
const STAGE_ICON = { monitoring: 'eye', developing: 'activity', elevated: 'triangle-alert', qualified: 'target' };
const GROUP_LABEL = { official: 'Official', news: 'News', attention: 'Attention', market: 'Price moves', trading: 'Trading' };
const GROUP_ICON = { official: 'landmark', news: 'file-text', attention: 'signal', market: 'activity', trading: 'users' };
const LANES = [['official', 'Official'], ['news', 'News'], ['trading', 'Trading'], ['market', 'Prices'], ['attention', 'Attention'], ['diine', 'DIINE']];
const ago = (now, t) => (isNum(t) ? `${fmtAge(Math.max(0, now - t))} ago` : DASH);
const leanText = (l) => (l > 0 ? 'Toward escalation' : l < 0 ? 'Toward de-escalation' : 'No clear direction');
const VERDICT = { pass: ['circle-check', 'is-ok', 'Pass'], concern: ['circle-alert', 'is-warn', 'Concern'], fail: ['circle-x', 'is-no', 'Fails'], unknown: ['circle-help', 'is-na', 'Unknown'], na: ['circle-minus', 'is-na', 'Not applicable'], info: ['info', 'is-na', ''] };
const CHECK = (ok) => (ok === true ? ['circle-check', 'is-ok', 'Yes'] : ok === false ? ['circle-x', 'is-no', 'No'] : ['circle-help', 'is-na', 'Unknown']);
export const StageBadge = ({ stage, label }) => <Badge tone={STAGE_TONE[stage] || 'neutral'} size="sm" icon={STAGE_ICON[stage]}>{label || stage}</Badge>;
const stageLabel = (stages, id) => ((stages || []).find((s) => s.id === id) || {}).label || id;

function Level({ value, compact }) {
  const v = Math.max(0, Math.min(100, value || 0));
  return (
    <div className={cx('rd-level', compact && 'is-compact')} title="Radar level: how much independent evidence points the same way (0–100). Not a probability.">
      <span className="rd-level-n">{v}</span>
      <span className="rd-level-bar" aria-hidden="true"><span style={{ width: `${v}%` }} /></span>
      {!compact && <span className="rd-level-l">level · not a probability</span>}
    </div>
  );
}
function Stats({ items }) {
  return <dl className="d-strip-stats lab-stats">{items.filter(Boolean).map(([k, v, sub, tone]) => <div key={k} className="d-strip-stat"><dt>{k}</dt><dd className={tone}>{v}</dd>{sub && <span className="muted small">{sub}</span>}</div>)}</dl>;
}
function SubNav({ view }) {
  const items = [['board', 'Situations', 'globe'], ['validation', 'Forward test and replays', 'history'], ['sources', 'Sources', 'landmark']];
  return <nav className="rd-subnav" aria-label="Intelligence Radar">{items.map(([k, label, ic]) => <a key={k} href={radarHref[k]} className={cx('rd-subnav-i', view === k && 'is-active')} aria-current={view === k ? 'page' : undefined}><Icon n={ic} size={14} />{label}</a>)}</nav>;
}
function Notes({ notes }) {
  if (!notes || !notes.length) return null;
  return <details className="o-more rd-notes"><summary><Icon n="info" size={14} /> How to read the Radar</summary><ul className="lab-list small">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul></details>;
}

// ---------------------------------------------------------------- Board
export function DiineRadar({ view = 'board', id = null }) {
  if (!RADAR_ON) return <EmptyState title="The Intelligence Radar is switched off on this server." />;
  if (view === 'situation') return <SituationPage id={id} />;
  if (view === 'validation') return <ValidationPage />;
  if (view === 'sources') return <SourcesPage />;
  return <Board />;
}
function Board() {
  useDiineTitle('Intelligence Radar');
  const now = useRealNow(30000);
  const { data, error, loading, retry } = useLab(RAPI.overview, 60000);
  const head = <PageHeader title="Intelligence Radar" sub="Early warning for geopolitical, political and economic developments: public sources, market activity and trader behavior combined into situations, each tested against what actually happens." />;
  if (error && !data) return <>{head}<Banner tone="danger" title="The Radar did not answer." actions={<Button size="sm" onClick={retry}>Retry</Button>}>{error.message}</Banner></>;
  if (loading || !data) return <>{head}<SubNav view="board" /><Skeleton h={120} /><Skeleton h={320} /></>;
  const st = data.status; const c = data.counts;
  const by = (s) => data.situations.filter((x) => x.stage === s);
  const top = data.situations[0] || null;
  return (
    <>
      {head}
      <SubNav view="board" />
      <section className="rd-summary" aria-label="Summary">
        <p className="rd-summary-line">
          {top ? <><StageBadge stage={top.stage} label={stageLabel(data.stages, top.stage)} /> <a href={radarHref.situation(top.id)}><strong>{top.title}</strong></a> <span className="muted">level {top.level}, {leanText(top.lean).toLowerCase()}</span></> : <span className="muted">{st.cycle ? 'No situation is being followed right now.' : 'The first Radar cycle has not finished yet.'}</span>}
        </p>
        <Stats items={[
          ['Elevated', fmtInt(c.elevated), null, c.elevated ? 'neg' : null], ['Developing', fmtInt(c.developing)], ['Monitoring', fmtInt(c.monitoring)], ['Qualified', fmtInt(c.qualified), 'needs a validated method'],
          ['Forward test', data.validation.status.status === 'validated' ? 'Validated' : data.validation.status.status === 'testing' ? 'Testing' : 'Insufficient data', `${fmtInt(data.record.graded)} of ${fmtInt(data.record.predictions)} graded`],
          ['Last cycle', st.lastRunAt ? ago(now, st.lastRunAt) : 'not yet', st.nextRunAt ? `next in ${fmtAge(Math.max(0, st.nextRunAt - now))}` : null],
        ]} />
      </section>
      <Notes notes={data.notes} />
      <div className="rd-board" role="list" aria-label="Situations by stage">
        {data.stages.slice().reverse().map((s) => (
          <section key={s.id} className={cx('rd-col', `is-${s.id}`, !by(s.id).length && 'is-empty')} role="listitem" aria-labelledby={`rd-col-${s.id}`}>
            <header className="rd-col-h"><h2 id={`rd-col-${s.id}`}><Icon n={STAGE_ICON[s.id]} size={15} />{s.label}<span className="ds-count">{by(s.id).length}</span></h2><p className="small muted">{s.text}</p></header>
            {by(s.id).length ? by(s.id).map((x) => <SituationCard key={x.id} s={x} now={now} />) : <p className="small muted rd-empty">{s.id === 'qualified' ? 'Nothing qualifies. No method has been validated in the forward test yet, so the Radar claims no edge.' : 'None now.'}</p>}
          </section>
        ))}
      </div>
      <div className="rd-two">
        <Panel title="Latest developments" sub="Deduplicated: reports repeating one another count once.">
          {data.developments.length ? <ul className="rd-devs">{data.developments.map((d) => <DevRow key={d.id} d={d} now={now} />)}</ul> : <EmptyState compact title="No developments yet." />}
        </Panel>
        <Panel title="Stage changes" sub="Every change is recorded permanently.">
          {data.recent.length ? <ul className="lab-list">{data.recent.map((a, i) => <li key={i}><StageBadge stage={a.stage} label={stageLabel(data.stages, a.stage)} /> <a href={radarHref.situation(a.situation)}>{a.title}</a> <span className="muted small">level {a.level} · {ago(now, a.at)}</span></li>)}</ul> : <EmptyState compact title="No stage changes yet." />}
          <p className="small muted">Record: {fmtInt(data.record.items)} developments, {fmtInt(data.record.signals)} signals, {fmtInt(data.record.assessments)} stage changes, {fmtInt(data.record.predictions)} predictions, {fmtInt(data.record.cases)} replays. Markets read: {fmtInt(data.markets.indexed)} ({fmtInt(data.markets.direct)} linked to situations).</p>
        </Panel>
      </div>
    </>
  );
}
function SituationCard({ s, now }) {
  return (
    <article className="rd-card">
      <a className="rd-card-link" href={radarHref.situation(s.id)}>
        <h3 className="rd-card-t">{s.title}</h3>
        <Level value={s.level} compact />
        <p className="rd-card-lean small"><Icon n={s.lean > 0 ? 'triangle-alert' : 'circle-dot'} size={13} />{leanText(s.lean)}{s.restricted ? <Badge tone="muted" size="sm">Signal only</Badge> : null}</p>
        {s.reasons[0] && <p className="rd-card-r small">{s.reasons[0]}</p>}
        <ul className="rd-chips" aria-label="Independent evidence">{s.groups.map((g) => <li key={g}><Icon n={GROUP_ICON[g]} size={12} />{GROUP_LABEL[g]}</li>)}</ul>
        <p className="small muted rd-card-m">
          Earliest signal {ago(now, s.earliest)} · {s.developments} development{s.developments === 1 ? '' : 's'} · {s.markets} market{s.markets === 1 ? '' : 's'}
          {s.reacted ? ` · ${s.reacted.side === 'yes' ? 'Yes' : 'No'} ${s.reacted.move >= 0 ? '+' : ''}${s.reacted.move}¢ since` : ''}
        </p>
      </a>
    </article>
  );
}
function DevRow({ d, now }) {
  const tone = d.kind === 'advisory' ? 'warning' : d.kind === 'official' ? 'info' : 'neutral';
  return (
    <li className="rd-dev">
      <Badge tone={tone} size="sm">{d.kind === 'advisory' ? 'Advisory' : d.kind === 'official' ? 'Official' : `Tier ${d.tier}`}</Badge>
      <span className="rd-dev-t">{d.url && /^https?:/.test(d.url) ? <a href={d.url.replace(/#.*$/, '')} target="_blank" rel="noreferrer noopener">{d.title}</a> : d.title}</span>
      <span className="muted small">{d.sourceLabel || d.source} · {ago(now, d.originalAt)}{d.repeats > 1 ? ` · ${d.repeats} reports, ${d.outlets} outlets` : ''}{d.freshness === 'recycled' ? ' · recycled' : ''}</span>
    </li>
  );
}

// ---------------------------------------------------------------- Situation report
function SituationPage({ id }) {
  const now = useRealNow(30000);
  const { data, error, loading, retry } = useLab(RAPI.situation(id), 60000);
  useDiineTitle(data ? data.title : 'Situation');
  const crumbs = [{ label: 'Intelligence Radar', href: radarHref.board }, { label: data ? data.title : 'Situation' }];
  if (error && !data) return <><PageHeader title="Situation" crumbs={crumbs} /><Banner tone={error.status === 404 ? 'info' : 'danger'} title={error.status === 404 ? 'The Radar is not following this situation now.' : 'The Radar did not answer.'} actions={<Button size="sm" onClick={retry}>Retry</Button>}>{error.message}</Banner></>;
  if (loading || !data) return <><PageHeader title="Situation" crumbs={crumbs} /><Skeleton h={120} /><Skeleton h={300} /></>;
  const r = data.report;
  return (
    <>
      <PageHeader title={data.title} crumbs={crumbs} meta={<><StageBadge stage={data.stage} label={stageLabel(data.stages, data.stage)} /> <span className="muted small">{leanText(data.lean)} · updated {ago(now, data.computedAt)} · found {data.origin === 'market' ? 'market-first' : 'intelligence-first'}</span></>} />
      <section className="rd-hero" aria-label="Summary">
        <Level value={data.level} />
        <div className="rd-hero-txt">
          <p className="rd-what">{r.whatsHappening}</p>
          <p className="small muted">Reliability: {r.reliability.text}</p>
          {data.stageWhy && data.stageWhy.length ? <p className="small muted">Stage lowered: {data.stageWhy.join(' ')}</p> : null}
        </div>
      </section>
      {data.restricted && <Banner tone="info" title="Signal only">{data.notes[3]}</Banner>}
      <Panel title="Timeline" sub="News, official actions, trading, price moves and DIINE’s assessment, in order. Select a marker for details.">
        <Timeline tl={data.timeline} now={now} />
      </Panel>
      <div className="rd-two">
        <Panel title="Why DIINE is investigating">
          <ul className="lab-list">{r.whyInvestigating.map((t, i) => <li key={i}>{t}</li>)}</ul>
          {r.earliestSignal && <p className="small"><strong>Earliest signal</strong> ({GROUP_LABEL[r.earliestSignal.group]}, {fmtDateTimeShort(r.earliestSignal.at)}): {r.earliestSignal.text}</p>}
        </Panel>
        <Panel title="Evidence by independent kind" sub="Each kind counts once; price moves and trading on the same markets are discounted against each other.">
          <ul className="rd-groups">{Object.keys(GROUP_LABEL).map((g) => <li key={g} className={cx(data.independent.includes(g) && 'is-on')}><Icon n={GROUP_ICON[g]} size={14} /><span>{GROUP_LABEL[g]}</span><span className="rd-gbar" aria-hidden="true"><span style={{ width: `${Math.round(100 * (data.discounted[g] || 0))}%` }} /></span><span className="num small">{isNum(data.discounted[g]) ? data.discounted[g].toFixed(2) : DASH}</span></li>)}</ul>
        </Panel>
      </div>
      <Panel title="Unusual trading" sub="Public Polymarket trades and wallet histories. Addresses only: DIINE never links a wallet to a person. Kalshi trades are anonymous.">
        {data.wallets.length ? data.wallets.map((w) => <WalletBlock key={w.market} w={w} now={now} />) : <EmptyState compact title="No wallet analysis for this situation’s markets yet." />}
      </Panel>
      <Panel title="Public information" sub="Developments linked to this situation, earliest first. Tier 1: official; tier 2: established outlets.">
        {r.publicInformation.length ? <ul className="rd-devs">{r.publicInformation.map((d) => <DevRow key={d.id} d={{ ...d, originalAt: d.at, sourceLabel: d.source }} now={now} />)}</ul> : <EmptyState compact title="No public development found: activity without news." />}
      </Panel>
      <div className="rd-two">
        <Panel title="Supporting evidence"><ul className="lab-list small">{r.supporting.map((x, i) => <li key={i}><Badge size="sm" tone="neutral">{GROUP_LABEL[x.group]}</Badge> {x.text}</li>)}</ul></Panel>
        <Panel title="Contradicting evidence">{r.contradicting.length ? <ul className="lab-list small">{r.contradicting.map((x, i) => <li key={i}>{x.text}</li>)}</ul> : <p className="small muted">Nothing recorded points the other way. That is not proof: DIINE reads a limited set of sources.</p>}</Panel>
      </div>
      <Panel title="Affected markets and opportunity checks" sub="Whether a discrepancy is executable after fees and slippage, whether the market already moved, and whether the owner may trade it. Unusual activity is not a price discrepancy.">
        <Markets r={r} />
      </Panel>
      <Panel title="Skeptical review" sub="Questions every situation must answer before it can rise. A failing answer sends it back to Monitoring; two concerns lower it one stage.">
        <ul className="sx-rows rd-review">{r.review.map((q) => { const [ic, cls, word] = VERDICT[q.verdict] || VERDICT.unknown; return <li key={q.key} className={cls}><Icon n={ic} size={14} /><div><strong className="small">{q.q}</strong>{word && <span className="muted small"> {word}.</span>}<p className="small">{q.finding}</p></div></li>; })}</ul>
      </Panel>
      <div className="rd-two">
        <Panel title="What would invalidate it"><ul className="lab-list small">{r.invalidation.map((t, i) => <li key={i}>{t}</li>)}</ul></Panel>
        <Panel title="Forward test" sub="Frozen when the situation first reached a stage; graded when the market resolves.">
          {data.predictions.length ? <ul className="lab-list small">{data.predictions.map((p) => <li key={p.id}><StageBadge stage={p.stage} label={stageLabel(data.stages, p.stage)} /> {p.title}: <strong>{p.side === 'yes' ? 'Yes' : 'No'}</strong> at {fmtCentsAuto(p.side === 'yes' ? p.price : isNum(p.price) ? 100 - p.price : null)} {fmtDateTimeShort(p.at)}{p.restricted ? ' (accuracy only: signal-only market)' : ''} — {p.y == null ? 'open' : p.y === 1 ? 'won' : p.y === 0 ? 'lost' : 'void'}{p.review ? `. ${p.review.data.text}` : ''}</li>)}</ul> : <p className="small muted">No prediction yet: one is made when the situation first reaches Developing.</p>}
        </Panel>
      </div>
      {data.related && data.related.length ? <Panel title="Related situations"><ul className="lab-list small">{data.related.map((x) => <li key={x.id}><StageBadge stage={x.stage} label={stageLabel(data.stages, x.stage)} /> <a href={radarHref.situation(x.id)}>{x.title}</a> <span className="muted">level {x.level}</span></li>)}</ul></Panel> : null}
      <Panel title="Your feedback" sub="DIINE turns it into a hypothesis tested on later predictions; nothing changes unless the hypothesis holds and you apply it.">
        <RadarFeedback situation={data.id} tags={data.feedbackTags} markets={r.affectedMarkets} past={data.feedback} />
      </Panel>
    </>
  );
}
function WalletBlock({ w, now }) {
  const s = w.stats;
  return (
    <div className="rd-wallet">
      <h4 className="rd-wallet-t">{w.title}</h4>
      <p className="small muted">Last {Math.round((s.window.to - s.window.from) / 3600e3)} hours against the week before · {s.trades} trades · wallet histories for {isNum(s.coverage) ? `${Math.round(s.coverage * 100)}%` : DASH} of {w.side} buyers · analyzed {ago(now, w.analyzedAt)}{w.truncated ? ' · trade history truncated' : ''}</p>
      <Stats items={[['Yes buyers', `${fmtInt(s.buyers.yes)}`, `${fmtInt(s.fresh.yes)} new of ${fmtInt(s.looked.yes)} checked`], ['No buyers', `${fmtInt(s.buyers.no)}`, `${fmtInt(s.fresh.no)} new of ${fmtInt(s.looked.no)} checked`], ['New-account money', fmtUsd(w.side === 'Yes' ? s.freshUsd.yes : s.freshUsd.no, { compact: true }), `on ${w.side}`], ['Largest wallet', s.topWallet ? `${Math.round(s.topWallet.share * 100)}%` : DASH, 'of the side’s volume']]} />
      {w.signals.length ? <ul className="lab-list small">{w.signals.map((x) => <li key={x.key}><Badge size="sm" tone={x.strength >= 0.6 ? 'warning' : 'neutral'}>{x.label}</Badge> {x.text}</li>)}</ul> : <p className="small muted">No indicator above its baseline.</p>}
      {w.fresh && w.fresh.length ? (
        <details className="o-more"><summary>New accounts ({w.fresh.length})</summary>
          <div className="table-scroll"><table className="table table-compact"><caption className="sr-only">New accounts buying {w.side}</caption><thead><tr><th scope="col">Wallet</th><th scope="col">First trade here</th><th scope="col" className="num">Amount</th><th scope="col" className="num">Price</th></tr></thead>
            <tbody>{w.fresh.slice(0, 40).map((f) => <tr key={f.wallet + f.t}><td><a className="num" href={`#w-${f.wallet}`}>{shortAddr(f.wallet)}</a></td><td className="small">{fmtDateTimeShort(f.t)}</td><td className="num">{fmtUsd(f.usd)}</td><td className="num">{fmtCentsAuto(f.price)}</td></tr>)}</tbody></table></div>
        </details>
      ) : null}
    </div>
  );
}
function Markets({ r }) {
  const opp = new Map((r.opportunities || []).map((o) => [o.market, o]));
  if (!r.affectedMarkets.length) return <EmptyState compact title="No open market is linked to this situation." />;
  return (
    <div className="rd-mkts">
      {r.affectedMarkets.map((m) => {
        const o = opp.get(m.id);
        const [vk, ...t] = m.id.split(':');
        return (
          <article key={m.id} className="rd-mkt">
            <header className="rd-mkt-h">
              <VenueBadge venue={m.venue} />
              <a href={`#m-${vk}-${encodeURIComponent(t.join(':'))}`} className="rd-mkt-t">{m.title}</a>
              <Badge size="sm" tone={m.how === 'direct' ? 'accent' : 'neutral'}>{m.how === 'direct' ? 'Direct' : `Indirect: ${m.asset}`}</Badge>
              {m.restricted && <Badge size="sm" tone="muted">Signal only</Badge>}
              <span className="num small">{fmtCentsAuto(m.mid)}{isNum(m.ch24) ? ` (${m.ch24 > 0 ? '+' : ''}${m.ch24.toFixed(1)}¢ 24 h)` : ''}</span>
            </header>
            {m.why && <p className="small muted">{m.why} Economic reasoning, not validated by DIINE.</p>}
            {o ? (
              <>
                <p className="small"><strong>{o.side === 'yes' ? 'Yes' : 'No'}</strong> is the side the evidence points to · {o.kindLabel}</p>
                <ul className="rd-checks">{o.checks.map((c) => { const [ic, cls] = CHECK(c.ok); return <li key={c.key} className={cls}><Icon n={ic} size={13} /><span className="small"><strong>{c.label}.</strong> {c.text}</span></li>; })}</ul>
              </>
            ) : <p className="small muted">Not checked: no direction to check it against.</p>}
          </article>
        );
      })}
      {(r.marketReacted || []).map((x) => <p key={x.market} className="small"><strong>Has the market reacted?</strong> Since the earliest signal, {x.side === 'yes' ? 'Yes' : 'No'} on “{x.title}” went {x.from}¢ → {x.to}¢, {Math.round((x.covered || 0) * 100)}% of the way to certainty.</p>)}
    </div>
  );
}

// ---------------------------------------------------------------- Timeline
// Lanes of events over time, with the main market's price (on the side the evidence points to) above them.
function useWidth(ref, fallback = 900) {
  const [w, setW] = useState(fallback);
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver((es) => { for (const e of es) setW(Math.max(300, Math.round(e.contentRect.width))); });
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}
function Timeline({ tl, now }) {
  const box = useRef(null);
  const W = useWidth(box);
  const [range, setRange] = useState(() => ((tl.events || []).some((e) => e.t < now - 24 * 3600e3 && e.lane !== 'attention') ? '72h' : '24h'));
  const [on, setOn] = useState(() => new Set(LANES.map(([k]) => k)));
  const [sel, setSel] = useState(null);
  const span = { '24h': 24, '72h': 72, '7d': 168 }[range] * 3600e3;
  const t1 = now; const t0 = now - span;
  const evs = useMemo(() => (tl.events || []).filter((e) => e.t >= t0 && e.t <= t1 && on.has(e.lane)), [tl, t0, t1, on]);
  const lanes = LANES.filter(([k]) => on.has(k));
  const L = W < 520 ? 58 : 84; const R = 12; const PH = 90; const LH = 30;
  const H = PH + 18 + lanes.length * LH + 22;
  const x = (t) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
  const pts = (tl.price && tl.price.points || []).filter((p) => p.t >= t0 && isNum(p.mid)).map((p) => ({ t: p.t, v: tl.price.side === 'yes' ? p.mid : 100 - p.mid }));
  const vmin = pts.length ? Math.max(0, Math.min(...pts.map((p) => p.v)) - 5) : 0; const vmax = pts.length ? Math.min(100, Math.max(...pts.map((p) => p.v)) + 5) : 100;
  const y = (v) => 8 + (1 - (v - vmin) / Math.max(1, vmax - vmin)) * (PH - 16);
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const ticks = Array.from({ length: W < 520 ? 3 : 6 }, (_, i) => t0 + ((i + 0.5) / (W < 520 ? 3 : 6)) * (t1 - t0));
  const laneY = (k) => PH + 18 + lanes.findIndex(([x2]) => x2 === k) * LH + LH / 2;
  const toggle = (k) => setOn((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  // Markers closer than 10 px in the same lane are staggered up and down so each can be selected.
  const dy = new Map(); const last = {};
  for (const e of evs) { const px = x(e.t); const l = last[e.lane]; if (l && px - l.px < 10) { l.n++; dy.set(e, [0, -8, 8][l.n % 3]); } else { last[e.lane] = { px, n: 0 }; dy.set(e, 0); } }
  return (
    <div className="rd-tl" ref={box}>
      <div className="rd-tl-ctl">
        <Segmented label="Time range" value={range} onChange={setRange} options={[{ id: '24h', label: '24 h' }, { id: '72h', label: '72 h' }, { id: '7d', label: '7 days' }]} />
        <div className="rd-tl-lanes" role="group" aria-label="Lanes">{LANES.map(([k, label]) => <label key={k} className={cx('fb-chip', on.has(k) && 'is-on')}><input type="checkbox" checked={on.has(k)} onChange={() => toggle(k)} />{label}</label>)}</div>
      </div>
      <svg width={W} height={H} role="img" aria-label={`Timeline of ${evs.length} events${tl.price ? ` and the price of ${tl.price.title}` : ''}`} className="rd-tl-svg">
        <rect x={L} y={4} width={W - L - R} height={PH - 4} className="rd-tl-pbg" />
        {pts.length > 1 ? <path d={path} className="rd-tl-price" /> : <text x={L + 8} y={PH / 2} className="rd-tl-empty">No price history in this range</text>}
        <text x={L - 6} y={14} className="rd-tl-lab" textAnchor="end">{tl.price ? `${tl.price.side === 'yes' ? 'Yes' : 'No'} ${Math.round(vmax)}¢` : ''}</text>
        <text x={L - 6} y={PH - 4} className="rd-tl-lab" textAnchor="end">{tl.price ? `${Math.round(vmin)}¢` : ''}</text>
        {lanes.map(([k, label]) => <g key={k}><line x1={L} x2={W - R} y1={laneY(k)} y2={laneY(k)} className="rd-tl-lane" /><text x={L - 6} y={laneY(k) + 4} className="rd-tl-lab" textAnchor="end">{label}</text></g>)}
        {ticks.map((t) => <text key={t} x={x(t)} y={H - 6} className="rd-tl-lab" textAnchor="middle">{fmtDateTimeShort(t).replace(/ ET$/, '')}</text>)}
        {evs.map((e, i) => (
          <g key={i} className={cx('rd-tl-ev', `is-${e.lane}`, sel === e && 'is-sel')} transform={`translate(${x(e.t).toFixed(1)},${laneY(e.lane) + (dy.get(e) || 0)})`} tabIndex={0} role="button" aria-label={`${fmtDateTimeShort(e.t)}: ${e.title}`}
            onClick={() => setSel(e)} onKeyDown={(k) => { if (k.key === 'Enter' || k.key === ' ') { k.preventDefault(); setSel(e); } }}>
            {e.lane === 'diine' ? <rect x={-5} y={-5} width={10} height={10} transform="rotate(45)" /> : <circle r={e.lane === 'trading' || e.lane === 'official' ? 6 : 5} />}
            <line x1={0} x2={0} y1={-6} y2={-(laneY(e.lane) + (dy.get(e) || 0) - PH)} className="rd-tl-drop" />
          </g>
        ))}
      </svg>
      <div className="rd-tl-detail" aria-live="polite">
        {sel ? <p className="small"><strong>{fmtDateTimeShort(sel.t)}</strong> · {LANES.find(([k]) => k === sel.lane)[1]}{sel.seen && Math.abs(sel.seen - sel.t) > 30 * 60e3 ? ` (DIINE saw it ${fmtDateTimeShort(sel.seen)})` : ''}: {sel.url && /^https?:/.test(sel.url) ? <a href={sel.url.replace(/#.*$/, '')} target="_blank" rel="noreferrer noopener">{sel.title}</a> : sel.title}</p>
          : <p className="small muted">{evs.length} event{evs.length === 1 ? '' : 's'} in this range. Select one to read it.</p>}
      </div>
      <details className="o-more"><summary>All events as a list</summary><ol className="rd-tl-list small">{evs.slice().reverse().map((e, i) => <li key={i}><span className="num muted">{fmtDateTimeShort(e.t)}</span> <Badge size="sm" tone="neutral">{LANES.find(([k]) => k === e.lane)[1]}</Badge> {e.title}</li>)}</ol></details>
    </div>
  );
}

// ---------------------------------------------------------------- Feedback
function RadarFeedback({ situation, tags, markets, past }) {
  const { signedIn } = useOwner();
  const [sel, setSel] = useState([]); const [text, setText] = useState(''); const [market, setMarket] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(null); const [res, setRes] = useState(null);
  const toggle = (k) => setSel((s) => (s.includes(k) ? s.filter((x) => x !== k) : [...s, k]));
  const submit = async (e) => {
    e.preventDefault();
    if (!sel.length && !text.trim()) { setErr('Choose at least one option or write a comment.'); return; }
    setBusy(true); setErr(null);
    try { const r = await labFetch(RAPI.feedback, { method: 'POST', body: { situation, tags: sel, text, market: sel.includes('wrong-market') ? market : null } }); setRes(r); setSel([]); setText(''); } catch (x) { setErr(x.message); }
    setBusy(false);
  };
  return (
    <div className="fb">
      {!signedIn ? <OwnerSignIn compact note="Feedback is the owner’s: sign in with the owner password to give it." /> : (
        <form className="fb-form" onSubmit={submit}>
          <fieldset className="fb-chips"><legend className="sr-only">What do you think?</legend>{Object.entries(tags || {}).map(([k, label]) => <label key={k} className={cx('fb-chip', sel.includes(k) && 'is-on')}><input type="checkbox" checked={sel.includes(k)} onChange={() => toggle(k)} />{label}</label>)}</fieldset>
          {sel.includes('wrong-market') && <Field id="rd-fb-m" label="Which market does not belong?"><select id="rd-fb-m" className="select input-sm" value={market} onChange={(e) => setMarket(e.target.value)}><option value="">Choose…</option>{markets.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}</select></Field>}
          <Field id="rd-fb-t" label="In your own words" optional error={err}><textarea id="rd-fb-t" className="textarea" rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. The new accounts followed a viral post at 18:00; this was public by then." /></Field>
          <div className="row"><Button type="submit" size="sm" variant="primary" loading={busy} icon="send">Send to DIINE</Button></div>
        </form>
      )}
      {res && <Banner tone="success" title="Recorded">{res.text}{res.hypotheses && res.hypotheses.length ? <ul className="lab-list small">{res.hypotheses.map((h) => <li key={h.id}>{h.text}</li>)}</ul> : null}</Banner>}
      {past && past.length ? <details className="o-more"><summary>Earlier feedback ({past.length})</summary><ul className="lab-list small">{past.map((f) => <li key={f.id}>{fmtDateTimeShort(f.at)} · {(f.tags || []).map((t) => (tags && tags[t]) || t).join(', ')}{f.text ? ` — ${f.text}` : ''}</li>)}</ul></details> : null}
    </div>
  );
}

// ---------------------------------------------------------------- Validation
const pc = (x) => (isNum(x) ? `${Math.round(x * 100)}%` : DASH);
const ci2 = (a) => (a && isNum(a[0]) ? `${a[0]} to ${a[1]}` : 'too few');
function ValidationPage() {
  useDiineTitle('Radar forward test');
  const now = useRealNow(60000);
  const { signedIn } = useOwner();
  const { data, error, loading, retry } = useLab(RAPI.validation, 120000);
  const head = <PageHeader title="Forward test and replays" crumbs={[{ label: 'Intelligence Radar', href: radarHref.board }, { label: 'Forward test' }]} sub="Predicting, detecting first and profiting are measured separately. Predictions are frozen when made; replays use only data that existed at each moment." />;
  if (error && !data) return <>{head}<Banner tone="danger" title="The Radar did not answer." actions={<Button size="sm" onClick={retry}>Retry</Button>}>{error.message}</Banner></>;
  if (loading || !data) return <>{head}<SubNav view="validation" /><Skeleton h={200} /></>;
  const m = data.metrics; const a = m.all;
  const rows = (obj) => Object.entries(obj || {}).map(([k, v]) => <tr key={k}><th scope="row" className="small">{k}</th><td className="num">{v.n}</td><td className="num">{pc(v.hitRate)}</td><td className="num">{pc(v.implied)}</td><td className="num">{ci2(v.excessCi)}</td><td className="num">{v.tradable ? fmtUsd(v.pnlTotal) : DASH}</td><td className="num">{isNum(v.medianLeadHours) ? `${v.medianLeadHours} h` : DASH}</td></tr>);
  const table = (title, obj) => (Object.keys(obj || {}).length ? <div className="table-scroll"><table className="table table-compact"><caption className="rd-cap">{title}</caption><thead><tr><th scope="col">Group</th><th scope="col" className="num">Graded</th><th scope="col" className="num">Won</th><th scope="col" className="num">Priced</th><th scope="col" className="num">Excess (90%)</th><th scope="col" className="num">Sim. P&amp;L</th><th scope="col" className="num">Lead</th></tr></thead><tbody>{rows(obj)}</tbody></table></div> : null);
  const apply = async (id) => { try { await labFetch(RAPI.apply(id), { method: 'POST', body: {} }); retry(); } catch (e) { alertLike(e.message); } };
  return (
    <>
      {head}
      <SubNav view="validation" />
      <Banner tone={m.status.status === 'validated' ? 'success' : 'info'} title={m.status.status === 'validated' ? 'Validated' : m.status.status === 'testing' ? 'Testing' : 'Insufficient data'}>{m.status.text}</Banner>
      <Panel title="Forward test" sub={`Every prediction the Radar has made: ${fmtInt(m.predictions)} (${fmtInt(m.open)} open, ${fmtInt(m.graded)} graded, ${fmtInt(m.voided)} void). Simulated trades buy $${data.thresholds.stakeUsd} of the predicted side at the ask plus 1¢ slippage and fees, on markets the owner may trade only.`}>
        <Stats items={[['Predicted side won', pc(a.hitRate), a.hitCi ? `95% ${pc(a.hitCi[0])}–${pc(a.hitCi[1])}` : null], ['Prices implied', pc(a.implied)], ['Excess', isNum(a.excess) ? a.excess.toFixed(3) : DASH, `90% ${ci2(a.excessCi)}`], ['False-alarm rate', pc(a.falsePositiveRate)], ['Brier (market price)', isNum(a.brierMarket) ? a.brierMarket.toFixed(3) : DASH], ['Simulated P&L', fmtUsd(a.pnlTotal), `${fmtInt(a.tradable)} tradable · max drawdown ${fmtUsd(a.maxDrawdown)}`], ['Median lead', isNum(a.medianLeadHours) ? `${a.medianLeadHours} h` : DASH, 'prediction to resolution'], ['Median reaction', isNum(a.medianReactionHours) ? `${a.medianReactionHours} h` : DASH, 'to half the distance']]} />
        {table('By stage', m.byStage)}{table('By first kind of evidence (fastest source)', m.byFirstGroup)}{table('By leading trading indicator', m.bySignal)}{table('By situation type', m.byFamily)}{table('By venue', m.byVenue)}
        {m.graded ? <div className="table-scroll"><table className="table table-compact"><caption className="rd-cap">Calibration of the market’s price on flagged sides</caption><thead><tr><th scope="col">Price bucket</th><th scope="col" className="num">n</th><th scope="col" className="num">Priced</th><th scope="col" className="num">Won</th></tr></thead><tbody>{m.calibration.map((b) => <tr key={b.from}><th scope="row" className="small">{b.from}–{b.to}¢</th><td className="num">{b.n}</td><td className="num">{pc(b.priced)}</td><td className="num">{pc(b.won)}</td></tr>)}</tbody></table></div> : <p className="small muted">No prediction has resolved yet, so there are no accuracy, calibration or profit figures. They appear here as markets resolve.</p>}
      </Panel>
      <Panel title="Unbiased sample of resolved markets" sub="Resolved markets in the Radar’s scope, with and without a late repricing, replayed with only the data available at each checkpoint. This, not the famous cases, measures missed developments and false alarms.">
        <Stats items={[['Repricings replayed', fmtInt(data.sample.repricings)], ['Detected before', fmtInt(data.sample.detected), `recall ${pc(data.sample.recall)}`], ['Controls replayed', fmtInt(data.sample.controls)], ['False alarms', fmtInt(data.sample.falseAlarms), `rate ${pc(data.sample.falsePositiveRate)}`], ['Precision', pc(data.sample.precision)], ['Median lead', isNum(data.sample.medianLeadHours) ? `${data.sample.medianLeadHours} h` : DASH]]} />
        <p className="small muted">{data.sample.note}</p>
      </Panel>
      <Panel title="Historical cases" sub="Chosen because they are famous (hindsight): illustrations of what the detector would have seen, never counted toward validation.">
        {data.cases.length ? <div className="rd-cases">{data.cases.map((c) => <CaseRow key={c.id} c={c} />)}</div> : null}
        {data.pending.length ? <><h4 className="rc-h">Waiting to be replayed (one at a time, in production)</h4><ul className="lab-list small">{data.pending.map((c) => <li key={c.id}><strong>{c.title}</strong> — {c.summary} {c.refs.map((u, i) => <a key={u} href={u} target="_blank" rel="noreferrer noopener">[{i + 1}]</a>)}</li>)}</ul></> : null}
      </Panel>
      <Panel title="Post-resolution reviews">
        {data.reviews.length ? <ul className="lab-list small">{data.reviews.map((r) => <li key={r.id}><Badge size="sm" tone={r.data.y ? 'success' : 'danger'}>{r.data.quadrant}</Badge> {r.data.text}{r.data.fastestGroup ? ` Fastest signal: ${r.data.fastestGroup.label}.` : ''}</li>)}</ul> : <EmptyState compact title="No prediction has resolved yet." />}
      </Panel>
      <Panel title="Hypotheses from feedback" sub="Tested only on predictions made after the hypothesis was written. A supported hypothesis changes nothing until the owner applies it.">
        {data.hypotheses.length ? <ul className="lab-list small">{data.hypotheses.map((h) => <li key={h.id}><Badge size="sm" tone={h.status === 'supported' ? 'success' : h.status === 'not-supported' ? 'danger' : 'neutral'}>{h.status}</Badge> {h.text}{h.result && h.result.text ? <span className="muted"> {h.result.text}</span> : null}{h.applied_at ? <Badge size="sm" tone="accent">applied {fmtDateTimeShort(h.applied_at)}</Badge> : h.status === 'supported' && signedIn ? <Button size="sm" onClick={() => apply(h.id)}>Apply</Button> : null}</li>)}</ul> : <EmptyState compact title="No hypotheses yet. Feedback on a situation creates them." />}
      </Panel>
      <p className="small muted">Updated {ago(now, m.computedAt)}.</p>
    </>
  );
}
const alertLike = (msg) => { if (typeof console !== 'undefined') console.warn(msg); };
function CaseRow({ c }) {
  const d = c.detection && c.detection.developing;
  const traj = c.trajectory || [];
  const W = 160; const Hh = 28;
  const path = traj.map((p, i) => `${i ? 'L' : 'M'}${((i / Math.max(1, traj.length - 1)) * W).toFixed(1)},${(Hh - (p.level / 100) * Hh).toFixed(1)}`).join('');
  return (
    <article className="rd-case">
      <header className="rd-case-h"><strong>{c.title}</strong><Badge size="sm" tone={c.kind === 'false-positive' ? 'warning' : 'neutral'}>{c.kind === 'false-positive' ? 'False alarm case' : c.kind === 'suspected-leak' ? 'Suspected leak' : 'Suspected informed trading'}</Badge><Badge size="sm" tone={c.status === 'done' ? 'success' : 'muted'}>{c.status === 'done' ? 'Replayed' : c.status}</Badge></header>
      <p className="small muted">{c.caseSummary} {(c.refs || []).map((u, i) => <a key={u} href={u} target="_blank" rel="noreferrer noopener">[{i + 1}]</a>)}</p>
      <p className="small">{c.summary}{c.market && c.market.question ? ` Market: “${c.market.question}”${c.match ? ` (title match ${c.match})` : ''}.` : ''}</p>
      {c.status === 'done' && <div className="rd-case-m">
        {traj.length > 1 && <svg width={W} height={Hh} role="img" aria-label="Radar level over the 72 hours before the event" className="rd-case-spark"><path d={path} /></svg>}
        <span className="small">{d ? `Developing ${d.leadHours} h before, at ${fmtCentsAuto(d.price)}${d.sim ? `; $100 then → ${d.sim.pnlPer100 >= 0 ? '+' : ''}${fmtUsd(d.sim.pnlPer100)}` : ''}` : 'No detection before the event'} · event time {c.eventFrom === 'published' ? 'published' : 'from the repricing'} · ILS {isNum(c.ils) ? c.ils : DASH}</span>
      </div>}
      {c.warnings && c.warnings.length ? <p className="small muted">{c.warnings.join(' ')}</p> : null}
    </article>
  );
}

// ---------------------------------------------------------------- Sources
function SourcesPage() {
  useDiineTitle('Radar sources');
  const now = useRealNow(60000);
  const { data, error, loading, retry } = useLab(RAPI.sources, 120000);
  const head = <PageHeader title="Sources" crumbs={[{ label: 'Intelligence Radar', href: radarHref.board }, { label: 'Sources' }]} sub="Free, public sources, each with its own schedule and health. A failed source is reported as failed; nothing is filled in." />;
  if (error && !data) return <>{head}<Banner tone="danger" title="The Radar did not answer." actions={<Button size="sm" onClick={retry}>Retry</Button>}>{error.message}</Banner></>;
  if (loading || !data) return <>{head}<SubNav view="sources" /><Skeleton h={200} /></>;
  return (
    <>
      {head}
      <SubNav view="sources" />
      <Panel title="Monitored sources" sub={`Plus the research engine’s Federal Reserve, BLS and SEC feeds and GDELT articles. This cycle’s discovery country: ${data.rotation}.`}>
        <div className="table-scroll"><table className="table table-compact"><caption className="sr-only">Sources</caption><thead><tr><th scope="col">Source</th><th scope="col">Terms</th><th scope="col">Every</th><th scope="col" className="num">OK</th><th scope="col" className="num">Errors</th><th scope="col">Last success</th><th scope="col">What it can tell</th></tr></thead>
          <tbody>{Object.entries(data.sources).map(([k, s]) => <tr key={k}><th scope="row" className="small"><a href={s.url} target="_blank" rel="noreferrer noopener">{s.label}</a>{s.enabled === false ? <Badge size="sm" tone="muted">off</Badge> : null}<div className="muted small">Tier {s.tier}</div></th><td className="small">{s.license}<div className="muted">{s.cost}</div></td><td className="small">{s.everyMin} min</td><td className="num">{fmtInt(s.ok)}</td><td className="num">{fmtInt(s.errors)}</td><td className="small">{s.lastOkAt ? ago(now, s.lastOkAt) : 'never'}{s.lastError ? <div className="muted">Last error: {s.lastError.message}</div> : null}</td><td className="small">{s.reliability}</td></tr>)}</tbody></table></div>
      </Panel>
      <div className="rd-two">
        <Panel title="Travel advisories at Level 3 or 4">{data.advisories.length ? <ul className="lab-list small">{data.advisories.map((a) => <li key={a.key}><Badge size="sm" tone={a.level >= 4 ? 'danger' : 'warning'}>Level {a.level}</Badge> {a.key}{a.departure ? ` · ${a.departure}` : ''} · {a.publishedAt ? fmtDateTimeShort(a.publishedAt).replace(/,.*$/, '') : DASH}</li>)}</ul> : <EmptyState compact title="Not read yet." />}</Panel>
        <Panel title="Recent developments">{data.items.length ? <ul className="rd-devs">{data.items.slice(0, 30).map((d) => <DevRow key={d.id} d={d} now={now} />)}</ul> : <EmptyState compact title="None yet." />}</Panel>
      </div>
    </>
  );
}
