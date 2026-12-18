import type { SupabaseClient } from '@supabase/supabase-js';
import { threadChannel, type FeatureChannel } from '../../supabase/functions/_shared/feature-flag';
import { visitScope } from '../../supabase/functions/_shared/visit-person-choice';
import { visitNeeded } from '../../supabase/functions/_shared/reply-policy';
import { requireFeaturePart } from './test-company.server';
import type { VisitRecommendations } from './visit-person-choice';

const COLUMNS = 'id,channel,job,place,action:interpretation->>recommended_action,risks:interpretation->risks,items:interpretation->items';
type Row = { id: string; channel: string; job: string; place: string; action: string | null; risks: unknown; items: unknown };
function recommended(row: Row): boolean {
  const risks = Array.isArray(row.risks) ? row.risks.filter((x): x is { type: string } => Boolean(x) && typeof x === 'object' && typeof x.type === 'string') : [];
  return visitNeeded({ recommended_action: row.action ?? '', risks });
}
export async function readVisitRecommendations(db: unknown, companyId: string, channels: readonly FeatureChannel[]): Promise<VisitRecommendations | null> {
  if (!channels.length) return null;
  const client = db as SupabaseClient;
  try {
    const rows = await client.from('threads').select(COLUMNS).eq('company_id', companyId).neq('status', 'avslutad');
    if (rows.error) return null;
    const choices = await client.from('visit_person_choices').select('thread_id,scope').eq('company_id', companyId);
    if (choices.error && !['42P01', 'PGRST205'].includes(choices.error.code)) return null;
    const out: VisitRecommendations = {};
    for (const row of (rows.data ?? []) as unknown as Row[]) {
      const channel = threadChannel(row.channel);
      if (!channel || !channels.includes(channel) || !recommended(row)) continue;
      const scope = visitScope(row.job, row.place, row.items);
      if (!choices.error && choices.data?.some(c => c['thread_id'] === row.id && c['scope'] === scope)) continue;
      out[row.id] = { scope, canReject: !choices.error };
    }
    return out;
  } catch { return null; }
}

export async function rejectVisitFor(db: unknown, input: { threadId: string; channel: FeatureChannel; scope: string }, env: Record<string, string | undefined> = process.env): Promise<{ ok: boolean; reason?: string }> {
  await requireFeaturePart(db, 'VISIT_PERSON_CHOICE', input.channel, env);
  const client = db as SupabaseClient;
  const result = await client.from('threads').select(COLUMNS).eq('id', input.threadId).maybeSingle();
  const row = result.data as unknown as Row | null;
  if (result.error || !row || threadChannel(row.channel) !== input.channel) return { ok: false, reason: 'invalid' };
  if (visitScope(row.job, row.place, row.items) !== input.scope) return { ok: false, reason: 'changed' };
  const saved = await client.rpc('estim_visit_person_reject', { tid: input.threadId, expected_job: row.job, expected_place: row.place, expected_items: row.items, scope_key: input.scope });
  if (saved.error) return { ok: false, reason: ['PGRST202', '42883'].includes(saved.error.code) ? 'missing' : 'failed' };
  return saved.data?.['ok'] === true ? { ok: true } : { ok: false, reason: saved.data?.['reason'] ?? 'failed' };
}