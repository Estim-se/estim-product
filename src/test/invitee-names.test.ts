import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountNameError, cleanInviteeName } from '@/lib/invitee-name';
import { parseManagement } from '@/lib/access-rules';

// Invitee names (flag INVITEE_NAMES): a name typed when inviting is stored per invitation, carried over on resend and
// offered on the invitation page; a new account never gets a blank name. Real inviter and inspect code over fakes.
type Handler = (opts: { data: unknown; context?: unknown }) => unknown;
vi.mock('@tanstack/react-start', () => {
  const builder = () => {
    let validate: (input: unknown) => unknown = input => input;
    const api = {
      middleware: () => api,
      inputValidator: (fn: (input: unknown) => unknown) => { validate = fn; return api; },
      handler: (fn: Handler) => async (opts: { data?: unknown; context?: unknown } = {}) => fn({ data: validate(opts.data), context: opts.context }),
    };
    return api;
  };
  return { createServerFn: builder };
});
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeader: (n: string) => (n === 'origin' ? 'https://app.test' : undefined), getRequest: () => ({ url: 'https://app.test/_server' }) }));
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));
vi.mock('@/lib/access.server', async importOriginal => ({ ...(await importOriginal<object>()), requireManager: async () => ({ platform: false, membership: { company_id: C, role: 'ägare' } }) }));

type Row = Record<string, unknown>;
/** Invitation ids are uuids, as the management schema requires. */
function inv(n: number) { return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`; }
const fake = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, sent: [] as Row[], touched: [] as string[], lookup: {} as Row, nextId: 0 }));
vi.mock('@/lib/invite.server', async importOriginal => ({
  ...(await importOriginal<object>()),
  sendInvitation: async (_db: unknown, input: Row) => {
    const id = inv(++fake.nextId);
    fake.tables['company_invitations']!.push({ id, company_id: input['companyId'], email: input['recipient'], role: input['role'], accepted_at: null, revoked_at: null, expires_at: '2999-01-01T00:00:00Z' });
    fake.sent.push(input);
    return { result: 'sent', invitationId: id };
  },
  lookupInvitation: async () => ({ hash: 'h', lookup: fake.lookup }),
}));
vi.mock('@/integrations/supabase/client.server', () => {
  const from = (table: string) => {
    fake.touched.push(table);
    const rows = (fake.tables[table] ??= []);
    const filters: ((r: Row) => boolean)[] = [];
    const run = (single: boolean) => {
      const hit = rows.filter(r => filters.every(f => f(r)));
      return { data: single ? hit[0] ?? null : hit, error: null };
    };
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return q; },
      single: async () => run(true), maybeSingle: async () => run(true),
      insert: async (row: Row) => { rows.push({ ...row }); return { error: null }; },
    };
    return q;
  };
  return { supabaseAdmin: { from, rpc: async () => ({ data: null, error: null }) } };
});

const C = '00000000-0000-4000-8000-0000000000c1', OTHER = '00000000-0000-4000-8000-0000000000c2';
const OLD = '00000000-0000-4000-8000-0000000000d0';
const OWNER = '00000000-0000-4000-8000-000000000001';
const context = { supabase: {}, userId: OWNER };
const names = () => fake.tables['company_invitee_names']!.map(r => [r['invitation_id'], r['company_id'], r['name']]);

beforeEach(() => {
  process.env['INVITE_FLOW_V2'] = 'true';
  process.env['INVITEE_NAMES'] = 'true';
  fake.sent = []; fake.touched = []; fake.nextId = 0;
  fake.tables = {
    companies: [{ id: C, active: true, name: 'Bygg AB' }],
    profiles: [{ id: OWNER, display_name: 'Anna' }],
    company_invitations: [],
    company_invitee_names: [],
    audit_log: [],
  };
});
afterEach(() => { delete process.env['INVITE_FLOW_V2']; delete process.env['INVITEE_NAMES']; });

describe('name rules', () => {
  it('cleans a typed name and treats blank as none', () => {
    expect(cleanInviteeName('  Maja \n Svensson ')).toBe('Maja Svensson');
    expect(cleanInviteeName('   ')).toBeNull();
    expect(cleanInviteeName(undefined)).toBeNull();
    expect(cleanInviteeName('x'.repeat(150))).toHaveLength(100);
  });

  it('refuses a blank account name, spaces included', () => {
    expect(accountNameError('')).toBe('Fyll i ditt namn.');
    expect(accountNameError('   ')).toBe('Fyll i ditt namn.');
    expect(accountNameError('Maja')).toBeNull();
  });

  it('lets the settings invite carry an optional name of at most 100 characters', () => {
    expect(parseManagement({ kind: 'invite', companyId: C, email: 'b@example.com', role: 'användare' })).not.toHaveProperty('name');
    expect(parseManagement({ kind: 'invite', companyId: C, email: 'b@example.com', role: 'användare', name: ' Maja ' })).toMatchObject({ name: 'Maja' });
    expect(() => parseManagement({ kind: 'invite', companyId: C, email: 'b@example.com', role: 'användare', name: 'x'.repeat(101) })).toThrow();
  });
});

describe('storing the name', () => {
  it('saves the name typed in company settings for the new invitation', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    await manageAccess({ data: { kind: 'invite', companyId: C, email: 'b@example.com', role: 'användare', name: ' Maja  Svensson ' }, context } as never);
    expect(names()).toEqual([[inv(1), C, 'Maja Svensson']]);
  });

  it('keeps the name when the invitation is sent again', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    await manageAccess({ data: { kind: 'invite', companyId: C, email: 'b@example.com', role: 'användare', name: 'Maja' }, context } as never);
    await manageAccess({ data: { kind: 'resend', companyId: C, id: inv(1) }, context } as never);
    expect(names()).toEqual([[inv(1), C, 'Maja'], [inv(2), C, 'Maja']]);
  });

  it("never copies another company's name on resend", async () => {
    fake.tables['company_invitations']!.push({ id: OLD, company_id: C, email: 'b@example.com', role: 'användare', accepted_at: null, revoked_at: null, expires_at: '2999-01-01T00:00:00Z' });
    fake.tables['company_invitee_names']!.push({ invitation_id: OLD, company_id: OTHER, name: 'Fel Namn' });
    const { manageAccess } = await import('@/lib/access.functions');
    await manageAccess({ data: { kind: 'resend', companyId: C, id: OLD }, context } as never);
    expect(names()).toEqual([[OLD, OTHER, 'Fel Namn']]);
  });

  it('stores nothing without a name, and never touches the table while the flag is off', async () => {
    const { manageAccess } = await import('@/lib/access.functions');
    await manageAccess({ data: { kind: 'invite', companyId: C, email: 'b@example.com', role: 'användare' }, context } as never);
    expect(names()).toEqual([]);
    delete process.env['INVITEE_NAMES'];
    fake.touched = [];
    await manageAccess({ data: { kind: 'invite', companyId: C, email: 'c@example.com', role: 'användare', name: 'Maja' }, context } as never);
    expect(fake.sent).toHaveLength(2);
    expect(fake.touched).not.toContain('company_invitee_names');
  });
});

describe('offering the name when the account is created', () => {
  const lookup = (over: Row = {}) => ({ status: 'pending', id: 'inv-1', company_id: C, email: 'b@example.com', role: 'användare', company_name: 'Bygg AB', inviter_name: 'Anna', account: 'none', platform: false, user_id: null, membership: 'none', ...over });

  it('returns the stored name with a pending invitation (v2 page)', async () => {
    fake.tables['company_invitee_names']!.push({ invitation_id: 'inv-1', company_id: C, name: 'Maja' });
    fake.lookup = lookup();
    const { inspectInvitationV2 } = await import('@/lib/invite.functions');
    expect(await inspectInvitationV2({ data: { token: 'a'.repeat(64) } } as never)).toMatchObject({ status: 'pending', inviteeName: 'Maja' });
    delete process.env['INVITEE_NAMES'];
    expect(await inspectInvitationV2({ data: { token: 'a'.repeat(64) } } as never)).not.toHaveProperty('inviteeName');
  });

  it('returns no name for an invitation that is not pending', async () => {
    fake.tables['company_invitee_names']!.push({ invitation_id: 'inv-1', company_id: C, name: 'Maja' });
    fake.lookup = lookup({ status: 'revoked' });
    const { inspectInvitationV2 } = await import('@/lib/invite.functions');
    expect(await inspectInvitationV2({ data: { token: 'a'.repeat(64) } } as never)).not.toHaveProperty('inviteeName');
  });

  it('offers the name on the legacy page only to the invited account', async () => {
    const { hashInvitation } = await import('@/lib/access.server');
    const token = 'b'.repeat(64);
    fake.tables['company_invitations']!.push({ id: 'inv-9', company_id: C, email: 'b@example.com', token_hash: await hashInvitation(token), accepted_at: null, revoked_at: null, expires_at: '2999-01-01T00:00:00Z' });
    fake.tables['company_invitee_names']!.push({ invitation_id: 'inv-9', company_id: C, name: 'Maja' });
    const { inspectInvitation } = await import('@/lib/access.functions');
    const as = (email: string) => ({ supabase: { auth: { getUser: async () => ({ data: { user: { email } }, error: null }) } }, userId: OWNER });
    expect(await inspectInvitation({ data: { token }, context: as('B@example.com') } as never)).toMatchObject({ matches: true, inviteeName: 'Maja' });
    const other = await inspectInvitation({ data: { token }, context: as('x@example.com') } as never);
    expect(other).toMatchObject({ matches: false });
    expect(other).not.toHaveProperty('inviteeName');
  });
});
