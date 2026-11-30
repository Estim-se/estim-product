// estim Samtal: the existing AI quote job of a Samtal handoff is started once by continueAfterHandoff. If that start
// failed (the AI function did not answer), the job stays queued and no quote is made. The Samtal worker therefore
// starts such jobs again: only jobs queued for a Samtal handoff message, older than two minutes, a few per run.
// Starting again is safe: estim_claim_job moves a job from queued to running atomically and refuses while another job
// of the same thread runs, so a job never runs twice or beside another one.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/samtal/db-types';

const STALLED_AFTER_MS = 2 * 60 * 1000, LOOKBACK_MS = 24 * 60 * 60 * 1000, PER_RUN = 10;

export async function restartStalledHandoffJobs(db: SupabaseClient<Database>, dispatch: (jobId: string) => Promise<void>, now = new Date()) {
  const any = db as unknown as SupabaseClient;
  const handoffs = await any.from('samtal_a10_handoffs').select('message_id').gt('created_at', new Date(now.getTime() - LOOKBACK_MS).toISOString())
    .order('created_at', { ascending: false }).limit(500);
  if (handoffs.error) return { restarted: 0, failed: 0, error: 'handoffs_read_failed' as const };
  const messages = [...new Set((handoffs.data ?? []).map((h: { message_id: string }) => h.message_id))];
  if (!messages.length) return { restarted: 0, failed: 0 };
  const jobs = await any.from('ai_jobs').select('id').eq('state', 'queued').in('incoming_message_id', messages)
    .lt('created_at', new Date(now.getTime() - STALLED_AFTER_MS).toISOString()).order('created_at').limit(PER_RUN);
  if (jobs.error) return { restarted: 0, failed: 0, error: 'jobs_read_failed' as const };
  let restarted = 0, failed = 0;
  for (const j of (jobs.data ?? []) as { id: string }[]) {
    try { await dispatch(j.id); restarted++; } catch { failed++; }
  }
  if (failed) console.error('[samtal-stalled-jobs]', JSON.stringify({ code: 'restart_failed', failed }));
  return { restarted, failed };
}
