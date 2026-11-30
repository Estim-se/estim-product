// Flag DEACTIVATION_DISCONNECTS_EMAIL (off by default): deactivating a company in the admin panel also disconnects
// its mailbox, so Nylas/Unipile no longer has access to the mailbox of a company that is not a customer. estim already
// ignores incoming mail for a deactivated company; this removes the provider's access too.
//
// The disconnect runs in nylas-connect's system mode (supabase/functions/_shared/system-disconnect.ts) with the
// internal key, the same disconnect the owner's "Koppla från" button runs. Only a platform admin reaches this (checked
// in manageAccess). Never logs addresses or keys.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';

type Db = SupabaseClient<Database>;
type Env = Record<string, string | undefined>;

export const MAILBOX_DISCONNECTED = 'E-posten är frånkopplad.';
export const MAILBOX_NOT_DISCONNECTED = 'E-posten kunde inte kopplas från hos leverantören. Försök igen med Koppla från e-post.';

export function deactivationDisconnectsEmail(env: Env = process.env): boolean {
  return env['DEACTIVATION_DISCONNECTS_EMAIL'] === 'true';
}

/** True when the company has a mailbox that is not yet disconnected. A failed read counts as connected. */
export async function mailboxConnected(db: Db, companyId: string): Promise<boolean> {
  const row = await db.from('email_connections').select('status').eq('company_id', companyId).maybeSingle();
  if (row.error) return true;
  return Boolean(row.data && row.data.status !== 'revoked');
}

/** Asks nylas-connect to disconnect the company's mailbox; true only when it answers ok. */
export async function disconnectCompanyMailbox(companyId: string, actor: string, env: Env = process.env, fetcher: typeof fetch = fetch): Promise<boolean> {
  const url = env['SUPABASE_URL'], key = env['INTERNAL_FUNCTION_KEY'];
  if (!url || !key) return false;
  try {
    const response = await fetcher(`${url.replace(/\/+$/, '')}/functions/v1/nylas-connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-internal-key': key },
      body: JSON.stringify({ action: 'disconnect', company_id: companyId, actor }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await response.json().catch(() => null)) as { ok?: unknown } | null;
    return response.ok && body?.ok === true;
  } catch {
    return false;
  }
}

/** After a deactivation, or on "Koppla från e-post": disconnects a connected mailbox and says how it went. */
export async function disconnectAfterDeactivation(db: Db, companyId: string, actor: string, env: Env = process.env, fetcher: typeof fetch = fetch): Promise<{ notice: string } | undefined> {
  if (!await mailboxConnected(db, companyId)) return undefined;
  const ok = await disconnectCompanyMailbox(companyId, actor, env, fetcher);
  if (!ok) console.error('[deactivation] mailbox disconnect failed');
  return { notice: ok ? MAILBOX_DISCONNECTED : MAILBOX_NOT_DISCONNECTED };
}
