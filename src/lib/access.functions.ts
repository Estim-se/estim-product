import { createServerFn } from '@tanstack/react-start';
import { getRequestHeader } from '@tanstack/react-start/server';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import type { Json } from '@/integrations/supabase/types';
import { assertBoundedInput } from './input-limits';
import { parseAccept, parseInspect, parseManagement, parseRemovalPreview, invitationStatus, sessionAlreadyEnded, memberChangeErrorMessage, ALREADY_MEMBER_MESSAGE } from './access-rules';
import { INVITE_UNCERTAIN_MESSAGE } from './invite-rules';
import type { RemovalPreview } from './member-removal';

export const loadAccess = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  const { readAccess } = await import('./access.server');
  return readAccess(context.supabase, context.userId);
});

export const loadManagement = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth]).inputValidator((input: { companyId?: string }) => {
  assertBoundedInput(input);
  if (input.companyId && !/^[0-9a-f-]{36}$/i.test(input.companyId)) throw new Error('Ogiltigt företag.');
  return input;
}).handler(async ({ context, data }) => {
  const { requireManager } = await import('./access.server');
  await requireManager(context.supabase, context.userId, data.companyId);
  const { supabaseAdmin: db } = await import('@/integrations/supabase/client.server');
  let query = db.from('companies').select('id,name,active,updated_at').order('created_at');
  if (data.companyId) query = query.eq('id', data.companyId);
  const companies = await query;
  if (companies.error) throw new Error('Kunde inte läsa företagen.');
  // TEST_COMPANY (off by default): which companies are test companies and which run a pilot (a feature turned on for
  // them on the page "Tester"), in the platform view only; no read while it is off, and a missing table (SQL not
  // applied) or a failed read marks none. Only platform admins ever see these marks.
  const { testCompaniesEnabled } = await import('./test-company.server');
  const raw = db as unknown as import('@supabase/supabase-js').SupabaseClient;
  const ids = (table: string) => raw.from(table).select('company_id').then(
    r => r.error ? null : new Set((r.data ?? []).map(row => (row as { company_id: string }).company_id)), () => null);
  const marks = testCompaniesEnabled() && !data.companyId ? await Promise.all([ids('test_companies'), ids('feature_tests')]) : null;
  const testIds = marks?.[0] ?? new Set<string>(), pilotIds = marks?.[1] ?? new Set<string>();
  const result = await Promise.all((companies.data ?? []).map(async company => {
    const [members, invitations, requests, audit, email] = await Promise.all([
      db.from('company_members').select('user_id,role').eq('company_id', company.id),
      db.from('company_invitations').select('id,email,role,expires_at,accepted_at,revoked_at').eq('company_id', company.id).order('created_at', { ascending: false }),
      db.from('threads').select('id', { count: 'exact', head: true }).eq('company_id', company.id),
      db.from('audit_log').select('id,event,actor_name,created_at').eq('company_id', company.id).order('created_at', { ascending: false }).limit(20),
      // Admin-only presentation data: no provider calls, grant ids or changes to the mailbox.
      !data.companyId ? db.from('email_connections').select('email,provider,status').eq('company_id', company.id) : Promise.resolve({ data: null, error: null }),
    ]);
    if ([members, invitations, requests, audit].some(r => r.error)) throw new Error('Kunde inte läsa företaget.');
    const memberRows = members.data ?? [];
    const memberIds = memberRows.map(m => m.user_id);
    const profilesRes = memberIds.length
      ? await db.from('profiles').select('id,display_name').in('id', memberIds)
      : { data: [] as { id: string; display_name: string }[], error: null };
    if (profilesRes.error) throw new Error('Kunde inte läsa användaren.');
    const names = new Map((profilesRes.data ?? []).map(p => [p.id, p.display_name]));
    const people = await Promise.all(memberRows.map(async member => {
      const user = await db.auth.admin.getUserById(member.user_id);
      if (user.error) throw new Error('Kunde inte läsa användaren.');
      return { ...member, email: user.data.user?.email ?? '', name: names.get(member.user_id) ?? '' };
    }));
    // For a deactivated company in the platform view: its mailbox (DEACTIVATION_DISCONNECTS_EMAIL; "Koppla från e-post"
    // is offered while it is connected, a failed read counting as connected) and its deletion (COMPANY_RETENTION).
    let retention: { mailboxConnected?: boolean; mailboxText?: string; deletionText?: string } = {};
    if (!data.companyId && !company.active) {
      const { adminCompanyStatus } = await import('./retention.server');
      retention = await adminCompanyStatus(db, company.id);
    }
    return { ...company, members: people, invitations: invitations.data ?? [], requests: requests.count ?? 0, activity: audit.data?.[0]?.created_at ?? company.updated_at, audit: audit.data ?? [], emailConnections: email.error ? null : email.data, ...retention, ...(marks ? { testCompany: testIds.has(company.id), pilot: !testIds.has(company.id) && pilotIds.has(company.id) } : {}) };
  }));
  return result;
});

export const manageAccess = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth]).inputValidator(parseManagement).handler(async ({ context, data }) => {
  const { requireManager } = await import('./access.server');
  const access = await requireManager(context.supabase, context.userId, data.kind === 'company' ? undefined : data.companyId);
  if ((data.kind === 'active' || data.kind === 'disconnect-email' || data.kind === 'delete-company') && !access.platform) throw new Error('Du saknar behörighet.');
  const { supabaseAdmin: db } = await import('@/integrations/supabase/client.server');
  const origin = getRequestHeader('origin');
  const request = new URL((await import('@tanstack/react-start/server')).getRequest().url);
  if (!origin || origin !== request.origin) throw new Error('Ogiltig avsändare.');
  const configuredAppUrl = (process.env['APP_URL'] ?? '').trim();
  const redirectOrigin = /^https:\/\/[^\s/]+$/i.test(configuredAppUrl.replace(/\/+$/, ''))
    ? new URL(configuredAppUrl).origin
    : origin;
  async function audit(cid: string, event: string, after: Json) {
    const saved = await db.from('audit_log').insert({ company_id: cid, user_id: context.userId, event, after });
    if (saved.error) throw new Error('Kunde inte spara händelsen.');
  }
  const { companyInviter, createCompanyRecord } = await import('./company-setup.server');
  const invite = companyInviter(db, { actorId: context.userId, membershipCompanyId: access.membership?.company_id, redirectOrigin, audit });
  if (data.kind === 'company') {
    const id = await createCompanyRecord(db, context.userId, data.name, data.email, audit);
    try { await invite(id, data.email, 'ägare', undefined, true); } catch (e) {
      // The membership check runs in estim_save_invitation, before any mail; the company exists by then.
      if (e instanceof Error && e.message === ALREADY_MEMBER_MESSAGE) throw new Error('Företaget skapades, men adressen tillhör redan ett företag i estim. Bjud in en annan ägare från företaget.');
      if (e instanceof Error && e.message === INVITE_UNCERTAIN_MESSAGE) throw new Error(`Företaget skapades. ${INVITE_UNCERTAIN_MESSAGE}`);
      throw new Error('Företaget skapades, men inbjudan kunde inte mejlas. Skicka en ny inbjudan från företaget.');
    }
    return;
  }
  if (data.kind === 'invite') return invite(data.companyId, data.email, data.role, undefined, false, data.name);
  if (data.kind === 'member') {
    // MEMBER_REMOVAL_V2: read what the removal affects first, so nothing has changed if that read fails.
    const removal = data.role === null && process.env['MEMBER_REMOVAL_V2'] === 'true' ? await import('./member-removal.server') : null;
    const facts = removal ? await removal.readRemovalFacts(db, data.companyId, data.userId) : null;
    const changed = await db.rpc('estim_manage_member', { cid: data.companyId, uid: data.userId, new_role: data.role ?? '', actor: context.userId });
    if (changed.error) throw new Error(memberChangeErrorMessage(changed.error, data.role === null));
    if (!removal || !facts) return;
    const callerOwnsCompany = access.membership?.company_id === data.companyId && access.membership.role === 'ägare';
    const bearer = getRequestHeader('authorization')?.replace(/^Bearer /i, '') || null;
    return removal.afterRemoval({ facts, callerOwnsCompany, bearer, appUrl: redirectOrigin });
  }
  if (data.kind === 'active') {
    if (!data.active && process.env['COMPANY_DEACTIVATION_NOTIFY'] === 'true') {
      const { deactivateCompanyAndNotify } = await import('./company-deactivation.server');
      const notification = await deactivateCompanyAndNotify(db, data.companyId, redirectOrigin,
        () => audit(data.companyId, 'Företag avaktiverat', { active: false }));
      if (process.env['DEACTIVATION_DISCONNECTS_EMAIL'] !== 'true') return notification;
      const { disconnectAfterDeactivation } = await import('./deactivation-email.server');
      const disconnect = await disconnectAfterDeactivation(db, data.companyId, context.userId);
      const notice = [notification.notice, disconnect?.notice].filter(Boolean).join(' ');
      return notice ? { notice } : {};
    }
    const changed = await db.from('companies').update({ active: data.active }).eq('id', data.companyId);
    if (changed.error) throw new Error('Kunde inte ändra företagets status.');
    await audit(data.companyId, data.active ? 'Företag aktiverat' : 'Företag avaktiverat', { active: data.active });
    // DEACTIVATION_DISCONNECTS_EMAIL: the company is deactivated either way; then its mailbox is disconnected.
    if (data.active || process.env['DEACTIVATION_DISCONNECTS_EMAIL'] !== 'true') return;
    const { disconnectAfterDeactivation } = await import('./deactivation-email.server');
    return disconnectAfterDeactivation(db, data.companyId, context.userId);
  }
  if (data.kind === 'disconnect-email') {
    // Retry from the admin panel for a deactivated company whose mailbox is still connected.
    if (process.env['DEACTIVATION_DISCONNECTS_EMAIL'] !== 'true') throw new Error('Du saknar behörighet.');
    const company = await db.from('companies').select('active').eq('id', data.companyId).maybeSingle();
    if (company.error || !company.data) throw new Error('Kunde inte läsa företaget.');
    if (company.data.active) throw new Error('Ett aktivt företags ägare kopplar från e-posten under Kanaler.');
    const { disconnectAfterDeactivation, MAILBOX_DISCONNECTED } = await import('./deactivation-email.server');
    return (await disconnectAfterDeactivation(db, data.companyId, context.userId, process.env, fetch, false)) ?? { notice: MAILBOX_DISCONNECTED };
  }
  if (data.kind === 'delete-company') {
    const company = await db.from('companies').select('name,active').eq('id', data.companyId).maybeSingle();
    if (company.error) throw new Error('Kunde inte läsa företaget.');
    if (!company.data) throw new Error('Företaget finns inte längre.');
    if (company.data.active) throw new Error('Företaget måste avaktiveras innan det kan raderas.');
    if (data.confirmName.trim() !== company.data.name.trim()) throw new Error('Skriv in företagets exakta namn för att bekräfta raderingen.');
    const { deleteDeactivatedCompany } = await import('./retention.server');
    return deleteDeactivatedCompany(db, data.companyId, context.userId);
  }
  const invitation = await db.from('company_invitations').select('*').eq('id', data.id).eq('company_id', data.companyId).single();
  if (!invitation.data || invitation.data.accepted_at || invitation.data.revoked_at) throw new Error('Inbjudan kan inte ändras.');
  if (data.kind === 'resend') return invite(data.companyId, invitation.data.email, invitation.data.role as 'ägare' | 'användare', data.id);
  const revoked = await db.rpc('estim_revoke_invitation',{cid:data.companyId,actor:context.userId,iid:data.id});
  if (revoked.error) throw new Error('Kunde inte återkalla inbjudan.');
});

/** What removing a member affects, for the confirmation; `enabled: false` while MEMBER_REMOVAL_V2 is off. */
export const previewMemberRemoval = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth]).inputValidator(parseRemovalPreview).handler(async ({ context, data }): Promise<RemovalPreview> => {
  const { requireManager } = await import('./access.server');
  await requireManager(context.supabase, context.userId, data.companyId);
  if (process.env['MEMBER_REMOVAL_V2'] !== 'true') return { enabled: false };
  const { supabaseAdmin: db } = await import('@/integrations/supabase/client.server');
  const member = await db.from('company_members').select('user_id').eq('company_id', data.companyId).eq('user_id', data.userId).maybeSingle();
  if (member.error || !member.data) throw new Error('Personen är inte längre medlem.');
  const { readRemovalFacts, previewFromFacts } = await import('./member-removal.server');
  return previewFromFacts(await readRemovalFacts(db, data.companyId, data.userId));
});

/**
 * Read-only check before the invitation form is shown: is the invitation still open, and is it for the signed-in
 * account? Only the token holder learns the invited address, and nothing is changed.
 */
export const inspectInvitation = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth]).inputValidator(parseInspect).handler(async ({ context, data }) => {
  const { hashInvitation } = await import('./access.server');
  const token_hash = await hashInvitation(data.token);
  const { supabaseAdmin: db } = await import('@/integrations/supabase/client.server');
  const [invitation, user] = await Promise.all([
    db.from('company_invitations').select('id,company_id,email,accepted_at,revoked_at,expires_at').eq('token_hash', token_hash).maybeSingle(),
    context.supabase.auth.getUser(),
  ]);
  if (invitation.error || user.error || !user.data.user) throw new Error('Inbjudan kunde inte kontrolleras. Försök igen.');
  if (!invitation.data || invitationStatus(invitation.data) !== 'Skickad') return { status: 'invalid' as const };
  const current = user.data.user.email?.toLowerCase() ?? '';
  const matches = current === invitation.data.email;
  // The name typed when inviting (flag INVITEE_NAMES) is offered only to the invited account itself.
  const { readInviteeName } = await import('./invitee-name.server');
  const inviteeName = matches ? await readInviteeName(db, invitation.data.id, invitation.data.company_id) : null;
  // Only added when there is one, so the answer is unchanged while the flag is off.
  return { status: 'pending' as const, invitedEmail: invitation.data.email, currentEmail: current, matches, ...(inviteeName ? { inviteeName } : {}) };
});

export const acceptInvitation = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth]).inputValidator(parseAccept).handler(async ({ context, data }) => {
  const { hashInvitation } = await import('./access.server');
  const token_hash = await hashInvitation(data.token);
  const { supabaseAdmin: db } = await import('@/integrations/supabase/client.server');
  const invitation = await db.from('company_invitations').select('*').eq('token_hash', token_hash).single();
  const user = await context.supabase.auth.getUser();
  if (!invitation.data || invitationStatus(invitation.data) !== 'Skickad' || invitation.data.email !== user.data.user?.email?.toLowerCase()) throw new Error('Inbjudan är ogiltig, använd eller har gått ut.');
  const company = await db.from('companies').select('active').eq('id', invitation.data.company_id).single();
  const membership = await db.from('company_members').select('company_id').eq('user_id', context.userId).maybeSingle();
  if (membership.error) throw new Error('Inbjudan kan inte användas för detta konto.');
  let inActiveCompany = false;
  if (membership.data) {
    const currentCompany = await db.from('companies').select('active').eq('id', membership.data.company_id).maybeSingle();
    if (currentCompany.error || currentCompany.data?.active !== false) inActiveCompany = true;
  }
  if (!company.data?.active || inActiveCompany) throw new Error('Inbjudan kan inte användas för detta konto.');
  const accepted = await db.rpc('estim_accept_invitation', { iid: invitation.data.id, uid: context.userId, expected_hash: token_hash, display: data.name });
  if (accepted.error) throw new Error('Inbjudan är ogiltig, använd eller har gått ut.');
  // Consume first: a revoked or losing concurrent request must never change credentials.
  const password = await db.auth.admin.updateUserById(context.userId, { password: data.password });
  if (password.error) throw new Error('Inbjudan är accepterad, men lösenordet kunde inte sparas. Använd Glömt lösenord? för att slutföra kontot.');
  const bearer = getRequestHeader('authorization')?.replace(/^Bearer /i, '');
  if (bearer) {
    const result = await db.auth.admin.signOut(bearer, 'global');
    // The password change can already have ended this session; that counts as signed out (only status/code logged).
    if (!sessionAlreadyEnded(result.error)) {
      console.error('[invite] sign-out after accept failed', result.error?.status ?? 'unknown', result.error?.code ?? '');
      throw new Error('Kontot är klart, men utloggningen kunde inte slutföras. Logga ut och försök igen.');
    }
  }
  return { companyId: accepted.data };
});

export const logoutEverywhere = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth]).handler(async () => {
  const bearer = getRequestHeader('authorization')?.replace(/^Bearer /i, '');
  if (!bearer) throw new Error('Logga in igen.');
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  const result = await supabaseAdmin.auth.admin.signOut(bearer, 'global');
  if (result.error) throw new Error('Kunde inte logga ut från alla enheter.');
});