// Admin Support Mode, phase 1: the one gate every support call passes, in this order, before any company data is read.
//   1. SUPPORT_MODE can be on at all (secrets only; no database, no service-role client).
//   2. The caller's session is valid and they are a platform admin now (their own RLS client, readAccess).
//   3. SUPPORT_MODE is on for the target company (featureForCompany with the service role, as for workers).
//   4. The target company exists and is active (deactivated companies are excluded).
//   5. One row is appended to support_access_events with the admin's real user id; if it cannot be written the call
//      is refused, so access is never unaudited (docs/access/support-access-events.sql).
// Nothing is cached between calls: a sign-out, a revoked session or a removed admin role refuses the next call.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { SUPPORT_FLAG, supportDenyMessage, supportFlagPossible, type SupportAction, type SupportCompany } from './support-rules';

type Env = Record<string, string | undefined>;
export type AdminDb = SupabaseClient;

export interface SupportGateDeps {
  /** The caller's own client (RLS), from requireSupabaseAuth. */
  userDb: SupabaseClient<Database>;
  userId: string;
  /** Loaded only after the caller is known to be a platform admin. */
  loadAdminDb: () => Promise<AdminDb>;
  readAccess: (db: SupabaseClient<Database>, userId: string) => Promise<{ platform: boolean }>;
  featureForCompany: (db: unknown, companyId: string, name: typeof SUPPORT_FLAG, env: Env) => Promise<boolean>;
  env: Env;
}

export interface SupportGateResult { adminDb: AdminDb; companyName: string }

/** Checks the caller and the target company and records the access; throws a support refusal otherwise. */
export async function openSupportGate(
  deps: SupportGateDeps,
  companyId: string,
  action: SupportAction,
  threadId: string | null = null,
): Promise<SupportGateResult> {
  if (!supportFlagPossible(deps.env)) throw new Error(supportDenyMessage('flag_off'));

  let platform = false;
  try {
    platform = (await deps.readAccess(deps.userDb, deps.userId)).platform;
  } catch {
    throw new Error(supportDenyMessage('session'));
  }
  if (!platform) throw new Error(supportDenyMessage('not_admin'));

  const adminDb = await deps.loadAdminDb();
  if (!(await deps.featureForCompany(adminDb, companyId, SUPPORT_FLAG, deps.env))) throw new Error(supportDenyMessage('flag_off'));

  const company = await adminDb.from('companies').select('id,name,active').eq('id', companyId).maybeSingle();
  if (company.error) throw new Error(supportDenyMessage('read_failed'));
  const row = company.data as Pick<SupportCompany, 'id' | 'name' | 'active'> | null;
  if (!row || row.id !== companyId) throw new Error(supportDenyMessage('no_company'));
  if (!row.active) throw new Error(supportDenyMessage('inactive'));

  const logged = await adminDb.from('support_access_events').insert({
    company_id: companyId,
    actor: deps.userId,
    action,
    thread_id: threadId,
  });
  if (logged.error) {
    console.error('[support] access record failed', logged.error.code ?? 'unknown');
    throw new Error(supportDenyMessage('audit_unavailable'));
  }
  return { adminDb, companyName: row.name };
}
