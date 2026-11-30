// Flag DEACTIVATION_DISCONNECTS_EMAIL (off by default): deactivating a company in the admin panel also disconnects
// its mailbox, so Nylas/Unipile no longer has access to the mailbox of a company that is not a customer. estim already
// ignores incoming mail for a deactivated company; this removes the provider's access too.
//
// The disconnect runs in nylas-connect's system mode (supabase/functions/_shared/system-disconnect.ts) with the
// internal key, the same disconnect the owner's "Koppla från" button runs. Only a platform admin reaches this (checked
// in manageAccess). Never logs addresses or keys.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { DISCONNECT_FAILED_EVENT, DISCONNECT_REASON_TEXT, disconnectReason, type DisconnectReason } from './retention-rules';

type Db = SupabaseClient<Database>;
type Env = Record<string, string | undefined>;

export const MAILBOX_DISCONNECTED = 'E-posten är frånkopplad.';

export function deactivationDisconnectsEmail(env: Env = process.env): boolean {
  return env['DEACTIVATION_DISCONNECTS_EMAIL'] === 'true';
}

/** True when the company has a mailbox that is not yet disconnected. A failed read counts as connected. */
export async function mailboxConnected(db: Db, companyId: string): Promise<boolean> {
  const row = await db.from('email_connections').select('status').eq('company_id', companyId).maybeSingle();
  if (row.error) return true;
  return Boolean(row.data && row.data.status !== 'revoked');
}

/** Asks nylas-connect to disconnect the company's mailbox; ok only when it answers ok: true, else why not. */
export async function tryDisconnectMailbox(companyId: string, actor: string, env: Env = process.env, fetcher: typeof fetch = fetch): Promise<{ ok: true } | { ok: false; reason: DisconnectReason }> {
  const url = env['SUPABASE_URL'], key = env['INTERNAL_FUNCTION_KEY'];
  if (!url || !key) return { ok: false, reason: disconnectReason(null, false) };
  try {
    const response = await fetcher(`${url.replace(/\/+$/, '')}/functions/v1/nylas-connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-internal-key': key },
      body: JSON.stringify({ action: 'disconnect', company_id: companyId, actor }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await response.json().catch(() => null)) as { ok?: unknown } | null;
    return response.ok && body?.ok === true ? { ok: true } : { ok: false, reason: response.ok ? 'unknown' : disconnectReason(response.status) };
  } catch {
    return { ok: false, reason: disconnectReason(null) };
  }
}

/** Asks nylas-connect to disconnect the company's mailbox; true only when it answers ok. */
export async function disconnectCompanyMailbox(companyId: string, actor: string, env: Env = process.env, fetcher: typeof fetch = fetch): Promise<boolean> {
  return (await tryDisconnectMailbox(companyId, actor, env, fetcher)).ok;
}

export const notDisconnectedNotice = (reason: DisconnectReason) => `E-posten kunde inte kopplas från. Orsak: ${DISCONNECT_REASON_TEXT[reason]} Försök igen med Koppla från e-post.`;

/**
 * After a deactivation, on "Koppla från e-post" (automatic = false) or in the daily retry: disconnects a connected
 * mailbox and says how it went. A failure is written to the company's audit log with its reason (codes only), which
 * the daily retry counts and the admin panel shows.
 */
export async function disconnectAfterDeactivation(db: Db, companyId: string, actor: string | null, env: Env = process.env, fetcher: typeof fetch = fetch, automatic = true): Promise<{ notice: string } | undefined> {
  if (!await mailboxConnected(db, companyId)) return undefined;
  const result = await tryDisconnectMailbox(companyId, actor ?? '00000000-0000-0000-0000-000000000000', env, fetcher);
  if (result.ok) return { notice: MAILBOX_DISCONNECTED };
  console.error('[deactivation] mailbox disconnect failed', result.reason);
  const logged = await db.from('audit_log').insert({ company_id: companyId, user_id: actor, event: DISCONNECT_FAILED_EVENT, after: { reason: result.reason, automatic } });
  if (logged.error) console.error('[deactivation] audit failed', logged.error.code ?? 'unknown');
  return { notice: notDisconnectedNotice(result.reason) };
}
