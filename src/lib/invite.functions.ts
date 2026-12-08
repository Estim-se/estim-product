// Invitation flow v2 (flag INVITE_FLOW_V2, off by default): inspect and accept an invitation with our own token.
// Every function checks the flag, the request origin and the invitation again on the server; the page's choice of
// view is never trusted. Accounts are created only against a pending invitation, a confirmed account never gets a
// password from the link alone, and the invitation is consumed before any credential changes.
import { createServerFn } from '@tanstack/react-start';
import { getRequest, getRequestHeader } from '@tanstack/react-start/server';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { parseAcceptExisting, parseAcceptNew, parseAcceptSignedIn, parseInviteToken, inspectFromLookup, INVITE_UNUSABLE_MESSAGE, type InspectResult, type InvitationLookup } from './invite-rules';

type Session = { access_token: string; refresh_token: string };
export type AcceptResult = { ok: true; session: Session | null; notice?: string };

const SIGN_IN_NOTICE = 'Du är med i företaget. Logga in med ditt lösenord.';
const PASSWORD_NOT_SAVED = 'Du är med i företaget, men lösenordet kunde inte sparas. Välj Glömt lösenord? på inloggningssidan.';

function assertSameOrigin() {
  const origin = getRequestHeader('origin');
  if (!origin || origin !== new URL(getRequest().url).origin) throw new Error('Ogiltig avsändare.');
}

async function server() {
  const { inviteFlowV2Enabled, lookupInvitation } = await import('./invite.server');
  if (!inviteFlowV2Enabled()) throw new Error(INVITE_UNUSABLE_MESSAGE);
  const { supabaseAdmin: db } = await import('@/integrations/supabase/client.server');
  return { db, lookupInvitation };
}

function anonClient() {
  const url = process.env['SUPABASE_URL'], key = process.env['SUPABASE_PUBLISHABLE_KEY'];
  if (!url || !key) return null;
  return import('@supabase/supabase-js').then(({ createClient }) => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }));
}

/** Signs in with the new password and returns the tokens, or null when that does not work right away. */
async function signIn(email: string, password: string): Promise<Session | null> {
  const auth = await anonClient();
  if (!auth) return null;
  const signed = await auth.auth.signInWithPassword({ email, password });
  if (signed.error || !signed.data.session) return null;
  return { access_token: signed.data.session.access_token, refresh_token: signed.data.session.refresh_token };
}

/** A strong random password that also meets any character-class policy; nobody ever learns it. */
function lockedPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/[+/=]/g, '') + 'aA1!';
}

function pendingForJoin(lookup: InvitationLookup): lookup is InvitationLookup & { id: string; email: string } {
  return lookup.status === 'pending' && lookup.membership === 'none' && Boolean(lookup.id) && Boolean(lookup.email);
}

/** Public: what the invitation page may show for this token. Only the token holder can ask. */
export const inspectInvitationV2 = createServerFn({ method: 'POST' }).inputValidator(parseInviteToken).handler(async ({ data }): Promise<InspectResult> => {
  const { inviteFlowV2Enabled, lookupInvitation } = await import('./invite.server');
  if (!inviteFlowV2Enabled()) return { status: 'disabled' };
  assertSameOrigin();
  const { supabaseAdmin: db } = await import('@/integrations/supabase/client.server');
  const { lookup } = await lookupInvitation(db, data.token);
  const result = inspectFromLookup(lookup);
  if (result.status !== 'pending') return result;
  // The name typed when inviting (flag INVITEE_NAMES) is only a suggestion the page fills in; the person can change it.
  const { readInviteeName } = await import('./invitee-name.server');
  const inviteeName = await readInviteeName(db, lookup.id!, lookup.company_id!);
  // Only added when there is one, so the answer is unchanged while the flag is off.
  return inviteeName ? { ...result, inviteeName } : result;
});

/** Public: creates the account for a new address (or confirms an unconfirmed one) and joins the company. */
export const acceptNewAccount = createServerFn({ method: 'POST' }).inputValidator(parseAcceptNew).handler(async ({ data }): Promise<AcceptResult> => {
  const { db, lookupInvitation } = await server();
  assertSameOrigin();
  let { hash, lookup } = await lookupInvitation(db, data.token);
  const allowed = (l: InvitationLookup) => pendingForJoin(l) && !l.platform && (l.account === 'none' || l.account === 'unconfirmed');
  if (!allowed(lookup)) throw new Error(INVITE_UNUSABLE_MESSAGE);
  let uid = lookup.user_id ?? null;
  if (lookup.account === 'none') {
    const created = await db.auth.admin.createUser({ email: lookup.email!, email_confirm: true });
    if (created.error || !created.data.user) {
      // A concurrent request may have created it; it is then confirmed without a password, which this path never touches.
      ({ hash, lookup } = await lookupInvitation(db, data.token));
      if (!allowed(lookup)) throw new Error(INVITE_UNUSABLE_MESSAGE);
      uid = lookup.user_id ?? null;
    } else uid = created.data.user.id;
  }
  if (!uid) throw new Error(INVITE_UNUSABLE_MESSAGE);
  if (lookup.account === 'unconfirmed') {
    // A duplicate request that arrives after another one confirmed the account must not overwrite its password.
    const fresh = await db.auth.admin.getUserById(uid);
    if (fresh.error || !fresh.data.user || fresh.data.user.email_confirmed_at) throw new Error(INVITE_UNUSABLE_MESSAGE);
    // A password set at sign-up by someone else stops working in the same call that confirms the address.
    const confirmed = await db.auth.admin.updateUserById(uid, { email_confirm: true, password: lockedPassword() });
    if (confirmed.error) throw new Error('Kontot kunde inte skapas. Försök igen.');
  }
  const accepted = await db.rpc('estim_accept_invitation', { iid: lookup.id!, uid, expected_hash: hash, display: data.name });
  if (accepted.error) throw new Error('Inbjudan kunde inte slutföras. Kontot finns nu: välj Glömt lösenord? på inloggningssidan och öppna sedan inbjudan igen.');
  const saved = await db.auth.admin.updateUserById(uid, { password: data.password });
  if (saved.error) return { ok: true, session: null, notice: PASSWORD_NOT_SAVED };
  const session = await signIn(lookup.email!, data.password);
  return session ? { ok: true, session } : { ok: true, session: null, notice: SIGN_IN_NOTICE };
});

/** Public: an existing account proves its current password; the password is never changed. */
export const acceptExistingAccount = createServerFn({ method: 'POST' }).inputValidator(parseAcceptExisting).handler(async ({ data }): Promise<AcceptResult> => {
  const { db, lookupInvitation } = await server();
  assertSameOrigin();
  const wrong = 'Fel lösenord, eller för många försök. Försök igen om en stund.';
  const { hash, lookup } = await lookupInvitation(db, data.token);
  if (!pendingForJoin(lookup) || lookup.account !== 'password' || !lookup.user_id) throw new Error(INVITE_UNUSABLE_MESSAGE);
  const { hashInvitation } = await import('./access.server');
  const h = await hashInvitation(lookup.email);
  const attempt = await db.rpc('estim_login_begin', { h });
  if (attempt.error || !attempt.data) throw new Error(wrong);
  const auth = await anonClient();
  if (!auth) throw new Error(wrong);
  const signed = await auth.auth.signInWithPassword({ email: lookup.email, password: data.password });
  const session = signed.data.session;
  const passwordOk = !signed.error && Boolean(session) && signed.data.user?.id === lookup.user_id;
  let joined = false;
  if (passwordOk) {
    // An empty name keeps the account's current display name.
    const accepted = await db.rpc('estim_accept_invitation', { iid: lookup.id, uid: lookup.user_id, expected_hash: hash, display: '' });
    joined = !accepted.error;
  }
  // The lockout always learns whether the password was right, whatever happened with the invitation.
  const finished = await db.rpc('estim_login_finish', { h, lease: attempt.data, success: passwordOk, email_address: lookup.email });
  if (finished.error) console.error('[invite] lockout finish failed', finished.error.code ?? 'unknown');
  if (!passwordOk) {
    if (session) await db.auth.admin.signOut(session.access_token, 'local');
    throw new Error(wrong);
  }
  if (!joined) {
    // Only this new session ends; the account stays signed in on its other devices.
    await db.auth.admin.signOut(session!.access_token, 'local');
    throw new Error(INVITE_UNUSABLE_MESSAGE);
  }
  // Joining ends every other session of the account, so nobody who signed in earlier (for example with a password
  // someone else chose at sign-up) keeps access to the company. If that cannot be confirmed, this session ends too.
  const others = await db.auth.admin.signOut(session!.access_token, 'others');
  if (others.error) {
    console.error('[invite] sign-out of other sessions failed', others.error.status ?? 'unknown');
    await db.auth.admin.signOut(session!.access_token, 'global');
    return { ok: true, session: null, notice: 'Du är med i företaget. Logga in igen.' };
  }
  return { ok: true, session: { access_token: session!.access_token, refresh_token: session!.refresh_token } };
});

/**
 * Signed in as the invited account that has no password yet (for example from an invitation link sent before v2): it
 * sets one now. Setting a password ends the account's other sessions; this one continues with fresh tokens. An account
 * that already has a password joins through acceptExistingAccount instead, so its password is always proven.
 */
export const acceptSignedIn = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth]).inputValidator(parseAcceptSignedIn).handler(async ({ context, data }): Promise<AcceptResult> => {
  const { db, lookupInvitation } = await server();
  assertSameOrigin();
  const [valid, user] = await Promise.all([context.supabase.rpc('estim_session_valid'), context.supabase.auth.getUser()]);
  if (valid.error || valid.data !== true || user.error || !user.data.user) throw new Error('Logga in igen.');
  const email = user.data.user.email?.toLowerCase() ?? '';
  const { hash, lookup } = await lookupInvitation(db, data.token);
  if (!pendingForJoin(lookup) || lookup.user_id !== context.userId || lookup.email !== email) throw new Error(INVITE_UNUSABLE_MESSAGE);
  if (lookup.account === 'password') throw new Error('Kontot har redan ett lösenord. Ange det för att gå med.');
  const accepted = await db.rpc('estim_accept_invitation', { iid: lookup.id, uid: context.userId, expected_hash: hash, display: data.name });
  if (accepted.error) throw new Error(INVITE_UNUSABLE_MESSAGE);
  // An admin password change ends the account's sessions, so sign in again with the new password right away.
  const saved = await db.auth.admin.updateUserById(context.userId, { password: data.password });
  if (saved.error) return { ok: true, session: null, notice: PASSWORD_NOT_SAVED };
  const session = await signIn(email, data.password);
  return session ? { ok: true, session } : { ok: true, session: null, notice: SIGN_IN_NOTICE };
});
