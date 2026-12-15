// Admin Support Mode, phase 1: the gate (src/lib/support/support-gate.server.ts) and the snapshot reads
// (support-snapshot.server.ts) against a fake service-role client. Every refusal stops before company data is read,
// every read is filtered on the target company, no secret column is selected and nothing is written except the
// access record. Synthetic data; no network, no real Supabase.
import { describe, expect, it, vi } from 'vitest';
import { openSupportGate, type SupportGateDeps } from '@/lib/support/support-gate.server';
import { readSupportSnapshot, readSupportThread } from '@/lib/support/support-snapshot.server';
import { SUPPORT_COLUMNS, supportDenyCode, supportFlagPossible } from '@/lib/support/support-rules';

const TARGET = '00000000-0000-4000-8000-0000000000c1';
const OWN = '00000000-0000-4000-8000-0000000000c2';
const ADMIN = '00000000-0000-4000-8000-000000000001';
const THREAD = '00000000-0000-4000-8000-0000000000a1';

type Call = { table: string; op: string; columns?: string; filters: [string, unknown][]; row?: unknown };
type Answer = { data?: unknown; error?: { code?: string } | null };

/** A fake client: records every query; `answers[table]` gives the result. Writes other than insert throw. */
function fakeDb(answers: Record<string, Answer | ((call: Call) => Answer)>) {
  const calls: Call[] = [];
  const db = {
    from(table: string) {
      const call: Call = { table, op: 'select', filters: [] };
      calls.push(call);
      const result = () => {
        const a = answers[table];
        const out = typeof a === 'function' ? a(call) : a ?? { data: [], error: null };
        return { data: out.data ?? null, error: out.error ?? null };
      };
      const q: Record<string, unknown> = {
        select(columns: string) { call.columns = columns; return q; },
        eq(column: string, value: unknown) { call.filters.push([column, value]); return q; },
        in(column: string, value: unknown) { call.filters.push([column, value]); return q; },
        gte(column: string, value: unknown) { call.filters.push([`${column}>=`, value]); return q; },
        order() { return q; },
        limit() { return q; },
        maybeSingle: async () => result(),
        insert(row: unknown) { call.op = 'insert'; call.row = row; return Promise.resolve(result()); },
        update() { throw new Error('write: update'); },
        delete() { throw new Error('write: delete'); },
        upsert() { throw new Error('write: upsert'); },
        then(resolve: (v: unknown) => void, reject: (e: unknown) => void) { return Promise.resolve(result()).then(resolve, reject); },
      };
      return q;
    },
    rpc() { throw new Error('write: rpc'); },
    get storage(): never { throw new Error('storage touched'); },
  };
  return { db, calls };
}

const untouchable = new Proxy({}, { get: (_t, key) => { throw new Error(`user client touched: ${String(key)}`); } });

function deps(over: Partial<SupportGateDeps> & { admin?: ReturnType<typeof fakeDb> } = {}) {
  const admin = over.admin ?? fakeDb({
    companies: { data: { id: TARGET, name: 'Kund AB', active: true } },
    support_access_events: { error: null },
  });
  const loadAdminDb = vi.fn(async () => admin.db as never);
  const readAccess = vi.fn(async () => ({ platform: true }));
  const featureForCompany = vi.fn(async () => true);
  const d: SupportGateDeps = {
    userDb: untouchable as never,
    userId: ADMIN,
    loadAdminDb,
    readAccess,
    featureForCompany,
    env: { SUPPORT_MODE: 'live' },
    ...over,
  };
  return { d, admin, loadAdminDb: d.loadAdminDb as typeof loadAdminDb, readAccess: d.readAccess as typeof readAccess, featureForCompany: d.featureForCompany as typeof featureForCompany };
}
const code = async (p: Promise<unknown>) => { try { await p; return 'passed'; } catch (e) { return supportDenyCode(e) ?? String(e); } };

describe('supportFlagPossible', () => {
  it('is off by default and with off; test mode needs TEST_COMPANY; live is on', () => {
    expect(supportFlagPossible({})).toBe(false);
    expect(supportFlagPossible({ SUPPORT_MODE: 'test' })).toBe(false);
    expect(supportFlagPossible({ SUPPORT_MODE: 'off' })).toBe(false);
    expect(supportFlagPossible({ SUPPORT_MODE: 'off', TEST_COMPANY: 'true' })).toBe(false);
    expect(supportFlagPossible({ TEST_COMPANY: 'true' })).toBe(true);
    expect(supportFlagPossible({ SUPPORT_MODE: 'live' })).toBe(true);
  });
});

describe('openSupportGate', () => {
  it('refuses with the flag off before the session check, the admin client or any read', async () => {
    for (const env of [{}, { SUPPORT_MODE: 'off' }, { SUPPORT_MODE: 'test' }]) {
      const t = deps({ env });
      expect(await code(openSupportGate(t.d, TARGET, 'open'))).toBe('flag_off');
      expect(t.readAccess).not.toHaveBeenCalled();
      expect(t.loadAdminDb).not.toHaveBeenCalled();
    }
  });

  it('refuses a signed-out or revoked session before the admin client is loaded', async () => {
    const t = deps({ readAccess: vi.fn(async () => { throw new Error('Logga in igen.'); }) });
    expect(await code(openSupportGate(t.d, TARGET, 'open'))).toBe('session');
    expect(t.loadAdminDb).not.toHaveBeenCalled();
  });

  it('refuses someone who is not (or no longer) a platform admin', async () => {
    const t = deps({ readAccess: vi.fn(async () => ({ platform: false })) });
    expect(await code(openSupportGate(t.d, TARGET, 'open'))).toBe('not_admin');
    expect(t.loadAdminDb).not.toHaveBeenCalled();
  });

  it('checks the flag for the target company, not the admin\'s own company', async () => {
    const t = deps({ featureForCompany: vi.fn(async (_db, companyId) => companyId === OWN) });
    expect(await code(openSupportGate(t.d, TARGET, 'open'))).toBe('flag_off');
    expect(t.featureForCompany).toHaveBeenCalledWith(expect.anything(), TARGET, 'SUPPORT_MODE', t.d.env);
    expect(t.admin.calls).toEqual([]);
  });

  it('refuses a missing or deactivated company without recording or reading data', async () => {
    const missing = deps({ admin: fakeDb({ companies: { data: null } }) });
    expect(await code(openSupportGate(missing.d, TARGET, 'open'))).toBe('no_company');
    const inactive = deps({ admin: fakeDb({ companies: { data: { id: TARGET, name: 'Kund AB', active: false } } }) });
    expect(await code(openSupportGate(inactive.d, TARGET, 'open'))).toBe('inactive');
    for (const t of [missing, inactive]) expect(t.admin.calls.map(c => c.table)).toEqual(['companies']);
  });

  it('fails closed when the access record cannot be written (SQL not applied)', async () => {
    const t = deps({ admin: fakeDb({
      companies: { data: { id: TARGET, name: 'Kund AB', active: true } },
      support_access_events: { error: { code: '42P01' } },
    }) });
    expect(await code(openSupportGate(t.d, TARGET, 'open'))).toBe('audit_unavailable');
  });

  it('records the admin\'s real user id, the target company and the action', async () => {
    const t = deps();
    const result = await openSupportGate(t.d, TARGET, 'thread', THREAD);
    expect(result.companyName).toBe('Kund AB');
    const insert = t.admin.calls.find(c => c.op === 'insert');
    expect(insert).toMatchObject({ table: 'support_access_events', row: { company_id: TARGET, actor: ADMIN, action: 'thread', thread_id: THREAD } });
    expect(t.admin.calls.find(c => c.table === 'companies')!.filters).toEqual([['id', TARGET]]);
  });

  it('always records open and exit, without a look-up', async () => {
    for (const action of ['open', 'exit'] as const) {
      const t = deps();
      await openSupportGate(t.d, TARGET, action);
      expect(t.admin.calls.filter(c => c.table === 'support_access_events').map(c => c.op)).toEqual(['insert']);
    }
  });

  const withRecent = (recent: unknown[] | null, lookupError?: { code: string }) => fakeDb({
    companies: { data: { id: TARGET, name: 'Kund AB', active: true } },
    support_access_events: call => call.op === 'insert' ? { error: null } : lookupError ? { error: lookupError } : { data: recent },
  });

  it('records a refresh only when this admin has no open or refresh record for the company in the last 15 minutes', async () => {
    const now = Date.parse('2026-12-15T12:00:00Z');
    const quiet = deps({ admin: withRecent([]), now: () => now });
    await openSupportGate(quiet.d, TARGET, 'refresh');
    const lookup = quiet.admin.calls.find(c => c.table === 'support_access_events' && c.op === 'select')!;
    expect(lookup.filters).toEqual([['company_id', TARGET], ['actor', ADMIN], ['created_at>=', '2026-12-15T11:45:00.000Z'], ['action', ['open', 'refresh']]]);
    expect(quiet.admin.calls.some(c => c.op === 'insert')).toBe(true);

    const recent = deps({ admin: withRecent([{ id: 1 }]), now: () => now });
    expect((await openSupportGate(recent.d, TARGET, 'refresh')).companyName).toBe('Kund AB');
    expect(recent.admin.calls.some(c => c.op === 'insert')).toBe(false);
  });

  it('records a conversation once per 15 minutes per conversation', async () => {
    const t = deps({ admin: withRecent([{ id: 1 }]) });
    await openSupportGate(t.d, TARGET, 'thread', THREAD);
    const lookup = t.admin.calls.find(c => c.table === 'support_access_events' && c.op === 'select')!;
    expect(lookup.filters).toContainEqual(['action', 'thread']);
    expect(lookup.filters).toContainEqual(['thread_id', THREAD]);
    expect(t.admin.calls.some(c => c.op === 'insert')).toBe(false);
  });

  it('fails closed when the repeat look-up fails (SQL not applied)', async () => {
    for (const action of ['refresh', 'thread'] as const) {
      const t = deps({ admin: withRecent(null, { code: '42P01' }) });
      expect(await code(openSupportGate(t.d, TARGET, action, THREAD))).toBe('audit_unavailable');
    }
  });

  it('checks the session on every call (no cache)', async () => {
    const t = deps();
    await openSupportGate(t.d, TARGET, 'open');
    await openSupportGate(t.d, TARGET, 'refresh');
    expect(t.readAccess).toHaveBeenCalledTimes(2);
  });
});

const SECRET_COLUMNS = ['grant_id', 'file_path', 'phone_number_id', 'inbound_address', 'provider_message_id', 'rfc_message_id', 'attachment_files', 'delivery_error', 'settings', 'interpretation'];

describe('readSupportSnapshot', () => {
  const answers = {
    companies: { data: { id: TARGET, name: 'Kund AB', active: true, signature: '', reply_to_email: null, hourly_rate_ex_vat: 650, travel_fee: 450, whatsapp_auto_reply: false, created_at: '2026-12-01T00:00:00Z' } },
    threads: { data: [
      { id: THREAD, company_id: TARGET, status: 'svar' },
      { id: 'leak', company_id: OWN, status: 'svar' },
    ] },
    channels: { data: [{ id: 'ch1', company_id: TARGET, type: 'whatsapp' }, { id: 'ch2', company_id: OWN, type: 'sms' }] },
    company_documents: { error: { code: '42P01' } },
    // Rows of another company, as if a filter were dropped: they must never reach the view.
    customers: { data: [{ id: 'cu1', company_id: TARGET, name: 'Anna' }, { id: 'cu-own', company_id: OWN, name: 'Admins kund' }] },
    drafts: { data: [{ id: 'd1', company_id: TARGET, thread_id: THREAD, text: 'Hej' }, { id: 'd-own', company_id: OWN, thread_id: THREAD, text: 'Annat företag' }] },
    quotes: { data: [{ id: 'q1', company_id: TARGET, thread_id: THREAD, nr: '1' }, { id: 'q-own', company_id: OWN, thread_id: THREAD, nr: '2' }] },
    moments: { data: [{ id: 'm-own', company_id: OWN, name: 'Annat moment' }] },
    email_connections: { data: [{ company_id: OWN, email: 'admin@eget.test', provider: 'nylas', status: 'active' }] },
  };

  it('filters every query on the target company and selects no secret column', async () => {
    const { db, calls } = fakeDb(answers);
    await readSupportSnapshot(db as never, TARGET);
    expect(calls.length).toBeGreaterThanOrEqual(9);
    for (const call of calls) {
      expect(call.op).toBe('select');
      const key = call.table === 'companies' ? 'id' : 'company_id';
      expect(call.filters).toContainEqual([key, TARGET]);
      for (const secret of SECRET_COLUMNS) expect(call.columns?.split(',')).not.toContain(secret);
    }
  });

  it('drops every row of another company even if a filter were missing, and hides channel numbers', async () => {
    const { db } = fakeDb(answers);
    const snap = await readSupportSnapshot(db as never, TARGET);
    expect(snap.threads.map(t => t.id)).toEqual([THREAD]);
    expect(snap.channels).toEqual([{ type: 'whatsapp' }]);
    expect(snap.customers.map(c => c.id)).toEqual(['cu1']);
    expect(snap.drafts.map(d => d.id)).toEqual(['d1']);
    expect(snap.quotes.map(q => q.id)).toEqual(['q1']);
    expect(snap.moments).toEqual([]);
    expect(snap.email).toEqual([]);
    expect(snap.documents).toEqual([]);
    expect(JSON.stringify(snap)).not.toContain(OWN);
  });

  it('fails as a whole when a required read fails', async () => {
    const { db } = fakeDb({ ...answers, threads: { error: { code: '500' } } });
    expect(supportDenyCode(await readSupportSnapshot(db as never, TARGET).catch(e => e))).toBe('read_failed');
  });

  it('keeps the column lists free of secrets', () => {
    for (const columns of Object.values(SUPPORT_COLUMNS)) for (const secret of SECRET_COLUMNS) expect(columns.split(',')).not.toContain(secret);
  });
});

describe('readSupportThread', () => {
  it('refuses a conversation of another company without reading its messages', async () => {
    const { db, calls } = fakeDb({ threads: { data: null } });
    expect(supportDenyCode(await readSupportThread(db as never, TARGET, THREAD).catch(e => e))).toBe('not_found');
    expect(calls.map(c => c.table)).toEqual(['threads']);
    expect(calls[0]!.filters).toEqual([['id', THREAD], ['company_id', TARGET]]);
  });

  it('reads messages filtered on both the company and the conversation, oldest first', async () => {
    const { db, calls } = fakeDb({
      threads: { data: { id: THREAD, company_id: TARGET } },
      messages: { data: [
        { id: 'm2', company_id: TARGET, thread_id: THREAD, from: 'vv', text: 'Svar', created_at: '2026-12-02' },
        { id: 'x', company_id: TARGET, thread_id: 'other', from: 'kund', text: 'Fel', created_at: '2026-12-01' },
        { id: 'y', company_id: OWN, thread_id: THREAD, from: 'kund', text: 'Annat företag', created_at: '2026-12-01' },
        { id: 'm1', company_id: TARGET, thread_id: THREAD, from: 'kund', text: 'Hej', created_at: '2026-12-01' },
      ] },
    });
    const view = await readSupportThread(db as never, TARGET, THREAD);
    expect(view.messages.map(m => m.id)).toEqual(['m1', 'm2']);
    const messages = calls.find(c => c.table === 'messages')!;
    expect(messages.filters).toEqual([['company_id', TARGET], ['thread_id', THREAD]]);
    for (const secret of SECRET_COLUMNS) expect(messages.columns?.split(',')).not.toContain(secret);
  });
});
