import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { INVITE_NOT_SENT_MESSAGE, INVITE_UNUSABLE_MESSAGE } from '@/lib/invite-rules';

// Server functions run their validator and handler directly; no network, no real Supabase or Resend.
type Handler = (opts: { data: unknown; context?: unknown }) => unknown;
vi.mock('@tanstack/react-start', () => {
  const builder = () => {
    let validate: (input: unknown) => unknown = input => input;
    const api = {
      middleware: () => api,
      inputValidator: (fn: (input: unknown) => unknown) => { validate = fn; return api; },
      handler: (fn: Handler) => (opts: { data?: unknown; context?: unknown }) => fn({ data: validate(opts.data), context: opts.context }),
    };
    return api;
  };
  return { createServerFn: builder, createMiddleware: () => ({ server: () => ({}) }) };
});
const request = vi.hoisted(() => ({ origin: 'https://app.test' as string | undefined }));
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeader: (name: string) => (name === 'origin' ? request.origin : undefined), getRequest: () => ({ url: 'https://app.test/_server' }) }));
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));

const fake = vi.hoisted(() => ({
  lookup: null as unknown,
  lookups: [] as unknown[],
  rpc: vi.fn(),
  createUser: vi.fn(),
  updateUserById: vi.fn(),
  getUserById: vi.fn(),
  signOut: vi.fn(),
  signIn: vi.fn(),
  updates: [] as { table: string; values: unknown; id: unknown }[],
  calls: [] as string[],
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { signInWithPassword: (...a: unknown[]) => { fake.calls.push('signIn'); return fake.signIn(...a); } } }) }));
vi.mock('@/integrations/supabase/client.server', () => ({
  supabaseAdmin: {
    rpc: (name: string, args: unknown) => { fake.calls.push(name); return fake.rpc(name, args); },
    from: (table: string) => ({ update: (values: unknown) => ({ eq: (_c: string, id: unknown) => ({ is: async () => { fake.updates.push({ table, values, id }); return { error: null }; } }) }) }),
    auth: { admin: {
      createUser: (...a: unknown[]) => { fake.calls.push('createUser'); return fake.createUser(...a); },
      updateUserById: (...a: unknown[]) => { fake.calls.push('updateUserById'); return fake.updateUserById(...a); },
      getUserById: (...a: unknown[]) => { fake.calls.push('getUserById'); return fake.getUserById(...a); },
      signOut: (...a: unknown[]) => { fake.calls.push('signOut'); return fake.signOut(...a); },
    } },
  },
}));

const TOKEN = 'a'.repeat(64);
const UID = '00000000-0000-4000-8000-000000000001';
const row = (over: Record<string, unknown> = {}) => ({ status: 'pending', id: 'inv-1', company_id: 'c1', email: 'b@example.com', role: 'användare', company_name: 'Bygg AB', inviter_name: 'Anna', account: 'none', platform: false, user_id: null, membership: 'none', ...over });
const session = { access_token: 'new-access', refresh_token: 'new-refresh' };

afterAll(() => { delete process.env['INVITE_FLOW_V2']; });

beforeEach(() => {
  vi.clearAllMocks();
  fake.calls = []; fake.updates = []; fake.lookups = [];
  request.origin = 'https://app.test';
  process.env['INVITE_FLOW_V2'] = 'true';
  process.env['SUPABASE_URL'] = 'https://db.test';
  process.env['SUPABASE_PUBLISHABLE_KEY'] = 'public';
  fake.lookup = row();
  fake.rpc.mockImplementation(async (name: string) => {
    if (name === 'estim_invitation_lookup') return { data: fake.lookups.length ? fake.lookups.shift() : fake.lookup, error: null };
    if (name === 'estim_login_begin') return { data: 'lease', error: null };
    if (name === 'estim_session_valid') return { data: true, error: null };
    return { data: 'c1', error: null };
  });
  fake.createUser.mockResolvedValue({ data: { user: { id: UID } }, error: null });
  fake.updateUserById.mockResolvedValue({ data: {}, error: null });
  fake.getUserById.mockResolvedValue({ data: { user: { id: UID, email_confirmed_at: null } }, error: null });
  fake.signOut.mockResolvedValue({ error: null });
  fake.signIn.mockResolvedValue({ data: { user: { id: UID }, session }, error: null });
});

const rpcArgs = (name: string) => fake.rpc.mock.calls.filter(([n]) => n === name).map(([, a]) => a as Record<string, unknown>);

describe('flag off', () => {
  it('reports the flow as disabled and refuses every accept', async () => {
    process.env['INVITE_FLOW_V2'] = '';
    const fns = await import('@/lib/invite.functions');
    expect(await fns.inspectInvitationV2({ data: { token: TOKEN } })).toEqual({ status: 'disabled' });
    await expect(fns.acceptNewAccount({ data: { token: TOKEN, name: 'Maja', password: '1234567890' } })).rejects.toThrow(INVITE_UNUSABLE_MESSAGE);
    await expect(fns.acceptExistingAccount({ data: { token: TOKEN, password: '1234567890' } })).rejects.toThrow(INVITE_UNUSABLE_MESSAGE);
    expect(fake.calls).toEqual([]);
  });
});

describe('inspectInvitationV2', () => {
  it('hashes the token in lower case and returns no user id', async () => {
    const { inspectInvitationV2 } = await import('@/lib/invite.functions');
    fake.lookup = row({ user_id: UID, account: 'password' });
    const upper = await inspectInvitationV2({ data: { token: 'A'.repeat(64) } });
    const lower = await inspectInvitationV2({ data: { token: 'a'.repeat(64) } });
    expect(rpcArgs('estim_invitation_lookup')[0]).toEqual(rpcArgs('estim_invitation_lookup')[1]);
    expect(upper).toEqual(lower);
    expect(JSON.stringify(upper)).not.toContain(UID);
  });
  it('refuses another origin', async () => {
    const { inspectInvitationV2 } = await import('@/lib/invite.functions');
    request.origin = 'https://evil.test';
    await expect(inspectInvitationV2({ data: { token: TOKEN } })).rejects.toThrow('Ogiltig avsändare.');
  });
});

describe('acceptNewAccount', () => {
  const input = { token: TOKEN, name: 'Maja', password: 'hemligt-lösen-1' };

  it('creates the account without a password, joins, then sets the password and signs in', async () => {
    const { acceptNewAccount } = await import('@/lib/invite.functions');
    expect(await acceptNewAccount({ data: input })).toEqual({ ok: true, session });
    expect(fake.calls).toEqual(['estim_invitation_lookup', 'createUser', 'estim_accept_invitation', 'updateUserById', 'signIn']);
    expect(fake.createUser.mock.calls[0]![0]).toEqual({ email: 'b@example.com', email_confirm: true });
    expect(rpcArgs('estim_accept_invitation')[0]).toMatchObject({ iid: 'inv-1', uid: UID, display: 'Maja' });
    expect(fake.updateUserById.mock.calls[0]).toEqual([UID, { password: 'hemligt-lösen-1' }]);
  });

  it('confirms an unconfirmed account with a locked password before joining', async () => {
    const { acceptNewAccount } = await import('@/lib/invite.functions');
    fake.lookup = row({ account: 'unconfirmed', user_id: UID });
    await acceptNewAccount({ data: input });
    expect(fake.calls).toEqual(['estim_invitation_lookup', 'getUserById', 'updateUserById', 'estim_accept_invitation', 'updateUserById', 'signIn']);
    const first = fake.updateUserById.mock.calls[0]![1] as { email_confirm: boolean; password: string };
    expect(first.email_confirm).toBe(true);
    expect(first.password).not.toBe(input.password);
    expect(first.password.length).toBeGreaterThanOrEqual(40);
  });

  it('never sets a password when joining fails', async () => {
    const { acceptNewAccount } = await import('@/lib/invite.functions');
    fake.rpc.mockImplementation(async (name: string) => (name === 'estim_invitation_lookup' ? { data: fake.lookup, error: null } : { data: null, error: { message: 'Invalid invitation' } }));
    await expect(acceptNewAccount({ data: input })).rejects.toThrow('Inbjudan kunde inte slutföras');
    expect(fake.calls).not.toContain('updateUserById');
  });

  it('refuses a confirmed account, a platform admin, another company and a used invitation without touching accounts', async () => {
    const { acceptNewAccount } = await import('@/lib/invite.functions');
    for (const over of [{ account: 'passwordless', user_id: UID }, { account: 'password', user_id: UID }, { platform: true }, { membership: 'other' }, { membership: 'this' }, { status: 'accepted' }, { status: 'revoked' }, { status: 'expired' }, { status: 'inactive' }]) {
      fake.calls = []; fake.lookup = row(over);
      await expect(acceptNewAccount({ data: input }), JSON.stringify(over)).rejects.toThrow(INVITE_UNUSABLE_MESSAGE);
      expect(fake.calls).toEqual(['estim_invitation_lookup']);
    }
  });

  it('loses a race cleanly: the account another request created is never given this password', async () => {
    const { acceptNewAccount } = await import('@/lib/invite.functions');
    fake.createUser.mockResolvedValue({ data: { user: null }, error: { code: 'email_exists' } });
    fake.lookups = [row(), row({ account: 'passwordless', user_id: UID })];
    await expect(acceptNewAccount({ data: input })).rejects.toThrow(INVITE_UNUSABLE_MESSAGE);
    expect(fake.calls).toEqual(['estim_invitation_lookup', 'createUser', 'estim_invitation_lookup']);
  });

  it('never overwrites the password when a duplicate request finds the account already confirmed', async () => {
    const { acceptNewAccount } = await import('@/lib/invite.functions');
    fake.lookup = row({ account: 'unconfirmed', user_id: UID });
    fake.getUserById.mockResolvedValue({ data: { user: { id: UID, email_confirmed_at: '2026-11-29T10:00:00Z' } }, error: null });
    await expect(acceptNewAccount({ data: input })).rejects.toThrow(INVITE_UNUSABLE_MESSAGE);
    expect(fake.calls).toEqual(['estim_invitation_lookup', 'getUserById']);
  });

  it('keeps the membership and says so when the password cannot be saved or sign-in fails', async () => {
    const { acceptNewAccount } = await import('@/lib/invite.functions');
    fake.updateUserById.mockResolvedValueOnce({ data: null, error: { message: 'weak' } });
    expect(await acceptNewAccount({ data: input })).toMatchObject({ ok: true, session: null, notice: expect.stringContaining('Glömt lösenord') });
    fake.signIn.mockResolvedValueOnce({ data: { user: null, session: null }, error: { message: 'x' } });
    expect(await acceptNewAccount({ data: input })).toMatchObject({ ok: true, session: null, notice: expect.stringContaining('Logga in') });
  });
});

describe('acceptExistingAccount', () => {
  const input = { token: TOKEN, password: 'rätt-lösenord' };
  beforeEach(() => { fake.lookup = row({ account: 'password', user_id: UID }); });

  it('joins with the current password, keeps name and password, reports success to the lockout and ends other sessions', async () => {
    const { acceptExistingAccount } = await import('@/lib/invite.functions');
    expect(await acceptExistingAccount({ data: input })).toEqual({ ok: true, session });
    expect(fake.calls).toEqual(['estim_invitation_lookup', 'estim_login_begin', 'signIn', 'estim_accept_invitation', 'estim_login_finish', 'signOut']);
    expect(fake.signOut.mock.calls).toEqual([['new-access', 'others']]);
    expect(rpcArgs('estim_accept_invitation')[0]).toMatchObject({ uid: UID, display: '' });
    expect(rpcArgs('estim_login_finish')[0]).toMatchObject({ success: true, lease: 'lease' });
    expect(fake.calls).not.toContain('updateUserById');
  });

  it('ends this session too and asks for a new sign-in when other sessions cannot be ended', async () => {
    const { acceptExistingAccount } = await import('@/lib/invite.functions');
    fake.signOut.mockResolvedValueOnce({ error: { status: 500 } });
    expect(await acceptExistingAccount({ data: input })).toEqual({ ok: true, session: null, notice: 'Du är med i företaget. Logga in igen.' });
    expect(fake.signOut.mock.calls).toEqual([['new-access', 'others'], ['new-access', 'global']]);
  });

  it('counts a wrong password in the lockout and joins nothing', async () => {
    const { acceptExistingAccount } = await import('@/lib/invite.functions');
    fake.signIn.mockResolvedValue({ data: { user: null, session: null }, error: { message: 'Invalid login credentials' } });
    await expect(acceptExistingAccount({ data: input })).rejects.toThrow('Fel lösenord');
    expect(rpcArgs('estim_login_finish')[0]).toMatchObject({ success: false });
    expect(fake.calls).not.toContain('estim_accept_invitation');
  });

  it('stops before signing in while the address is locked out', async () => {
    const { acceptExistingAccount } = await import('@/lib/invite.functions');
    fake.rpc.mockImplementation(async (name: string) => (name === 'estim_invitation_lookup' ? { data: fake.lookup, error: null } : { data: null, error: null }));
    await expect(acceptExistingAccount({ data: input })).rejects.toThrow('Fel lösenord');
    expect(fake.calls).not.toContain('signIn');
  });

  it('ends only the new session when joining fails, and still reports the right password', async () => {
    const { acceptExistingAccount } = await import('@/lib/invite.functions');
    fake.rpc.mockImplementation(async (name: string) => {
      if (name === 'estim_invitation_lookup') return { data: fake.lookup, error: null };
      if (name === 'estim_login_begin') return { data: 'lease', error: null };
      if (name === 'estim_accept_invitation') return { data: null, error: { message: 'Already a member' } };
      return { data: null, error: null };
    });
    await expect(acceptExistingAccount({ data: input })).rejects.toThrow(INVITE_UNUSABLE_MESSAGE);
    expect(fake.signOut.mock.calls).toEqual([['new-access', 'local']]);
    expect(rpcArgs('estim_login_finish')[0]).toMatchObject({ success: true });
  });

  it('refuses before any password check when the account has no password or is in a company', async () => {
    const { acceptExistingAccount } = await import('@/lib/invite.functions');
    for (const over of [{ account: 'passwordless' }, { account: 'none', user_id: null }, { membership: 'other' }, { status: 'revoked' }]) {
      fake.calls = []; fake.lookup = row({ account: 'password', user_id: UID, ...over });
      await expect(acceptExistingAccount({ data: input })).rejects.toThrow(INVITE_UNUSABLE_MESSAGE);
      expect(fake.calls).toEqual(['estim_invitation_lookup']);
    }
  });
});

describe('acceptSignedIn', () => {
  const user = (email: string, valid = true) => ({ supabase: { rpc: async () => ({ data: valid, error: null }), auth: { getUser: async () => ({ data: { user: { email } }, error: null }) } }, userId: UID });
  const input = { token: TOKEN, name: 'Maja', password: 'nytt-lösenord' };

  it('lets an account without a password join, set one after joining, and continue with fresh tokens', async () => {
    const { acceptSignedIn } = await import('@/lib/invite.functions');
    fake.lookup = row({ account: 'passwordless', user_id: UID });
    expect(await acceptSignedIn({ data: input, context: user('B@example.com') } as never)).toEqual({ ok: true, session });
    expect(fake.calls).toEqual(['estim_invitation_lookup', 'estim_accept_invitation', 'updateUserById', 'signIn']);
    expect(fake.updateUserById.mock.calls[0]).toEqual([UID, { password: 'nytt-lösenord' }]);
  });

  it('refuses an account that already has a password, so that password is always proven instead', async () => {
    const { acceptSignedIn } = await import('@/lib/invite.functions');
    fake.lookup = row({ account: 'password', user_id: UID });
    await expect(acceptSignedIn({ data: input, context: user('b@example.com') } as never)).rejects.toThrow('redan ett lösenord');
    expect(fake.calls).toEqual(['estim_invitation_lookup']);
  });

  it('refuses another account, another user id or an ended session without joining', async () => {
    const { acceptSignedIn } = await import('@/lib/invite.functions');
    fake.lookup = row({ account: 'passwordless', user_id: UID });
    await expect(acceptSignedIn({ data: input, context: user('a@example.com') } as never)).rejects.toThrow(INVITE_UNUSABLE_MESSAGE);
    fake.lookup = row({ account: 'passwordless', user_id: '00000000-0000-4000-8000-000000000009' });
    await expect(acceptSignedIn({ data: input, context: user('b@example.com') } as never)).rejects.toThrow(INVITE_UNUSABLE_MESSAGE);
    await expect(acceptSignedIn({ data: input, context: user('b@example.com', false) } as never)).rejects.toThrow('Logga in igen.');
    expect(fake.calls).not.toContain('estim_accept_invitation');
    expect(fake.calls).not.toContain('updateUserById');
  });

  it('never sets a password when joining fails', async () => {
    const { acceptSignedIn } = await import('@/lib/invite.functions');
    fake.lookup = row({ account: 'passwordless', user_id: UID });
    fake.rpc.mockImplementation(async (name: string) => (name === 'estim_invitation_lookup' ? { data: fake.lookup, error: null } : { data: null, error: { message: 'Invalid invitation' } }));
    await expect(acceptSignedIn({ data: input, context: user('b@example.com') } as never)).rejects.toThrow(INVITE_UNUSABLE_MESSAGE);
    expect(fake.calls).not.toContain('updateUserById');
  });
});

describe('sendInvitation', () => {
  const env = { RESEND_NOTIFY_ENABLED: 'true', RESEND_API_KEY: 'key', RESEND_FROM: 'estim <noreply@estim.se>' };
  const input = { companyId: 'c1', actor: UID, recipient: 'b@example.com', role: 'användare' as const, companyName: 'Bygg AB', inviterName: 'Anna', origin: 'https://app.estim.se', expiresAt: '2030-01-01T00:00:00Z' };
  beforeEach(() => { fake.rpc.mockImplementation(async (name: string) => (name === 'estim_save_invitation' ? { data: 'inv-new', error: null } : { data: true, error: null })); });

  it('mails our own link and then revokes older links', async () => {
    const { sendInvitation } = await import('@/lib/invite.server');
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    const send = vi.fn().mockResolvedValue('id');
    expect(await sendInvitation(supabaseAdmin as never, input, env, send)).toEqual({ result: 'sent', invitationId: 'inv-new' });
    const mail = send.mock.calls[0]![0] as { to: string; html: string; idempotencyKey: string };
    expect(mail.to).toBe('b@example.com');
    expect(mail.html).toMatch(/https:\/\/app\.estim\.se\/inbjudan\?token=[0-9a-f]{64}/);
    expect(mail.idempotencyKey).toMatch(/^invite:inv-new:[0-9a-f]{16}$/);
    expect(rpcArgs('estim_save_invitation')[0]).not.toHaveProperty('previous_id');
    expect(rpcArgs('estim_finish_invitation_send')[0]).toEqual({ cid: 'c1', iid: 'inv-new' });
    expect(fake.updates).toEqual([]);
  });

  it('welcomes the first owner of a new company in the mail', async () => {
    const { sendInvitation } = await import('@/lib/invite.server');
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    const send = vi.fn().mockResolvedValue('id');
    await sendInvitation(supabaseAdmin as never, { ...input, role: 'ägare', inviterName: null, newCompany: true }, env, send);
    const mail = send.mock.calls[0]![0] as { html: string; text: string };
    expect(mail.html).toContain('Välkommen till estim');
    expect(mail.text).toContain('Bygg AB har lagts upp i estim, och du är inbjuden som ägare.');
  });

  it('sends the card-layout mail only with INVITE_MAIL_CARD=true, with the same link and key', async () => {
    const { sendInvitation } = await import('@/lib/invite.server');
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    const send = vi.fn().mockResolvedValue('id');
    await sendInvitation(supabaseAdmin as never, input, { ...env, INVITE_MAIL_CARD: 'true' }, send);
    const card = send.mock.calls[0]![0] as { subject: string; html: string; text: string; idempotencyKey: string };
    expect(card.subject).toBe('Inbjudan till Bygg AB i estim');
    expect(card.html).toContain('Du är inbjuden till Bygg AB');
    expect(card.html).toContain('https://app.estim.se/email/wordmark.png');
    expect(card.html).toMatch(/https:\/\/app\.estim\.se\/inbjudan\?token=[0-9a-f]{64}/);
    expect(card.text).toContain('Inbjuden av: Anna');
    expect(card.idempotencyKey).toMatch(/^invite:inv-new:[0-9a-f]{16}$/);

    const old = vi.fn().mockResolvedValue('id');
    await sendInvitation(supabaseAdmin as never, input, env, old);
    const mail = old.mock.calls[0]![0] as { html: string };
    expect(mail.html).toContain('Du har blivit inbjuden');
    expect(mail.html).not.toContain('wordmark.png');
  });

  it('revokes only the new row when the provider refuses, leaving older links open', async () => {
    const { sendInvitation } = await import('@/lib/invite.server');
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    await expect(sendInvitation(supabaseAdmin as never, input, env, vi.fn().mockRejectedValue(new Error('resend_422')))).rejects.toThrow(INVITE_NOT_SENT_MESSAGE);
    expect(fake.updates).toHaveLength(1);
    expect(fake.updates[0]).toMatchObject({ table: 'company_invitations', id: 'inv-new' });
    expect(fake.calls).not.toContain('estim_finish_invitation_send');
  });

  it('retries once with the same key after an uncertain failure and finishes when it goes through', async () => {
    const { sendInvitation } = await import('@/lib/invite.server');
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    const send = vi.fn().mockRejectedValueOnce(new Error('resend_409')).mockResolvedValueOnce('id');
    expect((await sendInvitation(supabaseAdmin as never, input, env, send)).result).toBe('sent');
    expect(send).toHaveBeenCalledTimes(2);
    expect((send.mock.calls[0]![0] as { idempotencyKey: string }).idempotencyKey).toBe((send.mock.calls[1]![0] as { idempotencyKey: string }).idempotencyKey);
    expect(fake.updates).toEqual([]);
  });

  it('never revokes once a send may have gone out', async () => {
    const { sendInvitation } = await import('@/lib/invite.server');
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    for (const second of [new Error('resend_503'), new Error('resend_422')]) {
      fake.updates = []; fake.calls = [];
      const send = vi.fn().mockRejectedValueOnce(new Error('The operation was aborted due to timeout')).mockRejectedValueOnce(second);
      expect(await sendInvitation(supabaseAdmin as never, input, env, send)).toEqual({ result: 'uncertain', invitationId: 'inv-new' });
      expect(fake.updates).toEqual([]);
      expect(fake.calls).not.toContain('estim_finish_invitation_send');
    }
  });

  it('refuses to save anything while Resend is not enabled', async () => {
    const { sendInvitation } = await import('@/lib/invite.server');
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    await expect(sendInvitation(supabaseAdmin as never, input, { ...env, RESEND_NOTIFY_ENABLED: 'false' }, vi.fn())).rejects.toThrow('inte aktiverad');
    expect(fake.calls).toEqual([]);
  });

  it('translates a refused save', async () => {
    const { sendInvitation } = await import('@/lib/invite.server');
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    fake.rpc.mockResolvedValue({ data: null, error: { message: 'Already a member' } });
    await expect(sendInvitation(supabaseAdmin as never, input, env, vi.fn())).rejects.toThrow('Adressen tillhör redan ett företag i estim.');
  });
});
