// Reads every sent quote version of a company (table sent_quotes; flag QUOTE_PORTAL) under the caller's own RLS.
// The database answers with at most 1,000 rows per read, so the rows are read newest first in pages.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { SENT_QUOTE_COLUMNS, type SentQuoteRow } from './sent-quote';

export const SENT_QUOTE_PAGE_SIZE = 1000;
export const SENT_QUOTE_MAX_PAGES = 20;

export type SentQuoteRead = { data: SentQuoteRow[]; error: { code?: string } | null };

/**
 * All sent versions, newest first (created_at, then id, so pages never overlap or skip on equal times). Stops at the
 * first page with fewer rows than a full page. After SENT_QUOTE_MAX_PAGES full pages it stops with the newest rows
 * and logs a warning: conversations whose only sent versions are older than those then show no decision.
 * A failed page fails the whole read; rows read so far are not returned.
 */
export async function readSentQuoteRows(db: SupabaseClient<Database>, companyId: string): Promise<SentQuoteRead> {
  const rows: SentQuoteRow[] = [];
  for (let page = 0; page < SENT_QUOTE_MAX_PAGES; page++) {
    const from = page * SENT_QUOTE_PAGE_SIZE;
    const result = await db
      .from('sent_quotes')
      .select(SENT_QUOTE_COLUMNS)
      .eq('company_id', companyId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + SENT_QUOTE_PAGE_SIZE - 1);
    if (result.error) return { data: [], error: result.error };
    const batch = result.data ?? [];
    rows.push(...batch);
    if (batch.length < SENT_QUOTE_PAGE_SIZE) return { data: rows, error: null };
  }
  // No company id, customer or quote data in the log line.
  console.warn('[sent-quotes]', { code: 'page-limit', pages: SENT_QUOTE_MAX_PAGES, rows: rows.length });
  return { data: rows, error: null };
}
