import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DAY_MS } from '@/lib/retention-rules';
import { runAccounts, runCompanies, runMailboxRetries, runRetention, removeCompanyFiles, deleteDeactivatedCompany, type RetentionDeps } from '@/lib/retention.server';

// The daily run against an in-memory fake of the calls it makes. No network: fetch and mail are spies.
const NOW = Date.parse('2027-03-01T08:00:00Z');
const daysAgo = (d: number) => new Date(NOW - d * DAY_MS).toISOString();
const env = { RESEND_NOTIFY_ENABLED: 'true', RESEND_API_KEY: 'key', RESEND_FROM: 'estim <noreply@estim.se>', APP_URL: 'https://app.estim.se', SUPABASE_URL: 'https://db.test', INTERNAL_FUNCTION_KEY: 'k'.repeat(40) };
const WARN = [14, 9, 4, 3, 2, 1];

type Call = { fn: string; args: Record<string, unknown> };
class Fake {
  settings = { account_days: 90, company_days: 90, account_warning_days: WARN, company_warning_days: WARN, account_deletion_enabled: true, company_deletion_enabled: true };
  rpcs: Call[] = [];
  answers: Record<string, unknown> = {};
  inserts: { table: string; row: Record<string, unknown> }[] = [];
  audit: { company_id: string; event: string; after: unknown; created_at: string }[] = [];
  mailboxes: Record<string, string> = {};
  companies: { id: string; name: string; active: boolean }[] = [];
  files: Record<string, string[]> = {};
  pendingAfterDelete: string[] = [];
  rpc = async (fn: string, args: Record<string, unknown>) => {
    this.rpcs.push({ fn, args });
    const a = this.answers[fn];
    return { data: typeof a === 'function' ? (a as (x: Record<string, unknown>) => unknown)(args) : a ?? null, error: null };
  };
  from = (table: string) => {
    const filters: Record<string, unknown> = {};
    const q = {
      select: () => q, is: () => q, lte: () => q, order: () => q, limit: () => q,
      in: () => q,
      eq: (col: string, v: unknown) => { filters[col] = v; return q; },
      insert: async (row: Record<string, unknown>) => {
        this.inserts.push({ table, row });
        if (table === 'audit_log') this.audit.unshift({ company_id: row['company_id'] as string, event: row['event'] as string, after: row['after'], created_at: new Date().toISOString() });
        return { error: null };
      },
      maybeSingle: async () => {
        if (table === 'retention_settings') return { data: this.settings, error: null };
        if (table === 'email_connections') { const s = this.mailboxes[filters['company_id'] as string]; return { data: s ? { status: s } : null, error: null }; }
        if (table === 'company_retention') return { data: { pending_user_ids: this.pendingAfterDelete }, error: null };
        return { data: null, error: null };
      },
      then: (resolve: (r: unknown) => void) => {
        if (table === 'companies') return resolve({ data: this.companies.filter(c => c.active === filters['active']), error: null });
        if (table === 'audit_log') return resolve({ data: this.audit.filter(e => e.company_id === filters['company_id']), error: null });
        if (table === 'platform_admins') return resolve({ data: [{ user_id: 'admin-1' }], error: null });
        return resolve({ data: [], error: null });
      },
    };
    return q;
  };
  storage = {
    from: (bucket: string) => ({
      list: async (prefix: string) => ({ data: (this.files[bucket] ?? []).filter(p => p.startsWith(`${prefix}/`) && !p.slice(prefix.length + 1).includes('/')).map(p => ({ name: p.slice(prefix.length + 1), id: 'f' }))
        .concat([...new Set((this.files[bucket] ?? []).filter(p => p.startsWith(`${prefix}/`) && p.slice(prefix.length + 1).includes('/')).map(p => p.slice(prefix.length + 1).split('/')[0]!))].map(name => ({ name, id: null as unknown as string }))), error: null }),
      remove: async (paths: string[]) => { this.files[bucket] = (this.files[bucket] ?? []).filter(p => !paths.includes(p)); return { data: [], error: null }; },
    }),
  };
  auth = { admin: { getUserById: async (id: string) => ({ data: { user: { email: `${id}@estim.se` } }, error: null }) } };
}

let fake: Fake;
let deps: RetentionDeps & { send: ReturnType<typeof vi.fn>; deleteUser: ReturnType<typeof vi.fn>; fetcher: ReturnType<typeof vi.fn> };
const raw = () => fake as never;
const account = (over: Record<string, unknown> = {}) => ({ user_id: 'u1', email: 'anna@firma.se', without_company_since: daysAgo(76), delete_after_days: 90, warning_days: WARN, last_warning_day: null, first_warned_at: null, last_warned_at: null, ...over });
const company = (over: Record<string, unknown> = {}) => ({ company_id: 'c1', company_name: 'Bygg AB', deactivated_since: daysAgo(76), delete_after_days: 90, warning_days: WARN, last_warning_day: null, first_warned_at: null, last_warned_at: null, deleted: false, files_removed: false, recipients: ['a@bygg.se', 'b@bygg.se'], pending_user_ids: [], ...over });

beforeEach(() => {
  fake = new Fake();
  deps = { send: vi.fn().mockResolvedValue('id'), deleteUser: vi.fn().mockResolvedValue(true), fetcher: vi.fn(), now: () => NOW } as never;
});

describe('accounts', () => {
  it('only keeps the countdown while the admin switch is off', async () => {
    fake.settings.account_deletion_enabled = false;
    fake.answers['estim_account_retention_sync'] = [account({ without_company_since: daysAgo(200), first_warned_at: daysAgo(30) })];
    expect(await runAccounts(raw(), env, deps)).toMatchObject({ listed: 1, warned: 0, deleted: 0, paused: true });
    expect(fake.rpcs.map(c => c.fn)).toEqual(['estim_account_retention_sync']);
    expect(deps.send).not.toHaveBeenCalled();
  });
  it('warns on the first warning day with the deletion date and records it', async () => {
    fake.answers['estim_account_retention_sync'] = [account()];
    expect(await runAccounts(raw(), env, deps)).toMatchObject({ warned: 1 });
    const mail = deps.send.mock.calls[0]![0];
    expect(mail).toMatchObject({ to: 'anna@firma.se', subject: 'Ditt estim-konto raderas den 15 mars 2027' });
    expect(mail.html).toContain('Ditt konto raderas snart');
    expect(mail.html).not.toMatch(/<a\s/);
    expect(fake.rpcs.at(-1)).toEqual({ fn: 'estim_account_retention_warned', args: { uid: 'u1', day: 76 } });
  });
  it('deletes only after the database claims the account, and never without a warning', async () => {
    fake.answers['estim_account_retention_sync'] = [account({ without_company_since: daysAgo(90), first_warned_at: daysAgo(14), last_warning_day: 89, last_warned_at: daysAgo(1) })];
    fake.answers['estim_account_retention_claim'] = true;
    expect(await runAccounts(raw(), env, deps)).toMatchObject({ deleted: 1 });
    expect(deps.deleteUser).toHaveBeenCalledWith('u1');
    deps.deleteUser.mockClear();
    fake.answers['estim_account_retention_sync'] = [account({ without_company_since: daysAgo(120) })];
    await runAccounts(raw(), env, deps);
    expect(deps.deleteUser).not.toHaveBeenCalled();
    expect(deps.send).toHaveBeenCalledTimes(1);
  });
  it('sends no warning when mail is not configured, so nothing can be deleted either', async () => {
    fake.answers['estim_account_retention_sync'] = [account()];
    await runAccounts(raw(), { ...env, RESEND_NOTIFY_ENABLED: 'false' }, deps);
    expect(deps.send).not.toHaveBeenCalled();
    expect(fake.rpcs.map(c => c.fn)).not.toContain('estim_account_retention_warned');
  });
});

describe('companies', () => {
  it('never warns a company that will not be deleted (Samtal data, mailbox, switch off)', async () => {
    for (const blocker of ['samtal', 'email', 'paused']) {
      fake.rpcs = [];
      fake.answers['estim_company_retention_sync'] = [company()];
      fake.answers['estim_company_retention_blocker'] = blocker;
      expect(await runCompanies(raw(), env, deps)).toMatchObject({ blocked: 1, warned: 0 });
    }
    expect(deps.send).not.toHaveBeenCalled();
  });
  it('warns every member on a warning day', async () => {
    fake.answers['estim_company_retention_sync'] = [company()];
    fake.answers['estim_company_retention_blocker'] = 'unwarned';
    expect(await runCompanies(raw(), env, deps)).toMatchObject({ warned: 1 });
    expect(deps.send.mock.calls.map(c => c[0].to)).toEqual(['a@bygg.se', 'b@bygg.se']);
    expect(deps.send.mock.calls[0]![0].subject).toBe('Bygg AB raderas från estim den 15 mars 2027');
  });
  it('deletes the rows first, then the files, then the former members who were not invited elsewhere', async () => {
    fake.answers['estim_company_retention_sync'] = [company({ deactivated_since: daysAgo(90), first_warned_at: daysAgo(14), last_warned_at: daysAgo(1), last_warning_day: 89 })];
    fake.answers['estim_company_retention_blocker'] = 'ok';
    fake.answers['estim_company_retention_delete'] = 'deleted';
    fake.answers['estim_company_retention_release'] = (a: Record<string, unknown>) => a['uid'] === 'owner';
    fake.pendingAfterDelete = ['owner', 'invited-elsewhere'];
    fake.files = { 'company-documents': ['c1/a.pdf', 'c1/sub/b.pdf', 'c2/keep.pdf'], 'mail-attachments': ['c1/inbox/x/1-a.pdf'] };
    expect(await runCompanies(raw(), env, deps)).toMatchObject({ deleted: 1, accountsDeleted: 1 });
    expect(fake.rpcs.map(c => c.fn)).toEqual(['estim_company_retention_sync', 'estim_company_retention_blocker', 'estim_company_retention_delete', 'estim_company_retention_files_removed', 'estim_company_retention_release', 'estim_company_retention_release']);
    expect(fake.files).toEqual({ 'company-documents': ['c2/keep.pdf'], 'mail-attachments': [] });
    expect(deps.deleteUser.mock.calls).toEqual([['owner']]);
  });
  it('finishes an already deleted company even when the switch has been turned off since', async () => {
    fake.settings.company_deletion_enabled = false;
    fake.answers['estim_company_retention_sync'] = [company({ deleted: true, files_removed: true, pending_user_ids: ['u9'] })];
    fake.answers['estim_company_retention_release'] = true;
    await runCompanies(raw(), env, deps);
    expect(deps.deleteUser).toHaveBeenCalledWith('u9');
  });
  it('disconnects a remaining mailbox automatically on deletion day (90 days) and deletes the company', async () => {
    fake.answers['estim_company_retention_sync'] = [company({ deactivated_since: daysAgo(90), first_warned_at: daysAgo(14), last_warned_at: daysAgo(1), last_warning_day: 89 })];
    let checks = 0;
    fake.answers['estim_company_retention_blocker'] = () => (++checks === 1 ? 'email' : 'ok');
    fake.answers['estim_company_retention_delete'] = 'deleted';
    deps.fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    expect(await runCompanies(raw(), env, deps)).toMatchObject({ deleted: 1, blocked: 0 });
    expect(deps.fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(deps.fetcher.mock.calls[0]![1].body)).toMatchObject({ action: 'disconnect', company_id: 'c1' });
    expect(fake.rpcs.map(c => c.fn)).toContain('estim_company_retention_delete');
  });
  it('blocks deletion at 90 days and deletes nothing when automatic mailbox disconnect fails', async () => {
    fake.answers['estim_company_retention_sync'] = [company({ deactivated_since: daysAgo(90), first_warned_at: daysAgo(14), last_warned_at: daysAgo(1), last_warning_day: 89 })];
    fake.answers['estim_company_retention_blocker'] = 'email';
    deps.fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'x' }), { status: 502 }));
    expect(await runCompanies(raw(), env, deps)).toMatchObject({ deleted: 0, blocked: 1 });
    expect(fake.rpcs.map(c => c.fn)).not.toContain('estim_company_retention_delete');
    expect(fake.audit[0]).toMatchObject({ company_id: 'c1', event: 'E-post kunde inte kopplas från', after: { reason: 'provider', automatic: true } });
  });
  it('reports files it could not remove, so the next run tries again', async () => {
    fake.files = { 'price-files': ['c1/p.xlsx'] };
    const storage = fake.storage;
    fake.storage = { from: (bucket: string) => ({ ...storage.from(bucket), remove: async () => ({ data: null, error: { message: 'x' } }) }) } as never;
    expect(await removeCompanyFiles(raw(), 'c1')).toBe(false);
  });
});

describe('mailbox retries', () => {
  beforeEach(() => {
    fake.companies = [{ id: 'c1', name: 'Bygg AB', active: false }, { id: 'c2', name: 'Aktiv AB', active: true }];
    fake.mailboxes = { c1: 'active', c2: 'active' };
  });
  it('tries once a day for a deactivated company and logs why it failed', async () => {
    deps.fetcher.mockResolvedValue(new Response(JSON.stringify({ error: 'x' }), { status: 502 }));
    expect(await runMailboxRetries(fake as never, env, deps)).toMatchObject({ tried: 1, failed: 1, stopped: 0 });
    expect(fake.audit[0]).toMatchObject({ company_id: 'c1', event: 'E-post kunde inte kopplas från', after: { reason: 'provider', automatic: true } });
    expect(JSON.parse(deps.fetcher.mock.calls[0]![1].body)).toMatchObject({ company_id: 'c1' });
  });
  it('stops after seven failed days, tells the platform admins and then leaves it to the button', async () => {
    deps.fetcher.mockResolvedValue(new Response('{}', { status: 401 }));
    for (let i = 0; i < 6; i++) fake.audit.push({ company_id: 'c1', event: 'E-post kunde inte kopplas från', after: { reason: 'key', automatic: true }, created_at: daysAgo(i + 1) });
    fake.audit.push({ company_id: 'c1', event: 'Företag avaktiverat', after: null, created_at: daysAgo(8) });
    expect(await runMailboxRetries(fake as never, env, deps)).toMatchObject({ failed: 1, stopped: 1 });
    expect(fake.audit[0]).toMatchObject({ event: 'E-post: automatiska försök stoppade' });
    expect(deps.send.mock.calls[0]![0]).toMatchObject({ to: 'admin-1@estim.se', subject: 'E-posten för Bygg AB kunde inte kopplas från' });
    deps.fetcher.mockClear();
    expect(await runMailboxRetries(fake as never, env, deps)).toMatchObject({ tried: 0 });
    expect(deps.fetcher).not.toHaveBeenCalled();
  });
  it('does not count manual attempts or attempts before the latest deactivation', async () => {
    deps.fetcher.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    for (let i = 0; i < 9; i++) fake.audit.push({ company_id: 'c1', event: 'E-post kunde inte kopplas från', after: { reason: 'key', automatic: false }, created_at: daysAgo(i + 1) });
    expect(await runMailboxRetries(fake as never, env, deps)).toMatchObject({ tried: 1, disconnected: 1 });
  });
});

describe('runRetention', () => {
  it('does nothing with every flag off, and one failing part never stops the others', async () => {
    expect(await runRetention(fake as never, {}, deps)).toEqual({ accounts: 'disabled', companies: 'disabled', mailboxes: 'disabled', draftAttachments: 'disabled' });
    fake.answers['estim_company_retention_sync'] = [];
    const broken = Object.assign(fake, { rpc: async (fn: string) => fn === 'estim_account_retention_sync' ? { data: null, error: { message: 'x' } } : { data: [], error: null } });
    const result = await runRetention(broken as never, { ...env, ACCOUNT_RETENTION: 'true', COMPANY_RETENTION: 'true' }, deps);
    expect(result.accounts).toBe('failed');
    expect(result.companies).toMatchObject({ listed: 0 });
  });
  it('removes the attachment files the database names with MANUAL_ATTACHMENTS on, and skips the call while the SQL is missing', async () => {
    fake.files = { 'draft-attachments': ['c1/t/r/old.pdf', 'c1/t/r/sent.pdf'] };
    const calls: unknown[] = [];
    const named = Object.assign(fake, { rpc: async (fn: string, args: unknown) => { calls.push([fn, args]); return { data: [{ path: 'c1/t/r/old.pdf' }], error: null }; } });
    expect((await runRetention(named as never, { MANUAL_ATTACHMENTS: '1' }, deps)).draftAttachments).toEqual({ removed: 1, failed: 0 });
    expect(calls).toEqual([['estim_draft_attachment_cleanup', { p_draft_days: 30, p_orphan_hours: 24, p_limit: 500 }]]);
    expect(fake.files['draft-attachments']).toEqual(['c1/t/r/sent.pdf']);
    const missing = Object.assign(fake, { rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'x' } }) });
    expect((await runRetention(missing as never, { MANUAL_ATTACHMENTS: '1' }, deps)).draftAttachments).toEqual({ removed: 0, failed: 0 });
  });
});

describe('manual permanent company deletion', () => {
  it('automatically disconnects a connected mailbox, deletes the company, files and eligible accounts', async () => {
    fake.mailboxes = { c1: 'active' };
    fake.answers['estim_admin_delete_company'] = 'deleted';
    fake.answers['estim_company_retention_release'] = (a: Record<string, unknown>) => a['uid'] === 'u1';
    fake.pendingAfterDelete = ['u1', 'u2'];
    fake.files = { 'company-documents': ['c1/doc.pdf', 'c2/keep.pdf'] };
    deps.fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    expect(await deleteDeactivatedCompany(fake as never, 'c1', 'admin-1', env, deps)).toBeUndefined();
    expect(deps.fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(deps.fetcher.mock.calls[0]![1].body)).toEqual({ action: 'disconnect', company_id: 'c1', actor: 'admin-1' });
    expect(fake.rpcs.map(c => c.fn)).toEqual(['estim_admin_delete_company', 'estim_company_retention_files_removed', 'estim_company_retention_release', 'estim_company_retention_release']);
    expect(fake.files).toEqual({ 'company-documents': ['c2/keep.pdf'] });
    expect(deps.deleteUser.mock.calls).toEqual([['u1']]);
  });

  it('aborts before deleting anything when mailbox disconnect fails', async () => {
    fake.mailboxes = { c1: 'active' };
    deps.fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'x' }), { status: 502 }));
    await expect(deleteDeactivatedCompany(fake as never, 'c1', 'admin-1', env, deps)).rejects.toThrow('e-posten inte gick att koppla från');
    expect(fake.rpcs).toEqual([]);
    expect(fake.audit[0]).toMatchObject({ company_id: 'c1', event: 'E-post kunde inte kopplas från', after: { reason: 'provider', automatic: false } });
  });

  it('skips mailbox disconnect when no mailbox is connected and reports database blockers clearly', async () => {
    fake.mailboxes = {};
    fake.answers['estim_admin_delete_company'] = 'samtal';
    await expect(deleteDeactivatedCompany(fake as never, 'c1', 'admin-1', env, deps)).rejects.toThrow('Samtal-data');
    expect(deps.fetcher).not.toHaveBeenCalled();

    fake.answers['estim_admin_delete_company'] = 'active';
    await expect(deleteDeactivatedCompany(fake as never, 'c1', 'admin-1', env, deps)).rejects.toThrow('avaktiveras');
  });
});

describe('company files', () => {
  it('empties draft-attachments with the other buckets, and a bucket that does not exist yet holds nothing', async () => {
    fake.files = { 'draft-attachments': ['c1/t/r/a.pdf', 'c2/t/r/keep.pdf'] };
    expect(await removeCompanyFiles(fake as never, 'c1')).toBe(true);
    expect(fake.files['draft-attachments']).toEqual(['c2/t/r/keep.pdf']);
    const storage = fake.storage;
    const noBucket = Object.assign(fake, { storage: { getBucket: async (b: string) => b === 'draft-attachments' ? { data: null, error: { message: 'Bucket not found' } } : { data: {}, error: null },
      from: (b: string) => b === 'draft-attachments' ? { list: async () => ({ data: null, error: { message: 'Bucket not found' } }), remove: storage.from(b).remove } : storage.from(b) } });
    expect(await removeCompanyFiles(noBucket as never, 'c1')).toBe(true);
  });
});
