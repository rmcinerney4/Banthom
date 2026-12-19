// DIINE wallet page: one public Polymarket address, its public activity and the markets DIINE analyzed it in.
// Only the address is shown. Names, pseudonyms and bios from Polymarket profiles are never displayed.
import React from 'react';
import { Icon, Button, Badge, Panel, EmptyState, Banner, PageHeader, Skeleton, KeyValue } from '../ui/core.jsx';
import { usePolled } from '../data/live.js';
import { useCopy } from '../lib/hooks.js';
import { useStore } from '../store.jsx';
import { fmtInt, fmtCentsAuto, fmtDateShort, fmtDateTimeShort, fmtTimeSec, cx, isNum, DASH } from '../lib/format.js';
import { DAPI, diineHref, fmtUsd, shortAddr, polygonTx, polygonAddr, ActivityBadge, ResearchNote, useDiineTitle } from './common.jsx';

export function DiineWallet({ address }) {
  const a = String(address).toLowerCase();
  const { data, error, loading, retry } = usePolled(DAPI.wallet(a), 5 * 60e3, { keep: true });
  const copy = useCopy();
  const { toast } = useStore();
  useDiineTitle(`Wallet ${shortAddr(a)}`);
  const header = (
    <PageHeader title={<span className="mono d-addr">{a}</span>} crumbs={[{ label: 'Findings', href: diineHref.findings }, { label: 'Wallet' }]}
      sub="A public Polymarket proxy wallet on Polygon. DIINE shows the address and its public on-chain trading only; it never infers who controls a wallet."
      actions={<>
        <Button variant="secondary" icon="copy" onClick={async () => toast((await copy(a)) ? 'Address copied.' : 'Couldn’t copy. Select the address and copy it instead.')}>Copy address</Button>
        <Button variant="ghost" href={polygonAddr(a)} target="_blank" rel="noopener noreferrer" iconRight="external-link">Polygonscan</Button>
      </>} />
  );
  if (!data) {
    return (
      <div className="page-stack diine">
        {header}
        {error ? (
          <EmptyState title={error.status === 503 ? 'Polymarket data is switched off.' : 'Couldn’t load this wallet.'} action={<Button variant="secondary" icon="refresh-cw" onClick={retry}>Try again</Button>}>{error.message}</EmptyState>
        ) : loading ? <div className="grid"><div className="s-4"><Skeleton h={200} /></div><div className="s-8"><Skeleton h={200} /></div></div> : null}
      </div>
    );
  }
  const known = data.known !== false;
  return (
    <div className="page-stack diine">
      {header}
      {error && <Banner tone="warning" icon="wifi-off" title="Couldn’t refresh.">Showing data fetched {fmtTimeSec(data.observedAt)}.</Banner>}
      {data.error && <Banner tone="warning" title="Partial data.">{data.error}</Banner>}
      {!known && <Banner tone="info" title="No Polymarket profile statistics for this address.">It may never have traded on Polymarket, or only through another address.</Banner>}
      <div className="grid">
        <Panel className="s-4" title="Summary" level={2} sub={`From Polymarket’s Data API, fetched ${fmtTimeSec(data.observedAt)}.`}>
          <KeyValue items={[
            ['First seen', data.firstSeen ? fmtDateShort(data.firstSeen) : DASH, 'Polymarket’s join date for the profile, or the earliest trade found.'],
            ['Markets traded', isNum(data.marketsTraded) ? fmtInt(data.marketsTraded) : DASH, 'Distinct markets, as reported by Polymarket.'],
            ['Traded, last 30 days', fmtUsd(data.recentTradeUsd), data.recentTruncated ? 'Lower bound: only the most recent 1,000 trades were read.' : null],
            ['All-time profit and loss', fmtUsd(data.allTimePnl), 'As reported by Polymarket.'],
            ['Biggest win', fmtUsd(data.biggestWin)],
          ]} />
        </Panel>
        <Panel className="s-8" title="Markets DIINE analyzed with this wallet" level={2} sub="From DIINE’s recent analyses only; not a full history.">
          {!data.diineMarkets || !data.diineMarkets.length ? <EmptyState compact title="None recently.">DIINE keeps the last 60 market analyses in memory.</EmptyState> : (
            <div className="table-scroll">
              <table className="table table-compact">
                <caption className="sr-only">Markets DIINE analyzed in which this wallet traded</caption>
                <thead><tr><th scope="col">Market</th><th scope="col">Classification</th><th scope="col">Positions DIINE examined</th></tr></thead>
                <tbody>
                  {data.diineMarkets.map((m) => (
                    <tr key={m.marketId}>
                      <td><a href={diineHref.market(m.marketId)}>{m.eventTitle && m.eventTitle !== m.label ? `${m.eventTitle}: ${m.label}` : m.label}</a></td>
                      <td><ActivityBadge cls={m.cls} label={m.classLabel} size="sm" /></td>
                      <td>{m.positions.length ? m.positions.map((t) => <span key={`${t.t}-${t.kind}`} className="d-largeline">{t.dir > 0 ? 'Yes' : 'No'} {fmtUsd(t.usd)} at {fmtCentsAuto(t.vwap)} · {fmtDateTimeShort(t.t)}{isNum(t.share) ? ` · ${Math.round(t.share * 100)}% of that side’s buying` : ''}{polygonTx(t.tx) && <> · <a href={polygonTx(t.tx)} target="_blank" rel="noopener noreferrer" aria-label="Transaction on Polygonscan"><Icon n="external-link" size={12} /></a></>}</span>) : <span className="muted">Traded here, but not among the positions examined</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        <Panel className="s-12" title="Open positions" level={2}>
          <Positions rows={data.open} empty="No open positions." />
        </Panel>
        <Panel className="s-12" title="Recent activity" level={2} sub={data.activityMore ? 'The most recent 100 events.' : null}>
          {!data.activity.length ? <EmptyState compact title="No public activity found." /> : (
            <div className="table-scroll">
              <table className="table table-compact">
                <caption className="sr-only">Recent public activity</caption>
                <thead><tr><th scope="col">Time</th><th scope="col">Type</th><th scope="col">Market</th><th scope="col">Side</th><th scope="col" className="num">Price</th><th scope="col" className="num">Value</th><th scope="col">Tx</th></tr></thead>
                <tbody>
                  {data.activity.map((r, i) => (
                    <tr key={`${r.tx}-${i}`}>
                      <td>{fmtDateTimeShort(r.t)}</td>
                      <td>{r.type.toLowerCase()}</td>
                      <td>{r.marketId ? <a href={diineHref.market(r.marketId)}>{r.title || 'Market'}</a> : r.title || DASH}</td>
                      <td>{r.side ? `${r.side === 'BUY' ? 'Buy' : 'Sell'} ${r.outcome}` : DASH}</td>
                      <td className="num">{fmtCentsAuto(r.price)}</td>
                      <td className="num">{fmtUsd(r.usd)}</td>
                      <td>{polygonTx(r.tx) ? <a href={polygonTx(r.tx)} target="_blank" rel="noopener noreferrer" aria-label="Transaction on Polygonscan"><Icon n="external-link" size={14} /></a> : DASH}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        <Panel className="s-12" title="Closed positions" level={2}>
          <Positions rows={data.closed} empty="No closed positions." closed />
        </Panel>
      </div>
      <ResearchNote>A wallet appearing here means only that it traded in a market DIINE analyzed. New, dormant or single-market wallets are common for ordinary reasons (a new user, a separate wallet per strategy, a market maker). Nothing on this page suggests who controls the address or that it did anything wrong.</ResearchNote>
    </div>
  );
}

function Positions({ rows, empty, closed }) {
  if (!rows || !rows.length) return <p className="muted">{empty}</p>;
  return (
    <div className="table-scroll">
      <table className="table table-compact">
        <caption className="sr-only">{closed ? 'Closed positions' : 'Open positions'}</caption>
        <thead>
          <tr>
            <th scope="col">Market</th><th scope="col">Outcome</th><th scope="col" className="num">Size</th><th scope="col" className="num">Avg price</th>
            {!closed && <th scope="col" className="num">Current</th>}<th scope="col" className="num">{closed ? 'Realized P&L' : 'Unrealized P&L'}</th><th scope="col">First entry</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const pnl = closed ? r.realizedPnl ?? r.totalPnl : r.unrealizedPnl;
            return (
              <tr key={`${r.conditionId}-${r.outcome}-${i}`}>
                <td>{r.marketId ? <a href={diineHref.market(r.marketId)}>{r.title}</a> : r.title || DASH}</td>
                <td>{r.outcome || DASH}</td>
                <td className="num">{fmtInt(r.size)}</td>
                <td className="num">{fmtCentsAuto(r.avgPrice)}</td>
                {!closed && <td className="num">{fmtCentsAuto(r.currentPrice)}</td>}
                <td className={cx('num', isNum(pnl) && (pnl > 0 ? 'pos' : pnl < 0 ? 'neg' : ''))}>{fmtUsd(pnl)}</td>
                <td>{r.firstEntryAt ? fmtDateShort(r.firstEntryAt) : DASH}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
