// DIINE opportunity detail: legs, depth, fees, net payoff, capital, lockup, risks and settlement compatibility.
import React from 'react';
import { Icon, Button, Badge, Panel, EmptyState, Banner, PageHeader, Skeleton, VenueBadge, KeyValue, InfoTip } from '../ui/core.jsx';
import { usePolled, useRealNow, venueName } from '../data/live.js';
import { fmtAge, fmtInt, fmtCentsAuto, fmtDateShort, fmtTimeSec, cx, isNum, DASH } from '../lib/format.js';
import { DAPI, diineHref, fmtUsd, fmtPct, fmtDays, ClassBadge, CLASS_HELP, ConfidenceBadge, ResearchNote, useDiineTitle, bMarket, bCompare, bEvent, useLive, UrgencyBadge, FairValue } from './common.jsx';

const KIND = { pair: 'Kalshi–Polymarket pair', basket: 'Outcome set on one venue', lag: 'Cross-venue lag', value: 'Single market, directional' };

function BriefPanel({ o }) {
  const b = o.brief;
  if (!b) return null;
  const t = b.time || {};
  return (
    <Panel title="At a glance" level={2} className="o-brief">
      <p className="o-what">{b.what}</p>
      <p className="o-why">{b.why}</p>
      <dl className="o-brief-grid">
        <div><dt>Market probability</dt><dd>{b.marketProb ? b.marketProb.text : DASH}</dd></div>
        <div><dt>Fair probability</dt><dd>{b.fair ? <><span className="num">{b.fair.cents.toFixed(1)}%</span> Yes <span className="muted small">(90% {b.fair.lo.toFixed(1)}–{b.fair.hi.toFixed(1)}%). {b.fair.basis}</span></> : <span className="muted">Not estimated for {o.kind === 'value' ? 'this market' : 'hedged sets: they pay the same whichever way the question resolves'}.</span>}</dd></div>
        <div><dt>Net return</dt><dd>{b.net && isNum(b.net.usd) ? <><span className={cx('num', b.net.usd > 0 ? 'pos' : 'neg')}>{fmtUsd(b.net.usd, { cents: true })}</span> after fees ({fmtPct(b.net.pct, 2)}{isNum(b.net.annualizedPct) ? `, ${fmtPct(b.net.annualizedPct, 1)} a year` : ''})</> : b.net && b.net.expected ? <><span className="num">{b.net.perContractCents.toFixed(1)}¢</span> expected per contract ({fmtPct(b.net.pct, 1)} of the cost), under the model</> : <span className="muted">None at current prices.</span>}</dd></div>
        <div><dt>Liquidity</dt><dd>{b.liquidity ? b.liquidity.text : DASH}</dd></div>
        <div><dt>Time sensitivity <UrgencyBadge time={t} /></dt><dd>{t.text}</dd></div>
        <div><dt>Confidence <ConfidenceBadge level={b.confidence.label} /></dt><dd>
          <ul className="o-checks">{b.confidence.checks.map((c) => <li key={c.text} className={c.ok ? 'is-ok' : 'is-no'}><Icon n={c.ok ? 'circle-check' : 'circle-x'} size={14} /><span>{c.text}</span></li>)}</ul>
          <span className="muted small">{b.confidence.basis}</span></dd></div>
      </dl>
      {b.evidence && b.evidence.length > 0 && <><h3 className="d-h3">Evidence</h3><ul className="d-bullets">{b.evidence.map((x) => <li key={x}>{x}</li>)}</ul></>}
      <h3 className="d-h3">Steps to evaluate or execute</h3>
      <ol className="o-steps">{b.steps.map((x) => <li key={x}>{x}</li>)}</ol>
      <p className="muted small">Banthom never places orders; these are checks for a person to make.</p>
      {b.links && b.links.length > 0 && <p className="o-links">{b.links.map((l) => <Button key={l.href} size="sm" variant="ghost" href={l.href} target="_blank" rel="noopener noreferrer" iconRight="external-link">{l.label}</Button>)}</p>}
    </Panel>
  );
}

function ValueModel({ o }) {
  const v = o.value;
  const c = o.calibration || {};
  if (!v) return null;
  return (
    <Panel className="s-6" title="Model estimate" level={2} sub="From the calibration model for this venue: price and time to close only.">
      <KeyValue items={[
        ['Side', v.side === 'yes' ? 'Yes' : 'No'],
        ['Fair probability (Yes)', <FairValue fair={v.fair} mid={o.markets[0] && o.markets[0].mid} />],
        ['Cost to buy', `${fmtCentsAuto(v.priceCents)} + ${v.feeCents.toFixed(2)}¢ fee = ${fmtCentsAuto(v.costCents)}`],
        ['Modeled edge', <span className={cx('num', v.edgeCents > 0 ? 'pos' : 'neg')}>{v.edgeCents.toFixed(2)}¢ (90% {v.edgeLo.toFixed(2)} to {v.edgeHi.toFixed(2)}¢)</span>],
        ['Draws with a positive edge', `${Math.round(v.posteriorPositive * 100)}%`, 'Share of 2,000 draws from the model’s parameter uncertainty (Monte Carlo) in which fair value exceeds the cost. Conditional on the model being right in form; not the chance this bet wins.'],
        ['Out-of-sample record', c.oosMarkets ? `Brier ${c.brierMarket} → ${c.brierModel} on ${fmtInt(c.oosMarkets)} markets; simulated bets ${(c.meanReturn * 100).toFixed(1)}% per dollar (90% ${(c.returnsLo * 100).toFixed(1)} to ${(c.returnsHi * 100).toFixed(1)}%, ${fmtInt(c.bets)} bets)` : DASH],
        ['Depth', o.depthText || DASH],
      ]} />
    </Panel>
  );
}

export function DiineOpportunity({ id }) {
  const { data: o, error, loading, retry } = usePolled(DAPI.opportunity(id), 60000, { keep: true });
  useLive(['cycle', 'opportunity'], (type, d) => { if (type === 'cycle' || (d && d.id === id)) retry(); });
  const now = useRealNow();
  useDiineTitle(`${o ? o.title : 'Opportunity'}`);
  const crumbs = [{ label: 'Arbitrage', href: diineHref.arbitrage }, { label: 'Opportunity' }];
  if (!o) {
    return (
      <div className="page-stack diine">
        <PageHeader title="Opportunity" crumbs={crumbs} />
        {error ? (
          <EmptyState title={error.status === 404 ? 'This opportunity is no longer listed.' : 'Couldn’t load this opportunity.'}
            action={<><Button variant="secondary" href={diineHref.opportunities}>All opportunities</Button>{error.status !== 404 && <Button variant="ghost" icon="refresh-cw" onClick={retry}>Try again</Button>}</>}>
            {error.status === 404 ? 'Opportunities are re-checked every scan cycle and drop out when the prices no longer support them.' : error.message}
          </EmptyState>
        ) : loading ? <Skeleton h={240} /> : null}
      </div>
    );
  }
  const d = o.detail || {};
  const best = d.best;
  const age = Math.max(0, now - o.evaluatedAt);
  return (
    <div className="page-stack diine">
      <PageHeader title={o.title} crumbs={crumbs}
        meta={<><ClassBadge cls={o.class} label={o.classLabel} /><Badge tone="muted">{KIND[o.kind]}</Badge>{o.venues.map((v) => <VenueBadge key={v} venue={v} full />)}<Badge tone={age > 5 * 60e3 ? 'warning' : 'muted'} icon="clock">Checked {fmtAge(age)} ago</Badge></>}
        actions={o.pairId ? <Button variant="secondary" href={bCompare(o.pairId)} iconRight="arrow-right">Compare the pair</Button> : o.eventId ? <Button variant="secondary" href={bEvent(o.eventId.split(':')[0], o.eventId.split(':').slice(1).join(':'))} iconRight="arrow-right">Event page</Button> : null} />
      <Banner tone={o.class === 'arbitrage' ? 'info' : 'warning'} icon="shield" title={o.class === 'arbitrage' ? 'Modeled, not guaranteed.' : o.class === 'value' ? 'A statistical, directional estimate.' : 'Not a confirmed arbitrage.'}>
        {CLASS_HELP[o.class]} Prices were read {fmtTimeSec(o.evaluatedAt)} and may already have moved. Banthom never places orders.
      </Banner>
      <BriefPanel o={o} />
      {o.summary && <Panel title="Summary" level={2}><p className="f-summary">{o.summary}</p></Panel>}
      <div className="grid">
        {o.kind === 'value' && <ValueModel o={o} />}
        {o.kind !== 'value' && <Panel className="s-5" title="Economics" level={2} sub={best ? `${best.name}, at the depth in the books when checked.` : 'No set of orders was profitable after fees at the time of the check.'}>
          <KeyValue items={[
            ['Sets the books can fill', best ? fmtInt(best.sets) : DASH, 'One set is one share or contract on every leg. Filling stops where the next set would cost more than it pays after fees.'],
            ['Payout if it settles as modeled', best ? fmtUsd(best.payoutUsd, { cents: true }) : DASH],
            ['Cost of the orders', best ? fmtUsd(best.costUsd, { cents: true }) : DASH],
            ['Taker fees (modeled)', best ? fmtUsd(best.feesUsd, { cents: true }) : DASH, 'Kalshi: 7% × contracts × price × (1 − price), rounded up to the cent, times the series multiplier. Polymarket: the market’s fee rate × shares × price × (1 − price). Makers pay nothing on either venue.'],
            ['Net after fees', <span className={cx(isNum(o.netUsd) && (o.netUsd > 0 ? 'pos' : 'neg'))}>{fmtUsd(o.netUsd, { cents: true })}</span>],
            ['Capital required', fmtUsd(o.capitalUsd, { cents: true })],
            ['Return on capital', fmtPct(o.returnPct, 2)],
            ['Annualized', <>{fmtPct(o.annualizedPct, 1)}{o.beatsRiskFree === false ? <span className="o-flag"> below Treasury bills</span> : o.beatsRiskFree ? <span className="muted"> above Treasury bills</span> : null}</>, 'Return scaled to a year over the lockup (at least one day), compared with 3-month Treasury bills: capital locked up here earns nothing else. Ignores the cost of moving money.'],
            ['Capital locked until', o.lockupDays != null ? `${fmtDays(o.lockupDays)} (latest close)` : DASH],
            ['Maximum loss', fmtUsd(o.maxLossUsd, { cents: true }), 'If the legs settle differently from what the model assumes (for example the two venues resolve the question differently), every leg can lose.'],
            ['Confidence', <ConfidenceBadge level={o.confidence} />],
          ]} />
        </Panel>}
        {o.kind !== 'value' && <Panel className="s-7" title="Legs" level={2} sub="What each order would buy, at which prices, and its fee.">
          {best && best.legs ? <Legs o={o} best={best} /> : <LegsTop o={o} />}
        </Panel>}
        <Panel className="s-6" title="Settlement compatibility" level={2}>
          <p>{o.compatibility}</p>
          {o.kind === 'pair' && <p className="muted small">A pair only hedges if both venues resolve the question the same way. Read both rulebooks: deadlines, data sources and edge cases (postponements, ties, revisions) often differ.</p>}
          {o.kind === 'basket' && isNum(d.sumBidsCents) && <p className="muted small">Top-of-book Yes bids across the {d.outcomes} outcomes sum to {fmtCentsAuto(d.sumBidsCents)}; asks sum to {fmtCentsAuto(d.sumAsksCents)}.</p>}
          <ul className="d-rel-list">
            {o.markets.map((m) => (
              <li key={m.id} className="d-rel-item">
                <VenueBadge venue={m.venue} />
                <a href={bMarket(m.id)}>{m.multi ? `${m.eventTitle}: ${m.label}` : m.eventTitle || m.label}</a>
                <span className="num">{fmtCentsAuto(m.bid)} / {fmtCentsAuto(m.ask)}</span>
                <span className="muted small">closes {m.closes ? fmtDateShort(m.closes) : DASH}</span>
                <a className="small" href={diineHref.market(m.id)}>DIINE</a>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel className="s-6" title="Risks and restrictions" level={2}>
          <ul className="d-bullets">{o.risks.map((r) => <li key={r}>{r}</li>)}</ul>
        </Panel>
        {d.strategies && d.strategies.length > 1 && (
          <Panel className="s-12" title="Strategies checked" level={2}>
            <div className="table-scroll">
              <table className="table table-compact">
                <caption className="sr-only">Every strategy DIINE checked for this opportunity</caption>
                <thead><tr><th scope="col">Strategy</th><th scope="col" className="num">Top-of-book cost<InfoTip text="The best price of every leg added up, before fees and depth." label="Top-of-book cost" pos="bottom" /></th><th scope="col" className="num">With fees<InfoTip text="The same set with each leg’s taker fee per unit added, before per-order rounding." label="With fees" pos="bottom" /></th><th scope="col" className="num">Sets</th><th scope="col" className="num">Fees</th><th scope="col" className="num">Net</th></tr></thead>
                <tbody>
                  {d.strategies.map((s) => (
                    <tr key={s.name}>
                      <td>{s.name}</td>
                      <td className="num">{isNum(s.topCostCents) ? fmtCentsAuto(s.topCostCents) : DASH}</td>
                      <td className="num">{isNum(s.allInCents) ? fmtCentsAuto(s.allInCents) : DASH}</td>
                      <td className="num">{s.sets ? fmtInt(s.sets) : '0'}</td>
                      <td className="num">{s.sets ? fmtUsd(s.feesUsd, { cents: true }) : DASH}</td>
                      <td className={cx('num', isNum(s.netUsd) && (s.netUsd > 0 ? 'pos' : 'neg'))}>{s.sets ? fmtUsd(s.netUsd, { cents: true }) : <span className="muted">{s.reason || 'Not profitable'}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        )}
      </div>
      <ResearchNote>Opportunity figures are models built from public order books and the venues’ published fee formulas. They are not offers, advice or a promise of profit.</ResearchNote>
    </div>
  );
}

function legLabel(o, i, best) {
  if (o.kind === 'pair') {
    const leg = best.legs[i];
    const m = o.markets.find((x) => x.venue === leg.venue) || o.markets[i];
    return { venue: leg.venue, side: leg.side, market: m };
  }
  const side = /Buy No/.test(best.name) ? 'no' : 'yes';
  return { venue: o.venues[0], side, market: o.markets[i] };
}

function Legs({ o, best }) {
  return (
    <div className="table-scroll">
      <table className="table table-compact">
        <caption className="sr-only">Order legs</caption>
        <thead><tr><th scope="col">Venue</th><th scope="col">Buy</th><th scope="col">Market</th><th scope="col" className="num">Avg price</th><th scope="col" className="num">Quantity</th><th scope="col" className="num">Cost</th><th scope="col" className="num">Fee</th></tr></thead>
        <tbody>
          {best.legs.map((l, i) => {
            const x = legLabel(o, i, best);
            return (
              <tr key={i}>
                <td><VenueBadge venue={x.venue} /></td>
                <td><span className={x.side === 'yes' ? 'd-yes' : 'd-no'}>{x.side === 'yes' ? 'Yes' : 'No'}</span></td>
                <td>{x.market ? (x.market.multi || o.kind === 'basket' ? x.market.label : x.market.eventTitle || x.market.label) : DASH}
                  {l.fills && l.fills.length > 1 && <span className="muted small d-fills"> · {l.fills.map((f) => `${fmtInt(f.size)} @ ${fmtCentsAuto(f.price)}`).join(', ')}</span>}</td>
                <td className="num">{fmtCentsAuto(l.avgPrice)}</td>
                <td className="num">{fmtInt(l.qty)}</td>
                <td className="num">{fmtUsd(l.costUsd, { cents: true })}</td>
                <td className="num">{fmtUsd(l.feeUsd, { cents: true })}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function LegsTop({ o }) {
  return (
    <>
      <p className="muted">No hedged set was profitable after spreads and fees, so there are no order sizes to show. Current quotes:</p>
      <ul className="d-rel-list">
        {o.markets.map((m) => (
          <li key={m.id} className="d-rel-item"><VenueBadge venue={m.venue} /><span>{m.multi ? m.label : m.eventTitle || m.label}</span><span className="num">bid {fmtCentsAuto(m.bid)} · ask {fmtCentsAuto(m.ask)}</span></li>
        ))}
      </ul>
    </>
  );
}
