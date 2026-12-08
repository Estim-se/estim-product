// Invitee names (flag INVITEE_NAMES): stored per invitation in company_invitee_names, which only the service role
// reaches (RLS on, no policies). A failed write or read never stops an invitation; the field is then just empty.
import type { SupabaseClient } from '@supabase/supabase-js';
import { cleanInviteeName } from './invitee-name';

// The table is new (docs/access/invitee-names.sql) and not yet in the generated types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Untyped = SupabaseClient<any>;
type Env = Record<string, string | undefined>;
const TABLE = 'company_invitee_names';

export const inviteeNamesEnabled = (env: Env = process.env) => env['INVITEE_NAMES'] === 'true';

/** Saves the name typed for a just-saved invitation. */
export async function saveInviteeName(db: unknown, invitationId: string, companyId: string, name: unknown, env: Env = process.env) {
  const clean = cleanInviteeName(name);
  if (!inviteeNamesEnabled(env) || !clean) return;
  const saved = await (db as Untyped).from(TABLE).insert({ invitation_id: invitationId, company_id: companyId, name: clean });
  if (saved.error) console.error('[invitee-name] save failed', saved.error.code ?? 'unknown');
}

/** The name typed for an invitation of this company, or null. */
export async function readInviteeName(db: unknown, invitationId: string, companyId: string, env: Env = process.env): Promise<string | null> {
  if (!inviteeNamesEnabled(env)) return null;
  const row = await (db as Untyped).from(TABLE).select('name').eq('invitation_id', invitationId).eq('company_id', companyId).maybeSingle();
  if (row.error) return null;
  return cleanInviteeName((row.data as { name?: unknown } | null)?.name);
}
