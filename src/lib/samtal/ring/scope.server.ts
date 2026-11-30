// estim Samtal (Ring estim): reconciles a follow-up voice note with the scope of the assignment it joins, before the
// handoff to Inkorg. Runs under the worker's lease and writes only through the existing guarded staging function
// (samtal_a9_ring_stage), so no new database objects are needed. Idempotent: a retry finds the note already
// reconciled for that assignment and changes nothing.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '@/lib/samtal/db-types';
import type { Lease } from '../a9/orchestrate';
import type { Transcript } from '../transcript';
import type { RingAi } from './ai.server';
import type { VoiceNote } from './voice-note';
import { applyScopeAnswer, readScope, type Scope } from './scope';
import { ringRequestText } from './summary';

type Db = SupabaseClient<Database>;
const retryable = (e: unknown) => !!(e && typeof e === 'object' && 'retryable' in e && (e as { retryable: unknown }).retryable === true);

/**
 * @returns 'reconciled' when the Inkorg text now carries the complete scope, 'unchanged' when there was nothing to
 *   reconcile against (or it was already done), 'fallback' when the AI answer could not be used (the note's own changes
 *   are handed off, as before). A transient AI or database error is thrown, so the job retries.
 */
export async function reconcileRingScope(db: Db, lease: Lease, input: { assignment: string; note: VoiceNote; transcript: Transcript; startedAt: string; ai: RingAi }) {
  if (!input.ai.reconcileScope) return 'unchanged' as const;
  const current = await db.from('samtal_calls').select('extraction').eq('id', lease.call).eq('company_id', lease.company).maybeSingle();
  if (current.error || !current.data) throw Object.assign(new Error('scope_read_failed'), { retryable: true });
  const extraction = (current.data.extraction ?? {}) as Record<string, unknown>;
  if (extraction['scope_for'] === input.assignment) return 'unchanged' as const;
  // The assignment's current scope: the latest earlier voice note on it that recorded one.
  const earlier = await db.from('samtal_calls').select('id, extraction').eq('company_id', lease.company).eq('thread_id', input.assignment)
    .eq('kind', 'rostanteckning').neq('id', lease.call).order('started_at', { ascending: false }).order('created_at', { ascending: false }).limit(20);
  if (earlier.error) throw Object.assign(new Error('scope_read_failed'), { retryable: true });
  let previous: Scope | null = null;
  for (const c of earlier.data ?? []) { previous = readScope((c.extraction as Record<string, unknown> | null)?.['scope']); if (previous) break; }
  if (!previous || !previous.items.length) return 'unchanged' as const;
  let text: string, scope: Scope, outcome: 'reconciled' | 'fallback';
  try {
    const result = applyScopeAnswer(previous, await input.ai.reconcileScope(previous, input.transcript), input.transcript);
    text = ringRequestText(input.note, input.startedAt, result); scope = result.scope; outcome = 'reconciled';
  } catch (error) {
    if (retryable(error)) throw error;
    // An unusable answer: the earlier scope still applies; the note's own changes are handed off and flagged.
    const note = { ...input.note, uncertain: [...input.note.uncertain, 'Arbetena kunde inte stämmas av mot uppdragets tidigare arbeten – kontrollera offerten'] };
    text = ringRequestText(note, input.startedAt); scope = previous; outcome = 'fallback';
  }
  const staged = await db.rpc('samtal_a9_ring_stage', { p_call: lease.call, p_company: lease.company, p_job: lease.job, p_token: lease.token,
    p_extraction: { ...extraction, scope, scope_for: input.assignment, handoff_text: text } as unknown as Json, p_transcript: input.transcript as unknown as Json });
  if (staged.error) throw Object.assign(new Error('scope_not_saved'), { retryable: true });
  if (staged.data !== true) throw new Error('scope_stopped');
  return outcome;
}
