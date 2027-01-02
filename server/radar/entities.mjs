// The Intelligence Radar's vocabulary: countries, people, organizations, assets and event types, and the
// relations between them. Every headline, official document, advisory and market title is read into the
// same terms so that unrelated pieces of information about the same situation can be connected.
//
// Matching is lexical (no embeddings: those would need a paid API or a model DIINE cannot install). A term
// matches on word boundaries in the lower-cased text; "US"/"U.S." are read from the original capitals so
// the pronoun "us" never counts. People and organizations carry the country they are linked with, so
// "Khamenei" connects a headline to Iran. A person's name is a search term only: DIINE makes no claim
// about who holds which office.

const C = (id, name, terms, extra = {}) => ({ id, type: 'country', name, terms, ...extra });
export const COUNTRIES = [
  C('US', 'United States', ['usa', 'united states', 'america', 'american', 'americans', 'pentagon', 'white house', 'washington', 'centcom', 'u s military']),
  C('IR', 'Iran', ['iran', 'iranian', 'iranians', 'tehran', 'persian gulf', 'isfahan', 'fordow', 'natanz', 'bushehr', 'kharg'], { region: 'Middle East', oil: true }),
  C('IL', 'Israel', ['israel', 'israeli', 'israelis', 'tel aviv', 'jerusalem', 'idf'], { region: 'Middle East' }),
  C('PS', 'Palestinian territories', ['gaza', 'palestinian', 'palestinians', 'west bank', 'rafah'], { region: 'Middle East' }),
  C('LB', 'Lebanon', ['lebanon', 'lebanese', 'beirut'], { region: 'Middle East' }),
  C('SY', 'Syria', ['syria', 'syrian', 'damascus'], { region: 'Middle East' }),
  C('IQ', 'Iraq', ['iraq', 'iraqi', 'baghdad', 'erbil'], { region: 'Middle East', oil: true }),
  C('YE', 'Yemen', ['yemen', 'yemeni', 'sanaa', 'hodeidah'], { region: 'Middle East' }),
  C('SA', 'Saudi Arabia', ['saudi', 'saudi arabia', 'riyadh'], { region: 'Middle East', oil: true }),
  C('AE', 'United Arab Emirates', ['uae', 'emirates', 'abu dhabi', 'dubai'], { region: 'Middle East', oil: true }),
  C('QA', 'Qatar', ['qatar', 'qatari', 'doha'], { region: 'Middle East' }),
  C('BH', 'Bahrain', ['bahrain', 'manama'], { region: 'Middle East' }),
  C('KW', 'Kuwait', ['kuwait', 'kuwaiti'], { region: 'Middle East', oil: true }),
  C('OM', 'Oman', ['oman', 'omani', 'muscat'], { region: 'Middle East' }),
  C('JO', 'Jordan', ['jordan', 'jordanian', 'amman'], { region: 'Middle East' }),
  C('EG', 'Egypt', ['egypt', 'egyptian', 'cairo', 'suez'], { region: 'Middle East' }),
  C('TR', 'Turkey', ['turkey', 'turkiye', 'türkiye', 'turkish', 'ankara'], { region: 'Europe' }),
  C('RU', 'Russia', ['russia', 'russian', 'russians', 'moscow', 'kremlin'], { region: 'Europe', oil: true }),
  C('UA', 'Ukraine', ['ukraine', 'ukrainian', 'ukrainians', 'kyiv', 'kiev', 'donbas', 'crimea', 'zaporizhzhia'], { region: 'Europe' }),
  C('BY', 'Belarus', ['belarus', 'minsk'], { region: 'Europe' }),
  C('PL', 'Poland', ['poland', 'polish', 'warsaw'], { region: 'Europe' }),
  C('DE', 'Germany', ['germany', 'german', 'berlin', 'bundestag'], { region: 'Europe' }),
  C('FR', 'France', ['france', 'french', 'paris', 'elysee'], { region: 'Europe' }),
  C('GB', 'United Kingdom', ['uk', 'britain', 'british', 'united kingdom', 'london', 'downing street'], { region: 'Europe' }),
  C('DK', 'Denmark', ['denmark', 'danish', 'copenhagen'], { region: 'Europe' }),
  C('GL', 'Greenland', ['greenland', 'nuuk'], { region: 'Europe' }),
  C('CN', 'China', ['china', 'chinese', 'beijing', 'prc'], { region: 'Asia' }),
  C('TW', 'Taiwan', ['taiwan', 'taiwanese', 'taipei'], { region: 'Asia' }),
  C('KP', 'North Korea', ['north korea', 'north korean', 'pyongyang', 'dprk'], { region: 'Asia' }),
  C('KR', 'South Korea', ['south korea', 'south korean', 'seoul'], { region: 'Asia' }),
  C('JP', 'Japan', ['japan', 'japanese', 'tokyo'], { region: 'Asia' }),
  C('IN', 'India', ['india', 'indian', 'new delhi'], { region: 'Asia' }),
  C('PK', 'Pakistan', ['pakistan', 'pakistani', 'islamabad'], { region: 'Asia' }),
  C('AF', 'Afghanistan', ['afghanistan', 'afghan', 'kabul'], { region: 'Asia' }),
  C('PH', 'Philippines', ['philippines', 'philippine', 'manila'], { region: 'Asia' }),
  C('VE', 'Venezuela', ['venezuela', 'venezuelan', 'caracas'], { region: 'Americas', oil: true }),
  C('CU', 'Cuba', ['cuba', 'cuban', 'havana'], { region: 'Americas' }),
  C('CO', 'Colombia', ['colombia', 'colombian', 'bogota'], { region: 'Americas' }),
  C('MX', 'Mexico', ['mexico', 'mexican', 'mexico city', 'cartel', 'cartels'], { region: 'Americas' }),
  C('CA', 'Canada', ['canada', 'canadian', 'ottawa'], { region: 'Americas' }),
  C('PA', 'Panama', ['panama', 'panama canal'], { region: 'Americas' }),
  C('BR', 'Brazil', ['brazil', 'brazilian', 'brasilia'], { region: 'Americas' }),
  C('AR', 'Argentina', ['argentina', 'argentine', 'buenos aires'], { region: 'Americas' }),
  C('NG', 'Nigeria', ['nigeria', 'nigerian', 'abuja'], { region: 'Africa', oil: true }),
  C('LY', 'Libya', ['libya', 'libyan', 'tripoli'], { region: 'Africa', oil: true }),
  C('SD', 'Sudan', ['sudan', 'sudanese', 'khartoum'], { region: 'Africa' }),
];
const P = (id, name, terms, country) => ({ id, type: 'person', name, terms, country });
export const PEOPLE = [
  P('trump', 'Donald Trump', ['trump'], 'US'), P('vance', 'JD Vance', ['vance'], 'US'), P('rubio', 'Marco Rubio', ['rubio'], 'US'),
  P('hegseth', 'Pete Hegseth', ['hegseth'], 'US'), P('witkoff', 'Steve Witkoff', ['witkoff'], 'US'),
  P('putin', 'Vladimir Putin', ['putin'], 'RU'), P('zelensky', 'Volodymyr Zelensky', ['zelensky', 'zelenskyy'], 'UA'),
  P('netanyahu', 'Benjamin Netanyahu', ['netanyahu'], 'IL'), P('khamenei', 'Ali Khamenei', ['khamenei'], 'IR'),
  P('pezeshkian', 'Masoud Pezeshkian', ['pezeshkian'], 'IR'), P('araghchi', 'Abbas Araghchi', ['araghchi'], 'IR'),
  P('xi', 'Xi Jinping', ['xi jinping'], 'CN'), P('maduro', 'Nicolás Maduro', ['maduro'], 'VE'), P('kim', 'Kim Jong Un', ['kim jong un', 'kim jong-un'], 'KP'),
  P('erdogan', 'Recep Tayyip Erdoğan', ['erdogan', 'erdoğan'], 'TR'), P('modi', 'Narendra Modi', ['modi'], 'IN'),
  P('mbs', 'Mohammed bin Salman', ['bin salman', 'mbs'], 'SA'), P('diazcanel', 'Miguel Díaz-Canel', ['diaz-canel', 'díaz-canel', 'diaz canel'], 'CU'),
  P('sheinbaum', 'Claudia Sheinbaum', ['sheinbaum'], 'MX'), P('petro', 'Gustavo Petro', ['petro'], 'CO'), P('lula', 'Luiz Inácio Lula da Silva', ['lula'], 'BR'),
  P('milei', 'Javier Milei', ['milei'], 'AR'), P('starmer', 'Keir Starmer', ['starmer'], 'GB'), P('macron', 'Emmanuel Macron', ['macron'], 'FR'),
  P('merz', 'Friedrich Merz', ['merz'], 'DE'), P('carney', 'Mark Carney', ['carney'], 'CA'), P('powell', 'Jerome Powell', ['powell'], 'US'),
];
const O = (id, name, terms, country = null, extra = {}) => ({ id, type: 'org', name, terms, country, ...extra });
export const ORGS = [
  O('nato', 'NATO', ['nato']), O('un', 'United Nations', ['united nations', 'security council', 'un security council']),
  O('iaea', 'IAEA', ['iaea', 'atomic energy agency']), O('opec', 'OPEC', ['opec', 'opec+'], null, { asset: 'oil' }),
  O('hamas', 'Hamas', ['hamas'], 'PS'), O('hezbollah', 'Hezbollah', ['hezbollah', 'hizbollah'], 'LB'), O('houthis', 'Houthis', ['houthi', 'houthis', 'ansar allah'], 'YE'),
  O('irgc', 'IRGC', ['irgc', 'revolutionary guard', 'revolutionary guards'], 'IR'), O('fed', 'Federal Reserve', ['federal reserve', 'fomc', 'the fed', 'fed chair', 'fed rate'], 'US'),
  O('ecb', 'European Central Bank', ['ecb', 'european central bank']), O('eu', 'European Union', ['european union', 'eu', 'brussels']),
  O('ofac', 'OFAC', ['ofac', 'foreign assets control', 'treasury sanctions'], 'US'), O('congress', 'U.S. Congress', ['congress', 'senate', 'house of representatives', 'speaker'], 'US'),
  O('scotus', 'U.S. Supreme Court', ['supreme court', 'scotus'], 'US'), O('state', 'U.S. State Department', ['state department', 'embassy', 'consulate'], 'US'),
  O('g7', 'G7', ['g7', 'g-7']), O('brics', 'BRICS', ['brics']),
];
const A = (id, name, terms) => ({ id, type: 'asset', name, terms });
export const ASSETS = [
  A('oil', 'Crude oil', ['oil', 'crude', 'brent', 'wti', 'barrel', 'oil price', 'gasoline']),
  A('natgas', 'Natural gas', ['natural gas', 'lng', 'gas price']),
  A('gold', 'Gold', ['gold', 'bullion']),
  A('btc', 'Bitcoin', ['bitcoin', 'btc', 'crypto']),
  A('equities', 'U.S. stocks', ['s&p 500', 's&p', 'nasdaq', 'dow jones', 'stock market', 'stocks']),
  A('rates', 'Interest rates', ['interest rate', 'interest rates', 'rate cut', 'rate hike', 'bps', 'basis points']),
  A('yields', 'Treasury yields', ['treasury yield', '10-year', 'treasuries', 'bond yields']),
  A('usd', 'U.S. dollar', ['dollar', 'dxy']),
  A('shipping', 'Shipping lanes', ['strait of hormuz', 'hormuz', 'red sea', 'bab el-mandeb', 'shipping', 'tanker', 'tankers']),
  A('grain', 'Grain', ['wheat', 'grain', 'corn']),
  A('inflation', 'Inflation', ['inflation', 'cpi', 'consumer price']),
];

// Event types. `family` groups them into situations; `polarity` says whether a Yes on a market about this
// kind of event means escalation (+1) or de-escalation (−1).
export const THEMES = [
  { id: 'military', family: 'security', polarity: 1, label: 'Military action', terms: ['strike', 'strikes', 'struck', 'airstrike', 'airstrikes', 'air strike', 'bomb', 'bombs', 'bombing', 'bombed', 'missile', 'missiles', 'attack', 'attacks', 'attacked', 'invade', 'invades', 'invasion', 'military action', 'military operation', 'troops', 'war', 'drone strike', 'blockade', 'retaliation', 'retaliate', 'offensive', 'ground operation', 'raid', 'operation', 'bombers', 'warships', 'aircraft carrier', 'carrier strike group', 'mobilization', 'mobilizes', 'tensions', 'escalation', 'escalates'] },
  { id: 'ceasefire', family: 'security', polarity: -1, label: 'Ceasefire or peace', terms: ['ceasefire', 'cease-fire', 'truce', 'armistice', 'peace deal', 'peace agreement', 'peace talks', 'end the war', 'hostilities'] },
  { id: 'diplomacy', family: 'security', polarity: -1, label: 'Diplomacy', terms: ['talks', 'negotiation', 'negotiations', 'summit', 'envoy', 'mediator', 'mediation', 'nuclear deal', 'agreement', 'deal', 'meet with', 'meeting'] },
  { id: 'evacuation', family: 'security', polarity: 1, label: 'Evacuation or advisory', terms: ['evacuate', 'evacuation', 'evacuating', 'ordered departure', 'authorized departure', 'orders departure', 'orders the departure', 'non-emergency staff', 'non-emergency personnel', 'embassy staff', 'do not travel', 'leave immediately', 'embassy closure', 'shelter in place', 'airspace closed', 'airspace closure', 'suspend flights', 'notam'] },
  { id: 'nuclear', family: 'security', polarity: 1, label: 'Nuclear', terms: ['nuclear', 'enrichment', 'enriched uranium', 'uranium', 'warhead', 'nuclear test'] },
  { id: 'sanctions', family: 'economic', polarity: 1, label: 'Sanctions', terms: ['sanction', 'sanctions', 'sanctioned', 'embargo', 'export controls', 'asset freeze', 'blocking property', 'designation', 'designates'] },
  { id: 'tariffs', family: 'economic', polarity: 1, label: 'Tariffs and trade', terms: ['tariff', 'tariffs', 'trade deal', 'trade war', 'duties', 'import tax', 'trade agreement'] },
  { id: 'leadership', family: 'leadership', polarity: 1, label: 'Leadership change', terms: ['out as', 'ousted', 'oust', 'removed from power', 'regime change', 'regime', 'coup', 'resign', 'resigns', 'resignation', 'step down', 'steps down', 'successor', 'supreme leader', 'leave office', 'impeach', 'impeachment', 'captured', 'arrested', 'in custody'] },
  { id: 'election', family: 'leadership', polarity: 0, label: 'Election', terms: ['election', 'elections', 'referendum', 'runoff', 'primary', 'ballot', 'wins the presidency', 'prime minister'] },
  { id: 'government', family: 'government', polarity: 0, label: 'Government action', terms: ['executive order', 'proclamation', 'shutdown', 'government shutdown', 'bill', 'legislation', 'signs', 'signed', 'veto', 'ruling', 'court', 'nominee', 'confirm', 'confirmation'] },
  { id: 'economy', family: 'economic', polarity: 0, label: 'Economy', terms: ['inflation', 'cpi', 'recession', 'gdp', 'jobs report', 'unemployment', 'payrolls', 'rate cut', 'rate hike', 'cut rates', 'raise rates', 'fed decision'] },
];
export const FAMILIES = { security: 'Security and conflict', leadership: 'Leadership and elections', economic: 'Sanctions, trade and economy', government: 'Government action' };

// Sensitive contract types: under the DEATH BETS Act (S.4035, signed December 2026) platforms registered
// with the CFTC may not list contracts on war, military operations, terrorism, assassination or death.
// Markets of these types are signal-only for a U.S. owner: DIINE reads them, never proposes trading them.
// Ceasefire contracts resolve on whether hostilities resume, so DIINE treats them the same way.
export const RESTRICTED_THEMES = new Set(['military', 'ceasefire']);
export const RESTRICTED_TERMS = /\b(war|strikes?|struck|airstrikes?|bomb\w*|invad\w*|invasion|military|missiles?|attack\w*|terror\w*|assassinat\w*|killed|dies|death|dead|troops|raid)\b/i;

const ALL = [...COUNTRIES, ...PEOPLE, ...ORGS, ...ASSETS];
export const BY_ID = new Map(ALL.map((e) => [e.id, e]));
const THEME_BY_ID = new Map(THEMES.map((t) => [t.id, t]));
const WEAK = new Set(['deal', 'meeting', 'meet with', 'agreement', 'operation', 'signs', 'signed', 'bill', 'court', 'confirm', 'primary', 'ballot', 'regime', 'designation', 'duties', 'attack', 'attacks', 'tensions', 'escalation', 'escalates']);
export const themeOf = (id) => THEME_BY_ID.get(id) || null;
export const nameOf = (id) => (BY_ID.get(id) ? BY_ID.get(id).name : id);

// One regular expression per term list, longest terms first; cached.
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const reOf = (terms) => new RegExp(`(?:^|[^a-z0-9])(${[...terms].sort((a, b) => b.length - a.length).map(esc).join('|')})(?=$|[^a-z0-9])`, 'g');
const MATCHERS = ALL.map((e) => ({ e, re: reOf(e.terms) }));
const THEME_RE = THEMES.map((t) => ({ t, re: reOf(t.terms) }));

// Normalize: "U.S."/"US"/"USA" (in capitals) to "usa"; lower-case; curly quotes straightened.
export function normalize(text) {
  return ` ${String(text || '')
    .replace(/\bU\.\s?S\.(?:\s?A\.)?/g, ' usa ')
    .replace(/\b(?:US|USA)\b/g, ' usa ')
    .replace(/\bUN\b/g, ' united nations ')
    .replace(/\bEU\b/g, ' eu ')
    .replace(/[’‘]/g, "'").replace(/[“”]/g, '"')
    .toLowerCase()} `;
}

// Entities and themes in a piece of text. Returns ids with counts, the countries they imply, and the
// themes in order of strength.
export function extract(text) {
  const t = normalize(text);
  const hits = new Map();
  for (const { e, re } of MATCHERS) {
    re.lastIndex = 0;
    let n = 0;
    while (re.exec(t)) n++;
    if (n) hits.set(e.id, n);
  }
  // "eu" and "uk" are short: keep them only when something else in the text is geopolitical too.
  for (const short of ['eu', 'GB']) if (hits.has(short) && hits.size === 1) hits.delete(short);
  let themes = [];
  for (const { t: th, re } of THEME_RE) {
    re.lastIndex = 0;
    let n = 0; let strong = 0; let m;
    while ((m = re.exec(t))) { n++; if (!WEAK.has(m[1])) strong++; }
    if (n) themes.push({ id: th.id, n, strong });
  }
  // Some words are weak on their own ("deal", "meeting", "operation", "signs"): a theme found only through
  // them is dropped when any theme is found through a strong word.
  if (themes.some((x) => x.strong)) themes = themes.filter((x) => x.strong);
  themes.sort((a, b) => b.strong - a.strong || b.n - a.n);
  const countries = new Set();
  for (const id of hits.keys()) {
    const e = BY_ID.get(id);
    if (e.type === 'country') countries.add(id);
    else if (e.country) countries.add(e.country);
  }
  return {
    entities: [...hits.keys()], counts: Object.fromEntries(hits), countries: [...countries],
    assets: [...hits.keys()].filter((id) => BY_ID.get(id).type === 'asset'),
    themes: themes.map((x) => x.id), families: [...new Set(themes.map((x) => THEME_BY_ID.get(x.id).family))],
  };
}

// The countries a situation is about: every country except the United States when any other is named
// (most situations involve the U.S.; keying on it would merge unrelated ones).
export function focalOf(countries) {
  const c = [...new Set(countries)].filter(Boolean);
  const other = c.filter((x) => x !== 'US');
  return (other.length ? other : c).sort().slice(0, 3);
}
// When several event types appear, the more specific family wins: security, then leadership, then
// sanctions/trade/economy, then generic government action.
const FAMILY_RANK = ['security', 'leadership', 'economic', 'government'];
export function familyOf(themes) {
  const fams = new Set((themes || []).map((id) => THEME_BY_ID.get(id)).filter(Boolean).map((t) => t.family));
  return FAMILY_RANK.find((f) => fams.has(f)) || null;
}
export const situationKey = (family, focal) => (family && focal && focal.length ? `${family}:${focal.join('+')}` : null);

// Does Yes on this market mean escalation (+1), de-escalation (−1), or neither/unclear (0)?
// "Will the ceasefire hold" → −1; "Will the ceasefire break / collapse" → +1; "US strikes Iran" → +1.
export function polarityOf(title, themes) {
  const t = normalize(title);
  const ids = themes || extract(title).themes;
  if (ids.includes('ceasefire') || ids.includes('diplomacy')) {
    if (/\b(break|breaks|broke|broken|breakdown|collapse|collapses|collapsed|end|ends|ended|violat\w*|fail|fails|failed|stall|stalls|stalled|suspend\w*|walk(?:s|ed)? out|without (?:a )?deal|reject\w*)\b/.test(t)) return 1;
    return -1;
  }
  for (const id of ids) { const th = THEME_BY_ID.get(id); if (th && th.polarity) return th.polarity; }
  return 0;
}
export const restricted = (title, themes) => (themes || []).some((t) => RESTRICTED_THEMES.has(t)) || RESTRICTED_TERMS.test(String(title || ''));

// Indirect implications: economic reasoning, not validated by DIINE. Each rule names the situations it
// applies to, the asset, the direction it would push the asset if the situation escalates, and why.
export const IMPLICATIONS = [
  { family: 'security', when: (focal) => focal.some((c) => BY_ID.get(c) && BY_ID.get(c).oil) || focal.some((c) => ['IL', 'YE', 'OM', 'BH', 'QA'].includes(c)), asset: 'oil', dir: 1, why: 'Conflict involving an oil producer or the Gulf shipping lanes tends to raise crude prices (supply risk premium).' },
  { family: 'security', when: (focal) => focal.some((c) => BY_ID.get(c) && BY_ID.get(c).region === 'Middle East'), asset: 'gold', dir: 1, why: 'Escalation tends to raise demand for gold as a safe haven.' },
  { family: 'security', when: (focal) => focal.includes('RU') || focal.includes('UA'), asset: 'grain', dir: 1, why: 'Escalation around Russia and Ukraine tends to raise grain prices (Black Sea exports).' },
  { family: 'security', when: (focal) => focal.includes('RU') || focal.includes('UA'), asset: 'natgas', dir: 1, why: 'Escalation around Russia tends to raise European gas prices.' },
  { family: 'security', when: () => true, asset: 'equities', dir: -1, why: 'Escalation tends to weigh on stock prices (risk-off), usually briefly.' },
  { family: 'economic', when: (focal) => focal.includes('CN') || focal.includes('MX') || focal.includes('CA'), asset: 'equities', dir: -1, why: 'New tariffs on a major trading partner tend to weigh on U.S. stocks.' },
  { family: 'economic', when: (focal) => focal.some((c) => BY_ID.get(c) && BY_ID.get(c).oil), asset: 'oil', dir: 1, why: 'Sanctions on an oil exporter can tighten supply.' },
  { family: 'leadership', when: (focal) => focal.includes('VE') || focal.includes('IR') || focal.includes('RU'), asset: 'oil', dir: 0, why: 'A change of government in an oil exporter can move crude either way (sanctions relief or disruption).' },
];
export function implicationsFor(family, focal) {
  return IMPLICATIONS.filter((r) => r.family === family && r.when(focal)).map((r) => ({ asset: r.asset, assetName: nameOf(r.asset), dir: r.dir, why: r.why, validated: false }));
}

// Wikipedia articles whose daily views show public attention to a country (checked for the focal countries
// of active situations only).
export const WIKI_ARTICLE = { IR: 'Iran', IL: 'Israel', RU: 'Russia', UA: 'Ukraine', CN: 'China', TW: 'Taiwan', VE: 'Venezuela', CU: 'Cuba', KP: 'North_Korea', LB: 'Lebanon', SY: 'Syria', YE: 'Yemen', IQ: 'Iraq', PS: 'Gaza_Strip', GL: 'Greenland', PA: 'Panama_Canal', MX: 'Mexico', CO: 'Colombia', SA: 'Saudi_Arabia', TR: 'Turkey', PK: 'Pakistan', IN: 'India' };
// GDELT query terms for a country (English coverage).
export const GDELT_TERM = Object.fromEntries(COUNTRIES.map((c) => [c.id, c.id === 'US' ? '"United States"' : c.name.includes(' ') ? `"${c.name}"` : c.name]));
export const FAMILY_QUERY = { security: '(strike OR attack OR military OR ceasefire OR evacuation)', leadership: '(ousted OR resign OR coup OR election OR successor)', economic: '(sanctions OR tariffs OR embargo)', government: '("executive order" OR shutdown OR legislation)' };
