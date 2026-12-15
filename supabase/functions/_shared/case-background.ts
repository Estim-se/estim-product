// Cases, step 10: context per case (flag CASES; decisions in docs/channels/thread-cases-display.md, SQL in
// docs/channels/thread-cases.sql). Pure: no I/O, no Deno, no model call and no channel code, so every channel adapter
// and the app's tests use the same rules. interpret-request uses it under CASES (write-reply is step 4).
//
// A case only sees its own messages. What may follow the customer from their other cases is background facts:
// housing, address, rooms, sizes, materials and installations (the panel, the facade), read from those cases' saved
// interpretations and the customer card. Code decides what passes, not the model:
//   - only threads.place, the interpretation's place, job/customer address values and its 'info'/'trygg' facts are
//     read; items, quote lines, assumptions, questions and every other field are never read;
//   - a fact sentence passes only when it names housing, a room, a size, a material or an installation, and is refused
//     when it holds an amount, a price or order word, a moment id or name, a quote line's text, a quote number, or a
//     number that is not a size, a room count or a building year (so "6 spotlights" never passes);
//   - a fact that was itself borrowed ("Hämtat från tidigare ärende …") is never borrowed again.
//
// A borrowed fact is never a fact of this case: any of them can differ for this job or be outdated (the panel may have
// been replaced, the job may be somewhere else). It is only
//   (a) a hint in the prompt (caseBackgroundBlock): the AI may ask a short confirming question when the fact matters
//       ("Är det samma elcentral som förra gången, en Hager med plats för fler säkringar?"), never assume it, and never
//       use it for items, quantities, catalog choices, prices or any field;
//   (b) shown to the craftsman as "Hämtat från tidigare ärende (kontrollera): …" (borrowedFactLine).
// It becomes this case's own fact only when the customer confirms it in this case (the model names it in
// borrowed_facts_check with the customer's verbatim words, which code finds in a customer message of this case:
// settleBorrowed) or a member confirms it in the app (confirmed_by 'person', step 5). Until then evidenceSource calls it
// 'hämtat' and withoutBorrowedEvidence keeps it from answering a question, grounding an item or filling a field.
// A fact the customer contradicts in this case is dropped, not even shown as a hint. applicableBackground drops every
// fact tied to another place: when this case's own words or saved address name another address or town, or another
// property ("sommarstugan", "på jobbet", "hos mamma"), only facts whose source case has the same street and number stay
// (a source without an address cannot be told apart and is dropped); this case's own words always win.
//
// An add-on case (kind 'tillagg') also gets its parent quote's line descriptions as read-only background, without the
// lines' quantities, unit prices or amounts, so a reply can say what is already included without adding amounts the AI may use.

export const CASE_BACKGROUND_HEADING = 'BAKGRUND FRÅN TIDIGARE ÄRENDEN (endast fakta, aldrig beställning eller pris)';
export const BORROWED_FACT_PREFIX = 'Hämtat från tidigare ärende (kontrollera): ';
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

export type BackgroundKind = 'boende' | 'adress' | 'rum' | 'storlek' | 'material' | 'installation';
const KINDS: readonly BackgroundKind[] = ['boende', 'adress', 'rum', 'storlek', 'material', 'installation'];

/**
 * One borrowed fact; also the shape saved in threads.interpretation.borrowed_facts and thread_cases.borrowed_facts.
 * status 'hint' is only a hint; 'bekraftad' is this case's own fact (confirmed_by 'kund' with the customer's words as
 * evidence, or 'person' from the app); 'motsagd' was contradicted by the customer in this case and is never shown.
 */
export interface BackgroundFact {
  /** 'b1', 'b2', … in the order built; the model and the app name a fact by it. */
  id: string;
  kind: BackgroundKind;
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
  status: 'hint' | 'bekraftad' | 'motsagd';
  confirmed_by: 'kund' | 'person' | null;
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
  boende: 'Boende', adress: 'Adress', rum: 'Rum', storlek: 'Storlek', material: 'Material', installation: 'Installation',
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

// Words that make a sentence about ordering, work or price rather than a fact about the home.
const ORDER_OR_PRICE = words(
  ['offert', 'pris', 'kostna', 'moms', 'avdrag', 'timpris', 'timm', 'beställ', 'önska', 'behöv', 'byt', 'install', 'monter',
    'flytt', 'lägg', 'renover', 'åtgärd', 'arbet', 'jobb', 'moment', 'uppdrag', 'budget', 'betal', 'faktur', 'tillval',
    'rabatt', 'rot', 'drag', 'offerer'],
  ['tim', 'st', 'styck', 'antal', 'rut'],
  ['kostar', 'vill', 'ska', 'skall', 'bör', 'dra', 'drar', 'kr'],
);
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
  if (AMOUNT.test(text) || ORDER_OR_PRICE.test(text) || QUOTE_REF.test(text) || UUID.test(text)) return null;
  const n = norm(text);
  if (forbidden.some((t) => n.includes(t))) return null;
  if (!numbersAreSizes(text)) return null;
  for (const [kind, re] of KIND_WORDS) if (re.test(text)) return kind;
  return null;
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

const HINT = { source: 'hämtat' as const, status: 'hint' as const, confirmed_by: null, evidence: null };

/** Facts from one earlier case, in the order housing, address, other facts. */
function caseFacts(c: PriorCase): BackgroundFact[] {
  const interp = rec(c.interpretation);
  const forbidden = forbiddenTerms(interp);
  const source = cleanValue(addressOf(interp?.['job_address']), forbidden, false) ?? cleanValue(addressOf(interp?.['customer_address']), forbidden, false);
  const place = cleanValue(interp?.['place'], forbidden, true) ?? cleanValue(c.place, forbidden, true);
  const from = { ...HINT, origin: 'arende' as const, thread_id: c.threadId, quote_nr: safeNr(c.quoteNr), source_address: source, source_place: place };
  const out: BackgroundFact[] = [];
  for (const place of [interp?.['place'], c.place]) {
    const v = cleanValue(place, forbidden, true);
    if (v) out.push({ id: '', kind: 'boende', text: v, ...from });
  }
  for (const key of ['job_address', 'customer_address']) {
    const v = cleanValue(addressOf(interp?.[key]), forbidden, false);
    if (v) out.push({ id: '', kind: 'adress', text: v, ...from });
  }
  for (const f of list(interp?.['facts'])) {
    // Saved facts are [kind, text] pairs on the thread or { kind, text } in the interpretation.
    const pair = Array.isArray(f) ? { kind: f[0], text: f[1] } : rec(f);
    if (!pair || (pair['kind'] !== 'info' && pair['kind'] !== 'trygg')) continue;
    for (const sentence of str(pair['text']).split(/(?<=[.!?;])\s+|\n+/)) {
      const s = sentence.replace(/[.!?;]+$/, '').trim();
      const kind = factKind(s, forbidden);
      if (kind) out.push({ id: '', kind, text: s, ...from });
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
  const fromCard = { ...HINT, origin: 'kundkort' as const, thread_id: null, quote_nr: null, source_address: cardAddress, source_place: cardPlace };
  if (cardAddress) add({ id: '', kind: 'adress', text: cardAddress, ...fromCard });
  if (cardPlace) add({ id: '', kind: 'boende', text: cardPlace, ...fromCard });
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

/** The facts still to show as hints: neither confirmed (then they are this case's own) nor contradicted. */
export const hintsOf = (facts: readonly BackgroundFact[]) => facts.filter((f) => f.status === 'hint');

/**
 * The hint block for interpret-request and write-reply; empty when there is no hint. Every fact is a hint to confirm,
 * never a fact of this case; the model reports what the customer confirms or contradicts in borrowed_facts_check.
 */
export function caseBackgroundBlock(facts: readonly BackgroundFact[]): string {
  const hints = hintsOf(facts);
  if (!hints.length) return '';
  const head = [
    CASE_BACKGROUND_HEADING,
    'Uppgifter från kundens andra ärenden. De gäller inte det här jobbet förrän kunden bekräftar dem här: de kan ha ändrats '
      + '(till exempel en bytt elcentral) eller gälla en annan plats. Använd dem aldrig som fakta och aldrig för moment, antal, '
      + 'katalogval, pris, adress eller andra fält. Spelar en uppgift roll för jobbet: ställ en kort bekräftande fråga i stället för att anta, '
      + `till exempel "Är det samma elcentral som förra gången, en Hager med plats för fler säkringar?". Ange i ${BORROWED_CHECK_FIELD} `
      + 'varje uppgift (id) som kunden i det här ärendet bekräftar (bekraftad) eller motsäger (motsagd), med kundens ordagranna ord som evidence.',
  ].join('\n');
  let block = head;
  for (const f of hints) {
    const where = f.source_address ?? f.source_place;
    const line = `\n- ${f.id} [hämtat, ${sourceLabel(f)}${where && where !== f.text ? `, ${where}` : ''}] ${KIND_LABEL[f.kind]}: ${f.text}`;
    if (block.length + line.length > MAX_BLOCK_CHARS) break;
    block += line;
  }
  return block === head ? '' : block;
}

/** The value to save (threads.interpretation.borrowed_facts, thread_cases.borrowed_facts): a JSON array. */
export function borrowedFactsValue(facts: readonly BackgroundFact[]): BackgroundFact[] {
  return facts.slice(0, MAX_BACKGROUND_FACTS).map((f) => ({
    id: f.id, kind: f.kind, text: f.text, source: 'hämtat', origin: f.origin, thread_id: f.thread_id, quote_nr: f.quote_nr,
    source_address: f.source_address, source_place: f.source_place, status: f.status, confirmed_by: f.confirmed_by, evidence: f.evidence,
  }));
}

/** Reads a saved borrowed_facts value defensively: anything malformed is dropped; an unknown status is a hint. */
export function readBorrowedFacts(value: unknown): BackgroundFact[] {
  const out: BackgroundFact[] = [];
  for (const v of list(value)) {
    const r = rec(v);
    if (!r || !KINDS.includes(r['kind'] as BackgroundKind)) continue;
    const text = str(r['text']);
    if (!text || text.length > MAX_FACT_CHARS) continue;
    const status: BackgroundFact['status'] = r['status'] === 'bekraftad' || r['status'] === 'motsagd' ? r['status'] : 'hint';
    const by: BackgroundFact['confirmed_by'] = r['confirmed_by'] === 'kund' || r['confirmed_by'] === 'person' ? r['confirmed_by'] : null;
    // A confirmation needs who confirmed it, and the customer's needs their words.
    const evidence = typeof r['evidence'] === 'string' && r['evidence'].trim() ? r['evidence'].slice(0, MAX_FACT_CHARS) : null;
    const settled = status === 'hint' || (status === 'bekraftad' && (by === 'person' || (by === 'kund' && evidence))) || (status === 'motsagd' && evidence);
    out.push({
      id: typeof r['id'] === 'string' && /^b\d{1,3}$/.test(r['id']) ? r['id'] : `b${out.length + 1}`,
      kind: r['kind'] as BackgroundKind, text, source: 'hämtat', origin: r['origin'] === 'kundkort' ? 'kundkort' : 'arende',
      thread_id: typeof r['thread_id'] === 'string' ? r['thread_id'] : null, quote_nr: safeNr(r['quote_nr']),
      source_address: cleanValue(r['source_address'], [], false), source_place: cleanValue(r['source_place'], [], true),
      ...(settled ? { status, confirmed_by: status === 'bekraftad' ? by : null, evidence: status === 'hint' ? null : evidence } : { status: 'hint', confirmed_by: null, evidence: null }),
    });
    if (out.length >= MAX_BACKGROUND_FACTS) break;
  }
  return out;
}

/** The craftsman's line: ['info', 'Hämtat från tidigare ärende (kontrollera): …'] for the hints, or null when none. */
export function borrowedFactLine(facts: readonly BackgroundFact[]): ['info', string] | null {
  const hints = hintsOf(facts);
  if (!hints.length) return null;
  let text = BORROWED_FACT_PREFIX.trimEnd();
  let first = true;
  for (const f of hints) {
    const part = `${first ? ' ' : '; '}${f.kind === 'adress' ? 'adress ' : ''}${f.text} (${sourceLabel(f)})`;
    if (text.length + part.length > MAX_FACT_LINE_CHARS) break;
    text += part;
    first = false;
  }
  return first ? null : ['info', text];
}

/** The facts the customer confirmed in this case, as this case's own fact lines. */
export function confirmedFactLines(facts: readonly BackgroundFact[]): ['info', string][] {
  return facts.filter((f) => f.status === 'bekraftad').map((f) => ['info', `${CONFIRMED_FACT_PREFIX}${f.text}`]);
}

// What the customer says about a hint in this case ----------------------------------------------------------------

export const BORROWED_CHECK_FIELD = 'borrowed_facts_check';

export interface BorrowedCheck { id: string; status: 'bekraftad' | 'motsagd'; evidence: string }

/** Adds borrowed_facts_check to the interpretation tool (only while there are hints); nothing else changes. */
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
          description: 'Uppgifter ur BAKGRUND FRÅN TIDIGARE ÄRENDEN som kunden i det här ärendet bekräftar eller motsäger. Tom lista annars.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              status: { type: 'string', enum: ['bekraftad', 'motsagd'] },
              evidence: { type: 'string', description: 'Ordagrant utdrag ur kundens meddelande i det här ärendet' },
            },
            required: ['id', 'status', 'evidence'],
          },
        },
      },
    },
  };
}

/** Reads the model's borrowed_facts_check defensively. */
export function parseBorrowedCheck(raw: unknown): BorrowedCheck[] {
  return list(raw).flatMap((a) => {
    const r = rec(a);
    if (!r || typeof r['id'] !== 'string' || typeof r['evidence'] !== 'string' || (r['status'] !== 'bekraftad' && r['status'] !== 'motsagd')) return [];
    return [{ id: r['id'], status: r['status'] as BorrowedCheck['status'], evidence: r['evidence'] }];
  }).slice(0, MAX_BACKGROUND_FACTS);
}

/**
 * Applies what the model says the customer confirmed or contradicted. Each needs the customer's own words in this
 * case: the evidence must be in a customer message of this case (code checks), else the fact stays a hint. A model
 * can never confirm a fact on its own say, and a borrowed fact is never its own evidence.
 */
export function settleBorrowed(facts: readonly BackgroundFact[], checks: readonly BorrowedCheck[], messages: readonly CaseMessage[]): BackgroundFact[] {
  return facts.map((f) => {
    if (f.status !== 'hint') return f;
    const c = checks.find((x) => x.id === f.id);
    const quote = c ? norm(c.evidence) : '';
    if (!c || quote.length < 2 || norm(f.text).includes(quote)) return f;
    if (!messages.some((m) => m && m.from === 'kund' && norm(str(m.text)).includes(quote))) return f;
    const evidence = c.evidence.trim().slice(0, MAX_FACT_CHARS);
    return c.status === 'bekraftad' ? { ...f, status: 'bekraftad', confirmed_by: 'kund', evidence } : { ...f, status: 'motsagd', confirmed_by: null, evidence };
  });
}

/** The facts that still count only as borrowed (not confirmed): what evidenceSource must never take as said. */
export const unconfirmed = (facts: readonly BackgroundFact[]) => facts.filter((f) => f.status !== 'bekraftad');

// Does a borrowed fact apply to this case? ---------------------------------------------------------------------------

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

export interface ApplicableInput {
  /** This case's own address, from its saved interpretation (job address, else customer address), if any. */
  caseAddress?: string | null;
  /** This case's own customer words (the case's view of its customer messages). */
  customerTexts: readonly string[];
}

export interface Applicable {
  facts: BackgroundFact[];
  /** True when this case's own address is the source cases' address; otherwise the address is shown for checking. */
  sameAddress: boolean;
  reason: 'ingen_adress' | 'samma_adress' | 'annan_adress' | 'annan_plats';
}

/** The borrowed facts that apply to this case (see the file comment); this case's own words always win. */
export function applicableBackground(facts: readonly BackgroundFact[], input: ApplicableInput): Applicable {
  const texts = input.customerTexts.map(str).filter(Boolean);
  if (texts.some((t) => OTHER_PROPERTY.test(t))) return { facts: [], sameAddress: false, reason: 'annan_plats' };
  const streets = new Set([addressKey(input.caseAddress), ...texts.flatMap(addressesInText)].filter((k): k is string => !!k));
  const places = new Set(texts.flatMap(placesInText).filter((p) => ![...streets].some((s) => s.split(' ').includes(p))));
  if (!streets.size && !places.size) return { facts: [...facts], sameAddress: false, reason: 'ingen_adress' };
  // With an address or a place of its own, only facts from that address apply; a source without an address cannot be told.
  const kept = facts.filter((f) => {
    if (!f.source_address) return false;
    const sourceKey = addressKey(f.source_address);
    if ([...streets].some((s) => !sameStreet(s, sourceKey))) return false;
    const source = norm(f.source_address);
    return [...places].every((p) => source.includes(p));
  });
  if (!kept.length) return { facts: [], sameAddress: false, reason: 'annan_adress' };
  return streets.size ? { facts: kept, sameAddress: true, reason: 'samma_adress' } : { facts: kept, sameAddress: false, reason: 'ingen_adress' };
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
