import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_ACCESS_MESSAGE } from '@/lib/access-rules';

// Server functions run their validator and handler directly; no network, no real Supabase.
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
  return { createServerFn: builder };
});
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeader: (name: string) => (name === 'origin' ? 'https://app.test' : undefined), getRequest: () => ({ url: 'https://app.test/' }) }));
vi.mock('@/lib/access.server', async importOriginal => ({ ...(await importOriginal<object>()), requireManager: async () => ({ platform: true, membership: null }) }));
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));

const fake = vi.hoisted(() => ({
  signIn: vi.fn(),
  rpc: vi.fn(),
  signOut: vi.fn(),
  updateUserById: vi.fn(),
  rows: {} as Record<string, { data: unknown; error: unknown }>,
  rowQueues: {} as Record<string, Array<{ data: unknown; error: unknown }>>,
  inserts: [] as string[],
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { signInWithPassword: fake.signIn } }) }));
vi.mock('@/integrations/supabase/client.server', () => {
  const nextRow = (table: string) => {
    const queue = fake.rowQueues[table];
    if (queue && queue.length > 0) return queue.shift()!;
    return fake.rows[table] ?? { data: null, error: null };
  };
  const from = (table: string) => {
    const query = { select: () => query, eq: () => query, single: async () => nextRow(table), maybeSingle: async () => nextRow(table), insert: async () => { fake.inserts.push(table); return { error: null }; } };
    return query;
  };
  return { supabaseAdmin: { from, rpc: fake.rpc, auth: { admin: { signOut: fake.signOut, updateUserById: fake.updateUserById } } } };
});

const session = { access_token: 'access', refresh_token: 'refresh' };
const input = { email: 'Ex@Example.com', password: '1234567890' };

beforeEach(() => {
  vi.clearAllMocks();
  fake.rows = {};
  fake.rowQueues = {};
  fake.inserts = [];
  process.env['SUPABASE_URL'] = 'https://db.test';
  process.env['SUPABASE_PUBLISHABLE_KEY'] = 'public';
  fake.rpc.mockImplementation(async (name: string) => (name === 'estim_login_begin' ? { data: 'lease', error: null } : { data: null, error: null }));
  fake.signOut.mockResolvedValue({ error: null });
  fake.updateUserById.mockResolvedValue({ error: null });
  // The committed .env may switch the no-company page on; these tests state it.
  vi.stubEnv('VITE_NO_COMPANY_PAGE', '');
});
afterEach(() => { vi.unstubAllEnvs(); });

function finishedWith() {
  const call = fake.rpc.mock.calls.find(([name]) => name === 'estim_login_finish');
  return (call?.[1] as { success: boolean } | undefined)?.success;
}

describe('passwordLogin', () => {
  it('counts a correct password without a company as a success and tells only that caller', async () => {
    const { passwordLogin } = await import('@/lib/login.functions');
    fake.signIn.mockResolvedValue({ data: { user: { id: 'u1' }, session }, error: null });
    const result = await passwordLogin({ data: input });
    expect(result).toEqual({ ok: false, message: NO_ACCESS_MESSAGE });
    expect(finishedWith()).toBe(true);
    expect(fake.signOut).toHaveBeenCalledWith('access', 'global');
  });

  it('keeps the generic failure and counts a wrong password', async () => {
    const { passwordLogin } = await import('@/lib/login.functions');
    fake.signIn.mockResolvedValue({ data: { user: null, session: null }, error: { message: 'Invalid login credentials' } });
    const result = await passwordLogin({ data: input });
    expect(result).toEqual({ ok: false, message: 'Fel e-post eller lösenord' });
    expect(finishedWith()).toBe(false);
  });

  it('never reports "no access" when the access lookup fails', async () => {
    const { passwordLogin } = await import('@/lib/login.functions');
    fake.signIn.mockResolvedValue({ data: { user: { id: 'u1' }, session }, error: null });
    fake.rows['company_members'] = { data: null, error: { message: 'boom' } };
    const result = await passwordLogin({ data: input });
    expect(result).toEqual({ ok: false, message: 'Fel e-post eller lösenord' });
    expect(fake.signOut).toHaveBeenCalled();
  });

  it('signs in a member of an active company unchanged', async () => {
    const { passwordLogin } = await import('@/lib/login.functions');
    fake.signIn.mockResolvedValue({ data: { user: { id: 'u1' }, session }, error: null });
    fake.rows['company_members'] = { data: { company_id: 'c1' }, error: null };
    fake.rows['companies'] = { data: { active: true }, error: null };
    const result = await passwordLogin({ data: input });
    expect(result).toEqual({ ok: true, session });
    expect(finishedWith()).toBe(true);
    expect(fake.signOut).not.toHaveBeenCalled();
  });
});

describe('passwordLogin with VITE_NO_COMPANY_PAGE', () => {
  beforeEach(() => { vi.stubEnv('VITE_NO_COMPANY_PAGE', 'true'); });

  it('signs in an account without a company, or in a deactivated company, so the app can say why', async () => {
    const { passwordLogin } = await import('@/lib/login.functions');
    fake.signIn.mockResolvedValue({ data: { user: { id: 'u1' }, session }, error: null });
    expect(await passwordLogin({ data: input })).toEqual({ ok: true, session });
    fake.rows['company_members'] = { data: { company_id: 'c1' }, error: null };
    fake.rows['companies'] = { data: { active: false }, error: null };
    expect(await passwordLogin({ data: input })).toEqual({ ok: true, session });
    expect(fake.signOut).not.toHaveBeenCalled();
  });

  it('still refuses a wrong password and a failed lookup', async () => {
    const { passwordLogin } = await import('@/lib/login.functions');
    fake.signIn.mockResolvedValue({ data: { user: null, session: null }, error: { message: 'Invalid login credentials' } });
    expect(await passwordLogin({ data: input })).toEqual({ ok: false, message: 'Fel e-post eller lösenord' });
    fake.signIn.mockResolvedValue({ data: { user: { id: 'u1' }, session }, error: null });
    fake.rows['company_members'] = { data: null, error: { message: 'boom' } };
    expect(await passwordLogin({ data: input })).toEqual({ ok: false, message: 'Fel e-post eller lösenord' });
    expect(fake.signOut).toHaveBeenCalledWith('access', 'global');
  });
});

describe('inspectInvitation', () => {
  const token = 'a'.repeat(64);
  const open = { email: 'b@example.com', accepted_at: null, revoked_at: null, expires_at: '2999-01-01T00:00:00Z' };
  const context = (email: string) => ({ supabase: { auth: { getUser: async () => ({ data: { user: { email } }, error: null }) } } });

  it('reports the invited address when another account is signed in', async () => {
    const { inspectInvitation } = await import('@/lib/access.functions');
    fake.rows['company_invitations'] = { data: open, error: null };
    const result = await inspectInvitation({ data: { token }, context: context('A@Example.com') } as never);
    expect(result).toEqual({ status: 'pending', invitedEmail: 'b@example.com', currentEmail: 'a@example.com', matches: false });
  });

  it('matches the invited account case-insensitively', async () => {
    const { inspectInvitation } = await import('@/lib/access.functions');
    fake.rows['company_invitations'] = { data: open, error: null };
    const result = await inspectInvitation({ data: { token }, context: context('B@example.com') } as never);
    expect(result).toMatchObject({ status: 'pending', matches: true });
  });

  it('reveals nothing for a used, revoked, expired or unknown invitation', async () => {
    const { inspectInvitation } = await import('@/lib/access.functions');
    for (const data of [{ ...open, accepted_at: '2026-01-01' }, { ...open, revoked_at: '2026-01-01' }, { ...open, expires_at: '2000-01-01T00:00:00Z' }, null]) {
      fake.rows['company_invitations'] = { data, error: null };
      expect(await inspectInvitation({ data: { token }, context: context('b@example.com') } as never)).toEqual({ status: 'invalid' });
    }
  });

  it('rejects a malformed token before reading anything', async () => {
    const { inspectInvitation } = await import('@/lib/access.functions');
    expect(() => inspectInvitation({ data: { token: 'not-a-token' }, context: context('b@example.com') } as never)).toThrow();
  });
});

describe('manageAccess: create company', () => {
  const create = { kind: 'company', name: 'Nytt AB', email: 'Taken@Example.com' };
  const context = { supabase: {}, userId: '00000000-0000-4000-8000-000000000001' };

  it('stops before anything is created when the owner address already belongs to a company', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    fake.rpc.mockImplementation(async (name: string, args: { recipient?: string }) => (name === 'estim_email_is_member' ? { data: args.recipient === 'taken@example.com', error: null } : { data: null, error: null }));
    await expect(manageAccess({ data: create, context } as never)).rejects.toThrow('Adressen tillhör redan ett företag i estim.');
    expect(fake.inserts).toEqual([]);
  });

  it('creates nothing when the membership check fails', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    fake.rpc.mockImplementation(async (name: string) => (name === 'estim_email_is_member' ? { data: null, error: { message: 'boom' } } : { data: null, error: null }));
    await expect(manageAccess({ data: create, context } as never)).rejects.toThrow('Kunde inte skapa företaget.');
    expect(fake.inserts).toEqual([]);
  });
});

describe('acceptInvitation: deactivated-company membership', () => {
  const token = 'b'.repeat(64);
  const inv = { id: '00000000-0000-4000-8000-0000000000i1', company_id: '00000000-0000-4000-8000-0000000000c1', email: 'b@example.com', accepted_at: null, revoked_at: null, expires_at: '2999-01-01T00:00:00Z' };
  const context = { userId: '00000000-0000-4000-8000-0000000000u1', supabase: { auth: { getUser: async () => ({ data: { user: { email: 'b@example.com' } }, error: null }) } } };
  const payload = { token, name: 'Bo', password: 'Password123!' };

  it('allows accepting when the user only belongs to a deactivated company', async () => {
    const { acceptInvitation } = await import('@/lib/access.functions');
    fake.rows['company_invitations'] = { data: inv, error: null };
    fake.rows['company_members'] = { data: { company_id: '00000000-0000-4000-8000-0000000000c9' }, error: null };
    fake.rowQueues['companies'] = [{ data: { active: true }, error: null }, { data: { active: false }, error: null }];
    fake.rpc.mockResolvedValue({ data: inv.company_id, error: null });
    expect(await acceptInvitation({ data: payload, context } as never)).toEqual({ companyId: inv.company_id });
    expect(fake.rpc).toHaveBeenCalledWith('estim_accept_invitation', expect.objectContaining({ iid: inv.id, uid: context.userId }));
  });

  it('refuses accepting when the user belongs to an active company or the check fails', async () => {
    const { acceptInvitation } = await import('@/lib/access.functions');
    fake.rows['company_invitations'] = { data: inv, error: null };
    fake.rows['company_members'] = { data: { company_id: '00000000-0000-4000-8000-0000000000c9' }, error: null };
    fake.rowQueues['companies'] = [{ data: { active: true }, error: null }, { data: { active: true }, error: null }];
    await expect(acceptInvitation({ data: payload, context } as never)).rejects.toThrow('Inbjudan kan inte användas för detta konto.');
    expect(fake.rpc).not.toHaveBeenCalled();

    fake.rowQueues['companies'] = [{ data: { active: true }, error: null }, { data: null, error: { message: 'boom' } }];
    await expect(acceptInvitation({ data: payload, context } as never)).rejects.toThrow('Inbjudan kan inte användas för detta konto.');
    expect(fake.rpc).not.toHaveBeenCalled();
  });
});
