// Cases: the database side shared by every channel adapter (flag CASES; rules in case-routing.ts, SQL in
// docs/channels/thread-cases.sql and docs/channels/case-conversations.sql). Reads the customer's cases with their
// kind, quotes, conversation and sent-quote state, and records a plan after the message was stored: the route of a new
// case, its conversation, the waiting choice, and the links (with an AI job) to every other case the message
// concerns. No Deno or app import: the Edge mail pipeline and the app's WhatsApp receive share it, and so do the
// tests' fake databases. A missing table or function (the SQL is not applied yet) never fails a message.

import {
  caseAnchor,
  type CaseKind,
  type CasePlan,
  type CaseSignals,
  conversationKey,
  type CustomerCase,
} from './case-routing.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the Edge client, the app's client and the tests' fakes share this module
type Db = any;
type DbError = { code?: string; message?: string } | null | undefined;

/** A table or function from the cases SQL that does not exist yet (PostgREST or Postgres code). */
export function caseSqlMissing(error: DbError): boolean {
  const code = error?.code ?? '';
  return code === 'PGRST202' || code === 'PGRST205' || code === '42883' || code === '42P01';
}

/** A thread row as the adapters read it. */
export interface CaseThreadRow { id: string; status: string; job: string | null; last_message_at: string | null }
export const CASE_THREAD_COLUMNS = 'id,status,job,last_message_at';

/** The customer's cases. conversations false: docs/channels/case-conversations.sql is not applied. */
export interface CaseLoad { cases: CustomerCase[]; conversations: boolean }

type LinkRow = { thread_id: string; kind: CaseKind; parent_thread_id: string | null; completed_at: string | null };

/** thread_cases and quote numbers of some threads. "missing" = no thread_cases table. */
async function caseDetails(db: Db, companyId: string, ids: readonly string[]): Promise<{ links: Map<string, LinkRow>; nrs: Map<string, string[]> } | 'retry' | 'missing'> {
  // Always read, also without threads: this read is how a missing thread_cases table is noticed (without an empty
  // in-list, which the real client may refuse).
  const linksQuery = db.from('thread_cases').select('thread_id,kind,parent_thread_id,completed_at').eq('company_id', companyId);
  const links = await (ids.length ? linksQuery.in('thread_id', [...ids]) : linksQuery.limit(1));
  if (links.error) return caseSqlMissing(links.error) ? 'missing' : 'retry';
  const nrs = new Map<string, string[]>();
  if (!ids.length) return { links: new Map(), nrs };
  const quotes = await db.from('quotes').select('thread_id,nr,version').eq('company_id', companyId).in('thread_id', [...ids])
    .order('version', { ascending: true });
  if (quotes.error) return 'retry';
  for (const q of (quotes.data ?? []) as { thread_id: string; nr: string | null }[]) {
    if (!q.nr) continue;
    const list = nrs.get(q.thread_id) ?? [];
    if (!list.includes(String(q.nr))) list.push(String(q.nr));
    nrs.set(q.thread_id, list);
  }
  return { links: new Map(((links.data ?? []) as LinkRow[]).map(l => [l.thread_id, l])), nrs };
}

const toCase = (r: CaseThreadRow, d: { links: Map<string, LinkRow>; nrs: Map<string, string[]> }): CustomerCase => {
  const link = d.links.get(r.id);
  return {
    id: r.id, status: r.status, quoteNrs: d.nrs.get(r.id) ?? [], completed: Boolean(link?.completed_at),
    lastActivity: r.last_message_at, kind: link?.kind ?? 'huvud', parentId: link?.parent_thread_id ?? null, job: r.job,
  };
};

/**
 * The cases of `rows` (the adapter's threads of this customer, the replied-to one included). With a verified signal
 * also their conversations (and the anchor's conversation members the adapter did not read, on `channel`) and which
 * of them wait for an answer to a sent quote. "missing" = thread_cases is not applied (today's path).
 */
export async function loadCases(
  db: Db,
  companyId: string,
  rows: readonly CaseThreadRow[],
  opts: { channel: string; signals: CaseSignals },
): Promise<CaseLoad | 'retry' | 'missing'> {
  const all = [...rows];
  const details = await caseDetails(db, companyId, all.map(r => r.id));
  if (details === 'retry' || details === 'missing') return details;
  let cases = all.map(r => toCase(r, details));
  const found = caseAnchor(opts.signals, cases);
  if (!found) return { cases, conversations: true };

  const conv = await db.from('case_conversations').select('thread_id,conversation_id').eq('company_id', companyId)
    .in('thread_id', cases.map(c => c.id));
  if (conv.error) return caseSqlMissing(conv.error) ? { cases, conversations: false } : 'retry';
  const keyOf = new Map(((conv.data ?? []) as { thread_id: string; conversation_id: string }[]).map(r => [r.thread_id, r.conversation_id]));
  cases = cases.map(c => ({ ...c, conversation: keyOf.get(c.id) ?? null }));

  if (!opts.signals.chat) {
    // Members of the anchor's conversation the adapter did not read (another address of the customer, an older thread).
    const key = keyOf.get(found.anchor.id) ?? found.anchor.id;
    const members = await db.from('case_conversations').select('thread_id').eq('company_id', companyId).eq('conversation_id', key);
    if (members.error) return 'retry';
    const extra = ((members.data ?? []) as { thread_id: string }[]).map(m => m.thread_id).filter(id => !cases.some(c => c.id === id));
    if (extra.length) {
      const more = await db.from('threads').select(CASE_THREAD_COLUMNS).eq('company_id', companyId).eq('channel', opts.channel).in('id', extra);
      if (more.error) return 'retry';
      const moreRows = (more.data ?? []) as CaseThreadRow[];
      const moreDetails = moreRows.length ? await caseDetails(db, companyId, moreRows.map(r => r.id)) : null;
      if (moreDetails === 'retry' || moreDetails === 'missing') return 'retry';
      if (moreDetails) cases = [...cases, ...moreRows.map(r => ({ ...toCase(r, moreDetails), conversation: key }))];
    }
  }

  // A sent quote the customer has not answered: the latest sent_quotes row has no decision, or the thread says so.
  const anchorKey = conversationKey(cases.find(c => c.id === found.anchor.id)!);
  const inConversation = cases.filter(c => opts.signals.chat || conversationKey(c) === anchorKey).map(c => c.id);
  const sent = await db.from('sent_quotes').select('thread_id,decision,created_at').eq('company_id', companyId)
    .in('thread_id', inConversation).order('created_at', { ascending: false });
  if (sent.error && !caseSqlMissing(sent.error)) return 'retry';
  const latest = new Map<string, { decision: string | null }>();
  for (const s of (sent.error ? [] : sent.data ?? []) as { thread_id: string; decision: string | null }[]) {
    if (!latest.has(s.thread_id)) latest.set(s.thread_id, s);
  }
  cases = cases.map(c => {
    const last = latest.get(c.id);
    const quoteOpen = c.status === 'skickad' || c.status === 'oppnad' || (last !== undefined && !last.decision);
    return inConversation.includes(c.id) ? { ...c, quoteOpen } : c;
  });
  return { cases, conversations: true };
}

/** What recording a plan did: AI jobs queued for linked cases, and whether a link could not be written. */
export interface CaseRecord { jobs: string[]; unlinked: boolean }

/**
 * Records a plan after the message was stored in `threadId` (the primary case): the new case's route
 * (estim_case_route), the conversation (estim_case_conversation_join for the cases not yet in it, then the new case),
 * the waiting choice (estim_case_choice_open) and the links (estim_case_link_message, then an AI job per linked case).
 * Failures are logged without content and leave an ordinary conversation; a link that fails is reported (unlinked).
 */
export async function recordCasePlan(
  db: Db,
  args: { companyId: string; plan: CasePlan; threadId: string; channel: string; providerMessageId: string; tag: string },
): Promise<CaseRecord> {
  const { companyId: cid, plan, threadId, tag } = args;
  const { route } = plan;
  const out: CaseRecord = { jobs: [], unlinked: false };
  const fail = (what: string) => console.error(`[${tag}] could not ${what}`);
  if (route.mode === 'new') {
    const linked = await db.rpc('estim_case_route', {
      cid, tid: threadId, target: route.target, case_kind: route.kind, routed: route.routedBy, confidence: route.confidence,
    });
    if (linked.error) fail('record case route');
  }
  const anchor = plan.conversationAnchor;
  if (anchor) {
    for (const tid of plan.joins) {
      const joined = await db.rpc('estim_case_conversation_join', { cid, tid, anchor });
      if (joined.error) fail('join case conversation');
    }
    if (route.mode === 'new' && threadId !== anchor) {
      const joined = await db.rpc('estim_case_conversation_join', { cid, tid: threadId, anchor });
      if (joined.error) fail('join case conversation');
    }
  }
  if (route.mode === 'new' && plan.choiceParent && plan.choiceParent !== threadId) {
    const choice = await db.rpc('estim_case_choice_open', { cid, tid: threadId, parent: plan.choiceParent });
    if (choice.error) fail('open case choice');
  }
  const links = plan.links.filter(l => l.caseId !== threadId);
  if (!links.length) return out;
  const stored = await db.from('messages').select('id').eq('company_id', cid).eq('thread_id', threadId)
    .eq('channel', args.channel).eq('provider_message_id', args.providerMessageId).maybeSingle();
  const mid = (stored.data as { id?: string } | null)?.id;
  if (stored.error || !mid) {
    fail('read stored message for case links');
    return { ...out, unlinked: true };
  }
  for (const link of links) {
    const res = await db.rpc('estim_case_link_message', { cid, mid, tid: link.caseId, evidence: link.evidence, linked: 'ai' });
    if (res.error) {
      fail('link message to case');
      out.unlinked = true;
      continue;
    }
    // The linked case gets its own AI job (contract rule 2); the adapter starts it. The job must never send anything
    // automatically: the insert trigger binds a job to its thread's own latest customer message, and both automatic
    // senders (estim_prepare_auto_send, estim_channel_autoreply_source) answer only a job whose incoming message is
    // a customer message of the job's own thread. So the job is inserted as not runnable ('failed', which no claim
    // takes) and then, in one update, bound to the linked message itself (stored in another case) and queued, as
    // estim_case_new_from_message restores its message. Neither sender can then match it; an old draft is never sent.
    const job = await db.from('ai_jobs').insert({ company_id: cid, thread_id: link.caseId, interpret: true, state: 'failed' }).select('id').maybeSingle();
    const jid = (job.data as { id?: string } | null)?.id;
    if (job.error || !jid) {
      fail('queue AI job for linked case');
      continue;
    }
    const bound = await db.from('ai_jobs').update({ incoming_message_id: mid, state: 'queued' }).eq('id', jid).eq('company_id', cid)
      .eq('state', 'failed').select('id').maybeSingle();
    if (bound.error || !(bound.data as { id?: string } | null)?.id) fail('bind AI job for linked case');
    else out.jobs.push(jid);
  }
  return out;
}
