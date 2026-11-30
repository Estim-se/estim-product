import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// manageAccess removal with MEMBER_REMOVAL_V2 on and off; the removal steps are spies.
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
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeader: (name: string) => (name === 'origin' ? 'https://app.test' : name === 'authorization' ? 'Bearer caller-jwt' : undefined), getRequest: () => ({ url: 'https://app.test/_server' }) }));
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));

const C = '00000000-0000-4000-8000-0000000000c1', OTHER = '00000000-0000-4000-8000-0000000000c2';
const ANNA = '00000000-0000-4000-8000-00000000000a';
const fx = vi.hoisted(() => ({ access: { platform: false, membership: null as null | { company_id: string; role: string } }, calls: [] as string[], facts: vi.fn(), after: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/access.server', async importOriginal => ({ ...(await importOriginal<object>()), requireManager: async () => fx.access }));
vi.mock('@/lib/member-removal.server', () => ({
  readRemovalFacts: (...a: unknown[]) => { fx.calls.push('facts'); return fx.facts(...a); },
  afterRemoval: (...a: unknown[]) => { fx.calls.push('after'); return fx.after(...a); },
  previewFromFacts: (facts: unknown) => ({ enabled: true, ...(facts as object) }),
}));
vi.mock('@/integrations/supabase/client.server', () => {
  const from = () => { const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { user_id: ANNA }, error: null }) }; return q; };
  return { supabaseAdmin: { from, rpc: (name: string, args: unknown) => { fx.calls.push(name); return fx.rpc(name, args); } } };
});

const context = { supabase: {}, userId: '00000000-0000-4000-8000-000000000001' };
const remove = { kind: 'member', companyId: C, userId: ANNA, role: null };
const facts = { person: { id: ANNA, email: 'anna@firma.se' }, companyName: 'Bygg AB', mailbox: { address: 'anna@firma.se', ownAddress: true }, samtal: { numbers: 0, providerAccounts: 0 } };

afterAll(() => { delete process.env['MEMBER_REMOVAL_V2']; });
beforeEach(() => {
  vi.clearAllMocks();
  fx.calls = [];
  process.env['MEMBER_REMOVAL_V2'] = 'true';
  fx.access = { platform: false, membership: { company_id: C, role: 'ägare' } };
  fx.facts.mockResolvedValue(facts);
  fx.after.mockResolvedValue({ notice: 'n' });
  fx.rpc.mockResolvedValue({ data: null, error: null });
});

describe('manageAccess: remove a member with MEMBER_REMOVAL_V2', () => {
  it('reads what the removal affects first, removes, then runs the steps as the owner', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    expect(await manageAccess({ data: remove, context } as never)).toEqual({ notice: 'n' });
    expect(fx.calls).toEqual(['facts', 'estim_manage_member', 'after']);
    expect(fx.after.mock.calls[0]![0]).toEqual({ facts, callerOwnsCompany: true, bearer: 'caller-jwt', appUrl: 'https://app.test' });
  });

  it('never treats a platform admin who belongs to another company as this company\'s owner', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    fx.access = { platform: true, membership: { company_id: OTHER, role: 'ägare' } };
    await manageAccess({ data: remove, context } as never);
    expect(fx.after.mock.calls[0]![0]).toMatchObject({ callerOwnsCompany: false });
  });

  it('changes nothing when the read fails, and runs no steps when the removal is refused', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    fx.facts.mockRejectedValueOnce(new Error('Kunde inte läsa vad borttagningen påverkar.'));
    await expect(manageAccess({ data: remove, context } as never)).rejects.toThrow('Kunde inte läsa');
    expect(fx.calls).toEqual(['facts']);
    fx.calls = [];
    fx.rpc.mockResolvedValueOnce({ data: null, error: { message: 'Last owner' } });
    await expect(manageAccess({ data: remove, context } as never)).rejects.toThrow('Företaget måste ha minst en ägare.');
    expect(fx.calls).toEqual(['facts', 'estim_manage_member']);
  });

  it('tells the owner why a member with provider-bound Samtal calls cannot be removed, with or without the flag', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    const { PROVIDER_CALL_REMOVAL_MESSAGE } = await import('@/lib/access-rules');
    fx.rpc.mockResolvedValue({ data: null, error: { message: 'provider_call_tenant_mismatch' } });
    await expect(manageAccess({ data: remove, context } as never)).rejects.toThrow(PROVIDER_CALL_REMOVAL_MESSAGE);
    expect(fx.calls).toEqual(['facts', 'estim_manage_member']);
    delete process.env['MEMBER_REMOVAL_V2'];
    await expect(manageAccess({ data: remove, context } as never)).rejects.toThrow(PROVIDER_CALL_REMOVAL_MESSAGE);
    await expect(manageAccess({ data: { ...remove, role: 'ägare' }, context } as never)).rejects.toThrow('Ändringen kunde inte sparas.');
  });

  it('leaves role changes and the flag-off removal exactly as before', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    await manageAccess({ data: { ...remove, role: 'ägare' }, context } as never);
    delete process.env['MEMBER_REMOVAL_V2'];
    expect(await manageAccess({ data: remove, context } as never)).toBeUndefined();
    expect(fx.calls).toEqual(['estim_manage_member', 'estim_manage_member']);
  });
});

describe('previewMemberRemoval', () => {
  it('reports disabled while the flag is off and reads nothing', async () => {
    const { previewMemberRemoval } = await import('@/lib/access.functions');
    delete process.env['MEMBER_REMOVAL_V2'];
    expect(await previewMemberRemoval({ data: { companyId: C, userId: ANNA }, context } as never)).toEqual({ enabled: false });
    expect(fx.calls).toEqual([]);
  });
  it('reads the facts for a member when the flag is on', async () => {
    const { previewMemberRemoval } = await import('@/lib/access.functions');
    expect(await previewMemberRemoval({ data: { companyId: C, userId: ANNA }, context } as never)).toMatchObject({ enabled: true, mailbox: facts.mailbox });
  });
});
