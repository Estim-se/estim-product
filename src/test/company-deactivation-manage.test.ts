import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (opts: { data: unknown; context?: unknown }) => unknown;
vi.mock('@tanstack/react-start', () => ({ createServerFn: () => {
  let validate: (input: unknown) => unknown = input => input;
  const api = { middleware: () => api,
    inputValidator: (fn: (input: unknown) => unknown) => { validate = fn; return api; },
    handler: (fn: Handler) => (opts: { data: unknown; context?: unknown }) => fn({ data: validate(opts.data), context: opts.context }),
  };
  return api;
} }));
vi.mock('@tanstack/react-start/server', () => ({
  getRequestHeader: () => 'https://app.test', getRequest: () => ({ url: 'https://app.test/_server' }),
}));
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));
const fx = vi.hoisted(() => ({ platform: true, notify: vi.fn(), disconnect: vi.fn(), update: vi.fn(), insert: vi.fn() }));
vi.mock('@/lib/access.server', () => ({ requireManager: async () => ({ platform: fx.platform, membership: null }) }));
vi.mock('@/lib/company-setup.server', () => ({ companyInviter: () => vi.fn(), createCompanyRecord: vi.fn() }));
vi.mock('@/lib/company-deactivation.server', () => ({ deactivateCompanyAndNotify: (...args: unknown[]) => fx.notify(...args) }));
vi.mock('@/lib/deactivation-email.server', () => ({ disconnectAfterDeactivation: (...args: unknown[]) => fx.disconnect(...args) }));
vi.mock('@/integrations/supabase/client.server', () => ({ supabaseAdmin: { from: () => {
  const q = { update: (value: unknown) => { fx.update(value); return q; },
    eq: async () => ({ error: null }), insert: async (value: unknown) => { fx.insert(value); return { error: null }; } };
  return q;
} } }));
const companyId = '00000000-0000-4000-8000-0000000000c1';
const context = { supabase: {}, userId: '00000000-0000-4000-8000-000000000001' };
beforeEach(() => {
  vi.clearAllMocks(); fx.platform = true;
  process.env['COMPANY_DEACTIVATION_NOTIFY'] = 'true';
  fx.notify.mockResolvedValue({}); fx.disconnect.mockResolvedValue({ notice: 'E-posten är frånkopplad.' });
});
afterEach(() => { delete process.env['COMPANY_DEACTIVATION_NOTIFY']; delete process.env['DEACTIVATION_DISCONNECTS_EMAIL']; });
describe('manageAccess deactivation notification', () => {
  it('uses the notification module only for deactivation with the new flag enabled', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    await manageAccess({ data: { kind: 'active', companyId, active: false }, context } as never);
    expect(fx.notify).toHaveBeenCalledWith(expect.anything(), companyId, 'https://app.test', expect.any(Function));
    expect(fx.update).not.toHaveBeenCalled();
  });
  it('never sends a notification when reactivating the company', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    await manageAccess({ data: { kind: 'active', companyId, active: true }, context } as never);
    expect(fx.notify).not.toHaveBeenCalled();
    expect(fx.update).toHaveBeenCalledWith({ active: true });
  });
  it('preserves the old deactivation path while the flag is off', async () => {
    delete process.env['COMPANY_DEACTIVATION_NOTIFY'];
    const { manageAccess } = await import('@/lib/access.functions');
    await manageAccess({ data: { kind: 'active', companyId, active: false }, context } as never);
    expect(fx.notify).not.toHaveBeenCalled();
    expect(fx.update).toHaveBeenCalledWith({ active: false });
  });
  it('refuses non-platform administrators before notification or mutation', async () => {
    fx.platform = false;
    const { manageAccess } = await import('@/lib/access.functions');
    await expect(manageAccess({ data: { kind: 'active', companyId, active: false }, context } as never)).rejects.toThrow('Du saknar behörighet.');
    expect(fx.notify).not.toHaveBeenCalled(); expect(fx.update).not.toHaveBeenCalled();
  });
  it('retains mailbox disconnection and both notices when delivery partially fails', async () => {
    process.env['DEACTIVATION_DISCONNECTS_EMAIL'] = 'true';
    fx.notify.mockResolvedValue({ notice: 'Informationsmejlet kunde inte skickas.' });
    const { manageAccess } = await import('@/lib/access.functions');
    expect(await manageAccess({ data: { kind: 'active', companyId, active: false }, context } as never))
      .toEqual({ notice: 'Informationsmejlet kunde inte skickas. E-posten är frånkopplad.' });
    expect(fx.disconnect).toHaveBeenCalledTimes(1);
  });
});