// Server side of the job bank (flag JOB_BANK, parts email and whatsapp; SQL docs/channels/job-bank.sql). Every entry
// point checks the flag first and then works under the member's own access (RLS: the member's company only). A
// missing table (SQL not applied) answers "missing".
import { requireFeaturePart } from './test-company.server';
import type { JobBankAnswer, JobBankRow } from './job-bank';
import type { SupabaseClient } from '@supabase/supabase-js';
import { NOT_NOW_DAYS } from '../../supabase/functions/_shared/job-bank';

type Env = Record<string, string | undefined>;
const MISSING = new Set(['42P01', 'PGRST205']);
const COLUMNS = 'id,name,does,ask_again_at,source,updated_at';
export type JobBankOutcome = { ok: true } | { ok: false; reason: 'missing' | 'failed' };

/** JOB_BANK has one part per channel; the bank itself is the company's, so any part being on is enough. */
async function requireJobBank(db: unknown, env: Env): Promise<void> {
  try { await requireFeaturePart(db, 'JOB_BANK', 'email', env); } catch { await requireFeaturePart(db, 'JOB_BANK', 'whatsapp', env); }
}

const fail = (code: string | undefined): JobBankOutcome => ({ ok: false, reason: MISSING.has(code ?? '') ? 'missing' : 'failed' });

export async function listJobBankFor(db: unknown, env: Env = process.env): Promise<{ ok: true; rows: JobBankRow[] } | { ok: false; reason: 'missing' | 'failed' }> {
  await requireJobBank(db, env);
  const res = await (db as SupabaseClient).from('company_job_bank').select(COLUMNS).order('name');
  if (res.error) return fail(res.error.code) as { ok: false; reason: 'missing' | 'failed' };
  return { ok: true, rows: (res.data ?? []) as JobBankRow[] };
}

/** Saves answers by name (case and outer spaces ignored): an existing entry gets the new answer, others are added. */
export async function saveJobBankFor(db: unknown, input: { answers: JobBankAnswer[]; source: 'svar' | 'manuell' }, env: Env = process.env): Promise<JobBankOutcome> {
  await requireJobBank(db, env);
  const client = db as SupabaseClient;
  const existing = await client.from('company_job_bank').select('id,name');
  if (existing.error) return fail(existing.error.code);
  const key = (name: string) => name.trim().toLocaleLowerCase('sv');
  const byName = new Map(((existing.data ?? []) as { id: string; name: string }[]).map(r => [key(r.name), r.id]));
  for (const a of input.answers) {
    const id = byName.get(key(a.name));
    // "Inte just nu" is a no until NOT_NOW_DAYS from now (the server's clock); every other answer has no end.
    const askAgain = !a.does && a.notNow ? new Date(Date.now() + NOT_NOW_DAYS * 86_400_000).toISOString() : null;
    const res = id
      ? await client.from('company_job_bank').update({ does: a.does, ask_again_at: askAgain, updated_at: new Date().toISOString() }).eq('id', id)
      : await client.from('company_job_bank').insert({ name: a.name.trim(), does: a.does, ask_again_at: askAgain, source: input.source });
    if (res.error) return fail(res.error.code);
  }
  return { ok: true };
}

export async function deleteJobBankFor(db: unknown, id: string, env: Env = process.env): Promise<JobBankOutcome> {
  await requireJobBank(db, env);
  const res = await (db as SupabaseClient).from('company_job_bank').delete().eq('id', id);
  return res.error ? fail(res.error.code) : { ok: true };
}
