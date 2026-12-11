import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '@/integrations/supabase/types';
import { AUTO_REPLY_TEXTS } from './channel-autoreply';
import { isOwnerRole, preserveOwnerOnlySettings } from './owner-ai-settings';

// Owner-only AI settings (docs/channels/owner-only-ai-settings.md). Everything here runs under the caller's own
// access: the role comes from the caller's company_members row, never from the request.

type Db = SupabaseClient<Database>;
const SAVE_FAILED = 'Ändringen kunde inte sparas. Försök igen.';
const DENIED = '42501';

export interface CompanyDetails {
  name: string;
  signature: string;
  hourly_rate_ex_vat: number;
  travel_fee: number;
  settings?: boolean[] | undefined;
  reply_to_email?: string | null | undefined;
}

/** True only when the caller's own membership row in this company says owner; a failed read is never "owner". */
export async function callerIsOwner(db: Db, userId: string, cid: string): Promise<boolean> {
  const member = await db.from('company_members').select('role').eq('user_id', userId).eq('company_id', cid).maybeSingle();
  if (member.error) throw new Error('Kunde inte kontrollera behörigheten.');
  return isOwnerRole(member.data?.role);
}

/** Refuses before anything is written, so a save that needs an owner never stores part of itself. */
export async function assertOwner(db: Db, userId: string, cid: string): Promise<void> {
  if (!await callerIsOwner(db, userId, cid)) throw new Error(AUTO_REPLY_TEXTS.askOwner);
}

/**
 * Company details and prices are every member's to save. For a non-owner the two document switches keep their
 * stored values, read just before the write, so the rest of the save goes through and a stale form cannot undo an
 * owner's choice. If an owner changes a switch between that read and the write, the database refuses once and the
 * save is tried again with the new stored values.
 */
export async function saveCompanyDetails(db: Db, userId: string, cid: string, company: CompanyDetails): Promise<{ id: null }> {
  const owner = await callerIsOwner(db, userId, cid);
  for (let attempt = 0; attempt < 2; attempt++) {
    let settings: unknown[] | null = company.settings ?? null;
    if (!owner && settings) {
      const stored = await db.from('companies').select('settings').eq('id', cid).single();
      if (stored.error || !stored.data) throw new Error(SAVE_FAILED);
      settings = preserveOwnerOnlySettings(settings, stored.data.settings);
    }
    const result = await db.from('companies').update({
      name: company.name,
      signature: company.signature,
      hourly_rate_ex_vat: company.hourly_rate_ex_vat,
      travel_fee: company.travel_fee,
      ...(settings ? { settings: settings as Json[] } : {}),
      reply_to_email: company.reply_to_email || null,
    }).eq('id', cid);
    if (!result.error) return { id: null };
    if (result.error.code !== DENIED) throw new Error(SAVE_FAILED);
    if (owner || attempt === 1) throw new Error(AUTO_REPLY_TEXTS.askOwner);
  }
  throw new Error(SAVE_FAILED);
}

/** The database's refusal of an owner-only change, as the text the person sees; every other failure stays general. */
export function saveFailure(code: string | undefined, ownerOnly: boolean): Error {
  return new Error(ownerOnly && code === DENIED ? AUTO_REPLY_TEXTS.askOwner : SAVE_FAILED);
}
