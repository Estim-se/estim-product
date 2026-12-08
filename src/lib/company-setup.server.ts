// Company creation and invitation sending shared by manageAccess and the onboarding admin functions (moved here
// unchanged so both use one implementation). Callers authorize before passing the service-role client.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '@/integrations/supabase/types';
import { hashInvitation } from './access.server';
import { INVITATION_DAYS, accessErrorMessage, ALREADY_MEMBER_MESSAGE } from './access-rules';
import { inviteTemplateData } from './invite-metadata';
import { INVITE_UNCERTAIN_MESSAGE } from './invite-rules';

type Db = SupabaseClient<Database>;
export type Audit = (cid: string, event: string, after: Json) => Promise<void>;
export interface InviterContext {
  actorId: string; membershipCompanyId: string | null | undefined; redirectOrigin: string; audit: Audit;
  /** Names someone other than the caller in the mail (onboarding sent by an admin names the company's owner). */
  inviterName?: ((cid: string) => Promise<string | null>) | undefined;
}

/** Creates an active company; seeds standard electrician moments unless seedMoments is false. Refuses an owner address that is already a member. */
export async function createCompanyRecord(
  db: Db, actorId: string, name: string, ownerEmail: string, audit: Audit,
  options?: { seedMoments?: boolean },
): Promise<string> {
  // Check the owner's address before anything is created, so a member elsewhere never leaves an empty company.
  const member = await db.rpc('estim_email_is_member', { recipient: ownerEmail.toLowerCase() });
  if (member.error) throw new Error('Kunde inte skapa företaget.');
  if (member.data) throw new Error(ALREADY_MEMBER_MESSAGE);
  const id = crypto.randomUUID();
  const created = await db.from('companies').insert({ id, name, inbound_address: `${id}@in.estim.se`, created_by: actorId });
  if (created.error) throw new Error('Kunde inte skapa företaget.');
  if (options?.seedMoments !== false) {
    const { electricianMoments } = await import('@/data/electrician-moments');
    const moments = await db.from('moments').insert(electricianMoments.map(moment => ({ ...moment, company_id: id })));
    if (moments.error) throw new Error('Kunde inte skapa arbetsmomenten.');
  }
  await audit(id, 'Företag skapat', { name });
  return id;
}

/** The invitation sender (v1 Supabase invite or v2 Resend link), bound to the caller. `inviteeName` is the name typed
 * for the invited person (flag INVITEE_NAMES); a resend without one keeps the name of the invitation it replaces. */
export function companyInviter(db: Db, ctx: InviterContext) {
  return async function invite(cid: string, email: string, role: 'ägare' | 'användare', previousId?: string, newCompany = false, inviteeName?: string | null) {
    const company = await db.from('companies').select('active,name').eq('id', cid).single();
    if (!company.data?.active) throw new Error('Företaget är avaktiverat.');
    const names = await import('./invitee-name.server');
    const { cleanInviteeName } = await import('./invitee-name');
    const personName = cleanInviteeName(inviteeName) ?? (previousId ? await names.readInviteeName(db, previousId, cid) : null);
    // The inviter's name only personalises the mail; if it cannot be read the invitation is still sent.
    const ownName = async () => {
      const profile = await db.from('profiles').select('display_name').eq('id', ctx.actorId).maybeSingle();
      return profile.error ? null : profile.data?.display_name ?? null;
    };
    const inviterName = ctx.inviterName ? await ctx.inviterName(cid).catch(() => null) : await ownName();
    const token = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
    const token_hash = await hashInvitation(token);
    const expires_at = new Date(Date.now() + INVITATION_DAYS * 86400000).toISOString();
    const recipient = email.toLowerCase();
    if (process.env['INVITE_FLOW_V2'] === 'true') {
      const { sendInvitation } = await import('./invite.server');
      // Only someone in the company is named in the mail; an admin from the admin panel stays anonymous unless the
      // caller names the company's owner instead.
      const named = ctx.inviterName !== undefined || ctx.membershipCompanyId === cid;
      // v2: our own link by Resend; "Skicka igen" saves a new row and the old link works until the new mail is out.
      const outcome = await sendInvitation(db, { companyId: cid, actor: ctx.actorId, recipient, role, companyName: company.data.name, inviterName: named ? inviterName : null, newCompany, origin: ctx.redirectOrigin, expiresAt: expires_at });
      // The row exists whether or not the mail surely went out, so the name is kept for the link either way.
      await names.saveInviteeName(db, outcome.invitationId, cid, personName);
      await ctx.audit(cid, outcome.result === 'sent' ? (previousId ? 'Inbjudan skickad igen' : 'Inbjudan skickad') : 'Inbjudan kanske inte skickad', { invitation_id: outcome.invitationId, email: recipient, role });
      if (outcome.result === 'uncertain') throw new Error(INVITE_UNCERTAIN_MESSAGE);
      return;
    }
    const saved = await db.rpc('estim_save_invitation',{cid,actor:ctx.actorId,recipient,invited_role:role,hashed:token_hash,expiry:expires_at,...(previousId?{previous_id:previousId}:{})});
    if (saved.error || !saved.data) throw new Error(accessErrorMessage(saved.error, 'Kunde inte skapa inbjudan.'));
    await names.saveInviteeName(db, saved.data, cid, personName);
    const redirectTo = `${ctx.redirectOrigin}/inbjudan?token=${token}`;
    const templateData = inviteTemplateData(inviterName, company.data.name);
    const sent = await db.auth.admin.inviteUserByEmail(recipient, { redirectTo, data: templateData });
    // Existing recipients receive a sign-in email pointing to the same bound invitation.
    if (sent.error?.code === 'email_exists' || sent.error?.message.toLowerCase().includes('already')) {
      const { createClient } = await import('@supabase/supabase-js');
      const url = process.env['SUPABASE_URL'], key = process.env['SUPABASE_PUBLISHABLE_KEY'];
      if (!url || !key) throw new Error('E-posttjänsten är inte tillgänglig.');
      const auth = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
      const retry = await auth.auth.signInWithOtp({ email: recipient, options: { shouldCreateUser: false, emailRedirectTo: redirectTo } });
      if (!retry.error) return ctx.audit(cid, previousId ? 'Inbjudan skickad igen' : 'Inbjudan skickad', { invitation_id: saved.data, email: recipient, role });
    }
    if (sent.error) {
      if (!previousId) await db.from('company_invitations').update({ revoked_at: new Date().toISOString() }).eq('id', saved.data);
      throw new Error('Inbjudan kunde inte mejlas. Kontrollera e-postinställningarna och försök igen.');
    }
    await ctx.audit(cid, previousId ? 'Inbjudan skickad igen' : 'Inbjudan skickad', { invitation_id: saved.data, email: recipient, role });
  };
}
