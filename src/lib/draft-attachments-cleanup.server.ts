// Daily cleanup of manual reply attachments (flag MANUAL_ATTACHMENTS), run by the existing retention call
// (/api/public/account-retention). The database (estim_draft_attachment_cleanup, docs/inbox/manual-attachments.sql) drops
// unsent draft attachments after 30 days and names the uploaded files nothing points at any more; they are removed here
// through the Storage API. A sent attachment stays as long as its message. Logs carry counts only.
import type { SupabaseClient } from '@supabase/supabase-js';

type Env = Record<string, string | undefined>;
const BUCKET = 'draft-attachments';
export const DRAFT_ATTACHMENT_DAYS = 30;
export const ORPHAN_HOURS = 24;
const BATCH = 500;
const MAX_ROUNDS = 10;

export const manualAttachmentsEnabled = (env: Env = process.env) => env['MANUAL_ATTACHMENTS'] === '1';

// Function missing because the SQL is not applied yet: nothing to clean.
const missingSql = (code: unknown) => code === 'PGRST202' || code === '42883' || code === '42P01';

/** Removes up to MAX_ROUNDS batches of files; a failed removal is named again by the next day's call. */
export async function cleanDraftAttachments(raw: SupabaseClient): Promise<{ removed: number; failed: number }> {
  let removed = 0, failed = 0;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const res = await raw.rpc('estim_draft_attachment_cleanup', { p_draft_days: DRAFT_ATTACHMENT_DAYS, p_orphan_hours: ORPHAN_HOURS, p_limit: BATCH });
    if (res.error) {
      if (missingSql((res.error as { code?: unknown }).code)) return { removed, failed };
      throw new Error('cleanup_lookup_failed');
    }
    const paths = ((res.data ?? []) as { path: unknown }[]).map(r => r.path).filter((p): p is string => typeof p === 'string');
    if (!paths.length) break;
    for (let i = 0; i < paths.length; i += 100) {
      const batch = paths.slice(i, i + 100);
      const out = await raw.storage.from(BUCKET).remove(batch);
      if (out.error) failed += batch.length; else removed += batch.length;
    }
    // Every file of a failed batch would be named again at once; stop and leave it to tomorrow.
    if (failed || paths.length < BATCH) break;
  }
  return { removed, failed };
}
