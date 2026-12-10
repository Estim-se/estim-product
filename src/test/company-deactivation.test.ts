import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { companyDeactivationNotifyEnabled, deactivateCompanyAndNotify } from '@/lib/company-deactivation.server';

const C = '00000000-0000-4000-8000-0000000000c1';
const env = { COMPANY_DEACTIVATION_NOTIFY: 'true', RESEND_NOTIFY_ENABLED: 'true', RESEND_API_KEY: 'synthetic', RESEND_FROM: 'estim <noreply@estim.se>' };
function setup(options: { unchanged?: boolean; updateError?: boolean; memberError?: boolean; missingEmail?: boolean } = {}) {
  const filters: unknown[][] = [];
  const getUserById = vi.fn(async (id: string) => ({ data: { user: { email: options.missingEmail ? null : `${id}@example.test` } }, error: null }));
  const from = vi.fn((table: string) => {
    const q = {
      update: vi.fn(() => q), select: vi.fn(() => q),
      eq: (column: string, value: unknown) => { filters.push([table, column, value]); return q; },
      order: () => q,
      range: async () => ({ data: [{ user_id: 'anna' }, { user_id: 'bo' }], error: options.memberError ? {} : null }),
      maybeSingle: async () => ({ data: options.unchanged ? null : { name: 'Bygg AB', updated_at: '2026-12-10T10:00:00Z' }, error: options.updateError ? {} : null }),
    };
    return q;
  });
  const db = { from, auth: { admin: { getUserById } } } as unknown as SupabaseClient<Database>;
  const send = vi.fn().mockResolvedValue('id');
  const audit = vi.fn().mockResolvedValue(undefined);
  return { db, from, send, audit, filters, getUserById };
}
describe('company deactivation notification', () => {
  it('is off by default and performs no reads, writes or sends while off', async () => {
    const f = setup();
    expect(companyDeactivationNotifyEnabled({})).toBe(false);
    await deactivateCompanyAndNotify(f.db, C, 'https://app.test', f.audit, {}, f.send);
    expect(f.from).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });
  it('mails every company member separately only after a successful deactivation and audit', async () => {
    const f = setup();
    expect(await deactivateCompanyAndNotify(f.db, C, 'https://app.test', f.audit, env, f.send)).toEqual({});
    expect(f.send.mock.calls.map(call => call[0]?.to)).toEqual(['anna@example.test', 'bo@example.test']);
    expect(f.filters).toContainEqual(['companies', 'active', true]);
    expect(f.filters).toContainEqual(['company_members', 'company_id', C]);
    expect(f.audit.mock.invocationCallOrder[0]).toBeLessThan(f.send.mock.invocationCallOrder[0] ?? 0);
    expect(f.send.mock.calls[0]?.[0]?.idempotencyKey).toBe(`deactivation:${C}:20261210T100000Z:anna`);
  });
  it('does not send again for an already inactive company', async () => {
    const f = setup({ unchanged: true });
    await deactivateCompanyAndNotify(f.db, C, 'https://app.test', f.audit, env, f.send);
    expect(f.audit).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });
  it('never sends when the company update fails', async () => {
    const f = setup({ updateError: true });
    await expect(deactivateCompanyAndNotify(f.db, C, 'https://app.test', f.audit, env, f.send)).rejects.toThrow('Kunde inte ändra');
    expect(f.send).not.toHaveBeenCalled();
  });
  it('continues to other members after a failed send and reports partial failure without undoing the change', async () => {
    const f = setup();
    f.send.mockRejectedValueOnce(new Error('synthetic failure'));
    expect((await deactivateCompanyAndNotify(f.db, C, 'https://app.test', f.audit, env, f.send)).notice).toBeDefined();
    expect(f.send).toHaveBeenCalledTimes(2);
    expect(f.from.mock.calls.filter(call => call[0] === 'companies')).toHaveLength(1);
  });
  it('reports disabled Resend rather than claiming the notification was sent', async () => {
    const f = setup();
    expect((await deactivateCompanyAndNotify(f.db, C, 'https://app.test', f.audit, { ...env, RESEND_NOTIFY_ENABLED: 'false' }, f.send)).notice).toBeDefined();
    expect(f.send).not.toHaveBeenCalled();
  });
  it('does not treat failed member reads or missing addresses as successful delivery', async () => {
    for (const options of [{ memberError: true }, { missingEmail: true }]) {
      const f = setup(options);
      expect((await deactivateCompanyAndNotify(f.db, C, 'https://app.test', f.audit, env, f.send)).notice).toBeDefined();
      expect(f.send).not.toHaveBeenCalled();
    }
  });
});