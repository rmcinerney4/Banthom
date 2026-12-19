// DIINE opportunity detail: legs, depth, fees, net payoff, capital, lockup, risks and settlement compatibility.
import React from 'react';
import { Icon, Button, Badge, Panel, EmptyState, Banner, PageHeader, Skeleton, VenueBadge, KeyValue, InfoTip } from '../ui/core.jsx';
import { usePolled, useRealNow, venueName } from '../data/live.js';
import { fmtAge, fmtInt, fmtCentsAuto, fmtDateShort, fmtTimeSec, cx, isNum, DASH } from '../lib/format.js';
import { DAPI, diineHref, fmtUsd, fmtPct, fmtDays, ClassBadge, CLASS_HELP, ConfidenceBadge, ResearchNote, useDiineTitle, bMarket, bCompare, bEvent } from './common.jsx';

const KIND = { pair: 'Kalshi–Polymarket pair', basket: 'Outcome set on one venue', lag: 'Cross-venue lag' };

export function DiineOpportunity({ id }) {
  const { data: o, error, loading, retry } = usePolled(DAPI.opportunity(id), 60000, { keep: true });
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
      <Banner tone={o.class === 'arbitrage' ? 'info' : 'warning'} icon="shield" title={o.class === 'arbitrage' ? 'Modeled, not guaranteed.' : 'Not a confirmed arbitrage.'}>
        {CLASS_HELP[o.class]} Prices were read {fmtTimeSec(o.evaluatedAt)} and may already have moved. Banthom never places orders.
      </Banner>
      {o.summary && <Panel title="Summary" level={2}><p className="f-summary">{o.summary}</p></Panel>}
      <div className="grid">
        <Panel className="s-5" title="Economics" level={2} sub={best ? `${best.name}, at the depth in the books when checked.` : 'No set of orders was profitable after fees at the time of the check.'}>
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
        </Panel>
        <Panel className="s-7" title="Legs" level={2} sub="What each order would buy, at which prices, and its fee.">
          {best && best.legs ? <Legs o={o} best={best} /> : <LegsTop o={o} />}
        </Panel>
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
