import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { INVITE_UNCERTAIN_MESSAGE } from '@/lib/invite-rules';

// manageAccess with INVITE_FLOW_V2 on and off; the v2 send helper is replaced by a spy.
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
vi.mock('@/lib/access.server', async importOriginal => ({ ...(await importOriginal<object>()), requireManager: async () => fake.access }));

const fake = vi.hoisted(() => ({ send: vi.fn(), invite: vi.fn(), audits: [] as unknown[], rpc: vi.fn(), access: { platform: false, membership: null as null | { company_id: string; role: string } } }));
vi.mock('@/lib/invite.server', async importOriginal => ({ ...(await importOriginal<object>()), sendInvitation: (...a: unknown[]) => fake.send(...a) }));
vi.mock('@/integrations/supabase/client.server', () => {
  const rows: Record<string, unknown> = {
    companies: { active: true, name: 'Bygg AB' },
    profiles: { display_name: 'Anna' },
    company_invitations: { id: 'old', email: 'b@example.com', role: 'ägare', accepted_at: null, revoked_at: null, expires_at: '2999-01-01T00:00:00Z' },
  };
  const from = (table: string) => {
    const query = {
      select: () => query, eq: () => query,
      single: async () => ({ data: rows[table] ?? null, error: null }),
      maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
      insert: async (values: unknown) => { if (table === 'audit_log') fake.audits.push(values); return { error: null }; },
    };
    return query;
  };
  return { supabaseAdmin: { from, rpc: fake.rpc, auth: { admin: { inviteUserByEmail: fake.invite } } } };
});

const context = { supabase: {}, userId: '00000000-0000-4000-8000-000000000001' };
const C = '00000000-0000-4000-8000-0000000000c1';

afterAll(() => { delete process.env['APP_URL']; delete process.env['INVITE_FLOW_V2']; });

beforeEach(() => {
  vi.clearAllMocks();
  process.env['INVITE_FLOW_V2'] = 'true'; fake.audits = [];
  process.env['APP_URL'] = 'https://app.estim.se';
  fake.send.mockResolvedValue({ result: 'sent', invitationId: 'inv-new' });
  fake.rpc.mockResolvedValue({ data: 'inv-v1', error: null });
  fake.invite.mockResolvedValue({ error: null });
  fake.access = { platform: false, membership: { company_id: C, role: 'ägare' } };
});

describe('manageAccess with INVITE_FLOW_V2', () => {
  it('sends through Resend with our own link and never through Supabase', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    await manageAccess({ data: { kind: 'invite', companyId: C, email: 'B@Example.com', role: 'användare' }, context } as never);
    expect(fake.send).toHaveBeenCalledTimes(1);
    expect(fake.send.mock.calls[0]![1]).toMatchObject({ companyId: C, recipient: 'b@example.com', role: 'användare', companyName: 'Bygg AB', inviterName: 'Anna', origin: 'https://app.estim.se' });
    expect(fake.invite).not.toHaveBeenCalled();
    expect(fake.audits).toEqual([expect.objectContaining({ event: 'Inbjudan skickad', after: expect.objectContaining({ invitation_id: 'inv-new' }) })]);
  });

  it('names only an inviter who is in the company, and welcomes the first owner of a new company', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    fake.access = { platform: true, membership: { company_id: '00000000-0000-4000-8000-0000000000c9', role: 'ägare' } };
    await manageAccess({ data: { kind: 'invite', companyId: C, email: 'b@example.com', role: 'användare' }, context } as never);
    expect(fake.send.mock.calls[0]![1]).toMatchObject({ inviterName: null, newCompany: false });
    fake.rpc.mockImplementation(async (name: string) => ({ data: name === 'estim_email_is_member' ? false : 'inv-v1', error: null }));
    await manageAccess({ data: { kind: 'company', name: 'Nya Bygg AB', email: 'agare@example.com' }, context } as never);
    expect(fake.send.mock.calls[1]![1]).toMatchObject({ recipient: 'agare@example.com', role: 'ägare', inviterName: null, newCompany: true });
  });

  it('re-sends as a new invitation with the old address and role', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    await manageAccess({ data: { kind: 'resend', companyId: C, id: '00000000-0000-4000-8000-00000000000a' }, context } as never);
    expect(fake.send.mock.calls[0]![1]).toMatchObject({ recipient: 'b@example.com', role: 'ägare' });
    expect(fake.audits).toEqual([expect.objectContaining({ event: 'Inbjudan skickad igen' })]);
  });

  it('tells the inviter when it is unknown whether the mail went out, and logs it', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    fake.send.mockResolvedValue({ result: 'uncertain', invitationId: 'inv-new' });
    await expect(manageAccess({ data: { kind: 'invite', companyId: C, email: 'b@example.com', role: 'användare' }, context } as never)).rejects.toThrow(INVITE_UNCERTAIN_MESSAGE);
    expect(fake.audits).toEqual([expect.objectContaining({ event: 'Inbjudan kanske inte skickad' })]);
  });

  it('keeps the current Supabase invitation unchanged while the flag is unset', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    const { inviteFlowV2Enabled } = await import('@/lib/invite.server');
    delete process.env['INVITE_FLOW_V2'];
    expect(inviteFlowV2Enabled({})).toBe(false);
    await manageAccess({ data: { kind: 'invite', companyId: C, email: 'b@example.com', role: 'användare' }, context } as never);
    expect(fake.send).not.toHaveBeenCalled();
    expect(fake.invite).toHaveBeenCalledTimes(1);
    expect(fake.invite.mock.calls[0]![1]).toMatchObject({ redirectTo: expect.stringMatching(/^https:\/\/app\.estim\.se\/inbjudan\?token=[0-9a-f]{64}$/) });
  });
});
