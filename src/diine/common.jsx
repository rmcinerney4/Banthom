// DIINE shared pieces: API paths, formatting, badges and the live status strip.
import React from 'react';
import { Icon, Badge, InfoTip } from '../ui/core.jsx';
import { usePolled, useRealNow, marketHref, compareHref, eventHref } from '../data/live.js';
import { fmtAge, fmtInt, fmtTimeSec, cx, isNum, DASH } from '../lib/format.js';

const CFG = (typeof window !== 'undefined' && window.__BANTHOM__) || null;
export const DIINE_ON = !!(CFG && CFG.diine && CFG.diine.enabled);
export const LLM_ON = !!(CFG && CFG.diine && CFG.diine.llm);
// DIINE is its own site (/diine, or its own domain). These are the two sites' addresses relative to each other.
export const BANTHOM_URL = (CFG && CFG.banthomUrl) || '/';
export const DIINE_URL = (CFG && CFG.diineUrl) || '/diine';
export const bMarket = (id) => BANTHOM_URL + marketHref(id);
export const bCompare = (pairId) => BANTHOM_URL + compareHref(pairId);
export const bEvent = (venue, ev) => BANTHOM_URL + eventHref(venue, ev);
export function useDiineTitle(title) {
  React.useEffect(() => { document.title = title ? `${title} · DIINE` : 'DIINE · Prediction market intelligence'; }, [title]);
}

const qs = (p) => new URLSearchParams(Object.entries(p).filter(([, v]) => v != null && v !== '' && v !== 'all')).toString();
export const DAPI = {
  status: '/api/diine/status',
  findings: (p = {}) => `/api/diine/findings?${qs(p)}`,
  signals: (p) => `/api/diine/signals?${qs(p)}`,
  backtest: '/api/diine/backtest',
  calibration: '/api/diine/calibration',
  health: '/api/diine/health',
  stream: '/api/diine/stream',
  opportunities: (p) => `/api/diine/opportunities?${qs(p)}`,
  opportunity: (id) => `/api/diine/opportunities/${encodeURIComponent(id)}`,
  validation: '/api/diine/validation',
  market: (venue, id, refresh) => `/api/diine/markets/${venue}/${encodeURIComponent(id)}${refresh ? '?refresh=1' : ''}`,
  explain: (venue, id) => `/api/diine/explain/${venue}/${encodeURIComponent(id)}`,
  wallet: (a) => `/api/diine/wallets/${a}`,
  research: '/api/diine/research',
  researchNews: '/api/diine/research/news',
  researchArbitrage: '/api/diine/research/arbitrage',
  researchPerformance: '/api/diine/research/performance',
  researchLatency: '/api/diine/research/latency',
  researchMethodology: '/api/diine/research/methodology',
  researchHealth: '/api/diine/research/health',
  rec: (id) => `/api/diine/research/rec/${encodeURIComponent(id)}`,
};
export const RESEARCH_ON = !!(CFG && CFG.diine && CFG.diine.research);

export const diineHref = {
  home: '#top',
  top: '#top',
  developing: '#developing',
  news: '#news',
  watchlist: '#watchlist',
  performance: '#performance',
  rec: (id) => `#r-${id}`,
  findings: '#findings',
  arbitrage: '#arbitrage',
  opportunities: '#arbitrage',
  markets: '#markets',
  model: '#model',
  market: (id) => { const i = String(id).indexOf(':'); return `#m-${id.slice(0, i)}-${id.slice(i + 1)}`; },
  wallet: (a) => `#w-${a}`,
  opportunity: (id) => `#o-${id}`,
};
// Links from Banthom into the DIINE site.
export const diineLink = (hash = '') => `${DIINE_URL}${hash}`;

export const useDiineStatus = () => usePolled(DIINE_ON ? DAPI.status : null, 30000);

// ---------------------------------------------------------------- Live updates
// One EventSource for the whole site (server-sent events from /api/diine/stream). Pages subscribe to the
// event types they care about and refetch; polling stays on as the fallback.
const live = { es: null, connected: false, listeners: new Set(), subs: 0, retry: null };
function liveNotify(type, data) { for (const l of live.listeners) l(type, data); }
function liveOpen() {
  if (live.es || typeof window === 'undefined' || !window.EventSource || !DIINE_ON) return;
  const es = new window.EventSource(DAPI.stream);
  live.es = es;
  es.addEventListener('open', () => { live.connected = true; liveNotify('status', { connected: true }); });
  es.addEventListener('error', () => { live.connected = false; liveNotify('status', { connected: false }); });
  for (const t of ['hello', 'cycle', 'opportunity']) es.addEventListener(t, (ev) => { let d = null; try { d = JSON.parse(ev.data); } catch { /* ignore */ } live.connected = true; liveNotify(t, d); });
}
export function useLive(types, onEvent) {
  const [connected, setConnected] = React.useState(live.connected);
  const ref = React.useRef(onEvent);
  ref.current = onEvent;
  const key = (types || []).join(',');
  React.useEffect(() => {
    liveOpen();
    live.subs++;
    const want = new Set(key.split(',').filter(Boolean));
    let timer = null;
    const l = (type, data) => {
      if (type === 'status' || type === 'hello') setConnected(live.connected);
      if (!want.has(type) || !ref.current) return;
      // Coalesce bursts (several live book updates in a second) into one refetch.
      clearTimeout(timer);
      timer = setTimeout(() => ref.current && ref.current(type, data), 400);
    };
    live.listeners.add(l);
    setConnected(live.connected);
    return () => { clearTimeout(timer); live.listeners.delete(l); live.subs--; };
  }, [key]);
  return connected;
}
export function LiveDot({ connected }) {
  return (
    <span className={cx('d-live', connected && 'is-on')} data-tip={connected ? 'Live: pages update as soon as a scan finishes or a live order book changes an opportunity.' : 'Live updates unavailable; pages refresh every 30 seconds.'}>
      <span className="d-live-dot" aria-hidden="true" />{connected ? 'Live' : 'Polling'}
    </span>
  );
}

// ---------------------------------------------------------------- Fair value
// The calibration model's estimate, shown only when its out-of-sample test passed for the venue.
export function FairValue({ fair, mid, compact }) {
  if (!fair) return <span className="muted small">No estimate{compact ? '' : ': the calibration hasn’t yet beaten the market price out of sample for this venue (see Model and validation).'}</span>;
  if (fair.outOfDomain) return <span className="muted small">No estimate: {fair.note ? fair.note.charAt(0).toLowerCase() + fair.note.slice(1) : 'outside the fitted range.'}</span>;
  const diff = isNum(mid) ? fair.q - mid : null;
  return (
    <span className="d-fair">
      <span className="num">{fair.q.toFixed(1)}%</span>
      <span className="muted small"> (90% {fair.lo.toFixed(1)}–{fair.hi.toFixed(1)}%)</span>
      {isNum(diff) && Math.abs(diff) >= 0.5 && !compact ? <span className="small"> · {diff > 0 ? 'above' : 'below'} the price by {Math.abs(diff).toFixed(1)} pp</span> : null}
    </span>
  );
}

const URG_TONE = { High: 'warning', Medium: 'info', Low: 'muted' };
export function UrgencyBadge({ time }) {
  if (!time) return null;
  return <Badge tone={URG_TONE[time.urgency] || 'muted'} icon="timer" tip={time.text}>{time.urgency === 'High' ? 'Time-sensitive' : time.urgency === 'Medium' ? 'Check soon' : 'Not urgent'}</Badge>;
}

// ---------------------------------------------------------------- Brand
export function DiineMark({ size = 28 }) {
  return (
    <svg viewBox="0 0 28 28" width={size} height={size} aria-hidden="true" focusable="false" className="ds-mark">
      <rect x="1" y="1" width="26" height="26" rx="7" fill="var(--accent-subtle)" stroke="var(--accent)" strokeWidth="1.5" />
      <circle cx="14" cy="14" r="7.5" fill="none" stroke="var(--accent)" strokeWidth="1.25" opacity="0.45" />
      <circle cx="14" cy="14" r="3.5" fill="none" stroke="var(--accent)" strokeWidth="1.25" opacity="0.7" />
      <path d="M14 14 L20.2 8.6" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" />
      <circle cx="19" cy="17.5" r="1.9" fill="var(--warning)" />
    </svg>
  );
}

// ---------------------------------------------------------------- Formatting
export function fmtUsd(n, { compact = false, cents = false } = {}) {
  if (!isNum(n)) return DASH;
  const a = Math.abs(n);
  const sign = n < 0 ? '−' : '';
  if (compact && a >= 1e6) return `${sign}$${(a / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  if (compact && a >= 1e4) return `${sign}$${(a / 1e3).toFixed(a >= 1e5 ? 0 : 1)}K`;
  return `${sign}$${a.toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents || a < 10 ? 2 : 0 })}`;
}
export const fmtPct = (n, d = 1) => (isNum(n) ? `${n.toFixed(d)}%` : DASH);
export const shortAddr = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : DASH);
export const polygonTx = (tx) => (tx && /^0x[0-9a-fA-F]{64}$/.test(tx) ? `https://polygonscan.com/tx/${tx}` : null);
export const polygonAddr = (a) => `https://polygonscan.com/address/${a}`;
export const fmtDays = (d) => (!isNum(d) ? DASH : d < 1 ? `${Math.max(1, Math.round(d * 24))} h` : `${d < 10 ? d.toFixed(1) : Math.round(d)} d`);

// ---------------------------------------------------------------- Badges
const scoreTone = (s) => (s >= 70 ? 'high' : s >= 40 ? 'mid' : s >= 25 ? 'low' : 'none');
export function ScoreBadge({ score, size }) {
  if (!isNum(score)) return <span className="muted">{DASH}</span>;
  return (
    <span className={cx('d-score', `d-score-${scoreTone(score)}`, size && `d-score-${size}`)} aria-label={`Anomaly score ${score} out of 100`}>
      <span className="d-score-num">{score}</span>
      <span className="d-score-bar" aria-hidden="true"><span style={{ width: `${Math.max(2, score)}%` }} /></span>
    </span>
  );
}

const CONF_TIP = {
  High: 'Most of the model’s inputs were available and well measured.',
  Medium: 'Some inputs were missing or thin, so the score rests on fewer factors.',
  Low: 'Many inputs were missing or thin. Treat the score as a rough indication.',
  Insufficient: 'Too little data to score this market. Missing data is never read as “nothing unusual”.',
};
export function ConfidenceBadge({ level }) {
  if (!level) return <span className="muted">{DASH}</span>;
  const tone = level === 'High' ? 'accent' : level === 'Medium' ? 'info' : 'muted';
  return <Badge tone={tone} tip={CONF_TIP[level]} className={cx('d-conf', level === 'Insufficient' && 'd-conf-none')}>{level}</Badge>;
}

export function TypeChips({ types, max = 2 }) {
  if (!types || !types.length) return <span className="muted">{DASH}</span>;
  const rest = types.length - max;
  return (
    <span className="d-types">
      {types.slice(0, max).map((t) => <span key={t} className="d-type">{t}</span>)}
      {rest > 0 && <span className="d-type d-type-more" data-tip={types.slice(max).join(', ')}>+{rest}</span>}
    </span>
  );
}

const CLASS_TONE = { arbitrage: 'success', unconfirmed: 'warning', mispricing: 'info', value: 'accent' };
export const CLASS_HELP = {
  arbitrage: 'A hedged set that is positive after taker fees, spreads and order-book depth, with both contracts verified as the same question, fresh order books, exactly modeled fees and a return above Treasury bills over the lockup. Still a model: prices can move before orders fill.',
  unconfirmed: 'Positive after fees on paper, but something is unconfirmed or not worth the capital: the pair is unverified, a book is stale, a fee is estimated, the outcome set relies on venue rules, or the return is below Treasury bills. Check before acting.',
  mispricing: 'Prices disagree by more than usual, but no hedged set of orders is profitable after spreads and fees. Not arbitrage.',
  value: 'A single-market, directional position whose price differs from the calibration model’s fair value by more than the spread and fee. Listed only for a venue whose calibration beat the raw price, and whose simulated bets made money after costs, in time-ordered out-of-sample tests. Not hedged: the full stake is at risk.',
};
export function ClassBadge({ cls, label }) {
  return <Badge tone={CLASS_TONE[cls] || 'muted'} tip={CLASS_HELP[cls]}>{label || cls}</Badge>;
}

// ---------------------------------------------------------------- Activity classes and dimensions
const ACT_TONE = { suspicious: 'warning', 'public-info': 'info', ordinary: 'muted', resolved: 'muted', insufficient: 'muted' };
export const ACT_HELP = {
  suspicious: 'Unusual positioning that the ordinary explanations DIINE can check don’t account for. A research lead, not evidence of wrongdoing.',
  'public-info': 'The price moved, but positioning before the move was ordinary, or the move lines up with public signals.',
  ordinary: 'Nothing unusual against this market’s own history, or something unusual with an ordinary explanation.',
  resolved: 'The venue reports a result or a resolution under way, or has stopped trading. Excluded from findings.',
  insufficient: 'Too few trades or prices to judge. Excluded from findings.',
};
export function ActivityBadge({ cls, label, size }) {
  if (!cls) return <span className="muted">{DASH}</span>;
  return <Badge tone={ACT_TONE[cls] || 'muted'} size={size} tip={ACT_HELP[cls]} className={cx('d-act', `d-act-${cls}`)}>{label || cls}</Badge>;
}

// The six dimensions. Every one is an index from 0 to 100 for ranking evidence, never a probability.
export const DIM_INFO = {
  anomaly: { label: 'Anomaly', tip: 'How unusual the positioning is against this market’s own history: the size of the largest position (by potential payout, corrected for how many positions there were), raised by corroboration such as trades ahead of a repricing, concentration in few traders and atypical wallets. Size alone reaches at most 35.' },
  fpRisk: { label: 'False-positive risk', tip: 'How strongly ordinary explanations apply: near-certain prices, a prior trend, broad participation, the other venue moving first, a live game or scheduled release, two-sided trading, a thin book. Higher is worse. Shown only where positioning was unusual.', invert: true },
  reliability: { label: 'Data reliability', tip: 'How complete the data behind the analysis is: trade history coverage, size of the comparison sample, hourly prices, whether traders can be told apart, and source errors.' },
  quality: { label: 'Market quality', tip: 'Liquidity near the price, spread, 24-hour volume and participation, ranked against the markets DIINE scanned recently.' },
  freshness: { label: 'Freshness', tip: 'How recent the evidence is: halves every 12 hours for live positioning and every 24 hours after a repricing.' },
  confidence: { label: 'Confidence', tip: 'How well the classification holds up: data reliability combined with how many ordinary explanations were ruled out. An index for ranking, not the probability that anyone traded on inside information.' },
};
export function Meter({ value, tone = 'accent', label }) {
  if (!isNum(value)) return <span className="d-meter d-meter-empty" aria-hidden="true" />;
  return (
    <span className={cx('d-meter', `d-meter-${tone}`)} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value)} aria-label={label}>
      <span style={{ width: `${Math.max(2, Math.min(100, value))}%` }} />
    </span>
  );
}
const dimTone = (k, v) => {
  if (!isNum(v)) return 'muted';
  if (k === 'fpRisk') return v >= 50 ? 'muted' : 'accent';
  if (k === 'anomaly') return v >= 45 ? 'warning' : 'accent';
  return v >= 65 ? 'accent' : v >= 40 ? 'info' : 'muted';
};
export function Dimensions({ dims, compact, parts }) {
  const keys = ['anomaly', 'fpRisk', 'reliability', 'quality', 'freshness', 'confidence'];
  return (
    <dl className={cx('d-dims', compact && 'is-compact')}>
      {keys.map((k) => {
        const v = dims ? dims[k] : null;
        const sub = parts && parts[k];
        return (
          <div key={k} className="d-dim">
            <dt>{DIM_INFO[k].label}{!compact && <InfoTip text={DIM_INFO[k].tip} label={DIM_INFO[k].label} />}</dt>
            <dd>
              <span className="d-dim-v num">{isNum(v) ? v : DASH}{k === 'confidence' && dims && dims.grade ? <span className="d-dim-grade"> · {dims.grade}</span> : null}</span>
              <Meter value={v} tone={dimTone(k, v)} label={DIM_INFO[k].label} />
            </dd>
            {sub && sub.length > 0 && (
              <ul className="d-dim-parts">
                {sub.map((p) => <li key={p.label}><span>{p.label}</span><span className="muted">{p.display}</span><span className="num">{Math.round(p.score * 100)}</span></li>)}
              </ul>
            )}
          </div>
        );
      })}
    </dl>
  );
}
export function PriorityPill({ value }) {
  if (!isNum(value)) return <span className="muted">{DASH}</span>;
  return <span className="d-prio num" data-tip="Ranking index: anomaly × (1 − false-positive risk), weighted by reliability, market quality and freshness. Not a probability.">{value}</span>;
}

// A small price path for a finding card, with the examined window and the repricing shaded.
export function FindingSpark({ points, focus, repricing, top, label }) {
  const vals = (points || []).filter((p) => isNum(p.v));
  if (vals.length < 3) return null;
  const W = 260;
  const Hh = 64;
  const t0 = vals[0].t;
  const t1 = vals[vals.length - 1].t;
  let lo = Math.min(...vals.map((p) => p.v));
  let hi = Math.max(...vals.map((p) => p.v));
  if (hi - lo < 4) { lo -= 2; hi += 2; }
  const x = (t) => 4 + ((Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0 || 1)) * (W - 8);
  const y = (v) => 4 + (1 - (v - lo) / (hi - lo)) * (Hh - 8);
  const d = vals.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const band = (a, b, cls) => (a != null && b != null && b > t0 && a < t1 ? <rect className={cls} x={x(a)} y={0} width={Math.max(2, x(b) - x(a))} height={Hh} /> : null);
  return (
    <svg viewBox={`0 0 ${W} ${Hh}`} className="d-fspark" role="img" aria-label={label}>
      {focus && band(focus[0], focus[1], 'd-fspark-focus')}
      {repricing && band(repricing.a, repricing.b, 'd-fspark-move')}
      <path d={d} fill="none" stroke="var(--chart-1)" strokeWidth="1.75" strokeLinejoin="round" />
      {top && isNum(top.t0) && top.t0 >= t0 && <circle cx={x(top.t0)} cy={y((vals.find((p) => p.t >= top.t0) || vals[vals.length - 1]).v)} r="3.5" className="d-fspark-dot" />}
    </svg>
  );
}

export function PricingCheck({ pricing, compact }) {
  const text = pricing ? pricing.text : 'No matching market on the other venue and not part of an outcome set DIINE checked, so there is no independent price to compare against.';
  const tone = pricing && pricing.mismatch ? 'warning' : pricing && (pricing.class === 'arbitrage' || pricing.class === 'unconfirmed') ? 'success' : 'muted';
  return (
    <p className={cx('d-pricing', `d-pricing-${tone}`, compact && 'is-compact')}>
      <Icon n={tone === 'success' ? 'scale' : tone === 'warning' ? 'triangle-alert' : 'calculator'} size={14} />
      <span>{text}{pricing && pricing.oppId ? <> <a href={diineHref.opportunity(pricing.oppId)}>Details</a></> : null}</span>
    </p>
  );
}

// ---------------------------------------------------------------- Status strip
const STATE = {
  monitoring: ['success', 'circle-dot', 'Monitoring'],
  scanning: ['accent', 'refresh-cw', 'Scanning'],
  starting: ['info', 'hourglass', 'Starting'],
  'waiting for venue data': ['info', 'hourglass', 'Waiting for venue data'],
  delayed: ['warning', 'clock', 'Delayed'],
  off: ['muted', 'circle-minus', 'Off'],
};
export function MonitorBadge({ status }) {
  const [tone, icon, label] = STATE[status && status.monitoring] || ['muted', 'circle-dashed', 'Unknown'];
  return <Badge tone={tone} icon={icon}>{label}</Badge>;
}

export function StatusStrip({ status, error }) {
  const now = useRealNow();
  if (!status) {
    return (
      <div className="d-strip" role="status">
        {error ? <Badge tone="warning" icon="wifi-off">Disconnected</Badge> : <Badge tone="muted" icon="hourglass">Connecting…</Badge>}
        {error && <span className="muted small">Can’t reach the DIINE service: {error.message}</span>}
      </div>
    );
  }
  const tracked = Object.values(status.trackedMarkets || {}).reduce((a, b) => a + b, 0);
  const c = status.classes || {};
  const ex = status.excluded || {};
  const excludedTotal = Object.values(ex).reduce((n, v) => n + Object.values(v || {}).reduce((a, b) => a + b, 0), 0);
  const o = status.opportunities || {};
  const items = [
    ['Markets tracked', fmtInt(tracked), `Open markets in Banthom’s live snapshot: ${Object.entries(status.trackedMarkets || {}).map(([k, n]) => `${k === 'kalshi' ? 'Kalshi' : 'Polymarket'} ${fmtInt(n)}`).join(', ')}. ${fmtInt(excludedTotal)} were set aside before analysis in the last cycle (too little volume, no quote, halted or resolving, or decided long ago).`],
    ['Analyzed', fmtInt(status.scannedMarkets), 'Markets DIINE has analyzed in the last two days. Each cycle takes the biggest moves, unusual turnover and markets closing soon first, then rotates through the rest.'],
    ['Suspicious', fmtInt(c.suspicious || 0), 'Markets where unusual positioning isn’t accounted for by the ordinary explanations DIINE checks.'],
    ['Public information', fmtInt(c['public-info'] || 0), 'Markets that moved on public signals, or whose outcome is already reflected in the price.'],
    ['Arbitrage, modeled', fmtInt(o.arbitrage || 0), `Hedged sets positive after fees, verified and worth the capital: ${o.arbitrage || 0}. Also listed under Arbitrage: ${o.unconfirmed || 0} unconfirmed and ${o.mispricing || 0} potential mispricings.`],
    ['Last scan', status.lastScanAt ? `${fmtAge(Math.max(0, now - status.lastScanAt))} ago` : DASH, status.lastScanAt ? `Finished ${fmtTimeSec(status.lastScanAt)}${status.lastScanSeconds != null ? ` in ${status.lastScanSeconds}s` : ''}. A cycle runs every ${Math.round(status.config.scanSeconds / 60)} minutes.` : 'No scan has finished yet.'],
  ];
  return (
    <div className="d-strip" role="status" aria-label="DIINE status">
      <MonitorBadge status={status} />
      <dl className="d-strip-stats">
        {items.map(([k, v, tip]) => (
          <div key={k} className="d-strip-stat">
            <dt>{k}<InfoTip text={tip} label={k} /></dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {error && <Badge tone="warning" icon="wifi-off" tip={`Last refresh failed: ${error.message}. Showing the last good data.`}>Reconnecting</Badge>}
    </div>
  );
}

export function ResearchNote({ children }) {
  return (
    <p className="d-note"><Icon n="shield" size={14} />
      <span>{children || 'DIINE flags unusual trading for research. A finding is not evidence that anyone traded on inside information, its scores are indices rather than probabilities, and nothing here is trading advice. Wallets are shown only as public pseudonymous addresses.'}</span>
    </p>
  );
}

export function SourceList({ sources }) {
  if (!sources || !sources.length) return null;
  return (
    <ol className="d-sources">
      {sources.map((s) => (
        <li key={s.n} id={`d-src-${s.n}`}>
          <span className="d-src-n">[{s.n}]</span>
          <span>{s.label}{s.fetchedAt ? <span className="muted"> · fetched {fmtTimeSec(s.fetchedAt)}</span> : null}{s.url ? <> · <a href={s.url} target="_blank" rel="noopener noreferrer">API docs<Icon n="external-link" size={12} /></a></> : null}</span>
        </li>
      ))}
    </ol>
  );
}

export const Cite = ({ n }) => <a className="d-cite" href={`#d-src-${n}`} onClick={(e) => { e.preventDefault(); const el = document.getElementById(`d-src-${n}`); if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('is-flash'); setTimeout(() => el.classList.remove('is-flash'), 1200); } }} aria-label={`Source ${n}`}>[{n}]</a>;
