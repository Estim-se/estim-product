import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeThreadHistory } from '@/lib/thread-history';
import type { WorkspaceData } from '@/lib/real.functions';

type Handler = (opts: { data?: unknown; context?: unknown }) => unknown;
vi.mock('@tanstack/react-start', () => {
  const builder = () => {
    const api = { middleware: () => api, inputValidator: () => api, handler: (fn: Handler) => (opts: { data?: unknown; context?: unknown }) => fn(opts) };
    return api;
  };
  return { createServerFn: builder };
});
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));

const msg = (id: string, thread: string, at: string, extra: Record<string, unknown> = {}) => ({ id, thread_id: thread, sent_at: at, created_at: at, from: 'kund', text: id, delivery_status: 'sent', ...extra });
const base = (over: Partial<WorkspaceData> = {}) => ({
  lazy: true, threads: [{ id: 't1' }, { id: 't2' }], messages: [msg('m3', 't1', '2026-12-03')], quotes: [{ id: 'q2', thread_id: 't1', version: 2, created_at: '2026-12-02' }],
  audit: [{ id: 'a2', created_at: '2026-12-02', event: 'x', after: { thread_id: 't1' } }], ...over,
}) as unknown as WorkspaceData;

describe('merging an opened conversation into the lazy workspace', () => {
  it('adds the history in the full read order, and the workspace rows win', () => {
    const history = {
      messages: [msg('m1', 't1', '2026-12-01'), msg('m2', 't1', '2026-12-02'), msg('m3', 't1', '2026-12-03', { text: 'old copy' })],
      quotes: [{ id: 'q1', thread_id: 't1', version: 1, created_at: '2026-12-01' }, { id: 'q2', thread_id: 't1', version: 2, created_at: '2026-12-02' }],
      audit: [{ id: 'a1', created_at: '2026-12-01', event: 'y', after: { thread_id: 't1' } }],
    } as never;
    const merged = mergeThreadHistory(base(), new Map([['t1', history]]));
    expect(merged.messages.map(m => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(merged.messages.find(m => m.id === 'm3')?.text).toBe('m3');
    expect(merged.quotes.map(q => q.id)).toEqual(['q2', 'q1']);
    expect(merged.audit.map(a => a.id)).toEqual(['a2', 'a1']);
  });
  it('changes nothing outside lazy mode, without histories, or for a conversation no longer in the workspace', () => {
    const history = { messages: [msg('x', 'gone', '2026-12-01')], quotes: [], audit: [] } as never;
    const full = base({ lazy: false });
    expect(mergeThreadHistory(full, new Map([['t1', history]]))).toBe(full);
    const lazy = base();
    expect(mergeThreadHistory(lazy, new Map())).toBe(lazy);
    expect(mergeThreadHistory(lazy, new Map([['gone', history]]))).toBe(lazy);
  });
});

function fakeDb(rows: Record<string, unknown[]>) {
  const calls: string[] = [];
  const from = (table: string) => {
    const filters: string[] = [];
    let range: [number, number] = [0, 999];
    const q = {
      select: () => q, order: () => q,
      eq: (k: string, v: string) => { filters.push(`${k}=${v}`); return q; },
      or: (expr: string) => { filters.push(`or=${expr}`); return q; },
      limit: (n: number) => { range = [0, n - 1]; calls.push(`${table}:${filters.join('&')}:limit${n}`); return q; },
      range: (a: number, b: number) => { range = [a, b]; calls.push(`${table}:${filters.join('&')}:${a}`); return q; },
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: (rows[table] ?? []).slice(range[0], range[1] + 1), error: null }).then(resolve),
    };
    return q;
  };
  return { db: { from }, calls };
}

beforeEach(() => { vi.resetModules(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('reading what the lazy workspace leaves out', () => {
  it("opens with the newest 30 messages, oldest first, and every quote version and event", async () => {
    const { getThreadHistory } = await import('@/lib/thread-history.functions');
    // The fake returns rows in the requested (newest first) order.
    const newestFirst = Array.from({ length: 45 }, (_, i) => msg(`m${44 - i}`, 't1', '2026-12-01'));
    const f = fakeDb({ messages: newestFirst, quotes: [{ id: 'q1' }], audit_log: [{ id: 'a1', created_at: 'x', event: 'e', actor_name: '', approved_name: '', thread_id: 't1' }] });
    const out = await getThreadHistory({ data: { threadId: 't1' }, context: { supabase: f.db } } as never) as { messages: { id: string }[]; hasOlder: boolean; audit: { after: unknown }[] };
    expect(out.messages).toHaveLength(30);
    expect(out.messages[0]?.id).toBe('m15');
    expect(out.messages.at(-1)?.id).toBe('m44');
    expect(out.hasOlder).toBe(true);
    expect(f.calls).toContain('messages:thread_id=t1:limit31');
    expect(f.calls.some(c => c.startsWith('audit_log:after->>thread_id=t1'))).toBe(true);
    expect(out.audit[0]?.after).toEqual({ thread_id: 't1' });
  });
  it('reads the page before a cursor, and refuses a cursor that could change the filter', async () => {
    const { getOlderMessages } = await import('@/lib/thread-history.functions');
    const f = fakeDb({ messages: Array.from({ length: 12 }, (_, i) => msg(`m${11 - i}`, 't1', '2026-12-01')) });
    const before = { sentAt: '2026-12-01T10:00:00+00:00', createdAt: '2026-12-01T10:00:00+00:00', id: '11111111-1111-4111-8111-111111111111' };
    const out = await getOlderMessages({ data: { threadId: '22222222-2222-4222-8222-222222222222', before }, context: { supabase: f.db } } as never) as { messages: unknown[]; hasOlder: boolean };
    expect(out).toMatchObject({ hasOlder: false });
    expect(out.messages).toHaveLength(12);
    expect(f.calls[0]).toContain('or=sent_at.lt."2026-12-01T10:00:00+00:00",and(sent_at.eq."2026-12-01T10:00:00+00:00",created_at.lt."2026-12-01T10:00:00+00:00"),and(');
  });
  it('accepts only timestamps and a uuid as the cursor', async () => {
    const { olderMessagesInput } = await import('@/lib/thread-history.functions');
    const ok = { threadId: '22222222-2222-4222-8222-222222222222', before: { sentAt: '2026-12-01T10:00:00.123+00:00', createdAt: '2026-12-01 10:00:00Z', id: '11111111-1111-4111-8111-111111111111' } };
    expect(olderMessagesInput.safeParse(ok).success).toBe(true);
    for (const sentAt of ['2026-12-01),id.gt.0', '2026"', 'x,y', '']) expect(olderMessagesInput.safeParse({ ...ok, before: { ...ok.before, sentAt } }).success).toBe(false);
    expect(olderMessagesInput.safeParse({ ...ok, before: { ...ok.before, id: 'not-a-uuid' } }).success).toBe(false);
  });
  it('returns only the contact details customers wrote, never the texts', async () => {
    const { getCustomerMentions } = await import('@/lib/thread-history.functions');
    const f = fakeDb({ messages: [
      { thread_id: 't1', text: 'Ring min fru på 070-123 45 67 eller anna@exempel.se, hon vet mer.' },
      { thread_id: 't2', text: 'Inga uppgifter här.' },
    ] });
    const out = await getCustomerMentions({ context: { supabase: f.db } } as never);
    expect(out).toEqual([{ thread_id: 't1', from: 'kund', text: '+46701234567 anna@exempel.se' }]);
  });
});

describe('the lazy workspace rows', () => {
  const rpcDb = (errors: Record<string, unknown>) => ({ rpc: async (fn: string) => ({ data: errors[fn] ? null : [{ id: fn }], error: errors[fn] ?? null }) });
  it('is on only with LAZY_INBOX=1', async () => {
    const { lazyInboxEnabled } = await import('@/lib/lazy-inbox.server');
    expect(lazyInboxEnabled({ LAZY_INBOX: '1' })).toBe(true);
    expect(lazyInboxEnabled({ LAZY_INBOX: 'true' })).toBe(false);
    expect(lazyInboxEnabled({})).toBe(false);
  });
  it('falls back to the full read while the SQL is missing, and fails on any other error', async () => {
    const { readLazyInboxRows } = await import('@/lib/lazy-inbox.server');
    expect(await readLazyInboxRows(rpcDb({}) as never)).toEqual({ messages: [{ id: 'estim_workspace_messages' }], quotes: [{ id: 'estim_workspace_quotes' }], audit: [{ id: 'estim_workspace_audit' }] });
    const missing = { code: 'PGRST202' };
    expect(await readLazyInboxRows(rpcDb({ estim_workspace_messages: missing, estim_workspace_quotes: missing, estim_workspace_audit: missing }) as never)).toBeNull();
    await expect(readLazyInboxRows(rpcDb({ estim_workspace_quotes: { code: '42501' } }) as never)).rejects.toThrow('Kunde inte läsa');
  });
});
