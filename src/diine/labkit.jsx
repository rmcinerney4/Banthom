// DIINE Lab client pieces shared by the Lab, the Portfolio page and the recommendation cards: the owner's
// sign-in (the same password and browser-tab slot as Banthom's pair review), fetching with it, and the
// feedback panel.
import React from 'react';
import { Icon, Button, Badge, Field } from '../ui/core.jsx';
import { cx, isNum, DASH } from '../lib/format.js';

const { useState, useEffect, useCallback, useRef } = React;
const CFG = (typeof window !== 'undefined' && window.__BANTHOM__) || null;
export const LAB_ON = !!(CFG && CFG.diine && CFG.diine.lab);
export const LAPI = {
  lab: '/api/diine/lab',
  login: '/api/diine/lab/login',
  portfolio: (m) => `/api/diine/lab/portfolio${m ? `?model=${encodeURIComponent(m)}` : ''}`,
  decisions: (p = {}) => `/api/diine/lab/decisions?${new URLSearchParams(Object.entries(p).filter(([, v]) => v != null && v !== '' && v !== 'all')).toString()}`,
  decision: (id) => `/api/diine/lab/decisions/${encodeURIComponent(id)}`,
  postmortems: (p = {}) => `/api/diine/lab/postmortems?${new URLSearchParams(Object.entries(p).filter(([, v]) => v != null && v !== '' && v !== 'all')).toString()}`,
  feedback: '/api/diine/lab/feedback',
  investigations: '/api/diine/lab/investigations',
  knowledge: '/api/diine/lab/knowledge',
  weaknesses: '/api/diine/lab/weaknesses',
  missed: '/api/diine/lab/missed',
  models: '/api/diine/lab/models',
  promote: (id) => `/api/diine/lab/models/${encodeURIComponent(id)}/promote`,
  reports: '/api/diine/lab/reports',
  report: (id) => `/api/diine/lab/reports/${encodeURIComponent(id)}`,
  risk: (m) => `/api/diine/lab/risk${m ? `?model=${encodeURIComponent(m)}` : ''}`,
  autonomy: '/api/diine/lab/autonomy',
  integrity: '/api/diine/lab/integrity',
  history: (p = {}) => `/api/diine/lab/history?${new URLSearchParams(p).toString()}`,
  intelligence: '/api/diine/lab/intelligence',
  ask: '/api/diine/lab/ask',
  breaker: (m) => `/api/diine/lab/portfolio/${encodeURIComponent(m)}/breaker`,
  epoch: (m) => `/api/diine/lab/portfolio/${encodeURIComponent(m)}/epoch`,
};
export const labHref = {
  lab: (view) => (view && view !== 'overview' ? `#lab-${view}` : '#lab'),
  report: (id) => `#lab-report-${id}`,
  decision: (id) => `#d-${id}`,
  portfolio: (m) => (m ? `#portfolio-${m}` : '#portfolio'),
};

// ---------------------------------------------------------------- Owner sign-in
const KEY_SLOT = 'banthom:review-key';
const owner = { key: (() => { try { return sessionStorage.getItem(KEY_SLOT) || ''; } catch { return ''; } })(), subs: new Set() };
function setOwnerKey(k) {
  owner.key = k || '';
  try { if (k) sessionStorage.setItem(KEY_SLOT, k); else sessionStorage.removeItem(KEY_SLOT); } catch { /* private mode: kept in memory for this visit */ }
  for (const f of owner.subs) f(owner.key);
}
export async function labFetch(url, { method = 'GET', body, key } = {}) {
  const k = key != null ? key : owner.key;
  const res = await fetch(url, { method, headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(k ? { 'x-review-key': k } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && k && key == null && owner.key === k) setOwnerKey('');
    const e = new Error((data && data.error) || `The server answered ${res.status}.`); e.status = res.status; e.data = data; throw e;
  }
  return data;
}
export function useOwner() {
  const [key, setKey] = useState(owner.key);
  useEffect(() => { owner.subs.add(setKey); return () => { owner.subs.delete(setKey); }; }, []);
  const signIn = useCallback(async (pw) => { await labFetch(LAPI.login, { method: 'POST', body: {}, key: pw }); setOwnerKey(pw); }, []);
  return { signedIn: !!key, signIn, signOut: () => setOwnerKey('') };
}
// Fetch and poll a Lab endpoint, with the owner's password when signed in (it unlocks the owner's own
// comments; everything else reads the same either way).
export function useLab(url, intervalMs = 60000) {
  const { signedIn } = useOwner();
  const [st, setSt] = useState({ url: null, data: null, error: null });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!url) return undefined;
    let alive = true; let timer = null;
    const run = async () => {
      try { const data = await labFetch(url); if (alive) setSt({ url, data, error: null }); } catch (err) { if (alive) setSt((s) => ({ url, data: s.url === url ? s.data : null, error: err })); }
      if (alive && intervalMs) timer = setTimeout(run, document.hidden ? intervalMs * 4 : intervalMs);
    };
    run();
    return () => { alive = false; clearTimeout(timer); };
  }, [url, intervalMs, nonce, signedIn]);
  const retry = useCallback(() => setNonce((n) => n + 1), []);
  const current = st.url === url;
  return { data: current ? st.data : null, error: current ? st.error : null, loading: !current || (!st.data && !st.error), retry };
}

export function OwnerSignIn({ compact = false, note = null }) {
  const { signedIn, signIn, signOut } = useOwner();
  const [pw, setPw] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const id = useRef(`own-${Math.random().toString(36).slice(2, 8)}`).current;
  if (signedIn) return <p className="lab-owner muted small"><Icon n="lock" size={14} /> Signed in as the owner for this browser tab. <Button variant="link" size="sm" onClick={signOut}>Sign out</Button></p>;
  const submit = async (e) => {
    e.preventDefault();
    if (!pw) { setErr('Enter the owner password.'); return; }
    setBusy(true); setErr(null);
    try { await signIn(pw); setPw(''); } catch (ex) { setErr(ex.message); }
    setBusy(false);
  };
  return (
    <form className={cx('lab-signin', compact && 'is-compact')} onSubmit={submit}>
      <Field id={id} label="Owner password" error={err} hint={note || 'The same password as Banthom’s pair review. Kept for this browser tab only.'}>
        <input id={id} className="input input-sm" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} aria-invalid={!!err} />
      </Field>
      <Button type="submit" size="sm" variant="secondary" loading={busy}>Sign in</Button>
    </form>
  );
}

// ---------------------------------------------------------------- Feedback on a recommendation or decision
export const QUICK = [
  ['strong', 'Strong recommendation'], ['weak', 'Weak recommendation'], ['agree', 'I agree with the thesis'], ['disagree', 'I disagree with the thesis'],
  ['priced', 'Already priced in'], ['outdated', 'Outdated information'], ['missing', 'Missing important information'], ['misread-news', 'Misinterpreted news'],
  ['bad-probability', 'Incorrect probability estimate'], ['risk', 'Excessive risk'], ['evidence', 'Insufficient evidence'], ['misread-market', 'Incorrect market interpretation'], ['exceptional', 'Exceptional opportunity'],
  ['contextual', 'Contextual error (sports)'],
];
// What kind of sports mistake a Contextual error report is about (the same list as the sports engine's).
export const CONTEXT_CATEGORIES = [
  ['event', 'Misunderstood sporting event'], ['spread', 'Incorrect spread interpretation'], ['math', 'Mathematical inconsistency'], ['live', 'Ignored live game conditions'],
  ['availability', 'Incorrect player availability'], ['outdated', 'Outdated information'], ['matching', 'Incorrect market matching'], ['unsupported', 'Unsupported probability estimate'],
  ['settlement', 'Misunderstood settlement rules'], ['other', 'Other contextual error'],
];
const AGREE = { true: ['circle-check', 'is-ok', 'The record agrees'], false: ['circle-x', 'is-no', 'The record disagrees'], null: ['circle-help', 'is-warn', 'DIINE can’t tell'] };
export const paras = (t) => String(t || '').split(/\n{2,}/).map((x) => x.trim()).filter(Boolean);

export function FeedbackResult({ interpretation: i }) {
  if (!i) return null;
  return (
    <div className="fb-result" role="status">
      {i.response ? paras(i.response).map((p) => <p key={p.slice(0, 40)}>{p}</p>) : null}
      {i.checks && i.checks.length > 0 && (
        <ul className="o-checks">{i.checks.map((c) => { const [ic, cls, word] = AGREE[String(c.agrees)]; return <li key={c.concern} className={cls}><Icon n={ic} size={14} /><span><strong>{c.label}.</strong> <span className="muted small">{word}.</span> {c.finding}</span></li>; })}</ul>
      )}
      {i.investigations && i.investigations.length > 0 && <p className="small"><a href={labHref.lab('experiments')}>See the hypotheses under test</a></p>}
    </div>
  );
}

export function FeedbackPanel({ targetType, targetId, title, onDone, compact = false, heading = true, sports = false, initialTags = [] }) {
  const { signedIn } = useOwner();
  const [tags, setTags] = useState(initialTags);
  const [category, setCategory] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [result, setResult] = useState(null);
  const id = `fb-${targetId || 'general'}`;
  const toggle = (k) => setTags((t) => (t.includes(k) ? t.filter((x) => x !== k) : [...t, k]));
  const submit = async (e) => {
    e.preventDefault();
    if (!tags.length && !text.trim()) { setErr('Choose at least one option or write a comment.'); return; }
    if (tags.includes('contextual') && !category) { setErr('Choose what kind of contextual error it was.'); return; }
    setBusy(true); setErr(null);
    try {
      const r = await labFetch(`${LAPI.feedback}`, { method: 'POST', body: { targetType, targetId, tags, text, category: tags.includes('contextual') ? category : null } });
      setResult(r.interpretation); setTags([]); setText(''); setCategory('');
      if (onDone) onDone(r);
    } catch (ex) { setErr(ex.message); }
    setBusy(false);
  };
  return (
    <section className={cx('fb', compact && 'is-compact')} aria-labelledby={`${id}-h`}>
      <h4 className={heading ? 'rc-h' : 'sr-only'} id={`${id}-h`}>Your feedback{title ? <span className="sr-only"> on {title}</span> : null}</h4>
      {!signedIn ? <OwnerSignIn compact note="Feedback is the owner’s: sign in with the owner password (the pair-review password) to give it." /> : (
        <form onSubmit={submit} className="fb-form">
          <fieldset className="fb-chips">
            <legend className="sr-only">Quick assessment</legend>
            {QUICK.filter(([k]) => k !== 'contextual' || sports).map(([k, label]) => (
              <label key={k} className={cx('fb-chip', tags.includes(k) && 'is-on')}>
                <input type="checkbox" checked={tags.includes(k)} onChange={() => toggle(k)} />{label}
              </label>
            ))}
          </fieldset>
          {tags.includes('contextual') && (
            <Field id={`${id}-c`} label="What DIINE got wrong" hint="Becomes a permanent regression test: the same inputs must never pass DIINE’s sports checks again.">
              <select id={`${id}-c`} className="select input-sm" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">Choose…</option>
                {CONTEXT_CATEGORIES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
            </Field>
          )}
          <Field id={`${id}-t`} label="In your own words" optional error={err} hint="DIINE interprets it, checks it against what it recorded at the time and against similar decisions, and turns what it can into a hypothesis to test. It does not take it as true.">
            <textarea id={`${id}-t`} className="textarea" rows={compact ? 2 : 3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. You’re overweighting this announcement; it was signalled on the last earnings call." />
          </Field>
          <div className="row"><Button type="submit" size="sm" variant="primary" loading={busy} icon="send">Send to DIINE</Button></div>
        </form>
      )}
      {result && <FeedbackResult interpretation={result} />}
    </section>
  );
}

// Formatting shared by the Lab pages.
export const pct = (p, d = 1) => (isNum(p) ? `${p < 0 ? '−' : ''}${Math.abs(p * 100).toFixed(d)}%` : DASH);
export const spct = (p, d = 1) => (isNum(p) ? `${p > 0 ? '+' : p < 0 ? '−' : ''}${Math.abs(p * 100).toFixed(d)}%` : DASH);
export const usd = (n, d = 2) => (isNum(n) ? `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}` : DASH);
export const ci = (m, f = pct) => (m && isNum(m.lo) ? `${f(m.lo)} to ${f(m.hi)}` : 'too few for an interval');
export const QUAD_TONE = { 'good-good': 'success', 'good-bad': 'info', 'bad-good': 'warning', 'bad-bad': 'danger', 'unclear-good': 'neutral', 'unclear-bad': 'neutral', 'held-won': 'warning', 'held-lost': 'muted', 'held-void': 'muted' };
export function QuadBadge({ q, label }) { return q ? <Badge tone={QUAD_TONE[q] || 'neutral'} size="sm">{label || q}</Badge> : <span className="muted small">open</span>; }
