// Admin Support Mode in Lovable Preview only (SUPPORT_MODE_PREVIEW, src/lib/support/support-preview.ts): on only in a
// development build serving this project's own preview host with the switch on; a published (production) build, any
// other project, the -dev and published hosts, spoofed forwarded headers and unknown modes change nothing. In Preview
// the whole gate still applies. Synthetic; no network.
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
  request: null as null | { url: string; headers: Headers },
  readAccess: vi.fn(async () => ({ platform: false, membership: null })),
}));
vi.mock('@tanstack/react-start/server', () => ({
  getRequest: () => { if (!fx.request) throw new Error('no request'); return fx.request; },
}));
vi.mock('@/integrations/supabase/client.server', () => ({
  supabaseAdmin: new Proxy({}, { get: (_t, key) => { throw new Error(`service role touched: ${String(key)}`); } }),
}));
vi.mock('@/lib/access.server', () => ({ readAccess: fx.readAccess }));

import { ESTIM_LOVABLE_PROJECT_ID as ID, isEstimPreviewHost, supportEnv } from '@/lib/support/support-preview';
import { loadSupportWorkspace, supportAvailability } from '@/lib/support/support.functions';
import { supportDenyCode, supportFlagPossible } from '@/lib/support/support-rules';

const OTHER = '11111111-2222-4333-8444-555555555555';
const OURS = [
  `id-preview--${ID}.lovable.app`,
  `id-preview-6--${ID}.lovable.app`,
  `id-preview-0a1b2c3--${ID}.lovable.app`,
  `ID-PREVIEW--${ID.toUpperCase()}.LOVABLE.APP`,
  `${ID}.lovableproject.com`,
];
const NOT_OURS = [
  // Published and production-serving hosts.
  'app.estim.se',
  'estim-bright-horizon.lovable.app',
  `project--${ID}.lovable.app`,
  `project--${ID}-dev.lovable.app`,
  // Unrelated Lovable projects and user-named hosts.
  `id-preview--${OTHER}.lovable.app`,
  `${OTHER}.lovableproject.com`,
  'preview--estim-bright-horizon.lovable.app',
  `preview--${ID}.lovable.app`,
  `live--${ID}.estim.lovable.app`,
  // Look-alikes, extra labels, ports and junk.
  `id-preview--${ID}.lovable.app.evil.example`,
  `id-preview--${ID}.evil.example`,
  `x.id-preview--${ID}.lovable.app`,
  `id-preview--${ID}.estim.lovable.app`,
  `evil-id-preview--${ID}.lovable.app`,
  `id-preview--${ID}-dev.lovable.app`,
  `id-preview--${ID}.lovable.app:443`,
  `x.${ID}.lovableproject.com`,
  `${ID}.lovableproject.com.evil.example`,
  `${ID}.lovableproject-dev.com`,
  'lovable.app',
  'localhost',
  '',
  '   ',
];

describe('isEstimPreviewHost', () => {
  for (const host of OURS) it(`ours: ${host}`, () => expect(isEstimPreviewHost(host)).toBe(true));
  for (const host of NOT_OURS) it(`not ours: ${host || '(empty)'}`, () => expect(isEstimPreviewHost(host)).toBe(false));
  it('no host', () => { expect(isEstimPreviewHost(null)).toBe(false); expect(isEstimPreviewHost(undefined)).toBe(false); });
});

describe('supportEnv', () => {
  const env = { SUPPORT_MODE: 'off', SUPPORT_MODE_PREVIEW: 'live' };
  const preview = OURS[0]!;

  it('turns support mode on only in a development build on our preview host with the switch on', () => {
    const result = supportEnv(env, { mode: 'development', hostname: preview });
    expect(result['SUPPORT_MODE']).toBe('live');
    expect(supportFlagPossible(result)).toBe(true);
    expect(env.SUPPORT_MODE).toBe('off');
  });

  it('never in a published (production) build, whatever host the request names', () => {
    for (const hostname of [...OURS, ...NOT_OURS, null]) expect(supportEnv(env, { mode: 'production', hostname })).toBe(env);
  });

  it('fails closed for unknown or missing build modes', () => {
    for (const mode of [undefined, '', 'test', 'Development', 'dev', 'staging', 'preview']) expect(supportEnv(env, { mode, hostname: preview })).toBe(env);
  });

  it('ignores every host that is not our preview, also in a development build', () => {
    for (const hostname of [...NOT_OURS, null, undefined]) expect(supportEnv(env, { mode: 'development', hostname })).toBe(env);
  });

  it('changes nothing without the switch, or with a typo in it', () => {
    for (const value of [undefined, '', 'off', 'test', 'preview', 'liv']) {
      const e = { SUPPORT_MODE: 'off', SUPPORT_MODE_PREVIEW: value };
      expect(supportEnv(e, { mode: 'development', hostname: preview })).toBe(e);
    }
  });
});

const untouchable = new Proxy({}, { get: (_t, key) => { throw new Error(`database touched: ${String(key)}`); } });
const context = { supabase: untouchable, userId: '00000000-0000-4000-8000-000000000001' };
const COMPANY = '00000000-0000-4000-8000-0000000000c1';
const code = async (p: unknown) => { try { await p; return 'passed'; } catch (e) { return supportDenyCode(e) ?? String(e); } };
const request = (host: string, headers: Record<string, string> = {}) => ({ url: `https://${host}/_serverFn/support`, headers: new Headers({ host, ...headers }) });

describe('support server functions with SUPPORT_MODE=off and SUPPORT_MODE_PREVIEW=live', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); fx.request = null; });
  const stub = (mode: string) => {
    vi.stubEnv('SUPPORT_MODE', 'off');
    vi.stubEnv('SUPPORT_MODE_PREVIEW', 'live');
    vi.stubEnv('TEST_COMPANY', '');
    vi.stubEnv('MODE', mode);
  };
  const off = async () => {
    expect(await code(loadSupportWorkspace({ data: { companyId: COMPANY }, context } as never))).toBe('flag_off');
    expect(await supportAvailability({ data: { companyIds: [COMPANY] }, context } as never)).toEqual({ companyIds: [] });
    expect(fx.readAccess).not.toHaveBeenCalled();
  };

  it('a production build stays off even for a request naming our preview host (spoofed Host)', async () => {
    stub('production');
    fx.request = request(OURS[0]!);
    await off();
  });

  it('a production build ignores spoofed forwarded headers', async () => {
    stub('production');
    fx.request = request('app.estim.se', { 'x-forwarded-host': OURS[0]!, forwarded: `host=${OURS[0]!}`, 'x-original-host': OURS[0]! });
    await off();
  });

  it('a development build reads only the request URL, never forwarded headers', async () => {
    stub('development');
    fx.request = request('app.estim.se', { 'x-forwarded-host': OURS[0]!, forwarded: `host=${OURS[0]!}`, 'x-original-host': OURS[0]! });
    await off();
  });

  for (const host of ['app.estim.se', 'estim-bright-horizon.lovable.app', `project--${ID}-dev.lovable.app`, `id-preview--${OTHER}.lovable.app`, `${OTHER}.lovableproject.com`]) {
    it(`a development build stays off on ${host}`, async () => {
      stub('development');
      fx.request = request(host);
      await off();
    });
  }

  it('stays off when the request cannot be read', async () => {
    stub('development');
    fx.request = null;
    await off();
  });

  it('our preview passes the flag and still refuses someone who is not a platform admin', async () => {
    stub('development');
    fx.request = request(OURS[0]!);
    expect(await code(loadSupportWorkspace({ data: { companyId: COMPANY }, context } as never))).toBe('not_admin');
    expect(await supportAvailability({ data: { companyIds: [COMPANY] }, context } as never)).toEqual({ companyIds: [] });
    expect(fx.readAccess).toHaveBeenCalledTimes(2);
  });
});
