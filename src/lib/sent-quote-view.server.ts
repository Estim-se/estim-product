// Reads what one sent message carried (table sent_quotes; flag SENT_QUOTE_VIEW, off by default) under the caller's RLS.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { isSentQuoteViewFlagOn, SENT_QUOTE_VIEW_COLUMNS, toSentQuoteView, type SentQuoteForMessage } from './sent-quote';

/** Server-only check for SENT_QUOTE_VIEW (off by default). */
export function sentQuoteViewEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return isSentQuoteViewFlagOn(env['SENT_QUOTE_VIEW']);
}

const missingTable = (code: unknown) => code === '42P01' || code === 'PGRST205';

/**
 * Flag off: answers without touching the database. A missing table or no row (sent before the table existed, or
 * another company's message, which RLS hides) is sent:null. Any other failed read throws, so the caller falls back.
 */
export async function loadSentQuoteForMessage(
  db: SupabaseClient<Database>,
  messageId: string,
  env: Record<string, string | undefined> = process.env,
): Promise<SentQuoteForMessage> {
  if (!sentQuoteViewEnabled(env)) return { enabled: false };
  const result = await db.from('sent_quotes').select(SENT_QUOTE_VIEW_COLUMNS).eq('message_id', messageId).maybeSingle();
  if (result.error) {
    if (missingTable(result.error.code)) return { enabled: true, sent: null };
    // No message id, customer or quote data in the log line.
    console.warn('[sent-quote-view]', { code: result.error.code ?? 'read-failed' });
    throw new Error('Den skickade offerten kunde inte läsas.');
  }
  return { enabled: true, sent: toSentQuoteView(result.data) };
}
