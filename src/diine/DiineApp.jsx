// The DIINE website: its own header, navigation, routes and footer. Served at /diine (or on its own domain)
// by the Banthom server, sharing Banthom's live venue data.
import React from 'react';
import { Icon, Button, EmptyState, PageHeader, Toaster } from '../ui/core.jsx';
import { useHash } from '../lib/hooks.js';
import { cx } from '../lib/format.js';
import { StoreProvider } from '../store.jsx';
import { LIVE_VENUES, usePolled } from '../data/live.js';
import { DiineHome } from './DiineHome.jsx';
import { DiineMarket } from './DiineMarket.jsx';
import { DiineWallet } from './DiineWallet.jsx';
import { DiineOpportunity } from './DiineOpportunity.jsx';
import { DAPI, DIINE_ON, BANTHOM_URL, diineHref, MonitorBadge, useDiineTitle, DiineMark, useLive, LiveDot } from './common.jsx';

const { useEffect, useLayoutEffect, useRef } = React;

// Old addresses (#anomalies, #opportunities) still work.
const VIEW_ALIAS = { anomalies: 'findings', opportunities: 'arbitrage' };
export function parseDiine(raw) {
  const h = VIEW_ALIAS[raw] || raw || 'findings';
  if (h === 'findings' || h === 'arbitrage' || h === 'markets' || h === 'model') return { page: 'home', view: h, nav: h };
  let m = h.match(/^m-(kalshi|polymarket)-(.+)$/);
  if (m) return { page: 'market', venue: m[1], id: m[2], nav: 'findings' };
  m = h.match(/^w-(0x[0-9a-fA-F]{40})$/);
  if (m) return { page: 'wallet', id: m[1].toLowerCase(), nav: 'findings' };
  m = h.match(/^o-([0-9a-f]{14})$/);
  if (m) return { page: 'opportunity', id: m[1], nav: 'arbitrage' };
  return { page: '404', nav: null };
}

const NAV = [
  { id: 'findings', label: 'Findings', short: 'Findings', icon: 'radar', href: diineHref.findings },
  { id: 'arbitrage', label: 'Arbitrage', short: 'Arbitrage', icon: 'scale', href: diineHref.arbitrage },
  { id: 'markets', label: 'All markets', short: 'Markets', icon: 'table', href: diineHref.markets },
  { id: 'model', label: 'Model and validation', short: 'Model', icon: 'microscope', href: diineHref.model },
];

function Header({ nav, status, live }) {
  const o = status && status.opportunities;
  const count = { findings: status && status.classes ? status.classes.suspicious : null, arbitrage: o ? (o.arbitrage || 0) + (o.unconfirmed || 0) : null };
  return (
    <header className="ds-header">
      <div className="ds-header-in">
        <a href={diineHref.home} className="ds-brand" aria-label="DIINE home">
          <DiineMark />
          <span className="ds-word">DIINE</span>
          <span className="ds-tag">Prediction market intelligence</span>
        </a>
        <nav className="ds-nav" aria-label="DIINE">
          {NAV.map((n) => (
            <a key={n.id} href={n.href} className={cx('ds-nav-item', nav === n.id && 'is-active')} aria-current={nav === n.id ? 'page' : undefined}>
              <Icon n={n.icon} size={16} />
              <span className="ds-nav-long">{n.label}</span><span className="ds-nav-short">{n.short}</span>
              {count[n.id] != null && <span className="ds-count">{count[n.id]}</span>}
            </a>
          ))}
        </nav>
        <div className="ds-right">
          <span className="ds-status"><MonitorBadge status={status} /><LiveDot connected={live} /></span>
          <Button variant="ghost" size="sm" href={`${BANTHOM_URL}#app-dashboard`} iconRight="arrow-up-right" className="ds-banthom">Banthom</Button>
        </div>
      </div>
    </header>
  );
}

function Footer() {
  return (
    <footer className="ds-footer">
      <div className="ds-footer-in">
        <p className="ds-footer-note">
          <Icon n="shield" size={14} />
          <span>DIINE flags unusual trading for research. A finding is not evidence that anyone traded on inside information, its scores are indices for ranking evidence rather than probabilities, and nothing here is trading advice. Wallets appear only as public pseudonymous addresses; DIINE never infers who controls them.</span>
        </p>
        <p className="ds-footer-links">
          <span>Data: Kalshi and Polymarket public APIs</span>
          <a href={diineHref.model}>How scores work</a>
          <a href={`${BANTHOM_URL}#app-dashboard`}>Banthom terminal</a>
          <a href={`${BANTHOM_URL}#methodology`}>Methodology</a>
        </p>
      </div>
    </footer>
  );
}

function NotFound() {
  useDiineTitle('Page not found');
  return (
    <div className="page-stack">
      <PageHeader title="Page not found" />
      <EmptyState title="There’s nothing at this address." action={<Button variant="secondary" href={diineHref.home}>Findings</Button>} />
    </div>
  );
}

function Off({ name }) {
  useDiineTitle(null);
  return (
    <div className="page-stack">
      <PageHeader title="DIINE" />
      <EmptyState title={name ? `${name} data is switched off.` : 'DIINE isn’t running on this server.'} action={<Button variant="secondary" href={`${BANTHOM_URL}#app-dashboard`}>Go to Banthom</Button>}>
        {name ? 'This page needs that venue’s live data.' : 'DIINE needs the Banthom server with live venue data and DIINE_ENABLED left on.'}
      </EmptyState>
    </div>
  );
}

function Router() {
  const hash = useHash();
  const route = parseDiine(hash);
  const { data: status, error, retry } = usePolled(DIINE_ON ? DAPI.status : null, 30000, { keep: true });
  const live = useLive(['cycle'], () => retry && retry());
  const first = useRef(true);
  useLayoutEffect(() => { window.scrollTo(0, 0); }, [hash]);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const t = setTimeout(() => { const h = document.querySelector('.ds-main h1'); if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); } }, 60);
    return () => clearTimeout(t);
  }, [hash]);
  let page;
  if (!DIINE_ON) page = <Off />;
  else if (route.page === 'home') page = <DiineHome view={route.view} status={status} error={error} />;
  else if (route.page === 'market') page = LIVE_VENUES[route.venue].enabled ? <DiineMarket key={`${route.venue}-${route.id}`} venue={route.venue} id={route.id} /> : <Off name={LIVE_VENUES[route.venue].name} />;
  else if (route.page === 'wallet') page = LIVE_VENUES.polymarket.enabled ? <DiineWallet key={route.id} address={route.id} /> : <Off name="Polymarket" />;
  else if (route.page === 'opportunity') page = <DiineOpportunity key={route.id} id={route.id} />;
  else page = <NotFound />;
  return (
    <div className="ds">
      <a className="skip-link" href="#findings" onClick={(e) => { e.preventDefault(); const m = document.getElementById('main'); if (m) { m.setAttribute('tabindex', '-1'); m.focus(); } }}>Skip to main content</a>
      <Header nav={route.nav} status={status} live={live} />
      <main id="main" className="ds-main">{page}</main>
      <Footer />
      <Toaster />
    </div>
  );
}

export function DiineApp() {
  return (
    <StoreProvider>
      <Router />
    </StoreProvider>
  );
}
