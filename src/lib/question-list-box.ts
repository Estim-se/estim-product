// Browser side of the question list (flag QUESTION_LIST, parts email and whatsapp; docs/feature-flags.md). The list
// itself lives in threads.interpretation.question_list and is kept by interpret-request; loadWorkspace passes the
// lists only while the flag is on for a channel here (src/lib/question-list.server.ts). Everything here is pure and
// read-only: the box "Frågor till kunden" never changes the draft, starts no AI job and sends nothing.
import { featurePartVisible } from './feature-flag';
import { threadChannel } from '../../supabase/functions/_shared/feature-flag';
import {
  craftsmanNotices, readQuestionList, type QuestionList, type QuestionStatus, type TrackedQuestion,
} from '../../supabase/functions/_shared/question-list';
import { requestSentences, sameQuestion } from '../../supabase/functions/_shared/whatsapp-reply-policy';

export const QUESTION_LIST_FLAG = 'QUESTION_LIST' as const;

/** Per thread id the stored list, only threads whose list has items; null when the flag is off or the read failed. */
export type QuestionLists = Record<string, QuestionList>;

export const QUESTION_STATUS_TEXT: Record<QuestionStatus, string> = {
  oppen: 'Ej ställd',
  stalld: 'Ställd',
  besvarad: 'Besvarad',
  uppskattat: 'Uppskattat',
  vet_inte: 'Kunden vet inte',
  obesvarad: 'Obesvarad',
};

/** The statuses where the customer's words are an answer (an estimate counts as one). */
const ANSWERED: QuestionStatus[] = ['besvarad', 'uppskattat', 'vet_inte'];

/** The pointer may move this many pixels between press and release and still count as a plain click. */
export const CLICK_SLOP = 4;

/**
 * Whether a click on the open box may close it: only a plain click, with no text selected and a pointer that stayed
 * where it went down. A drag that selects text keeps the box open.
 */
export function plainClickCloses(down: { x: number; y: number } | null, up: { x: number; y: number }, selectedText: string | null | undefined): boolean {
  if (selectedText && selectedText.trim()) return false;
  return !down || (Math.abs(up.x - down.x) <= CLICK_SLOP && Math.abs(up.y - down.y) <= CLICK_SLOP);
}

type WorkspaceLike = {
  data?: {
    features?: { on: string[]; parts?: Record<string, string[]>; testCompany: boolean; testCompanies: boolean } | undefined;
    questionLists?: Record<string, unknown> | null | undefined;
  } | null;
} | null | undefined;

/**
 * The list the box shows for a conversation: the flag's part for the thread's channel must be on here and the stored
 * list must have at least one question. Anything else gives null, so the box renders nothing.
 */
export function questionListFor(workspace: WorkspaceLike, thread: { id: string; ch: unknown }): QuestionList | null {
  const part = threadChannel(thread.ch);
  if (!part || !featurePartVisible(workspace, QUESTION_LIST_FLAG, part)) return null;
  const stored = workspace?.data?.questionLists?.[thread.id];
  if (!stored) return null;
  // QUESTION_CONTROL: a question a person removed is never shown (none exist while that flag was never on).
  const read = readQuestionList(stored);
  const list = read.items.some(q => q.removed) ? { items: read.items.filter(q => !q.removed) } : read;
  return list.items.length ? list : null;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The collapsed line, e.g. "Frågor till kunden: 2 besvarade, 1 väntar". */
export function questionListSummary(list: QuestionList): string {
  const n = (s: QuestionStatus) => list.items.filter(q => q.status === s).length;
  const parts = [
    n('besvarad') && count(n('besvarad'), 'besvarad', 'besvarade'),
    n('uppskattat') && count(n('uppskattat'), 'uppskattad', 'uppskattade'),
    n('stalld') && `${n('stalld')} väntar`,
    n('oppen') && count(n('oppen'), 'ej ställd', 'ej ställda'),
    n('vet_inte') && `${n('vet_inte')} vet kunden inte`,
    n('obesvarad') && count(n('obesvarad'), 'obesvarad', 'obesvarade'),
  ].filter((p): p is string => Boolean(p));
  return `Frågor till kunden: ${parts.join(', ')}`;
}

/** Short single-line summary for Hem, e.g. "2 frågor öppna", "1 fråga öppen" or "Alla frågor besvarade". */
export function questionListShortSummary(list: QuestionList): string {
  const open = list.items.filter(q => q.status === 'oppen' || q.status === 'stalld').length;
  if (open > 0) return count(open, 'fråga öppen', 'frågor öppna');
  const unanswered = list.items.filter(q => q.status === 'obesvarad' || q.status === 'vet_inte').length;
  return unanswered > 0 ? count(unanswered, 'fråga utan svar', 'frågor utan svar') : 'Alla frågor besvarade';
}

export interface QuestionRow {
  id: string;
  text: string;
  status: QuestionStatus;
  statusText: string;
  /** The customer's own words: the answer, the estimate they gave, or what they wrote about not knowing. */
  answer: string | null;
  /** A likely answer the next reply confirms (the question is still asked). */
  likely: string | null;
  /** QUESTION_CONTROL: a person closed it; `answer` is then the person's own words, if any. */
  byPerson: boolean;
}

/** One row per question with its Swedish status and the customer's quoted answer where there is one. */
export function questionRows(list: QuestionList): QuestionRow[] {
  return list.items.map(q => ({
    id: q.id,
    text: q.text,
    status: q.status,
    statusText: q.by === 'person' ? 'Klar' : QUESTION_STATUS_TEXT[q.status],
    byPerson: q.by === 'person',
    answer: ANSWERED.includes(q.status) && q.evidence ? q.evidence : null,
    likely: q.status !== 'besvarad' && q.status !== 'vet_inte' && q.status !== 'uppskattat' && q.likely && q.evidence ? q.evidence : null,
  }));
}

/** What the craftsman needs to know (an estimate, unanswered after two asks, "does not know"), from the shared module. */
export function questionNotices(list: QuestionList): string[] {
  return craftsmanNotices(list);
}

/** QUESTION_CONTROL (plan item 9): the craftsman may close questions and choose the next reply, per thread channel. */
export function questionControlOn(workspace: WorkspaceLike, thread: { ch: unknown }): boolean {
  const part = threadChannel(thread.ch);
  return Boolean(part) && featurePartVisible(workspace, 'QUESTION_CONTROL', part!);
}

/** A question the craftsman can still act on: not yet answered by the customer or closed by a person. */
export function questionOpen(status: QuestionStatus): boolean {
  return status === 'oppen' || status === 'stalld' || status === 'obesvarad' || status === 'vet_inte';
}

/** With QUESTION_CONTROL: every question is closed, so the folded box says "Alla frågor besvarade". */
export function allQuestionsClosed(list: QuestionList): boolean {
  return list.items.every(q => !questionOpen(q.status));
}

/** With QUESTION_CONTROL the box is gone once the quote reached the customer (a sent message carrying the quote). */
export function quoteSent(messages: readonly { from: string; quote?: unknown }[]): boolean {
  return messages.some(m => m.from !== 'kund' && m.from !== 'sys' && Boolean(m.quote));
}

export const QUESTION_CONTROL_TEXT = {
  allDone: 'Alla frågor besvarade',
  done: 'Markera som besvarad', remove: 'Ta bort frågan', answer: 'Skriv svaret själv',
  save: 'Spara svar', cancel: 'Avbryt',
  askAgain: 'Fråga kunden igen', priceAnyway: 'Skicka offerten ändå',
  // IP-H (IR 2, IR 3): the next-reply buttons say what they do and why they cannot be used right now.
  askFirst: 'Ställ frågorna i svaret', priceNow: 'Ange pris nu', priceWithout: 'Ge pris utan svaren',
  whyBusy: 'AI arbetar, vänta.', whyNoReply: 'Kunden har inte svarat ännu.',
  whyInDraft: 'Frågorna står redan i utkastet.', whyNothing: 'Inga frågor att ställa just nu.',
  busy: 'AI:n arbetar med konversationen. Försök igen om en stund.',
  missing: 'Det gick inte att spara. Funktionen är inte aktiverad i databasen ännu.',
  failed: 'Det gick inte att spara. Försök igen.',
} as const;

export function questionEditError(reason: string): string {
  return reason === 'busy' ? QUESTION_CONTROL_TEXT.busy : reason === 'missing' ? QUESTION_CONTROL_TEXT.missing : QUESTION_CONTROL_TEXT.failed;
}

/** Messages as the conversation shows them, oldest first. */
type ButtonMessage = { from: string; sentAt?: string | undefined };

const at = (value: string | null | undefined) => (typeof value === 'string' ? Date.parse(value) : NaN);

/** The customer wrote after the question was last asked (the server's rule in replyPlan, on the shown sent times). */
function customerWroteSince(q: Pick<TrackedQuestion, 'asked_at'>, messages: readonly ButtonMessage[]): boolean {
  const asked = at(q.asked_at);
  return Number.isFinite(asked) && messages.some(m => m.from === 'kund' && at(m.sentAt) > asked);
}

/** The question already stands in the draft, so asking for it would only rewrite the same text. */
function inDraft(question: string, draftText: string | null | undefined): boolean {
  return Boolean(draftText?.trim()) && requestSentences(draftText!).some(s => sameQuestion(s, question) || sameQuestion(question, s));
}

/**
 * QUESTION_CONTROL (IP-H, IR 2): what "Fråga kunden igen" can do for this reply. A reminder needs a question the server
 * settled as unanswered (`obesvarad`), or one asked (`stalld`) that the customer wrote after without answering; a
 * never-asked question (`oppen`) not already in the draft is asked for the first time ("Ställ frågorna i svaret").
 * `vet_inte` and `uppskattat` are closed on the server and never count. Pure.
 */
export function askEligible(list: QuestionList, messages: readonly ButtonMessage[], draftText: string | null | undefined) {
  const remind = list.items.filter(q => q.status === 'obesvarad' || (q.status === 'stalld' && customerWroteSince(q, messages)));
  const first = list.items.filter(q => q.status === 'oppen' && !inDraft(q.text, draftText));
  return { remind, first };
}

export interface QuestionButton { label: string; enabled: boolean; reason: string | null }

/**
 * The "Fråga kunden igen" button of the box. Every placement (the draft's button row, the older composer and phone
 * view) renders the box, so they share it. Disabled with a reason instead of a click that silently does nothing: the
 * AI is working, the company wrote last (the store refuses an AI reply then), or nothing is eligible.
 */
export function askButton(list: QuestionList, messages: readonly ButtonMessage[], draftText: string | null | undefined, ctx: { busy: boolean; aiAllowed: boolean }): QuestionButton {
  const T = QUESTION_CONTROL_TEXT;
  const { remind, first } = askEligible(list, messages, draftText);
  const label = remind.length || !first.length ? T.askAgain : T.askFirst;
  if (ctx.busy) return { label, enabled: false, reason: T.whyBusy };
  if (!ctx.aiAllowed) return { label, enabled: false, reason: T.whyNoReply };
  if (remind.length || first.length) return { label, enabled: true, reason: null };
  const waiting = list.items.some(q => q.status === 'stalld');
  const drafted = list.items.some(q => q.status === 'oppen');
  return { label, enabled: false, reason: waiting ? T.whyNoReply : drafted ? T.whyInDraft : T.whyNothing };
}

/**
 * QUESTION_CONTROL (IP-H, IR 3): the price button, labelled by readiness instead of hidden, because it is the only way
 * from the question round to the price box: "Ange pris nu" while a job item has no price (the price box follows),
 * "Ge pris utan svaren" otherwise. null (no button) while a new-job choice waits: the server holds the price back
 * until the choice is made. `priceMissing` null means not known yet (the interpretation is being read): the button
 * waits without a reason.
 * TODO(IP-F): the reply must confirm that the Edge Functions applied the choice (`applied: true`); until then a click
 * with QUESTION_CONTROL off in the Edge settings only rewrites the draft.
 */
export function priceButton(ctx: { busy: boolean; aiAllowed: boolean; caseChoiceWaits: boolean; priceMissing: boolean | null }): QuestionButton | null {
  const T = QUESTION_CONTROL_TEXT;
  if (ctx.caseChoiceWaits) return null;
  const label = ctx.priceMissing ? T.priceNow : T.priceWithout;
  if (ctx.busy) return { label, enabled: false, reason: T.whyBusy };
  if (!ctx.aiAllowed) return { label, enabled: false, reason: T.whyNoReply };
  if (ctx.priceMissing === null) return { label, enabled: false, reason: null };
  return { label, enabled: true, reason: null };
}

/**
 * The progress counter "2/3" in the draft's button row. With QUESTION_CONTROL a "Kunden vet inte" counts as answered,
 * as it does on the server; without it the count is today's (everything that is not open).
 */
export function answeredCount(list: QuestionList, control: boolean): number {
  return list.items.filter(q => (control ? ANSWERED.includes(q.status) : !questionOpen(q.status))).length;
}
