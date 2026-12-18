import type { SupabaseClient } from '@supabase/supabase-js';
import type { FeatureChannel } from '../../supabase/functions/_shared/feature-flag';
import { requireFeaturePart } from './test-company.server';
import { cleanJobName, quoteJobName } from './quote-job-name';

const MISSING_TABLE = ['42P01', 'PGRST205'];
const MISSING_FUNCTION = ['PGRST202', '42883'];

/** The name a person gave the thread's quote; null when none, or when the table is missing or the read failed. */
export async function personJobName(db: unknown, companyId: string, threadId: string): Promise<string | null> {
  try {
    const row = await (db as SupabaseClient).from('quote_job_names').select('name').eq('thread_id', threadId).eq('company_id', companyId).maybeSingle();
    const name = row.error ? null : (row.data as { name?: unknown } | null)?.name;
    return typeof name === 'string' && name.trim() ? name : null;
  } catch { return null; }
}

export type QuoteJobNameView = { name: string | null; auto: string; canSave: boolean };
/** QUOTE_JOB_NAME: what the quote drawer shows: the person's name, the automatic one, and whether a name can be saved. */
export async function readQuoteJobName(db: unknown, input: { threadId: string; channel: FeatureChannel }, env: Record<string, string | undefined> = process.env): Promise<QuoteJobNameView | null> {
  await requireFeaturePart(db, 'QUOTE_JOB_NAME', input.channel, env);
  const client = db as SupabaseClient;
  const thread = await client.from('threads').select('job,job_title:interpretation->>job_title').eq('id', input.threadId).maybeSingle();
  const row = thread.data as { job?: string; job_title?: unknown } | null;
  if (thread.error || !row) return null;
  const saved = await client.from('quote_job_names').select('name').eq('thread_id', input.threadId).maybeSingle();
  if (saved.error && !MISSING_TABLE.includes(saved.error.code)) return null;
  const name = saved.error ? null : (saved.data as { name?: unknown } | null)?.name;
  return { name: typeof name === 'string' && name.trim() ? name : null, auto: quoteJobName(row.job_title, row.job ?? ''), canSave: !saved.error };
}

export async function saveQuoteJobName(db: unknown, input: { threadId: string; channel: FeatureChannel; name: string }, env: Record<string, string | undefined> = process.env): Promise<{ ok: boolean; reason?: string }> {
  await requireFeaturePart(db, 'QUOTE_JOB_NAME', input.channel, env);
  const saved = await (db as SupabaseClient).rpc('estim_quote_job_name', { tid: input.threadId, p_name: cleanJobName(input.name) });
  if (saved.error) return { ok: false, reason: MISSING_FUNCTION.includes(saved.error.code) ? 'missing' : 'failed' };
  return saved.data?.['ok'] === true ? { ok: true } : { ok: false, reason: 'failed' };
}
