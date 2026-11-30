import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// /api/public/account-retention: does nothing with every flag off, needs the Vault secret, and returns counts only.
const fx = vi.hoisted(() => ({ valid: false, run: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({ createFileRoute: () => (options: unknown) => ({ options }) }));
vi.mock('@/integrations/supabase/client.server', () => ({ supabaseAdmin: { rpc: async (fn: string, args: { p_secret: string }) => ({ data: fn === 'estim_account_retention_secret_valid' && fx.valid && args.p_secret === 'right', error: null }) } }));
vi.mock('@/lib/retention.server', async importOriginal => ({ ...(await importOriginal<object>()), runRetention: (...a: unknown[]) => fx.run(...a) }));

type Handler = (ctx: { request: Request }) => Promise<Response>;
async function post(secret?: string) {
  const { Route } = await import('@/routes/api/public/account-retention');
  const handler = (Route as unknown as { options: { server: { handlers: { POST: Handler } } } }).options.server.handlers.POST;
  return handler({ request: new Request('https://app.test/api/public/account-retention', { method: 'POST', headers: secret ? { 'x-estim-secret': secret } : {} }) });
}

beforeEach(() => { fx.valid = true; fx.run.mockReset().mockResolvedValue({ accounts: { listed: 2 }, companies: 'disabled', mailboxes: 'disabled' }); });
afterEach(() => vi.unstubAllEnvs());

describe('account-retention route', () => {
  it('answers disabled and runs nothing while every flag is off', async () => {
    vi.stubEnv('ACCOUNT_RETENTION', ''); vi.stubEnv('COMPANY_RETENTION', ''); vi.stubEnv('DEACTIVATION_DISCONNECTS_EMAIL', '');
    expect(await (await post('right')).json()).toEqual({ ok: true, disabled: true });
    expect(fx.run).not.toHaveBeenCalled();
  });
  it('refuses a missing or wrong secret before running anything', async () => {
    vi.stubEnv('ACCOUNT_RETENTION', 'true');
    expect((await post()).status).toBe(401);
    expect((await post('wrong')).status).toBe(401);
    expect(fx.run).not.toHaveBeenCalled();
  });
  it('runs with the right secret and returns counts', async () => {
    vi.stubEnv('ACCOUNT_RETENTION', 'true');
    const response = await post('right');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, accounts: { listed: 2 }, companies: 'disabled', mailboxes: 'disabled' });
  });
});
