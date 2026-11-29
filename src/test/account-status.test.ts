import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// accountStatus reads only the caller's own membership and that company's state; no network, no real Supabase.
type Handler = (opts: { data?: unknown; context?: unknown }) => unknown;
vi.mock('@tanstack/react-start', () => {
  const builder = () => {
    const api = { middleware: () => api, inputValidator: () => api, handler: (fn: Handler) => (opts: { context?: unknown }) => fn({ context: opts.context }) };
    return api;
  };
  return { createServerFn: builder };
});
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));
const fake = vi.hoisted(() => ({ rows: {} as Record<string, { data: unknown; error: unknown }>, filters: [] as string[] }));
vi.mock('@/integrations/supabase/client.server', () => {
  const from = (table: string) => {
    const query = { select: () => query, eq: (column: string, value: string) => { fake.filters.push(`${table}.${column}=${value}`); return query; }, maybeSingle: async () => fake.rows[table] ?? { data: null, error: null } };
    return query;
  };
  return { supabaseAdmin: { from } };
});

const context = { userId: 'u1' };

beforeEach(() => { fake.rows = {}; fake.filters = []; vi.stubEnv('VITE_NO_COMPANY_PAGE', 'true'); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('accountStatus', () => {
  it('reads nothing while the flag is off', async () => {
    vi.stubEnv('VITE_NO_COMPANY_PAGE', '');
    const { accountStatus } = await import('@/lib/account-status.functions');
    expect(await accountStatus({ context } as never)).toEqual({ state: 'disabled' });
    expect(fake.filters).toEqual([]);
  });

  it('tells a removed person, a deactivated company, a member and a platform admin apart, for the caller only', async () => {
    const { accountStatus } = await import('@/lib/account-status.functions');
    expect(await accountStatus({ context } as never)).toEqual({ state: 'none' });
    expect(fake.filters).toEqual(['company_members.user_id=u1', 'platform_admins.user_id=u1']);
    fake.rows['company_members'] = { data: { company_id: 'c1' }, error: null };
    fake.rows['companies'] = { data: { name: 'Testarna Företag', active: false }, error: null };
    expect(await accountStatus({ context } as never)).toEqual({ state: 'inactive', companyName: 'Testarna Företag' });
    expect(fake.filters).toContain('companies.id=c1');
    fake.rows['companies'] = { data: { name: 'Testarna Företag', active: true }, error: null };
    expect(await accountStatus({ context } as never)).toEqual({ state: 'member' });
    fake.rows['platform_admins'] = { data: { user_id: 'u1' }, error: null };
    expect(await accountStatus({ context } as never)).toEqual({ state: 'platform' });
  });

  it('fails instead of guessing when a read fails', async () => {
    const { accountStatus } = await import('@/lib/account-status.functions');
    fake.rows['company_members'] = { data: null, error: { message: 'boom' } };
    await expect(accountStatus({ context } as never)).rejects.toThrow('Kunde inte läsa kontot.');
  });
});
