import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// DEACTIVATION_DISCONNECTS_EMAIL: deactivating a company in the admin panel disconnects its mailbox through
// nylas-connect's system mode. No network: fetch is a spy and the database is an in-memory fake.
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
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeader: (name: string) => (name === 'origin' ? 'https://app.test' : undefined), getRequest: () => ({ url: 'https://app.test/_server' }) }));
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));

const C = '00000000-0000-4000-8000-0000000000c1';
const ADMIN = '00000000-0000-4000-8000-000000000001';
const fx = vi.hoisted(() => ({
  access: { platform: true, membership: null as null | { company_id: string; role: string } },
  company: { name: 'Test AB', active: true },
  mailbox: null as null | { status: string },
  mailboxError: false,
  calls: [] as string[],
  inserted: [] as unknown[],
}));
vi.mock('@/lib/access.server', async importOriginal => ({ ...(await importOriginal<object>()), requireManager: async () => fx.access }));
vi.mock('@/integrations/supabase/client.server', () => {
  const from = (table: string) => {
    let op = 'select';
    const q = {
      select: () => q,
      update: (patch: { active?: boolean }) => { op = 'update'; if (table === 'companies' && typeof patch.active === 'boolean') fx.company.active = patch.active; fx.calls.push(`${table}.update`); return q; },
      insert: async (row: { event?: string; after?: unknown }) => { fx.calls.push(`${table}.insert`); fx.inserted.push(row); return { error: null }; },
      eq: () => (op === 'update' ? Promise.resolve({ error: null }) : q),
      maybeSingle: async () => {
        if (table === 'email_connections') return fx.mailboxError ? { data: null, error: { code: 'x' } } : { data: fx.mailbox, error: null };
        if (table === 'companies') return { data: { ...fx.company }, error: null };
        return { data: null, error: null };
      },
    };
    return q;
  };
  return { supabaseAdmin: { from } };
});

const fetchSpy = vi.fn();
const context = { supabase: {}, userId: ADMIN };
const deactivate = { kind: 'active', companyId: C, active: false };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubEnv('DEACTIVATION_DISCONNECTS_EMAIL', 'true');
  vi.stubEnv('SUPABASE_URL', 'https://db.test/');
  vi.stubEnv('INTERNAL_FUNCTION_KEY', 'k'.repeat(40));
  fx.access = { platform: true, membership: null };
  fx.company = { name: 'Test AB', active: true };
  fx.mailbox = { status: 'active' };
  fx.mailboxError = false;
  fx.calls = [];
  fx.inserted = [];
  fetchSpy.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('deactivating a company with DEACTIVATION_DISCONNECTS_EMAIL', () => {
  it('deactivates, then disconnects the mailbox through nylas-connect\'s system mode as the acting admin', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    expect(await manageAccess({ data: deactivate, context } as never)).toEqual({ notice: 'E-posten är frånkopplad.' });
    expect(fx.company.active).toBe(false);
    expect(fx.calls).toEqual(['companies.update', 'audit_log.insert']);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe('https://db.test/functions/v1/nylas-connect');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', 'x-internal-key': 'k'.repeat(40) });
    expect(JSON.parse(init.body as string)).toEqual({ action: 'disconnect', company_id: C, actor: ADMIN });
  });

  it('keeps the company deactivated and says so when the provider does not confirm', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'x' }), { status: 502 }));
    expect(await manageAccess({ data: deactivate, context } as never)).toEqual({ notice: 'E-posten kunde inte kopplas från. Orsak: Leverantören (Nylas eller Unipile) bekräftade inte frånkopplingen. Försök igen med Koppla från e-post.' });
    expect(fx.inserted.at(-1)).toEqual({ company_id: C, user_id: ADMIN, event: 'E-post kunde inte kopplas från', after: { reason: 'provider', automatic: true } });
    expect(fx.company.active).toBe(false);
    fetchSpy.mockRejectedValueOnce(new Error('network'));
    expect(await manageAccess({ data: deactivate, context } as never)).toMatchObject({ notice: expect.stringContaining('kunde inte kopplas från') });
  });

  it('calls nothing when there is no mailbox or it is already disconnected, and never when activating', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    fx.mailbox = null;
    expect(await manageAccess({ data: deactivate, context } as never)).toBeUndefined();
    fx.mailbox = { status: 'revoked' };
    expect(await manageAccess({ data: deactivate, context } as never)).toBeUndefined();
    fx.mailbox = { status: 'active' };
    expect(await manageAccess({ data: { ...deactivate, active: true }, context } as never)).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('tries to disconnect when the mailbox cannot be read, rather than leave it connected', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    fx.mailboxError = true;
    await manageAccess({ data: deactivate, context } as never);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('leaves deactivation exactly as before while the flag is off', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    vi.stubEnv('DEACTIVATION_DISCONNECTS_EMAIL', '');
    expect(await manageAccess({ data: deactivate, context } as never)).toBeUndefined();
    expect(fx.calls).toEqual(['companies.update', 'audit_log.insert']);
    expect(fetchSpy).not.toHaveBeenCalled();
    await expect(manageAccess({ data: { kind: 'disconnect-email', companyId: C }, context } as never)).rejects.toThrow('Du saknar behörighet.');
  });
});

describe('"Koppla från e-post" in the admin panel', () => {
  it('disconnects a deactivated company\'s mailbox for a platform admin', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    fx.company = { name: 'Test AB', active: false };
    expect(await manageAccess({ data: { kind: 'disconnect-email', companyId: C }, context } as never)).toEqual({ notice: 'E-posten är frånkopplad.' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('refuses an active company, and anyone who is not a platform admin', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    await expect(manageAccess({ data: { kind: 'disconnect-email', companyId: C }, context } as never)).rejects.toThrow('under Kanaler');
    fx.company = { name: 'Test AB', active: false };
    fx.access = { platform: false, membership: { company_id: C, role: 'ägare' } };
    await expect(manageAccess({ data: { kind: 'disconnect-email', companyId: C }, context } as never)).rejects.toThrow('Du saknar behörighet.');
    await expect(manageAccess({ data: deactivate, context } as never)).rejects.toThrow('Du saknar behörighet.');
    await expect(manageAccess({ data: { kind: 'delete-company', companyId: C, confirmName: 'Test AB' }, context } as never)).rejects.toThrow('Du saknar behörighet.');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('manual company deletion guards in manageAccess', () => {
  it('refuses an active company and a mismatched confirmation name', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    fx.company = { name: 'Test AB', active: true };
    await expect(manageAccess({ data: { kind: 'delete-company', companyId: C, confirmName: 'Test AB' }, context } as never)).rejects.toThrow('avaktiveras');
    fx.company = { name: 'Test AB', active: false };
    await expect(manageAccess({ data: { kind: 'delete-company', companyId: C, confirmName: 'Fel namn' }, context } as never)).rejects.toThrow('exakta namn');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('disconnectCompanyMailbox', () => {
  it('needs the database address and the internal key, and accepts only ok: true', async () => {
    const { disconnectCompanyMailbox } = await import('@/lib/deactivation-email.server');
    expect(await disconnectCompanyMailbox(C, ADMIN, { SUPABASE_URL: 'https://db.test' }, fetchSpy)).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    const env = { SUPABASE_URL: 'https://db.test', INTERNAL_FUNCTION_KEY: 'k'.repeat(40) };
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ ok: 'yes' }), { status: 200 }));
    expect(await disconnectCompanyMailbox(C, ADMIN, env, fetchSpy)).toBe(false);
    expect(await disconnectCompanyMailbox(C, ADMIN, env, fetchSpy)).toBe(true);
  });
});
