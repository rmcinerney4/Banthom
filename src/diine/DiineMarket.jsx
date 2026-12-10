// DIINE market workspace: score, evidence, chart with anomaly markers, trades, wallets, book and context.
import React from 'react';
import { Icon, Button, Badge, Panel, EmptyState, Banner, PageHeader, Skeleton, Tabs, TabPanel, VenueBadge, Delta, InfoTip, KeyValue } from '../ui/core.jsx';
import { PriceChart, OrderLadder } from '../charts/charts.jsx';
import { usePolled, useRealNow, LIVE_VENUES, venueName, marketHref, compareHref } from '../data/live.js';
import { useMedia } from '../lib/hooks.js';
import { fmtAge, fmtInt, fmtCents, fmtCentsAuto, fmtDateShort, fmtDateTimeShort, fmtTimeSec, fmtUntil, cx, isNum, DASH } from '../lib/format.js';
import { useTitle, usePageCrumbs } from '../terminal/kit.jsx';
import {
  DAPI, diineHref, LLM_ON, fmtUsd, fmtPct, shortAddr, polygonTx, ScoreBadge, ConfidenceBadge, TypeChips, ClassBadge,
  ResearchNote, SourceList, Cite,
} from './common.jsx';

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
  const v = LIVE_VENUES[venue];
  const row = data && data.row;
  const title = row ? (row.multi ? `${row.eventTitle}: ${row.label}` : row.eventTitle || row.label) : id;
  useTitle(`DIINE · ${title}`);
  usePageCrumbs([{ label: 'DIINE', href: diineHref.home }, { label: data ? 'Market analysis' : 'Analyzing…' }]);

  const refresh = async () => {
    setRefreshing(true);
    setRefreshErr(null);
    try { setForced(await fetchJSON(DAPI.market(venue, id, true))); } catch (e) { setRefreshErr(e); } finally { setRefreshing(false); }
  };

  if (!data) {
    if (error) {
      return (
        <div className="page-stack diine">
          <PageHeader title="Market analysis" crumbs={[{ label: 'DIINE', href: diineHref.home }, { label: 'Market' }]} />
          <EmptyState title={error.status === 404 ? 'Market not found.' : error.status === 429 ? 'Too many analyses at once.' : 'Couldn’t analyze this market.'}
            action={<><Button variant="secondary" icon="refresh-cw" onClick={retry}>Try again</Button> <Button variant="ghost" href={diineHref.home}>Back to DIINE</Button></>}>
            {error.message}
          </EmptyState>
        </div>
      );
    }
    return (
      <div className="page-stack diine" aria-busy="true">
        <PageHeader title="Analyzing market…" sub={`Fetching ${venueName(venue)} trades, seven days of hourly prices and the order book. This can take a few seconds.`}
          crumbs={[{ label: 'DIINE', href: diineHref.home }, { label: 'Market' }]} />
        <div className="grid">
          <div className="s-4"><Skeleton h={220} /></div>
          <div className="s-8"><Skeleton h={220} /></div>
          <div className="s-12"><Skeleton h={160} /></div>
        </div>
      </div>
    );
  }
  const a = data.assessment;
  return (
    <div className="page-stack diine">
      <PageHeader title={title} crumbs={[{ label: 'DIINE', href: diineHref.home }, { label: 'Market analysis' }]}
        meta={<>
          <VenueBadge venue={venue} full />
          {row && <Badge tone="muted">{row.category}</Badge>}
          <Badge tone="muted" icon="clock" tip={`Analyzed ${fmtDateTimeShort(data.analyzedAt)}`}>Analyzed {fmtAge(Math.max(0, Date.now() - data.analyzedAt))} ago</Badge>
        </>}
        actions={<>
          <Button variant="secondary" icon="refresh-cw" loading={refreshing} onClick={refresh}>Re-analyze</Button>
          <Button variant="ghost" href={marketHref(data.id)} iconRight="arrow-right">Market page</Button>
        </>} />
      {refreshErr && <Banner tone="warning" title="Couldn’t re-analyze.">{refreshErr.message}</Banner>}
      {error && <Banner tone="warning" icon="wifi-off" title="Connection lost.">Showing the analysis from {fmtTimeSec(data.analyzedAt)}. {error.message}</Banner>}
      {data.errors && data.errors.length > 0 && (
        <Banner tone="warning" title="Partial data.">Some sources didn’t answer, so the factors that need them are marked unavailable and confidence is lower: {data.errors.join(' · ')}</Banner>
      )}
      {!row && <Banner tone="info" title="This market isn’t in Banthom’s live snapshot.">It may have closed or be outside the categories Banthom loads. The analysis uses whatever the venue returned.</Banner>}

      <div className="grid">
        <ScorePanel a={a} data={data} />
        <Panel className="s-8" title="Price and flagged activity" level={2}
          sub={`${v ? v.name : venue} Yes ${venue === 'kalshi' ? 'midpoint' : 'price'}, hourly, last 7 days. Numbered markers show large trades and DIINE detections.`}>
          <ChartBlock data={data} />
        </Panel>

        <QuoteTiles row={row} a={a} />

        <Panel className="s-7" title="Why this score" level={2} sub="Each factor compares current activity with this market’s own recent history. Points are the factor’s contribution to the 0–100 score.">
          <FactorTable a={a} />
        </Panel>
        <Panel className="s-5" title="Explanation" level={2} sub={data.explanation.generatedBy === 'rules' ? 'Written by rules from the evidence on this page. Numbers in brackets point to the sources below.' : null}>
          <Explanation data={data} venue={venue} id={id} />
        </Panel>

        <Panel className="s-8" title="Trades" level={2} sub={tradeSub(data)}>
          <TradesBlock data={data} venue={venue} />
        </Panel>
        <Panel className="s-4" title="Daily traded value" level={2} sub="Last 7 days, from the trade tape.">
          <DailyBars days={data.trades.daily} />
        </Panel>

        <Panel className="s-7" title="Wallets in the last 24 hours" level={2}
          sub={venue === 'polymarket' ? 'Public Polygon addresses only. Banthom never shows Polymarket names, pseudonyms or bios and never guesses who is behind an address.' : null}>
          <WalletsBlock data={data} venue={venue} />
        </Panel>
        <Panel className="s-5" title="Order book" level={2} sub={data.book ? `Yes side. Fetched ${fmtTimeSec(data.book.observedAt)}; one snapshot, no history.` : null}>
          {data.book ? <OrderLadder book={data.book} unit={v ? v.sizeUnit : 'contracts'} /> : <EmptyState compact title="Order book unavailable.">The venue didn’t return a book for this market.</EmptyState>}
        </Panel>

        <Panel className="s-6" title="Timeline" level={2}>
          <Timeline items={data.timeline} venue={venue} />
        </Panel>
        <Panel className="s-6" title="Related markets and opportunities" level={2}>
          <Related data={data} />
        </Panel>
        <Panel className="s-12" title="Sources" level={2} sub="Public endpoints this analysis used, numbered as cited above.">
          <SourceList sources={data.sources} />
          {!data.newsSource && <p className="muted small">No news or announcement feed is connected, so DIINE cannot yet line activity up against public news.</p>}
        </Panel>
      </div>
      <ResearchNote />
    </div>
  );
}

function tradeSub(data) {
  const t = data.trades;
  return `${fmtInt(t.count7d)} trades in 7 days${t.truncated ? ' (the most recent pages only; older trades not loaded)' : ''}. ${data.venue === 'polymarket' ? 'Taker trades from Polymarket’s Data API; transaction hashes link to Polygonscan.' : 'Kalshi’s public tape has no account identifiers.'}`;
}

// ---------------------------------------------------------------- Score
function ScorePanel({ a, data }) {
  const state = a.signal ? ['warning', 'Research signal'] : a.score >= 25 ? ['info', 'Elevated'] : ['muted', 'Not flagged'];
  return (
    <Panel className="s-4 d-score-panel" title="DIINE Anomaly Score" level={2}>
      <div className="d-score-hero">
        <ScoreBadge score={a.score} size="lg" />
        <div className="d-score-side">
          <Badge tone={state[0]}>{state[1]}</Badge>
          <ConfidenceBadge level={a.confidence} />
        </div>
      </div>
      <KeyValue items={[
        ['Signal types', <TypeChips types={a.types} max={4} />],
        ['Data coverage', fmtPct(a.coverage * 100, 0), 'Share of the model’s weight that had usable data for this market.'],
        ['Direction', a.direction > 0 ? 'Buying Yes' : a.direction < 0 ? 'Buying No' : DASH, 'Net side of the large recent trades, or of 24-hour flow when there are none.'],
        ['First flagged', a.detectedAt ? fmtDateTimeShort(a.detectedAt) : 'Not flagged'],
        ['Factors without data', a.missing.length ? a.missing.map((m) => m.label).join(', ') : 'None'],
      ]} />
    </Panel>
  );
}

function QuoteTiles({ row, a }) {
  const items = [
    ['Probability', row ? fmtCentsAuto(row.mid) : DASH, row ? `Bid ${fmtCentsAuto(row.bid)} · ask ${fmtCentsAuto(row.ask)}` : null],
    ['24h change', row ? <Delta value={row.ch24} size="lg" /> : DASH, 'Yes midpoint'],
    ['24h volume', row ? fmtUsd(row.usd24, { compact: true }) : DASH, row && row.volUnit === 'ct' ? `${fmtInt(row.vol24)} contracts` : 'USDC'],
    ['Liquidity near the price', fmtUsd(a.liquidityUsd, { compact: true }), 'Resting orders within 5¢ of the best bid and ask'],
    ['Closes', row && row.closes ? fmtDateShort(row.closes) : DASH, row && row.closes ? fmtUntil(row.closes - Date.now()) : null],
  ];
  return (
    <div className="s-12 d-tiles">
      {items.map(([k, val, sub]) => (
        <div key={k} className="tile">
          <p className="tile-label">{k}</p>
          <p className="tile-value"><span>{val}</span></p>
          {sub && <p className="tile-sub">{sub}</p>}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Chart
function ChartBlock({ data }) {
  const mobile = useMedia('(max-width: 767px)');
  const h = data.history;
  if (!h || !h.points || !h.points.filter((p) => isNum(p.v)).length) return <EmptyState compact title="No price history.">The venue returned no prices for the last 7 days.</EmptyState>;
  const markers = h.markers.map((m) => ({ ...m, title: m.label }));
  return (
    <>
      <PriceChart series={[{ id: 'yes', label: 'Yes', points: h.points }]} from={h.from} to={h.to} height={mobile ? 220 : 300}
        markers={markers} yFormat={(x) => fmtCents(x, 0)} priceType="Yes price" source={venueName(data.venue)} ariaLabel="Yes price over the last 7 days with flagged activity" />
      {markers.length > 0 && (
        <ol className="d-markers">
          {markers.map((m, i) => (
            <li key={m.id}><span className={cx('d-marker-n', m.kind === 'detection' && 'is-detect')}>{i + 1}</span>{m.label}<span className="muted"> · {fmtDateTimeShort(m.t)}</span></li>
          ))}
        </ol>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Factors
function FactorTable({ a }) {
  const pts = Object.fromEntries(a.contributions.map((c) => [c.key, c.points]));
  const rows = [...a.factors].sort((x, y) => (y.available - x.available) || ((pts[y.key] || 0) - (pts[x.key] || 0)) || y.weight - x.weight);
  return (
    <ul className="d-factors">
      {rows.map((f) => (
        <li key={f.key} className={cx('d-factor', !f.available && 'is-off')}>
          <div className="d-factor-head">
            <span className="d-factor-name">{f.label}</span>
            {f.available ? (
              <>
                <span className="d-meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(f.strength * 100)} aria-label={`${f.label} strength`}>
                  <span style={{ width: `${Math.max(1, f.strength * 100)}%` }} />
                </span>
                <span className="d-factor-pts num" data-tip={`Weight ${Math.round(f.weight * 100)}% · data quality ${Math.round(f.quality * 100)}%`}>{isNum(pts[f.key]) ? `+${pts[f.key].toFixed(1)}` : '+0.0'}</span>
              </>
            ) : <Badge tone="muted" size="sm">No data</Badge>}
          </div>
          <p className="d-factor-detail">{f.available ? (f.detail || f.note || 'Within the usual range.') : f.reason}</p>
          {f.available && f.quality < 0.7 && <p className="d-factor-q muted">Data quality {Math.round(f.quality * 100)}%{f.note && f.detail ? ` · ${f.note}` : ''}</p>}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- Explanation
function Explanation({ data, venue, id }) {
  const e = data.explanation;
  const [ai, setAi] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const ask = async () => {
    setBusy(true);
    setErr(null);
    try { setAi(await fetchJSON(DAPI.explain(venue, id), { method: 'POST' })); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <div className="d-expl">
      <p className="d-expl-lead">{e.lead}</p>
      {e.points.length > 0 && (
        <ul className="d-bullets">
          {e.points.map((p) => <li key={p.factor}>{p.text}{p.retrospective ? ' (judged in hindsight)' : ''} {p.cites.map((n) => <Cite key={n} n={n} />)}</li>)}
        </ul>
      )}
      {e.caveats.length > 0 && (
        <>
          <h3 className="d-h3">Ordinary explanations to rule out</h3>
          <ul className="d-bullets d-bullets-muted">{e.caveats.map((c) => <li key={c}>{c}</li>)}</ul>
        </>
      )}
      <h3 className="d-h3">Limits of this analysis</h3>
      <ul className="d-bullets d-bullets-muted">{e.limits.map((c) => <li key={c}>{c}</li>)}</ul>
      {LLM_ON && (
        <div className="d-ai">
          {!ai && <Button size="sm" variant="secondary" icon="sparkles" loading={busy} onClick={ask}>Write a summary with Claude</Button>}
          {err && <p className="field-error"><Icon n="circle-alert" size={14} />{err.message}</p>}
          {ai && (
            <div className="d-ai-text" aria-live="polite">
              <p className="d-ai-label"><Icon n="sparkles" size={14} />AI summary from the evidence above · {ai.model}</p>
              {ai.text.split(/\n{2,}/).map((para, i) => <p key={i}>{withCites(para)}</p>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
function withCites(text) {
  const parts = String(text).split(/(\[\d+\])/g);
  return parts.map((p, i) => { const m = p.match(/^\[(\d+)\]$/); return m ? <Cite key={i} n={Number(m[1])} /> : <React.Fragment key={i}>{p}</React.Fragment>; });
}

// ---------------------------------------------------------------- Trades
function TradesBlock({ data, venue }) {
  const [tab, setTab] = useState('largest');
  const list = tab === 'largest' ? data.trades.largest : data.trades.recent;
  if (!data.trades.count7d) return <EmptyState compact title="No trades in the last 7 days.">{data.errors && data.errors.some((x) => x.startsWith('Trades')) ? 'The trade tape could not be fetched.' : 'Nothing has traded recently.'}</EmptyState>;
  const sizeUnit = venue === 'kalshi' ? 'contracts' : 'shares';
  return (
    <>
      <Tabs idBase="d-trades" value={tab} onChange={setTab} label="Trades" size="sm"
        tabs={[{ id: 'largest', label: 'Largest' }, { id: 'recent', label: 'Most recent' }]} />
      <TabPanel idBase="d-trades" id={tab} value={tab}>
        <div className="table-scroll">
          <table className="table table-compact d-trades">
            <caption className="sr-only">{tab === 'largest' ? 'Largest trades in the last 7 days' : 'Most recent trades'}</caption>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Bought</th>
                <th scope="col" className="num">Price</th>
                <th scope="col" className="num">Size</th>
                <th scope="col" className="num">Value</th>
                {tab === 'largest' && <th scope="col" className="num">Size vs usual<InfoTip text="Robust z-score of the trade’s dollar value (log scale) against this market’s trades in the last 7 days." label="Size vs usual" pos="bottom" /></th>}
                {venue === 'polymarket' && <th scope="col">Wallet</th>}
                {venue === 'polymarket' && <th scope="col">Tx</th>}
              </tr>
            </thead>
            <tbody>
              {list.map((t) => (
                <tr key={t.id} className={cx(t.flagged && 'd-flagged')}>
                  <td>{fmtDateTimeShort(t.t)}</td>
                  <td><span className={t.dir > 0 ? 'd-yes' : 'd-no'}>{t.dir > 0 ? 'Yes' : 'No'}</span>{t.flagged && <Badge tone="warning" size="sm">large</Badge>}{t.block && <Badge tone="muted" size="sm">block</Badge>}</td>
                  <td className="num">{fmtCentsAuto(t.price)}</td>
                  <td className="num">{fmtInt(t.size)} <span className="muted">{sizeUnit}</span></td>
                  <td className="num">{fmtUsd(t.usd)}</td>
                  {tab === 'largest' && <td className="num">{isNum(t.z) ? `${t.z > 0 ? '+' : ''}${t.z.toFixed(1)}` : DASH}</td>}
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
    return <EmptyState compact title="Not available for Kalshi.">Kalshi’s public trade data has no account identifiers, so DIINE can’t look at who traded. Wallet factors are left out of Kalshi scores and lower their confidence instead.</EmptyState>;
  }
  if (!data.wallets.length) return <EmptyState compact title="No wallets traded in the last 24 hours.">Older trades are in the trade list.</EmptyState>;
  return (
    <div className="table-scroll">
      <table className="table table-compact">
        <caption className="sr-only">Wallets by value traded in the last 24 hours</caption>
        <thead>
          <tr>
            <th scope="col">Address</th>
            <th scope="col" className="num">24h value</th>
            <th scope="col" className="num">Yes / No</th>
            <th scope="col" className="num">Trades</th>
            <th scope="col">Profile<InfoTip text="Checked only for wallets behind the largest trades: how long the wallet has been active, whether it was dormant, how many markets it has traded and how much of its 30-day trading was in this market." label="Profile" pos="bottom" /></th>
          </tr>
        </thead>
        <tbody>
          {data.wallets.map((w) => (
            <tr key={w.address}>
              <td><a className="mono" href={diineHref.wallet(w.address)}>{shortAddr(w.address)}</a></td>
              <td className="num">{fmtUsd(w.usd24)}</td>
              <td className="num">{fmtUsd(w.yesUsd, { compact: true })} / {fmtUsd(w.noUsd, { compact: true })}</td>
              <td className="num">{fmtInt(w.trades24)}</td>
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
  if (isNum(p.gapDays) && p.gapDays >= 30) bits.push(['warning', `idle ${Math.round(p.gapDays)} d before`]);
  if (isNum(p.marketsTraded)) bits.push([p.narrow >= 0.5 ? 'warning' : 'muted', `${fmtInt(p.marketsTraded)} ${p.marketsTraded === 1 ? 'market' : 'markets'}`]);
  if (isNum(p.focusShare)) bits.push([p.focus >= 0.5 ? 'warning' : 'muted', `${Math.round(p.focusShare * 100)}% here`]);
  if (!bits.length) return <span className="muted">No profile data</span>;
  return <span className="d-traits">{bits.map(([tone, t]) => <Badge key={t} tone={tone} size="sm">{t}</Badge>)}</span>;
}

// ---------------------------------------------------------------- Timeline and related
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
          <a className="small" href={compareHref(pair.id)}>Compare</a>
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
              <li key={s.id} className="d-rel-item"><a href={diineHref.market(s.id)}>{s.label}</a><span className="num">{fmtCentsAuto(s.mid)}</span><Delta value={s.ch24} /></li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
