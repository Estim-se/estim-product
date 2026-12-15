// Cases in one conversation on the app server (#362 step 5; flag CASES, part per thread channel; SQL proposed in
// docs/channels/case-conversations.sql, rules in src/lib/case-conversations.ts).
// - readCaseConversations: loadWorkspace's read under the caller's RLS, made only while CASES covers a channel here.
// - The four corrections and choices a member makes: each checks the flag part for the channel first (off refuses
//   before any read), then that the thread is the caller's (RLS) and of that channel, then calls the member function,
//   which checks the company, the conversation and what is busy again inside the database. Afterwards the AI is started
//   for the cases the change affects, as splitThread does: a queued job per case, dispatched to the existing worker.
// A missing table or function (SQL not applied) means off: no read, and 'missing' for the actions.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { FeatureChannel, PartOf } from '../../supabase/functions/_shared/feature-flag';
import { requireFeaturePart } from './test-company.server';
import {
  CASE_CHOICE_COLUMNS,
  CASE_CONVERSATION_COLUMNS,
  CASE_LINK_COLUMNS,
  caseRefusal,
  type CaseActionResult,
  type CaseBorrowedRow,
  type CaseChoice,
  type CaseChoiceRow,
  type CaseConversationRow,
  type CaseConversationsRead,
  type CaseLinkRow,
  type CaseTitleRow,
} from './case-conversations';

type Env = Record<string, string | undefined>;
type Db = SupabaseClient;
type Result = { data: unknown; error: { code?: string; message?: string } | null };
const MISSING = new Set(['42P01', 'PGRST205', '42883', 'PGRST202']);
/** Thread ids per titles read; a longer list goes in several reads so the request line stays short. */
const TITLE_CHUNK = 100;

/**
 * The company's conversation rows, message links and choices, plus the interpretation's job title of every case that
 * is in a conversation. Null when a table is missing or a read failed: the inbox is then today's. A failed title read
 * only drops the titles (the inbox then shows threads.job).
 */
export async function readCaseConversations(db: unknown, companyId: string): Promise<CaseConversationsRead | null> {
  try {
    const raw = db as Db;
    const [conversations, links, choices] = (await Promise.all([
      raw.from('case_conversations').select(CASE_CONVERSATION_COLUMNS).eq('company_id', companyId),
      raw.from('case_message_links').select(CASE_LINK_COLUMNS).eq('company_id', companyId),
      raw.from('case_choices').select(CASE_CHOICE_COLUMNS).eq('company_id', companyId),
    ])) as Result[];
    for (const read of [conversations, links, choices]) {
      if (!read?.error) continue;
      if (!MISSING.has(read.error.code ?? '')) console.warn('[case-conversations]', { stage: 'read', code: read.error.code ?? 'read-failed' });
      return null;
    }
    const rows = (r: Result | undefined) => (Array.isArray(r?.data) ? r.data : []);
    const conv = rows(conversations) as CaseConversationRow[];
    const ids = [...new Set(conv.map(r => r.thread_id).filter((id): id is string => typeof id === 'string'))];
    const titles: CaseTitleRow[] = [];
    for (let i = 0; i < ids.length; i += TITLE_CHUNK) {
      const read = (await raw.from('threads').select('id,job_title:interpretation->>job_title').eq('company_id', companyId).in('id', ids.slice(i, i + TITLE_CHUNK))) as Result;
      if (read.error) {
        console.warn('[case-conversations]', { stage: 'titles', code: read.error.code ?? 'read-failed' });
        titles.length = 0;
        break;
      }
      titles.push(...(rows(read) as CaseTitleRow[]));
    }
    // Step 3's borrowed facts, only for cases that have them; a failed read shows none.
    const borrowedRead = (await raw.from('threads').select('id,borrowed:interpretation->borrowed_facts').eq('company_id', companyId).not('interpretation->borrowed_facts', 'is', null)) as Result;
    if (borrowedRead.error) console.warn('[case-conversations]', { stage: 'borrowed', code: borrowedRead.error.code ?? 'read-failed' });
    const borrowed = borrowedRead.error ? [] : (rows(borrowedRead) as CaseBorrowedRow[]);
    return { conversations: conv, links: rows(links) as CaseLinkRow[], choices: rows(choices) as CaseChoiceRow[], titles, borrowed };
  } catch {
    return null;
  }
}

interface Part { channel: FeatureChannel }

/** The flag part first (off refuses before any read), then the thread must be the caller's and on that channel. */
async function allowed(db: Db, threadId: string, input: Part, env: Env): Promise<boolean> {
  await requireFeaturePart(db, 'CASES', input.channel as PartOf<'CASES'>, env);
  const row = (await db.from('threads').select('channel').eq('id', threadId).maybeSingle()) as Result;
  if (row.error || !row.data) return false;
  const stored = (row.data as { channel?: unknown }).channel;
  return (stored === 'wa' ? 'whatsapp' : stored) === input.channel;
}

const idOf = (data: unknown, key: string): string | null => {
  const v = data && typeof data === 'object' ? (data as Record<string, unknown>)[key] : null;
  return typeof v === 'string' ? v : null;
};

async function call(db: Db, name: string, args: Record<string, unknown>): Promise<{ data: unknown } | { refusal: CaseActionResult }> {
  const res = (await db.rpc(name, args)) as Result;
  if (res.error) {
    const reason = caseRefusal(res.error);
    if (reason === 'failed') console.warn('[case-conversations]', { stage: name, code: res.error.code ?? 'call-failed' });
    return { refusal: { ok: false, reason } };
  }
  return { data: res.data };
}

/**
 * Starts the AI for a case, as splitThread does: a queued job (the existing insert trigger binds it to the case's newest
 * customer message) dispatched to the existing worker. A case without a customer message gets no job. When the
 * dispatch fails the job is marked failed and the case is left for a manual reply, a won case staying won.
 * jobId: a job the database already queued (estim_case_new_from_message).
 */
async function startCaseAi(db: Db, threadId: string, jobId: string | null = null): Promise<void> {
  try {
    const company = (await db.rpc('my_company')) as Result;
    const cid = typeof company.data === 'string' ? company.data : null;
    if (!cid) return;
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    const admin = supabaseAdmin as unknown as Db;
    let job = jobId;
    if (!job) {
      const customer = (await db.from('messages').select('id').eq('thread_id', threadId).eq('from', 'kund').limit(1)) as Result;
      if (customer.error || !Array.isArray(customer.data) || !customer.data.length) return;
      const queued = (await admin.from('ai_jobs').insert({ company_id: cid, thread_id: threadId, interpret: true }).select('id').single()) as Result;
      job = idOf(queued.data, 'id');
      if (queued.error || !job) {
        console.warn('[case-conversations]', { stage: 'queue', code: queued.error?.code ?? 'no-job' });
        return;
      }
    }
    const { dispatchAiJob } = await import('./channel.server');
    try {
      await dispatchAiJob(job);
    } catch {
      await admin.from('ai_jobs').update({ state: 'failed' }).eq('id', job).eq('company_id', cid);
      await db.from('drafts').update({ text: '', warnings: ['AI kunde inte svara just nu'], needs_review: true }).eq('thread_id', threadId).eq('company_id', cid);
      await db.from('threads').update({ status: 'svar' }).eq('id', threadId).eq('company_id', cid).neq('status', 'vunnen');
    }
  } catch {
    console.warn('[case-conversations]', { stage: 'start-ai', code: 'failed' });
  }
}

/** "Flytta till ärende…": one customer message moves to another case of its conversation; the AI reads both again. */
export async function moveCaseMessage(db: unknown, input: Part & { threadId: string; messageId: string; targetId: string }, env: Env = process.env): Promise<CaseActionResult> {
  const raw = db as Db;
  if (!(await allowed(raw, input.threadId, input, env)) || !(await allowed(raw, input.targetId, input, env))) return { ok: false, reason: 'not_found' };
  const out = await call(raw, 'estim_case_move_message', { mid: input.messageId, target: input.targetId });
  if ('refusal' in out) return out.refusal;
  const from = idOf(out.data, 'from_thread_id') ?? input.threadId;
  await startCaseAi(raw, input.targetId);
  if (from !== input.targetId) await startCaseAi(raw, from);
  return { ok: true, action: 'move', threadId: input.targetId };
}

/** "Gäller också…" (on) and "Gäller inte…" (off): the AI reads the case the link changes again. */
export async function linkCaseMessage(db: unknown, input: Part & { threadId: string; messageId: string; caseId: string; on: boolean }, env: Env = process.env): Promise<CaseActionResult> {
  const raw = db as Db;
  if (!(await allowed(raw, input.caseId, input, env))) return { ok: false, reason: 'not_found' };
  const out = await call(raw, 'estim_case_person_link', { mid: input.messageId, tid: input.caseId, link_on: input.on });
  if ('refusal' in out) return out.refusal;
  await startCaseAi(raw, input.caseId);
  return { ok: true, action: input.on ? 'link_on' : 'link_off', threadId: null };
}

/** "Nytt ärende av detta meddelande": the message becomes a new case of the same conversation, with its queued job. */
export async function newCaseFromMessage(db: unknown, input: Part & { threadId: string; messageId: string }, env: Env = process.env): Promise<CaseActionResult> {
  const raw = db as Db;
  if (!(await allowed(raw, input.threadId, input, env))) return { ok: false, reason: 'not_found' };
  const out = await call(raw, 'estim_case_new_from_message', { mid: input.messageId });
  if ('refusal' in out) return out.refusal;
  const created = idOf(out.data, 'id');
  const job = idOf(out.data, 'job_id');
  if (!created || !job) return { ok: false, reason: 'failed' };
  await startCaseAi(raw, created, job);
  await startCaseAi(raw, idOf(out.data, 'from_thread_id') ?? input.threadId);
  return { ok: true, action: 'new_case', threadId: created };
}

/**
 * The choice box: 'samma' merges the new job into its parent's quote (the AI then reads the parent), 'eget' keeps it a
 * case of its own and 'fraga' lets the reply ask the customer (the AI reads the case again in both).
 */
export async function chooseCase(db: unknown, input: Part & { threadId: string; choice: CaseChoice }, env: Env = process.env): Promise<CaseActionResult> {
  const raw = db as Db;
  if (!(await allowed(raw, input.threadId, input, env))) return { ok: false, reason: 'not_found' };
  const out = await call(raw, 'estim_case_choose', { tid: input.threadId, choice: input.choice });
  if ('refusal' in out) return out.refusal;
  const target = input.choice === 'samma' ? idOf(out.data, 'id') : input.threadId;
  if (target) await startCaseAi(raw, target);
  return { ok: true, action: input.choice, threadId: target };
}

