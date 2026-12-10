import { createServerFn } from '@tanstack/react-start';
import { createClient } from '@supabase/supabase-js';
import { parseLogin, loginOutcome, loginAllowed, NO_ACCESS_MESSAGE } from './access-rules';
import { noCompanyPageEnabled } from './no-company';

// Public authentication returns credentials only to the caller who proves the password.
export const passwordLogin = createServerFn({ method: 'POST' }).inputValidator(parseLogin).handler(async ({ data }) => {
  const failure = { ok: false as const, message: 'Fel e-post eller lösenord' };
  const { hashInvitation } = await import('./access.server');
  const h = await hashInvitation(data.email.toLowerCase());
  const { supabaseAdmin: db } = await import('@/integrations/supabase/client.server');
  const attempt = await db.rpc('estim_login_begin', { h });
  if (attempt.error || !attempt.data) return failure;
  const url = process.env['SUPABASE_URL'], key = process.env['SUPABASE_PUBLISHABLE_KEY'];
  if (!url || !key) return failure;
  const auth = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const signed = await auth.auth.signInWithPassword({ email: data.email, password: data.password });
  let allowed = false, lookupOk = true;
  if (signed.data.user) {
    const [member, platform] = await Promise.all([
      db.from('company_members').select('company_id').eq('user_id', signed.data.user.id).maybeSingle(),
      db.from('platform_admins').select('user_id').eq('user_id', signed.data.user.id).maybeSingle(),
    ]);
    lookupOk = !member.error && !platform.error;
    let companyActive = false;
    if (member.data) {
      const company = await db.from('companies').select('active').eq('id', member.data.company_id).maybeSingle();
      lookupOk = lookupOk && !company.error;
      companyActive = Boolean(company.data?.active);
    }
    // A platform admin signs in whatever their own company's state; the administration never depends on it.
    allowed = loginAllowed(Boolean(platform.data), companyActive);
  }
  // A correct password resets the lockout even without access, so a removed person can still open a new invitation.
  const passwordOk = !signed.error && Boolean(signed.data.session);
  const finished = await db.rpc('estim_login_finish', { h, lease: attempt.data, success: passwordOk, email_address: data.email.toLowerCase() });
  // A failed access lookup is never reported as "no access"; it stays the generic failure.
  // With the no-company page on, an account without an active company signs in and is told why; RLS still gives it no
  // company data. A failed lookup stays the generic failure either way.
  const outcome = loginOutcome(passwordOk, !finished.error && lookupOk, allowed || noCompanyPageEnabled());
  if (outcome !== 'ok' || !signed.data.session) {
    if (signed.data.session) await db.auth.admin.signOut(signed.data.session.access_token, 'global');
    return outcome === 'no_access' ? { ok: false as const, message: NO_ACCESS_MESSAGE } : failure;
  }
  return { ok: true as const, session: { access_token: signed.data.session.access_token, refresh_token: signed.data.session.refresh_token } };
});