// Cases (flag CASES, parts email and whatsapp; #362 step 3): what one case sees of the messages of its conversation.
// Pure: no I/O, no Deno, no model call and no channel code, so interpret-request and write-reply use the same rule.
//
// A customer message is stored in one case (its thread) and may be linked to other cases of the same conversation
// (case_message_links, docs/channels/case-conversations.sql) with the customer's verbatim words for that case
// (evidence). A case sees:
//   - a message stored in it: the full text minus the excerpts linked to other cases (a person's link to another case
//     carries no excerpt, so it removes nothing);
//   - a message linked to it: only its own excerpts, or the full text when a person linked it;
//   - anything else: nothing (null).
// An excerpt is matched verbatim and only as whole words, so "ja" never cuts "jag"; every occurrence of it counts, and
// overlapping excerpts are joined. Text without any removed excerpt is returned unchanged, byte for byte.

import { evidenceSource, type BackgroundFact } from './case-background.ts';

export interface CaseLink { message_id: string; thread_id: string; evidence: string[]; linked_by: 'rule' | 'ai' | 'person' }

type ViewMessage = { id: string; thread_id: string; text: string };

/** What a case sees of a message, and the words of it that belong to other cases. */
export interface CaseMessageParts {
  /** The text this case sees; null when the message does not concern the case. */
  seen: string | null;
  /** The parts of the message this case does not see (other cases' words); empty when it sees the whole message. */
  other: string[];
}

/** Excerpts linked between this case and the others are joined with this between them. */
export const EXCERPT_JOIN = ' … ';

const WORD = /[\p{L}\p{N}]/u;

/** Every whole-word occurrence of `excerpt` in `text`, as [start, end) ranges. */
function occurrences(text: string, excerpt: string): [number, number][] {
  const out: [number, number][] = [];
  if (!excerpt.trim()) return out;
  const startsWord = WORD.test(excerpt[0] ?? ''), endsWord = WORD.test(excerpt.at(-1) ?? '');
  for (let at = text.indexOf(excerpt); at !== -1; at = text.indexOf(excerpt, at + 1)) {
    const end = at + excerpt.length;
    if (startsWord && at > 0 && WORD.test(text[at - 1]!)) continue;
    if (endsWord && end < text.length && WORD.test(text[end]!)) continue;
    out.push([at, end]);
  }
  return out;
}

/** The union of the ranges of every excerpt, sorted and with overlapping or touching ranges joined. */
function ranges(text: string, excerpts: readonly string[]): [number, number][] {
  const all = excerpts.flatMap(e => typeof e === 'string' ? occurrences(text, e) : []).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: [number, number][] = [];
  for (const [s, e] of all) {
    const last = out.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

const hasWords = (s: string) => WORD.test(s);

/** Tidies the text left after excerpts were cut out: spaces joined, empty lines collapsed, edges trimmed. */
function tidy(s: string): string {
  return s.split('\n').map(line => line.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** What a case sees of a message and which of its words belong to other cases (see the file comment). */
export function caseMessageParts(m: ViewMessage, caseId: string, links: readonly CaseLink[]): CaseMessageParts {
  const own = links.filter(l => l && l.message_id === m.id);
  if (m.thread_id === caseId) {
    const elsewhere = own.filter(l => l.thread_id !== caseId).flatMap(l => Array.isArray(l.evidence) ? l.evidence : []);
    const cut = ranges(m.text, elsewhere);
    if (!cut.length) return { seen: m.text, other: [] };
    let kept = '', from = 0;
    for (const [s, e] of cut) { kept += m.text.slice(from, s) + ' '; from = e; }
    kept += m.text.slice(from);
    const seen = tidy(kept);
    return { seen: hasWords(seen) ? seen : null, other: cut.map(([s, e]) => m.text.slice(s, e)) };
  }
  const here = own.filter(l => l.thread_id === caseId);
  if (!here.length) return { seen: null, other: [] };
  if (here.some(l => l.linked_by === 'person')) return { seen: m.text, other: [] };
  const keep = ranges(m.text, here.flatMap(l => Array.isArray(l.evidence) ? l.evidence : []));
  if (!keep.length) return { seen: null, other: [] };
  const other: string[] = [];
  let from = 0;
  for (const [s, e] of keep) { const gap = tidy(m.text.slice(from, s)); if (hasWords(gap)) other.push(gap); from = e; }
  const tail = tidy(m.text.slice(from));
  if (hasWords(tail)) other.push(tail);
  return { seen: keep.map(([s, e]) => m.text.slice(s, e).trim()).join(EXCERPT_JOIN), other };
}

/** What a case sees of a message; null = the message does not concern this case. */
export function caseMessageText(m: { id: string; thread_id: string; text: string }, caseId: string, links: readonly CaseLink[]): string | null {
  return caseMessageParts(m, caseId, links).seen;
}

/** Reads case_message_links rows defensively: a row without ids or a valid linked_by is dropped, evidence is strings. */
export function readCaseLinks(rows: unknown): CaseLink[] {
  const out: CaseLink[] = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || typeof r !== 'object') continue;
    const row = r as Record<string, unknown>;
    const linkedBy = row['linked_by'];
    if (typeof row['message_id'] !== 'string' || typeof row['thread_id'] !== 'string') continue;
    if (linkedBy !== 'rule' && linkedBy !== 'ai' && linkedBy !== 'person') continue;
    const evidence = Array.isArray(row['evidence']) ? row['evidence'].filter((e): e is string => typeof e === 'string' && e.trim() !== '') : [];
    out.push({ message_id: row['message_id'], thread_id: row['thread_id'], evidence, linked_by: linkedBy });
  }
  return out;
}

/** One message as the case sees it, with the words that belong to other cases (from caseMessageParts). */
export type CaseViewMessage = { from: string; text: string; other: readonly string[] };

const norm = (s: string) => s.toLocaleLowerCase('sv').replace(/\s+/g, ' ').trim();

/**
 * The items a case may price. An item whose evidence the customer wrote only among another case's words (not in what
 * this case sees) is left out (`elsewhere`); one whose evidence is only a fact borrowed from another case
 * (case-background.ts) is not priced either (`borrowed`; the AI asks the customer, the craftsman is not warned). Without evidence, or with evidence found
 * nowhere, an item is kept as today: the existing rules decide.
 */
export function caseItems<T extends { moment_name: string; evidence?: unknown }>(items: readonly T[], view: readonly CaseViewMessage[], borrowed: readonly BackgroundFact[] = []) {
  const kept: T[] = [], elsewhere: string[] = [], fromBorrowed: string[] = [];
  const customer = view.filter(m => m.from === 'kund');
  for (const item of items) {
    const e = norm(typeof item.evidence === 'string' ? item.evidence : '');
    if (e.length < 4 || customer.some(m => norm(m.text).includes(e))) { kept.push(item); continue; }
    if (customer.some(m => m.other.some(o => norm(o).includes(e)))) { elsewhere.push(item.moment_name); continue; }
    if (borrowed.length && evidenceSource(item.evidence, borrowed, customer) === 'hämtat') { fromBorrowed.push(item.moment_name); continue; }
    kept.push(item);
  }
  return { items: kept, elsewhere, borrowed: fromBorrowed };
}

/** A message of the conversation, for sharedReplies. */
export type ConversationEntry = { id: string; thread_id: string; from: string; sent_at: string; created_at?: string | null };

const COMPANY = new Set(['vv', 'ai']);
const before = (a: ConversationEntry, b: ConversationEntry) =>
  (a.sent_at.localeCompare(b.sent_at) || (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id)) < 0;

/**
 * The one company reply of a conversation is stored only in the case that drafted it. A case also sees a company
 * message stored in ANOTHER case of the conversation when it was sent after a customer message that concerns this case
 * (stored in it, or linked to it) and before that other case's next customer message: it is the reply to a message
 * about this case. Questions asked there for this case then count here (the question list, repeated questions); like
 * every company message it is never evidence for an item. `conversation` is every message known (this case's and the
 * other cases'); the result is those company messages of other cases, in the order given.
 */
export function sharedReplies<T extends ConversationEntry>(caseId: string, conversation: readonly T[], links: readonly CaseLink[]): T[] {
  const linkedHere = new Set(links.filter(l => l && l.thread_id === caseId).map(l => l.message_id));
  const anchors = conversation.filter(m => m.from === 'kund' && (m.thread_id === caseId || linkedHere.has(m.id)));
  return conversation.filter(c => COMPANY.has(c.from) && c.thread_id !== caseId && anchors.some(m => before(m, c)
    && !conversation.some(x => x.thread_id === c.thread_id && x.from === 'kund' && before(m, x) && before(x, c))));
}
