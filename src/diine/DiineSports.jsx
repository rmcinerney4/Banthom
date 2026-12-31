// DIINE sports engine pages: the Lab's Sports section, the Sports Intelligence Verification block shown on
// any sports recommendation, and the sports structural-inconsistency panel on the Arbitrage page. Every
// figure comes from /api/diine/sports*; the browser only lays it out.
import React from 'react';
import { Icon, Button, Badge, Panel, EmptyState, Skeleton, Banner, VenueBadge } from '../ui/core.jsx';
import { useRealNow, usePolled } from '../data/live.js';
import { fmtAge, fmtInt, fmtCentsAuto, fmtDateTimeShort, cx, isNum, DASH } from '../lib/format.js';
import { fmtUsd } from './common.jsx';
import { useLab, FeedbackPanel, useOwner, pct } from './labkit.jsx';

const { useState } = React;
export const SAPI = { sports: '/api/diine/sports', game: (k) => `/api/diine/sports/game/${encodeURIComponent(k)}`, regressions: '/api/diine/sports/regressions', arbitrage: '/api/diine/research/arbitrage' };
const ago = (now, t) => (isNum(t) ? `${fmtAge(Math.max(0, now - t))} ago` : DASH);
const STATUS_TONE = { validated: 'success', testing: 'info', 'insufficient-data': 'warning', suspended: 'danger', 'under-development': 'muted' };
const ROW_TONE = { pass: ['circle-check', 'is-ok', 'Pass'], fail: ['circle-x', 'is-no', 'Fail'], na: ['circle-minus', 'is-na', 'Not applicable'], unavailable: ['circle-help', 'is-no', 'No data'], indirect: ['circle-help', 'is-warn', 'Indirect'] };
const SAN_TONE = { pass: 'success', blocked: 'danger', investigate: 'warning', abstain: 'muted' };
const PHASE = { pregame: ['success', 'Pregame'], live: ['danger', 'In progress · suspended'], unknown: ['warning', 'Start unknown · suspended'], over: ['muted', 'Over'] };
export const StatusBadge = ({ s, label }) => <Badge tone={STATUS_TONE[s] || 'neutral'} size="sm">{label || s}</Badge>;

// ---------------------------------------------------------------- Verification block
export function SportsVerification({ sanity, title = 'Sports Intelligence Verification', defaultOpen = false, collapsed = false }) {
  if (!sanity || !sanity.verification) return null;
  const passed = sanity.verification.filter((v) => v.status === 'pass').length;
  const head = <><Icon n="shield-check" size={14} /><strong>{title}</strong> <Badge tone={SAN_TONE[sanity.status] || 'neutral'} size="sm">{sanity.statusLabel}</Badge><span className="muted small">{passed} of {sanity.verification.length} pass</span></>;
  const body = (
    <>
      <ul className="sx-rows">
        {sanity.verification.map((v) => { const [ic, cls, word] = ROW_TONE[v.status] || ROW_TONE.fail; return (
          <li key={v.key} className={cls}>
            <details open={defaultOpen && v.status !== 'pass'}>
              <summary><Icon n={ic} size={14} /><span className="sx-row-l">{v.label}</span><span className="muted small">{word}</span></summary>
              <p className="small">{v.text}</p>
              {v.detail && <Detail k={v.key} d={v.detail} />}
            </details>
          </li>
        ); })}
      </ul>
      {sanity.tierNote && <p className="small muted">{sanity.tierNote}</p>}
      {sanity.investigation && <Investigation inv={sanity.investigation} />}
      <details className="o-more sx-questions">
        <summary>The ten questions</summary>
        <ol className="sx-q">{sanity.questions.map((q) => <li key={q.key} className={q.verdict === 'pass' ? 'is-ok' : q.verdict === 'na' ? 'is-na' : 'is-no'}><span className="small"><strong>{q.q}</strong> {q.verdict === 'na' ? 'Not applicable.' : q.verdict === 'pass' ? 'Yes.' : q.critical ? 'Fails a critical check.' : 'Fails.'} {q.finding}</span></li>)}</ol>
      </details>
    </>
  );
  if (collapsed) return <details className="sx-verify sx-verify-c"><summary className="sx-verify-head">{head}</summary>{body}</details>;
  return <section className="sx-verify" aria-label={title}><header className="sx-verify-head">{head}</header>{body}</section>;
}
function Detail({ k, d }) {
  if (k === 'related' && d.related) return (
    <div className="table-scroll"><table className="table table-compact sx-related"><caption className="sr-only">Related contracts</caption>
      <thead><tr><th scope="col">Related contract</th><th scope="col">Relation</th><th scope="col" className="num">Bid</th><th scope="col" className="num">Ask</th><th scope="col">Quoted</th></tr></thead>
      <tbody>{d.related.slice(0, 14).map((r) => <tr key={r.market}><td className="small">{r.text}</td><td className="small">{r.relation}</td><td className="num">{fmtCentsAuto(r.bid)}</td><td className="num">{fmtCentsAuto(r.ask)}</td><td className="small muted">{r.observedAt ? fmtDateTimeShort(r.observedAt) : DASH}</td></tr>)}</tbody>
    </table></div>
  );
  if (k === 'contract') return <dl className="lab-kv lab-kv-tight"><div><dt>Variable</dt><dd className="num small">{d.variable || DASH}</dd></div><div><dt>Set</dt><dd className="num small">{d.set ? `[${d.set[0] == null || d.set[0] === -Infinity ? '−∞' : d.set[0]}, ${d.set[1] == null || d.set[1] === Infinity ? '∞' : d.set[1]}]` : DASH}</dd></div><div><dt>Period · overtime</dt><dd className="small">{d.period} · {d.overtime}</dd></div><div><dt>Ticker</dt><dd className="num small">{d.ticker}</dd></div></dl>;
  if (k === 'sportsbook' && d.consensus) return <p className="small muted">{d.consensus.note} {d.consensus.books} book{d.consensus.books === 1 ? '' : 's'}; consensus {pct(d.consensus.p)}{d.consensus.at ? `, fetched ${fmtDateTimeShort(d.consensus.at)}` : ''}.</p>;
  if (k === 'validation' && d.model) return <p className="small muted">{d.model.predictions} shadow predictions, {d.model.graded} graded{d.model.record ? `; Brier score minus the market’s ${d.model.record.diff} (90% ${d.model.record.lo} to ${d.model.record.hi})` : ''}. {d.fit ? `Game model: ${d.fit.method}.` : ''}</p>;
  if (k === 'math' && d.violations && d.violations.length) return <ul className="lab-list small">{d.violations.map((v, i) => <li key={i}>{v.text}</li>)}</ul>;
  return null;
}
function Investigation({ inv }) {
  return (
    <div className="sx-inv" role="note">
      <p className="small"><strong>Investigation.</strong> {inv.question}</p>
      <ol className="lab-list small">{inv.steps.map((s, i) => <li key={i}><strong>{s.finding}</strong> {s.text}</li>)}</ol>
      <p className="small"><strong>Likely origin: {inv.likelyOrigin}.</strong> {inv.conclusion}</p>
    </div>
  );
}

// ---------------------------------------------------------------- The Lab's Sports section
const KINDS = [['winner', 'Winner'], ['margin', 'Spread'], ['total', 'Total'], ['teamtotal', 'Team total'], ['period', 'Halves'], ['player', 'Props'], ['futures', 'Futures']];
export function SportsLab() {
  const { data: o, error, retry } = useLab(SAPI.sports, 60000);
  const now = useRealNow();
  const { signedIn } = useOwner();
  const [all, setAll] = useState(false);
  const [allCands, setAllCands] = useState(false);
  if (!o) return error ? <EmptyState title={error.status === 503 ? 'The sports engine isn’t running.' : 'The sports engine is unreachable.'} action={<Button variant="secondary" icon="refresh-cw" onClick={retry}>Try again</Button>}>{error.message}</EmptyState> : <div className="live-skeleton" aria-busy="true"><Skeleton h={120} /><Skeleton h={220} /></div>;
  const leagues = [...new Set(o.status.map((r) => r.league))];
  const active = new Set([...o.games.map((g) => g.league), ...o.status.filter((r) => r.models.some((m) => m.predictions > 0)).map((r) => r.league)]);
  const shownLeagues = all ? leagues : leagues.filter((l) => active.has(l));
  const cell = (l, k) => o.status.find((r) => r.league === l && r.kind === k);
  const reg = o.regressions;
  const feed = o.sources.find((s) => /Odds/.test(s.name));
  return (
    <div className="grid">
      <div className="s-12"><Banner tone="info" icon="shield" title="Correctness over coverage.">{o.principle}</Banner></div>
      <div className="s-12">
        <dl className="d-strip-stats lab-stats">
          {[
            ['Published', fmtInt(o.published), 'sports recommendations from validated models'],
            ['Games analyzed', fmtInt(o.games.length), `${o.games.filter((g) => g.phase === 'pregame').length} pregame`],
            ['Contracts read', fmtInt(o.games.reduce((a, g) => a + g.read, 0)), `${o.games.reduce((a, g) => a + g.unread, 0)} could not be read`],
            ['Disagreements checked', fmtInt(o.candidates.length), `${o.investigations.length} held for investigation`],
            ['Regression tests', `${reg.passing}/${reg.total}`, reg.failing ? `${reg.failing} failing` : 'all passing', reg.failing ? 'neg' : 'pos'],
            ['Odds feed', feed && feed.status === 'on' ? 'On' : 'Off', feed && feed.status === 'on' ? 'The Odds API' : 'no sportsbook comparison'],
          ].map(([k, v, sub, tone]) => <div key={k} className="d-strip-stat"><dt>{k}</dt><dd className={tone}>{v}</dd>{sub && <span className="muted small">{sub}</span>}</div>)}
        </dl>
      </div>

      <Panel className="s-12" flush title="What DIINE knows, by sport and market type" level={2} sub="A model may move a published probability only when it is validated in that league and market type: its frozen pregame predictions beat the market’s price out of sample (Brier score, 90% interval below zero, at least 200 predictions on 100 games)." actions={<Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? 'Only active leagues' : `All ${leagues.length} leagues`}</Button>}>
        <div className="table-scroll">
          <table className="table table-compact sx-matrix">
            <caption className="sr-only">Model status by league and market type</caption>
            <thead><tr><th scope="col">League</th>{KINDS.map(([k, l]) => <th key={k} scope="col">{l}</th>)}</tr></thead>
            <tbody>{shownLeagues.map((l) => <tr key={l}><th scope="row">{cell(l, 'winner').leagueLabel}</th>{KINDS.map(([k]) => { const c = cell(l, k); return <td key={k}>{c.status === 'under-development' ? <span className="muted small" title={c.reason || 'Under development'}>Not modeled</span> : <><StatusBadge s={c.status} label={c.statusLabel} /><span className="muted small sx-models">{c.models.map((m) => `${m.label.split(' ')[0]} ${m.graded}/${m.predictions}`).join(' · ')}</span></>}</td>; })}</tr>)}</tbody>
          </table>
        </div>
        {!shownLeagues.length && <EmptyState compact title="No league has games or shadow predictions yet." />}
        <p className="muted small lab-pad">Under each status: graded / recorded shadow predictions per model (Coherent consensus, Elo, Sportsbook). “Not modeled”: tennis, MMA, player props, halves, team totals and futures, where DIINE abstains. {o.replay && `Historical replay: ${fmtInt(o.replay.games)} settled games re-run as of 6 pm Eastern the day before (last ${o.replay.days} days, ${fmtInt(o.replay.queued)} queued, ${o.replay.perCycle} per cycle); replayed and forward predictions are counted separately, and a bad forward record suspends a model.`}</p>
      </Panel>

      <Panel className="s-12" flush title="Games analyzed" level={2} sub="Assembled from Kalshi’s winner, spread and total events for the same game. Only games that haven’t started are evaluated: DIINE has no live-score feed.">
        {!o.games.length ? <EmptyState compact title="No sports games open on the venue right now." /> : (
          <div className="table-scroll"><table className="table table-compact"><caption className="sr-only">Games</caption>
            <thead><tr><th scope="col">Game</th><th scope="col">Date</th><th scope="col">Status</th><th scope="col" className="num">Read</th><th scope="col">Prices consistent</th><th scope="col">Game model</th><th scope="col">Sportsbooks</th><th scope="col">Elo</th></tr></thead>
            <tbody>{o.games.map((g) => { const [t, l] = PHASE[g.phase] || ['neutral', g.phase]; return (
              <tr key={g.key}><th scope="row"><a href={`#sports-${encodeURIComponent(g.key)}`}>{g.title || g.key}</a> <span className="muted small">{g.leagueLabel}</span></th><td className="num small">{g.date}</td><td><Badge tone={t} size="sm" tip={g.phaseBasis}>{l}</Badge></td>
                <td className="num">{g.read}{g.unread ? <span className="muted small"> +{g.unread} unread</span> : null}</td><td>{g.consistent ? <Badge tone="success" size="sm">Yes</Badge> : <Badge tone="warning" size="sm">No</Badge>}</td>
                <td className="small">{g.fit && g.fit.method ? `${g.fit.margin && isNum(g.fit.margin.mu) ? `margin ${g.fit.margin.mu > 0 ? '+' : ''}${g.fit.margin.mu}` : ''}${g.fit.total && isNum(g.fit.total.T) ? ` · total ${g.fit.total.T}` : ''}` : <span className="muted">{(g.fit && g.fit.error) || DASH}</span>}</td>
                <td className="small">{g.sportsbook ? 'Matched' : <span className="muted">—</span>}</td><td className="small">{g.elo ? pct(g.elo.pA, 0) : <span className="muted">—</span>}</td></tr>
            ); })}</tbody>
          </table></div>
        )}
      </Panel>

      <Panel className="s-12" title="Model disagreements, checked and not published" level={2} sub="Every shadow-model probability at least 3 points from the venue’s price goes through the sanity checker. None is published until its model is validated; they are shown so the checks can be inspected and errors reported.">
        {!o.candidates.length ? <EmptyState compact title="No model disagrees with the venue by 3 points or more." /> : (
          <>
            <ul className="lab-cards sx-cards">{(allCands ? o.candidates : o.candidates.slice(0, 6)).map((c) => <li key={c.id} className="lab-card"><Candidate c={c} signedIn={signedIn} /></li>)}</ul>
            {o.candidates.length > 6 && <div className="row"><Button size="sm" variant="ghost" onClick={() => setAllCands(!allCands)}>{allCands ? 'Show fewer' : `Show all ${o.candidates.length}`}</Button></div>}
          </>
        )}
      </Panel>

      <Panel className="s-6" title="Mathematical consistency" level={2} sub="DIINE’s own probabilities on one game must satisfy every containment (wins by 10+ ≤ wins by 3+ ≤ wins ≤ covers +7.5). A violation blocks the model on that game, is logged and becomes a regression case.">
        {!o.blocks.length ? <p className="muted small">No violation in DIINE’s probabilities.</p> : <ul className="lab-list">{o.blocks.map((b, i) => <li key={i}><Badge tone="danger" size="sm">Blocked</Badge> <strong>{b.title || b.game}</strong> <span className="muted small">{b.model} · {ago(now, b.at)}</span><p className="small">{b.violations[0] && b.violations[0].text}</p></li>)}</ul>}
        {o.futures && <p className="small muted">Season-long contracts: {fmtInt(o.futures.checked)} checked across {fmtInt(o.futures.teams || 0)} team-seasons (championship ≤ reaching the final ≤ playoffs); {o.futures.violations.length ? `${o.futures.violations.length} price inconsistencies on the venue.` : 'no inconsistency.'}</p>}
        {o.futures && o.futures.violations.length > 0 && <ul className="lab-list small">{o.futures.violations.slice(0, 6).map((v, i) => <li key={i}>{v.text}</li>)}</ul>}
      </Panel>
      <Panel className="s-6" title="Investigations" level={2} sub="An estimate far from the game’s other prices or from sportsbook consensus is treated as DIINE’s error until shown otherwise.">
        {!o.investigations.length ? <p className="muted small">None open.</p> : <ul className="lab-list">{o.investigations.map((x) => <li key={x.id}><strong>{x.text}</strong> <span className="muted small">{x.title} · {x.model}</span><p className="small">{x.investigation.question} <span className="muted">Likely origin: {x.investigation.likelyOrigin}.</span></p></li>)}</ul>}
      </Panel>

      <Panel className="s-12" flush title="Regression tests" level={2} sub="Permanent: run against the current code every research cycle and in the test suite. The Baltimore cases are the first. A failing case suspends its league and market type." actions={<Button size="sm" variant="ghost" icon="download" href={SAPI.regressions} target="_blank" rel="noopener">Export</Button>}>
        <div className="table-scroll"><table className="table table-compact"><caption className="sr-only">Regression cases</caption>
          <thead><tr><th scope="col">Case</th><th scope="col">Type</th><th scope="col">Source</th><th scope="col">Result</th></tr></thead>
          <tbody>{reg.rows.map((r) => <tr key={r.id}><th scope="row" className="small">{r.title}<span className="muted small"> · {r.id}</span></th><td className="small">{r.type}</td><td className="small">{r.source}</td><td>{r.pass === true ? <Badge tone="success" size="sm">Pass</Badge> : r.pass === false ? <Badge tone="danger" size="sm">Fail</Badge> : <Badge tone="muted" size="sm">Review</Badge>} <span className="small muted">{r.text}</span></td></tr>)}</tbody>
        </table></div>
      </Panel>

      <Panel className="s-6" title="Structural inconsistencies on the venue" level={2} sub="Prices that break a containment by more than Kalshi’s fees, pregame, on contracts whose rules were read. Confirmed on live order books.">
        <SportsArbList rows={o.arbitrage} now={now} />
      </Panel>
      <Panel className="s-6" title="Elo history (walk-forward)" level={2} sub="Each settled game predicted from earlier games only. Compared with a coin flip here; against the market only in the forward shadow record.">
        {!o.elo.length ? <p className="muted small">Not built yet.</p> : <ul className="lab-list">{o.elo.map((e) => <li key={e.league}><strong>{e.league}</strong> <span className="muted small">{fmtInt(e.games)} settled games · {ago(now, e.at)}</span>{e.history && e.history.n ? <p className="small">{fmtInt(e.history.n)} out-of-sample predictions ({e.history.from} to {e.history.to}): Brier {e.history.brier} vs 0.25 for a coin flip (difference {e.history.vsCoinFlip.diff}, 90% {e.history.vsCoinFlip.lo} to {e.history.vsCoinFlip.hi}); favourite won {pct(e.history.accuracy, 0)}.</p> : <p className="small muted">{e.error || 'Too few games with five prior results per team.'}</p>}</li>)}</ul>}
      </Panel>

      <Panel className="s-6" title="Your contextual error reports" level={2} sub="Each report is stored permanently and, where DIINE had an analysis to capture, becomes an automatic regression test.">
        {!o.reports.length ? <p className="muted small">None yet. Use “Report a contextual error” on any checked disagreement.</p> : <ul className="lab-list">{o.reports.map((r) => <li key={r.id}><Badge tone="warning" size="sm">{r.title.split(':')[0]}</Badge> <span className="muted small">{fmtDateTimeShort(r.at)}{r.market ? ` · ${r.market.replace(/^kalshi:/, '')}` : ''}</span>{r.data && r.data.text && <p className="small">“{r.data.text}”</p>}</li>)}</ul>}
      </Panel>
      <Panel className="s-6" title="Data sources and limits" level={2}>
        <ul className="lab-list">{o.sources.map((s) => <li key={s.name}><Badge tone={s.status === 'on' ? 'success' : s.status === 'off' ? 'warning' : 'muted'} size="sm">{s.status === 'on' ? 'On' : s.status === 'off' ? 'Off' : s.status === 'none' ? 'None' : 'Excluded'}</Badge> <strong>{s.name}</strong><p className="small">{s.use}{s.cost ? ` ${s.cost}` : ''}</p></li>)}</ul>
      </Panel>
    </div>
  );
}
function Candidate({ c, signedIn }) {
  const [report, setReport] = useState(false);
  return (
    <>
      <header><Badge tone={SAN_TONE[c.sanity.status] || 'neutral'} size="sm">{c.sanity.statusLabel}</Badge><span className="muted small">{c.modelLabel} · {c.title}</span><VenueBadge venue="kalshi" /></header>
      <h3 className="lab-card-t">{c.text}</h3>
      <p className="small">{c.modelLabel} {pct(c.p)} vs venue {fmtCentsAuto(c.mid)} (bid {fmtCentsAuto(c.bid)}, ask {fmtCentsAuto(c.ask)}): {c.edgeCents}¢ on {c.side === 'yes' ? 'Yes' : 'No'} before checks{c.sanity.reference ? `; reference ${pct(c.sanity.reference.p)} from ${c.sanity.reference.label}` : ''}.</p>
      {c.sanity.failed.length > 0 && <p className="small muted">Failed: {c.sanity.failed.join(', ')}.</p>}
      <SportsVerification sanity={c.sanity} collapsed />
      {signedIn && <Button size="sm" variant="ghost" icon="flag" onClick={() => setReport(!report)} aria-expanded={report}>Report a contextual error</Button>}
      {report && <FeedbackPanel compact sports targetType="sports" targetId={c.market} title={c.text} initialTags={['contextual']} />}
    </>
  );
}
function SportsArbList({ rows, now }) {
  const ok = (rows || []).filter((a) => a.sets > 0 && a.netUsd > 0);
  if (!ok.length) return <p className="muted small">None confirmed in the last cycle.</p>;
  return (
    <ul className="lab-list">{ok.map((a) => (
      <li key={a.id}>
        <Badge tone="success" size="sm">Confirmed</Badge> <strong>{a.title}</strong> <span className="muted small">{a.league} · {ago(now, a.confirmedAt)}</span>
        <p className="small">{a.text} Buy {a.legs.map((l) => `${l.side === 'yes' ? 'Yes' : 'No'} “${l.label}” at ${fmtCentsAuto(l.price)}`).join(' + ')}: pays at least $1 in every outcome. {fmtUsd(a.netUsd, { cents: true })} net after fees on {fmtInt(Math.floor(a.sets))} sets.</p>
      </li>
    ))}</ul>
  );
}
// On the Arbitrage page.
export function SportsArbs() {
  const { data } = usePolled(SAPI.arbitrage, 60000, { keep: true });
  const now = useRealNow();
  if (!data || !data.sports) return null;
  return (
    <Panel title="Sports: contracts priced against each other" level={2} sub="Within one game, “wins by over 6.5” can’t be likelier than “wins by over 2.5”. When the venue prices them that way by more than fees, buying both legs pays at least $1 whatever the score. Pregame only; rules read for both contracts; confirmed on live order books.">
      <SportsArbList rows={data.sports} now={now} />
    </Panel>
  );
}
// One game, from the games table.
export function SportsGame({ id }) {
  const { data: g, error } = useLab(SAPI.game(id), 60000);
  const now = useRealNow();
  if (!g) return error ? <EmptyState title="DIINE isn’t analyzing this game now.">{error.message}</EmptyState> : <Skeleton h={200} />;
  const [t, l] = PHASE[g.phase.phase] || ['neutral', g.phase.phase];
  return (
    <div className="grid sx-game-grid">
      <Panel className="s-12" flush title={g.title || g.key} level={2} sub={`${g.leagueLabel} · ${g.date} · ${g.phase.basis}. ${g.fit && g.fit.method ? `Game model: ${g.fit.method}.` : ''}`} actions={<Badge tone={t} size="sm">{l}</Badge>}>
        <div className="table-scroll"><table className="table table-compact"><caption className="sr-only">Contracts</caption>
          <thead><tr><th scope="col">Contract</th><th scope="col">As a set</th><th scope="col" className="num">Bid</th><th scope="col" className="num">Ask</th><th scope="col" className="num">Consensus</th><th scope="col" className="num">Elo</th><th scope="col" className="num">Books</th></tr></thead>
          <tbody>{g.contracts.map((x) => <tr key={x.market} className={cx(!x.ok && 'is-muted')}><th scope="row" className="small">{x.text}{!x.ok && <span className="muted small"> · not read: {x.reasons.join(' ')}</span>}</th><td className="num small">{x.ok ? `${x.variable.split(':')[0]} [${x.set[0] == null ? '−∞' : x.set[0]}, ${x.set[1] == null ? '∞' : x.set[1]}]` : DASH}</td><td className="num">{fmtCentsAuto(x.bid)}</td><td className="num">{fmtCentsAuto(x.ask)}</td><td className="num">{pct(x.models.consensus)}</td><td className="num">{pct(x.models.elo)}</td><td className="num">{x.book ? pct(x.book.p) : DASH}</td></tr>)}</tbody>
        </table></div>
        <p className="muted small lab-pad">Sets are on the margin ({g.teams ? `${g.teams[0]} minus ${g.teams[1]}` : 'first team minus second'}) or the combined score, in whole points, overtime as the rules say. Quotes {ago(now, g.analyzedAt)}.</p>
      </Panel>
      {!g.marketConsistency.ok && <div className="s-12"><Banner tone="warning" title="The venue’s prices on this game contradict each other.">{g.marketConsistency.violations.slice(0, 3).map((v) => v.text).join(' ')}</Banner></div>}
      {g.candidates.map((c) => <Panel key={c.id} className="s-6" title={`${c.modelLabel}: ${c.text}`} level={3}><SportsVerification sanity={c.sanity} defaultOpen /></Panel>)}
    </div>
  );
}
