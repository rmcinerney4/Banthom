// Postmortems: when a decision's market resolves, DIINE reviews it against what it knew at the time (the
// opening record in the journal), not against hindsight.
//
// Decision quality and outcome are judged separately. A decision is sound before the fact when the lower
// end of its expected value was positive, nothing trusted pointed the other way, the news behind it had not
// already been priced, the resolution wording was clear and, for official facts, the fact's reading
// agreed with how the market resolved. Then:
//   sound + won   → good decision, good outcome      sound + lost   → good decision, bad outcome (no change)
//   unsound + won → bad decision, good outcome (luck) unsound + lost → bad decision, bad outcome (investigate)
// A markout (how far the market moved toward DIINE's side in the 24 hours after it first looked) is the one
// outcome-independent check of whether DIINE knew something; a large move against it marks the decision
// unclear even when everything else was sound.
//
// Kinds: 'recommendation' (reached Top), 'watch' (Developing: published, not traded by the champion) and
// 'rejected' (DIINE passed: the review asks whether passing was right).
import { round } from '../research/math.mjs';
import { logLoss } from './stats.mjs';
import { ruleText } from './models.mjs';

const pct = (x, d = 0) => (x == null ? '—' : `${round(x * 100, d)}%`);
const cents = (x, d = 1) => (x == null ? '—' : `${round(x, d)}¢`);
const signed = (x, d = 1) => (x == null ? '—' : `${x > 0 ? '+' : ''}${round(x, d)}¢`);

export const QUADRANTS = {
  'good-good': 'Good decision, good outcome', 'good-bad': 'Good decision, bad outcome', 'bad-good': 'Bad decision, good outcome', 'bad-bad': 'Bad decision, bad outcome',
  'unclear-good': 'Unclear decision, good outcome', 'unclear-bad': 'Unclear decision, bad outcome',
  'held-won': 'Held back; it would have won', 'held-lost': 'Held back; it would have lost', 'held-void': 'Held back; the market was voided',
};

// Weakness tags visible at the time, each with the rule that would have avoided it.
export function weaknessesOf(f, d) {
  const out = [];
  const add = (tag, label, rule) => out.push({ tag, label, rule });
  if (!f) return out;
  if (f.newsFreshness === 'recycled') add('recycled-news', 'The news behind it was old when DIINE saw it', { template: 'recycled_news', params: {} });
  if (f.newsCount > 0 && f.newsSources <= 1) add('single-source', 'All the news came from one outlet', { template: 'single_source_news', params: {} });
  if (f.reaction === 'priced' || f.reaction === 'partly') add('priced-in', `The market had ${f.reaction === 'priced' ? 'already' : 'partly'} reacted to the news`, { template: 'news_reacted', params: {} });
  if (f.preMove24 != null && f.preMove24 >= 5) add('already-moved', `The price had moved ${round(f.preMove24, 1)}¢ toward the side in the day before`, { template: 'already_moved', params: { cents: 5 } });
  if (f.resolutionLevel === 'medium' || f.resolutionLevel === 'high') add('ambiguous-rules', `Resolution wording rated ${f.resolutionLevel}`, { template: 'resolution_medium', params: {} });
  if (f.depth2cUsd != null && f.depth2cUsd < 1000) add('thin-book', `Only $${Math.round(f.depth2cUsd)} offered within 2¢`, { template: 'thin_depth', params: { usd: 1000 } });
  if (f.hoursToClose != null && f.hoursToClose > 720) add('long-lockup', `Capital locked for ${Math.round(f.hoursToClose / 24)} days`, { template: 'long_lockup', params: { hours: 720 } });
  if (f.sidePrice != null && f.sidePrice < 10) add('long-shot', `A long shot at ${round(f.sidePrice, 1)}¢`, { template: 'extreme_price', params: { min: 10 } });
  if ((f.against || 0) > 0) add('contradicted', `${f.against} signal${f.against === 1 ? '' : 's'} pointed the other way`, { template: 'contradiction', params: {} });
  if ((f.families || []).length < 2) add('single-family', 'Only one family of evidence supported it', { template: 'min_families', params: { n: 2 } });
  if (f.edgeCents != null && f.edgeCents < 8) add('thin-edge', `An edge of ${round(f.edgeCents, 1)} points after costs`, { template: 'min_edge', params: { cents: 8 } });
  if (f.origin && f.category) add(`engine:${f.origin}:${f.category}`, `The ${f.origin} engine in ${f.category}`, { template: 'engine_category_exclude', params: { engine: f.origin, category: f.category } });
  void d;
  return out;
}

export function postmortemOf(d, { opening = null, features = null, verdicts = [], orders = [], positions = [], feedback = [], similar = null, now = Date.now() }) {
  const f = features || (opening && opening.features) || {};
  const side = d.side;
  const kind = d.best_tier === 'top' ? 'recommendation' : d.best_tier === 'developing' ? 'watch' : 'rejected';
  const isVoid = d.outcome === 'void';
  const won = !isVoid && d.outcome === side;
  const y = d.outcome === 'yes' ? 1 : 0;
  const sideSign = side === 'yes' ? 1 : -1;
  const pmSide = d.pm0 != null ? (side === 'yes' ? d.pm0 : 1 - d.pm0) : null;
  const pPub = f.pSide ?? (d.p0 != null ? (side === 'yes' ? d.p0 : 1 - d.p0) : null);
  const pExp = f.qSide ?? (d.q0 != null ? (side === 'yes' ? d.q0 : 1 - d.q0) : null);
  const pUsed = pPub ?? pExp;
  const surprise = pUsed == null || isVoid ? null : round(won ? pUsed : 1 - pUsed, 4);
  const mo = d.mo24 ?? d.mo6 ?? d.mo1;
  const moH = d.mo24 != null ? 24 : d.mo6 != null ? 6 : d.mo1 != null ? 1 : null;
  const markout = mo != null && d.pm0 != null ? round(sideSign * (mo - d.pm0 * 100), 2) : null;
  const fact = opening && opening.fact;
  const factError = d.origin === 'official-facts' && fact && fact.implied && !isVoid && d.outcome !== fact.implied;
  const pricedNews = opening && (opening.news || []).some((n) => n.reaction && (n.reaction.verdict === 'priced' || n.reaction.verdict === 'partly'));
  const trustedAgainst = opening && opening.evidence ? (opening.evidence.against || []).some((a) => a.trusted) : false;
  const evLo = d.evlo0;
  const sound = !factError && evLo != null && evLo > 0 && !trustedAgainst && !pricedNews && f.resolutionLevel !== 'high';
  let quality = sound ? 'sound' : 'unsound';
  if (sound && markout != null && markout < -5) quality = 'unclear';
  if (!opening && d.imported) quality = evLo != null && evLo > 0 ? 'unclear' : 'unsound';

  if (kind === 'rejected') quality = null;
  let quadrant;
  if (kind === 'rejected' || kind === 'watch') quadrant = isVoid ? 'held-void' : won ? 'held-won' : 'held-lost';
  else quadrant = `${quality === 'sound' ? 'good' : quality === 'unsound' ? 'bad' : 'unclear'}-${won ? 'good' : 'bad'}`;
  const weak = weaknessesOf(f, d);

  // ---- The ten questions
  const A = {};
  const outcomeWord = isVoid ? 'The market was voided' : `The market resolved ${d.outcome === 'yes' ? 'Yes' : 'No'}`;
  A.thesis = isVoid ? `${outcomeWord}, so the thesis was never tested.`
    : `${outcomeWord}: ${won ? 'the outcome went DIINE’s way' : 'the outcome went against DIINE'}.${markout != null ? ` In the ${moH} hours after DIINE first looked, the market moved ${signed(markout)} ${markout >= 0 ? 'toward' : 'away from'} the side${won && markout < 0 ? ', so the price did not confirm the thesis before the outcome did' : !won && markout > 0 ? ', so the market agreed with DIINE for a while' : ''}.` : ' No markout was recorded (the market closed before one could be taken, or DIINE could not read its price).'}`;
  const llD = pUsed != null && !isVoid ? logLoss(side === 'yes' ? pUsed : 1 - pUsed, y) : null;
  const llM = d.pm0 != null && !isVoid ? logLoss(d.pm0, y) : null;
  A.probability = pUsed == null ? 'DIINE published no probability of its own for this market.'
    : `DIINE ${pPub != null ? 'gave' : 'had only an experimental estimate of'} ${pct(pUsed, 1)} for ${side === 'yes' ? 'Yes' : 'No'} against the market’s ${pct(pmSide, 1)}.${surprise != null ? ` It gave the actual outcome ${pct(surprise, 1)}${surprise < 0.1 ? ', a surprise by its own numbers' : ''}.` : ''}${llD != null && llM != null ? ` On this one event its log loss was ${round(llD, 3)} against the market’s ${round(llM, 3)} (${llD < llM ? 'better' : 'worse'}); a single event says little, which is why probability quality is judged over many.` : ''}`;
  A.skill = isVoid ? 'Not applicable: no outcome.'
    : kind !== 'recommendation' ? (won ? `DIINE did not recommend it (${kind === 'watch' ? 'it stayed in Developing' : 'it was rejected'}), so there is no skill or luck to credit; the question is whether holding back cost money, which the missed-opportunity record answers over many cases.` : 'Holding back avoided a loss; one case does not show whether the gates are well set.')
      : quality === 'sound' && won ? `Consistent with skill, not proof of it: the decision was sound beforehand${markout != null && markout >= 0 ? ' and the market moved toward DIINE afterwards' : ''}. One result cannot separate skill from luck.`
        : quality === 'sound' && !won ? `Most likely variance. Before the outcome the decision was sound (lower-bound expected return ${pct(evLo, 1)}, nothing trusted against it), and DIINE itself gave this outcome ${pct(surprise, 0)}. No change is proposed from this loss alone.`
          : quality === 'unsound' && won ? 'Luck. The decision had weaknesses that were visible at the time (listed below); DIINE does not count this win as evidence for its approach.'
            : quality === 'unsound' ? 'The loss follows from weaknesses visible at the time (listed below). Each becomes a hypothesis to test, not an automatic change.'
              : `Unclear: the decision passed DIINE’s checks but the market moved ${signed(markout)} against it within a day, which suggests information DIINE didn’t have.`;
  const pricedTxt = [];
  if (opening) for (const n of (opening.news || []).filter((x) => x.reaction && x.reaction.known)) pricedTxt.push(`after “${n.title}” the market had ${n.reaction.verdict === 'priced' ? 'already priced it' : n.reaction.verdict === 'partly' ? 'partly priced it' : n.reaction.verdict === 'not yet' ? 'not yet reacted' : `moved ${signed(n.reaction.move)}`}`);
  A.pricedIn = `${f.preMove24 != null ? `In the 24 hours before, the price had moved ${signed(f.preMove24)} toward the side. ` : ''}${pricedTxt.length ? `News reaction: ${pricedTxt.slice(0, 2).join('; ')}.` : opening ? 'No linked news with a measurable reaction.' : 'Not recorded by research engine 1.0.'}${f.preMove24 != null && f.preMove24 >= 5 ? ' Some of the information was likely already in the price.' : ''}`;
  const against = opening && opening.evidence ? opening.evidence.against || [] : [];
  A.contradictions = !opening ? 'Not recorded by research engine 1.0.' : against.length
    ? `${against.length} signal${against.length === 1 ? '' : 's'} pointed the other way at the time: ${against.slice(0, 3).map((a) => `${a.engine}${a.trusted ? ' (validated)' : ''}`).join(', ')}.${!won ? ' They were known and outweighed; this case counts toward testing whether contradicted decisions should be skipped.' : ''}`
    : `Nothing pointed the other way when DIINE looked${!won ? ', so the loss did not come from overlooked contrary evidence DIINE could see' : ''}.`;
  const news = opening ? opening.news || [] : [];
  A.sources = factError ? `DIINE read the official figure (${fact.title}) as implying ${fact.implied === 'yes' ? 'Yes' : 'No'}, but the market resolved ${d.outcome === 'yes' ? 'Yes' : 'No'}. Either the figure was misread or the market’s rules tie it to something else: a fact-mapping error, and the most serious kind.`
    : fact ? `Official source (tier 1): ${fact.title}. Its reading agreed with the outcome.`
      : news.length ? `${news.length} linked stor${news.length === 1 ? 'y' : 'ies'} from tier ${Math.min(...news.map((n) => n.tier || 3))} sources (${[...new Set(news.map((n) => n.domain))].slice(0, 3).join(', ')}); ${news.filter((n) => n.freshness === 'recycled').length} recycled. Source reliability is scored across all resolved decisions in the weekly review.`
        : 'No news or official source was involved; the case rested on prices and models.';
  const better = d.cost_min != null && d.cost0 != null && d.cost_min < d.cost0 - 1;
  A.entry = d.evaluations > 1 ? (better ? `Yes: in later evaluations the side cost as little as ${cents(d.cost_min)} (first look ${cents(d.cost0)}). Entering on the first look cost ${round(d.cost0 - d.cost_min, 1)}¢ a contract.` : `No better price appeared in DIINE’s ${d.evaluations - 1} later evaluation${d.evaluations === 2 ? '' : 's'} (first look ${cents(d.cost0)}).`) : 'DIINE read this book only once, so it cannot say whether a better entry appeared.';
  const filled = orders.filter((o) => o.action === 'buy' && (o.status === 'filled' || o.status === 'partial'));
  const skipped = orders.filter((o) => o.status === 'skipped');
  A.sizing = filled.length ? filled.map((o) => { const det = o.detail || {}; const cap = (det.caps || []).slice(-1)[0]; return `${o.portfolio.replace(/^pf-/, '').replace(/-\d+$/, '')}: bought ${round(o.contracts, 0)} at ${cents(o.avg_cents)} for $${round(-o.cash_usd, 2)}${cap ? ` (set by the ${cap.cap})` : ''}`; }).join('; ') + '. Sizing follows the fixed rules; whether those rules are right is judged on the portfolio’s drawdown and risk of ruin, not one outcome.'
    : skipped.length ? `Not traded: ${[...new Set(skipped.map((o) => o.reason))].slice(0, 2).join(' ')}` : 'No portfolio traded it.';
  const est = opening ? opening.estimates || [] : [];
  const signals = isVoid ? [] : est.filter((e) => Number.isFinite(e.q) && d.pm0 != null).map((e) => {
    const v = round(logLoss(d.pm0, y) - logLoss(e.q, y), 4);
    return { engine: e.engine, family: e.family, status: e.status, q: e.q, value: v, verdict: Math.abs(e.q - d.pm0) < 0.01 ? 'neutral' : v > 0 ? 'valuable' : 'misleading' };
  });
  for (const x of opening ? opening.signals || [] : []) if (!isVoid && x.direction) signals.push({ engine: x.engine, family: x.family, status: x.validated ? 'validated' : 'experimental', direction: x.direction, verdict: x.direction === (y ? 1 : -1) ? 'valuable' : 'misleading' });
  A.signals = signals.length ? `${signals.filter((s) => s.verdict === 'valuable').map((s) => s.engine).join(', ') || 'None'} pointed toward the outcome; ${signals.filter((s) => s.verdict === 'misleading').map((s) => s.engine).join(', ') || 'none'} pointed away. Each engine’s record across all resolved decisions is in Model performance; one case is an anecdote.` : 'No engine estimates were recorded for this decision.';
  const proposals = (!won && !isVoid && kind !== 'rejected' && quality !== 'sound') ? weak.map((w) => ({ ...w, text: ruleText(w.rule) })) : [];
  A.investigate = isVoid ? 'Nothing: no outcome.'
    : kind === 'rejected' ? (won ? `DIINE passed on a winner. Reason: ${(f.rejects && f.rejects[0]) || (f.failedGates && f.failedGates[0]) || 'gates'}. Passing on winners for this reason is tracked in Missed opportunities; a pattern there, not one case, would justify changing a gate.` : 'Nothing: passing was right this time.')
      : proposals.length ? `Hypotheses, each awaiting historical validation before anything changes: ${proposals.map((p) => p.text).join(' · ')}.`
        : quality === 'sound' && !won ? 'No change proposed: a sound decision that lost is expected some of the time.' : won ? 'Nothing from a win; the weaknesses noted are still counted in the record.' : 'No specific weakness identified.';

  const myFeedback = feedback.map((x) => ({ id: x.id, at: x.at, stance: x.stance, tags: x.tags, right: x.stance ? (x.stance > 0) === won : null }));
  return {
    kind, quality, outcome: isVoid ? 'void' : won ? 'won' : 'lost', quadrant,
    data: {
      decision: d.id, title: d.title, side, market: d.market, category: d.category, origin: d.origin, bestTier: d.best_tier, imported: !!d.imported,
      openedAt: d.opened_at, resolvedAt: d.resolved_at, outcome: d.outcome, cost0: d.cost0, simReturn: d.sim_return, evLo: evLo, pPublished: pPub, pExperimental: pExp, pMarket: pmSide, surprise, markout, markoutHours: moH,
      factError, sound, quadrantLabel: QUADRANTS[quadrant], answers: A, weaknesses: weak.map((w) => ({ tag: w.tag, label: w.label })), proposals, signals,
      models: verdicts.map((v) => ({ model: v.model, tier: v.tier, pSide: v.p_side, cost: v.cost })), feedback: myFeedback, similar: similar ? { n: similar.n, won: similar.won, meanReturn: similar.meanReturn } : null,
      reviewedAt: now,
    },
  };
}
