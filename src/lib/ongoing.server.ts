import type { SupabaseClient } from '@supabase/supabase-js';
import type { FeatureChannel } from '../../supabase/functions/_shared/feature-flag';
import { requireFeaturePart } from './test-company.server';
import type { OngoingClosed } from './ongoing';

const MISSING_TABLE = ['42P01', 'PGRST205'];
const PAGE = 1000, MAX_PAGES = 20;
const MISSING_FUNCTION = ['PGRST202', '42883'];

/** ONGOING_LIST: the points a person ticked off. Null: flag off (no read) or a failed read (the list hides). */
export async function readOngoingClosed(db: unknown, companyId: string, channels: readonly FeatureChannel[]): Promise<OngoingClosed | null> {
  if (!channels.length) return null;
  try {
    // Read in pages with a fixed order, so a company with many ticks never loses some to the row limit.
    const closed: string[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const rows = await (db as SupabaseClient).from('thread_ongoing_closed').select('message_id,item').eq('company_id', companyId)
        .order('message_id').order('item').range(page * PAGE, page * PAGE + PAGE - 1);
      // Without the table the list still shows; only the tick is unavailable.
      if (rows.error) return MISSING_TABLE.includes(rows.error.code) ? { closed: [], canClose: false } : null;
      for (const r of rows.data ?? []) closed.push(`${String(r['message_id'])}:${String(r['item'])}`);
      if ((rows.data ?? []).length < PAGE) return { closed, canClose: true };
    }
    // More ticks than we read: hide the list rather than show ticked points again.
    return null;
  } catch { return null; }
}

export async function closeOngoingFor(db: unknown, input: { messageId: string; item: string; channel: FeatureChannel }, env: Record<string, string | undefined> = process.env): Promise<{ ok: boolean; reason?: string }> {
  await requireFeaturePart(db, 'ONGOING_LIST', input.channel, env);
  const saved = await (db as SupabaseClient).rpc('estim_ongoing_close', { mid: input.messageId, item_key: input.item });
  if (saved.error) return { ok: false, reason: MISSING_FUNCTION.includes(saved.error.code) ? 'missing' : 'failed' };
  return saved.data?.['ok'] === true ? { ok: true } : { ok: false, reason: 'failed' };
}
