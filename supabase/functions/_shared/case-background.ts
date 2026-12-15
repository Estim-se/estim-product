// Cases, step 10: context per case (flag CASES; decisions in docs/channels/thread-cases-display.md, SQL in
// docs/channels/thread-cases.sql). Pure: no I/O, no Deno, no model call and no channel code, so every channel adapter
// and the app's tests use the same rules. interpret-request uses it under CASES (write-reply is step 4).
//
// A case only sees its own messages. What may follow the customer from their other cases is background facts, read
// from those cases' saved interpretations and the customer card. Code decides what passes, not the model:
//   - only threads.place, the interpretation's place, job/customer address values and its 'info'/'trygg' facts are
//     read; items, quote lines, assumptions, questions and every other field are never read, so job facts (work,
//     quantities, lines, prices, what was ordered) are never borrowed;
//   - a fact sentence passes only when it names the property (housing, a room, a size, a material, an installation such
//     as the panel or the facade) or the customer (contact, who decides, preferences), and is refused when it holds an
//     amount, a work or price word, a moment id or name, a quote line's text, a quote number, or a number that is not
//     a size, a room count or a building year (so "6 spotlights" never passes);
//   - a fact that was itself borrowed ("Hämtat från tidigare ärende …") is never borrowed again.
//
// Every fact has a scope, classified in code: 'kund' (about the customer, wherever the job is) or 'plats' (about the
// property; anything not clearly about the customer is 'plats', the safer one). evaluateBackground decides per case:
//   - 'kund' facts apply. 'plats' facts apply only when this case is at the same place as their source case: this
//     case's own customer words name the same street and number, or say "samma hus", "hemma hos oss" with no other
//     place named, or the customer answers the one group question. Another place
//     named (another address or town, "sommarstugan", "på jobbet", "hos mamma") drops every 'plats' fact of the old
//     place, not even shown. Unknown place: the group waits for ONE question ("Gäller det samma adress som förra
//     gången, Storgatan 1?"), never one question per fact.
//   - Age, from the source case's latest customer message: within FACT_FRESH_DAYS a fact that applies is used without
//     asking ('galler'). An older one ('kontrollera') is used only when it decides the price, and then the AI confirms
//     it with the customer in one short question among the other questions ("Sitter samma elcentral kvar?"); otherwise
//     it is not used. The craftsman gets no marks or warnings for borrowed facts: only an info line naming the facts used.
//   - A contradiction in this case's customer words always drops the fact, silently. The model reports confirmations,
//     contradictions and place answers in borrowed_facts_check; code accepts each only with the customer's verbatim
//     words found in this case.
// Borrowed facts never count as something the customer said in this case: evidenceSource/withoutBorrowedEvidence keep
// them from answering a question or grounding a priced item, and interpret-request never writes one into a field.
//
// An add-on case (kind 'tillagg') also gets its parent quote's line descriptions as read-only background, without the
// lines' quantities, unit prices or amounts, so a reply can say what is already included without adding amounts the AI may use.

export const CASE_BACKGROUND_HEADING = 'BAKGRUND FRÅN TIDIGARE ÄRENDEN (endast fakta, aldrig beställning eller pris)';
export const BORROWED_FACT_PREFIX = 'Hämtat från tidigare ärende: ';
/** A fact the customer confirmed in this case, shown as this case's own. */
export const CONFIRMED_FACT_PREFIX = 'Bekräftat av kunden: ';

/** At most this many earlier cases are read (newest first). */
export const MAX_BACKGROUND_CASES = 5;
/** At most this many facts in all. */
export const MAX_BACKGROUND_FACTS = 10;
/** A fact longer than this is left out (never cut, so a fact is never changed). */
export const MAX_FACT_CHARS = 160;
/** The whole background block, the fact line and the add-on block are bounded too. */
export const MAX_BLOCK_CHARS = 2000;
export const MAX_FACT_LINE_CHARS = 500;
export const MAX_ADDON_LINES = 15;
export const MAX_ADDON_LINE_CHARS = 120;
export const MAX_ADDON_CHARS = 1500;

export type BackgroundKind = 'boende' | 'adress' | 'rum' | 'storlek' | 'material' | 'installation' | 'praktiskt' | 'kund';
const KINDS: readonly BackgroundKind[] = ['boende', 'adress', 'rum', 'storlek', 'material', 'installation', 'praktiskt', 'kund'];
export type BackgroundScope = 'kund' | 'plats';
/**
 * 'galler': applies and is used without asking; 'kontrollera': applies but is older than FACT_FRESH_DAYS (used only
 * when it decides the price, after the customer confirms it); 'samma_plats': a 'plats' fact waiting for the customer to
 * confirm the place; 'motsagd': the customer contradicted it here, kept only so it stays dropped, never shown.
 */
export type BackgroundState = 'galler' | 'kontrollera' | 'samma_plats' | 'motsagd';

/** How long a borrowed fact is used without asking, counted from its source case's latest customer message. */
export const FACT_FRESH_DAYS = 30;

/**
 * One borrowed fact; also the shape saved in threads.interpretation.borrowed_facts (and thread_cases.borrowed_facts).
 */
export interface BackgroundFact {
  /** 'b1', 'b2', … in the order built; the model names a fact by it. */
  id: string;
  kind: BackgroundKind;
  scope: BackgroundScope;
  /** Needed for the job even when it does not decide the price (address, port code, parking, keys, contact, who is home). */
  needed: boolean;
  text: string;
  /** Always 'hämtat': it came from another case or the customer card. */
  source: 'hämtat';
  /** 'kundkort' for the customer card, else 'arende' with the source case. */
  origin: 'arende' | 'kundkort';
  /** The source case (null for the card) and its latest quote number. */
  thread_id: string | null;
  quote_nr: string | null;
  /** The source case's address (its job address, else the customer address it saved; the card's own address). */
  source_address: string | null;
  /** The source case's place (threads.place or its interpretation's place; the card's place). */
  source_place: string | null;
  /** The place group: street and number of source_address, else 'plats:' + source_place, else the source case. */
  place_key: string;
  /** The source case's latest customer message (ISO); null when unknown (then it counts as old). */
  source_date: string | null;
  state: BackgroundState;
  /** 'kund' when the customer confirmed or contradicted it in this case; null for a rule decision. */
  confirmed_by: 'kund' | null;
  /** The customer's words in this case that confirmed or contradicted it. */
  evidence: string | null;
}

/** One of the customer's other cases, as the wiring reads it (threads row plus its latest quote number). */
export interface PriorCase {
  threadId: string;
  quoteNr?: string | null;
  /** threads.place */
  place?: string | null;
  /** threads.interpretation, read defensively. */
  interpretation?: unknown;
  /** threads.last_message_at; newest cases are read first. */
  lastActivity?: string | null;
  /** The case's latest customer message (ISO): the age of its facts. */
  lastCustomerAt?: string | null;
}

/** The customer card (customers row). */
export interface CustomerCard {
  address?: string | null;
  place?: string | null;
}

export interface BackgroundInput {
  /** The case being answered; never its own source. */
  currentThreadId: string;
  cases: readonly PriorCase[];
  customer?: CustomerCard | null;
}

const KIND_LABEL: Record<BackgroundKind, string> = {
  boende: 'Boende', adress: 'Adress', rum: 'Rum', storlek: 'Storlek', material: 'Material', installation: 'Installation', praktiskt: 'Praktiskt', kund: 'Kunden',
};

const norm = (s: string) => s.toLocaleLowerCase('sv').replace(/\s+/g, ' ').trim();
const str = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// Amounts and prices in any form: "12 000 kr", "650 kronor", "1 200:-", "SEK 500", "25 %".
const AMOUNT = /\d[\d \u00a0\u202f.,]*\s*(?:kr\b|kronor|sek\b|:-|%|procent)|\bsek\s*\d|\bkr\b|kronor/i;

// Word matching that understands å, ä and ö (\b does not): a stem takes any ending, an exact word only an inflection,
// a fixed word none (a verb like "vill" would otherwise match "villa").
const LEFT = '(?<![\\p{L}\\d])';
const RIGHT = '(?![\\p{L}\\d])';
function words(stems: readonly string[], exact: readonly string[] = [], fixed: readonly string[] = []): RegExp {
  const parts = [...stems.map((w) => `${w}\\p{L}*`), ...exact.map((w) => `${w}(?:en|et|n|t|a|na|er|ar|arna|erna|or)?`), ...fixed];
  return new RegExp(`${LEFT}(?:${parts.join('|')})${RIGHT}`, 'iu');
}

// Words that make a sentence about work, ordering or price rather than a fact about the home or the customer.
const WORK_OR_PRICE = words(
  ['offert', 'pris', 'kostna', 'moms', 'avdrag', 'timpris', 'timm', 'beställ', 'byt', 'install', 'monter',
    'flytt', 'lägg', 'renover', 'åtgärd', 'arbet', 'jobb', 'moment', 'uppdrag', 'budget', 'betal', 'faktur', 'tillval',
    'rabatt', 'rot', 'drag', 'offerer'],
  ['tim', 'st', 'styck', 'antal', 'rut'],
  ['kostar', 'dra', 'drar', 'kr'],
);
// Wishes: a property sentence with one is about the job ("vill ha ett nytt kök"); a customer preference may have one.
const WANT = words(['önska', 'behöv'], [], ['vill', 'ska', 'skall', 'bör']);
const ORDER_OR_PRICE = { test: (t: string) => WORK_OR_PRICE.test(t) || WANT.test(t) };
// About the customer, wherever the job is: how they want contact, who decides, preferences, who is home.
const CUSTOMER_WORDS = words(
  ['kontakt', 'sms', 'mejl', 'mail', 'e-post', 'epost', 'telefon', 'föredr', 'förmiddag', 'eftermiddag', 'kvällstid', 'vardag',
    'helger', 'beslut', 'bestämm', 'nåbar', 'engelsk', 'tolk', 'allergi', 'hemma'],
  ['ring', 'helst', 'nås', 'hund', 'katt'],
);
// Practical facts about getting to and into the place: needed for the job, numbers allowed (a port code, a floor).
const PRACTICAL = words(['portkod', 'porten', 'kodlås', 'parker', 'nyckel', 'nycklar', 'tillträde', 'hiss', 'trapphus', 'grind', 'infart', 'uppfart', 'nyckelbox'], ['port']);
// Customer facts the job needs: who to contact, how, who is home.
const NEEDED_CUSTOMER = words(['kontaktperson', 'telefon', 'hemma', 'nåbar', 'mobil'], ['ring', 'nås']);

/** Whether a fact is needed for the job even when it does not decide the price. */
export function neededForJob(kind: BackgroundKind, text: string): boolean {
  return kind === 'adress' || kind === 'praktiskt' || (kind === 'kund' && NEEDED_CUSTOMER.test(text));
}
// A quote number written as "#1002".
const QUOTE_REF = /#\s*\d+/;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const BORROWED = /^hämtat(?![\p{L}])/iu;

const SIZE_UNIT = '(?:kvm|kvadratmeter|kvadrat|m²|m2|m|meter|cm|mm|rum|rok|r\\.o\\.k|badrum|sovrum|kök|toaletter|toalett|wc|våningar|våning|plan)';
// Every number in a fact must be a size, a room count or a building year; anything else may be a work quantity.
const ALLOWED_NUMBER = new RegExp(`^\\d+(?:[.,]\\d+)?\\s*${SIZE_UNIT}${RIGHT}`, 'iu');
const YEAR = /^(?:18|19|20)\d\d(?!\d)/;
const BUILDING = words(['bygg'], ['år']);

const KIND_WORDS: [BackgroundKind, RegExp][] = [
  ['installation', words(
    ['elcentral', 'proppskåp', 'gruppcentral', 'mätarskåp', 'säkring', 'jordfelsbrytar', 'fasad', 'takpann', 'yttertak', 'värmepump',
      'ventilation', 'frånluft', 'fjärrvärm', 'bergvärm', 'elpanna', 'varmvattenberedar', 'stambyt', 'avlopp', 'dränering'],
    [],
  )],
  ['storlek', new RegExp(`\\d+(?:[.,]\\d+)?\\s*${SIZE_UNIT}${RIGHT}|${LEFT}(?:takhöjd|kvadrat)`, 'iu')],
  ['material', words(
    ['kakel', 'klinker', 'parkett', 'laminat', 'betong', 'gips', 'tegel', 'koppar', 'aluminium', 'marmor', 'natursten', 'vinyl',
      'linoleum', 'plastmatt', 'tapet', 'eternit', 'lättbetong', 'våtrumsmatt', 'gjutjärn', 'trägolv', 'ekparkett', 'furu', 'panel'],
    ['trä', 'ek', 'sten', 'puts', 'plast', 'stål', 'regel', 'reglar'],
  )],
  ['rum', words(
    ['kök', 'badrum', 'sovrum', 'vardagsrum', 'tvättstug', 'toalett', 'garage', 'altan', 'balkong', 'kontor', 'matsal',
      'groventré', 'entré', 'källar', 'bastu'],
    ['vind', 'hall', 'wc', 'rum'],
  )],
  ['boende', words(
    ['lägenhet', 'bostadsrätt', 'villa', 'radhus', 'parhus', 'kedjehus', 'fritidshus', 'sommarstug', 'hyresrätt', 'förening',
      'byggd', 'byggt', 'byggår', 'våning'],
    ['brf', 'hus'],
  )],
];

/** True when every number in the text is a size, a room count or (with a building word) a year. */
function numbersAreSizes(text: string): boolean {
  const building = BUILDING.test(text);
  const re = /\d+(?:[.,]\d+)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const rest = text.slice(m.index);
    if (ALLOWED_NUMBER.test(rest)) continue;
    if (building && YEAR.test(rest)) continue;
    return false;
  }
  return true;
}

/** The terms of a case that must never reach the background: its moment ids and names and its quote lines' texts. */
function forbiddenTerms(interp: Record<string, unknown> | null): string[] {
  if (!interp) return [];
  const terms: string[] = [];
  for (const it of list(interp['items'])) {
    const r = rec(it);
    if (!r) continue;
    for (const k of ['moment_id', 'moment_name']) { const v = norm(str(r[k])); if (v.length >= 3) terms.push(v); }
  }
  for (const key of ['quote_ai_lines', 'lines']) {
    for (const l of list(interp[key])) {
      const r = rec(l);
      const v = r ? norm(str(r['t'])) : '';
      if (v.length >= 3) terms.push(v);
    }
  }
  return terms;
}

/** The kind of a fact sentence, or null when it must not be borrowed. */
export function factKind(sentence: string, forbidden: readonly string[] = []): BackgroundKind | null {
  const text = sentence.trim();
  if (!text || text.length > MAX_FACT_CHARS) return null;
  if (BORROWED.test(text)) return null;
  if (AMOUNT.test(text) || WORK_OR_PRICE.test(text) || QUOTE_REF.test(text) || UUID.test(text)) return null;
  const n = norm(text);
  if (forbidden.some((t) => n.includes(t))) return null;
  const want = WANT.test(text);
  if (!want && PRACTICAL.test(text)) return 'praktiskt';
  if (!numbersAreSizes(text)) return null;
  if (!want) for (const [kind, re] of KIND_WORDS) if (re.test(text)) return kind;
  return CUSTOMER_WORDS.test(text) ? 'kund' : null;
}

/**
 * A place or address value: refused when it carries an amount, a quote number, an id or a forbidden term; a place also
 * when it holds an order or price word (an address is not checked for words, a street name may contain one).
 */
function cleanValue(value: unknown, forbidden: readonly string[], isPlace: boolean): string | null {
  const v = str(value);
  if (!v || v.length > MAX_FACT_CHARS) return null;
  if (AMOUNT.test(v) || QUOTE_REF.test(v) || UUID.test(v) || BORROWED.test(v) || (isPlace && ORDER_OR_PRICE.test(v))) return null;
  const n = norm(v);
  return forbidden.some((t) => n.includes(t)) ? null : v;
}

const addressOf = (v: unknown): unknown => (typeof v === 'string' ? v : rec(v)?.['value']);

const safeNr = (nr: unknown): string | null => {
  const v = str(nr);
  return /^[\p{L}\d-]{1,20}$/u.test(v) ? v : null;
};

const HINT = { source: 'hämtat' as const, state: 'galler' as const, confirmed_by: null, evidence: null };
const scopeOf = (kind: BackgroundKind): BackgroundScope => (kind === 'kund' ? 'kund' : 'plats');

/** Facts from one earlier case, in the order housing, address, other facts. */
function caseFacts(c: PriorCase): BackgroundFact[] {
  const interp = rec(c.interpretation);
  const forbidden = forbiddenTerms(interp);
  const source = cleanValue(addressOf(interp?.['job_address']), forbidden, false) ?? cleanValue(addressOf(interp?.['customer_address']), forbidden, false);
  const place = cleanValue(interp?.['place'], forbidden, true) ?? cleanValue(c.place, forbidden, true);
  const from = { ...HINT, origin: 'arende' as const, thread_id: c.threadId, quote_nr: safeNr(c.quoteNr), source_address: source, source_place: place,
    place_key: placeKey(source, place) ?? `arende:${c.threadId}`, source_date: isoDate(c.lastCustomerAt) };
  const out: BackgroundFact[] = [];
  for (const place of [interp?.['place'], c.place]) {
    const v = cleanValue(place, forbidden, true);
    if (v) out.push({ id: '', kind: 'boende', scope: 'plats', needed: false, text: v, ...from });
  }
  for (const key of ['job_address', 'customer_address']) {
    const v = cleanValue(addressOf(interp?.[key]), forbidden, false);
    if (v) out.push({ id: '', kind: 'adress', scope: 'plats', needed: true, text: v, ...from });
  }
  for (const f of list(interp?.['facts'])) {
    // Saved facts are [kind, text] pairs on the thread or { kind, text } in the interpretation.
    const pair = Array.isArray(f) ? { kind: f[0], text: f[1] } : rec(f);
    if (!pair || (pair['kind'] !== 'info' && pair['kind'] !== 'trygg')) continue;
    for (const sentence of str(pair['text']).split(/(?<=[.!?;])\s+|\n+/)) {
      const s = sentence.replace(/[.!?;]+$/, '').trim();
      const kind = factKind(s, forbidden);
      if (kind) out.push({ id: '', kind, scope: scopeOf(kind), needed: neededForJob(kind, s), text: s, ...from });
    }
  }
  return out;
}

/** Background facts from the customer's other cases and the customer card; bounded, deduplicated, all 'hämtat'. */
export function buildCaseBackground(input: BackgroundInput): BackgroundFact[] {
  const out: BackgroundFact[] = [];
  const seen = new Set<string>();
  const add = (f: BackgroundFact) => {
    const key = norm(f.text);
    if (seen.has(key) || out.length >= MAX_BACKGROUND_FACTS) return;
    seen.add(key);
    out.push({ ...f, id: `b${out.length + 1}` });
  };
  const card = input.customer ?? null;
  const cardAddress = cleanValue(card?.address, [], false);
  const cardPlace = cleanValue(card?.place, [], true);
  const fromCard = { ...HINT, origin: 'kundkort' as const, thread_id: null, quote_nr: null, source_address: cardAddress, source_place: cardPlace,
    place_key: placeKey(cardAddress, cardPlace) ?? 'kundkort', source_date: null };
  if (cardAddress) add({ id: '', kind: 'adress', scope: 'plats', needed: true, text: cardAddress, ...fromCard });
  if (cardPlace) add({ id: '', kind: 'boende', scope: 'plats', needed: false, text: cardPlace, ...fromCard });
  const others = input.cases
    .filter((c) => c && typeof c.threadId === 'string' && c.threadId && c.threadId !== input.currentThreadId)
    .slice()
    .sort((a, b) => (b.lastActivity ?? '').localeCompare(a.lastActivity ?? ''))
    .slice(0, MAX_BACKGROUND_CASES);
  for (const c of others) for (const f of caseFacts(c)) add(f);
  return out;
}

const sourceLabel = (f: BackgroundFact) =>
  f.origin === 'kundkort' ? 'kundkortet' : f.quote_nr ? `offert #${f.quote_nr}` : 'tidigare ärende';

/** An ISO time, or null. */
function isoDate(v: unknown): string | null {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

// Where a fact belongs --------------------------------------------------------------------------------------------

// A street with a number: "Storgatan 12", "Lilla Vägen 3B". The street is the words before the number.
const STREET_NUMBER = /([\p{L}][\p{L}.'-]*(?:\s+[\p{L}][\p{L}.'-]*){0,3})\s+(\d{1,4})\s*([a-zA-Z])?(?![\p{L}\d])/u;
// In free text only a street word makes a street-and-number an address ("byta 4 uttag" is not one).
const STREET_IN_TEXT = new RegExp(`${LEFT}([\\p{L}][\\p{L}'-]*(?:gata|gatan|väg|vägen|gränd|gränden|stig|stigen|backe|backen|torg|torget|`
  + `allé|allén|leden|slingan|platsen|plan|stråket|liden|höjden|ringen|kroken|svängen|udden))\\s+(\\d{1,4})\\s*([a-zA-Z])?${RIGHT}`, 'giu');
const key = (street: string, nr: string, letter: string | undefined) => `${norm(street)} ${nr}${(letter ?? '').toLowerCase()}`;

/** Street and number of an address, lower case and single-spaced ("storgatan 12b"), or null when it has none. */
export function addressKey(value: unknown): string | null {
  const m = STREET_NUMBER.exec(str(value).split(',')[0] ?? '');
  return m ? key(m[1]!, m[2]!, m[3]) : null;
}

// A two-word street written with a capital: "Lilla Vägen 3", "Gamla Torget 2".
const STREET_TWO_WORDS = new RegExp(`${LEFT}([A-ZÅÄÖ][\\p{L}'-]+\\s+(?:[Gg]atan|[Vv]ägen|[Gg]ränd|[Ss]tigen|[Bb]acken|[Tt]orget|[Aa]llén|[Ll]eden|[Pp]latsen))`
  + `\\s+(\\d{1,4})\\s*([a-zA-Z])?${RIGHT}`, 'gu');

/** The streets with a number that the customer names in a text ("Storgatan 12"), as addressKey writes them. */
export function addressesInText(text: string): string[] {
  const t = str(text);
  const found = [...t.matchAll(STREET_TWO_WORDS), ...t.matchAll(STREET_IN_TEXT)]
    .map((m) => ({ at: m.index ?? 0, end: (m.index ?? 0) + m[0].length, key: key(m[1]!, m[2]!, m[3]) }))
    .sort((a, b) => a.at - b.at || b.end - a.end);
  // A two-word match covers the compound one inside it.
  return found.filter((f, i) => !found.slice(0, i).some((g) => g.at <= f.at && g.end >= f.end)).map((f) => f.key);
}

/** Two street keys name the same address; a key found in free text may lack the first words ("vägen 3" in "lilla vägen 3"). */
export function sameStreet(a: string | null, b: string | null): boolean {
  return !!a && !!b && (a === b || a.endsWith(` ${b}`) || b.endsWith(` ${a}`));
}

// Another property than the one the source case is about: a holiday home, work, a relative's home, another address.
const OTHER_PROPERTY = words(
  ['sommarstug', 'fritidshus', 'stugan', 'landställ', 'torpet', 'kolonilott', 'föräldrahem', 'uthyrningsl', 'nyköpt', 'nyinköpt'],
  [],
  ['på jobbet', 'på kontoret', 'på arbetet', 'i lokalen', 'på landet', 'i stugan', 'hos mamma', 'hos pappa', 'hos mor', 'hos far',
    'hos min mamma', 'hos min pappa', 'hos mina föräldrar', 'hos föräldrarna', 'hos svärföräldrarna', 'hos min mor', 'hos min far',
    'hos min dotter', 'hos min son', 'hos min syster', 'hos min bror', 'hos farmor', 'hos mormor', 'hos farfar', 'hos morfar',
    'mammas hus', 'pappas hus', 'mammas lägenhet', 'pappas lägenhet', 'en annan adress', 'annan adress', 'ett annat hus',
    'det andra huset', 'vårt andra hus', 'min andra lägenhet', 'en annan fastighet', 'ny adress', 'nya adressen', 'nya huset', 'nya lägenheten'],
);
// A town or district the customer names: "i Täby", "på Södermalm", "ute i Värmdö" (a capital letter after i/på).
const PLACE_NAME = /(?<![\p{L}\d])(?:[iI]|[pP]å|[uU]te i|[uU]te på|[uU]ppe i|[nN]ere i)\s+([A-ZÅÄÖ][\p{L}-]{2,})/gu;

/** Towns or districts named in the text, lower case. */
export function placesInText(text: string): string[] {
  return [...str(text).matchAll(PLACE_NAME)].map((m) => norm(m[1]!));
}

/** The place group of a source: street and number of its address, else its place words; null when it has neither. */
export function placeKey(address: string | null | undefined, place: string | null | undefined): string | null {
  const a = addressKey(address);
  if (a) return a;
  const p = norm(str(place));
  return p ? `plats:${p}` : null;
}

// The customer says this case is at the same place as before.
const SAME_PLACE = words([], [], ['samma hus', 'samma huset', 'samma adress', 'samma adressen', 'samma ställe', 'samma plats', 'samma bostad',
  'samma lägenhet', 'samma lägenheten', 'samma villa', 'samma villan', 'hemma hos oss', 'hemma hos mig', 'här hemma', 'hos oss hemma']);

export type PlaceState = 'samma' | 'annan';
/** A decision about one place group, saved in threads.interpretation.borrowed_place under its place_key. */
export interface PlaceDecision { state: PlaceState; by: 'kod' | 'kund'; evidence: string | null }

/** Reads saved place decisions defensively. */
export function readPlaceDecisions(value: unknown): Record<string, PlaceDecision> {
  const out: Record<string, PlaceDecision> = {};
  const r = rec(value);
  if (!r) return out;
  for (const [k, v] of Object.entries(r)) {
    const d = rec(v);
    if (!d || (d['state'] !== 'samma' && d['state'] !== 'annan') || (d['by'] !== 'kod' && d['by'] !== 'kund')) continue;
    out[k.slice(0, 200)] = { state: d['state'], by: d['by'] as PlaceDecision['by'], evidence: typeof d['evidence'] === 'string' ? d['evidence'].slice(0, MAX_FACT_CHARS) : null };
  }
  return out;
}

// What the customer says about a fact or a place in this case -------------------------------------------------------

export const BORROWED_CHECK_FIELD = 'borrowed_facts_check';

/** A fact (b1 …) confirmed or contradicted, or a place group (p1 …) said to be the same or another. */
export interface BorrowedCheck { id: string; status: 'bekraftad' | 'motsagd' | 'samma' | 'annan'; evidence: string }

/** Adds borrowed_facts_check to the interpretation tool (only while there is a background block); nothing else changes. */
export function withBorrowedCheck<T extends { input_schema: Record<string, unknown> }>(tool: T): T {
  const properties = (tool.input_schema['properties'] ?? {}) as Record<string, unknown>;
  return {
    ...tool,
    input_schema: {
      ...tool.input_schema,
      properties: {
        ...properties,
        [BORROWED_CHECK_FIELD]: {
          type: 'array',
          description: 'Det kunden i det här ärendet säger om BAKGRUND FRÅN TIDIGARE ÄRENDEN: en uppgift (b1 …) bekraftad eller motsagd, '
            + 'en plats (p1 …) samma eller annan. Tom lista annars.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              status: { type: 'string', enum: ['bekraftad', 'motsagd', 'samma', 'annan'] },
              evidence: { type: 'string', description: 'Ordagrant utdrag ur kundens meddelande i det här ärendet' },
            },
            required: ['id', 'status', 'evidence'],
          },
        },
      },
    },
  };
}

/** Reads the model's borrowed_facts_check defensively: b-ids take bekraftad/motsagd, p-ids samma/annan. */
export function parseBorrowedCheck(raw: unknown): BorrowedCheck[] {
  return list(raw).flatMap((a) => {
    const r = rec(a);
    if (!r || typeof r['id'] !== 'string' || typeof r['evidence'] !== 'string') return [];
    const fact = /^b\d{1,3}$/.test(r['id']), place = /^p\d{1,3}$/.test(r['id']);
    const ok = (fact && (r['status'] === 'bekraftad' || r['status'] === 'motsagd')) || (place && (r['status'] === 'samma' || r['status'] === 'annan'));
    return ok ? [{ id: r['id'], status: r['status'] as BorrowedCheck['status'], evidence: r['evidence'] }] : [];
  }).slice(0, 2 * MAX_BACKGROUND_FACTS);
}

// Deciding per case -------------------------------------------------------------------------------------------------

export interface CaseBackgroundInput {
  /** Now (ISO), for the age of a fact. */
  now: string;
  /** This case's own address from its saved interpretation (job address, else customer address), if any. */
  caseAddress?: string | null;
  /** This case's own customer words (the case's view of its customer messages). */
  customerTexts: readonly string[];
  /** Saved place decisions (threads.interpretation.borrowed_place): a customer's holds while its words are in this case. */
  places?: Record<string, PlaceDecision>;
  /** Saved facts (threads.interpretation.borrowed_facts): a customer's confirmation or contradiction holds while its words are here. */
  saved?: readonly BackgroundFact[];
  /** The model's answers of this run (parseBorrowedCheck). */
  checks?: readonly BorrowedCheck[];
}

/** One place group waiting for its one question. */
export interface PlaceGroup { id: string; key: string; label: string | null }

export interface CaseBackground {
  /** Every fact that still concerns this case, with its state; facts of another place are left out. */
  facts: BackgroundFact[];
  /** The decided place groups, to save in threads.interpretation.borrowed_place. */
  places: Record<string, PlaceDecision>;
  /** The groups whose place is not known yet ('samma_plats' facts), with the id the model answers with. */
  open: PlaceGroup[];
}

/** The states shown to the model and the craftsman. */
export const shown = (facts: readonly BackgroundFact[]) => facts.filter((f) => f.state === 'galler' || f.state === 'kontrollera' || f.state === 'samma_plats');

/** Applies the place, age and confirmation rules of the file comment to the facts built for this case. */
export function evaluateBackground(facts: readonly BackgroundFact[], input: CaseBackgroundInput): CaseBackground {
  const texts = input.customerTexts.map(str).filter(Boolean);
  const said = (quote: unknown) => { const q = norm(str(quote)); return q.length >= 2 && texts.some((t) => norm(t).includes(q)); };
  const now = Date.parse(input.now);
  const checks = input.checks ?? [];

  // The place groups, in the order of the facts; the model names them p1, p2, ….
  const keys: string[] = [];
  for (const f of facts) if (f.scope === 'plats' && !keys.includes(f.place_key)) keys.push(f.place_key);
  const ids = new Map(keys.map((k, i) => [k, `p${i + 1}`]));
  const sample = (k: string) => facts.find((f) => f.place_key === k)!;

  // This case's own words about where the job is.
  const otherProperty = texts.map((t) => OTHER_PROPERTY.exec(t)?.[0]).find(Boolean) ?? null;
  const streets = [...new Set([addressKey(input.caseAddress), ...texts.flatMap(addressesInText)].filter((k): k is string => !!k))];
  const towns = [...new Set(texts.flatMap(placesInText))].filter((p) => !streets.some((s) => s.split(' ').includes(p)));
  const samePlace = texts.map((t) => SAME_PLACE.exec(t)?.[0]).find(Boolean) ?? null;

  const places: Record<string, PlaceDecision> = {};
  for (const k of keys) {
    const f = sample(k);
    const source = norm(`${f.source_address ?? ''} ${f.source_place ?? ''}`);
    let code: PlaceDecision | null = null;
    if (otherProperty) code = { state: 'annan', by: 'kod', evidence: otherProperty };
    else if (streets.length) code = { state: streets.every((s) => sameStreet(s, addressKey(f.source_address))) ? 'samma' : 'annan', by: 'kod', evidence: null };
    else if (towns.length && !towns.every((t) => source.includes(t))) code = { state: 'annan', by: 'kod', evidence: null };
    else if (samePlace && !towns.length && keys.length === 1) code = { state: 'samma', by: 'kod', evidence: samePlace };
    const saved = input.places?.[k];
    const check = checks.find((c) => c.id === ids.get(k) && (c.status === 'samma' || c.status === 'annan') && said(c.evidence));
    const customer: PlaceDecision | null = check ? { state: check.status as PlaceState, by: 'kund', evidence: check.evidence.trim().slice(0, MAX_FACT_CHARS) }
      : saved?.by === 'kund' && said(saved.evidence) ? saved : null;
    // Another place named anywhere wins over "the same".
    const decision = [code, customer].find((d) => d?.state === 'annan') ?? customer ?? code;
    if (decision) places[k] = decision;
  }

  const out: BackgroundFact[] = [];
  for (const f of facts) {
    if (f.scope === 'plats' && places[f.place_key]?.state === 'annan') continue;
    const before = input.saved?.find((s) => s.thread_id === f.thread_id && norm(s.text) === norm(f.text));
    const check = checks.find((c) => c.id === f.id && (c.status === 'bekraftad' || c.status === 'motsagd') && said(c.evidence) && !norm(f.text).includes(norm(c.evidence)));
    const fresh = f.source_date !== null && Number.isFinite(now) && now - Date.parse(f.source_date) <= FACT_FRESH_DAYS * 86_400_000;
    const base = { ...f, confirmed_by: null, evidence: null };
    if (check?.status === 'motsagd' || (before?.state === 'motsagd' && said(before.evidence))) {
      out.push({ ...base, state: 'motsagd', evidence: check?.evidence.trim().slice(0, MAX_FACT_CHARS) ?? before!.evidence });
    } else if (check?.status === 'bekraftad' || (before?.state === 'galler' && before.confirmed_by === 'kund' && said(before.evidence))) {
      out.push({ ...base, state: 'galler', confirmed_by: 'kund', evidence: check?.evidence.trim().slice(0, MAX_FACT_CHARS) ?? before!.evidence });
    } else if (f.scope === 'plats' && places[f.place_key]?.state !== 'samma') {
      out.push({ ...base, state: 'samma_plats' });
    } else {
      out.push({ ...base, state: fresh ? 'galler' : 'kontrollera' });
    }
  }
  const open = keys.filter((k) => out.some((f) => f.place_key === k && f.state === 'samma_plats'))
    .map((k) => ({ id: ids.get(k)!, key: k, label: sample(k).source_address ?? sample(k).source_place }));
  return { facts: out, places, open };
}

// Showing it --------------------------------------------------------------------------------------------------------

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : 'okänt datum');

/** The prompt block for interpret-request and write-reply; empty when nothing is shown. */
export function caseBackgroundBlock(bg: CaseBackground): string {
  const facts = shown(bg.facts);
  if (!facts.length) return '';
  const head = [
    CASE_BACKGROUND_HEADING,
    'Uppgifter från kundens andra ärenden. Använd dem aldrig för moment, antal, katalogval, pris eller fält som adress. '
      + 'Motsäger kunden en uppgift i det här ärendet gäller kundens ord.',
  ].join('\n');
  const line = (f: BackgroundFact) => `\n- ${f.id} [hämtat, ${sourceLabel(f)}, ${day(f.source_date)}] ${KIND_LABEL[f.kind]}: ${f.text}`;
  const sections: [string, BackgroundFact[]][] = [
    ['GÄLLER (nyligen, samma plats eller om kunden): använd utan att fråga.', facts.filter((f) => f.state === 'galler')],
    [`ÄLDRE ÄN ${FACT_FRESH_DAYS} DAGAR, BEHÖVS FÖR JOBBET: kan ha ändrats. Bekräfta dem med kunden i EN kort sammanfattande fråga i samma svar som de `
      + 'andra frågorna (follow_up_questions), till exempel "Gäller det fortfarande Storgatan 1, och samma portkod som sist?", aldrig som en egen frågerunda.',
      facts.filter((f) => f.state === 'kontrollera' && f.needed)],
    [`ÄLDRE ÄN ${FACT_FRESH_DAYS} DAGAR: kan ha ändrats. Avgör uppgiften priset: bekräfta den med kunden i en kort fråga bland de andra frågorna (follow_up_questions), `
      + 'till exempel "Sitter samma elcentral kvar?". Avgör den inte priset: använd den inte alls.',
      facts.filter((f) => f.state === 'kontrollera' && !f.needed)],
    ...bg.open.map((g): [string, BackgroundFact[]] => [
      `SAMMA PLATS? ${g.id}${g.label ? ` (${g.label})` : ''}: gäller bara om jobbet är på samma plats. Avgör någon av uppgifterna priset: ställ EN fråga till kunden för hela gruppen (follow_up_questions), `
        + `${g.label && addressKey(g.label) ? `"Gäller det samma adress som förra gången, ${g.label.split(',')[0]}?"` : '"Gäller det samma hus som förra gången?"'}, aldrig en fråga per uppgift.`,
      facts.filter((f) => f.state === 'samma_plats' && f.place_key === g.key)]),
  ];
  let block = head;
  for (const [title, list] of sections) {
    if (!list.length) continue;
    let part = `\n${title}`;
    for (const f of list) part += line(f);
    if (block.length + part.length > MAX_BLOCK_CHARS) break;
    block += part;
  }
  if (block === head) return '';
  return `${block}\nAnge i ${BORROWED_CHECK_FIELD} med kundens ordagranna ord: varje uppgift (b1 …) som kunden bekräftar (bekraftad) eller motsäger (motsagd), `
    + 'och varje plats (p1 …) som kunden säger är samma (samma) eller en annan (annan).';
}

/**
 * The craftsman's info line for the facts the AI uses without asking: ['info', 'Hämtat från tidigare ärende: …'], or
 * null. No marks and no warnings: what is old or at an unknown place is confirmed with the customer, not the craftsman.
 */
export function borrowedFactLine(bg: CaseBackground): ['info', string] | null {
  const facts = bg.facts.filter((f) => f.state === 'galler' && f.confirmed_by !== 'kund');
  if (!facts.length) return null;
  let text = BORROWED_FACT_PREFIX.trimEnd();
  let first = true;
  for (const f of facts) {
    const part = `${first ? ' ' : '; '}${f.text} (${sourceLabel(f)})`;
    if (text.length + part.length > MAX_FACT_LINE_CHARS) break;
    text += part;
    first = false;
  }
  return first ? null : ['info', text];
}

/** The facts the customer confirmed in this case, as this case's own fact lines. */
export function confirmedFactLines(bg: CaseBackground): ['info', string][] {
  return bg.facts.filter((f) => f.state === 'galler' && f.confirmed_by === 'kund').map((f) => ['info', `${CONFIRMED_FACT_PREFIX}${f.text}`]);
}

/** The value to save (threads.interpretation.borrowed_facts, thread_cases.borrowed_facts): a JSON array. */
export function borrowedFactsValue(facts: readonly BackgroundFact[]): BackgroundFact[] {
  return facts.slice(0, MAX_BACKGROUND_FACTS).map((f) => ({
    id: f.id, kind: f.kind, scope: f.scope, needed: f.needed, text: f.text, source: 'hämtat', origin: f.origin, thread_id: f.thread_id, quote_nr: f.quote_nr,
    source_address: f.source_address, source_place: f.source_place, place_key: f.place_key, source_date: f.source_date,
    state: f.state, confirmed_by: f.confirmed_by, evidence: f.evidence,
  }));
}

/** Reads a saved borrowed_facts value defensively: anything malformed is dropped. */
export function readBorrowedFacts(value: unknown): BackgroundFact[] {
  const states: BackgroundState[] = ['galler', 'kontrollera', 'samma_plats', 'motsagd'];
  const out: BackgroundFact[] = [];
  for (const v of list(value)) {
    const r = rec(v);
    if (!r || !KINDS.includes(r['kind'] as BackgroundKind)) continue;
    const text = str(r['text']);
    if (!text || text.length > MAX_FACT_CHARS) continue;
    const kind = r['kind'] as BackgroundKind;
    const by: BackgroundFact['confirmed_by'] = r['confirmed_by'] === 'kund' ? 'kund' : null;
    const evidence = typeof r['evidence'] === 'string' && r['evidence'].trim() ? r['evidence'].slice(0, MAX_FACT_CHARS) : null;
    let state: BackgroundState = states.includes(r['state'] as BackgroundState) ? r['state'] as BackgroundState : 'kontrollera';
    // A customer's decision needs their words.
    if ((by === 'kund' && !evidence) || (state === 'motsagd' && !evidence)) state = 'kontrollera';
    const address = cleanValue(r['source_address'], [], false), place = cleanValue(r['source_place'], [], true);
    out.push({
      id: typeof r['id'] === 'string' && /^b\d{1,3}$/.test(r['id']) ? r['id'] : `b${out.length + 1}`,
      kind, scope: scopeOf(kind), needed: neededForJob(kind, text), text, source: 'hämtat', origin: r['origin'] === 'kundkort' ? 'kundkort' : 'arende',
      thread_id: typeof r['thread_id'] === 'string' ? r['thread_id'] : null, quote_nr: safeNr(r['quote_nr']),
      source_address: address, source_place: place,
      place_key: typeof r['place_key'] === 'string' && r['place_key'] ? r['place_key'].slice(0, 200) : placeKey(address, place) ?? 'okand',
      source_date: isoDate(r['source_date']), state, confirmed_by: state === 'kontrollera' ? null : by, evidence: state === 'kontrollera' ? null : evidence,
    });
    if (out.length >= MAX_BACKGROUND_FACTS) break;
  }
  return out;
}

export type CaseMessage = { from: string; text: string };

/**
 * Where a piece of evidence comes from: 'sagt' when the customer wrote it in this case, 'hämtat' when it is only in
 * the borrowed facts, 'okänt' otherwise. Only 'sagt' may answer a question or ground a priced item.
 */
export function evidenceSource(evidence: unknown, facts: readonly BackgroundFact[], messages: readonly CaseMessage[]): 'sagt' | 'hämtat' | 'okänt' {
  const quote = norm(str(evidence));
  if (quote.length < 2) return 'okänt';
  if (messages.some((m) => m && m.from === 'kund' && norm(str(m.text)).includes(quote))) return 'sagt';
  return facts.some((f) => { const t = norm(f.text); return t.includes(quote) || quote.includes(t); }) ? 'hämtat' : 'okänt';
}

/**
 * Keeps only the entries (question answers, items) whose evidence the customer wrote in this case, so a borrowed fact
 * never satisfies a price-deciding question or grounds a priced item on its own; the question stays open and is asked.
 */
export function withoutBorrowedEvidence<T extends { evidence?: unknown }>(entries: readonly T[], facts: readonly BackgroundFact[], messages: readonly CaseMessage[]): T[] {
  return entries.filter((e) => evidenceSource(e.evidence, facts, messages) === 'sagt');
}

/** The parent quote of an add-on (its latest version). */
export interface ParentQuote {
  nr: string;
  lines: unknown;
  /** quotes.add_on: the customer chose the optional lines. */
  addOn?: boolean;
}

// An amount with an optional "à" before it and a "/st" after it: "à 450 kr/st", "1 200:-", "SEK 500".
const AMOUNT_ANYWHERE = /(?:\s*(?:à|á|@)\s*)?\d[\d \u00a0\u202f.,]*\s*(?:kr\b|kronor|sek\b|:-)(?:\s*\/\s*[\p{L}\d²]+)?|\bsek\s*\d[\d \u00a0\u202f.,]*/giu;

/**
 * Read-only background for an add-on case: the parent quote's line descriptions ("Ingår redan i offert #1002: …"),
 * never quantities, unit prices or amounts. Empty unless the case kind is 'tillagg'.
 */
export function addOnBackground(kind: string | null | undefined, parent: ParentQuote | null | undefined): string {
  if (kind !== 'tillagg' || !parent) return '';
  const nr = safeNr(parent.nr);
  if (!nr) return '';
  const names: string[] = [];
  const seen = new Set<string>();
  for (const l of list(parent.lines)) {
    const r = rec(l);
    if (!r || (r['opt'] === true && parent.addOn !== true)) continue;
    const t = str(str(r['t']).replace(AMOUNT_ANYWHERE, '')).replace(/[\s,:;–-]+$/, '');
    if (!t || t.length > MAX_ADDON_LINE_CHARS || seen.has(norm(t))) continue;
    seen.add(norm(t));
    names.push(t);
    if (names.length >= MAX_ADDON_LINES) break;
  }
  if (!names.length) return '';
  const head = `Ingår redan i offert #${nr} (huvudofferten, skrivskyddad bakgrund: ändra den inte, prissätt inte raderna igen `
    + 'och nämn inga belopp från den; säg bara vad som redan ingår):';
  let block = head;
  for (const n of names) {
    const line = `\n- ${n}`;
    if (block.length + line.length > MAX_ADDON_CHARS) break;
    block += line;
  }
  return block;
}
