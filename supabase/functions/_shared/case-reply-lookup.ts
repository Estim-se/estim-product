// Database reads behind one reply per conversation (CASES, step 4 of #362; rules in case-reply.ts). write-reply calls
// these only while CASES covers the thread's channel. A missing table or function (docs/channels/case-conversations.sql
// not applied yet) answers "no conversation" and write-reply runs exactly as before; any other failed read answers
// 'failed' or failed: true, and write-reply then writes its draft as today with a warning for a person. Nothing here
// throws.
import type { Quote } from './calc.ts';
import { otherCase, type CaseChoiceState, type CaseMessage, type OtherCase } from './case-reply.ts';
import type { CaseLink } from './case-view.ts';
import { leaveAsSent, quoteSentToCustomer } from './person-draft.ts';

// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the Edge client and the tests' fakes share this module
type Db = { from: (table: string) => any };
type Err = { code?: unknown } | null | undefined;

/** PostgREST and Postgres codes of a table or function that does not exist (yet). */
const missing = (e: Err) => ['PGRST202', 'PGRST205', '42883', '42P01'].includes(String(e?.code ?? ''));

export interface CaseConversation { members: string[]; newest: CaseMessage | null }

/**
 * The cases of this thread's conversation and the conversation's newest customer message (in the order the
 * conversation loader uses). null: the thread is a conversation of its own (no row, missing table); 'failed': a read
 * failed.
 */
export async function loadCaseConversation(db: Db, companyId: string, threadId: string): Promise<CaseConversation | null | 'failed'> {
  try {
    const row = await db.from('case_conversations').select('conversation_id').eq('company_id', companyId).eq('thread_id', threadId).maybeSingle();
    if (row.error) return missing(row.error) ? null : 'failed';
    const conversation = row.data?.conversation_id;
    if (typeof conversation !== 'string' || !conversation) return null;
    const rows = await db.from('case_conversations').select('thread_id').eq('company_id', companyId).eq('conversation_id', conversation);
    if (rows.error || !Array.isArray(rows.data)) return 'failed';
    const members = [...new Set([threadId, ...rows.data.map((r: { thread_id?: unknown } | null) => r?.thread_id).filter((id: unknown): id is string => typeof id === 'string' && id !== '')])];
    if (members.length < 2) return null;
    const newest = await db.from('messages').select('id,thread_id,text').eq('company_id', companyId).in('thread_id', members)
      .eq('delivery_status', 'sent').eq('from', 'kund')
      .order('sent_at', { ascending: false }).order('created_at', { ascending: false }).order('id', { ascending: false })
      .limit(1).maybeSingle();
    if (newest.error) return 'failed';
    const m = newest.data as { id?: unknown; thread_id?: unknown; text?: unknown } | null;
    return { members, newest: m && typeof m.id === 'string' && typeof m.thread_id === 'string'
      ? { id: m.id, thread_id: m.thread_id, text: typeof m.text === 'string' ? m.text : '' } : null };
  } catch {
    return 'failed';
  }
}

export interface CaseChoice { state: CaseChoiceState; parentNr: string | null }

/** The craftsman's choice for this case (case_choices). null: none, or the table is missing. */
export async function loadCaseChoice(db: Db, companyId: string, threadId: string): Promise<CaseChoice | null | 'failed'> {
  try {
    const row = await db.from('case_choices').select('state,parent_thread_id').eq('company_id', companyId).eq('thread_id', threadId).maybeSingle();
    if (row.error) return missing(row.error) ? null : 'failed';
    const state = row.data?.state;
    if (state !== 'vantar' && state !== 'fraga' && state !== 'eget') return row.data ? 'failed' : null;
    let parentNr: string | null = null;
    // The question names the quote the customer already has; without it the question is asked without a number.
    if (state === 'fraga' && typeof row.data.parent_thread_id === 'string') {
      const q = await db.from('quotes').select('nr').eq('company_id', companyId).eq('thread_id', row.data.parent_thread_id)
        .order('version', { ascending: false }).limit(1).maybeSingle();
      parentNr = !q.error && typeof q.data?.nr === 'string' && q.data.nr.trim() ? q.data.nr.trim() : null;
    }
    return { state, parentNr };
  } catch {
    return 'failed';
  }
}

/** At most this many other cases are read for one reply. */
const MAX_OTHER_CASES = 5;

const asQuote = (row: Record<string, unknown> | null | undefined): Quote | null => row && typeof row['nr'] === 'string' && Array.isArray(row['lines'])
  ? { nr: row['nr'], owners: typeof row['owners'] === 'number' ? row['owners'] : 1, addOn: row['add_on'] === true, prisform: row['prisform'] as Quote['prisform'], lines: row['lines'] as Quote['lines'] }
  : null;

/**
 * The other cases the conversation's newest customer message is linked to, for the case it is stored in. Each is read
 * from its own thread and its own latest quote; nothing of the drafting case is used for them.
 */
export async function loadOtherCases(db: Db, companyId: string, threadId: string, conversation: CaseConversation): Promise<{ others: OtherCase[]; failed: boolean }> {
  const newest = conversation.newest;
  if (!newest || newest.thread_id !== threadId) return { others: [], failed: false };
  try {
    const res = await db.from('case_message_links').select('message_id,thread_id,evidence,linked_by').eq('company_id', companyId).eq('message_id', newest.id);
    if (res.error) return { others: [], failed: !missing(res.error) };
    const links: CaseLink[] = (Array.isArray(res.data) ? res.data : []).flatMap((l: Record<string, unknown> | null) =>
      l && typeof l['thread_id'] === 'string' && typeof l['message_id'] === 'string' && ['rule', 'ai', 'person'].includes(String(l['linked_by']))
        ? [{ message_id: l['message_id'], thread_id: l['thread_id'], linked_by: l['linked_by'] as CaseLink['linked_by'],
          evidence: Array.isArray(l['evidence']) ? l['evidence'].filter((e): e is string => typeof e === 'string') : [] }]
        : []);
    const ids = [...new Set(links.map(l => l.thread_id))].filter(id => id !== threadId && conversation.members.includes(id));
    let failed = ids.length > MAX_OTHER_CASES;
    const others: OtherCase[] = [];
    for (const id of ids.slice(0, MAX_OTHER_CASES)) {
      const [thread, quote, sent] = await Promise.all([
        db.from('threads').select('id,job,status,interpretation').eq('company_id', companyId).eq('id', id).maybeSingle(),
        db.from('quotes').select('nr,owners,add_on,prisform,lines').eq('company_id', companyId).eq('thread_id', id).order('version', { ascending: false }).limit(1).maybeSingle(),
        quoteSentToCustomer(db, companyId, id),
      ]);
      if (thread.error || !thread.data || quote.error) { failed = true; continue; }
      const c = otherCase({ thread: thread.data, quote: asQuote(quote.data), quoteSent: sent, newest, links });
      if (c) others.push(c);
    }
    return { others, failed };
  } catch {
    return { others: [], failed: true };
  }
}

/**
 * A case whose newest customer message is answered in another case writes nothing; its thread goes back to "skickad"
 * when a quote already reached the customer, otherwise to "svar" (its own quote still waits for the craftsman). A won
 * case stays "vunnen". False when the job is no longer running or the status could not be saved.
 */
export async function leaveForOtherCase(db: Db, args: { companyId: string; threadId: string; jobId?: string | undefined }): Promise<boolean> {
  const status = { ...args, keepWon: true };
  if (await quoteSentToCustomer(db, args.companyId, args.threadId)) return leaveAsSent(db, status);
  try {
    if (args.jobId) {
      const job = await db.from('ai_jobs').select('state').eq('id', args.jobId).single();
      if (job.data?.state !== 'running') return false;
    }
    const saved = await db.from('threads').update({ status: 'svar' }).eq('id', args.threadId).eq('company_id', args.companyId).neq('status', 'vunnen');
    return !saved.error;
  } catch {
    return false;
  }
}
