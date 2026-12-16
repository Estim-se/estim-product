// Admin Support Mode in the customer's own workspace: the workspace read for one target company
// (src/lib/support/support-customer.server.ts) against a fake service-role client. Every query is filtered on the
// target company, a row of another company never enters the result, nothing is written, and the admin is neither an
// owner nor a platform admin inside the customer's pages. Synthetic data; no network, no real Supabase.
import { describe, expect, it } from 'vitest';
import { readSupportCustomerWorkspace } from '@/lib/support/support-customer.server';
import { supportDenyCode } from '@/lib/support/support-rules';

const TARGET = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';
const ADMIN = '00000000-0000-4000-8000-000000000001';

type Call = { table: string; columns?: string; filters: [string, unknown][] };
type Answer = { data?: unknown; error?: { code?: string } | null };
function fakeDb(answers: Record<string, Answer>) {
  const calls: Call[] = [];
  const db = {
    from(table: string) {
      const call: Call = { table, filters: [] };
      calls.push(call);
      const result = () => { const a = answers[table] ?? { data: [] }; return { data: a.data ?? null, error: a.error ?? null }; };
      const q: Record<string, unknown> = {
        select(columns: string) { call.columns = columns; return q; },
        eq(column: string, value: unknown) { call.filters.push([column, value]); return q; },
        in() { return q; }, not() { return q; }, order() { return q; }, limit() { return q; }, range() { return q; },
        maybeSingle: async () => result(),
        insert() { throw new Error('write: insert'); }, update() { throw new Error('write: update'); },
        delete() { throw new Error('write: delete'); }, upsert() { throw new Error('write: upsert'); },
        then(resolve: (v: unknown) => void, reject: (e: unknown) => void) { return Promise.resolve(result()).then(resolve, reject); },
      };
      return q;
    },
    rpc() { throw new Error('rpc touched'); },
    get storage(): never { throw new Error('storage touched'); },
  };
  return { db: db as never, calls };
}
const row = (company_id: string, extra: Record<string, unknown> = {}) => ({ id: `${company_id}-${Object.values(extra).join('-')}`, company_id, ...extra });
const answers = (over: Record<string, Answer> = {}): Record<string, Answer> => ({
  companies: { data: { id: TARGET, name: 'Kund AB', active: true, settings: [true] } },
  profiles: { data: { display_name: 'Daniel' } },
  threads: { data: [row(TARGET, { n: 't1' }), row(OTHER, { n: 't2' })] },
  customers: { data: [row(TARGET, { n: 'c1' }), row(OTHER, { n: 'c2' })] },
  drafts: { data: [row(TARGET, { n: 'd1' }), row(OTHER, { n: 'd2' })] },
  moments: { data: [row(TARGET, { n: 'm1' }), row(OTHER, { n: 'm2' })] },
  channels: { data: [row(TARGET, { n: 'k1' }), row(OTHER, { n: 'k2' })] },
  messages: { data: [row(TARGET, { n: 'new' }), row(OTHER, { n: 'x' }), row(TARGET, { n: 'old' })] },
  quotes: { data: [row(TARGET, { n: 'q1' }), row(OTHER, { n: 'q2' })] },
  audit_log: { data: [{ id: 'a1', company_id: TARGET, created_at: '2026-12-01', event: 'E', actor_name: 'A', approved_name: '', thread_id: null }, { id: 'a2', company_id: OTHER, created_at: '2026-12-01', event: 'E', actor_name: 'A', approved_name: '', thread_id: null }] },
  company_documents: { data: [{ id: 'doc1', name: 'F-skatt', company_id: TARGET }, { id: 'doc2', name: 'Annan', company_id: OTHER }] },
  company_document_deliveries: { data: [] },
  ...over,
});
const env = { SUPPORT_MODE: 'live' };
const code = async (p: Promise<unknown>) => { try { await p; return 'passed'; } catch (e) { return supportDenyCode(e) ?? String(e); } };

describe('support customer workspace read', () => {
  it('filters every query on the target company and never writes', async () => {
    const { db, calls } = fakeDb(answers());
    await readSupportCustomerWorkspace(db, TARGET, ADMIN, env);
    expect(calls.length).toBeGreaterThan(10);
    for (const call of calls) {
      const scoped = call.table === 'companies' ? call.filters.some(([c, v]) => c === 'id' && v === TARGET)
        : call.table === 'profiles' ? call.filters.some(([c, v]) => c === 'id' && v === ADMIN)
          : call.filters.some(([c, v]) => c === 'company_id' && v === TARGET);
      expect(scoped, `${call.table} ${JSON.stringify(call.filters)}`).toBe(true);
    }
    expect(calls.some(c => c.table === 'company_members' || c.table === 'email_connections' || c.table === 'platform_admins')).toBe(false);
  });

  it('drops any row of another company and keeps the customer\'s order', async () => {
    const w = await readSupportCustomerWorkspace(fakeDb(answers()).db, TARGET, ADMIN, env) as unknown as Record<string, { id: string; company_id?: string; n?: string }[]>;
    for (const list of ['threads', 'customers', 'drafts', 'moments', 'channels', 'messages', 'quotes']) {
      expect(w[list]!.length, list).toBeGreaterThan(0);
      expect(w[list]!.every(r => r.company_id === TARGET), list).toBe(true);
    }
    // Read newest first, shown oldest first like the customer's own read.
    expect(w['messages']!.map(m => m.n)).toEqual(['old', 'new']);
    expect(w['audit']!.map(a => a.id)).toEqual(['a1']);
    expect(w['audit']![0]).not.toHaveProperty('company_id');
    expect(w['documentLibrary']).toEqual([{ id: 'doc1', name: 'F-skatt' }]);
  });

  it('makes the admin an ordinary member of the view: not an owner, not a platform admin, no Anbud, own name', async () => {
    const w = await readSupportCustomerWorkspace(fakeDb(answers()).db, TARGET, ADMIN, env);
    expect(w.role).toBe('användare');
    expect(w.platform).toBe(false);
    expect(w.anbudEnabled).toBe(false);
    expect(w.lazy).toBe(false);
    expect(w.profile).toEqual({ display_name: 'Daniel' });
    expect(w.company?.id).toBe(TARGET);
  });

  it('refuses a missing, mismatched or deactivated company and a failed read', async () => {
    expect(await code(readSupportCustomerWorkspace(fakeDb(answers({ companies: { data: null } })).db, TARGET, ADMIN, env))).toBe('no_company');
    expect(await code(readSupportCustomerWorkspace(fakeDb(answers({ companies: { data: { id: OTHER, active: true } } })).db, TARGET, ADMIN, env))).toBe('no_company');
    expect(await code(readSupportCustomerWorkspace(fakeDb(answers({ companies: { data: { id: TARGET, active: false } } })).db, TARGET, ADMIN, env))).toBe('inactive');
    expect(await code(readSupportCustomerWorkspace(fakeDb(answers({ messages: { error: { code: '57014' } } })).db, TARGET, ADMIN, env))).toBe('read_failed');
    expect(await code(readSupportCustomerWorkspace(fakeDb(answers({ moments: { error: { code: '57014' } } })).db, TARGET, ADMIN, env))).toBe('read_failed');
  });
});
