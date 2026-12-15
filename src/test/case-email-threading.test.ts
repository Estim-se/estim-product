// Email threading under CASES (email): email-send replies to the conversation's latest incoming customer email when
// CASES covers email, falling back cleanly to today's own-thread lookup when off, ungrouped, missing SQL, or on error.
// Synthetic data only.
import { describe, expect, it } from 'vitest';
import { loadEmailReplyParent } from '../../supabase/functions/_shared/case-email-thread.ts';
import { receivedMailbox } from '../../supabase/functions/_shared/mailbox-change-lookup.ts';
import { mailboxChanged } from '../../supabase/functions/_shared/mailbox-change-reply.ts';

type Row = Record<string, unknown>;
type DbError = { code?: string; message?: string };

interface ReadLog {
  table: string;
  filters: string[];
}

interface FakeDbOptions {
  tables: Record<string, Row[]>;
  /** Table errors keyed by table name, or a callback returning an error (or 'throw') per query call. */
  errors?: Partial<Record<string, DbError | 'throw' | ((callIndex: number, filters: string[]) => DbError | 'throw' | null)>>;
}

/**
 * Minimal Supabase query fake supporting select, eq, in, not(col, 'is', null), order (multi-column), limit,
 * maybeSingle, and promise resolution. Records every table read and its filters so tests prove zero extra reads and
 * strict company_id filtering.
 */
function createFakeDb(options: FakeDbOptions) {
  const reads: ReadLog[] = [];
  const callCounts: Record<string, number> = {};

  const db = {
    from(table: string) {
      const filters: string[] = [];
      const predicates: ((row: Row) => boolean)[] = [];
      const sort: { column: string; ascending: boolean }[] = [];
      let max = Infinity;

      const execute = async (single: boolean) => {
        const callIndex = callCounts[table] ?? 0;
        callCounts[table] = callIndex + 1;
        reads.push({ table, filters: [...filters] });

        const errSpec = options.errors?.[table];
        const resolvedErr = typeof errSpec === 'function' ? errSpec(callIndex, filters) : errSpec;
        if (resolvedErr === 'throw') throw new Error(`db boom on ${table}`);
        if (resolvedErr) return { data: null, error: resolvedErr };

        const matched = (options.tables[table] ?? []).filter(row => predicates.every(fn => fn(row)));
        const ordered = [...matched].sort((a, b) => {
          for (const { column, ascending } of sort) {
            const av = String(a[column] ?? '');
            const bv = String(b[column] ?? '');
            if (av !== bv) return (av < bv ? -1 : 1) * (ascending ? 1 : -1);
          }
          return 0;
        }).slice(0, max);

        return { data: single ? (ordered[0] ?? null) : ordered, error: null };
      };

      const q = {
        select: (_columns?: string) => q,
        eq: (column: string, value: unknown) => {
          filters.push(`${column}=${String(value)}`);
          predicates.push(row => row[column] === value);
          return q;
        },
        in: (column: string, values: readonly unknown[]) => {
          filters.push(`${column} in [${values.join(',')}]`);
          predicates.push(row => values.includes(row[column]));
          return q;
        },
        not: (column: string, op: string, value: unknown) => {
          filters.push(`${column} not ${op} ${String(value)}`);
          if (op === 'is' && value === null) {
            predicates.push(row => row[column] !== null && row[column] !== undefined);
          }
          return q;
        },
        order: (column: string, opts?: { ascending?: boolean }) => {
          sort.push({ column, ascending: opts?.ascending !== false });
          return q;
        },
        limit: (n: number) => {
          max = n;
          return q;
        },
        maybeSingle: () => execute(true),
        then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
          execute(false).then(resolve, reject),
      };
      return q;
    },
  };

  return { db, reads };
}

const envOf = (vars: Record<string, string | undefined>) => (name: string) => vars[name];

const COMPANY_A = 'comp-a';
const COMPANY_B = 'comp-b';

function baseTables(): Record<string, Row[]> {
  return {
    case_conversations: [
      { company_id: COMPANY_A, thread_id: 'case-1', conversation_id: 'conv-1' },
      { company_id: COMPANY_A, thread_id: 'case-2', conversation_id: 'conv-1' },
      { company_id: COMPANY_A, thread_id: 'case-empty', conversation_id: 'conv-1' },
      // Another company sharing the same conversation_id value must never leak across tenants.
      { company_id: COMPANY_B, thread_id: 'case-other-co', conversation_id: 'conv-1' },
    ],
    messages: [
      {
        id: 'm1',
        company_id: COMPANY_A,
        thread_id: 'case-1',
        from: 'kund',
        channel: 'email',
        provider_message_id: 'prov-1',
        email_subject: 'Laddbox i garaget',
        text: 'Hej, jag vill ha offert på laddbox.',
        sent_at: '2026-12-01T09:00:00Z',
        created_at: '2026-12-01T09:00:01Z',
      },
      {
        id: 'm2',
        company_id: COMPANY_A,
        thread_id: 'case-2',
        from: 'kund',
        channel: 'email',
        provider_message_id: 'prov-2',
        email_subject: 'Re: Laddbox i garaget',
        text: 'Kan ni även sätta in spotlights i hallen?',
        sent_at: '2026-12-10T10:00:00Z',
        created_at: '2026-12-10T10:00:01Z',
      },
      // Newer outgoing reply and WhatsApp/pasted messages must not be selected as the email reply target.
      {
        id: 'm3-vv',
        company_id: COMPANY_A,
        thread_id: 'case-2',
        from: 'vv',
        channel: 'email',
        provider_message_id: 'prov-vv',
        email_subject: 'Re: Laddbox i garaget',
        text: 'Absolut, här kommer svar.',
        sent_at: '2026-12-11T10:00:00Z',
        created_at: '2026-12-11T10:00:01Z',
      },
      {
        id: 'm4-no-prov',
        company_id: COMPANY_A,
        thread_id: 'case-2',
        from: 'kund',
        channel: 'email',
        provider_message_id: null,
        email_subject: 'Inklistrad text',
        text: 'Manuellt tillagt meddelande utan provider_message_id.',
        sent_at: '2026-12-12T10:00:00Z',
        created_at: '2026-12-12T10:00:01Z',
      },
      {
        id: 'm5-wa',
        company_id: COMPANY_A,
        thread_id: 'case-2',
        from: 'kund',
        channel: 'wa',
        provider_message_id: 'wa-1',
        email_subject: null,
        text: 'WhatsApp-meddelande.',
        sent_at: '2026-12-13T10:00:00Z',
        created_at: '2026-12-13T10:00:01Z',
      },
      // Newer message in another company must never be returned for COMPANY_A.
      {
        id: 'm-other-co',
        company_id: COMPANY_B,
        thread_id: 'case-other-co',
        from: 'kund',
        channel: 'email',
        provider_message_id: 'prov-other-co',
        email_subject: 'Annat företag',
        text: 'Hemligt från annat företag.',
        sent_at: '2026-12-20T10:00:00Z',
        created_at: '2026-12-20T10:00:01Z',
      },
    ],
    feature_tests: [],
    message_mailboxes: [],
  };
}

describe('loadEmailReplyParent: CASES off for email', () => {
  it.each([
    ['unset', {}],
    ['empty', { CASES: '' }],
    ['off', { CASES: 'off' }],
    ['whatsapp only', { CASES: 'whatsapp' }],
    ['test without TEST_COMPANY', { CASES: 'test' }],
    ['test with TEST_COMPANY=false', { CASES: 'test', TEST_COMPANY: 'false' }],
  ])('performs zero extra DB reads and uses own-thread lookup when %s', async (_label, vars) => {
    const { db, reads } = createFakeDb({ tables: baseTables() });
    const res = await loadEmailReplyParent(db, COMPANY_A, 'case-1', envOf(vars));

    expect(res.error).toBeNull();
    expect(res.data).toMatchObject({
      id: 'm1',
      provider_message_id: 'prov-1',
      email_subject: 'Laddbox i garaget',
      text: 'Hej, jag vill ha offert på laddbox.',
    });
    expect(reads.map(r => r.table)).toEqual(['messages']);
    expect(reads[0]?.filters).toContain(`company_id=${COMPANY_A}`);
    expect(reads[0]?.filters).toContain('thread_id=case-1');
  });

  it('returns null without extra reads for a case with no customer email of its own when CASES is off', async () => {
    const { db, reads } = createFakeDb({ tables: baseTables() });
    const res = await loadEmailReplyParent(db, COMPANY_A, 'case-empty', envOf({ CASES: 'off' }));

    expect(res).toEqual({ data: null, error: null });
    expect(reads.map(r => r.table)).toEqual(['messages']);
  });

  it('returns own-thread lookup error unchanged when CASES is off', async () => {
    const dbErr = { code: 'XX000', message: 'db down' };
    const { db, reads } = createFakeDb({ tables: baseTables(), errors: { messages: dbErr } });
    const res = await loadEmailReplyParent(db, COMPANY_A, 'case-1', envOf({}));

    expect(res).toEqual({ data: null, error: dbErr });
    expect(reads.map(r => r.table)).toEqual(['messages']);
  });
});

describe('loadEmailReplyParent: CASES on for email', () => {
  it('picks a newer customer email from another case in the same conversation', async () => {
    const { db, reads } = createFakeDb({ tables: baseTables() });
    const res = await loadEmailReplyParent(db, COMPANY_A, 'case-1', envOf({ CASES: 'email' }));

    expect(res).toEqual({
      data: {
        id: 'm2',
        provider_message_id: 'prov-2',
        email_subject: 'Re: Laddbox i garaget',
        text: 'Kan ni även sätta in spotlights i hallen?',
      },
      error: null,
    });
    // Live email part needs no feature_tests read, and once conversation lookup succeeds, no own-thread fallback read.
    expect(reads.map(r => r.table)).toEqual(['case_conversations', 'case_conversations', 'messages']);
  });

  it('picks the conversation latest customer email for a new case with no customer email of its own', async () => {
    const { db } = createFakeDb({ tables: baseTables() });
    const res = await loadEmailReplyParent(db, COMPANY_A, 'case-empty', envOf({ CASES: 'live' }));

    expect(res).toEqual({
      data: {
        id: 'm2',
        provider_message_id: 'prov-2',
        email_subject: 'Re: Laddbox i garaget',
        text: 'Kan ni även sätta in spotlights i hallen?',
      },
      error: null,
    });
  });

  it('avoids feature_tests read when CASES=email,test and TEST_COMPANY=true because email is already live', async () => {
    const { db, reads } = createFakeDb({ tables: baseTables() });
    const res = await loadEmailReplyParent(
      db,
      COMPANY_A,
      'case-empty',
      envOf({ CASES: 'email,test', TEST_COMPANY: 'true' }),
    );

    expect(res.data?.id).toBe('m2');
    expect(reads.map(r => r.table)).toEqual(['case_conversations', 'case_conversations', 'messages']);
  });

  it('respects test-company per-company gating when CASES=test and TEST_COMPANY=true', async () => {
    const tables = baseTables();
    tables['feature_tests'] = [{ company_id: COMPANY_A, flag: 'CASES_EMAIL' }];

    const ticked = createFakeDb({ tables });
    const resOn = await loadEmailReplyParent(
      ticked.db,
      COMPANY_A,
      'case-1',
      envOf({ CASES: 'test', TEST_COMPANY: 'true' }),
    );
    expect(resOn.data?.id).toBe('m2');
    expect(ticked.reads.map(r => r.table)).toEqual([
      'feature_tests',
      'case_conversations',
      'case_conversations',
      'messages',
    ]);

    // Another company without the tick never reads case_conversations.
    const unticked = createFakeDb({ tables });
    const resOff = await loadEmailReplyParent(
      unticked.db,
      COMPANY_B,
      'case-other-co',
      envOf({ CASES: 'test', TEST_COMPANY: 'true' }),
    );
    expect(resOff.data?.id).toBe('m-other-co');
    expect(unticked.reads.map(r => r.table)).toEqual(['feature_tests', 'messages']);
  });

  it('breaks sent_at ties deterministically by created_at desc then id desc', async () => {
    const tables = baseTables();
    tables['messages'] = [
      {
        id: 'm-a',
        company_id: COMPANY_A,
        thread_id: 'case-1',
        from: 'kund',
        channel: 'email',
        provider_message_id: 'prov-a',
        email_subject: 'A',
        text: 'First',
        sent_at: '2026-12-10T10:00:00Z',
        created_at: '2026-12-10T10:00:01Z',
      },
      {
        id: 'm-b',
        company_id: COMPANY_A,
        thread_id: 'case-2',
        from: 'kund',
        channel: 'email',
        provider_message_id: 'prov-b',
        email_subject: 'B',
        text: 'Second',
        sent_at: '2026-12-10T10:00:00Z',
        created_at: '2026-12-10T10:00:02Z',
      },
    ];
    const { db } = createFakeDb({ tables });
    const res = await loadEmailReplyParent(db, COMPANY_A, 'case-1', envOf({ CASES: 'email' }));

    expect(res.data?.id).toBe('m-b');
    expect(res.data?.provider_message_id).toBe('prov-b');
  });

  it('falls back to own thread when thread is not in case_conversations or is alone in its conversation', async () => {
    const tables = baseTables();
    tables['messages']!.push({
      id: 'm-solo',
      company_id: COMPANY_A,
      thread_id: 'solo-thread',
      from: 'kund',
      channel: 'email',
      provider_message_id: 'prov-solo',
      email_subject: 'Ensam tråd',
      text: 'Hej från ensam tråd.',
      sent_at: '2026-12-05T10:00:00Z',
      created_at: '2026-12-05T10:00:01Z',
    });

    const ungrouped = createFakeDb({ tables });
    const res1 = await loadEmailReplyParent(ungrouped.db, COMPANY_A, 'solo-thread', envOf({ CASES: 'email' }));
    expect(res1.data?.id).toBe('m-solo');
    expect(ungrouped.reads.map(r => r.table)).toEqual(['case_conversations', 'messages']);

    tables['case_conversations']!.push({
      company_id: COMPANY_A,
      thread_id: 'solo-thread',
      conversation_id: 'conv-solo',
    });
    const alone = createFakeDb({ tables });
    const res2 = await loadEmailReplyParent(alone.db, COMPANY_A, 'solo-thread', envOf({ CASES: 'email' }));
    expect(res2.data?.id).toBe('m-solo');
    expect(alone.reads.map(r => r.table)).toEqual(['case_conversations', 'case_conversations', 'messages']);
  });

  it.each([
    ['Postgres missing table (42P01)', { code: '42P01', message: 'relation does not exist' }],
    ['PostgREST missing table (PGRST205)', { code: 'PGRST205', message: 'Could not find table' }],
    ['generic DB error (XX000)', { code: 'XX000', message: 'internal error' }],
    ['thrown exception', 'throw' as const],
  ])('falls back cleanly to own thread on case_conversations %s', async (_label, err) => {
    const { db } = createFakeDb({
      tables: baseTables(),
      errors: { case_conversations: err },
    });
    const res = await loadEmailReplyParent(db, COMPANY_A, 'case-1', envOf({ CASES: 'email' }));

    expect(res.error).toBeNull();
    expect(res.data?.id).toBe('m1');
    expect(res.data?.provider_message_id).toBe('prov-1');
  });

  it('falls back cleanly to own thread when second case_conversations read or conversation messages read fails', async () => {
    const failSecondLookup = createFakeDb({
      tables: baseTables(),
      errors: {
        case_conversations: callIndex => (callIndex === 1 ? { code: 'XX000', message: 'timeout' } : null),
      },
    });
    const res1 = await loadEmailReplyParent(failSecondLookup.db, COMPANY_A, 'case-1', envOf({ CASES: 'email' }));
    expect(res1.error).toBeNull();
    expect(res1.data?.id).toBe('m1');

    const failConvMessages = createFakeDb({
      tables: baseTables(),
      errors: {
        messages: callIndex => (callIndex === 0 ? { code: 'XX000', message: 'timeout' } : null),
      },
    });
    const res2 = await loadEmailReplyParent(failConvMessages.db, COMPANY_A, 'case-1', envOf({ CASES: 'email' }));
    expect(res2.error).toBeNull();
    expect(res2.data?.id).toBe('m1');
  });

  it('returns null cleanly when no case in the conversation has a customer email with provider_message_id', async () => {
    const tables = baseTables();
    tables['messages'] = tables['messages']!.filter(m => m['company_id'] !== COMPANY_A || m['from'] !== 'kund' || m['provider_message_id'] === null);
    const { db } = createFakeDb({ tables });
    const res = await loadEmailReplyParent(db, COMPANY_A, 'case-1', envOf({ CASES: 'email' }));

    expect(res).toEqual({ data: null, error: null });
  });

  it('enforces tenant isolation: every query filters by company_id and ignores other companies', async () => {
    const tables = baseTables();
    // Even if another company somehow had a message with the same thread_id and a newer timestamp, company_id blocks it.
    tables['messages']!.push({
      id: 'm-hijack',
      company_id: COMPANY_B,
      thread_id: 'case-2',
      from: 'kund',
      channel: 'email',
      provider_message_id: 'prov-hijack',
      email_subject: 'Från annat företag',
      text: 'Ska aldrig läsas.',
      sent_at: '2026-12-30T10:00:00Z',
      created_at: '2026-12-30T10:00:01Z',
    });

    const { db, reads } = createFakeDb({ tables });
    const res = await loadEmailReplyParent(db, COMPANY_A, 'case-1', envOf({ CASES: 'email' }));

    expect(res.data?.id).toBe('m2');
    expect(res.data?.provider_message_id).toBe('prov-2');
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) {
      expect(read.filters).toContain(`company_id=${COMPANY_A}`);
    }
  });

  it('aligns MAILBOX_CHANGE_REPLY checks with the resolved conversation reply target', async () => {
    const tables = baseTables();
    // case-1 arrived at the old mailbox; case-2's newer email arrived at the current mailbox.
    tables['message_mailboxes'] = [
      { company_id: COMPANY_A, message_id: 'm1', mailbox_email: 'gammal@firma.se' },
      { company_id: COMPANY_A, message_id: 'm2', mailbox_email: 'ny@firma.se' },
    ];
    const { db } = createFakeDb({ tables });

    // Replying from case-1 while connected to ny@firma.se targets m2 (in ny@firma.se) -> no mailbox change needed.
    const parentForCase1 = await loadEmailReplyParent(db, COMPANY_A, 'case-1', envOf({ CASES: 'email' }));
    expect(parentForCase1.data?.id).toBe('m2');
    expect(mailboxChanged(await receivedMailbox(db, COMPANY_A, parentForCase1.data!.id), 'ny@firma.se')).toBe(false);

    // If only m1 (received at gammal@firma.se) exists and we reply from case-empty, target is m1 -> mailbox change detected.
    tables['messages'] = tables['messages']!.filter(m => m['id'] !== 'm2');
    const parentForEmpty = await loadEmailReplyParent(db, COMPANY_A, 'case-empty', envOf({ CASES: 'email' }));
    expect(parentForEmpty.data?.id).toBe('m1');
    expect(mailboxChanged(await receivedMailbox(db, COMPANY_A, parentForEmpty.data!.id), 'ny@firma.se')).toBe(true);
  });
});
