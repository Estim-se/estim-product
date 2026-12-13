import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Server functions for test companies and the page "Tester" (main switch TEST_COMPANY). Off refuses before any read;
// the platform role is checked on the caller's client before the service-role client is loaded. No network, no real
// Supabase: the role check and the service-role client are fakes.
type Handler = (opts: { data?: unknown; context?: unknown }) => unknown;
vi.mock('@tanstack/react-start', () => {
  const builder = () => {
    let validate: (input: unknown) => unknown = input => input;
    const api = {
      middleware: () => api,
      inputValidator: (fn: (input: unknown) => unknown) => { validate = fn; return api; },
      handler: (fn: Handler) => async (opts: { data?: unknown; context?: unknown }) => fn({ ...opts, data: validate(opts.data) }),
    };
    return api;
  };
  return { createServerFn: builder };
});
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));
// A registry with two flags, so the page and the ticks have something to list (the real list starts empty).
vi.mock('../../supabase/functions/_shared/feature-flag', async importOriginal => ({
  ...(await importOriginal<typeof import('../../supabase/functions/_shared/feature-flag')>()),
  FEATURE_FLAGS: { AVTAL: { label: 'Avtalsmallar', added: '2026-12-12' }, BILDER: { label: 'Bilder', group: 'Offert', added: '2026-12-01' } },
}));

type Answer = { data: unknown; error: { code?: string; message?: string } | null };
const fx = vi.hoisted(() => ({
  access: { platform: true, membership: null as null | { company_id: string; role: string } },
  requireManager: vi.fn(),
  adminLoaded: vi.fn(),
  calls: [] as string[],
  answers: {} as Record<string, Answer>,
}));
vi.mock('@/lib/access.server', () => ({ requireManager: fx.requireManager }));
vi.mock('@/integrations/supabase/client.server', () => {
  const answer = (key: string): Answer => fx.answers[key] ?? { data: null, error: null };
  const chain = (key: string): unknown => new Proxy({}, {
    get: (_t, prop) => prop === 'then' ? (ok: (v: Answer) => unknown) => Promise.resolve(answer(key)).then(ok)
      : (...args: unknown[]) => { fx.calls.push(`${key}.${String(prop)}${prop === 'eq' || prop === 'insert' || prop === 'upsert' ? JSON.stringify(args[0]) + (prop === 'eq' ? `=${String(args[1])}` : '') : ''}`); return chain(key); },
  });
  const admin = {
    rpc: (name: string, args: unknown) => { fx.calls.push(`rpc:${name}:${JSON.stringify(args)}`); return Promise.resolve(answer(`rpc:${name}`)); },
    from: (table: string) => { fx.calls.push(`from:${table}`); return chain(table); },
  };
  return { get supabaseAdmin() { fx.adminLoaded(); return admin; } };
});

import * as functions from '@/lib/test-company.functions';

// The mock above runs the handler directly, so the functions take { data, context } (as in anbud-flag-server.test.ts).
type Call = (opts: { data?: unknown; context?: unknown }) => Promise<unknown>;
const { createTestCompany, loadFeatureTests, setFeatureTest, setOwnTestCompany } = functions as unknown as Record<'createTestCompany' | 'loadFeatureTests' | 'setFeatureTest' | 'setOwnTestCompany', Call>;

const untouchable = new Proxy({}, { get: (_t, key) => { throw new Error(`database touched: ${String(key)}`); } });
const context = { supabase: untouchable, userId: 'admin-1' };
const OWN = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  fx.access = { platform: true, membership: null };
  fx.requireManager.mockImplementation(async () => fx.access);
  fx.calls = []; fx.answers = {};
  vi.stubEnv('TEST_COMPANY', '1');
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe('with TEST_COMPANY off', () => {
  it('every write refuses and the page reads as off, before any role check or read', async () => {
    vi.stubEnv('TEST_COMPANY', '');
    await expect(createTestCompany({ data: { name: 'Test AB' }, context })).rejects.toThrow('Testföretag är inte påslaget i den här miljön.');
    await expect(setOwnTestCompany({ data: { companyId: OWN, test: true }, context })).rejects.toThrow('Testföretag är inte påslaget');
    await expect(loadFeatureTests({ context })).resolves.toEqual({ enabled: false });
    expect(fx.requireManager).not.toHaveBeenCalled();
    expect(fx.adminLoaded).not.toHaveBeenCalled();
  });
});

describe('the platform role comes first', () => {
  it('refuses someone who is not a platform admin before the service-role client is loaded', async () => {
    fx.access = { platform: false, membership: { company_id: OWN, role: 'ägare' } };
    await expect(createTestCompany({ data: { name: 'Test AB' }, context })).rejects.toThrow('Du saknar behörighet.');
    await expect(setOwnTestCompany({ data: { companyId: OWN, test: true }, context })).rejects.toThrow('Du saknar behörighet.');
    await expect(loadFeatureTests({ context })).rejects.toThrow('Du saknar behörighet.');
    expect(fx.adminLoaded).not.toHaveBeenCalled();
  });

  it('refuses bad input before anything else', async () => {
    await expect(createTestCompany({ data: { name: ' ' }, context })).rejects.toThrow('Skriv ett företagsnamn');
    await expect(setOwnTestCompany({ data: { companyId: 'x', test: true }, context })).rejects.toThrow('Ogiltigt företag.');
    await expect(setFeatureTest({ data: { name: 'NOT_LISTED', on: true, companyId: OWN }, context })).rejects.toThrow('Funktionen finns inte i listan.');
    expect(fx.requireManager).not.toHaveBeenCalled();
  });
});

describe('createTestCompany', () => {
  it('creates the company, mark and membership in one call and adds the standard moments', async () => {
    fx.answers['rpc:estim_create_test_company'] = { data: OWN, error: null };
    await expect(createTestCompany({ data: { name: '  Test AB ' }, context })).resolves.toEqual({ companyId: OWN });
    expect(fx.calls[0]).toBe('rpc:estim_create_test_company:{"actor":"admin-1","company_name":"Test AB"}');
    expect(fx.calls[1]).toBe('from:moments');
    expect(fx.calls[2]).toMatch(/^moments\.insert\[\{"name":"Byte av vägguttag".*"company_id":"11111111/);
    expect(fx.calls).toHaveLength(3);
  });

  it('refuses an admin who already belongs to a company, also a deactivated one, before any write', async () => {
    fx.access = { platform: true, membership: { company_id: OTHER, role: 'ägare' } };
    await expect(createTestCompany({ data: { name: 'Test AB' }, context })).rejects.toThrow('Ditt konto tillhör redan ett företag');
    expect(fx.adminLoaded).not.toHaveBeenCalled();
  });

  it('says why the database refused, and that nothing was created', async () => {
    for (const [error, message] of [
      [{ code: 'P0001', message: 'Already a member' }, 'Ditt konto tillhör redan ett företag'],
      [{ code: 'PGRST202', message: 'Could not find the function' }, 'Testföretag är inte förberett i databasen ännu'],
      [{ code: 'XX000', message: 'boom' }, 'Testföretaget kunde inte skapas.'],
    ] as const) {
      fx.calls = []; fx.answers['rpc:estim_create_test_company'] = { data: null, error };
      await expect(createTestCompany({ data: { name: 'Test AB' }, context })).rejects.toThrow(message);
      expect(fx.calls).toHaveLength(1);
    }
  });

  it('keeps the created company when the moments cannot be added and says so', async () => {
    fx.answers['rpc:estim_create_test_company'] = { data: OWN, error: null };
    fx.answers['moments'] = { data: null, error: { code: 'XX000' } };
    await expect(createTestCompany({ data: { name: 'Test AB' }, context })).resolves.toEqual({ companyId: OWN, notice: expect.stringContaining('arbetsmomenten kunde inte läggas in') });
  });
});

describe('setOwnTestCompany', () => {
  beforeEach(() => { fx.access = { platform: true, membership: { company_id: OWN, role: 'ägare' } }; });

  it('marks only the admin\'s own company and logs it', async () => {
    await expect(setOwnTestCompany({ data: { companyId: OWN, test: true }, context })).resolves.toEqual({ test: true });
    expect(fx.calls).toEqual([
      'from:test_companies', `test_companies.upsert{"company_id":"${OWN}","created_by":"admin-1"}`,
      'from:audit_log', `audit_log.insert{"company_id":"${OWN}","user_id":"admin-1","event":"Testföretag markerat","after":{"test":true}}`,
    ]);
  });

  it('removes the mark and nothing else', async () => {
    await expect(setOwnTestCompany({ data: { companyId: OWN, test: false }, context })).resolves.toEqual({ test: false });
    expect(fx.calls.filter(c => !c.startsWith('from:'))).toEqual([
      'test_companies.delete', `test_companies.eq"company_id"=${OWN}`,
      `audit_log.insert{"company_id":"${OWN}","user_id":"admin-1","event":"Testmarkering borttagen","after":{"test":false}}`,
    ]);
  });

  it('refuses another company before the service-role client is loaded', async () => {
    await expect(setOwnTestCompany({ data: { companyId: OTHER, test: true }, context })).rejects.toThrow('Bara ditt eget företag kan göras till testföretag.');
    fx.access = { platform: true, membership: null };
    await expect(setOwnTestCompany({ data: { companyId: OWN, test: true }, context })).rejects.toThrow('Bara ditt eget företag');
    expect(fx.adminLoaded).not.toHaveBeenCalled();
  });

  it('says when the SQL is not applied yet', async () => {
    fx.answers['test_companies'] = { data: null, error: { code: 'PGRST205' } };
    await expect(setOwnTestCompany({ data: { companyId: OWN, test: true }, context })).rejects.toThrow('Testföretag är inte förberett i databasen ännu');
    expect(fx.calls.some(c => c.startsWith('audit_log'))).toBe(false);
  });
});

describe('loadFeatureTests', () => {
  const PILOT = '33333333-3333-4333-8333-333333333333';
  const base = () => {
    fx.access = { platform: true, membership: { company_id: OWN, role: 'ägare' } };
    fx.answers['test_companies'] = { data: [{ company_id: OWN }], error: null };
    fx.answers['companies'] = { data: [
      { id: OWN, name: 'Prov AB', active: true }, { id: PILOT, name: 'Volt El', active: true }, { id: OTHER, name: 'Ampere AB', active: false },
    ], error: null };
  };

  it('lists every flag with its own state and pilots, the companies to choose from and the admin-only history', async () => {
    base();
    vi.stubEnv('BILDER', 'live');
    fx.answers['feature_tests'] = { data: [
      { company_id: OWN, flag: 'AVTAL', enabled_at: '2026-12-13T08:00:00Z' }, { company_id: PILOT, flag: 'AVTAL', enabled_at: '2026-12-13T09:00:00Z' },
    ], error: null };
    fx.answers['feature_test_events'] = { data: [{ company_id: PILOT, flag: 'AVTAL', enabled: true, actor: 'admin-1', created_at: '2026-12-13T09:00:00Z' }], error: null };
    fx.answers['profiles'] = { data: [{ id: 'admin-1', display_name: 'Dennis' }], error: null };
    await expect(loadFeatureTests({ context })).resolves.toEqual({
      enabled: true, sqlMissing: false, company: { id: OWN, name: 'Prov AB' },
      companies: [{ id: PILOT, name: 'Volt El' }],
      rows: [
        { name: 'AVTAL', label: 'Avtalsmallar', group: null, added: '2026-12-12', state: 'ticked', enabledAt: '2026-12-13T08:00:00Z', pilots: [{ id: PILOT, name: 'Volt El', since: '2026-12-13T09:00:00Z' }] },
        { name: 'BILDER', label: 'Bilder', group: 'Offert', added: '2026-12-01', state: 'live', enabledAt: null, pilots: [] },
      ],
      events: [{ at: '2026-12-13T09:00:00Z', flag: 'AVTAL', label: 'Avtalsmallar', company: 'Volt El', enabled: true, actor: 'Dennis' }],
    });
  });

  it('has no own company for an admin without an active test company, and still lists pilots', async () => {
    base();
    fx.access = { platform: true, membership: null };
    fx.answers['feature_tests'] = { data: [{ company_id: PILOT, flag: 'AVTAL', enabled_at: '2026-12-13T09:00:00Z' }], error: null };
    await expect(loadFeatureTests({ context })).resolves.toMatchObject({ company: null, rows: [{ state: 'unticked', pilots: [{ name: 'Volt El' }] }, { state: 'unticked' }] });
    fx.access = { platform: true, membership: { company_id: PILOT, role: 'ägare' } };
    await expect(loadFeatureTests({ context })).resolves.toMatchObject({ company: null });
  });

  it('reports a missing table instead of failing, and fails on any other error', async () => {
    base();
    fx.answers['feature_tests'] = { data: null, error: { code: '42P01' } };
    await expect(loadFeatureTests({ context })).resolves.toMatchObject({ enabled: true, sqlMissing: true, company: null, events: [] });
    fx.answers['feature_tests'] = { data: null, error: { code: 'XX000' } };
    await expect(loadFeatureTests({ context })).rejects.toThrow('Testerna kunde inte läsas.');
  });
});

describe('setFeatureTest', () => {
  it('turns a listed flag on and off for one company through the admin-checked database function, with no audit log row', async () => {
    await expect(setFeatureTest({ data: { name: 'AVTAL', on: true, companyId: OTHER }, context })).resolves.toEqual({ name: 'AVTAL', on: true, companyId: OTHER });
    await expect(setFeatureTest({ data: { name: 'AVTAL', on: false, companyId: OTHER }, context })).resolves.toEqual({ name: 'AVTAL', on: false, companyId: OTHER });
    expect(fx.calls).toEqual([
      `rpc:estim_set_feature_test:{"actor":"admin-1","target":"${OTHER}","feature":"AVTAL","enabled":true}`,
      `rpc:estim_set_feature_test:{"actor":"admin-1","target":"${OTHER}","feature":"AVTAL","enabled":false}`,
    ]);
  });

  it('refuses with the switch off or without the platform role, before the service-role client', async () => {
    vi.stubEnv('TEST_COMPANY', '');
    await expect(setFeatureTest({ data: { name: 'AVTAL', on: true, companyId: OTHER }, context })).rejects.toThrow('Testföretag är inte påslaget');
    vi.stubEnv('TEST_COMPANY', '1');
    fx.access = { platform: false, membership: null };
    await expect(setFeatureTest({ data: { name: 'AVTAL', on: true, companyId: OTHER }, context })).rejects.toThrow('Du saknar behörighet.');
    expect(fx.adminLoaded).not.toHaveBeenCalled();
  });

  it('says when the database refuses', async () => {
    fx.answers['rpc:estim_set_feature_test'] = { data: null, error: { code: 'P0001', message: 'Not allowed' } };
    await expect(setFeatureTest({ data: { name: 'AVTAL', on: true, companyId: OTHER }, context })).rejects.toThrow('Du saknar behörighet.');
    fx.answers['rpc:estim_set_feature_test'] = { data: null, error: { code: 'P0001', message: 'No company' } };
    await expect(setFeatureTest({ data: { name: 'AVTAL', on: true, companyId: OTHER }, context })).rejects.toThrow('Företaget är avaktiverat eller finns inte längre.');
    fx.answers['rpc:estim_set_feature_test'] = { data: null, error: { code: 'PGRST202' } };
    await expect(setFeatureTest({ data: { name: 'AVTAL', on: true, companyId: OTHER }, context })).rejects.toThrow('inte förberett i databasen');
  });
});
