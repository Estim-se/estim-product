import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inviteEmailContent } from '@/lib/invite-rules';

// Onboarding team invitations read "{Ägare} har bjudit in dig till **{Företag}** i estim", whether the owner approves
// or an admin records a phone approval. The real onboarding and inviter code runs; only the mail sender is faked.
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

type Row = Record<string, unknown>;
interface Sent { recipient: string; role: string; inviterName: string | null; newCompany?: boolean; companyName: string | null }
const fake = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, sent: [] as Sent[] }));
vi.mock('@/lib/invite.server', () => ({
  sendInvitation: async (_db: unknown, input: Sent) => { fake.sent.push(input); return { result: 'sent', invitationId: `inv-${fake.sent.length}` }; },
}));

const A = '00000000-0000-4000-8000-00000000000a';
const ADMIN = '00000000-0000-4000-8000-0000000000ad', OWNER = '00000000-0000-4000-8000-000000000001', OWNER2 = '00000000-0000-4000-8000-000000000003';

// Minimal query builder over in-memory tables (only the calls these paths make).
function makeDb() {
  const from = (table: string) => {
    const rows = (fake.tables[table] ??= []);
    const filters: ((r: Row) => boolean)[] = [];
    let patch: Row | null = null, single = false, limit = Infinity;
    const run = () => {
      const hit = rows.filter(r => filters.every(f => f(r))).slice(0, limit);
      if (patch) hit.forEach(r => Object.assign(r, patch));
      return { data: single ? hit[0] ?? null : hit.map(r => ({ ...r })), error: null };
    };
    const b: Record<string, unknown> = {
      select: () => b, order: () => b,
      limit: (n: number) => { limit = n; return b; },
      eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return b; },
      neq: (k: string, v: unknown) => { filters.push(r => r[k] !== v); return b; },
      in: (k: string, v: unknown[]) => { filters.push(r => v.includes(r[k])); return b; },
      maybeSingle: () => { single = true; return Promise.resolve(run()); },
      single: () => { single = true; return Promise.resolve(run()); },
      update: (p: Row) => { patch = p; return b; },
      insert: (row: Row) => { rows.push({ ...row }); return Promise.resolve({ error: null }); },
      upsert: (row: Row) => { rows.push({ ...row }); return Promise.resolve({ error: null }); },
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
    };
    return b;
  };
  // Like estim_apply_onboarding: records who approved and marks the onboarding applied.
  const rpc = async (name: string, args: { company: string; approver: string; mode: string }) => {
    if (name === 'estim_apply_onboarding') {
      const row = fake.tables['company_onboarding']!.find(r => r['company_id'] === args.company)!;
      Object.assign(row, { status: 'applied', finish_mode: args.mode, approved_by: args.approver });
    }
    return { data: null, error: null };
  };
  const storage = { from: () => ({ list: async () => ({ data: [], error: null }), remove: async () => ({ data: [], error: null }) }) };
  return { from, rpc, storage };
}
vi.mock('@/integrations/supabase/client.server', () => ({ supabaseAdmin: makeDb() }));

import * as fns from '@/lib/onboarding.functions';

// The user's own client: role rows as RLS would return them.
const userCtx = (userId: string, platform: boolean, membership: { company_id: string; role: string } | null) => ({
  userId,
  supabase: {
    rpc: async () => ({ data: true, error: null }),
    from: (table: string) => {
      if (table === 'platform_admins') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: platform ? { user_id: userId } : null, error: null }) }) }) };
      if (table === 'company_members') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: membership, error: null }) }) }) };
      return makeDb().from(table);
    },
  },
});
const admin = () => userCtx(ADMIN, true, null);
const owner = (id = OWNER) => userCtx(id, false, { company_id: A, role: 'ägare' });

/** The mail's opening line for each recipient, as the invitation mail renders it. */
const intros = () => Object.fromEntries(fake.sent.map(s => [s.recipient, inviteEmailContent({ inviterName: s.inviterName, companyName: s.companyName, newCompany: s.newCompany === true, link: 'https://app.test/inbjudan?token=t' }).paragraphs[0]]));

const team = [
  { email: 'agare@firma.se', role: 'ägare' },
  { email: 'medagare@firma.se', role: 'ägare' },
  { email: 'kollega@firma.se', role: 'användare' },
];
const onboarding = (steps: Row = {}) => ({ company_id: A, status: 'ready_for_customer', draft: { team: structuredClone(team) }, steps, dismissed_at: null, approved_by: null });
const ownerInvited = { _invitations: { sent: ['agare@firma.se'], failed: [] } };

beforeEach(() => {
  process.env['ONBOARDING_V2'] = '1';
  process.env['INVITE_FLOW_V2'] = 'true';
  fake.sent = [];
  fake.tables = {
    companies: [{ id: A, name: 'Elfirman AB', active: true, whatsapp_auto_reply: false }],
    company_members: [{ company_id: A, user_id: OWNER, role: 'ägare', created_at: '2026-12-01T10:00:00Z' }],
    profiles: [{ id: OWNER, display_name: 'Anna Ägare' }, { id: OWNER2, display_name: 'Bo Delägare' }, { id: ADMIN, display_name: 'Adam Admin' }],
    company_onboarding: [onboarding(ownerInvited)],
    company_onboarding_admin: [], company_onboarding_files: [], company_channel_autoreply: [], audit_log: [], moments: [],
  };
});
afterEach(() => { delete process.env['ONBOARDING_V2']; delete process.env['INVITE_FLOW_V2']; delete process.env['INVITEE_NAMES']; });

describe('admin "Godkänt per telefon"', () => {
  it("names the company's owner, never the admin, and invites a team-step owner the same way", async () => {
    await fns.adminApplyApprovedOnPhone({ data: { companyId: A, note: 'Anna, 8 dec kl 10' }, context: admin() } as never);
    expect(fake.tables['company_onboarding']![0]).toMatchObject({ status: 'applied', approved_by: ADMIN });
    expect(intros()).toEqual({
      'medagare@firma.se': 'Anna Ägare har bjudit in dig till **Elfirman AB** i estim.',
      'kollega@firma.se': 'Anna Ägare har bjudit in dig till **Elfirman AB** i estim.',
    });
    expect(JSON.stringify(fake.sent)).not.toContain('Adam Admin');
  });

  it('names the owner who approved when an admin resends after the customer approved', async () => {
    fake.tables['company_members']!.push({ company_id: A, user_id: OWNER2, role: 'ägare', created_at: '2026-12-02T10:00:00Z' });
    fake.tables['company_onboarding']![0]!['approved_by'] = OWNER2;
    fake.tables['company_onboarding']![0]!['status'] = 'applied';
    await fns.adminResendOnboardingInvitations({ data: { companyId: A }, context: admin() } as never);
    expect(new Set(Object.values(intros()))).toEqual(new Set(['Bo Delägare har bjudit in dig till **Elfirman AB** i estim.']));
  });

  it('falls back to the first owner when the approver is not an owner of the company, and to the nameless text without a name', async () => {
    fake.tables['company_onboarding']![0]!['approved_by'] = OWNER2; // OWNER2 has a profile but no owner row here
    fake.tables['company_onboarding']![0]!['status'] = 'applied';
    await fns.adminResendOnboardingInvitations({ data: { companyId: A }, context: admin() } as never);
    expect(intros()['kollega@firma.se']).toBe('Anna Ägare har bjudit in dig till **Elfirman AB** i estim.');

    fake.sent = [];
    fake.tables['company_onboarding']![0]!['steps'] = ownerInvited;
    fake.tables['profiles']![0]!['display_name'] = '  ';
    await fns.adminResendOnboardingInvitations({ data: { companyId: A }, context: admin() } as never);
    expect(intros()['kollega@firma.se']).toBe('Du har blivit inbjuden till **Elfirman AB** i estim.');
  });

  it('welcomes only the owner the company is created for when nobody has joined yet', async () => {
    fake.tables['company_members'] = [];
    fake.tables['company_onboarding'] = [onboarding()];
    await fns.adminApplyApprovedOnPhone({ data: { companyId: A, note: 'Anna' }, context: admin() } as never);
    expect(intros()).toEqual({
      'agare@firma.se': '**Elfirman AB** har lagts upp i estim, och du är inbjuden som ägare.',
      'medagare@firma.se': 'Du har blivit inbjuden till **Elfirman AB** i estim.',
      'kollega@firma.se': 'Du har blivit inbjuden till **Elfirman AB** i estim.',
    });
  });
});

describe('the name typed for the owner (INVITEE_NAMES)', () => {
  const typedTeam = () => [{ email: 'agare@firma.se', role: 'ägare', name: 'Nils Nilsson' }, { email: 'kollega@firma.se', role: 'användare' }];

  it('names the owner the admin typed when no owner has an account yet', async () => {
    process.env['INVITEE_NAMES'] = 'true';
    fake.tables['company_members'] = [];
    fake.tables['company_onboarding'] = [{ ...onboarding(), draft: { team: typedTeam() } }];
    await fns.adminApplyApprovedOnPhone({ data: { companyId: A, note: 'Nils' }, context: admin() } as never);
    expect(intros()).toEqual({
      'agare@firma.se': '**Elfirman AB** har lagts upp i estim, och du är inbjuden som ägare.',
      'kollega@firma.se': 'Nils Nilsson har bjudit in dig till **Elfirman AB** i estim.',
    });
  });

  it("prefers the owner's account name once the owner has one", async () => {
    process.env['INVITEE_NAMES'] = 'true';
    fake.tables['company_onboarding'] = [{ ...onboarding(ownerInvited), draft: { team: typedTeam() } }];
    await fns.adminApplyApprovedOnPhone({ data: { companyId: A, note: 'Anna' }, context: admin() } as never);
    expect(intros()).toEqual({ 'kollega@firma.se': 'Anna Ägare har bjudit in dig till **Elfirman AB** i estim.' });
  });

  it('keeps the nameless text while the flag is off', async () => {
    fake.tables['company_members'] = [];
    fake.tables['company_onboarding'] = [{ ...onboarding(), draft: { team: typedTeam() } }];
    await fns.adminApplyApprovedOnPhone({ data: { companyId: A, note: 'Nils' }, context: admin() } as never);
    expect(intros()['kollega@firma.se']).toBe('Du har blivit inbjuden till **Elfirman AB** i estim.');
  });
});

describe('owner approval', () => {
  it('names the approving owner for every team member, owners included', async () => {
    await fns.approveOnboarding({ context: owner() } as never);
    expect(intros()).toEqual({
      'medagare@firma.se': 'Anna Ägare har bjudit in dig till **Elfirman AB** i estim.',
      'kollega@firma.se': 'Anna Ägare har bjudit in dig till **Elfirman AB** i estim.',
    });
    expect(fake.sent.every(s => s.newCompany === false)).toBe(true);
  });

  it('never welcomes a team-step owner to a new company, even when the first owner was removed from the team', async () => {
    fake.tables['company_onboarding'] = [{ ...onboarding(), draft: { team: [{ email: 'medagare@firma.se', role: 'ägare' }] } }];
    await fns.approveOnboarding({ context: owner() } as never);
    expect(intros()).toEqual({ 'medagare@firma.se': 'Anna Ägare har bjudit in dig till **Elfirman AB** i estim.' });
  });
});
