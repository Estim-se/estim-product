// Withdraws the sent quote a message carried (flag QUOTE_PORTAL) under the caller's own session: the row is found
// through the caller's RLS and estim_withdraw_sent_quote checks company membership again inside the database.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { quotePortalEnabled } from './quote-portal-flag.server';
import { parseWithdrawAnswer, type WithdrawResult } from './quote-withdraw';

type DynamicRpc = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
};

/**
 * Flag off: answers 'disabled' without touching the database. No row for the message (never recorded, or another
 * company's, which RLS hides) is 'not_found'. A failed read or call is 'failed'; nothing is retried here.
 */
export async function withdrawSentQuoteForMessage(
  db: SupabaseClient<Database>,
  messageId: string,
  env: Record<string, string | undefined> = process.env,
): Promise<WithdrawResult> {
  if (!quotePortalEnabled(env)) return { ok: false, reason: 'disabled' };
  const row = await db.from('sent_quotes').select('id').eq('message_id', messageId).maybeSingle();
  if (row.error) {
    // No message id, customer or quote data in the log line.
    console.warn('[quote-withdraw]', { stage: 'read', code: row.error.code ?? 'read-failed' });
    return { ok: false, reason: 'failed' };
  }
  if (!row.data?.id) return { ok: false, reason: 'not_found' };
  const answer = await (db as unknown as DynamicRpc).rpc('estim_withdraw_sent_quote', { p_sent_quote_id: row.data.id });
  if (answer.error) {
    console.warn('[quote-withdraw]', { stage: 'call', code: answer.error.code ?? 'call-failed' });
    return { ok: false, reason: 'failed' };
  }
  return parseWithdrawAnswer(answer.data);
}
