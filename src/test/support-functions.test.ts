// Admin Support Mode, phase 1: the server functions in src/lib/support/support.functions.ts. With SUPPORT_MODE off
// they refuse before the caller's client, the service-role client or any read is touched; a non-admin is refused
// before the service-role client loads; the availability check answers an empty list. Synthetic; no network.
import { afterEach, describe, expect, it, vi } from 'vitest';

type Handler = (opts: { data?: unknown; context?: unknown }) => unknown;
vi.mock('@tanstack/react-start', () => {
  const builder = () => {
    const api = { middleware: () => api, inputValidator: () => api, handler: (fn: Handler) => (opts: { data?: unknown; context?: unknown }) => fn(opts) };
    return api;
  };
  return { createServerFn: builder };
});
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));
const fx = vi.hoisted(() => ({
  adminLoaded: vi.fn(),
  readAccess: vi.fn(async () => ({ platform: false, membership: null })),
}));
vi.mock('@/integrations/supabase/client.server', () => {
  fx.adminLoaded();
  return { supabaseAdmin: new Proxy({}, { get: (_t, key) => { throw new Error(`service role touched: ${String(key)}`); } }) };
});
vi.mock('@/lib/access.server', () => ({ readAccess: fx.readAccess }));

import {
  checkSupportAccess, endSupportSession, loadSupportAdmin, loadSupportDiagnostics, loadSupportThread, loadSupportThreadDiagnostics,
  loadSupportWorkspace, loadSupportCustomer, supportAvailability, supportConfirmDocument, supportPrepareDocument, supportSaveCompany, supportSaveMoment,
  supportUpdateDocument, loadSupportIntegrations, supportManageWhatsApp,
} from '@/lib/support/support.functions';
import { parseCompanyId, parseCompanyIds, parseThreadRequest, supportDenyCode } from '@/lib/support/support-rules';

const untouchable = new Proxy({}, { get: (_t, key) => { throw new Error(`database touched: ${String(key)}`); } });
const context = { supabase: untouchable, userId: '00000000-0000-4000-8000-000000000001' };
const COMPANY = '00000000-0000-4000-8000-0000000000c1';
const THREAD = '00000000-0000-4000-8000-0000000000a1';

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
const code = async (p: unknown) => { try { await p; return 'passed'; } catch (e) { return supportDenyCode(e) ?? String(e); } };

describe('support server functions with SUPPORT_MODE off', () => {
  for (const env of [{}, { SUPPORT_MODE: 'off' }, { SUPPORT_MODE: 'off', TEST_COMPANY: 'true' }]) {
    it(`refuse without touching anything (${JSON.stringify(env)})`, async () => {
      vi.stubEnv('SUPPORT_MODE', env.SUPPORT_MODE ?? '');
      vi.stubEnv('TEST_COMPANY', env.TEST_COMPANY ?? '');
      expect(await code(loadSupportWorkspace({ data: { companyId: COMPANY }, context } as never))).toBe('flag_off');
      expect(await code(loadSupportCustomer({ data: { companyId: COMPANY }, context } as never))).toBe('flag_off');
      expect(await code(loadSupportThread({ data: { companyId: COMPANY, threadId: THREAD }, context } as never))).toBe('flag_off');
      expect(await code(endSupportSession({ data: { companyId: COMPANY }, context } as never))).toBe('flag_off');
      expect(await code(checkSupportAccess({ data: { companyId: COMPANY }, context } as never))).toBe('flag_off');
      expect(await code(loadSupportDiagnostics({ data: { companyId: COMPANY }, context } as never))).toBe('flag_off');
      expect(await code(loadSupportThreadDiagnostics({ data: { companyId: COMPANY, threadId: THREAD }, context } as never))).toBe('flag_off');
      expect(await supportAvailability({ data: { companyIds: [COMPANY] }, context } as never)).toEqual({ companyIds: [] });
      expect(fx.readAccess).not.toHaveBeenCalled();
      expect(fx.adminLoaded).not.toHaveBeenCalled();
    });
  }
});

describe('support server functions for someone who is not a platform admin', () => {
  it('refuse before the service-role client is used', async () => {
    vi.stubEnv('SUPPORT_MODE', 'live');
    expect(await code(loadSupportWorkspace({ data: { companyId: COMPANY }, context } as never))).toBe('not_admin');
    expect(await code(loadSupportCustomer({ data: { companyId: COMPANY }, context } as never))).toBe('not_admin');
    expect(await code(loadSupportThread({ data: { companyId: COMPANY, threadId: THREAD }, context } as never))).toBe('not_admin');
    expect(await code(checkSupportAccess({ data: { companyId: COMPANY }, context } as never))).toBe('not_admin');
    expect(await code(loadSupportDiagnostics({ data: { companyId: COMPANY }, context } as never))).toBe('not_admin');
    expect(await code(loadSupportThreadDiagnostics({ data: { companyId: COMPANY, threadId: THREAD }, context } as never))).toBe('not_admin');
    expect(await supportAvailability({ data: { companyIds: [COMPANY] }, context } as never)).toEqual({ companyIds: [] });
    expect(fx.readAccess).toHaveBeenCalled();
  });

  it('refuse a signed-out or revoked session', async () => {
    vi.stubEnv('SUPPORT_MODE', 'live');
    fx.readAccess.mockRejectedValueOnce(new Error('Logga in igen.'));
    expect(await code(loadSupportWorkspace({ data: { companyId: COMPANY }, context } as never))).toBe('session');
    fx.readAccess.mockRejectedValueOnce(new Error('Logga in igen.'));
    expect(await code(checkSupportAccess({ data: { companyId: COMPANY }, context } as never))).toBe('session');
  });
});

// Phase 3: every change function refuses before anything is touched while either flag is off, and before the
// service-role client is used for someone who is not a platform admin.
const DOC = '00000000-0000-4000-8000-0000000000d1';
const UPLOAD = '01937a4e-0000-7000-8000-000000000001';
// Started one at a time, so a failed expectation leaves no other call's refusal unhandled.
const changeCalls = (): (() => unknown)[] => [
  () => loadSupportAdmin({ data: { companyId: COMPANY }, context } as never),
  () => supportSaveCompany({ data: { companyId: COMPANY, changes: { name: { from: 'A', to: 'B' } } }, context } as never),
  () => supportSaveMoment({ data: { companyId: COMPANY, momentId: null, changes: { name: { to: 'X' } } }, context } as never),
  () => supportPrepareDocument({ data: { companyId: COMPANY, fileName: 'a.pdf', type: 'application/pdf', size: 10, docType: 'ovrigt' }, context } as never),
  () => supportConfirmDocument({ data: { companyId: COMPANY, uploadId: UPLOAD, fileName: 'a.pdf', name: 'A', docType: 'ovrigt', description: '' }, context } as never),
  () => supportUpdateDocument({ data: { companyId: COMPANY, documentId: DOC, changes: { name: { from: 'A', to: 'B' } } }, context } as never),
];

describe('support change functions', () => {
  it('refuse with SUPPORT_MODE off, whatever SUPPORT_ADMIN says', async () => {
    vi.stubEnv('SUPPORT_MODE', 'off');
    vi.stubEnv('SUPPORT_ADMIN', 'live');
    for (const call of changeCalls()) expect(await code(call())).toBe('flag_off');
    expect(fx.readAccess).not.toHaveBeenCalled();
    expect(fx.adminLoaded).not.toHaveBeenCalled();
  });

  it('refuse with SUPPORT_ADMIN off before any read', async () => {
    vi.stubEnv('SUPPORT_MODE', 'live');
    for (const value of ['', 'off', 'test']) {
      vi.stubEnv('SUPPORT_ADMIN', value);
      vi.stubEnv('TEST_COMPANY', '');
      for (const call of changeCalls()) expect(await code(call())).toBe('admin_off');
    }
    expect(fx.readAccess).not.toHaveBeenCalled();
    expect(fx.adminLoaded).not.toHaveBeenCalled();
  });

  it('refuse someone who is not a platform admin before the service-role client is used', async () => {
    vi.stubEnv('SUPPORT_MODE', 'live');
    vi.stubEnv('SUPPORT_ADMIN', 'live');
    // Explicit, so nothing queued by an earlier test decides the answer.
    fx.readAccess.mockReset();
    fx.readAccess.mockResolvedValue({ platform: false, membership: null });
    for (const call of changeCalls()) expect(await code(call())).toBe('not_admin');
    expect(fx.readAccess).toHaveBeenCalled();
  });
});

// Phase 4: the "Kanaler" tab refuses before anything is touched while SUPPORT_MODE, SUPPORT_INTEGRATIONS or (for a
// WhatsApp step) WHATSAPP_ONBOARDING is off, and before the service-role client for someone who is not an admin.
const REQUEST = '00000000-0000-4000-8000-0000000000e1';
const integrationCalls = (): (() => unknown)[] => [
  () => loadSupportIntegrations({ data: { companyId: COMPANY }, context } as never),
  () => supportManageWhatsApp({ data: { companyId: COMPANY, action: { kind: 'in_progress', requestId: REQUEST } }, context } as never),
  () => supportManageWhatsApp({ data: { companyId: COMPANY, action: { kind: 'connect', phoneNumberId: '123' } }, context } as never),
];

describe('support integration functions', () => {
  it('refuse with SUPPORT_INTEGRATIONS off before any read', async () => {
    vi.stubEnv('SUPPORT_MODE', 'live');
    vi.stubEnv('WHATSAPP_ONBOARDING', '1');
    for (const value of ['', 'off', 'test']) {
      vi.stubEnv('SUPPORT_INTEGRATIONS', value);
      vi.stubEnv('TEST_COMPANY', '');
      for (const call of integrationCalls()) expect(await code(call())).toBe('integrations_off');
    }
    expect(fx.readAccess).not.toHaveBeenCalled();
    expect(fx.adminLoaded).not.toHaveBeenCalled();
  });

  it('refuse with SUPPORT_MODE off, whatever SUPPORT_INTEGRATIONS says', async () => {
    vi.stubEnv('SUPPORT_MODE', 'off');
    vi.stubEnv('SUPPORT_INTEGRATIONS', 'live');
    vi.stubEnv('WHATSAPP_ONBOARDING', '1');
    for (const call of integrationCalls()) expect(await code(call())).toBe('flag_off');
    expect(fx.readAccess).not.toHaveBeenCalled();
    expect(fx.adminLoaded).not.toHaveBeenCalled();
  });

  it('refuse a WhatsApp step while WHATSAPP_ONBOARDING is not 1', async () => {
    vi.stubEnv('SUPPORT_MODE', 'live');
    vi.stubEnv('SUPPORT_INTEGRATIONS', 'live');
    for (const value of ['', '0', 'true', 'live']) {
      vi.stubEnv('WHATSAPP_ONBOARDING', value);
      for (const call of integrationCalls().slice(1)) expect(await code(call())).toBe('wa_off');
    }
    expect(fx.readAccess).not.toHaveBeenCalled();
    expect(fx.adminLoaded).not.toHaveBeenCalled();
  });

  it('refuse someone who is not a platform admin before the service-role client is used', async () => {
    vi.stubEnv('SUPPORT_MODE', 'live');
    vi.stubEnv('SUPPORT_INTEGRATIONS', 'live');
    vi.stubEnv('WHATSAPP_ONBOARDING', '1');
    fx.readAccess.mockReset();
    fx.readAccess.mockResolvedValue({ platform: false, membership: null });
    for (const call of integrationCalls()) expect(await code(call())).toBe('not_admin');
    expect(fx.readAccess).toHaveBeenCalled();
  });
});

describe('support input parsing', () => {
  it('accepts only company and conversation ids', () => {
    expect(parseCompanyId({ companyId: COMPANY.toUpperCase() })).toEqual({ companyId: COMPANY });
    expect(() => parseCompanyId({ companyId: 'x' })).toThrow();
    expect(() => parseCompanyId({})).toThrow();
    expect(parseThreadRequest({ companyId: COMPANY, threadId: THREAD })).toEqual({ companyId: COMPANY, threadId: THREAD });
    expect(() => parseThreadRequest({ companyId: COMPANY, threadId: '1; drop' })).toThrow();
    expect(parseCompanyIds({ companyIds: [COMPANY, COMPANY] })).toEqual({ companyIds: [COMPANY] });
    expect(() => parseCompanyIds({ companyIds: ['nope'] })).toThrow();
    expect(() => parseCompanyIds({ companyIds: Array(501).fill(COMPANY) })).toThrow();
  });
});
