// Cases, step 10: context per case (flag CASES; decisions in docs/channels/thread-cases-display.md, SQL in
// docs/channels/thread-cases.sql). Pure: no I/O, no Deno, no model call and no channel code, so every channel adapter
// and the app's tests use the same rules. interpret-request uses it under CASES (write-reply is step 4).
//
// A case only sees its own messages. What may follow the customer from their other cases is background facts:
// housing, address, rooms, sizes and materials, read from those cases' saved interpretations and the customer card.
// Code decides what passes, not the model:
//   - only threads.place, the interpretation's place, job/customer address values and its 'info'/'trygg' facts are
//     read; items, quote lines, assumptions, questions and every other field are never read;
//   - a fact sentence passes only when it names housing, a room, a size or a material, and is refused when it holds an
//     amount, a price or order word, a moment id or name, a quote line's text, a quote number, or a number that is not
//     a size, a room count or a building year (so "6 spotlights" never passes);
//   - a fact that was itself borrowed ("Hämtat från tidigare ärende: …") is never borrowed again.
// Every fact is marked 'hämtat' with its source case (thread id, quote nr) or the customer card. Borrowed facts never
// count as something the customer said in this case: evidenceSource/withoutBorrowedEvidence let the wiring keep them
// from answering a question or grounding a priced item, so the question list and scopeToActiveJob still ask.
//
// An add-on case (kind 'tillagg') also gets its parent quote's line descriptions as read-only background, without the
// lines' quantities, unit prices or amounts, so a reply can say what is already included without adding amounts the AI may use.

export const CASE_BACKGROUND_HEADING = 'BAKGRUND FRÅN TIDIGARE ÄRENDEN (endast fakta, aldrig beställning eller pris)';
export const BORROWED_FACT_PREFIX = 'Hämtat från tidigare ärende: ';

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

export type BackgroundKind = 'boende' | 'adress' | 'rum' | 'storlek' | 'material';

/** One borrowed fact; also the shape saved in thread_cases.borrowed_facts. */
export interface BackgroundFact {
  kind: BackgroundKind;
  text: string;
  /** Always 'hämtat': never something the customer said in this case. */
  source: 'hämtat';
  /** 'kundkort' for the customer card, else 'arende' with the source case. */
  origin: 'arende' | 'kundkort';
  thread_id: string | null;
  quote_nr: string | null;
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
  boende: 'Boende', adress: 'Adress', rum: 'Rum', storlek: 'Storlek', material: 'Material',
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

/** Facts from one earlier case, in the order housing, address, other facts. */
function caseFacts(c: PriorCase): BackgroundFact[] {
  const interp = rec(c.interpretation);
  const forbidden = forbiddenTerms(interp);
  const from = { source: 'hämtat' as const, origin: 'arende' as const, thread_id: c.threadId, quote_nr: safeNr(c.quoteNr) };
  const out: BackgroundFact[] = [];
  for (const place of [interp?.['place'], c.place]) {
    const v = cleanValue(place, forbidden, true);
    if (v) out.push({ kind: 'boende', text: v, ...from });
  }
  for (const key of ['job_address', 'customer_address']) {
    const v = cleanValue(addressOf(interp?.[key]), forbidden, false);
    if (v) out.push({ kind: 'adress', text: v, ...from });
  }
  for (const f of list(interp?.['facts'])) {
    // Saved facts are [kind, text] pairs on the thread or { kind, text } in the interpretation.
    const pair = Array.isArray(f) ? { kind: f[0], text: f[1] } : rec(f);
    if (!pair || (pair['kind'] !== 'info' && pair['kind'] !== 'trygg')) continue;
    for (const sentence of str(pair['text']).split(/(?<=[.!?;])\s+|\n+/)) {
      const s = sentence.replace(/[.!?;]+$/, '').trim();
      const kind = factKind(s, forbidden);
      if (kind) out.push({ kind, text: s, ...from });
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
    out.push(f);
  };
  const card = input.customer ?? null;
  const fromCard = { source: 'hämtat' as const, origin: 'kundkort' as const, thread_id: null, quote_nr: null };
  const cardAddress = cleanValue(card?.address, [], false);
  if (cardAddress) add({ kind: 'adress', text: cardAddress, ...fromCard });
  const cardPlace = cleanValue(card?.place, [], true);
  if (cardPlace) add({ kind: 'boende', text: cardPlace, ...fromCard });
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

/** The prompt block for interpret-request and write-reply; empty when there is nothing to borrow. */
export function caseBackgroundBlock(facts: readonly BackgroundFact[]): string {
  if (!facts.length) return '';
  const head = [
    CASE_BACKGROUND_HEADING,
    'Hämtat från kundens andra ärenden. Inget av detta har kunden sagt i det här ärendet: använd det bara som bakgrund, '
      + 'prissätt aldrig utifrån det och lägg aldrig till arbete därifrån. Avgör en uppgift priset ska kunden bekräfta den i det här ärendet; fråga då.',
  ].join('\n');
  let block = head;
  for (const f of facts) {
    const line = `\n- [hämtat, ${sourceLabel(f)}] ${KIND_LABEL[f.kind]}: ${f.text}`;
    if (block.length + line.length > MAX_BLOCK_CHARS) break;
    block += line;
  }
  return block === head ? '' : block;
}

/** The value to save in thread_cases.borrowed_facts (a JSON array, as the column requires). */
export function borrowedFactsValue(facts: readonly BackgroundFact[]): BackgroundFact[] {
  return facts.slice(0, MAX_BACKGROUND_FACTS).map((f) => ({
    kind: f.kind, text: f.text, source: 'hämtat', origin: f.origin, thread_id: f.thread_id, quote_nr: f.quote_nr,
  }));
}

/** Reads a saved thread_cases.borrowed_facts value defensively: anything malformed is dropped. */
export function readBorrowedFacts(value: unknown): BackgroundFact[] {
  const kinds: BackgroundKind[] = ['boende', 'adress', 'rum', 'storlek', 'material'];
  const out: BackgroundFact[] = [];
  for (const v of list(value)) {
    const r = rec(v);
    if (!r || !kinds.includes(r['kind'] as BackgroundKind)) continue;
    const text = str(r['text']);
    if (!text || text.length > MAX_FACT_CHARS) continue;
    out.push({
      kind: r['kind'] as BackgroundKind, text, source: 'hämtat', origin: r['origin'] === 'kundkort' ? 'kundkort' : 'arende',
      thread_id: typeof r['thread_id'] === 'string' ? r['thread_id'] : null, quote_nr: safeNr(r['quote_nr']),
    });
    if (out.length >= MAX_BACKGROUND_FACTS) break;
  }
  return out;
}

/** The fact line shown under "AI har koll på": ['info', 'Hämtat från tidigare ärende: …'], or null when none. */
export function borrowedFactLine(facts: readonly BackgroundFact[]): ['info', string] | null {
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
