// Ring estim: server-side block on final approval of a voice-note quote with unresolved catalogue prices.
// Called before the draft is turned into a sent message (estim_prepare_send). Only threads that a Ring estim voice
// note was handed to are checked; every other thread passes unchanged. Fails closed on a lookup error.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { ringApprovalBlockMessage } from './quote-approval';

type Db = SupabaseClient<Database>;

/**
 * @param db the user's RLS client (the thread has already been read with it)
 * @param admin the service client; voice notes of other employees in the company are not RLS-readable to everyone
 */
export async function assertRingQuoteApprovable(db: Db, admin: Db, companyId: string, threadId: string): Promise<void> {
  const ring = await admin.from('samtal_calls').select('id').eq('company_id', companyId).eq('thread_id', threadId)
    .eq('kind', 'rostanteckning').limit(1);
  if (ring.error) throw new Error('Svaret kunde inte skickas. Försök igen.');
  if ((ring.data ?? []).length === 0) return;
  const quote = await db.from('quotes').select('lines').eq('company_id', companyId).eq('thread_id', threadId)
    .order('version', { ascending: false }).limit(1).maybeSingle();
  if (quote.error) throw new Error('Svaret kunde inte skickas. Försök igen.');
  const blocked = quote.data ? ringApprovalBlockMessage(quote.data.lines) : null;
  if (blocked) throw new Error(blocked);
}
