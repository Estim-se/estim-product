// Cases in the app, step 11a (flag CASES, part per channel; docs/channels/thread-cases-display.md). Browser-safe and
// pure. loadWorkspace reads thread_cases only while CASES covers a channel here (src/lib/thread-cases.server.ts) and
// the store gives `case` only to threads of a covered channel, so with the flag off, the table missing or a WhatsApp
// thread, nothing here shows and every list looks as today.
import type { Thread } from '@/data/inbox';
import { featurePartVisible } from './feature-flag';
import { channelOn, threadChannel, type PartOf } from '../../supabase/functions/_shared/feature-flag';
import { conversationIndex, type CaseConversation, type CaseConversationsRead } from './case-conversations';

export type CaseKind = 'huvud' | 'tillagg' | 'uppfoljning';

/** The columns loadWorkspace reads (only rows that carry something to show: an add-on, a follow-up or a completion). */
export const THREAD_CASE_COLUMNS = 'thread_id,kind,parent_thread_id,related_thread_id,completed_at';
export interface ThreadCaseRow {
  thread_id: string;
  kind: string;
  parent_thread_id: string | null;
  related_thread_id: string | null;
  completed_at: string | null;
}

/** A thread's case. Present on a Thread only while CASES covers its channel; no row means an ordinary open job. */
export interface ThreadCase {
  kind: CaseKind;
  parentId: string | null;
  relatedId: string | null;
  completedAt: string | null;
  /** Step 5: the thread's conversation, only when case_conversations, case_message_links and case_choices were read. */
  conversation?: CaseConversation | undefined;
}

const KINDS: readonly string[] = ['huvud', 'tillagg', 'uppfoljning'];

export function toThreadCase(row: ThreadCaseRow | undefined): ThreadCase {
  const kind = row && KINDS.includes(row.kind) ? (row.kind as CaseKind) : 'huvud';
  return {
    kind,
    parentId: kind === 'tillagg' ? row?.parent_thread_id ?? null : null,
    relatedId: kind === 'uppfoljning' ? row?.related_thread_id ?? null : null,
    completedAt: row?.completed_at ?? null,
  };
}

/** The workspace fields the store reads: `cases` is null when nothing was read (flag off, table missing, failed read). */
export interface CasesData {
  cases?: ReadonlyArray<ThreadCaseRow> | null;
  caseChannels?: ReadonlyArray<string>;
  /** Step 5: the conversation tables; null when not read (flag off, a table missing, a failed read). */
  caseConversations?: CaseConversationsRead | null;
}

/** Per thread id the case, for the threads of a covered channel; null when cases are off. */
export function caseIndex(data: CasesData | null | undefined): { of: (threadId: string, channel: string) => ThreadCase | undefined } | null {
  if (!data || !Array.isArray(data.cases) || !data.caseChannels?.length) return null;
  const rows = new Map(data.cases.map(row => [row.thread_id, row]));
  const channels = data.caseChannels;
  const conversation = conversationIndex(data.caseConversations);
  return {
    of: (threadId, channel) => {
      if (!channelOn(channels, channel)) return undefined;
      const c = toThreadCase(rows.get(threadId));
      return conversation ? { ...c, conversation: conversation(threadId) } : c;
    },
  };
}

type CasesWorkspace = { data?: ({ features?: { on: string[]; parts?: Record<string, string[]>; testCompany: boolean; testCompanies: boolean } | undefined } & CasesData) | null } | null | undefined;

/** Cases show in this company: CASES is on for the channel here (email unless named) and thread_cases was read (a
 * missing table means off). */
export function casesVisible(workspace: CasesWorkspace, ch: unknown = 'email'): boolean {
  const part = threadChannel(ch);
  return part !== null && featurePartVisible(workspace, 'CASES', part as PartOf<'CASES'>) && Array.isArray(workspace?.data?.cases);
}

type CaseThread = Pick<Thread, 'id' | 'status'> & { case?: ThreadCase | undefined; q?: Thread['q'] };

export const isCompletedCase = (t: { case?: ThreadCase | undefined }) => Boolean(t.case?.completedAt);

/** "Markera som avslutad" is offered on a won case that is not completed yet. */
export const canCompleteCase = (t: CaseThread) => Boolean(t.case) && t.status === 'vunnen' && !t.case?.completedAt;

/** The add-on's parent thread id, or null for anything else. */
export const addOnParentId = (t: { case?: ThreadCase | undefined }) => (t.case?.kind === 'tillagg' ? t.case.parentId : null);

/** The parent's quote number for an add-on thread in the browser, or null. */
export function addOnParentQuoteNr(t: { case?: ThreadCase | undefined }, threads: ReadonlyArray<CaseThread>): string | null {
  const id = addOnParentId(t);
  if (!id) return null;
  const nr = threads.find(x => x.id === id)?.q?.nr;
  return typeof nr === 'string' && nr.trim() ? nr.trim() : null;
}

/** "Tillägg till offert #1002" for an add-on quote's PDF, portal and mail card; null when absent. */
export function addOnQuoteLabel(parentQuoteNr: string | null | undefined): string | null {
  const nr = typeof parentQuoteNr === 'string' ? parentQuoteNr.trim() : '';
  return nr ? `Tillägg till offert #${nr}` : null;
}

/**
 * "Tillägg till #1002" (an add-on, the parent's quote number) or "Gäller tidigare jobb #1007" (a new job about a
 * completed one), with the thread it links to. Without a number (no quote) the words stand alone; a linked thread
 * that is not in the list (hidden or removed) gives the label without a link.
 */
export function caseLabel(t: { case?: ThreadCase | undefined }, threads: ReadonlyArray<CaseThread>): { text: string; targetId: string | null } | null {
  const c = t.case;
  if (!c || c.kind === 'huvud') return null;
  const id = c.kind === 'tillagg' ? c.parentId : c.relatedId;
  const target = id ? threads.find(x => x.id === id) : undefined;
  const nr = target?.q?.nr ? ` #${target.q.nr}` : '';
  const text = c.kind === 'tillagg' ? (nr ? `Tillägg till${nr}` : 'Tillägg till tidigare jobb') : `Gäller tidigare jobb${nr}`;
  return { text, targetId: target ? target.id : null };
}

export const COMPLETE_CASE_TEXTS = {
  action: 'Markera som avslutad',
  title: 'Markera ärendet som avslutat?',
  description: 'Ärendet låses och kan inte öppnas igen. Nya meddelanden från kunden om det här jobbet blir ett nytt ärende kopplat till det.',
  busy: 'Avslutar…',
  done: 'Avslutad',
} as const;

export type CompleteCaseResult =
  | { ok: true; completedAt: string | null; already: boolean }
  | { ok: false; reason: 'not_found' | 'not_won' | 'channel' | 'missing' | 'failed' };

export function completeCaseMessage(result: CompleteCaseResult): string {
  if (result.ok) return result.already ? 'Ärendet var redan avslutat.' : 'Ärendet är avslutat.';
  switch (result.reason) {
    case 'not_won': return 'Bara ett vunnet ärende kan avslutas.';
    case 'not_found': return 'Ärendet hittades inte.';
    case 'channel': return 'Det här ärendet kan inte avslutas här.';
    case 'missing': return 'Ärenden är inte på för ditt företag.';
    default: return 'Ärendet kunde inte avslutas. Försök igen.';
  }
}

/** The answer of estim_case_complete ({thread_id, completed_at, already}). */
export function parseCompleteAnswer(data: unknown): CompleteCaseResult {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: 'failed' };
  const d = data as Record<string, unknown>;
  return { ok: true, completedAt: typeof d['completed_at'] === 'string' ? d['completed_at'] : null, already: d['already'] === true };
}
