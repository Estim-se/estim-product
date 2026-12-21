// Cases in one conversation, the app (#362 step 5; flag CASES, part per thread channel; SQL proposed in
// docs/channels/case-conversations.sql, display decided in docs/channels/thread-cases-display.md). Browser-safe and
// pure. loadWorkspace reads case_conversations, case_message_links and case_choices only while CASES covers a channel
// here (src/lib/case-conversations.server.ts); the store gives a thread `case.conversation` only for a covered channel
// and only when those tables were read. Without it (flag off, a table missing, an uncovered channel) every list and
// view is today's, and nothing here is used.
import type { Message, Thread } from '@/data/inbox';
import type { Json } from '@/integrations/supabase/types';
import { featurePartVisible } from './feature-flag';
import { threadChannel, type FeatureChannel, type PartOf } from '../../supabase/functions/_shared/feature-flag';

export const CASE_CONVERSATION_COLUMNS = 'thread_id,conversation_id';
export const CASE_LINK_COLUMNS = 'message_id,thread_id,evidence,linked_by';
export const CASE_CHOICE_COLUMNS = 'thread_id,parent_thread_id,state';

export interface CaseConversationRow { thread_id: string; conversation_id: string }
export interface CaseLinkRow { message_id: string; thread_id: string; evidence: string[]; linked_by: string }
export interface CaseChoiceRow { thread_id: string; parent_thread_id: string; state: string }
/** The interpretation's job title of a case that is in a conversation (threads.interpretation->>job_title). */
export interface CaseTitleRow { id: string; job_title: string | null }
/** A case's borrowed facts as step 3 saves them (threads.interpretation->borrowed_facts), read raw and checked here. */
export interface CaseBorrowedRow { id: string; borrowed: Json }

/** What loadWorkspace reports; null when nothing was read (flag off, a table missing, a failed read). */
export interface CaseConversationsRead {
  conversations: CaseConversationRow[];
  links: CaseLinkRow[];
  choices: CaseChoiceRow[];
  titles: CaseTitleRow[];
  /** Only cases whose interpretation carries borrowed_facts; missing means none. */
  borrowed?: CaseBorrowedRow[];
}

export type CaseChoiceState = 'vantar' | 'fraga' | 'eget';
export type CaseLinkedBy = 'rule' | 'ai' | 'person';

/** A thread's place in its conversation. Present only while the conversation tables were read for a covered channel. */
export interface CaseConversation {
  /** The conversation key: the row's conversation id, else the thread's own id (a conversation of its own). */
  id: string;
  /** The interpretation's job title, or null (the inbox then shows threads.job, which is the mail subject at first). */
  title: string | null;
  /** Customer messages stored in another case of the conversation that also concern this one. */
  links: { messageId: string; linkedBy: CaseLinkedBy; evidence: string[] }[];
  /** A new job after a sent, unanswered quote: the craftsman's choice. */
  choice: { state: CaseChoiceState; parentId: string } | null;
  /** Facts step 3 borrowed from the customer's earlier cases, checked and without contradicted ones. */
  borrowed: BorrowedFact[];
}

const LINKED_BY: readonly string[] = ['rule', 'ai', 'person'];
const STATES: readonly string[] = ['vantar', 'fraga', 'eget'];

/** Per thread id its conversation data, or null when the tables were not read. */
export function conversationIndex(read: CaseConversationsRead | null | undefined): ((threadId: string) => CaseConversation) | null {
  if (!read || !Array.isArray(read.conversations) || !Array.isArray(read.links) || !Array.isArray(read.choices)) return null;
  const conv = new Map(read.conversations.map(r => [r.thread_id, r.conversation_id]));
  const titles = new Map((read.titles ?? []).map(r => [r.id, typeof r.job_title === 'string' && r.job_title.trim() ? r.job_title.trim() : null]));
  const links = new Map<string, CaseConversation['links']>();
  for (const l of read.links) {
    if (!LINKED_BY.includes(l.linked_by)) continue;
    const list = links.get(l.thread_id) ?? [];
    list.push({ messageId: l.message_id, linkedBy: l.linked_by as CaseLinkedBy, evidence: Array.isArray(l.evidence) ? l.evidence.filter(e => typeof e === 'string') : [] });
    links.set(l.thread_id, list);
  }
  const borrowed = new Map((read.borrowed ?? []).map(r => [r.id, readBorrowedFacts(r.borrowed)]));
  const choices = new Map(read.choices.filter(c => STATES.includes(c.state)).map(c => [c.thread_id, { state: c.state as CaseChoiceState, parentId: c.parent_thread_id }]));
  return (threadId) => ({
    id: conv.get(threadId) ?? threadId,
    title: titles.get(threadId) ?? null,
    links: links.get(threadId) ?? [],
    choice: choices.get(threadId) ?? null,
    borrowed: borrowed.get(threadId) ?? [],
  });
}

type Workspace = Parameters<typeof featurePartVisible>[0];

/** The thread's channel as a CASES part, or null for a channel no feature handles. */
export const casePart = (ch: unknown): FeatureChannel | null => threadChannel(ch);

/** CASES is on for the thread's channel in this company (the browser's check; the server checks again). */
export function casesOnFor(workspace: Workspace, ch: unknown): boolean {
  const part = casePart(ch);
  // The registry lists the channels CASES has parts for; a part it does not list yet is simply off.
  return part !== null && featurePartVisible(workspace, 'CASES', part as PartOf<'CASES'>);
}

/** The conversation view is on for this thread: the flag covers its channel and the conversation tables were read. */
export function conversationOn(workspace: Workspace, t: Pick<Thread, 'ch' | 'case'> | undefined | null): boolean {
  return Boolean(t?.case?.conversation) && casesOnFor(workspace, t?.ch);
}

/** CASES covers the thread's channel and its case was read (thread_cases): won cases stay open, the texts say so. */
export function casesCover(workspace: Workspace, t: Pick<Thread, 'ch' | 'case'>): boolean {
  return Boolean(t.case) && casesOnFor(workspace, t.ch);
}

/** Won while CASES covers the channel: questions stay in the case, changes become add-ons, nothing is locked. */
export function wonStaysOpen(workspace: Workspace, t: Pick<Thread, 'ch' | 'case' | 'status'>): boolean {
  return t.status === 'vunnen' && casesCover(workspace, t);
}

export const WON_OPEN_TEXT = 'Vunnet. Frågor stannar här, ändringar blir tillägg.';

// ---------------------------------------------------------------------------------------------------------------------
// Titles and grouping (the inbox lists)

/** A case's title: the interpretation's job title, else threads.job (the mail subject at first). */
export function caseTitle(t: Pick<Thread, 'job' | 'case'>): string {
  return t.case?.conversation?.title || t.job || 'Nytt ärende';
}

/** The conversation key of a thread; a thread without conversation data is a conversation of its own. */
export const conversationKey = (t: Pick<Thread, 'id' | 'case'>): string => t.case?.conversation ? `c:${t.case.conversation.id}` : `t:${t.id}`;

const waiting = (t: Pick<Thread, 'status' | 'autopilot' | 'case'>) =>
  t.status === 'svar' || (t.status === 'oppnad' && !t.autopilot) || t.case?.conversation?.choice?.state === 'vantar';

/** True when any case in the conversation is waiting on the craftsman's choice ('vantar'). */
export const hasWaitingChoice = (cases: readonly Pick<Thread, 'case'>[]): boolean =>
  cases.some(c => c.case?.conversation?.choice?.state === 'vantar');

export const CASE_CHOICE_WAIT_PREFIX = 'Kunden nämner ett nytt jobb:';

/** Warnings without the choice-wait line (CaseChoiceBoxes shows it itself). */
export function withoutCaseChoiceWait(warnings: readonly string[] | undefined | null): string[] {
  return (warnings ?? []).filter(w => !w.startsWith(CASE_CHOICE_WAIT_PREFIX));
}

/** The cases of t's conversation in the order given (the inbox's activity order); t alone without conversation data. */
export function conversationCases<T extends Pick<Thread, 'id' | 'case'>>(threads: readonly T[], t: T): T[] {
  if (!t.case?.conversation) return [t];
  const key = conversationKey(t);
  const cases = threads.filter(x => conversationKey(x) === key);
  return cases.length ? cases : [t];
}

/** The case a card stands for: the first one waiting for a person, else `fallback` (the newest the list shows). */
export function conversationLead<T extends Pick<Thread, 'status' | 'autopilot'>>(cases: readonly T[], fallback: T): T {
  return cases.find(waiting) ?? fallback;
}

/** "Elcentral" or, with more cases, "Elcentral +2 till": one clear title instead of a vague combined one. */
export function conversationTitle(cases: readonly Pick<Thread, 'job' | 'case'>[], lead: Pick<Thread, 'job' | 'case'>): string {
  const more = cases.length - 1;
  return more > 0 ? `${caseTitle(lead)} +${more} till` : caseTitle(lead);
}

/** One card's content: the conversation's lead case, its title and the number of the customer's conversations. */
export interface ConversationCard<T> { lead: T; title: string; conversations: number }

/**
 * For a customer card: `first` is the customer's first thread in the filtered list, `all` every thread in activity
 * order. Null when `first` has no conversation data: the card is then today's.
 */
export function conversationCard<T extends Thread>(first: T, customerThreads: readonly T[], all: readonly T[]): ConversationCard<T> | null {
  if (!first.case?.conversation) return null;
  const cases = conversationCases(all, first);
  const lead = conversationLead(cases, first);
  return { lead, title: conversationTitle(cases, lead), conversations: new Set(customerThreads.map(conversationKey)).size };
}

/**
 * The customer overview's entries: one per conversation, its lead case with the conversation's title. Threads without
 * conversation data are returned as they are, so without cases the list is today's.
 */
export function conversationEntries<T extends Thread>(customerThreads: readonly T[]): T[] {
  if (!customerThreads.some(t => t.case?.conversation)) return [...customerThreads];
  const seen = new Set<string>();
  const out: T[] = [];
  for (const t of customerThreads) {
    const key = conversationKey(t);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!t.case?.conversation) { out.push(t); continue; }
    const cases = conversationCases(customerThreads, t);
    // The entry stands for the whole conversation: it is won only when every case in it is won.
    const shown = conversationLead(cases, t);
    const lead = shown.status === 'vunnen' ? cases.find(c => c.status !== 'vunnen') ?? shown : shown;
    out.push({ ...lead, job: conversationTitle(cases, lead) });
  }
  return out;
}

/** With cases a won case stays in the active lists while it has something unread (a question after the win). */
export const activeInList = (t: Pick<Thread, 'status' | 'read' | 'case'>) => t.status !== 'vunnen' || Boolean(t.case?.conversation && !t.read);

// ---------------------------------------------------------------------------------------------------------------------
// The conversation view

export type CaseState = 'Pågår' | 'Vunnen' | 'Avslutad';
export const caseState = (t: Pick<Thread, 'status' | 'case'>): CaseState => (t.case?.completedAt ? 'Avslutad' : t.status === 'vunnen' ? 'Vunnen' : 'Pågår');

/** "Elcentral #1002": a case's short name in tags and pickers. */
export const caseName = (t: Pick<Thread, 'job' | 'case' | 'q'>) => `${caseTitle(t)}${t.q?.nr ? ` #${t.q.nr}` : ''}`;

export interface ConversationMessage { message: Message; thread: Thread; caseIds: string[] }
export interface ConversationView {
  id: string;
  /** In the order the customer started them (first message), then by id. */
  cases: Thread[];
  /** Every case's messages in time order; a customer message carries the cases it concerns (stored case first). */
  messages: ConversationMessage[];
  /** The case whose draft the conversation shows (cross-step rule 3: where the newest customer message is stored). */
  drafting: Thread;
}

const firstAt = (t: Thread) => t.msgs.reduce((min, m) => (m.sentAt && m.sentAt < min ? m.sentAt : min), '￿');

type CaseDraft = { text: string; manual?: boolean | undefined; edited?: boolean | undefined; warn?: readonly string[] | undefined; busy?: boolean | undefined } | undefined;
/** A draft that counts as a reply in progress: text, a person's or the AI's work, or warnings. */
export const caseHasDraft = (d: CaseDraft): boolean => Boolean(d && (d.text.trim() || d.manual || d.edited || d.warn?.length || d.busy));
/** No case of the conversation has a reply in progress (a reply was sent and only the box for own text is left). */
export const noReplyInProgress = (view: Pick<ConversationView, 'cases'> | null, drafts: Readonly<Record<string, CaseDraft>>): boolean =>
  Boolean(view && !view.cases.some(c => caseHasDraft(drafts[c.id])));

/** Null without conversation data for t: the view is today's. */
export function conversationView(
  threads: readonly Thread[],
  t: Thread,
  drafts: Readonly<Record<string, { text: string; manual?: boolean | undefined; edited?: boolean | undefined; warn?: readonly string[] | undefined; busy?: boolean | undefined } | undefined>> = {},
): ConversationView | null {
  if (!t.case?.conversation) return null;
  const cases = conversationCases(threads, t).slice().sort((a, b) => firstAt(a).localeCompare(firstAt(b)) || a.id.localeCompare(b.id));
  const linkedTo = new Map<string, string[]>();
  for (const c of cases) for (const l of c.case?.conversation?.links ?? []) linkedTo.set(l.messageId, [...(linkedTo.get(l.messageId) ?? []), c.id]);
  const order = new Map(cases.map((c, i) => [c.id, i]));
  const entries: (ConversationMessage & { n: number })[] = [];
  let n = 0;
  for (const c of cases) {
    for (const m of c.msgs) {
      const linked = m.from === 'kund' && m.id ? (linkedTo.get(m.id) ?? []).filter(id => id !== c.id).sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)) : [];
      entries.push({ message: m, thread: c, caseIds: m.from === 'kund' ? [c.id, ...linked] : [], n: n++ });
    }
  }
  // Stable: the same time keeps each case's own order.
  entries.sort((a, b) => (a.message.sentAt ?? '').localeCompare(b.message.sentAt ?? '') || a.n - b.n);
  let newestCustomer: Thread | null = null;
  for (const e of entries) if (e.message.from === 'kund') newestCustomer = e.thread;
  const hasDraft = (c: Thread) => caseHasDraft(drafts[c.id]);
  // A case without a draft of its own does not hide another case's draft (a person's text, a reply in progress).
  const drafting = newestCustomer && (hasDraft(newestCustomer) || !cases.some(hasDraft))
    ? newestCustomer
    : cases.filter(hasDraft).sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''))[0] ?? newestCustomer ?? t;
  return { id: t.case.conversation.id, cases, messages: entries.map(({ n: _n, ...e }) => e), drafting };
}

/** The other cases a message can be moved to or linked with: not the one it is stored in, never a completed one. */
export function caseTargets(view: ConversationView, entry: ConversationMessage) {
  const others = view.cases.filter(c => c.id !== entry.thread.id && !c.case?.completedAt);
  return {
    move: others,
    linkOn: others.filter(c => !entry.caseIds.includes(c.id)),
    linkOff: view.cases.filter(c => c.id !== entry.thread.id && entry.caseIds.includes(c.id)),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Facts borrowed from the customer's earlier cases (step 3, supabase/functions/_shared/case-background.ts, saved in
// threads.interpretation.borrowed_facts). Shown only on demand, read-only, in the case's details ("Från tidigare
// ärenden"); nothing to act on. The facts step 3 used also stand as info lines with this prefix in the case's facts;
// while the section shows, those lines are left out of "Uppgifter" so nothing shows twice.

export const BORROWED_PREFIX = 'Hämtat från tidigare ärende: ';
export interface BorrowedFact { id: string; text: string; threadId: string | null; quoteNr: string | null; origin: 'arende' | 'kundkort'; date: string | null }

const BORROWED_STATES: readonly string[] = ['galler', 'kontrollera', 'samma_plats', 'motsagd'];
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * Step 3's borrowed_facts, checked defensively: anything that is not an array gives none, an entry that does not have
 * step 3's shape is dropped, and a fact the customer contradicted ('motsagd') is never shown.
 */
export function readBorrowedFacts(value: unknown): BorrowedFact[] {
  if (!Array.isArray(value)) return [];
  const out: BorrowedFact[] = [];
  for (const v of value) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const f = v as Record<string, unknown>;
    const id = str(f['id']), text = str(f['text']), state = f['state'], origin = f['origin'];
    if (!id || !text || f['source'] !== 'hämtat' || typeof state !== 'string' || !BORROWED_STATES.includes(state) || state === 'motsagd') continue;
    if (origin !== 'arende' && origin !== 'kundkort') continue;
    if (f['scope'] !== 'kund' && f['scope'] !== 'plats') continue;
    if (['thread_id', 'quote_nr', 'source_date'].some(key => f[key] !== null && f[key] !== undefined && typeof f[key] !== 'string')) continue;
    const date = str(f['source_date']);
    out.push({ id, text, threadId: str(f['thread_id']), quoteNr: str(f['quote_nr']), origin: origin as BorrowedFact['origin'], date: date && Number.isFinite(Date.parse(date)) ? date : null });
  }
  return out;
}

/** "från #1004 Uttag och laddbox" (the quote number and/or the source case's title), "från kundkortet", or null. */
export function borrowedSource(fact: Pick<BorrowedFact, 'threadId' | 'quoteNr' | 'origin'>, threads: readonly Pick<Thread, 'id' | 'job' | 'case' | 'q'>[]): string | null {
  if (fact.origin === 'kundkort') return 'från kundkortet';
  const source = fact.threadId ? threads.find(t => t.id === fact.threadId) : undefined;
  const nr = fact.quoteNr ?? source?.q?.nr ?? null;
  const parts = [nr ? `#${nr}` : null, source ? caseTitle(source) : null].filter(Boolean);
  return parts.length ? `från ${parts.join(' ')}` : null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
/** "10 jan 2026", or null without a date. */
export function borrowedDate(fact: Pick<BorrowedFact, 'date'>): string | null {
  const at = fact.date ? new Date(fact.date) : null;
  return at && Number.isFinite(at.getTime()) ? `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}` : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Actions: the server functions' answers and their Swedish words

export type CaseChoice = 'samma' | 'eget' | 'fraga';
export type CaseRefusal =
  | 'has_quotes' | 'busy' | 'ai_busy' | 'completed' | 'other_conversation' | 'nothing_left' | 'already'
  | 'not_found' | 'missing' | 'failed';
export type CaseActionResult =
  | { ok: true; action: 'move' | 'link_on' | 'link_off' | 'new_case' | CaseChoice; threadId: string | null }
  | { ok: false; reason: CaseRefusal };

/** A database refusal as a reason. 'AI busy' is checked before 'Busy'. */
export function caseRefusal(error: { code?: string | undefined; message?: string | undefined } | null | undefined): CaseRefusal {
  const code = error?.code ?? '';
  if (['42883', 'PGRST202', '42P01', 'PGRST205'].includes(code)) return 'missing';
  const m = error?.message ?? '';
  if (/Has quotes/i.test(m)) return 'has_quotes';
  if (/AI busy/i.test(m)) return 'ai_busy';
  if (/Busy/i.test(m)) return 'busy';
  if (/Case completed/i.test(m)) return 'completed';
  if (/Not same conversation|Different conversation/i.test(m)) return 'other_conversation';
  if (/Nothing to split/i.test(m)) return 'nothing_left';
  if (/Already chosen/i.test(m)) return 'already';
  if (/Not allowed|Invalid/i.test(m)) return 'not_found';
  return 'failed';
}

export const CASE_REFUSAL_TEXT: Record<CaseRefusal, string> = {
  has_quotes: 'Det nya jobbet har redan en offert eller ett samtal och kan inte läggas i samma offert.',
  busy: 'Ett meddelande skickas just nu. Försök igen om en stund.',
  ai_busy: 'Vänta tills AI:n är klar.',
  completed: 'Ärendet är avslutat och kan inte ändras.',
  other_conversation: 'Ärendet hör till en annan konversation.',
  nothing_left: 'Ärendet behöver ha kvar minst ett meddelande från kunden.',
  already: 'Valet är redan gjort.',
  not_found: 'Meddelandet eller ärendet hittades inte.',
  missing: 'Ärenden är inte på för ditt företag.',
  failed: 'Ändringen kunde inte sparas. Försök igen.',
};

const DONE_TEXT: Record<Extract<CaseActionResult, { ok: true }>['action'], string> = {
  move: 'Meddelandet är flyttat. AI:n läser båda ärendena igen.',
  link_on: 'Meddelandet gäller nu också det ärendet.',
  link_off: 'Meddelandet gäller inte längre det ärendet.',
  new_case: 'Ett nytt ärende är skapat av meddelandet.',
  samma: 'Jobbet ligger nu i samma offert.',
  eget: 'Jobbet är ett eget ärende.',
  fraga: 'Svaret frågar kunden hur jobbet ska hanteras.',
};

export function caseActionMessage(result: CaseActionResult): string {
  return result.ok ? DONE_TEXT[result.action] : CASE_REFUSAL_TEXT[result.reason];
}

/** Everything the views say (Swedish, no en dash), kept here so a test can check the wording rules. */
export const CASE_TEXT = {
  labels: 'Ärenden i konversationen',
  menu: 'Mer för meddelandet',
  move: 'Flytta till ärende…',
  linkOn: 'Gäller också…',
  linkOff: 'Gäller inte…',
  newCase: 'Nytt ärende av detta meddelande',
  moveTitle: 'Flytta till ärende',
  moveNote: 'Bara det här meddelandet flyttas. AI:n läser båda ärendena igen.',
  linkOnTitle: 'Meddelandet gäller också',
  linkOnNote: 'Meddelandet stannar där det är och räknas också till det valda ärendet.',
  linkOffTitle: 'Meddelandet gäller inte',
  linkOffNote: 'Kopplingen tas bort. Meddelandet stannar där det är.',
  newCaseTitle: 'Nytt ärende av meddelandet?',
  newCaseNote: 'Bara det här meddelandet blir ett nytt ärende i samma konversation. AI:n läser det nya ärendet.',
  confirm: 'Spara',
  cancel: 'Avbryt',
  concerns: 'Gäller',
  replyingTo: 'Svarar på',
  quote: (nr: string) => `Offert #${nr}`,
  choiceTitle: (job: string) => `Kunden nämner ett nytt jobb: ${job}`,
  choiceNote: 'Välj hur jobbet ska hanteras innan priset skickas. Inget skickas förrän du har valt.',
  choiceAsked: 'Svaret frågar kunden om jobbet ska vara i samma offert eller ett eget ärende.',
  // IP-H (IR 6): the choice waits while the AI works on the conversation (a merge is refused while a job runs).
  choiceBusy: 'AI arbetar, vänta.',
  same: 'Lägg i samma offert',
  own: 'Eget ärende',
  ask: 'Fråga kunden',
  choiceRegion: 'Nytt jobb i konversationen',
  borrowedTitle: 'Från tidigare ärenden',
} as const;

/** The quote drawer's row of quotes: one entry per case of the conversation that has a quote; empty with fewer than two. */
export function quoteTabs(view: Pick<ConversationView, 'cases'> | null, openId: string): { id: string; label: string; current: boolean }[] {
  const withQuote = (view?.cases ?? []).filter(c => c.q?.nr);
  if (withQuote.length < 2) return [];
  return withQuote.map(c => ({ id: c.id, label: `${caseTitle(c)} · #${c.q?.nr ?? ''}`, current: c.id === openId }));
}
/** The conversation's reply belongs to another case than the open quote's: this quote cannot be attached to it. */
export function replyElsewhere(view: Pick<ConversationView, 'drafting'> | null, openId: string): Thread | null {
  return view && view.drafting.id !== openId ? view.drafting : null;
}

export type ConversationQuote = { id: string; nr: string; quote: NonNullable<Thread['q']>; state: 'Utkast' | 'Skickad' | 'Vunnen' | 'Avslutad' };
/**
 * The quotes of t's conversation for its card in the customer overview: those not won first, won ones to the right.
 * Empty with fewer than two quotes: the card then shows its one quote as today.
 */
export function conversationQuotes(threads: readonly Thread[], t: Thread): ConversationQuote[] {
  if (!t.case?.conversation) return [];
  const sent = (c: Thread) => c.msgs.some(m => m.from !== 'kund' && m.from !== 'sys' && Boolean(m.quote));
  const rows = conversationCases(threads, t).flatMap((c): ConversationQuote[] => c.q?.nr
    ? [{ id: c.id, nr: c.q.nr, quote: c.q, state: c.case?.completedAt ? 'Avslutad' : c.status === 'vunnen' ? 'Vunnen' : sent(c) ? 'Skickad' : 'Utkast' }] : []);
  if (rows.length < 2) return [];
  const done = (r: ConversationQuote) => (r.state === 'Vunnen' || r.state === 'Avslutad' ? 1 : 0);
  return rows.map((r, i) => ({ r, i })).sort((a, b) => done(a.r) - done(b.r) || a.i - b.i).map(x => x.r);
}
