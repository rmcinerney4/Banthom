// DIINE market workspace: what DIINE found and why, the six scores with their parts, the price chart with
// the examined window and repricings, evidence and ordinary explanations, positions, wallets, book,
// timeline, related markets, the pricing check and sources.
import React from 'react';
import { Icon, Button, Badge, Panel, EmptyState, Banner, PageHeader, Skeleton, Tabs, TabPanel, VenueBadge, InfoTip } from '../ui/core.jsx';
import { PriceChart, OrderLadder } from '../charts/charts.jsx';
import { usePolled, useRealNow, LIVE_VENUES, venueName } from '../data/live.js';
import { useMedia } from '../lib/hooks.js';
import { fmtAge, fmtInt, fmtCents, fmtCentsAuto, fmtDateShort, fmtDateTimeShort, fmtTimeSec, cx, isNum, DASH } from '../lib/format.js';
import {
  DAPI, diineHref, LLM_ON, fmtUsd, shortAddr, polygonTx, ClassBadge, ActivityBadge, Dimensions, PriorityPill, PricingCheck, Meter,
  SourceList, Cite, useDiineTitle, bMarket, bCompare, FairValue,
} from './common.jsx';
import { FindingFacts } from './DiineHome.jsx';

const { useState } = React;

async function fetchJSON(url, opts = {}) {
  const res = await fetch(url, { cache: 'no-store', headers: { accept: 'application/json' }, ...opts });
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) { const e = new Error((body && body.error) || `Request failed (${res.status})`); e.status = res.status; throw e; }
  return body;
}

export function DiineMarket({ venue, id }) {
  const [refreshing, setRefreshing] = useState(false);
  const { data: polled, error, retry } = usePolled(DAPI.market(venue, id), 5 * 60e3, { keep: true });
  const [forced, setForced] = useState(null);
  const data = forced && polled && forced.analyzedAt > polled.analyzedAt ? forced : polled || forced;
  const [refreshErr, setRefreshErr] = useState(null);
  const row = data && data.row;
  const title = row ? (row.multi ? `${row.eventTitle}: ${row.label}` : row.eventTitle || row.label) : id;
  useDiineTitle(`${title}`);
  const crumbs = [{ label: 'Findings', href: diineHref.findings }, { label: 'Market analysis' }];

  const refresh = async () => {
    setRefreshing(true);
    setRefreshErr(null);
    try { setForced(await fetchJSON(DAPI.market(venue, id, true))); } catch (e) { setRefreshErr(e); } finally { setRefreshing(false); }
  };

  if (!data) {
    if (error) {
      return (
        <div className="page-stack diine">
          <PageHeader title="Market analysis" crumbs={crumbs} />
          <EmptyState title={error.status === 404 ? 'Market not found.' : error.status === 429 ? 'Too many analyses at once.' : 'Couldn’t analyze this market.'}
            action={<><Button variant="secondary" icon="refresh-cw" onClick={retry}>Try again</Button> <Button variant="ghost" href={diineHref.home}>Back to DIINE</Button></>}>
            {error.message}
          </EmptyState>
        </div>
      );
    }
    return (
      <div className="page-stack diine" aria-busy="true">
        <PageHeader title="Analyzing market…" sub={`Fetching ${venueName(venue)} trades, seven days of hourly prices, the order book and the market’s state. This can take a few seconds.`} crumbs={crumbs} />
        <div className="grid">
          <div className="s-8"><Skeleton h={220} /></div>
          <div className="s-4"><Skeleton h={220} /></div>
          <div className="s-12"><Skeleton h={160} /></div>
        </div>
      </div>
    );
  }
  const f = data.finding;
  const ex = f.pick ? data.analysis[f.pick] : null;
  return (
    <div className="page-stack diine">
      <PageHeader title={title} crumbs={crumbs}
        meta={<>
          <ActivityBadge cls={f.cls} label={f.classLabel} />
          <span className="f-pattern">{f.patternLabel}</span>
          <VenueBadge venue={venue} full />
          {row && <Badge tone="muted">{row.category}</Badge>}
          <Badge tone="muted" icon="clock" tip={`Analyzed ${fmtDateTimeShort(data.analyzedAt)}`}>Analyzed {fmtAge(Math.max(0, Date.now() - data.analyzedAt))} ago</Badge>
        </>}
        actions={<>
          <Button variant="secondary" icon="refresh-cw" loading={refreshing} onClick={refresh}>Re-analyze</Button>
          <Button variant="ghost" href={data.url} target="_blank" rel="noopener noreferrer" iconRight="external-link">{venueName(venue)}</Button>
          <Button variant="ghost" href={bMarket(data.id)} iconRight="arrow-right">Banthom</Button>
        </>} />
      {refreshErr && <Banner tone="warning" title="Couldn’t re-analyze.">{refreshErr.message}</Banner>}
      {error && <Banner tone="warning" icon="wifi-off" title="Connection lost.">Showing the analysis from {fmtTimeSec(data.analyzedAt)}. {error.message}</Banner>}
      {data.errors && data.errors.length > 0 && <Banner tone="warning" title="Partial data.">Some sources didn’t answer, so checks that need them are marked unavailable and reliability is lower: {data.errors.join(' · ')}</Banner>}
      {!row && <Banner tone="info" title="This market isn’t in Banthom’s live snapshot.">It may have closed or be outside the markets Banthom loads. The analysis uses whatever the venue returned.</Banner>}

      <div className="grid">
        <Panel className="s-8" title="What DIINE found" level={2}>
          <p className="f-signal">{f.headline}</p>
          <p className="f-summary">{f.summary}</p>
          <FindingFacts r={f} prices={f.prices} />
          {f.state && f.state.reasons && f.state.reasons.length > 0 && <p className="small muted d-state"><Icon n="info" size={14} />Market state: {f.state.state.replace('-', ' ')}. {f.state.reasons.join(' ')}</p>}
          <h3 className="d-h3">Risk factors</h3>
          <ul className="d-bullets d-bullets-muted">{f.risks.map((x) => <li key={x}>{x}</li>)}</ul>
          <h3 className="d-h3">Fair probability</h3>
          <p><FairValue fair={f.fair} mid={f.mid} /></p>
          <h3 className="d-h3">Pricing check</h3>
          <PricingCheck pricing={data.pricing} />
          <AiSummary venue={venue} id={id} />
        </Panel>
        <Panel className="s-4 d-scores" title="Scores" level={2} sub="Indices from 0 to 100 for ranking evidence. None is a probability.">
          <Dimensions dims={f.dims} parts={{ reliability: f.parts && f.parts.reliability, quality: f.parts && f.parts.quality }} />
          {f.cls === 'suspicious' && <p className="small">Priority <PriorityPill value={f.dims.priority} /> among current findings.</p>}
          <AnomalyParts ex={ex} />
          <p className="small muted d-legacy">Previous model (0.1): score {data.legacy.score}{data.legacy.signal ? ', listed as a signal' : ', not a signal'}.<InfoTip text="Model 0.1 averaged nine fixed-weight factors and flagged 40+. It is kept running for comparison on the Model page." label="Previous model" /></p>
        </Panel>

        <Panel className="s-12" title="Price, positions and repricings" level={2}
          sub={`${LIVE_VENUES[venue] ? LIVE_VENUES[venue].name : venue} Yes ${venue === 'kalshi' ? 'midpoint' : 'price'}, hourly, last 7 days. Shaded: the window of positions examined and each repricing DIINE found. Numbered markers: the largest positions and DIINE detections.`}>
          <ChartBlock data={data} />
        </Panel>

        <Panel className="s-6" title="Evidence" level={2} sub="Each line compares this market with its own history; strength runs from 0 to 100.">
          <Lines data={data} kind="lines" />
        </Panel>
        <Panel className="s-6" title="Ordinary explanations checked" level={2} sub="Each one found raises the false-positive risk. Higher means more of the activity is explained.">
          <Lines data={data} kind="fp" />
        </Panel>
        {data.news && <Panel className="s-12" title="News coverage around this market" level={2}
          sub={data.news.query ? `Articles from the GDELT DOC 2.0 API whose titles contain at least two of “${data.news.terms.join(', ')}”, with the time each was first seen. Matching is by keywords, so check the articles themselves.` : null}>
          <NewsTimeline data={data} />
        </Panel>}

        <Panel className="s-8" title="Positions" level={2} sub={tradeSub(data)}>
          <TradesBlock data={data} venue={venue} />
        </Panel>
        <Panel className="s-4" title="Daily traded value" level={2} sub="Last 7 days, from the trade tape.">
          <DailyBars days={data.trades.daily} />
        </Panel>

        <Panel className="s-7" title="Wallets in the last 24 hours" level={2}
          sub={venue === 'polymarket' ? 'Public Polygon addresses only, by potential payout. Banthom never shows Polymarket names, pseudonyms or bios and never guesses who is behind an address.' : null}>
          <WalletsBlock data={data} venue={venue} />
        </Panel>
        <Panel className="s-5" title="Order book" level={2} sub={data.book ? `Yes side. Fetched ${fmtTimeSec(data.book.observedAt)}; one snapshot, no history.` : null}>
          {data.book ? <OrderLadder book={data.book} unit={LIVE_VENUES[venue] ? LIVE_VENUES[venue].sizeUnit : 'contracts'} /> : <EmptyState compact title="Order book unavailable.">The venue didn’t return a book for this market.</EmptyState>}
        </Panel>

        <Panel className="s-6" title="Timeline" level={2}>
          <Timeline items={data.timeline} venue={venue} />
        </Panel>
        <Panel className="s-6" title="Related markets and opportunities" level={2}>
          <Related data={data} />
        </Panel>
        <Panel className="s-12" title="Sources" level={2} sub="Public endpoints this analysis used, numbered as cited.">
          <SourceList sources={data.sources} />
          {!data.newsSource && <p className="muted small">No news or announcement feed is connected, so DIINE can’t line activity up against public announcements. It checks the public signals it can see instead: the other venue, the rest of the event, live games and scheduled times.</p>}
        </Panel>
      </div>
    </div>
  );
}

function tradeSub(data) {
  const t = data.trades;
  return `${fmtInt(t.count7d)} fills in 7 days, rebuilt into ${fmtInt(t.orders7d)} orders${t.truncated ? ' (most recent pages only; older trades not loaded)' : ''}. ${data.venue === 'polymarket' ? 'Polymarket: fills in one transaction by one wallet are one order. Transaction hashes link to Polygonscan.' : 'Kalshi: fills with the same timestamp and side are one order; the public tape has no account identifiers.'}`;
}

function AnomalyParts({ ex }) {
  if (!ex || ex.empty) return null;
  const size = ex.lines.size;
  return (
    <details className="d-details">
      <summary>How the anomaly score was built</summary>
      <p className="small">Size strength <span className="num">{Math.round((size.strength || 0) * 100)}</span> × (35 + 65 × corroboration <span className="num">{Math.round(ex.corroboration * 100)}</span>) = <span className="num">{ex.anomaly}</span>.{isNum(size.econ) && size.econ < 1 ? ` Size is scaled by the economic weight of the stake (${Math.round(size.econ * 100)}%).` : ''} Corroboration combines lead, wallet, co-timed wallets, concentration and flow (each line below), so size alone stays under 35.</p>
      <p className="small">False-positive risk <span className="num">{Math.round(ex.fpRisk * 100)}</span> combines the ordinary explanations found, each counted once.</p>
    </details>
  );
}

function AiSummary({ venue, id }) {
  const [ai, setAi] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  if (!LLM_ON) return null;
  const ask = async () => {
    setBusy(true);
    setErr(null);
    try { setAi(await fetchJSON(DAPI.explain(venue, id), { method: 'POST' })); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <div className="d-ai">
      {!ai && <Button size="sm" variant="secondary" icon="sparkles" loading={busy} onClick={ask}>Write a summary with Claude</Button>}
      {err && <p className="field-error"><Icon n="circle-alert" size={14} />{err.message}</p>}
      {ai && (
        <div className="d-ai-text" aria-live="polite">
          <p className="d-ai-label"><Icon n="sparkles" size={14} />AI summary from the evidence on this page · {ai.model}</p>
          {ai.text.split(/\n{2,}/).map((para, i) => <p key={i}>{withCites(para)}</p>)}
        </div>
      )}
    </div>
  );
}
function withCites(text) {
  const parts = String(text).split(/(\[\d+\])/g);
  return parts.map((p, i) => { const m = p.match(/^\[(\d+)\]$/); return m ? <Cite key={i} n={Number(m[1])} /> : <React.Fragment key={i}>{p}</React.Fragment>; });
}

// ---------------------------------------------------------------- Chart
function ChartBlock({ data }) {
  const mobile = useMedia('(max-width: 767px)');
  const h = data.history;
  if (!h || !h.points || !h.points.filter((p) => isNum(p.v)).length) return <EmptyState compact title="No price history.">The venue returned no prices for the last 7 days.</EmptyState>;
  const markers = h.markers.map((m) => ({ ...m, title: m.label }));
  return (
    <>
      <PriceChart series={[{ id: 'yes', label: 'Yes', points: h.points }]} from={h.from} to={h.to} height={mobile ? 220 : 300} bands={h.bands || []}
        markers={markers} yFormat={(x) => fmtCents(x, 0)} priceType="Yes price" source={venueName(data.venue)} ariaLabel="Yes price over the last 7 days with positions and repricings" />
      {markers.length > 0 && (
        <ol className="d-markers">
          {markers.map((m, i) => (
            <li key={m.id}><span className={cx('d-marker-n', m.kind === 'detection' && 'is-detect')}>{i + 1}</span>{m.label}<span className="muted"> · {fmtDateTimeShort(m.t)}</span></li>
          ))}
        </ol>
      )}
      {(h.bands || []).length > 0 && <p className="muted small"><span className="f-key f-key-focus" />positions examined <span className="f-key f-key-move" />repricing (log-odds move above {data.analysis.repricingThreshold ?? '—'}× the market’s hourly volatility, corrected for the number of windows scanned)</p>}
      {h.pair && <p className="muted small">The matching {h.pair.venue} market’s prices were fetched for the cross-venue checks.</p>}
    </>
  );
}

// ---------------------------------------------------------------- Evidence lines
function Lines({ data, kind }) {
  const { retro, live } = data.analysis;
  const exs = [retro && !retro.empty ? ['retro', 'Before the repricing', retro] : null, live && !live.empty ? ['live', 'Live window', live] : null].filter(Boolean);
  const [tab, setTab] = useState(data.finding.pick && exs.some(([k]) => k === data.finding.pick) ? data.finding.pick : exs[0] ? exs[0][0] : null);
  if (!exs.length) return <EmptyState compact title="No positioning to examine.">No trades in the windows DIINE examines, or a resolution is under way.</EmptyState>;
  const cur = (exs.find(([k]) => k === tab) || exs[0])[2];
  const items = Object.values(kind === 'fp' ? cur.fp : cur.lines);
  const body = (
    <ul className="d-factors">
      {items.map((l) => (
        <li key={l.key} className={cx('d-factor', !l.available && 'is-off')}>
          <div className="d-factor-head">
            <span className="d-factor-name">{l.label}</span>
            {l.available ? (
              <>
                <Meter value={(l.strength || 0) * 100} tone={kind === 'fp' ? 'info' : (l.strength || 0) >= 0.5 ? 'warning' : 'accent'} label={`${l.label} strength`} />
                <span className="d-factor-pts num">{Math.round((l.strength || 0) * 100)}</span>
              </>
            ) : <Badge tone="muted" size="sm">Not available</Badge>}
          </div>
          <p className="d-factor-detail">{l.text}</p>
        </li>
      ))}
    </ul>
  );
  return (
    <>
      {exs.length > 1 && <Tabs idBase={`d-${kind}`} value={tab} onChange={setTab} label="Window" size="sm" tabs={exs.map(([k, label]) => ({ id: k, label }))} />}
      {exs.length > 1 ? <TabPanel idBase={`d-${kind}`} id={tab} value={tab}>{body}</TabPanel> : body}
      {kind === 'lines' && <p className="small muted">Window: {fmtDateTimeShort(cur.focus[0])} to {fmtDateTimeShort(Math.min(cur.focus[1], data.analyzedAt))} · compared with {fmtInt(cur.baseline.units)} positions in {cur.baseline.windows} earlier windows of the same length{cur.baseline.tailWeak ? ' (a small sample)' : ''}.</p>}
    </>
  );
}

// ---------------------------------------------------------------- Positions
function TradesBlock({ data, venue }) {
  const [tab, setTab] = useState('largest');
  const list = tab === 'largest' ? data.trades.largest : data.trades.recent;
  if (!data.trades.count7d) return <EmptyState compact title="No trades in the last 7 days.">{data.errors && data.errors.some((x) => x.startsWith('Trades')) ? 'The trade tape could not be fetched.' : 'Nothing has traded recently.'}</EmptyState>;
  const names = data.finding.names || { yes: 'Yes', no: 'No' };
  return (
    <>
      <Tabs idBase="d-trades" value={tab} onChange={setTab} label="Orders" size="sm"
        tabs={[{ id: 'largest', label: 'Largest by potential payout' }, { id: 'recent', label: 'Most recent' }]} />
      <TabPanel idBase="d-trades" id={tab} value={tab}>
        <div className="table-scroll">
          <table className="table table-compact d-trades">
            <caption className="sr-only">{tab === 'largest' ? 'Largest orders in the last 7 days by potential payout' : 'Most recent orders'}</caption>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Bought</th>
                <th scope="col" className="num">Avg price</th>
                <th scope="col" className="num">Cost</th>
                <th scope="col" className="num">Potential gain<InfoTip text="What the order wins if the side it bought wins: shares × (100¢ − price paid)." label="Potential gain" pos="bottom" /></th>
                {venue === 'polymarket' && <th scope="col">Wallet</th>}
                {venue === 'polymarket' && <th scope="col">Tx</th>}
              </tr>
            </thead>
            <tbody>
              {list.map((t) => (
                <tr key={`${t.id}-${t.t}`} className={cx(t.flagged && 'd-flagged')}>
                  <td>{fmtDateTimeShort(t.t)}</td>
                  <td><span className={t.dir > 0 ? 'd-yes' : 'd-no'}>{t.dir > 0 ? names.yes : names.no}</span>{t.flagged && <Badge tone="warning" size="sm">examined</Badge>}{t.block && <Badge tone="muted" size="sm">block</Badge>}{t.prints > 1 && <span className="muted small"> {t.prints} fills</span>}</td>
                  <td className="num">{fmtCentsAuto(t.price)}</td>
                  <td className="num">{fmtUsd(t.usd)}</td>
                  <td className="num">{fmtUsd(t.gain)}</td>
                  {venue === 'polymarket' && <td>{t.wallet ? <a href={diineHref.wallet(t.wallet)} className="mono">{shortAddr(t.wallet)}</a> : DASH}</td>}
                  {venue === 'polymarket' && <td>{polygonTx(t.tx) ? <a href={polygonTx(t.tx)} target="_blank" rel="noopener noreferrer" aria-label="Transaction on Polygonscan"><Icon n="external-link" size={14} /></a> : DASH}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </TabPanel>
    </>
  );
}

function DailyBars({ days }) {
  if (!days || !days.length) return <p className="muted">No data.</p>;
  const max = Math.max(1, ...days.map((d) => d.usd));
  return (
    <ul className="d-days" aria-label="Traded value per day">
      {days.map((d) => (
        <li key={d.t}>
          <span className="d-day-label">{fmtDateShort(d.t)}</span>
          <span className="d-day-bar"><span style={{ width: `${Math.max(d.usd ? 2 : 0, (d.usd / max) * 100)}%` }} /></span>
          <span className="d-day-val num">{fmtUsd(d.usd, { compact: true })}</span>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- Wallets
function WalletsBlock({ data, venue }) {
  if (venue !== 'polymarket') {
    return <EmptyState compact title="Not available for Kalshi.">Kalshi’s public trade data has no account identifiers, so DIINE can’t tell one trader from many. Wallet checks are marked unavailable for Kalshi and lower its data reliability instead.</EmptyState>;
  }
  if (!data.wallets.length) return <EmptyState compact title="No wallets traded in the last 24 hours.">Older positions are in the list of orders.</EmptyState>;
  return (
    <div className="table-scroll">
      <table className="table table-compact">
        <caption className="sr-only">Wallets by potential payout bought in the last 24 hours</caption>
        <thead>
          <tr>
            <th scope="col">Address</th>
            <th scope="col" className="num">Cost, 24 h</th>
            <th scope="col" className="num">Potential gain</th>
            <th scope="col" className="num">Yes / No cost</th>
            <th scope="col">Profile<InfoTip text="Fetched only for wallets behind the positions DIINE examines: how long the wallet has been active, whether it was idle, how many markets it has traded and how much of its 30-day trading was here." label="Profile" pos="bottom" /></th>
          </tr>
        </thead>
        <tbody>
          {data.wallets.map((w) => (
            <tr key={w.address}>
              <td><a className="mono" href={diineHref.wallet(w.address)}>{shortAddr(w.address)}</a></td>
              <td className="num">{fmtUsd(w.usd24)}</td>
              <td className="num">{fmtUsd(w.gain24)}</td>
              <td className="num">{fmtUsd(w.yesUsd, { compact: true })} / {fmtUsd(w.noUsd, { compact: true })}</td>
              <td>{w.profile ? <WalletTraits p={w.profile} /> : <span className="muted">Not profiled</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function WalletTraits({ p }) {
  const bits = [];
  if (isNum(p.ageDays)) bits.push([p.fresh >= 0.5 ? 'warning' : 'muted', `${p.ageDays < 1 ? '<1' : Math.round(p.ageDays)} d old`]);
  if (isNum(p.gapDays) && p.gapDays >= 14) bits.push(['warning', `idle ${Math.round(p.gapDays)} d before`]);
  if (isNum(p.marketsTraded)) bits.push([p.narrow >= 0.5 ? 'warning' : 'muted', `${fmtInt(p.marketsTraded)} ${p.marketsTraded === 1 ? 'market' : 'markets'}`]);
  if (isNum(p.focusShare)) bits.push([p.focus >= 0.5 ? 'warning' : 'muted', `${Math.round(p.focusShare * 100)}% here`]);
  if (!bits.length) return <span className="muted">No profile data</span>;
  return <span className="d-traits">{bits.map(([tone, t]) => <Badge key={t} tone={tone} size="sm">{t}</Badge>)}</span>;
}

// ---------------------------------------------------------------- Timeline and related
function NewsTimeline({ data }) {
  const n = data.news;
  if (n.error) return <EmptyState compact title="News couldn’t be checked.">{n.error}</EmptyState>;
  if (!n.query) return <EmptyState compact title="Not searched.">{n.skipped || 'Too few distinctive words in the title.'}</EmptyState>;
  if (!n.articles || !n.articles.length) return <EmptyState compact title="No matching coverage.">No articles matching these keywords in the window checked. Absence of matches isn’t proof that nothing was published.</EmptyState>;
  const ex = data.analysis && (data.finding.pick === 'retro' ? data.analysis.retro : data.finding.pick === 'live' ? data.analysis.live : null);
  const t0 = ex && ex.top ? ex.top.t0 : null;
  return (
    <ul className="f-news f-news-wide">
      {n.articles.map((a) => (
        <li key={a.url}>
          <span className="num muted">{fmtDateTimeShort(a.t)}</span>
          {isNum(t0) && <Badge tone={a.t < t0 ? 'info' : 'muted'} size="sm">{a.t < t0 ? `${fmtAge(t0 - a.t)} before the positions` : `${fmtAge(a.t - t0)} after the positions`}</Badge>}
          <a href={a.url} target="_blank" rel="noopener noreferrer nofollow">{a.title}</a>
          <span className="muted small">{a.domain}</span>
        </li>
      ))}
    </ul>
  );
}

function Timeline({ items, venue }) {
  const now = useRealNow();
  if (!items || !items.length) return <p className="muted">Nothing notable in the last 7 days.</p>;
  return (
    <ol className="d-timeline">
      {items.map((it, i) => (
        <li key={i} className={cx('d-tl', `d-tl-${it.kind}`, it.t > now && 'is-future')}>
          <span className="d-tl-dot" aria-hidden="true" />
          <span className="d-tl-time">{fmtDateTimeShort(it.t)}</span>
          <span className="d-tl-text">{it.text}{venue === 'polymarket' && polygonTx(it.tx) ? <> · <a href={polygonTx(it.tx)} target="_blank" rel="noopener noreferrer">transaction<Icon n="external-link" size={12} /></a></> : null}</span>
        </li>
      ))}
    </ol>
  );
}

function Related({ data }) {
  const { pair, siblings } = data.related;
  return (
    <div className="d-related">
      <h3 className="d-h3">Same question on the other venue</h3>
      {pair ? (
        <p className="d-rel-item">
          <VenueBadge venue={pair.other.venue} />
          <a href={diineHref.market(pair.other.id)}>{pair.other.multi ? `${pair.other.eventTitle}: ${pair.other.label}` : pair.other.eventTitle || pair.other.label}</a>
          <span className="num">{fmtCentsAuto(pair.other.mid)}</span>
          <Badge tone={pair.status === 'verified' ? 'success' : 'muted'} size="sm">{pair.status === 'verified' ? 'Verified pair' : 'Suggested pair'}</Badge>
          <a className="small" href={bCompare(pair.id)}>Compare</a>
        </p>
      ) : <p className="muted small">No paired market found.</p>}
      {data.opportunities.length > 0 && (
        <>
          <h3 className="d-h3">Opportunities involving this market</h3>
          <ul className="d-rel-list">
            {data.opportunities.map((o) => (
              <li key={o.id} className="d-rel-item"><ClassBadge cls={o.class} label={o.classLabel} /><a href={diineHref.opportunity(o.id)}>{o.title}</a>{isNum(o.netUsd) && <span className="num">{fmtUsd(o.netUsd, { cents: true })} net</span>}</li>
            ))}
          </ul>
        </>
      )}
      {siblings.length > 0 && (
        <>
          <h3 className="d-h3">Other outcomes in this event</h3>
          <ul className="d-rel-list">
            {siblings.map((s) => (
              <li key={s.id} className="d-rel-item"><a href={diineHref.market(s.id)}>{s.label}</a><span className="num">{fmtCentsAuto(s.mid)}</span></li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
