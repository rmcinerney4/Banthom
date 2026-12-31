// DIINE Lab: the learning system's pages, and the paper portfolio. Everything here is read from
// /api/diine/lab*; figures are the server's, with their sample sizes and intervals. Nothing is computed
// in the browser except layout and formatting.
import React from 'react';
import { Icon, Button, Badge, Panel, EmptyState, PageHeader, Skeleton, InfoTip, VenueBadge, Banner, Segmented, Field } from '../ui/core.jsx';
import { useRealNow } from '../data/live.js';
import { fmtAge, fmtInt, fmtCentsAuto, fmtDateTimeShort, fmtDateShort, cx, isNum, DASH } from '../lib/format.js';
import { useDiineTitle, diineHref } from './common.jsx';
import { PerformanceView } from './DiineResearch.jsx';
import { SportsLab, SportsGame } from './DiineSports.jsx';
import { LAPI, labHref, labFetch, useLab, useOwner, OwnerSignIn, FeedbackPanel, FeedbackResult, QUICK, paras, pct, spct, usd, ci, QuadBadge } from './labkit.jsx';

const { useState, useMemo } = React;
const ago = (now, t) => (isNum(t) ? `${fmtAge(Math.max(0, now - t))} ago` : DASH);
const num = (x, d = 2) => (isNum(x) ? x.toFixed(d) : DASH);
const sgn = (x, d = 4) => (isNum(x) ? `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(d)}` : DASH);
const TIER_LABEL = { top: 'Top', developing: 'Developing', rejected: 'Rejected' };
const ROLE = { champion: ['success', 'Champion'], challenger: ['info', 'Challenger'], experimental: ['warning', 'Experimental'], 'former-champion': ['muted', 'Former champion'] };
const RoleBadge = ({ role }) => { const [t, l] = ROLE[role] || ['neutral', role]; return <Badge tone={t} size="sm">{l}</Badge>; };
const INV = { testing: ['warning', 'Awaiting historical validation'], supported: ['success', 'Supported on later decisions'], refuted: ['muted', 'Not supported'], inconclusive: ['neutral', 'Inconclusive'] };
const InvBadge = ({ status }) => { const [t, l] = INV[status] || ['neutral', status]; return <Badge tone={t} size="sm">{l}</Badge>; };
function Loading({ h = 160, n = 2 }) { return <div className="live-skeleton" aria-busy="true" aria-label="Loading">{Array.from({ length: n }, (_, i) => <Skeleton key={i} h={h} />)}</div>; }
function Failed({ error, retry }) { return <EmptyState title={error.status === 503 ? 'DIINE Lab isn’t running.' : 'DIINE Lab is unreachable.'} action={retry ? <Button variant="secondary" icon="refresh-cw" onClick={retry}>Try again</Button> : null}>{error.message}</EmptyState>; }
function Stats({ items }) {
  return <dl className="d-strip-stats lab-stats">{items.filter(Boolean).map(([k, v, sub, tone]) => <div key={k} className="d-strip-stat"><dt>{k}</dt><dd className={tone}>{v}</dd>{sub && <span className="muted small">{sub}</span>}</div>)}</dl>;
}
function Table({ caption, head, rows, empty = 'Nothing yet.', className }) {
  if (!rows.length) return <EmptyState compact title={empty} />;
  return (
    <div className="table-scroll">
      <table className={cx('table table-compact', className)}>
        <caption className="sr-only">{caption}</caption>
        <thead><tr>{head.map((h, i) => <th key={i} scope="col" className={h.startsWith('#') ? 'num' : undefined}>{h.replace(/^#/, '')}</th>)}</tr></thead>
        <tbody>{rows}</tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- Navigation
export const LAB_VIEWS = [
  ['overview', 'Overview', 'layout-dashboard'], ['sports', 'Sports', 'trophy'], ['decisions', 'Decisions', 'database'], ['postmortems', 'Postmortems', 'notebook-pen'], ['feedback', 'Feedback', 'message-square'],
  ['experiments', 'Experiments', 'workflow'], ['strategies', 'Strategy lab', 'git-compare'], ['versions', 'Model versions', 'layers'], ['performance', 'Model performance', 'chart-line'],
  ['weaknesses', 'Weaknesses', 'triangle-alert'], ['knowledge', 'Knowledge base', 'book-marked'], ['risk', 'Risk', 'shield'], ['reports', 'Reports', 'file-text'],
  ['autonomy', 'Autonomy', 'gauge'], ['history', 'Learning history', 'history'], ['ask', 'Ask DIINE', 'sparkles'],
];
export const LAB_VIEW_IDS = new Set(LAB_VIEWS.map((v) => v[0]));
function LabNav({ view }) {
  return (
    <nav className="lab-nav" aria-label="DIINE Lab sections">
      {LAB_VIEWS.map(([id, label, icon]) => <a key={id} href={labHref.lab(id)} className={cx('lab-nav-item', view === id && 'is-active')} aria-current={view === id ? 'page' : undefined}><Icon n={icon} size={14} />{label}</a>)}
    </nav>
  );
}
const HEAD = {
  overview: ['DIINE Lab', 'How DIINE records, reviews and improves its own decisions. Every evaluated market is kept, rejected ones included; nothing is edited after the outcome.'],
  sports: ['Sports intelligence', 'How DIINE reads sports contracts, checks them against each other and against sportsbooks, and what it knows and doesn’t, by league and market type. Nothing is published from a model that hasn’t beaten the market out of sample.'],
  sportsgame: ['Game', 'Every contract on one game, read as a statement about the score, with each model’s probability.'],
  decisions: ['Decision record', 'Every market DIINE reviewed in depth, with what it knew at the time. Rejected candidates stay on the record so passed-up winners can be counted.'],
  postmortems: ['Postmortems', 'Each resolved decision reviewed against what DIINE knew then. Decision quality and outcome are judged separately.'],
  feedback: ['Feedback center', 'The owner’s feedback, how DIINE interpreted it, where the record agreed or disagreed, and how the owner’s calls have fared.'],
  experiments: ['Experiments', 'Every proposed improvement is a hypothesis tested on decisions made after it was raised. Nothing changes until it holds.'],
  strategies: ['Strategy laboratory', 'Champion, challengers and experiments evaluate the same opportunities at the same moment, each with its own paper portfolio.'],
  versions: ['Model versions', 'Which model is champion, how it got there, and how to go back.'],
  performance: ['Model performance', 'Accuracy and returns against the market, with sample sizes and intervals, and the research engine’s full track record.'],
  weaknesses: ['Weaknesses', 'Where DIINE loses, what it passes up, and the data it doesn’t have.'],
  knowledge: ['Knowledge base', 'Findings that reached a verdict on later decisions: what helps, what doesn’t, what stayed undecided.'],
  risk: ['Risk management', 'Fixed limits that no model or review can change, current exposure and stress tests.'],
  reports: ['Research reports', 'The daily, weekly and monthly reviews DIINE runs on its own record.'],
  autonomy: ['Autonomy', 'What DIINE may do on its own. Only the owner changes the level; real-money levels are locked.'],
  history: ['Learning history', 'The append-only, hash-chained journal of everything DIINE recorded, and its integrity check.'],
  ask: ['Ask DIINE', 'Questions about DIINE’s own record, answered from the record.'],
  report: ['Report', null],
};
export function DiineLab({ view = 'overview', id }) {
  useDiineTitle(view === 'overview' ? 'DIINE Lab' : `${HEAD[view] ? HEAD[view][0] : 'Lab'} · Lab`);
  const [title, sub] = HEAD[view] || HEAD.overview;
  return (
    <div className="page-stack diine lab">
      <PageHeader title={view === 'sportsgame' ? `Game ${String(id || '').replace(':', ' · ')}` : title} sub={sub} crumbs={view === 'sportsgame' ? [{ label: 'DIINE Lab', href: labHref.lab() }, { label: 'Sports', href: labHref.lab('sports') }] : view !== 'overview' ? [{ label: 'DIINE Lab', href: labHref.lab() }] : null} />
      <LabNav view={view === 'report' ? 'reports' : view === 'sportsgame' ? 'sports' : view} />
      {view === 'overview' && <Overview />}
      {view === 'sports' && <SportsLab />}
      {view === 'sportsgame' && <SportsGame id={id} />}
      {view === 'decisions' && <Decisions />}
      {view === 'postmortems' && <Postmortems />}
      {view === 'feedback' && <FeedbackCenter />}
      {view === 'experiments' && <Experiments />}
      {view === 'strategies' && <Strategies />}
      {view === 'versions' && <Versions />}
      {view === 'performance' && <Performance />}
      {view === 'weaknesses' && <Weaknesses />}
      {view === 'knowledge' && <Knowledge />}
      {view === 'risk' && <Risk />}
      {view === 'reports' && <Reports />}
      {view === 'report' && <Report id={id} />}
      {view === 'autonomy' && <Autonomy />}
      {view === 'history' && <History />}
      {view === 'ask' && <Ask />}
    </div>
  );
}

// ---------------------------------------------------------------- Overview
function Cycle({ o }) {
  const c = o.counts;
  // Two rows: decisions flow right along the top, outcomes and learning flow left along the bottom.
  const N = [
    [80, 70, 'Markets', 'Kalshi · Polymarket'], [250, 70, 'Research engines', 'by evidence family'], [420, 70, 'Probability', 'validated only'], [590, 70, 'Adversarial review', 'gates, challenges'],
    [760, 70, 'Qualified?', `${fmtInt(c.decisions)} decisions`], [930, 30, 'Paper portfolios', `${o.models.length} models`], [930, 110, 'Rejected archive', `${fmtInt(c.rejectedTracked)} kept`],
    [930, 230, 'Outcome review', `${fmtInt(c.resolved)} resolved`], [760, 230, 'Postmortems', `${fmtInt(c.postmortems)} reviews`], [590, 230, 'Knowledge base', `${fmtInt(c.knowledge)} findings`],
    [420, 230, 'Experiments', `${fmtInt(c.investigations.testing)} under test`], [250, 230, 'Validation', 'on later decisions'], [80, 230, 'Owner approval', 'to promote a model'], [590, 320, 'Owner feedback', `${fmtInt(c.feedback)} comments`],
  ];
  const W = 146; const Hh = 46;
  const side = (i, dir) => { const [x, y] = N[i]; return dir === 'l' ? [x - W / 2, y] : dir === 'r' ? [x + W / 2, y] : dir === 't' ? [x, y - Hh / 2] : [x, y + Hh / 2]; };
  const line = (a, b, da, db, key, cls) => { const [x1, y1] = side(a, da); const [x2, y2] = side(b, db); return <line key={key} x1={x1} y1={y1} x2={x2} y2={y2} className={cx('lab-flow-edge', cls)} markerEnd="url(#lab-arrow)" />; };
  const [px, py] = side(5, 'r'); const [ox, oy] = side(7, 'r');
  return (
    <svg className="lab-flow" viewBox="0 0 1040 360" role="img" aria-label={`How DIINE learns: markets are researched, scored and challenged; qualified ones go to paper portfolios and the rest to the rejected archive; outcomes are reviewed in postmortems that feed the knowledge base, together with owner feedback; proposed improvements are tested as experiments, validated on later decisions, and a better model replaces the champion only with the owner’s approval. ${c.decisions} decisions recorded, ${c.resolved} resolved, ${c.investigations.testing} hypotheses under test.`}>
      <defs><marker id="lab-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" className="lab-flow-head" /></marker></defs>
      {line(0, 1, 'r', 'l', 'e0')}{line(1, 2, 'r', 'l', 'e1')}{line(2, 3, 'r', 'l', 'e2')}{line(3, 4, 'r', 'l', 'e3')}
      {line(4, 5, 'r', 'l', 'e4')}{line(4, 6, 'r', 'l', 'e5')}
      <path d={`M ${px} ${py} L ${px + 40} ${py} L ${ox + 40} ${oy} L ${ox} ${oy}`} className="lab-flow-edge" markerEnd="url(#lab-arrow)" />
      {line(6, 7, 'b', 't', 'e6')}{line(7, 8, 'l', 'r', 'e7')}{line(8, 9, 'l', 'r', 'e8')}{line(13, 9, 't', 'b', 'e9', 'is-dashed')}
      {line(9, 10, 'l', 'r', 'e10')}{line(10, 11, 'l', 'r', 'e11')}{line(11, 12, 'l', 'r', 'e12')}
      <path d={`M ${N[12][0]} ${N[12][1] - Hh / 2} L ${N[0][0]} ${N[0][1] + Hh / 2}`} className="lab-flow-edge is-loop" markerEnd="url(#lab-arrow)" />
      <text x={N[0][0] + 8} y={(N[0][1] + N[12][1]) / 2 + 4} className="lab-flow-note">new champion</text>
      {N.map(([x, y, t, sub], i) => (
        <g key={t} className={cx('lab-flow-node', i === 4 && 'is-gate', (i === 12 || i === 13) && 'is-owner')}>
          <rect x={x - W / 2} y={y - Hh / 2} width={W} height={Hh} rx="8" />
          <text x={x} y={y - 3} textAnchor="middle" className="lab-flow-t">{t}</text>
          <text x={x} y={y + 14} textAnchor="middle" className="lab-flow-s">{sub}</text>
        </g>
      ))}
    </svg>
  );
}
function Improvement() {
  const { data, error } = useLab(LAPI.intelligence, 300000);
  const [days, setDays] = useState('30');
  if (!data) return error ? <p className="muted small">{error.message}</p> : <Skeleton h={160} />;
  const w = data.windows.find((x) => String(x.days) === days) || data.windows[0];
  const M = w.metrics;
  const ciTxt = (m) => (m && isNum(m.lo) ? `${pct(m.lo)} to ${pct(m.hi)}` : '');
  const rowsDef = [
    ['Net return, Top', (x) => pct(x.mean), (x) => ciTxt(x), 'roiTop', (x) => (x.n ? `${x.n} · ${x.events} events` : '0')],
    ['Net return, all published', (x) => pct(x.mean), (x) => ciTxt(x), 'roiPublished', (x) => (x.n ? `${x.n} · ${x.events} events` : '0')],
    ['Brier vs market (lower is better)', (x) => sgn(x.mean), (x) => (x && isNum(x.lo) ? `${sgn(x.lo)} to ${sgn(x.hi)}` : ''), 'brier', (x) => String(x.n || 0)],
    ['Maximum drawdown (champion)', (x) => pct(x, 2), () => '', 'maxDrawdown', () => ''],
    ['Average edge at publication', (x) => (isNum(x) ? `${x.toFixed(1)} pts` : DASH), () => '', 'avgEdge', () => ''],
    ['Recommendations issued', (x) => `${fmtInt(x.published)} (${fmtInt(x.top)} Top)`, () => '', 'issued', () => ''],
    ['Profitable share', (x) => pct(x.rate, 0), (x) => (isNum(x.lo) ? `${pct(x.lo, 0)} to ${pct(x.hi, 0)}` : ''), 'profitable', (x) => String(x.n || 0)],
    ['False positive rate (Top judged unsound)', (x) => pct(x.rate, 0), (x) => (isNum(x.lo) ? `${pct(x.lo, 0)} to ${pct(x.hi, 0)}` : ''), 'falsePositive', (x) => String(x.n || 0)],
  ];
  return (
    <>
      <div className="d-toolbar-row"><Segmented label="Period" value={days} onChange={setDays} options={data.windows.map((x) => ({ id: String(x.days), label: `${x.days} days` }))} /><span className="muted small">against the {w.days} days before</span></div>
      <Table caption="Continuous improvement" head={['Metric', '#This period', '#Interval', '#Previous period', '#Interval', '#Sample now']} rows={rowsDef.map(([label, f, g, k, n]) => (
        <tr key={k}><th scope="row">{label}<InfoTip text={data.definitions[k] || ''} label={label} /></th><td className="num">{f(M[k].current)}</td><td className="num muted small">{g(M[k].current)}</td><td className="num">{f(M[k].prior)}</td><td className="num muted small">{g(M[k].prior)}</td><td className="num">{n(M[k].current)}</td></tr>
      ))} />
      {w.notes.length > 0 && <ul className="d-bullets d-bullets-muted">{w.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
      <p className="muted small">{data.definitions.intervals}</p>
    </>
  );
}
function Overview() {
  const { data: o, error, retry } = useLab(LAPI.lab, 60000);
  const now = useRealNow();
  if (!o) return error ? <Failed error={error} retry={retry} /> : <Loading />;
  if (!o.ready) return <EmptyState title="DIINE Lab hasn’t started.">{o.reason}</EmptyState>;
  const c = o.counts;
  const integ = o.db.integrity;
  return (
    <div className="grid">
      {o.warnings.map((w) => <div className="s-12" key={w}><Banner tone="warning" icon="triangle-alert" title="Attention.">{w}</Banner></div>)}
      <div className="s-12">
        <Stats items={[
          ['Autonomy', `Level ${o.autonomy.level}`, o.autonomy.name],
          ['Decisions recorded', fmtInt(c.decisions), `${fmtInt(c.open)} open · ${fmtInt(c.rejectedTracked)} rejected kept`],
          ['Resolved', fmtInt(c.resolved), c.imported ? `${fmtInt(c.imported)} imported from 1.0` : null],
          ['Postmortems', fmtInt(c.postmortems)],
          ['Hypotheses', fmtInt(c.investigations.testing), `${c.investigations.supported} supported · ${c.investigations.refuted} not`],
          ['Record integrity', integ && integ.ok ? 'Verified' : 'FAILED', integ ? `${fmtInt(integ.events)} events · ${ago(now, integ.checkedAt)}` : null, integ && integ.ok ? 'pos' : 'neg'],
        ]} />
      </div>
      <Panel className="s-12" title="How DIINE learns" level={2} sub="Live counts from the record. Rejected candidates are archived and graded like the rest, so DIINE can tell whether it passes up profitable opportunities.">
        <Cycle o={o} />
        <ol className="lab-flow-list" aria-hidden="true">
          <li><strong>Research and review</strong> every candidate: engines, probability, gates, adversarial challenges ({fmtInt(c.decisions)} decisions)</li>
          <li><strong>Paper portfolios</strong> trade what qualifies ({o.models.length} models); the rest goes to the <strong>rejected archive</strong> ({fmtInt(c.rejectedTracked)})</li>
          <li><strong>Outcomes</strong> are reviewed in <strong>postmortems</strong> ({fmtInt(c.postmortems)}), with the owner’s <strong>feedback</strong> ({fmtInt(c.feedback)})</li>
          <li><strong>Hypotheses</strong> are tested on later decisions ({fmtInt(c.investigations.testing)} under test) and settled ones join the <strong>knowledge base</strong> ({fmtInt(c.knowledge)})</li>
          <li>A better model becomes champion only with the <strong>owner’s approval</strong></li>
        </ol>
      </Panel>
      <Panel className="s-12" flush title="Models and paper portfolios" level={2} sub="Each model trades its own $10,000 paper portfolio on the same opportunities, with the same execution and the same fixed risk limits." actions={<Button size="sm" variant="ghost" href={labHref.portfolio()} iconRight="arrow-right">Portfolio</Button>}>
        <Table caption="Models" head={['Model', 'Role', 'Rules beyond the champion', '#Paper value', '#Return', '#Max drawdown', '#Open', '#Closed']} rows={o.models.map((m) => (
          <tr key={m.id}><th scope="row"><a href={labHref.portfolio(m.id)}>{m.name}</a><span className="muted small"> · {m.id}</span></th><td><RoleBadge role={m.role} /></td><td className="small">{m.rules.length ? m.rules.join('; ') : <span className="muted">none</span>}</td><td className="num">{usd(m.value)}</td><td className={cx('num', m.totalReturn > 0 ? 'pos' : m.totalReturn < 0 ? 'neg' : null)}>{spct(m.totalReturn, 2)}</td><td className="num">{pct(m.maxDrawdown, 2)}</td><td className="num">{m.open}</td><td className="num">{m.closed}</td></tr>
        ))} />
      </Panel>
      <Panel className="s-8" title="Continuous improvement" level={2} sub="Is DIINE getting better? Each figure with its sample and interval; differences on small samples are mostly noise.">
        <Improvement />
      </Panel>
      <div className="s-4 stack">
        <Panel title="Scheduled reviews" level={2} sub="Eastern time. A review missed while the server was down runs when it returns.">
          <ul className="lab-sched">{Object.entries(o.schedule).map(([k, t]) => <li key={k}><strong>{k[0].toUpperCase() + k.slice(1)}</strong> <span className="num">{fmtDateTimeShort(t)}</span></li>)}</ul>
          <ul className="lab-list">{o.reports.map((r) => <li key={r.id}><a href={labHref.report(r.id)}>{r.kind[0].toUpperCase() + r.kind.slice(1)} review</a> <span className="muted small">{fmtDateTimeShort(r.at)}</span></li>)}</ul>
        </Panel>
        <Panel title="Record" level={2}>
          <dl className="lab-kv">
            <div><dt>Database</dt><dd>{isNum(o.db.sizeBytes) ? `${(o.db.sizeBytes / 1048576).toFixed(1)} MB` : DASH}{isNum(o.db.projectedBytesPerYear) ? ` · about ${Math.round(o.db.projectedBytesPerYear / 1048576)} MB a year` : ''}</dd></div>
            <div><dt>Journal head</dt><dd className="num small lab-hash">{o.db.head.slice(0, 24)}…</dd></div>
            <div><dt>Started</dt><dd>{fmtDateTimeShort(o.createdAt)}</dd></div>
            <div><dt>Conversational assistant</dt><dd>{o.llm ? 'On (owner only; each question uses the Claude API)' : 'Off: answers come from the record only'}</dd></div>
          </dl>
          <OwnerSignIn compact />
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Decisions
function Decisions() {
  const [tier, setTier] = useState('all');
  const [status, setStatus] = useState('all');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const { data, error, retry } = useLab(LAPI.decisions({ tier, status, q: query, limit: 100, offset: page * 100 }), 60000);
  return (
    <Panel flush title="Decisions" level={2} sub={data ? `${fmtInt(data.total)} matching` : null}>
      <form className="d-toolbar-row lab-filters" onSubmit={(e) => { e.preventDefault(); setQuery(q); setPage(0); }}>
        <Segmented label="Verdict" value={tier} onChange={(v) => { setTier(v); setPage(0); }} options={[{ id: 'all', label: 'All' }, { id: 'top', label: 'Top' }, { id: 'developing', label: 'Developing' }, { id: 'rejected', label: 'Rejected' }]} />
        <Segmented label="Status" value={status} onChange={(v) => { setStatus(v); setPage(0); }} options={[{ id: 'all', label: 'All' }, { id: 'open', label: 'Open' }, { id: 'resolved', label: 'Resolved' }]} />
        <label className="sr-only" htmlFor="lab-q">Search titles</label>
        <input id="lab-q" className="input input-sm lab-search" placeholder="Search titles" value={q} onChange={(e) => setQ(e.target.value)} />
      </form>
      {!data ? (error ? <Failed error={error} retry={retry} /> : <Loading h={60} n={3} />) : (
        <>
          <Table caption="Decision record" empty="No decisions match." head={['Opened', 'Market', 'Side', 'Verdict', '#Price then', '#All-in', '#DIINE p', '#Evaluations', 'Outcome', '#Return', 'Review']} rows={data.rows.map((d) => (
            <tr key={d.id}>
              <td className="num">{fmtDateTimeShort(d.openedAt)}</td>
              <td><a href={labHref.decision(d.id)}>{d.title}</a> <VenueBadge venue={d.venue} />{d.imported && <span className="muted small"> · from 1.0</span>}</td>
              <td>{d.side === 'yes' ? 'BUY YES' : 'BUY NO'}</td>
              <td>{TIER_LABEL[d.bestTier]}{d.tier !== d.bestTier ? <span className="muted small"> (now {TIER_LABEL[d.tier]})</span> : null}</td>
              <td className="num">{fmtCentsAuto(isNum(d.pm0) ? (d.side === 'yes' ? d.pm0 : 1 - d.pm0) * 100 : null)}</td>
              <td className="num">{fmtCentsAuto(d.cost0)}</td>
              <td className="num">{isNum(d.p0) ? pct(d.side === 'yes' ? d.p0 : 1 - d.p0, 0) : <span className="muted small">{isNum(d.q0) ? `exp. ${pct(d.side === 'yes' ? d.q0 : 1 - d.q0, 0)}` : 'market'}</span>}</td>
              <td className="num">{d.evaluations}</td>
              <td>{d.status === 'open' ? <span className="muted">open</span> : `${String(d.outcome).toUpperCase()}${d.outcome === d.side ? ' · won' : d.outcome === 'void' ? '' : ' · lost'}`}</td>
              <td className={cx('num', d.simReturn > 0 ? 'pos' : d.simReturn < 0 ? 'neg' : null)}>{spct(d.simReturn)}</td>
              <td>{d.quadrant ? <QuadBadge q={d.quadrant} label={d.quadrantLabel} /> : <span className="muted small">{d.status === 'open' ? DASH : 'pending'}</span>}</td>
            </tr>
          ))} />
          {data.total > 100 && <div className="row lab-pager"><Button size="sm" variant="ghost" icon="arrow-left" disabled={!page} onClick={() => setPage(page - 1)}>Newer</Button><span className="muted small">{page * 100 + 1}–{Math.min(data.total, (page + 1) * 100)} of {fmtInt(data.total)}</span><Button size="sm" variant="ghost" iconRight="arrow-right" disabled={(page + 1) * 100 >= data.total} onClick={() => setPage(page + 1)}>Older</Button></div>}
        </>
      )}
    </Panel>
  );
}

const KIND_LABEL = { 'decision.opened': 'First evaluation (full record)', 'decision.revised': 'Revision', 'decision.resolved': 'Outcome', 'decision.imported': 'Imported from research engine 1.0' };
export function DecisionPage({ id }) {
  const { data, error, loading, retry } = useLab(LAPI.decision(id), 60000);
  const d = data && data.decision;
  useDiineTitle(d ? d.title : 'Decision');
  if (!data && loading) return <div className="page-stack diine"><Loading h={140} n={3} /></div>;
  if (!data) return <div className="page-stack diine"><PageHeader title="Decision" crumbs={[{ label: 'DIINE Lab', href: labHref.lab() }, { label: 'Decisions', href: labHref.lab('decisions') }]} /><Failed error={error} retry={retry} /></div>;
  const op = data.opening || {};
  const f = data.features || {};
  const pm = data.postmortem;
  const sideP = (p) => (isNum(p) ? (d.side === 'yes' ? p : 1 - p) : null);
  return (
    <div className="page-stack diine lab">
      <PageHeader title={d.title} crumbs={[{ label: 'DIINE Lab', href: labHref.lab() }, { label: 'Decisions', href: labHref.lab('decisions') }]} sub={`${d.category || 'Market'} · ${d.origin || ''} · ${d.venue === 'kalshi' ? 'Kalshi' : 'Polymarket'} ${d.ticker}`}
        actions={d.recId ? <Button size="sm" variant="secondary" href={diineHref.rec(d.recId)} iconRight="arrow-right">Research page</Button> : null} />
      <Stats items={[
        ['Verdict', TIER_LABEL[d.bestTier], d.tier !== d.bestTier ? `now ${TIER_LABEL[d.tier]}` : `${d.evaluations} evaluation${d.evaluations === 1 ? '' : 's'}`],
        ['Side', d.side === 'yes' ? 'BUY YES' : 'BUY NO'],
        ['Price when first seen', fmtCentsAuto(isNum(d.pm0) ? sideP(d.pm0) * 100 : null), `all-in ${fmtCentsAuto(d.cost0)}`],
        ['DIINE probability', isNum(d.p0) ? pct(sideP(d.p0)) : 'at market', isNum(d.q0) ? `experimental ${pct(sideP(d.q0))}` : null],
        ['Markouts (Yes)', ['h1', 'h6', 'h24'].map((h) => fmtCentsAuto(d.markouts[h])).join(' · '), 'after 1, 6 and 24 hours'],
        ['Outcome', d.status === 'open' ? 'Open' : String(d.outcome).toUpperCase(), d.status === 'open' ? (d.closes ? `closes ${fmtDateTimeShort(d.closes)}` : null) : `simulated return ${spct(d.simReturn)}`, d.status === 'open' ? null : d.outcome === d.side ? 'pos' : 'neg'],
      ]} />
      <div className="grid">
        {pm && (
          <Panel className="s-12" title="Postmortem" level={2} sub={`${pm.quadrantLabel}. Reviewed ${fmtDateTimeShort(pm.at)} against the record from the time, not hindsight.`} actions={<QuadBadge q={pm.quadrant} label={pm.quadrantLabel} />}>
            <dl className="pm-qa">
              {[['thesis', 'Was the thesis correct?'], ['probability', 'Was the probability reasonable?'], ['skill', 'Skill or luck?'], ['pricedIn', 'Was it already priced in?'], ['contradictions', 'Was contrary evidence overlooked?'], ['sources', 'Were the sources reliable?'], ['entry', 'Was a better entry available?'], ['sizing', 'Was it sized appropriately?'], ['signals', 'Which signals helped or misled?'], ['investigate', 'What to check before similar decisions?']].map(([k, qn]) => <div key={k}><dt>{qn}</dt><dd>{pm.data.answers[k]}</dd></div>)}
            </dl>
            {pm.data.proposals.length > 0 && <p className="small"><a href={labHref.lab('experiments')}>{pm.data.proposals.length} hypothes{pm.data.proposals.length === 1 ? 'is' : 'es'} opened for testing</a></p>}
          </Panel>
        )}
        <Panel className="s-7" title="What DIINE knew" level={2} sub={op.imported ? 'Imported from research engine 1.0, which kept the published record only.' : 'Recorded at the first evaluation and kept unchanged.'}>
          {op.thesis && <p>{op.thesis}</p>}
          {(op.estimates || []).length > 0 && (
            <Table caption="Estimates" head={['Engine', 'Status', '#Yes estimate', '#Interval']} rows={[
              <tr key="m"><th scope="row">Market price</th><td><span className="muted small">benchmark</span></td><td className="num">{pct(op.marketProbability)}</td><td className="num">{DASH}</td></tr>,
              ...op.estimates.map((e) => <tr key={e.engine}><th scope="row">{e.engine}<span className="muted small"> · {e.family}</span></th><td>{e.status}</td><td className="num">{pct(e.q)}</td><td className="num">{pct(e.lo, 0)}–{pct(e.hi, 0)}</td></tr>),
            ]} />
          )}
          {(op.gates || []).length > 0 && <p className="small"><strong>Gates:</strong> {op.gates.map((g) => `${g.key} ${g.status}`).join(' · ')}</p>}
          {(op.rejects || []).length > 0 && <ul className="d-bullets">{op.rejects.map((r) => <li key={r.key}>{r.text}</li>)}</ul>}
          {(op.why || []).length > 0 && <ul className="d-bullets">{op.why.map((w) => <li key={w}>{w}</li>)}</ul>}
          {op.counterargument && <p className="small"><strong>Counterargument at the time.</strong> {op.counterargument}</p>}
          {(op.news || []).length > 0 && <ul className="nw-facts">{op.news.map((n) => <li key={n.id}><a href={n.url} target="_blank" rel="noopener noreferrer nofollow">{n.title}</a><span className="muted small"> · {n.domain} · first reported {fmtDateTimeShort(n.originalAt)} · {n.freshness}{n.reaction && n.reaction.verdict ? ` · ${n.reaction.verdict}` : ''}</span></li>)}</ul>}
          <details className="o-more"><summary>Recorded features</summary><dl className="lab-kv lab-kv-tight">{Object.entries(f).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length)).map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="small">{Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd></div>)}</dl></details>
        </Panel>
        <div className="s-5 stack">
          <Panel title="Your feedback" level={2}>
            <FeedbackPanel heading={false} targetType="decision" targetId={d.id} title={d.title} onDone={retry} />
            {data.feedback.length > 0 && (
              <ul className="lab-list fb-history">{data.feedback.map((x) => <li key={x.id}><span className="muted small">{fmtDateTimeShort(x.at)} · {x.redacted ? 'owner feedback, visible when signed in' : x.tags.map((t) => (QUICK.find((q) => q[0] === t) || [t, t])[1]).join(', ') || 'comment'}</span>{x.text && <p className="small">“{x.text}”</p>}<FeedbackResult interpretation={x.interpretation} /></li>)}</ul>
            )}
          </Panel>
          <Panel title="Similar resolved decisions" level={2} sub="Matched on what was known at the time: category, engine, price, time to close, evidence families, news freshness, resolution wording, market reaction.">
            {!data.similar.n ? <p className="muted small">None resolved yet.</p> : (
              <>
                <p className="small">{data.similar.n} similar: {data.similar.won} went DIINE’s way; mean simulated return {spct(data.similar.meanReturn)}.</p>
                <ul className="lab-list">{data.similar.cases.map((s) => <li key={s.id}><a href={labHref.decision(s.id)}>{s.title}</a> <span className="muted small">{s.side.toUpperCase()} · {s.won ? 'won' : 'lost'} · {spct(s.simReturn)} · similarity {s.similarity}</span></li>)}</ul>
              </>
            )}
          </Panel>
        </div>
        <Panel className="s-6" flush title="Model verdicts" level={2} sub="The first time each model reached each verdict on this decision.">
          <Table caption="Model verdicts" head={['Model', 'Verdict', 'When', '#p (side)', '#Lower', '#All-in']} rows={data.verdicts.map((v) => <tr key={`${v.model}${v.tier}`}><th scope="row">{v.model}</th><td>{TIER_LABEL[v.tier]}</td><td className="num">{fmtDateTimeShort(v.at)}</td><td className="num">{pct(v.p_side)}</td><td className="num">{pct(v.p_side_lo)}</td><td className="num">{fmtCentsAuto(v.cost)}</td></tr>)} empty="No model verdicts (imported decision)." />
        </Panel>
        <Panel className="s-6" flush title="Paper orders" level={2} sub="Sent after the simulated latency against a fresh book; skipped and failed orders are kept with their reasons.">
          <Table caption="Orders" head={['When', 'Portfolio', 'Action', 'Status', '#Contracts', '#Average', '#Cash', 'Reason']} rows={data.orders.map((o) => <tr key={o.id}><td className="num">{fmtDateTimeShort(o.decided_at)}</td><td>{o.portfolio.replace(/^pf-/, '')}</td><td>{o.action}</td><td>{o.status}</td><td className="num">{fmtInt(o.contracts)}</td><td className="num">{fmtCentsAuto(o.avg_cents)}</td><td className="num">{usd(o.cash_usd)}</td><td className="small">{o.reason || DASH}</td></tr>)} empty="No portfolio ordered it." />
        </Panel>
        <Panel className="s-12" title="Journal" level={2} sub="Every entry for this decision, in order. Entries are hash-chained; none can be changed or removed.">
          <ol className="lab-timeline">{data.events.map((e) => <li key={e.seq}><span className="num muted small">#{e.seq} · {fmtDateTimeShort(e.at)}</span> <strong>{KIND_LABEL[e.kind] || e.kind}</strong>{e.kind === 'decision.revised' && e.data.light ? <span className="small"> · {TIER_LABEL[e.data.light.tier]}, Yes {fmtCentsAuto(e.data.light.mid)}, all-in {fmtCentsAuto(e.data.light.cost)}{e.data.periodic ? ' (periodic)' : ''}</span> : e.kind === 'decision.resolved' ? <span className="small"> · {String(e.data.outcome).toUpperCase()}, {spct(e.data.simReturn)}</span> : null}</li>)}</ol>
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Postmortems
function Postmortems() {
  const [quad, setQuad] = useState('all');
  const { data, error, retry } = useLab(LAPI.postmortems({ quadrant: quad }), 120000);
  if (!data) return error ? <Failed error={error} retry={retry} /> : <Loading />;
  const order = ['good-good', 'good-bad', 'bad-good', 'bad-bad', 'unclear-good', 'unclear-bad', 'held-won', 'held-lost'];
  return (
    <div className="grid">
      <Panel className="s-12" title="Decision quality against outcome" level={2} sub="A good decision can lose and a bad one can win. DIINE proposes changes only from decisions that were weak before the outcome, and tests them before using them.">
        <ul className="pm-quads">{order.map((k) => <li key={k}><button type="button" className={cx('pm-quad', quad === k && 'is-on')} aria-pressed={quad === k} onClick={() => setQuad(quad === k ? 'all' : k)}><QuadBadge q={k} label={data.quadrants[k]} /><span className="num">{fmtInt(data.counts[k] || 0)}</span></button></li>)}</ul>
      </Panel>
      <Panel className="s-12" flush title={quad === 'all' ? 'All postmortems' : data.quadrants[quad]} level={2}>
        <Table caption="Postmortems" empty="No postmortems yet: they are written when markets resolve." head={['Reviewed', 'Decision', 'Kind', 'Review', '#Return', '#DIINE gave the outcome', '#Markout', 'Weak points', 'Hypotheses']} rows={data.rows.map((p) => (
          <tr key={p.id}><td className="num">{fmtDateTimeShort(p.at)}</td><td><a href={labHref.decision(p.decision)}>{p.title}</a> <span className="muted small">{String(p.side).toUpperCase()}</span></td><td>{p.kind === 'recommendation' ? 'Top' : p.kind === 'watch' ? 'Developing' : 'Rejected'}</td><td><QuadBadge q={p.quadrant} label={p.quadrantLabel} />{p.factError && <Badge tone="danger" size="sm">fact misread</Badge>}</td><td className={cx('num', p.simReturn > 0 ? 'pos' : p.simReturn < 0 ? 'neg' : null)}>{spct(p.simReturn)}</td><td className="num">{pct(p.surprise, 0)}</td><td className="num">{isNum(p.markout) ? `${p.markout > 0 ? '+' : ''}${p.markout}¢` : DASH}</td><td className="small">{(p.weaknesses || []).map((w) => w.label).slice(0, 3).join('; ') || DASH}</td><td className="num">{p.proposals || DASH}</td></tr>
        ))} />
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- Feedback center
function FeedbackCenter() {
  const { data, error, retry } = useLab(LAPI.feedback, 120000);
  if (!data) return error ? <Failed error={error} retry={retry} /> : <Loading />;
  const r = data.record;
  return (
    <div className="grid">
      <Panel className="s-7" title="General feedback" level={2} sub="For anything not tied to one recommendation. Feedback on a recommendation is given on its card or its decision page.">
        <FeedbackPanel heading={false} targetType="general" targetId={null} onDone={retry} />
      </Panel>
      <Panel className="s-5" title="Your track record" level={2} sub={r ? r.note : 'Visible to the owner.'}>
        {!r ? <OwnerSignIn compact /> : !r.n ? <p className="muted small">No resolved decision carries your feedback yet.</p> : (
          <>
            <Stats items={[['Your calls right', pct(r.accuracy.rate, 0), `${r.accuracy.k} of ${r.accuracy.n} · ${pct(r.accuracy.lo, 0)}–${pct(r.accuracy.hi, 0)}`], ['DIINE on the same', pct(r.diine.rate, 0), `${r.diine.k} of ${r.diine.n}`]]} />
            {r.byConcern.length > 0 && <Table caption="By concern" head={['When you said', '#Times', '#Decision lost']} rows={r.byConcern.map((c) => <tr key={c.concern}><th scope="row">{c.label}</th><td className="num">{c.n}</td><td className="num">{c.lost} ({pct(c.lost / c.n, 0)})</td></tr>)} />}
          </>
        )}
      </Panel>
      <Panel className="s-12" title="All feedback" level={2} sub={data.owner ? null : 'Your comments and DIINE’s replies are shown when you sign in.'}>
        {!data.rows.length ? <EmptyState compact title="No feedback yet." /> : (
          <ul className="lab-list fb-history">{data.rows.map((x) => (
            <li key={x.id}>
              <p className="small"><span className="muted">{fmtDateTimeShort(x.at)} · </span>{x.decision ? <a href={labHref.decision(x.decision)}>{x.decision}</a> : 'General'}{x.redacted ? ' · visible to the owner' : ` · ${x.tags.map((t) => (QUICK.find((q) => q[0] === t) || [t, t])[1]).join(', ') || 'comment'}${x.stance ? ` · ${x.stance > 0 ? 'positive' : 'negative'} view` : ''}`}</p>
              {x.text && <p className="small">“{x.text}”</p>}
              <FeedbackResult interpretation={x.interpretation} />
            </li>
          ))}</ul>
        )}
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- Experiments (investigations)
function StatLine({ s, label }) {
  if (!s) return <p className="muted small">{label}: not computed yet.</p>;
  return <p className="small"><strong>{label}:</strong> {s.matched} decisions the rule would skip ({pct(s.matchedMean)} mean return) vs {s.kept} it would keep ({pct(s.keptMean)}){isNum(s.lo) ? `; difference ${pct(s.diff)} (90% ${pct(s.lo)} to ${pct(s.hi)})` : ''}{isNum(s.q) ? `, q = ${s.q}` : ''}{s.notApplicable ? `; ${s.notApplicable} lack the data` : ''}.</p>;
}
function Experiments() {
  const { data, error, retry } = useLab(LAPI.investigations, 120000);
  if (!data) return error ? <Failed error={error} retry={retry} /> : <Loading />;
  const T = data.test;
  const groups = ['testing', 'supported', 'refuted', 'inconclusive'];
  return (
    <div className="grid">
      <div className="s-12"><Banner tone="info" icon="workflow" title="How a hypothesis is tested.">The decisions that existed when a hypothesis was raised suggested it, so they can’t confirm it. The verdict uses only published decisions opened afterwards: supported when at least {T.minEach} on each side differ with the 90% interval above zero, the skipped ones lost money on average and the Benjamini–Hochberg q-value across open hypotheses is at most {T.q}; refuted when the interval is below zero or {T.refuteEach}+ each side show no benefit; inconclusive after {T.expireDays} days. A supported rule becomes a challenger model, which must then beat the champion before the owner can promote it.</Banner></div>
      {groups.map((g) => { const rows = data.rows.filter((i) => i.status === g); if (!rows.length && g !== 'testing') return null; return (
        <Panel key={g} className="s-12" title={`${INV[g][1]} (${rows.length})`} level={2}>
          {!rows.length ? <p className="muted small">No hypothesis is under test. They come from postmortems of weak decisions, the owner’s feedback, the weekly screens and the assistant.</p> : (
            <ul className="lab-cards">{rows.map((i) => (
              <li key={i.id} className="lab-card">
                <header><InvBadge status={i.status} /> <span className="muted small">from {i.source} · opened {fmtDateShort(i.openedAt)} · {(i.discovery && i.discovery.examples ? i.discovery.examples.length : 0)} example{i.discovery && i.discovery.examples && i.discovery.examples.length === 1 ? '' : 's'}</span></header>
                <h3 className="lab-card-t">{i.ruleText}</h3>
                <p className="small">{i.hypothesis}</p>
                <StatLine s={i.discovery && i.discovery.stats} label="In-sample (what suggested it; not evidence)" />
                <StatLine s={i.confirmation} label="Later decisions (the test)" />
                {i.verdict && <p className="small"><strong>Verdict:</strong> {i.verdict.reason}</p>}
                {i.model && <p className="small">Challenger created: <a href={labHref.portfolio(i.model)}>{i.model}</a></p>}
              </li>
            ))}</ul>
          )}
        </Panel>
      ); })}
    </div>
  );
}

// ---------------------------------------------------------------- Strategy lab, versions
function Criteria({ c }) {
  if (!c) return null;
  return (
    <>
      <ul className="o-checks">{c.criteria.map((k) => <li key={k.key} className={k.pass ? 'is-ok' : 'is-no'}><Icon n={k.pass ? 'circle-check' : 'circle-x'} size={14} /><span><strong>{k.label}:</strong> {String(k.value)} <span className="muted small">(needs {k.threshold})</span></span></li>)}</ul>
      <p className="muted small">{c.opportunities} opportunities since {fmtDateShort(c.since)}; the model took {c.takenByModel}, the champion {c.takenByChampion}. {c.note}</p>
    </>
  );
}
function NewExperiment({ rules, onDone }) {
  const [tpl, setTpl] = useState(rules[0] ? rules[0].template : '');
  const [param, setParam] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const PARAM = { extreme_price: ['min', 'Minimum side price (¢)', 10], long_lockup: ['hours', 'Maximum hours to close', 720], thin_depth: ['usd', 'Minimum depth within 2¢ ($)', 1000], min_families: ['n', 'Independent families required', 3], min_edge: ['cents', 'Minimum edge (points)', 8], already_moved: ['cents', 'Prior move toward the side (¢)', 5], category_exclude: ['category', 'Category', 'Crypto'], engine_exclude: ['engine', 'Engine', 'crypto-model'], engine_category_exclude: ['engine', 'Engine (and category below)', 'crypto-model'] };
  const p = PARAM[tpl];
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    const v = param || (p ? String(p[2]) : '');
    const params = p ? { [p[0]]: /^\d+(\.\d+)?$/.test(v) ? Number(v) : v } : {};
    try { const r = await labFetch(LAPI.models, { method: 'POST', body: { name: name || undefined, rules: [{ template: tpl, params }] } }); setMsg(`Created ${r.model.id}. It starts its own paper portfolio now and builds its record from here.`); onDone(); } catch (ex) { setMsg(ex.message); }
    setBusy(false);
  };
  return (
    <form className="lab-form" onSubmit={submit}>
      <Field id="nx-rule" label="Rule added to the champion’s policy"><select id="nx-rule" className="select" value={tpl} onChange={(e) => { setTpl(e.target.value); setParam(''); }}>{rules.map((r) => <option key={r.template} value={r.template}>{r.label}</option>)}</select></Field>
      {p && <Field id="nx-p" label={p[1]}><input id="nx-p" className="input input-sm" value={param} placeholder={String(p[2])} onChange={(e) => setParam(e.target.value)} /></Field>}
      <Field id="nx-n" label="Name" optional><input id="nx-n" className="input input-sm" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></Field>
      <Button type="submit" size="sm" variant="secondary" loading={busy}>Start experiment</Button>
      {msg && <p className="small" role="status">{msg}</p>}
    </form>
  );
}
function Strategies() {
  const { data, error, retry } = useLab(LAPI.models, 120000);
  const { signedIn } = useOwner();
  const [msg, setMsg] = useState(null);
  if (!data) return error ? <Failed error={error} retry={retry} /> : <Loading />;
  const promote = async (m) => {
    setMsg(null);
    try { await labFetch(LAPI.promote(m.id), { method: 'POST', body: { reason: 'Promoted from the Strategy lab' } }); setMsg(`${m.id} is now the champion.`); retry(); } catch (ex) { setMsg(ex.message); }
  };
  return (
    <div className="grid">
      {msg && <div className="s-12"><Banner tone="info" icon="info" title="Promotion.">{msg}</Banner></div>}
      {data.rows.map((m) => (
        <Panel key={m.id} className="s-6" title={m.name} level={2} sub={`${m.id} · version ${m.version}${m.parent ? ` · from ${m.parent}` : ''}`} actions={<RoleBadge role={m.role} />}>
          {m.notes && <p className="small">{m.notes}</p>}
          <dl className="lab-kv">
            <div><dt>Probability</dt><dd>{m.config.probability && m.config.probability.mode === 'experimental' ? `experimental engines at ${m.config.probability.weight} weight` : 'validated engines only'}</dd></div>
            <div><dt>Gate changes</dt><dd>{Object.keys(m.config.gates || {}).length ? Object.entries(m.config.gates).map(([k, v]) => `${k}: ${v}`).join(', ') : 'none'}</dd></div>
            <div><dt>Extra rules</dt><dd>{m.rules.length ? m.rules.join('; ') : 'none'}</dd></div>
            <div><dt>Trades</dt><dd>{(m.config.trades || ['top']).join(', ')} · Kelly fraction {m.config.kelly}</dd></div>
            <div><dt>Paper portfolio</dt><dd><a href={labHref.portfolio(m.id)}>{usd(m.portfolio.value)}</a> ({spct(m.portfolio.totalReturn, 2)}; {m.portfolio.open} open, {m.portfolio.closed} closed)</dd></div>
          </dl>
          {m.comparison && <><h3 className="d-h3">Against the champion</h3><Criteria c={m.comparison} /></>}
          {m.role !== 'champion' && signedIn && <Button size="sm" variant="secondary" disabled={!(m.comparison && m.comparison.eligible)} onClick={() => promote(m)}>Promote to champion</Button>}
        </Panel>
      ))}
      <Panel className="s-12" title="Start an experiment" level={2} sub="An experiment is the champion’s policy plus one rule, run on its own paper portfolio from now on. Its record starts empty; nothing is back-filled. Risk limits are not part of a model and can’t be loosened here.">
        {signedIn ? <NewExperiment rules={data.rules} onDone={retry} /> : <OwnerSignIn compact />}
      </Panel>
    </div>
  );
}
function Versions() {
  const { data, error, retry } = useLab(LAPI.models, 120000);
  const { signedIn } = useOwner();
  const [msg, setMsg] = useState(null);
  if (!data) return error ? <Failed error={error} retry={retry} /> : <Loading />;
  const champ = data.rows.find((m) => m.role === 'champion');
  const former = data.rows.filter((m) => m.role === 'former-champion');
  const rollback = async (m) => { try { await labFetch(LAPI.promote(m.id), { method: 'POST', body: { rollback: true, reason: 'Rollback from Model versions' } }); setMsg(`Rolled back to ${m.id}.`); retry(); } catch (ex) { setMsg(ex.message); } };
  return (
    <div className="grid">
      <Panel className="s-12" title="Current champion" level={2} sub="The champion’s policy decides what DIINE publishes as Top and Developing.">
        {champ && <p><strong>{champ.name}</strong> <span className="muted small">{champ.id} · version {champ.version} · since {fmtDateTimeShort(champ.createdAt)}</span></p>}
        {msg && <p className="small" role="status">{msg}</p>}
        {former.length > 0 && <ul className="lab-list">{former.map((m) => <li key={m.id}>{m.name} <span className="muted small">{m.id}</span> {signedIn && <Button size="sm" variant="ghost" icon="undo-2" onClick={() => rollback(m)}>Roll back to this</Button>}</li>)}</ul>}
      </Panel>
      <Panel className="s-12" flush title="Version history" level={2} sub="Every model created and every promotion, from the journal.">
        <Table caption="Model history" head={['When', 'Event', 'Model', 'Details']} rows={data.promotions.map((e, i) => <tr key={i}><td className="num">{fmtDateTimeShort(e.at)}</td><td>{e.kind === 'model.promoted' ? (e.rollback ? 'Rollback' : 'Promotion') : 'Created'}</td><td>{e.kind === 'model.promoted' ? `${e.from} → ${e.to}` : `${e.name} (${e.id})`}</td><td className="small">{e.kind === 'model.promoted' ? `${e.by}${e.reason ? `: ${e.reason}` : ''}` : `${e.role} · by ${e.by}${e.origin ? ` · ${e.origin}` : ''}`}</td></tr>)} />
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- Performance, weaknesses, knowledge
function Performance() {
  return (
    <div className="stack">
      <Panel title="Continuous improvement" level={2} sub="DIINE against the market and against its own earlier periods."><Improvement /></Panel>
      <PerformanceView />
    </div>
  );
}
function Weaknesses() {
  const { data, error, retry } = useLab(LAPI.weaknesses, 300000);
  const { data: m } = useLab(LAPI.missed, 300000);
  if (!data) return error ? <Failed error={error} retry={retry} /> : <Loading />;
  return (
    <div className="grid">
      <Panel className="s-12" flush title="Where DIINE goes wrong" level={2} sub="Counts from postmortems of published decisions, the missed-opportunity record, calibration, suspensions and missing data. Counts are leads; tests decide.">
        <Table caption="Weaknesses" empty="Nothing stands out yet: too few decisions have resolved." head={['Weakness', 'Source', '#Decisions', '#Losses', 'Status']} rows={data.rows.map((w) => <tr key={w.tag}><th scope="row">{w.label}</th><td>{w.kind}</td><td className="num">{fmtInt(w.n)}</td><td className="num">{isNum(w.losses) ? fmtInt(w.losses) : DASH}</td><td>{w.investigation ? <a href={labHref.lab('experiments')}>{w.investigationStatus}</a> : w.investigationStatus}</td></tr>)} />
      </Panel>
      <Panel className="s-12" flush title="Missed opportunities" level={2} sub={m ? m.note : null}>
        {!m ? <Loading h={60} n={1} /> : (
          <>
            <div className="lab-pad"><Stats items={[['Passed over and resolved', fmtInt(m.total)], ['With a price to buy', fmtInt(m.priced)], ['If DIINE had taken all', pct(m.all.mean), ci(m.all)], ['Would have won', pct(m.winRate.rate, 0), m.winRate.n ? `${m.winRate.k} of ${m.winRate.n}` : null]]} /></div>
            <Table caption="Missed opportunities by reason" empty="None of the candidates DIINE passed on has resolved yet." head={['Why DIINE held back', '#Decisions', '#Priced', '#Won', '#Mean return', '#Interval', '#P&L per $100', 'Verdict']} rows={m.byReason.map((r) => <tr key={r.reason}><th scope="row">{r.label}{r.notExecutable && <Badge tone="muted" size="sm">thin</Badge>}</th><td className="num">{r.decisions}</td><td className="num">{r.priced}</td><td className="num">{pct(r.winRate.rate, 0)}</td><td className={cx('num', r.meanReturn.mean > 0 ? 'pos' : r.meanReturn.mean < 0 ? 'neg' : null)}>{spct(r.meanReturn.mean)}</td><td className="num muted small">{ci(r.meanReturn)}</td><td className="num">{usd(r.pnlPer100)}</td><td className="small">{r.verdict}</td></tr>)} />
          </>
        )}
      </Panel>
    </div>
  );
}
function Knowledge() {
  const { data, error, retry } = useLab(LAPI.knowledge, 300000);
  if (!data) return error ? <Failed error={error} retry={retry} /> : <Loading />;
  return (
    <Panel title="Findings" level={2} sub="Only hypotheses that reached a verdict on decisions made after they were raised. Disappointing results are kept with the rest.">
      {!data.rows.length ? <EmptyState compact title="No finding has reached a verdict yet.">Hypotheses need later decisions to resolve before they can be judged; see Experiments for those under test.</EmptyState> : (
        <ul className="lab-list">{data.rows.map((k) => <li key={k.id}><Badge tone={k.status === 'validated' ? 'success' : k.status === 'refuted' ? 'muted' : 'neutral'} size="sm">{k.status === 'validated' ? 'Holds' : k.status === 'refuted' ? 'Does not hold' : 'Undecided'}</Badge> <span className="small">{k.statement}</span> <span className="muted small">· {fmtDateShort(k.at)}</span></li>)}</ul>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------- Risk
function ModelPicker({ value, onChange }) {
  const { data } = useLab(LAPI.models, 300000);
  if (!data) return null;
  const cur = value || (data.rows.find((m) => m.role === 'champion') || {}).id;
  return (
    <label className="lab-picker"><span className="muted small">Model</span>
      <select className="select input-sm" value={cur} onChange={(e) => onChange(e.target.value)}>
        {data.rows.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.role === 'former-champion' ? 'former champion' : m.role})</option>)}
      </select>
    </label>
  );
}
function Risk() {
  const [model, setModel] = useState(null);
  const { data, error, retry } = useLab(LAPI.risk(model), 60000);
  const { signedIn } = useOwner();
  const [msg, setMsg] = useState(null);
  if (!data) return error ? <Failed error={error} retry={retry} /> : <Loading />;
  const L = data.limits;
  const clear = async () => { try { await labFetch(LAPI.breaker(data.model), { method: 'POST', body: {} }); setMsg('Breaker cleared.'); retry(); } catch (ex) { setMsg(ex.message); } };
  return (
    <div className="grid">
      <div className="s-12 d-toolbar-row"><ModelPicker value={model} onChange={setModel} /></div>
      {data.halt.halted && <div className="s-12"><Banner tone="danger" icon="shield-alert" title="New positions are halted." actions={data.breaker && data.breaker.tripped && !data.breaker.clearedAt && signedIn ? <Button size="sm" variant="secondary" onClick={clear}>Clear the breaker</Button> : null}>{data.halt.halted}{msg ? ` ${msg}` : ''}</Banner></div>}
      <Panel className="s-5" title="Fixed limits" level={2} sub={data.note}>
        <dl className="lab-kv">
          <div><dt>Kelly fraction</dt><dd>{L.kellyMax} × Kelly at the lower probability bound</dd></div>
          <div><dt>Per position</dt><dd>{L.maxPositionPct}% of equity</dd></div>
          <div><dt>Per correlated group</dt><dd>{L.maxGroupPct}% of equity</dd></div>
          <div><dt>Total exposure</dt><dd>{L.maxExposurePct}% of equity</dd></div>
          <div><dt>Cash reserve</dt><dd>at least {L.minCashPct}% of equity</dd></div>
          <div><dt>Open positions</dt><dd>at most {L.maxPositions}</dd></div>
          <div><dt>Lock-up</dt><dd>markets closing within {L.maxLockupDays} days</dd></div>
          <div><dt>Liquidity</dt><dd>at most {L.maxDepthShare * 100}% of depth within 2¢; minimum order ${L.minOrderUsd}</dd></div>
          <div><dt>Drawdown breaker</dt><dd>{L.maxDrawdownPct}% from peak; the owner clears it</dd></div>
          <div><dt>Daily loss limit</dt><dd>{L.dailyLossPct}%; clears the next Eastern day</dd></div>
          <div><dt>Execution</dt><dd>{L.latencyMs / 1000}s latency, then a fresh book; limit {L.limitSlackCents}¢ above the price seen</dd></div>
        </dl>
      </Panel>
      <div className="s-7 stack">
        <Panel title="Exposure" level={2}>
          <Stats items={[['Equity', usd(data.equity)], ['Cash', usd(data.cash)], ['Invested', usd(data.invested)], ['Utilization', pct(data.utilization, 1)], ['Regime', data.regime.regime, data.regime.note || null]]} />
          <Table caption="Correlated groups" empty="No open positions." head={['Group', '#Positions', '#Cost', '#Share of equity']} rows={data.groups.map((g) => <tr key={g.key}><th scope="row">{g.key}</th><td className="num">{g.positions.length}</td><td className="num">{usd(g.cost)}</td><td className="num">{pct(g.share, 1)}</td></tr>)} />
        </Panel>
        <Panel title="Stress tests" level={2} sub="What the open positions would do to equity.">
          <Table caption="Stress tests" head={['Scenario', '#P&L', '#Of equity']} rows={data.stress.map((s) => <tr key={s.key}><th scope="row">{s.label}</th><td className={cx('num', s.pnl < 0 ? 'neg' : s.pnl > 0 ? 'pos' : null)}>{usd(s.pnl)}</td><td className="num">{isNum(s.pctOfEquity) ? `${s.pctOfEquity.toFixed(1)}%` : DASH}</td></tr>)} />
          <p className="small">Monte Carlo of settlement ({fmtInt(data.monteCarlo.sims)} runs; correlated positions share one draw): mean {usd(data.monteCarlo.mean)}, 5th percentile {usd(data.monteCarlo.p5)}, chance of a loss {pct(data.monteCarlo.pLoss, 0)}. At the lower probability bounds: 5th percentile {usd(data.monteCarloLower.p5)}, chance of a loss {pct(data.monteCarloLower.pLoss, 0)}.</p>
          <p className="small">Risk of ruin: {data.ruin.available ? `${pct(data.ruin.probability, 1)} chance of halving equity within ${data.ruin.bets} bets like the last ${data.ruin.basedOn}` : data.ruin.reason}</p>
        </Panel>
      </div>
      <Panel className="s-12" flush title="Methods" level={2}>
        <Table caption="Risk methods" head={['Method', 'Status', 'Detail']} rows={data.methods.map((m) => <tr key={m.name}><th scope="row">{m.name}</th><td>{m.status}</td><td className="small">{m.note}</td></tr>)} />
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- Reports
function Reports() {
  const { data, error, retry } = useLab(LAPI.reports, 300000);
  if (!data) return error ? <Failed error={error} retry={retry} /> : <Loading />;
  return (
    <Panel flush title="Reviews" level={2} sub={`Next: daily ${fmtDateTimeShort(data.next.daily)} · weekly ${fmtDateTimeShort(data.next.weekly)} · monthly ${fmtDateTimeShort(data.next.monthly)}. Reviews read the record and may open hypotheses; they can’t change models, permissions or risk limits.`}>
      <Table caption="Reports" head={['When', 'Review', 'Period']} rows={data.rows.map((r) => <tr key={r.id}><td className="num">{fmtDateTimeShort(r.at)}</td><td><a href={labHref.report(r.id)}>{r.kind[0].toUpperCase() + r.kind.slice(1)} review</a></td><td className="num small">{fmtDateShort(r.period_start)} – {fmtDateShort(r.period_end)}</td></tr>)} />
    </Panel>
  );
}
function Report({ id }) {
  const { data, error, retry } = useLab(LAPI.report(id), 0);
  if (!data) return error ? <Failed error={error} retry={retry} /> : <Loading />;
  const d = data.data;
  const R = d.resolved;
  return (
    <div className="grid">
      <Panel className="s-12" title={d.headline} level={2} sub={`${fmtDateTimeShort(d.from)} – ${fmtDateTimeShort(d.to)}${d.note ? ` · ${d.note}` : ''}`}>
        <Stats items={[['Resolved', fmtInt(R.total), R.voided ? `${R.voided} voided` : null], ['Top', `${R.byKind.recommendation.won} of ${R.byKind.recommendation.priced} won`, isNum(R.byKind.recommendation.meanReturn) ? `mean ${spct(R.byKind.recommendation.meanReturn)}` : null], ['Developing', `${R.byKind.watch.won} of ${R.byKind.watch.priced} won`], ['Rejected', `${R.byKind.rejected.won} of ${R.byKind.rejected.priced} would have won`], ['Research cycles', d.dataQuality.cycles ? `${d.dataQuality.ok} of ${d.dataQuality.cycles}` : DASH, d.dataQuality.medianSeconds ? `median ${d.dataQuality.medianSeconds}s` : null], ['Integrity', d.integrity.ok ? 'Verified' : 'FAILED', `${fmtInt(d.integrity.events)} events`, d.integrity.ok ? 'pos' : 'neg']]} />
      </Panel>
      {R.items.length > 0 && <Panel className="s-12" flush title="Resolved published decisions" level={2}><Table caption="Resolved" head={['Decision', 'Verdict', 'Outcome', '#Return', 'Review']} rows={R.items.map((x) => <tr key={x.id}><td><a href={labHref.decision(x.id)}>{x.title}</a></td><td>{TIER_LABEL[x.tier]}</td><td>{String(x.outcome).toUpperCase()}</td><td className="num">{spct(x.simReturn)}</td><td>{x.quadrant ? <QuadBadge q={x.quadrant} /> : DASH}</td></tr>)} /></Panel>}
      <Panel className="s-6" title="Unusual errors" level={2} sub="Outcomes DIINE gave under 10%, and official facts read the wrong way.">{d.unusualErrors.length ? <ul className="lab-list">{d.unusualErrors.map((e) => <li key={e.decision}><a href={labHref.decision(e.decision)}>{e.title}</a> <span className="muted small">{e.factError ? 'fact misread' : `DIINE gave it ${pct(e.surprise, 0)}`}</span></li>)}</ul> : <p className="muted small">None.</p>}</Panel>
      <Panel className="s-6" title="Passed over, would have more than doubled" level={2}>{d.missed.length ? <ul className="lab-list">{d.missed.map((x) => <li key={x.id}><a href={labHref.decision(x.id)}>{x.title}</a> <span className="muted small">{spct(x.simReturn)} · {x.reason || TIER_LABEL[x.tier]}</span></li>)}</ul> : <p className="muted small">None.</p>}</Panel>
      <Panel className="s-6" title="Engines over time" level={2} sub="Last 14 days against the 60 before, for engines with 10+ resolved in each.">
        <ul className="lab-list">{d.deteriorating.map((x) => <li key={x.engine}><strong>{x.engine}</strong> <span className="muted small">{x.status}{isNum(x.diff) ? ` · ${spct(x.diff)} (90% ${spct(x.lo)} to ${spct(x.hi)})` : ''} · {x.recent} recent, {x.prior} before</span></li>)}</ul>
      </Panel>
      <Panel className="s-6" title="Data quality and feedback" level={2}>
        <p className="small">{d.dataQuality.researchErrors} research errors in the period{d.dataQuality.sampleErrors.length ? `: ${d.dataQuality.sampleErrors.map((e) => e.where).join(', ')}` : ''}. {d.feedback.n} feedback comment{d.feedback.n === 1 ? '' : 's'}{d.feedback.concerns.length ? ` (${d.feedback.concerns.map((c) => `${c.concern} ×${c.n}`).join(', ')})` : ''}.</p>
        <p className="small">Hypotheses re-tested: {d.investigations.tested}{d.investigations.changes.length ? `; ${d.investigations.changes.map((c) => `${c.id} ${c.status}`).join(', ')}` : '; no verdicts'}.</p>
        <p className="muted small lab-hash">Journal head {String(d.integrity.head).slice(0, 32)}…</p>
      </Panel>
      {d.performance && <Panel className="s-12" flush title="Paper portfolios" level={2}><Table caption="Portfolios" head={['Model', 'Role', '#Value', '#Period', '#Total', '#Max drawdown', '#Open', '#Closed']} rows={d.performance.map((p) => <tr key={p.model}><th scope="row">{p.model}</th><td><RoleBadge role={p.role} /></td><td className="num">{usd(p.value)}</td><td className="num">{spct(p.periodReturn, 2)}</td><td className="num">{spct(p.totalReturn, 2)}</td><td className="num">{pct(p.maxDrawdown, 2)}</td><td className="num">{p.open}</td><td className="num">{p.closed}</td></tr>)} /></Panel>}
      {d.modelVsMarket && <Panel className="s-6" title="DIINE against the market" level={2}><p className="small">{d.modelVsMarket.n} resolved decisions with DIINE probabilities ({d.modelVsMarket.events} events): Brier difference {sgn(d.modelVsMarket.brierDiff.mean)}{isNum(d.modelVsMarket.brierDiff.lo) ? ` (90% ${sgn(d.modelVsMarket.brierDiff.lo)} to ${sgn(d.modelVsMarket.brierDiff.hi)})` : ''}. {d.modelVsMarket.note}</p></Panel>}
      {d.recurringMistakes && <Panel className="s-6" title="Recurring weak points" level={2}>{d.recurringMistakes.length ? <ul className="lab-list">{d.recurringMistakes.map((x) => <li key={x.tag}>{x.label} <span className="muted small">×{x.n}</span></li>)}</ul> : <p className="muted small">None in losing published decisions this period.</p>}</Panel>}
      {d.newIndicators && <Panel className="s-6" title="Screens for new indicators" level={2} sub={d.newIndicators.note}><p className="small">{d.newIndicators.screened} splits screened, {d.newIndicators.testable} with enough data; {d.newIndicators.opened.length} opened as hypotheses.</p>{d.newIndicators.top.length > 0 && <ul className="lab-list">{d.newIndicators.top.map((x, i) => <li key={i} className="small">{x.rule.template} {JSON.stringify(x.rule.params)}: {x.matched} vs {x.kept}, difference {spct(x.diff)}{isNum(x.lo) ? ` (${spct(x.lo)} to ${spct(x.hi)})` : ''}</li>)}</ul>}</Panel>}
      {d.thresholds && <Panel className="s-6" title="Are the gates set right?" level={2} sub="Decisions that failed exactly one gate, by gate.">{d.thresholds.length ? <ul className="lab-list">{d.thresholds.map((x) => <li key={x.gate} className="small"><strong>{x.gate}</strong> ({x.decisions}): {x.suggestion}</li>)}</ul> : <p className="muted small">No near misses have resolved yet.</p>}</Panel>}
      {d.newsSources && d.newsSources.length > 0 && <Panel className="s-12" flush title="News sources on resolved decisions" level={2}><Table caption="News sources" head={['Source', '#Tier', '#Decisions', '#Went DIINE’s way', '#Mean return']} rows={d.newsSources.map((s) => <tr key={s.domain}><th scope="row">{s.domain}</th><td className="num">{s.tier}</td><td className="num">{s.decisions}</td><td className="num">{pct(s.winRate, 0)}</td><td className="num">{spct(s.meanReturn)}</td></tr>)} /></Panel>}
      {d.models && <Panel className="s-12" title="Champion against the others" level={2}>{d.models.map((x) => <div key={x.model}><h3 className="d-h3">{x.model}</h3><Criteria c={x.comparison} /></div>)}</Panel>}
      {d.methods && <Panel className="s-12" flush title="Methods considered" level={2}><Table caption="Methods" head={['Method', 'Needs', 'Status']} rows={d.methods.map((x) => <tr key={x.method}><th scope="row">{x.method}</th><td className="small">{x.prerequisite}</td><td className="small">{x.status}</td></tr>)} /></Panel>}
    </div>
  );
}

// ---------------------------------------------------------------- Autonomy
function Autonomy() {
  const { data, error, retry } = useLab(LAPI.autonomy, 120000);
  const { signedIn } = useOwner();
  const [msg, setMsg] = useState(null);
  const [reason, setReason] = useState('');
  if (!data) return error ? <Failed error={error} retry={retry} /> : <Loading />;
  const set = async (level) => { setMsg(null); try { await labFetch(LAPI.autonomy, { method: 'POST', body: { level, reason } }); setMsg(`Autonomy set to level ${level}.`); retry(); } catch (ex) { setMsg(ex.message); } };
  const rd = data.readiness;
  return (
    <div className="grid">
      <div className="s-12"><Banner tone="info" icon="lock" title="Real money is locked.">{data.realMoney}</Banner></div>
      <Panel className="s-12" title={`Level ${data.level}: ${data.name}`} level={2} sub={`Set ${fmtDateTimeShort(data.set.at)} by ${data.set.by}${data.set.reason ? `: ${data.set.reason}` : ''}`}>
        <ol className="lab-levels">{data.levels.map((l) => (
          <li key={l.level} className={cx('lab-level', l.level === data.level && 'is-current', !l.implemented && 'is-locked')}>
            <span className="lab-level-n">{l.level}</span>
            <div><strong>{l.name}</strong> {!l.implemented ? <Badge tone="muted" size="sm" icon="lock">Locked</Badge> : l.level === data.level ? <Badge tone="success" size="sm">Current</Badge> : null}<p className="small">{l.does}</p></div>
            {signedIn && l.implemented && l.level !== data.level && <Button size="sm" variant="ghost" onClick={() => set(l.level)}>Set</Button>}
          </li>
        ))}</ol>
        {signedIn ? <Field id="au-r" label="Reason for a change" optional><input id="au-r" className="input input-sm" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></Field> : <OwnerSignIn compact />}
        {msg && <p className="small" role="status">{msg}</p>}
      </Panel>
      <Panel className="s-12" flush title="Readiness for level 3" level={2} sub={rd.note}>
        <Table caption="Readiness" head={['Criterion', 'Now', 'Needs', 'Met']} rows={rd.criteria.map((c) => <tr key={c.key}><th scope="row">{c.label}</th><td className="num">{String(c.value)}</td><td className="num">{c.threshold}</td><td>{c.pass ? <Badge tone="success" size="sm">Met</Badge> : <Badge tone="muted" size="sm">Not yet</Badge>}</td></tr>)} />
      </Panel>
      <Panel className="s-12" flush title="Changes" level={2}>
        <Table caption="Autonomy history" head={['When', 'From', 'To', 'By', 'Reason']} rows={data.history.map((h, i) => <tr key={i}><td className="num">{fmtDateTimeShort(h.at)}</td><td className="num">{h.from ?? DASH}</td><td className="num">{h.to}</td><td>{h.by}</td><td className="small">{h.reason || DASH}</td></tr>)} />
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- Learning history
function History() {
  const [kinds, setKinds] = useState('all');
  const { data, error, retry } = useLab(LAPI.history({ kinds: kinds === 'all' ? '' : kinds, limit: 200 }), 60000);
  const now = useRealNow();
  if (!data) return error ? <Failed error={error} retry={retry} /> : <Loading />;
  const I = data.integrity;
  const F = [['all', 'Everything'], ['decision.opened,decision.resolved,decision.imported', 'Decisions'], ['order.filled,order.partial,order.failed,order.skipped,position.settled', 'Trading'], ['postmortem.created', 'Postmortems'], ['feedback.received', 'Feedback'], ['investigation.opened,investigation.closed,investigation.example', 'Hypotheses'], ['model.created,model.promoted,autonomy.set,risk.breaker,risk.breaker.cleared,portfolio.epoch', 'Governance'], ['report.created', 'Reports']];
  return (
    <div className="grid">
      <Panel className="s-12" title="Integrity" level={2} sub="Each journal entry carries a hash of its contents and of the entry before it, and the tables of record refuse edits and deletions. The whole chain is re-checked at start-up and in every daily review; the head hash is written to the server log each day as an outside witness.">
        <Stats items={[['Status', I && I.ok ? 'Verified' : 'FAILED', I ? `checked ${ago(now, I.checkedAt)}` : null, I && I.ok ? 'pos' : 'neg'], ['Entries', fmtInt(I && I.events)], ['Protected tables', I ? `${I.appendOnlyTriggers / 2} of ${I.expectedTriggers / 2}` : DASH, 'refuse edits and deletes'], ['Head', <span key="h" className="lab-hash">{String(data.head).slice(0, 16)}…</span>]]} />
        {I && !I.ok && <Banner tone="danger" icon="shield-alert" title="The record failed its check.">At entry {I.firstProblem && I.firstProblem.seq}: {I.firstProblem && I.firstProblem.reason}.</Banner>}
      </Panel>
      <Panel className="s-12" title="Journal" level={2} sub={Object.entries(data.byKind).map(([k, n]) => `${k} ${fmtInt(n)}`).join(' · ')}>
        <div className="d-toolbar-row"><Segmented label="Show" value={kinds} onChange={setKinds} options={F.map(([id, label]) => ({ id, label }))} /></div>
        <ol className="lab-timeline">{data.rows.map((e) => <li key={e.seq}><span className="num muted small">#{e.seq} · {fmtDateTimeShort(e.at)}</span> <Badge tone="neutral" size="sm">{e.kind}</Badge> {e.subject && /^d[a-z0-9]{8,}/.test(e.subject) ? <a href={labHref.decision(e.subject)} className="small">{e.summary}</a> : <span className="small">{e.summary}</span>}</li>)}</ol>
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- Ask DIINE
const SUGGESTED = ['What have you learned this week?', 'What is your biggest weakness?', 'Which strategy is performing best?', 'Why did you lose money yesterday?', 'Are you becoming more accurate?', 'Which opportunities did you miss?', 'Which of my assumptions are wrong?', 'What would happen during an economic shock?', 'Test a rule: skip long shots below 10¢', 'How are you doing?'];
function citeHref(c) { return c.type === 'decision' ? labHref.decision(c.id) : c.type === 'investigation' ? labHref.lab('experiments') : c.type === 'knowledge' ? labHref.lab('knowledge') : c.url || null; }
function Ask() {
  const { signedIn } = useOwner();
  const { data: o } = useLab(LAPI.lab, 0);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState([]);
  const [llm, setLlm] = useState(false);
  const ask = async (question, extra = {}) => {
    if (!question.trim()) return;
    setBusy(true);
    try { const r = await labFetch(LAPI.ask, { method: 'POST', body: { question, mode: llm ? 'llm' : 'record', ...extra } }); setLog((l) => [{ q: question, r }, ...l].slice(0, 20)); setQ(''); } catch (ex) { setLog((l) => [{ q: question, r: { answer: ex.message, error: true } }, ...l]); }
    setBusy(false);
  };
  return (
    <div className="grid">
      <Panel className="s-12" title="Ask about DIINE’s record" level={2} sub={o && o.llm ? 'Answers come from the record. Conversational mode (owner only) uses Claude with the same lookups; each question costs API usage.' : 'Answers come from the record, with the figures and decisions they rest on. Conversational mode is off on this server.'}>
        <form className="ask-form" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
          <label className="sr-only" htmlFor="ask-q">Question</label>
          <input id="ask-q" className="input" value={q} maxLength={800} placeholder="e.g. Why did you recommend “Bitcoin above $94,500”?" onChange={(e) => setQ(e.target.value)} />
          <Button type="submit" variant="primary" loading={busy} icon="send">Ask</Button>
        </form>
        {o && o.llm && signedIn && <label className="check-inline small"><input type="checkbox" checked={llm} onChange={(e) => setLlm(e.target.checked)} /> Conversational mode (uses the Claude API)</label>}
        <ul className="ask-suggest">{SUGGESTED.map((s) => <li key={s}><button type="button" className="fb-chip" onClick={() => ask(s)}>{s}</button></li>)}</ul>
      </Panel>
      <div className="s-12 stack">{log.map((x, i) => (
        <article key={i} className="ask-item">
          <p className="ask-q"><Icon n="message-square" size={14} /> {x.q}</p>
          <div className={cx('ask-a', x.r.error && 'is-error')}>{paras(x.r.answer).map((p, j) => <p key={j} className="ask-p">{p}</p>)}</div>
          {x.r.citations && x.r.citations.length > 0 && <p className="ask-cites small">Based on: {x.r.citations.map((c, j) => { const h = citeHref(c); return <React.Fragment key={j}>{j ? ' · ' : ''}{h ? <a href={h} target={c.url ? '_blank' : undefined} rel={c.url ? 'noopener noreferrer nofollow' : undefined}>{c.label}</a> : c.label}</React.Fragment>; })}</p>}
          {x.r.canOpen && <Button size="sm" variant="secondary" onClick={() => ask(x.q, { confirm: true })}>Test it on later decisions</Button>}
          <p className="muted small">{x.r.mode === 'llm' ? `Conversational answer (${x.r.model})` : 'Answered from the record'}{x.r.note ? ` · ${x.r.note}` : ''}</p>
        </article>
      ))}</div>
    </div>
  );
}

// ---------------------------------------------------------------- Paper portfolio
function EquityChart({ points, start, tbillRate = 0.043 }) {
  const W = 760; const Ht = 220; const P = { l: 64, r: 14, t: 12, b: 26 };
  if (!points || points.length < 2) return <p className="muted small">The equity curve appears after the portfolio’s first day of trading.</p>;
  const t0 = points[0].t; const t1 = points[points.length - 1].t;
  const bench = (t) => start * (1 + tbillRate) ** ((t - t0) / (365 * 86400e3));
  const vals = [...points.map((p) => p.equity), start, bench(t1)];
  let lo = Math.min(...vals); let hi = Math.max(...vals);
  const pad = Math.max(1, (hi - lo) * 0.12); lo -= pad; hi += pad;
  const x = (t) => P.l + ((t - t0) / Math.max(1, t1 - t0)) * (W - P.l - P.r);
  const y = (v) => P.t + (1 - (v - lo) / (hi - lo)) * (Ht - P.t - P.b);
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(p.equity).toFixed(1)}`).join(' ');
  const last = points[points.length - 1];
  return (
    <svg className="lab-equity" viewBox={`0 0 ${W} ${Ht}`} role="img" aria-label={`Equity from ${usd(points[0].equity)} to ${usd(last.equity)} between ${fmtDateShort(t0)} and ${fmtDateShort(t1)}; starting cash ${usd(start)}.`}>
      {[lo + (hi - lo) * 0.1, (lo + hi) / 2, hi - (hi - lo) * 0.1].map((v) => <g key={v}><line x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} className="lab-eq-grid" /><text x={P.l - 6} y={y(v) + 4} textAnchor="end" className="lab-eq-tick">{usd(v, 0)}</text></g>)}
      <line x1={P.l} x2={W - P.r} y1={y(start)} y2={y(start)} className="lab-eq-start" />
      <line x1={x(t0)} x2={x(t1)} y1={y(start)} y2={y(bench(t1))} className="lab-eq-bench" />
      <path d={path} className="lab-eq-line" />
      <text x={P.l} y={Ht - 6} className="lab-eq-tick">{fmtDateShort(t0)}</text>
      <text x={W - P.r} y={Ht - 6} textAnchor="end" className="lab-eq-tick">{fmtDateShort(t1)}</text>
    </svg>
  );
}
export function PortfolioPage({ model }) {
  const { data, error, loading, retry } = useLab(LAPI.portfolio(model), 30000);
  const { signedIn } = useOwner();
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState(null);
  useDiineTitle('Paper portfolio');
  const head = <PageHeader title="Paper portfolio" sub="DIINE’s simulated trading: real order books, simulated money. Entries, exits, sizing and staying in cash are DIINE’s; the risk limits are fixed. The record can’t be reset or edited, only closed and replaced by a new, separately numbered epoch." crumbs={[{ label: 'DIINE Lab', href: labHref.lab() }]} />;
  if (!data && loading) return <div className="page-stack diine lab">{head}<Loading /></div>;
  if (!data) return <div className="page-stack diine lab">{head}<Failed error={error} retry={retry} /></div>;
  const m = data.model; const pf = data.portfolio;
  const epoch = async () => { setMsg(null); try { await labFetch(LAPI.epoch(m.id), { method: 'POST', body: { reason } }); setMsg('A new epoch started; the old portfolio stays on record.'); retry(); } catch (ex) { setMsg(ex.message); } };
  const R = data.returns;
  return (
    <div className="page-stack diine lab">
      {head}
      <div className="d-toolbar-row"><ModelPicker value={m.id} onChange={(id) => { window.location.hash = labHref.portfolio(id); }} /><span className="muted small">{m.name} · epoch {pf.epoch} since {fmtDateTimeShort(pf.createdAt)}</span></div>
      {pf.breaker && pf.breaker.tripped && !pf.breaker.clearedAt && <Banner tone="danger" icon="shield-alert" title="Circuit breaker tripped.">Drawdown reached {pf.breaker.drawdownPct}% on {fmtDateTimeShort(pf.breaker.at)}. No new positions until the owner clears it on the Risk page.</Banner>}
      <Stats items={[
        ['Value', usd(data.value), `${spct(data.totalReturn, 2)} since start`, data.totalReturn > 0 ? 'pos' : data.totalReturn < 0 ? 'neg' : null],
        ['Cash', usd(data.cash), `${pct(1 - data.utilization, 0)} of equity`],
        ['Invested', usd(data.invested), `${data.open.length} open position${data.open.length === 1 ? '' : 's'}`],
        ['Realized P&L', usd(data.realizedPnl), `${data.wins} won · ${data.losses} lost`],
        ['Unrealized P&L', usd(data.unrealizedPnl), 'marked at the best bid'],
        ['Max drawdown', pct(data.maxDrawdown, 2)],
      ]} />
      <div className="grid">
        <Panel className="s-8" title="Equity" level={2} sub={`Against starting cash (dashed) and Treasury bills at 4.3% a year (dotted; ${spct(data.benchmarks.tbill, 3)} over ${data.benchmarks.days} days). Points every 30 minutes and on every trade.`}>
          <EquityChart points={data.equityCurve} start={pf.startCash} />
        </Panel>
        <Panel className="s-4" title="Returns" level={2}>
          <dl className="lab-kv">
            <div><dt>Today</dt><dd>{spct(R.day, 2)}</dd></div><div><dt>7 days</dt><dd>{spct(R.week, 2)}</dd></div><div><dt>30 days</dt><dd>{spct(R.month, 2)}</dd></div><div><dt>Since start</dt><dd>{spct(R.cumulative, 2)}</dd></div>
            <div><dt>Sharpe / Sortino</dt><dd>{isNum(data.sharpe) ? `${num(data.sharpe)} / ${num(data.sortino)}` : <span className="small">{data.riskNote}</span>}</dd></div>
            <div><dt>Utilization</dt><dd>{pct(data.utilization, 1)}</dd></div>
          </dl>
          {data.exposureByCategory.length > 0 && <><h3 className="d-h3">By category</h3><ul className="lab-list">{data.exposureByCategory.map((c) => <li key={c.category} className="small">{c.category}: {usd(c.cost)} ({pct(c.share, 1)})</li>)}</ul></>}
          {data.byStrategy.length > 0 && <><h3 className="d-h3">By strategy</h3><ul className="lab-list">{data.byStrategy.map((s) => <li key={s.origin} className="small">{s.origin}: {s.positions} position{s.positions === 1 ? '' : 's'}, P&L {usd(s.pnl)}</li>)}</ul></>}
        </Panel>
        <Panel className="s-12" flush title="Open positions" level={2}>
          <Table caption="Open positions" empty="All cash: no open positions." head={['Opened', 'Market', 'Side', '#Contracts', '#Cost', '#Mark', '#Value', '#P&L', '#DIINE p', 'Closes']} rows={data.open.map((p) => <tr key={p.id}><td className="num">{fmtDateTimeShort(p.openedAt)}</td><td>{p.decision ? <a href={labHref.decision(p.decision)}>{p.title}</a> : p.title} <VenueBadge venue={p.venue} /></td><td>{p.side.toUpperCase()}</td><td className="num">{fmtInt(p.contracts)}</td><td className="num">{usd(p.cost)}</td><td className="num">{fmtCentsAuto(p.markCents)}</td><td className="num">{usd(p.value)}</td><td className={cx('num', p.pnl > 0 ? 'pos' : p.pnl < 0 ? 'neg' : null)}>{usd(p.pnl)}</td><td className="num">{pct(p.pSide, 0)}</td><td className="num">{fmtDateTimeShort(p.closes)}</td></tr>)} />
        </Panel>
        <Panel className="s-12" flush title="Closed positions" level={2}>
          <Table caption="Closed positions" empty="None closed yet." head={['Closed', 'Market', 'Side', '#Contracts', '#Cost', '#Proceeds', '#P&L', 'How']} rows={data.closed.map((p) => <tr key={p.id}><td className="num">{fmtDateTimeShort(p.closedAt)}</td><td>{p.decision ? <a href={labHref.decision(p.decision)}>{p.title}</a> : p.title}</td><td>{p.side.toUpperCase()}</td><td className="num">{fmtInt(p.contracts)}</td><td className="num">{usd(p.cost)}</td><td className="num">{usd(p.proceedsUsd)}</td><td className={cx('num', p.pnl > 0 ? 'pos' : p.pnl < 0 ? 'neg' : null)}>{usd(p.pnl)}</td><td className="small">{p.exitReason}</td></tr>)} />
        </Panel>
        <Panel className="s-12" flush title="Orders" level={2} sub="Every order DIINE decided on, including the ones it skipped (with the limit that stopped it) and the ones the book couldn’t fill.">
          <Table caption="Orders" head={['Decided', 'Market', 'Action', 'Status', '#Budget', '#Filled', '#Average', '#Cash', '#Latency', 'Reason']} rows={data.orders.map((o) => <tr key={o.id}><td className="num">{fmtDateTimeShort(o.decided_at)}</td><td>{o.decision ? <a href={labHref.decision(o.decision)}>{o.market}</a> : o.market}</td><td>{o.action} {o.side.toUpperCase()}</td><td>{o.status}</td><td className="num">{usd(o.budget_usd)}</td><td className="num">{fmtInt(o.contracts)}</td><td className="num">{fmtCentsAuto(o.avg_cents)}</td><td className="num">{usd(o.cash_usd)}</td><td className="num">{isNum(o.latency_ms) ? `${(o.latency_ms / 1000).toFixed(1)}s` : DASH}</td><td className="small">{o.reason || DASH}</td></tr>)} />
        </Panel>
        {data.comparison && <Panel className="s-12" title="Against the champion" level={2}><Criteria c={data.comparison} /></Panel>}
        <Panel className="s-12" title="Epochs" level={2} sub="A portfolio is never reset. The owner can close it (with a reason, once nothing is open) and start a new, separately numbered epoch; the old one stays visible.">
          {signedIn ? (
            <form className="lab-form" onSubmit={(e) => { e.preventDefault(); epoch(); }}>
              <Field id="ep-r" label="Reason for closing this epoch"><input id="ep-r" className="input input-sm" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></Field>
              <Button type="submit" size="sm" variant="secondary" disabled={reason.trim().length < 10}>Close and start a new epoch</Button>
              {msg && <p className="small" role="status">{msg}</p>}
            </form>
          ) : <OwnerSignIn compact />}
        </Panel>
      </div>
    </div>
  );
}
void useMemo;
