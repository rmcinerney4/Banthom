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
  signals: (p) => `/api/diine/signals?${qs(p)}`,
  opportunities: (p) => `/api/diine/opportunities?${qs(p)}`,
  opportunity: (id) => `/api/diine/opportunities/${encodeURIComponent(id)}`,
  validation: '/api/diine/validation',
  market: (venue, id, refresh) => `/api/diine/markets/${venue}/${encodeURIComponent(id)}${refresh ? '?refresh=1' : ''}`,
  explain: (venue, id) => `/api/diine/explain/${venue}/${encodeURIComponent(id)}`,
  wallet: (a) => `/api/diine/wallets/${a}`,
};

export const diineHref = {
  home: '#anomalies',
  opportunities: '#opportunities',
  model: '#model',
  market: (id) => { const i = String(id).indexOf(':'); return `#m-${id.slice(0, i)}-${id.slice(i + 1)}`; },
  wallet: (a) => `#w-${a}`,
  opportunity: (id) => `#o-${id}`,
};
// Links from Banthom into the DIINE site.
export const diineLink = (hash = '') => `${DIINE_URL}${hash}`;

export const useDiineStatus = () => usePolled(DIINE_ON ? DAPI.status : null, 30000);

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

const CLASS_TONE = { executable: 'success', potential: 'warning', statistical: 'info', signal: 'muted' };
export const CLASS_HELP = {
  executable: 'Positive after fees at the depth shown, both contracts verified as the same question, and both order books less than two minutes old. Still modeled: prices can move before orders fill.',
  potential: 'Positive after fees on paper, but something is unconfirmed: the pair is unverified, a book is stale, a fee is estimated, or the outcome set relies on venue rules. Check before acting.',
  statistical: 'Prices differ by more than usual, but no hedged set of orders is profitable after spreads and fees. Not arbitrage.',
  signal: 'Unusual trading activity in a related market. Context only, not a price inefficiency.',
};
export function ClassBadge({ cls, label }) {
  return <Badge tone={CLASS_TONE[cls] || 'muted'} tip={CLASS_HELP[cls]}>{label || cls}</Badge>;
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
  const o = status.opportunities || {};
  const opps = (o.executable || 0) + (o.potential || 0) + (o.statistical || 0);
  const items = [
    ['Markets tracked', fmtInt(tracked), `Open markets in Banthom’s live snapshot: ${Object.entries(status.trackedMarkets || {}).map(([k, n]) => `${k === 'kalshi' ? 'Kalshi' : 'Polymarket'} ${fmtInt(n)}`).join(', ')}.`],
    ['Analyzed', fmtInt(status.scannedMarkets), 'Markets DIINE has scored in the last two days. Each cycle scans the most active, fastest-moving and soon-closing markets first, then rotates through the rest.'],
    ['Active signals', fmtInt(status.activeSignals), `Markets scoring ${status.config.signalMin} or more with at least one strong factor and enough data. ${fmtInt(status.elevated)} more are elevated (${status.config.elevatedMin}–${status.config.signalMin - 1}).`],
    ['Opportunities', fmtInt(opps), `Executable ${o.executable || 0} · potential ${o.potential || 0} · statistical ${o.statistical || 0}. Unusual-signal context items aren’t counted.`],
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
      <span>{children || 'DIINE flags statistical anomalies for research. A high score is not evidence that anyone traded on inside information, and nothing here is trading advice. Wallets are shown only as public pseudonymous addresses.'}</span>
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
