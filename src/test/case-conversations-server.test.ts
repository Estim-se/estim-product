// Cases in one conversation on the app server (#362 step 5, flag CASES): loadWorkspace's read (a missing table means
// off), and the member actions: the flag part is checked before any read, refusals come back as reasons, and the AI is
// started for the affected cases through a queued job, as splitThread does. A fake database; no network.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEATURE_OFF_MESSAGE } from '@/lib/test-company-rules';

const fx = vi.hoisted(() => ({ inserted: [] as unknown[], dispatched: [] as string[] }));
vi.mock('@/integrations/supabase/client.server', () => ({
  supabaseAdmin: {
    from: () => ({
      insert: (row: unknown) => { fx.inserted.push(row); return { select: () => ({ single: async () => ({ data: { id: `job-${fx.inserted.length}` }, error: null }) }) }; },
      update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
    }),
  },
}));
vi.mock('@/lib/channel.server', () => ({ dispatchAiJob: async (id: string) => { fx.dispatched.push(id); } }));
import { chooseCase, moveCaseMessage, newCaseFromMessage, readCaseConversations } from '@/lib/case-conversations.server';

afterEach(() => { fx.inserted = []; fx.dispatched = []; });

type R = { data: unknown; error: { code?: string; message?: string } | null };
/** A chainable read: every filter returns itself, awaiting gives the table's answer. */
function fakeDb(tables: Record<string, R>, rpcs: Record<string, R> = {}) {
  const reads: string[] = [], calls: { name: string; args: unknown }[] = [];
  const builder = (table: string) => {
    const answer = tables[table] ?? { data: [], error: null };
    const b: Record<string, unknown> = {};
    for (const k of ['select', 'eq', 'in', 'or', 'not', 'order', 'limit', 'neq', 'update']) b[k] = () => b;
    b['maybeSingle'] = async () => answer;
    b['then'] = (ok: (v: R) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(answer).then(ok, bad);
    return b;
  };
  return {
    reads, calls,
    db: {
      from: (table: string) => { reads.push(table); return builder(table); },
      rpc: async (name: string, args: unknown) => { calls.push({ name, args }); return rpcs[name] ?? (name === 'my_company' ? { data: 'c1', error: null } : { data: null, error: null }); },
    },
  };
}

const live = { CASES: 'email' } as Record<string, string | undefined>;
const T = 'a', U = 'b';

describe('readCaseConversations', () => {
  it('reads the three tables and the job titles of the cases in a conversation', async () => {
    const { db, reads } = fakeDb({
      case_conversations: { data: [{ thread_id: U, conversation_id: T }], error: null },
      case_message_links: { data: [], error: null },
      case_choices: { data: [], error: null },
      threads: { data: [{ id: U, job_title: 'Laddbox' }], error: null },
    });
    const read = await readCaseConversations(db, 'c1');
    expect(read?.conversations).toEqual([{ thread_id: U, conversation_id: T }]);
    expect(read?.titles).toEqual([{ id: U, job_title: 'Laddbox' }]);
    // The titles, then step 3's borrowed facts (threads.interpretation->borrowed_facts).
    expect(reads).toEqual(['case_conversations', 'case_message_links', 'case_choices', 'threads', 'threads']);
  });

  it('a missing table means off (null) and no title read', async () => {
    const { db, reads } = fakeDb({ case_choices: { data: null, error: { code: 'PGRST205' } } });
    expect(await readCaseConversations(db, 'c1')).toBeNull();
    expect(reads).not.toContain('threads');
  });
});

describe('the member actions', () => {
  it('refuse with the flag off before any read, and for a part the registry does not list yet', async () => {
    const { db, reads, calls } = fakeDb({});
    await expect(moveCaseMessage(db, { threadId: T, messageId: 'm', targetId: U, channel: 'email' }, {})).rejects.toThrow(FEATURE_OFF_MESSAGE);
    await expect(chooseCase(db, { threadId: T, choice: 'eget', channel: 'whatsapp' }, live)).rejects.toThrow(FEATURE_OFF_MESSAGE);
    expect(reads).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('a thread of another channel is refused without calling the database function', async () => {
    const { db, calls } = fakeDb({ threads: { data: { channel: 'wa' }, error: null } });
    expect(await chooseCase(db, { threadId: T, choice: 'eget', channel: 'email' }, live)).toEqual({ ok: false, reason: 'not_found' });
    expect(calls).toEqual([]);
  });

  it('a refusal comes back as its reason and starts nothing', async () => {
    const { db } = fakeDb({ threads: { data: { channel: 'email' }, error: null } }, { estim_case_choose: { data: null, error: { message: 'Has quotes' } } });
    expect(await chooseCase(db, { threadId: T, choice: 'samma', channel: 'email' }, live)).toEqual({ ok: false, reason: 'has_quotes' });
    expect(fx.dispatched).toEqual([]);
  });

  it('a move starts the AI for both cases through a queued job each', async () => {
    const { db, calls } = fakeDb(
      { threads: { data: { channel: 'email' }, error: null }, messages: { data: [{ id: 'm' }], error: null } },
      { estim_case_move_message: { data: { message_id: 'm', thread_id: U, from_thread_id: T }, error: null } },
    );
    expect(await moveCaseMessage(db, { threadId: T, messageId: 'm', targetId: U, channel: 'email' }, live)).toEqual({ ok: true, action: 'move', threadId: U });
    expect(calls.find(c => c.name === 'estim_case_move_message')?.args).toEqual({ mid: 'm', target: U });
    expect(fx.inserted).toEqual([{ company_id: 'c1', thread_id: U, interpret: true }, { company_id: 'c1', thread_id: T, interpret: true }]);
    expect(fx.dispatched).toEqual(['job-1', 'job-2']);
  });

  it('a new case dispatches the job the database queued, and the source case gets its own', async () => {
    const { db } = fakeDb(
      { threads: { data: { channel: 'email' }, error: null }, messages: { data: [{ id: 'x' }], error: null } },
      { estim_case_new_from_message: { data: { id: 'new', job_id: 'queued', from_thread_id: T }, error: null } },
    );
    expect(await newCaseFromMessage(db, { threadId: T, messageId: 'm', channel: 'email' }, live)).toEqual({ ok: true, action: 'new_case', threadId: 'new' });
    expect(fx.dispatched).toEqual(['queued', 'job-1']);
    expect(fx.inserted).toEqual([{ company_id: 'c1', thread_id: T, interpret: true }]);
  });

  it('"Lägg i samma offert" starts the AI for the parent the case was merged into', async () => {
    const { db } = fakeDb(
      { threads: { data: { channel: 'email' }, error: null }, messages: { data: [{ id: 'x' }], error: null } },
      { estim_case_choose: { data: { id: T, merged_from: U, choice: 'samma' }, error: null } },
    );
    expect(await chooseCase(db, { threadId: U, choice: 'samma', channel: 'email' }, live)).toEqual({ ok: true, action: 'samma', threadId: T });
    expect(fx.inserted).toEqual([{ company_id: 'c1', thread_id: T, interpret: true }]);
  });

});
