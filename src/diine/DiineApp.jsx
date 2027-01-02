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
import { DiineResearch, DiineRecommendation } from './DiineResearch.jsx';
import { DiineLab, DecisionPage, PortfolioPage, LAB_VIEW_IDS } from './DiineLab.jsx';
import { LAB_ON } from './labkit.jsx';
import { DiineRadar, RADAR_ON } from './DiineRadar.jsx';
import { DAPI, DIINE_ON, RESEARCH_ON, BANTHOM_URL, diineHref, MonitorBadge, useDiineTitle, DiineMark, useLive, LiveDot } from './common.jsx';

const { useEffect, useLayoutEffect, useRef } = React;

// Old addresses (#anomalies, #opportunities, #smart-money) still work.
const VIEW_ALIAS = { anomalies: 'findings', opportunities: 'arbitrage', 'smart-money': 'findings', research: 'markets', methodology: 'model', ...(LAB_ON ? { performance: 'lab-performance' } : {}) };
const RESEARCH_VIEWS = new Set(['top', 'developing', 'news', 'watchlist', 'performance']);
export function parseDiine(raw) {
  const h = VIEW_ALIAS[raw] || raw || (RESEARCH_ON ? 'top' : 'findings');
  if (RESEARCH_VIEWS.has(h)) return { page: 'research', view: h, nav: h };
  if (LAB_ON) {
    if (h === 'lab') return { page: 'lab', view: 'overview', nav: 'lab' };
    let l = h.match(/^lab-([a-z]+)$/);
    if (l && LAB_VIEW_IDS.has(l[1])) return { page: 'lab', view: l[1], nav: 'lab' };
    l = h.match(/^lab-report-(rep[a-z0-9]{8,24})$/);
    if (l) return { page: 'lab', view: 'report', id: l[1], nav: 'lab' };
    l = h.match(/^d-(d[a-z0-9]{8,24})$/);
    if (l) return { page: 'decision', id: l[1], nav: 'lab' };
    l = h.match(/^sports-([A-Za-z0-9%:]{8,80})$/);
    if (l) { let key = l[1]; try { key = decodeURIComponent(key); } catch { /* keep */ } return { page: 'lab', view: 'sportsgame', id: key, nav: 'lab' }; }
    if (h === 'portfolio') return { page: 'portfolio', nav: 'portfolio' };
    l = h.match(/^portfolio-([a-z0-9.-]{3,60})$/);
    if (l) return { page: 'portfolio', model: l[1], nav: 'portfolio' };
  }
  if (RADAR_ON) {
    if (h === 'radar') return { page: 'radar', view: 'board', nav: 'radar' };
    if (h === 'radar-validation' || h === 'radar-sources') return { page: 'radar', view: h.slice(6), nav: 'radar' };
    const rs = h.match(/^rs-(s[a-f0-9]{10})$/);
    if (rs) return { page: 'radar', view: 'situation', id: rs[1], nav: 'radar' };
  }
  if (h === 'findings' || h === 'arbitrage' || h === 'markets' || h === 'model') return { page: 'home', view: h, nav: h };
  let r = h.match(/^r-(r[a-z0-9]{6,20})$/);
  if (r) return { page: 'rec', id: r[1], nav: 'top' };
  let m = h.match(/^m-(kalshi|polymarket)-(.+)$/);
  if (m) return { page: 'market', venue: m[1], id: m[2], nav: 'findings' };
  m = h.match(/^w-(0x[0-9a-fA-F]{40})$/);
  if (m) return { page: 'wallet', id: m[1].toLowerCase(), nav: 'findings' };
  m = h.match(/^o-([0-9a-f]{14})$/);
  if (m) return { page: 'opportunity', id: m[1], nav: 'arbitrage' };
  return { page: '404', nav: null };
}

const NAV = [
  ...(RESEARCH_ON ? [
    { id: 'top', label: 'Top opportunities', short: 'Top', icon: 'target', href: diineHref.top },
    { id: 'developing', label: 'Developing', short: 'Developing', icon: 'hourglass', href: diineHref.developing },
    { id: 'news', label: 'News intelligence', short: 'News', icon: 'newspaper', href: diineHref.news },
  ] : []),
  ...(RADAR_ON ? [{ id: 'radar', label: 'Intelligence Radar', short: 'Radar', icon: 'globe', href: '#radar' }] : []),
  { id: 'findings', label: 'Smart money', short: 'Smart money', icon: 'radar', href: diineHref.findings },
  { id: 'arbitrage', label: 'Arbitrage', short: 'Arbitrage', icon: 'scale', href: diineHref.arbitrage },
  ...(RESEARCH_ON ? [
    { id: 'watchlist', label: 'Watchlist', short: 'Watchlist', icon: 'bookmark', href: diineHref.watchlist },
    ...(LAB_ON ? [
      { id: 'portfolio', label: 'Paper portfolio', short: 'Portfolio', icon: 'banknote', href: '#portfolio' },
      { id: 'lab', label: 'DIINE Lab', short: 'Lab', icon: 'microscope', href: '#lab' },
    ] : [{ id: 'performance', label: 'Performance', short: 'Performance', icon: 'chart-line', href: diineHref.performance }]),
  ] : []),
  { id: 'markets', label: 'Research', short: 'Research', icon: 'table', href: diineHref.markets },
  { id: 'model', label: 'Methodology', short: 'Method', icon: LAB_ON ? 'book-open' : 'microscope', href: diineHref.model },
];

function Header({ nav, status, live, research }) {
  const o = status && status.opportunities;
  const count = { findings: status && status.classes ? status.classes.suspicious : null, arbitrage: o ? (o.arbitrage || 0) + (o.unconfirmed || 0) : null, top: research ? research.top.length : null, developing: research ? research.developing.length : null };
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
          <span>DIINE is a research tool. Recommendations are analysis, not financial advice, and DIINE never places real orders: its portfolios are paper trading, simulated on live order books. Probabilities move away from the market only through models that passed out-of-sample tests; experimental estimates are labelled as such. Smart-money findings are not evidence that anyone traded on inside information. Wallets appear only as public pseudonymous addresses; DIINE never infers who controls them.</span>
        </p>
        <p className="ds-footer-links">
          <span>Data: Kalshi and Polymarket public APIs</span>
          <a href={diineHref.model}>Methodology</a>
          <a href={LAB_ON ? '#lab-performance' : diineHref.performance}>Track record</a>
          {LAB_ON && <a href="#lab">DIINE Lab</a>}
          <a href={`${BANTHOM_URL}#app-dashboard`}>Banthom terminal</a>
          <a href={`${BANTHOM_URL}#methodology`}>Banthom data methodology</a>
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
      <EmptyState title="There’s nothing at this address." action={<Button variant="secondary" href={diineHref.home}>Go to DIINE</Button>} />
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
  const { data: research } = usePolled(DIINE_ON && RESEARCH_ON ? DAPI.research : null, 60000, { keep: true });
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
  else if (route.page === 'research') page = RESEARCH_ON ? <DiineResearch view={route.view} /> : <Off />;
  else if (route.page === 'rec') page = RESEARCH_ON ? <DiineRecommendation key={route.id} id={route.id} /> : <Off />;
  else if (route.page === 'radar') page = <DiineRadar key={`${route.view}-${route.id || ''}`} view={route.view} id={route.id} />;
  else if (route.page === 'lab') page = <DiineLab key={`${route.view}-${route.id || ''}`} view={route.view} id={route.id} />;
  else if (route.page === 'decision') page = <DecisionPage key={route.id} id={route.id} />;
  else if (route.page === 'portfolio') page = <PortfolioPage key={route.model || 'champion'} model={route.model} />;
  else page = <NotFound />;
  return (
    <div className="ds">
      <a className="skip-link" href="#findings" onClick={(e) => { e.preventDefault(); const m = document.getElementById('main'); if (m) { m.setAttribute('tabindex', '-1'); m.focus(); } }}>Skip to main content</a>
      <Header nav={route.nav} status={status} live={live} research={research} />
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
