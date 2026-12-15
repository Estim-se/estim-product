// Cases on the app server, step 11a (flag CASES; SQL in docs/channels/thread-cases.sql, rules in src/lib/thread-cases.ts).
// - readThreadCases: loadWorkspace's read under the caller's RLS, made only while CASES covers a channel here.
// - completeCaseForThread: "Markera som avslutad", under the caller's own session (estim_case_complete checks the
//   company and the won status again inside the database).
// - caseParentQuoteNr: the parent's quote number for an add-on quote's PDF and mail card (service role, per company).
// A missing table or function means off; a failed read shows nothing extra and never fails the caller.
import type { SupabaseClient } from '@supabase/supabase-js';
import { channelOn, type FeatureChannel, type PartOf } from '../../supabase/functions/_shared/feature-flag';
import { featurePartsForCompany, requireFeaturePart } from './test-company.server';
import { THREAD_CASE_COLUMNS, parseCompleteAnswer, type CompleteCaseResult, type ThreadCaseRow } from './thread-cases';

type Env = Record<string, string | undefined>;
type Result = { data: unknown; error: { code?: string; message?: string } | null };
const MISSING_TABLE = new Set(['42P01', 'PGRST205']);
const MISSING_FUNCTION = new Set(['42883', 'PGRST202']);

/**
 * The company's case rows that carry something to show (an add-on, a follow-up or a completion), or null: the table
 * is missing (SQL not applied) or the read failed. Ordinary open jobs (kind huvud, not completed) are not read.
 */
export async function readThreadCases(db: unknown, companyId: string): Promise<ThreadCaseRow[] | null> {
  try {
    const read = (await (db as SupabaseClient)
      .from('thread_cases')
      .select(THREAD_CASE_COLUMNS)
      .eq('company_id', companyId)
      .or('kind.neq.huvud,completed_at.not.is.null')) as Result;
    if (read.error) {
      if (!MISSING_TABLE.has(read.error.code ?? '')) console.warn('[thread-cases]', { stage: 'read', code: read.error.code ?? 'read-failed' });
      return null;
    }
    return Array.isArray(read.data) ? (read.data as ThreadCaseRow[]) : [];
  } catch {
    return null;
  }
}

/**
 * Marks a won case completed. The flag part for the channel is checked first (off refuses before any read); then the
 * thread must be the caller's (RLS) and of that channel. There is no undo.
 */
export async function completeCaseForThread(db: unknown, threadId: string, channel: FeatureChannel = 'email', env: Env = process.env): Promise<CompleteCaseResult> {
  await requireFeaturePart(db, 'CASES', channel as PartOf<'CASES'>, env);
  const raw = db as SupabaseClient;
  const thread = (await raw.from('threads').select('channel,status').eq('id', threadId).maybeSingle()) as Result;
  if (thread.error) {
    console.warn('[thread-cases]', { stage: 'thread', code: thread.error.code ?? 'read-failed' });
    return { ok: false, reason: 'failed' };
  }
  const row = thread.data as { channel?: unknown; status?: unknown } | null;
  if (!row) return { ok: false, reason: 'not_found' };
  if (!channelOn([channel], row.channel)) return { ok: false, reason: 'channel' };
  if (row.status !== 'vunnen') return { ok: false, reason: 'not_won' };
  const answer = (await raw.rpc('estim_case_complete', { tid: threadId })) as Result;
  if (answer.error) {
    const code = answer.error.code ?? '';
    if (MISSING_FUNCTION.has(code) || MISSING_TABLE.has(code)) return { ok: false, reason: 'missing' };
    const message = answer.error.message ?? '';
    if (/Not won/i.test(message)) return { ok: false, reason: 'not_won' };
    if (/Not allowed/i.test(message)) return { ok: false, reason: 'not_found' };
    console.warn('[thread-cases]', { stage: 'complete', code: code || 'call-failed' });
    return { ok: false, reason: 'failed' };
  }
  return parseCompleteAnswer(answer.data);
}

/**
 * For an add-on quote (thread_cases kind tillagg) the parent's latest quote number, so the PDF and the mail card say
 * "Tillägg till offert #1002". Null with CASES off for the company or the channel (no read), for any other thread, a
 * missing table or a failed read: the quote is then sent exactly as today.
 */
export async function caseParentQuoteNr(admin: unknown, companyId: string, threadId: string, channel: string, env: Env = process.env): Promise<string | null> {
  try {
    if (!channelOn(await featurePartsForCompany(admin, companyId, 'CASES', env), channel)) return null;
    const raw = admin as SupabaseClient;
    const own = (await raw.from('thread_cases').select('kind,parent_thread_id').eq('thread_id', threadId).eq('company_id', companyId).maybeSingle()) as Result;
    const row = own.data as { kind?: unknown; parent_thread_id?: unknown } | null;
    if (own.error || row?.kind !== 'tillagg' || typeof row.parent_thread_id !== 'string') return null;
    const parent = (await raw
      .from('quotes')
      .select('nr')
      .eq('thread_id', row.parent_thread_id)
      .eq('company_id', companyId)
      .order('version', { ascending: false })
      .limit(1)
      .maybeSingle()) as Result;
    const nr = (parent.data as { nr?: unknown } | null)?.nr;
    return !parent.error && typeof nr === 'string' && nr.trim() ? nr.trim() : null;
  } catch {
    return null;
  }
}
