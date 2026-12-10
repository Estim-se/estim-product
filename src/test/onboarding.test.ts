import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Onboarding server functions (ONBOARDING_V2) with fake clients: roles, company scope, the applied lock and the flag.
type Handler = (opts: { data: unknown; context?: unknown }) => unknown;
vi.mock('@tanstack/react-start', () => {
  const builder = () => {
    let validate: (input: unknown) => unknown = input => input;
    const api = {
      middleware: () => api,
      inputValidator: (fn: (input: unknown) => unknown) => { validate = fn; return api; },
      // Like a real server function call: always a promise, so a validation failure is a rejection, not a sync throw.
      handler: (fn: Handler) => async (opts: { data?: unknown; context?: unknown } = {}) => fn({ data: validate(opts.data), context: opts.context }),
    };
    return api;
  };
  return { createServerFn: builder };
});
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeader: (n: string) => (n === 'origin' ? 'https://app.test' : undefined), getRequest: () => ({ url: 'https://app.test/_server' }) }));
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));

type Row = Record<string, unknown>;
const fake = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, rpc: vi.fn(), invite: vi.fn(), createCompany: vi.fn(), storage: {} as Record<string, Record<string, Uint8Array>> }));

// Minimal query builder over in-memory tables (only the calls the module makes).
function makeDb(rpc: (...a: unknown[]) => unknown) {
  const from = (table: string) => {
    const rows = (fake.tables[table] ??= []);
    const filters: ((r: Row) => boolean)[] = [];
    let patch: Row | null = null, single = false;
    const run = () => {
      const hit = rows.filter(r => filters.every(f => f(r)));
      if (patch) hit.forEach(r => Object.assign(r, patch));
      return { data: single ? hit[0] ?? null : hit.map(r => ({ ...r })), error: null };
    };
    const b: Record<string, unknown> = {
      select: () => b, order: () => b, limit: () => b,
      eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return b; },
      neq: (k: string, v: unknown) => { filters.push(r => r[k] !== v); return b; },
      in: (k: string, v: unknown[]) => { filters.push(r => v.includes(r[k])); return b; },
      maybeSingle: () => { single = true; return Promise.resolve(run()); },
      single: () => { single = true; return Promise.resolve(run()); },
      update: (p: Row) => { patch = p; return b; },
      insert: (row: Row) => { rows.push({ ...row }); return Promise.resolve({ error: null }); },
      upsert: (row: Row) => {
        const e = table === 'company_channel_autoreply'
          ? rows.find(r => r['company_id'] === row['company_id'] && r['channel'] === row['channel'])
          : rows.find(r => r['company_id'] === row['company_id']);
        if (e) Object.assign(e, row); else rows.push({ ...row });
        return Promise.resolve({ error: null });
      },
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
    };
    return b;
  };
  // Fake Storage: buckets of path -> bytes (list returns names directly under the folder).
  const storage = {
    from: (bucket: string) => {
      const files = (fake.storage[bucket] ??= {});
      return {
        createSignedUploadUrl: async (path: string) => ({ data: { token: `t:${path}` }, error: null }),
        list: async (folder: string) => ({ data: Object.keys(files).filter(p => p.startsWith(`${folder}/`) && !p.slice(folder.length + 1).includes('/')).map(p => ({ name: p.slice(folder.length + 1), metadata: { size: files[p]!.byteLength } })), error: null }),
        download: async (path: string) => (files[path] ? { data: { arrayBuffer: async () => files[path]!.slice().buffer }, error: null } : { data: null, error: { message: 'not found' } }),
        remove: async (paths: string[]) => { paths.forEach(p => delete files[p]); return { data: [], error: null }; },
      };
    },
  };
  return { from, rpc, storage };
}
vi.mock('@/integrations/supabase/client.server', () => ({ supabaseAdmin: makeDb((...a: unknown[]) => fake.rpc(...a)) }));
vi.mock('@/lib/company-setup.server', () => ({
  companyInviter: () => (...a: unknown[]) => fake.invite(...a),
  createCompanyRecord: async (...a: unknown[]) => { fake.createCompany(...a); fake.tables['companies']!.push({ id: NEW, active: true }); return NEW; },
}));

import * as fns from '@/lib/onboarding.functions';

const A = '00000000-0000-4000-8000-00000000000a', B = '00000000-0000-4000-8000-00000000000b', NEW = '00000000-0000-4000-8000-0000000000ee';
const ADMIN = '00000000-0000-4000-8000-0000000000ad', OWNER = '00000000-0000-4000-8000-000000000001', MEMBER = '00000000-0000-4000-8000-000000000002';

// The user's own client: role rows as RLS would return them, plus the owner RPCs.
const userCtx = (userId: string, platform: boolean, membership: { company_id: string; role: string } | null, rpc = vi.fn().mockResolvedValue({ data: true, error: null })) => ({
  userId,
  supabase: {
    rpc,
    from: (table: string) => {
      if (table === 'platform_admins') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: platform ? { user_id: userId } : null, error: null }) }) }) };
      if (table === 'company_members') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: membership, error: null }) }) }) };
      return makeDb(rpc).from(table);
    },
  },
});
const admin = () => userCtx(ADMIN, true, null);
const owner = (rpc?: Parameters<typeof userCtx>[3]) => userCtx(OWNER, false, { company_id: A, role: 'ägare' }, rpc);
const member = () => userCtx(MEMBER, false, { company_id: A, role: 'användare' });
const ownerElsewhere = () => userCtx(MEMBER, false, { company_id: B, role: 'ägare' });

const draft = { team: [{ email: 'agare@firma.se', role: 'ägare' }, { email: 'kollega@firma.se', role: 'användare' }] };
beforeEach(() => {
  process.env['ONBOARDING_V2'] = '1';
  fake.rpc.mockReset().mockResolvedValue({ data: null, error: null });
  fake.invite.mockReset().mockResolvedValue(undefined);
  fake.createCompany.mockReset();
  fake.tables = {
    companies: [{ id: A, active: true, whatsapp_auto_reply: false }, { id: B, active: true, whatsapp_auto_reply: false }],
    company_channel_autoreply: [],
    company_onboarding: [
      { company_id: A, status: 'ready_for_customer', draft: structuredClone(draft), steps: {}, dismissed_at: null },
      { company_id: B, status: 'draft', draft: {}, steps: {}, dismissed_at: null },
    ],
    company_onboarding_admin: [{ company_id: A, internal_notes: 'hemligt' }],
    company_onboarding_files: [],
    whatsapp_requests: [],
    audit_log: [],
    moments: [],
  };
  fake.storage = {};
});
afterEach(() => { delete process.env['ONBOARDING_V2']; delete process.env['QUOTE_DELIVERY']; });

const adminCalls: [string, () => unknown][] = [
  ['adminStartOnboarding', () => ({ companyName: 'Ny firma', owner: { email: 'a@b.se' }, members: [] })],
  ['adminSaveOnboardingStep', () => ({ companyId: A, step: 'prices', values: { hourly_rate_ex_vat: 700, travel_fee: 400 } })],
  ['adminMarkOnboardingStep', () => ({ companyId: A, step: 'documents', status: 'prepared' })],
  ['adminSaveOnboardingAdmin', () => ({ companyId: A, values: { internal_notes: 'x' } })],
  ['adminPrepareOnboardingUpload', () => ({ companyId: A, kind: 'logo', fileName: 'l.png', type: 'image/png', size: 10 })],
  ['adminUploadOnboardingFile', () => ({ companyId: A, kind: 'logo', uploadId: '0190f000-0000-7000-8000-000000000000', fileName: 'l.png' })],
  ['adminRemoveOnboardingFile', () => ({ companyId: A, fileId: '00000000-0000-4000-8000-0000000000f1' })],
  ['adminRequestOnboardingWhatsApp', () => ({ companyId: A, phone: '+46701234567', displayName: 'Firma' })],
  ['adminSendToCustomer', () => ({ companyId: A })],
  ['adminApplyApprovedOnPhone', () => ({ companyId: A, note: 'Anna, 2 dec kl 10' })],
];
const call = (name: string, opts: { data?: unknown; context: unknown }) => (fns as unknown as Record<string, (o: unknown) => Promise<unknown>>)[name]!(opts);

describe('admin functions', () => {
  it.each(['customer', 'phone'] as const)('stages quote details and applies them only on %s approval', async mode => {
    process.env['QUOTE_DELIVERY'] = 'true';
    const profile = { org_nr: '556123-4567', phone: '0701234567', address: 'Testgatan 1', validity_days: 30, terms_text: 'Betalning 30 dagar' };
    await fns.adminSaveOnboardingStep({ data: { companyId: A, step: 'company', values: { signature: 'Hej', reply_to_email: 'offert@firma.se', quote_profile: profile } }, context: admin() } as never);
    expect(fake.tables['company_quote_settings'] ?? []).toEqual([]);
    if (mode === 'customer') await fns.approveOnboarding({ context: owner() } as never);
    else await fns.adminApplyApprovedOnPhone({ data: { companyId: A, note: 'Godkänt på telefon' }, context: admin() } as never);
    expect(fake.tables['company_quote_settings']).toEqual([{ company_id: A, ...profile }]);
  });

  it('leaves the live quote profile unchanged when quote delivery is off', async () => {
    process.env['QUOTE_DELIVERY'] = 'false';
    const profile = { org_nr: null, phone: null, address: null, validity_days: 30, terms_text: null };
    await fns.adminSaveOnboardingStep({ data: { companyId: A, step: 'company', values: { signature: '', reply_to_email: '', quote_profile: profile } }, context: admin() } as never);
    await fns.approveOnboarding({ context: owner() } as never);
    expect(fake.tables['company_quote_settings'] ?? []).toEqual([]);
  });

  it.each(adminCalls)('%s refuses company owners and members', async (name, data) => {
    const before = JSON.stringify(fake.tables);
    for (const context of [owner(), member()]) await expect(call(name, { data: data(), context })).rejects.toThrow('Du saknar behörighet.');
    expect(JSON.stringify(fake.tables)).toBe(before);
    expect(fake.rpc).not.toHaveBeenCalled();
    expect(fake.invite).not.toHaveBeenCalled();
  });

  it('start creates the company without seeding default moments or sending invitations', async () => {
    await fns.adminStartOnboarding({ data: { companyName: 'Ny firma', owner: { email: 'Agare@Ny.se' }, members: [{ email: 'k@ny.se', role: 'användare' }] }, context: admin() } as never);
    expect(fake.createCompany).toHaveBeenCalledWith(expect.anything(), ADMIN, 'Ny firma', 'agare@ny.se', expect.any(Function), { seedMoments: false });
    expect(fake.tables['company_onboarding']!.find(r => r['company_id'] === NEW)).toMatchObject({ status: 'draft', prepared_by: ADMIN, draft: { team: [{ email: 'agare@ny.se', role: 'ägare' }, { email: 'k@ny.se', role: 'användare' }] } });
    expect(fake.tables['company_onboarding_admin']!.some(r => r['company_id'] === NEW)).toBe(true);
    expect(fake.invite).not.toHaveBeenCalled();
  });

  it('marks steps as prepared or skipped without downgrading already prepared steps', async () => {
    await fns.adminMarkOnboardingStep({ data: { companyId: B, step: 'documents', status: 'skipped' }, context: admin() } as never);
    const row = fake.tables['company_onboarding']!.find(r => r['company_id'] === B)!;
    expect(row['steps']).toMatchObject({ documents: { status: 'skipped', updated_by: ADMIN } });
    await fns.adminMarkOnboardingStep({ data: { companyId: B, step: 'documents', status: 'prepared' }, context: admin() } as never);
    expect(row['steps']).toMatchObject({ documents: { status: 'prepared', updated_by: ADMIN } });
    await fns.adminMarkOnboardingStep({ data: { companyId: B, step: 'documents', status: 'skipped' }, context: admin() } as never);
    expect(row['steps']).toMatchObject({ documents: { status: 'prepared', updated_by: ADMIN } });
  });

  it('saves a validated step as prepared and refuses invalid values', async () => {
    await fns.adminSaveOnboardingStep({ data: { companyId: B, step: 'prices', values: { hourly_rate_ex_vat: 700, travel_fee: 400 } }, context: admin() } as never);
    const row = fake.tables['company_onboarding']!.find(r => r['company_id'] === B)!;
    expect(row['draft']).toEqual({ prices: { hourly_rate_ex_vat: 700, travel_fee: 400 } });
    expect(row['steps']).toMatchObject({ prices: { status: 'prepared', updated_by: ADMIN } });
    await expect(fns.adminSaveOnboardingStep({ data: { companyId: B, step: 'prices', values: { hourly_rate_ex_vat: -1, travel_fee: 0 } }, context: admin() } as never)).rejects.toThrow('Kontrollera');
    await expect(fns.adminSaveOnboardingStep({ data: { companyId: B, step: 'whatsapp_auto_reply', values: true }, context: admin() } as never)).rejects.toThrow('Okänt steg');
  });

  it('cannot change anything after applied', async () => {
    fake.tables['company_onboarding']![0]!['status'] = 'applied';
    const before = JSON.stringify(fake.tables['company_onboarding']);
    const open = ['adminStartOnboarding', 'adminSaveOnboardingAdmin', 'adminRequestOnboardingWhatsApp', 'adminApplyApprovedOnPhone'];
    for (const [name, data] of adminCalls.filter(([n]) => !open.includes(n))) {
      await expect(call(name, { data: data(), context: admin() })).rejects.toThrow('redan tillämpad');
    }
    await expect(call('adminApplyApprovedOnPhone', { data: { companyId: A, note: 'Anna' }, context: admin() })).rejects.toThrow('kan inte godkännas');
    expect(JSON.stringify(fake.tables['company_onboarding'])).toBe(before);
    expect(fake.rpc).not.toHaveBeenCalled();
  });

  it('send to customer hands the setup over, invites only owners, and later approval invites only the rest', async () => {
    const res = await fns.adminSendToCustomer({ data: { companyId: A }, context: admin() } as never) as { ok: boolean; sent: string[] };
    expect(res).toEqual({ ok: true, sent: ['agare@firma.se'] });
    expect(fake.tables['company_onboarding']![0]).toMatchObject({ status: 'ready_for_customer', finish_mode: 'customer_approves' });
    expect(fake.invite.mock.calls.map(c => [c[0], c[1], c[2]])).toEqual([[A, 'agare@firma.se', 'ägare']]);
    expect((fake.tables['company_onboarding']![0]!['steps'] as Row)['_invitations']).toMatchObject({ sent: ['agare@firma.se'] });
    // Calling approve later skips the already-invited owner and invites only the remaining team member.
    await fns.approveOnboarding({ context: owner() } as never);
    expect(fake.invite.mock.calls.map(c => [c[0], c[1], c[2]])).toEqual([[A, 'agare@firma.se', 'ägare'], [A, 'kollega@firma.se', 'användare']]);
  });

  it('saves and applies staged AI auto-reply settings on approval without touching live settings before approval', async () => {
    const aiValues = {
      send_documents: true,
      whatsapp: { mode: 'deadline', wait_minutes: 90, quiet_from: 1260, quiet_to: 420 },
      email: { mode: 'always', wait_minutes: null, quiet_from: null, quiet_to: null },
    };
    await fns.adminSaveOnboardingStep({ data: { companyId: A, step: 'ai', values: aiValues }, context: admin() } as never);
    expect(fake.tables['company_channel_autoreply']).toEqual([]);
    expect(fake.tables['companies']![0]!['whatsapp_auto_reply']).toBe(false);
    await expect(fns.adminSaveOnboardingStep({ data: { companyId: A, step: 'ai', values: { send_documents: true, whatsapp: { mode: 'deadline', wait_minutes: 2000 } } }, context: admin() } as never)).rejects.toThrow('Kontrollera');
    await fns.approveOnboarding({ context: owner() } as never);
    expect(fake.tables['company_channel_autoreply']).toEqual([
      { company_id: A, channel: 'whatsapp', mode: 'deadline', lead_minutes: null, wait_minutes: 90, quiet_from: 1260, quiet_to: 420, updated_by: OWNER },
      { company_id: A, channel: 'email', mode: 'always', lead_minutes: null, wait_minutes: null, quiet_from: null, quiet_to: null, updated_by: OWNER },
    ]);
    expect(fake.tables['companies']![0]!['whatsapp_auto_reply']).toBe(true);
  });

  it('approved on phone needs a note and applies with that mode', async () => {
    await expect(fns.adminApplyApprovedOnPhone({ data: { companyId: A, note: '  ' }, context: admin() } as never)).rejects.toThrow();
    expect(fake.rpc).not.toHaveBeenCalled();
    await fns.adminApplyApprovedOnPhone({ data: { companyId: A, note: 'Anna, 2 dec kl 10' }, context: admin() } as never);
    expect(fake.rpc).toHaveBeenCalledWith('estim_apply_onboarding', { company: A, approver: ADMIN, mode: 'approved_on_phone', note: 'Anna, 2 dec kl 10' });
    expect(fake.invite).toHaveBeenCalledTimes(2);
  });

  it('refuses a file over the existing limits before preparing an upload', async () => {
    await expect(fns.adminPrepareOnboardingUpload({ data: { companyId: A, kind: 'document', fileName: 'f.pdf', type: 'application/pdf', size: 11 * 1024 * 1024, docType: 'fskatt' }, context: admin() } as never)).rejects.toThrow('10 MB');
    await expect(fns.adminPrepareOnboardingUpload({ data: { companyId: A, kind: 'logo', fileName: 'l.gif', type: 'image/gif', size: 10 }, context: admin() } as never)).rejects.toThrow('PNG');
  });
});

describe('customer functions', () => {
  it('get returns the own staged setup without admin data or invitation bookkeeping', async () => {
    fake.tables['company_onboarding']![0]!['steps'] = { prices: { status: 'prepared' }, _invitations: { sent: ['x'] } };
    const result = await fns.getOnboarding({ context: owner() } as never) as unknown as Record<string, unknown>;
    expect(result).toMatchObject({ status: 'ready_for_customer', draft, steps: { prices: { status: 'prepared' } }, dismissed: false });
    expect(JSON.stringify(result)).not.toContain('hemligt');
    expect(JSON.stringify(result)).not.toContain('_invitations');
  });

  it('refuses members for every customer function', async () => {
    for (const name of ['getOnboarding', 'saveOnboardingStep', 'dismissOnboarding', 'resumeOnboarding', 'approveOnboarding', 'prepareOnboardingUpload', 'uploadOnboardingFile', 'removeOnboardingFile']) {
      await expect(call(name, { data: name === 'removeOnboardingFile' ? { fileId: '00000000-0000-4000-8000-0000000000f1' } : name === 'prepareOnboardingUpload' ? { kind: 'document', fileName: 'd.pdf', type: 'application/pdf', size: 10, docType: 'fskatt' } : name === 'uploadOnboardingFile' ? { kind: 'document', uploadId: '0190f000-0000-7000-8000-000000000000', fileName: 'd.pdf', docType: 'fskatt' } : { step: 'ai', values: { send_documents: true } }, context: member() })).rejects.toThrow('Bara ägaren');
    }
    expect(fake.rpc).not.toHaveBeenCalled();
  });

  it('lets the owner upload and remove files on their own open onboarding and refuses draft/other company', async () => {
    const p = await fns.prepareOnboardingUpload({ data: { kind: 'document', fileName: 'fskatt.pdf', type: 'application/pdf', size: 10, docType: 'fskatt' }, context: owner() } as never) as { uploadId: string; path: string; bucket: string };
    expect(p.bucket).toBe('company-documents');
    expect(p.path.startsWith(`${A}/onboarding/`)).toBe(true);
    fake.storage['company-documents'] = { [p.path]: PDF };
    await fns.uploadOnboardingFile({ data: { kind: 'document', uploadId: p.uploadId, fileName: 'fskatt.pdf', docType: 'fskatt' }, context: owner() } as never);
    const saved = fake.tables['company_onboarding_files']![0]!;
    const fileId = '00000000-0000-4000-8000-0000000000f9';
    saved['id'] = fileId;
    await expect(fns.removeOnboardingFile({ data: { fileId }, context: ownerElsewhere() } as never)).rejects.toThrow('inte öppen');
    await fns.removeOnboardingFile({ data: { fileId }, context: owner() } as never);
    expect(saved['status']).toBe('removed');
    expect(fake.storage['company-documents']![p.path]).toBeUndefined();
    // Draft onboarding cannot be uploaded to by owner.
    await expect(fns.prepareOnboardingUpload({ data: { kind: 'logo', fileName: 'l.png', type: 'image/png', size: 10 }, context: ownerElsewhere() } as never)).rejects.toThrow('inte öppen');
  });

  it('an owner of another company only reaches their own company', async () => {
    await fns.approveOnboarding({ context: ownerElsewhere() } as never).catch(() => undefined);
    expect(fake.rpc).not.toHaveBeenCalledWith('estim_apply_onboarding', expect.objectContaining({ company: A }));
    const own = await fns.getOnboarding({ context: ownerElsewhere() } as never) as unknown as Record<string, unknown>;
    expect(own['draft']).toEqual({});
  });

  it('save step goes through the owner database function with validated values', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: {}, error: null });
    await fns.saveOnboardingStep({ data: { step: 'ai', values: { send_documents: true } }, context: owner(rpc) } as never);
    expect(rpc).toHaveBeenCalledWith('estim_update_onboarding_step', { step: 'ai', values: { send_documents: true } });
    await expect(fns.saveOnboardingStep({ data: { step: 'ai', values: { send_documents: 'yes' } }, context: owner(rpc) } as never)).rejects.toThrow('Kontrollera');
  });

  it('approve applies the own company as customer approval, only once handed over', async () => {
    await fns.approveOnboarding({ context: owner() } as never);
    expect(fake.rpc).toHaveBeenCalledWith('estim_apply_onboarding', { company: A, approver: OWNER, mode: 'customer_approves', note: null });
    fake.rpc.mockClear();
    fake.tables['company_onboarding']![0]!['status'] = 'draft';
    await expect(fns.approveOnboarding({ context: owner() } as never)).rejects.toThrow('kan inte godkännas');
    expect(fake.rpc).not.toHaveBeenCalled();
  });

  it('dismiss and resume', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: {}, error: null });
    await fns.dismissOnboarding({ context: owner(rpc) } as never);
    expect(rpc).toHaveBeenCalledWith('estim_dismiss_onboarding');
    fake.tables['company_onboarding']![0]!['dismissed_at'] = '2026-12-02T10:00:00Z';
    await fns.resumeOnboarding({ context: owner() } as never);
    expect(fake.tables['company_onboarding']![0]!['dismissed_at']).toBeNull();
  });
});

describe('flag off', () => {
  it('makes every function unavailable and exposes only false', async () => {
    delete process.env['ONBOARDING_V2'];
    expect(await fns.getOnboardingFlag({} as never)).toEqual({ enabled: false, quoteProfileEnabled: false });
    for (const [name, data] of adminCalls) await expect(call(name, { data: data(), context: admin() })).rejects.toThrow('inte aktiverad');
    for (const name of ['getOnboarding', 'saveOnboardingStep', 'dismissOnboarding', 'resumeOnboarding', 'approveOnboarding']) {
      await expect(call(name, { data: { step: 'ai', values: { send_documents: true } }, context: owner() })).rejects.toThrow('inte aktiverad');
    }
    expect(fake.rpc).not.toHaveBeenCalled();
    expect(fake.tables['companies']!.every(c => c['whatsapp_auto_reply'] === false)).toBe(true);
  });
});

// ---------- Fixes for points 1-6 ----------
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);

describe('1. apply only after approval', () => {
  it('refuses draft status on both paths', async () => {
    fake.tables['company_onboarding']![0]!['status'] = 'draft';
    await expect(fns.approveOnboarding({ context: owner() } as never)).rejects.toThrow('kan inte godkännas');
    await expect(fns.adminApplyApprovedOnPhone({ data: { companyId: A, note: 'Anna' }, context: admin() } as never)).rejects.toThrow('kan inte godkännas');
    expect(fake.rpc).not.toHaveBeenCalled();
  });
  it('refuses an employee', async () => {
    await expect(fns.approveOnboarding({ context: member() } as never)).rejects.toThrow('Bara ägaren');
    expect(fake.rpc).not.toHaveBeenCalled();
  });
  it("refuses another company's owner for this company", async () => {
    await expect(fns.approveOnboarding({ context: ownerElsewhere() } as never)).rejects.toThrow('kan inte godkännas'); // B is draft
    expect(fake.rpc).not.toHaveBeenCalled();
  });
  it('refuses a second apply on both paths', async () => {
    await fns.approveOnboarding({ context: owner() } as never);
    fake.tables['company_onboarding']![0]!['status'] = 'applied';
    await expect(fns.approveOnboarding({ context: owner() } as never)).rejects.toThrow('kan inte godkännas');
    await expect(fns.adminApplyApprovedOnPhone({ data: { companyId: A, note: 'Anna' }, context: admin() } as never)).rejects.toThrow('kan inte godkännas');
    expect(fake.rpc).toHaveBeenCalledTimes(1);
  });
  it('phone approval is for platform admins only, with a note', async () => {
    await expect(fns.adminApplyApprovedOnPhone({ data: { companyId: A, note: 'Anna' }, context: owner() } as never)).rejects.toThrow('Du saknar behörighet');
    await expect(fns.adminApplyApprovedOnPhone({ data: { companyId: A, note: ' ' }, context: admin() } as never)).rejects.toThrow();
    expect(fake.rpc).not.toHaveBeenCalled();
  });
});

describe('2. no duplicate moments', () => {
  const m = (name: string) => ({ name, unit: 'st', hours_per_unit: 0.5, material_per_unit_ex_vat: 100 });
  it('applying adds only moments not already in the catalog or repeated in the draft', async () => {
    fake.tables['moments'] = [{ company_id: A, name: 'Uttag' }, { company_id: B, name: 'Dimmer' }];
    const row = fake.tables['company_onboarding']![0]!;
    row['draft'] = { ...(row['draft'] as Row), moments: [m('uttag'), m('Uttag '), m('Dimmer')] };
    let applied: unknown = null;
    fake.rpc.mockImplementation(async () => { applied = (fake.tables['company_onboarding']![0]!['draft'] as Row)['moments']; return { data: null, error: null }; });
    await fns.approveOnboarding({ context: owner() } as never);
    expect(applied).toEqual([m('Dimmer')]);
  });
  it('saving the moments step never stores duplicates (admin and owner)', async () => {
    fake.tables['moments'] = [{ company_id: B, name: 'Uttag' }];
    await fns.adminSaveOnboardingStep({ data: { companyId: B, step: 'moments', values: [m('uttag'), m('Dimmer'), m(' dimmer')] }, context: admin() } as never);
    expect((fake.tables['company_onboarding']![1]!['draft'] as Row)['moments']).toEqual([m('Dimmer')]);
    fake.tables['moments'] = [{ company_id: A, name: 'Uttag' }];
    const rpc = vi.fn().mockResolvedValue({ data: {}, error: null });
    await fns.saveOnboardingStep({ data: { step: 'moments', values: [m('Uttag '), m('Dimmer')] }, context: owner(rpc) } as never);
    expect(rpc).toHaveBeenCalledWith('estim_update_onboarding_step', { step: 'moments', values: [m('Dimmer')] });
  });
});

describe('3. uploads', () => {
  const prepare = (kind: string, fileName: string, type: string, extra: Row = {}) =>
    fns.adminPrepareOnboardingUpload({ data: { companyId: A, kind, fileName, type, size: 100, ...extra }, context: admin() } as never) as Promise<{ uploadId: string; path: string; bucket: string; expiresAt: string }>;
  const confirm = (data: Row) => fns.adminUploadOnboardingFile({ data: { companyId: A, ...data }, context: admin() } as never);

  it('the server picks bucket and path; a valid file is registered', async () => {
    const p = await prepare('logo', '../Min logga.png', 'image/png');
    expect(p.bucket).toBe('company-logos');
    expect(p.path).toBe(`${A}/onboarding/${p.uploadId}-_Min_logga.png`);
    expect(p.path.startsWith(`${A}/onboarding/${p.uploadId}-`)).toBe(true);
    expect(p.path.slice(A.length + 12)).not.toContain('/');
    expect(Date.parse(p.expiresAt) - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000);
    expect((await prepare('document', 'f.pdf', 'application/pdf', { docType: 'fskatt' })).bucket).toBe('company-documents');
    expect((await prepare('price_file', 'p.pdf', 'application/pdf')).bucket).toBe('price-files');
    fake.storage['company-logos']![p.path] = PNG;
    await confirm({ kind: 'logo', uploadId: p.uploadId, fileName: '../Min logga.png' });
    expect(fake.tables['company_onboarding_files']).toEqual([expect.objectContaining({ storage_path: p.path, kind: 'logo', status: 'staged' })]);
  });

  it('refuses a file in the wrong bucket or path, and a client-chosen path', async () => {
    const p = await prepare('logo', 'l.png', 'image/png');
    fake.storage['company-documents'] = { [p.path]: PNG }; // wrong bucket
    await expect(confirm({ kind: 'logo', uploadId: p.uploadId, fileName: 'l.png' })).rejects.toThrow('hittades inte');
    fake.storage['company-logos'] = { [`${B}/onboarding/${p.uploadId}-l.png`]: PNG }; // other company's folder
    await expect(confirm({ kind: 'logo', uploadId: p.uploadId, fileName: 'l.png' })).rejects.toThrow('hittades inte');
    await expect(confirm({ kind: 'logo', uploadId: '../../x', fileName: 'l.png' })).rejects.toThrow('Ogiltig');
    await expect(confirm({ kind: 'logo', uploadId: p.uploadId, fileName: 'l.png', path: p.path })).rejects.toThrow();
    expect(fake.tables['company_onboarding_files']).toEqual([]);
  });

  it('refuses and deletes an oversized file', async () => {
    const p = await prepare('document', 'f.pdf', 'application/pdf', { docType: 'fskatt' });
    const big = new Uint8Array(10 * 1024 * 1024 + 1); big.set(PDF);
    fake.storage['company-documents']![p.path] = big;
    await expect(confirm({ kind: 'document', uploadId: p.uploadId, fileName: 'f.pdf', docType: 'fskatt' })).rejects.toThrow('10 MB');
    expect(fake.storage['company-documents']![p.path]).toBeUndefined();
    expect(fake.tables['company_onboarding_files']).toEqual([]);
  });

  it('refuses and deletes a file whose real type is wrong, or a confirmation after 10 minutes', async () => {
    const p = await prepare('logo', 'l.png', 'image/png');
    fake.storage['company-logos']![p.path] = PDF;
    await expect(confirm({ kind: 'logo', uploadId: p.uploadId, fileName: 'l.png' })).rejects.toThrow('Filtypen');
    expect(fake.storage['company-logos']![p.path]).toBeUndefined();
    const { newUploadId, onboardingPath } = await import('@/lib/onboarding');
    const old = newUploadId(Date.now() - 11 * 60 * 1000);
    fake.storage['company-logos']![onboardingPath(A, old, 'l.png')] = PNG;
    await expect(confirm({ kind: 'logo', uploadId: old, fileName: 'l.png' })).rejects.toThrow('gått ut');
    expect(fake.storage['company-logos']![onboardingPath(A, old, 'l.png')]).toBeUndefined();
  });

  it('removes a staged file, deletes its storage object, audits, and refuses another company file', async () => {
    const F1 = '00000000-0000-4000-8000-0000000000f1', F2 = '00000000-0000-4000-8000-0000000000f2';
    const pathA = `${A}/onboarding/p1-faktura.pdf`, pathB = `${B}/onboarding/p2-other.pdf`;
    fake.tables['company_onboarding_files'] = [
      { id: F1, company_id: A, kind: 'price_file', storage_path: pathA, file_name: 'faktura.pdf', status: 'staged' },
      { id: F2, company_id: B, kind: 'price_file', storage_path: pathB, file_name: 'other.pdf', status: 'staged' },
    ];
    fake.storage['price-files'] = { [pathA]: PDF, [pathB]: PDF };
    await expect(fns.adminRemoveOnboardingFile({ data: { companyId: A, fileId: F2 }, context: admin() } as never)).rejects.toThrow('hittades inte');
    await fns.adminRemoveOnboardingFile({ data: { companyId: A, fileId: F1 }, context: admin() } as never);
    expect(fake.tables['company_onboarding_files']![0]!['status']).toBe('removed');
    expect(fake.storage['price-files']![pathA]).toBeUndefined();
    expect(fake.storage['price-files']![pathB]).toBeDefined();
    expect(fake.tables['audit_log']!.some(e => e['event'] === 'Onboarding fil borttagen')).toBe(true);
    await expect(fns.adminRemoveOnboardingFile({ data: { companyId: A, fileId: F1 }, context: admin() } as never)).rejects.toThrow('hittades inte');
  });

  it('cleanup removes unregistered uploads on step save and wizard open/close, keeping registered ones', async () => {
    fake.tables['company_onboarding']![0]!['status'] = 'in_progress';
    const keep = `${A}/onboarding/keep.png`, stray = `${A}/onboarding/stray.pdf`, other = `${B}/onboarding/x.pdf`;
    fake.tables['company_onboarding_files'] = [{ company_id: A, storage_path: keep }];
    fake.storage = { 'company-logos': { [keep]: PNG }, 'company-documents': { [stray]: PDF, [other]: PDF } };
    await fns.adminSaveOnboardingStep({ data: { companyId: A, step: 'ai', values: { send_documents: true } }, context: admin() } as never);
    expect(Object.keys(fake.storage['company-documents']!)).toEqual([other]);
    expect(Object.keys(fake.storage['company-logos']!)).toEqual([keep]);
    fake.storage['price-files'] = { [`${A}/onboarding/later.pdf`]: PDF };
    await fns.adminCleanupOnboardingUploads({ data: { companyId: A }, context: admin() } as never);
    expect(fake.storage['price-files']).toEqual({});
    await expect(fns.adminCleanupOnboardingUploads({ data: { companyId: A }, context: owner() } as never)).rejects.toThrow('Du saknar behörighet');
  });
});

describe('4. WhatsApp request', () => {
  const req = (phone: string, displayName: string, context = admin()) => fns.adminRequestOnboardingWhatsApp({ data: { companyId: A, phone, displayName }, context } as never);
  it('is platform admins only', async () => {
    await expect(req('+46701234567', 'Firma', owner())).rejects.toThrow('Du saknar behörighet');
    expect(fake.tables['whatsapp_requests']).toEqual([]);
  });
  it('validates E.164 and a 1-60 character display name', async () => {
    for (const phone of ['0701234567', '+0701234567', '+4670', '+46 70 123 45 67']) await expect(req(phone, 'Firma')).rejects.toThrow();
    for (const name of ['', '   ', 'x'.repeat(61)]) await expect(req('+46701234567', name)).rejects.toThrow();
    expect(fake.tables['whatsapp_requests']).toEqual([]);
  });
  it('allows at most one open request per company', async () => {
    await req('+46701234567', 'Firma');
    await expect(req('+46701234568', 'Firma 2')).rejects.toThrow('redan en öppen');
    fake.tables['whatsapp_requests']![0]!['status'] = 'in_progress';
    await expect(req('+46701234568', 'Firma 2')).rejects.toThrow('redan en öppen');
    fake.tables['whatsapp_requests']![0]!['status'] = 'connected';
    await req('+46701234568', 'Firma 2');
    expect(fake.tables['whatsapp_requests']).toHaveLength(2);
  });
  it('audits company, admin and a masked number', async () => {
    await req('+46701234567', 'Firma');
    const event = fake.tables['audit_log']!.find(e => e['event'] === 'WhatsApp begärd')!;
    expect(event).toMatchObject({ company_id: A, user_id: ADMIN, after: { company_id: A, admin_user_id: ADMIN } });
    expect(JSON.stringify(event)).not.toContain('701234567');
  });
});

describe('5. admin notes stay editable after applying', () => {
  it('updates admin fields after applied while the draft stays locked', async () => {
    fake.tables['company_onboarding']![0]!['status'] = 'applied';
    const values = { internal_notes: 'ring tisdag', contact_name: 'Anna', contact_phone: '+46701234567', preferred_method: 'phone', follow_up_at: '2026-12-10' };
    await fns.adminSaveOnboardingAdmin({ data: { companyId: A, values }, context: admin() } as never);
    expect(fake.tables['company_onboarding_admin']![0]).toMatchObject(values);
    await expect(fns.adminSaveOnboardingStep({ data: { companyId: A, step: 'ai', values: { send_documents: true } }, context: admin() } as never)).rejects.toThrow('redan tillämpad');
  });
});

describe('6. invitations after phone approval', () => {
  it('go through the shared inviter and a retry never sends twice', async () => {
    fake.invite.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('mail down'));
    await expect(fns.adminApplyApprovedOnPhone({ data: { companyId: A, note: 'Anna' }, context: admin() } as never)).rejects.toThrow('mail down');
    expect((fake.tables['company_onboarding']![0]!['steps'] as Row)['_invitations']).toMatchObject({ sent: ['agare@firma.se'] });
    // The database function marks it applied; the retry path only resends what is missing.
    fake.tables['company_onboarding']![0]!['status'] = 'applied';
    await fns.adminResendOnboardingInvitations({ data: { companyId: A }, context: admin() } as never);
    await fns.adminResendOnboardingInvitations({ data: { companyId: A }, context: admin() } as never);
    await expect(fns.adminResendOnboardingInvitations({ data: { companyId: A }, context: owner() } as never)).rejects.toThrow('Du saknar behörighet');
    // agare once, kollega failed once then succeeded once; nothing is sent after it is recorded.
    expect(fake.invite.mock.calls.map(c => c[1])).toEqual(['agare@firma.se', 'kollega@firma.se', 'kollega@firma.se']);
    expect((fake.tables['company_onboarding']![0]!['steps'] as Row)['_invitations']).toMatchObject({ sent: ['agare@firma.se', 'kollega@firma.se'] });
  });
});

describe('7. team invitations on customer approval', () => {
  it('approving sends one invitation per person through the shared inviter, after applying', async () => {
    const order: string[] = [];
    fake.rpc.mockImplementation(async (name: string) => { order.push(name); return { data: null, error: null }; });
    fake.invite.mockImplementation(async () => { order.push('invite'); });
    const result = await fns.approveOnboarding({ context: owner() } as never);
    expect(order).toEqual(['estim_apply_onboarding', 'invite', 'invite']);
    expect(fake.invite.mock.calls.map(c => [c[0], c[1], c[2]])).toEqual([[A, 'agare@firma.se', 'ägare'], [A, 'kollega@firma.se', 'användare']]);
    expect(result).toEqual({ sent: ['agare@firma.se', 'kollega@firma.se'], failed: [] });
  });

  it('a failed invitation can be retried and the successful ones are not sent again', async () => {
    fake.invite.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('mail down'));
    const first = await fns.approveOnboarding({ context: owner() } as never);
    expect(first).toEqual({ sent: ['agare@firma.se'], failed: [{ email: 'kollega@firma.se', error: 'mail down' }] });
    fake.tables['company_onboarding']![0]!['status'] = 'applied';
    const view = await fns.getOnboarding({ context: owner() } as never) as unknown as { invitations: unknown };
    expect(view.invitations).toEqual(first);
    const retry = await fns.resendOnboardingInvitations({ context: owner() } as never);
    expect(retry).toEqual({ sent: ['agare@firma.se', 'kollega@firma.se'], failed: [] });
    await fns.resendOnboardingInvitations({ context: owner() } as never);
    expect(fake.invite.mock.calls.map(c => c[1])).toEqual(['agare@firma.se', 'kollega@firma.se', 'kollega@firma.se']);
  });

  it('an employee cannot trigger invitations, and another owner only reaches their own company', async () => {
    fake.tables['company_onboarding']![0]!['status'] = 'applied';
    await expect(fns.approveOnboarding({ context: member() } as never)).rejects.toThrow('Bara ägaren');
    await expect(fns.resendOnboardingInvitations({ context: member() } as never)).rejects.toThrow('Bara ägaren');
    await expect(fns.resendOnboardingInvitations({ context: ownerElsewhere() } as never)).rejects.toThrow();
    expect(fake.invite).not.toHaveBeenCalled();
  });
});

describe('8. staged price files after applying', () => {
  const PATH = `${A}/onboarding/0190f000-0000-7000-8000-000000000000-faktura.pdf`;
  const FILE = '00000000-0000-4000-8000-0000000000f1';
  beforeEach(() => {
    fake.tables['company_onboarding_files'] = [{ id: FILE, company_id: A, kind: 'price_file', file_name: 'faktura.pdf', storage_path: PATH, status: 'staged' }];
  });

  it('are listed for the company only once the onboarding is applied', async () => {
    expect(await fns.listOnboardingPriceFiles({ context: member() } as never)).toEqual([]);
    fake.tables['company_onboarding']![0]!['status'] = 'applied';
    expect(await fns.listOnboardingPriceFiles({ context: member() } as never)).toEqual([{ id: FILE, file_name: 'faktura.pdf', path: PATH }]);
  });

  it('another company cannot see or mark them', async () => {
    fake.tables['company_onboarding']![0]!['status'] = 'applied';
    fake.tables['company_onboarding']![1]!['status'] = 'applied';
    expect(await fns.listOnboardingPriceFiles({ context: ownerElsewhere() } as never)).toEqual([]);
    expect(await fns.markOnboardingPriceFilesHandled({ data: { ids: [FILE] }, context: ownerElsewhere() } as never)).toEqual({ handled: 0 });
    expect(fake.tables['company_onboarding_files']![0]!['status']).toBe('staged');
  });

  it('saving marks the file handled, so it is no longer listed', async () => {
    fake.tables['company_onboarding']![0]!['status'] = 'applied';
    expect(await fns.markOnboardingPriceFilesHandled({ data: { ids: [FILE] }, context: member() } as never)).toEqual({ handled: 1 });
    expect(fake.tables['company_onboarding_files']![0]!['status']).toBe('applied');
    expect(await fns.listOnboardingPriceFiles({ context: member() } as never)).toEqual([]);
  });

  it('members can remove a staged price file of their own company and other companies cannot', async () => {
    fake.tables['company_onboarding']![0]!['status'] = 'applied';
    fake.tables['company_onboarding']![1]!['status'] = 'applied';
    fake.storage['price-files'] = { [PATH]: PDF };
    await expect(fns.removeOnboardingPriceFile({ data: { fileId: FILE }, context: ownerElsewhere() } as never)).rejects.toThrow('hittades inte');
    expect(await fns.removeOnboardingPriceFile({ data: { fileId: FILE }, context: member() } as never)).toEqual({ ok: true });
    expect(fake.tables['company_onboarding_files']![0]!['status']).toBe('removed');
    expect(fake.storage['price-files']![PATH]).toBeUndefined();
    expect(await fns.listOnboardingPriceFiles({ context: member() } as never)).toEqual([]);
  });

  it('returns nothing while the flag is off', async () => {
    delete process.env['ONBOARDING_V2'];
    fake.tables['company_onboarding']![0]!['status'] = 'applied';
    expect(await fns.listOnboardingPriceFiles({ context: member() } as never)).toEqual([]);
  });
});

describe('9. invitee names (INVITEE_NAMES)', () => {
  it('keeps a typed name with each person from the start form, leaving out blank ones', async () => {
    await fns.adminStartOnboarding({ data: { companyName: 'Ny firma', owner: { email: 'Ny@Firma.se', name: '  Nils  Nilsson ' }, members: [{ email: 'a@firma.se', role: 'användare', name: '   ' }, { email: 'b@firma.se', role: 'ägare', name: 'Bea' }] }, context: admin() } as never);
    const row = fake.tables['company_onboarding']!.find(r => r['company_id'] === NEW)!;
    expect((row['draft'] as Row)['team']).toEqual([
      { email: 'ny@firma.se', role: 'ägare', name: 'Nils Nilsson' },
      { email: 'a@firma.se', role: 'användare' },
      { email: 'b@firma.se', role: 'ägare', name: 'Bea' },
    ]);
  });

  it('accepts a name in the team step (and drafts without one), and refuses one over 100 characters', async () => {
    await fns.adminSaveOnboardingStep({ data: { companyId: A, step: 'team', values: [{ email: 'agare@firma.se', role: 'ägare', name: 'Anna' }, { email: 'kollega@firma.se', role: 'användare' }] }, context: admin() } as never);
    expect((fake.tables['company_onboarding']![0]!['draft'] as Row)['team']).toEqual([{ email: 'agare@firma.se', role: 'ägare', name: 'Anna' }, { email: 'kollega@firma.se', role: 'användare' }]);
    await expect(fns.adminSaveOnboardingStep({ data: { companyId: A, step: 'team', values: [{ email: 'agare@firma.se', role: 'ägare', name: 'x'.repeat(101) }] }, context: admin() } as never)).rejects.toThrow();
  });

  it('hands each name to the inviter on approval; a person without one gets none', async () => {
    fake.tables['company_onboarding']![0]!['draft'] = { team: [{ email: 'agare@firma.se', role: 'ägare', name: 'Anna Ägare' }, { email: 'kollega@firma.se', role: 'användare' }] };
    await fns.approveOnboarding({ context: owner() } as never);
    expect(fake.invite.mock.calls.map(c => [c[1], c[5]])).toEqual([['agare@firma.se', 'Anna Ägare'], ['kollega@firma.se', null]]);
  });
});

describe("10. the owner's name is required with INVITEE_NAMES on", () => {
  beforeEach(() => { process.env['INVITEE_NAMES'] = 'true'; });
  afterEach(() => { delete process.env['INVITEE_NAMES']; });

  it('refuses to start without it and creates no company', async () => {
    await expect(fns.adminStartOnboarding({ data: { companyName: 'Ny firma', owner: { email: 'ny@firma.se', name: '  ' }, members: [] }, context: admin() } as never)).rejects.toThrow('Ange ägarens namn.');
    expect(fake.createCompany).not.toHaveBeenCalled();
    await fns.adminStartOnboarding({ data: { companyName: 'Ny firma', owner: { email: 'ny@firma.se', name: 'Nils' }, members: [] }, context: admin() } as never);
    expect(fake.createCompany).toHaveBeenCalledTimes(1);
  });

  it("refuses an admin team step whose owner has no name, and leaves the draft as it was", async () => {
    const before = JSON.stringify(fake.tables['company_onboarding']![0]!['draft']);
    await expect(fns.adminSaveOnboardingStep({ data: { companyId: A, step: 'team', values: [{ email: 'agare@firma.se', role: 'ägare' }, { email: 'kollega@firma.se', role: 'användare', name: 'Kalle' }] }, context: admin() } as never)).rejects.toThrow('Ange ägarens namn.');
    expect(JSON.stringify(fake.tables['company_onboarding']![0]!['draft'])).toBe(before);
    await fns.adminSaveOnboardingStep({ data: { companyId: A, step: 'team', values: [{ email: 'agare@firma.se', role: 'ägare', name: 'Anna' }] }, context: admin() } as never);
  });
});
