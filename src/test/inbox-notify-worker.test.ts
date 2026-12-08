import { describe, expect, it, vi } from 'vitest';
import { runInboxNotify } from '@/lib/inbox-notify-worker.server';
import type { SystemEmailInput } from '@/lib/resend.server';

type Row = Record<string, unknown>;
const NOW = Date.parse('2026-12-08T10:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const ENV = { RESEND_NOTIFY_ENABLED: 'true', RESEND_API_KEY: 're_test', RESEND_FROM: 'estim <notiser@estim.se>', APP_URL: 'https://app.estim.se' };
const MARKER = 'HEMLIG-KUNDTEXT-Svartbäcksgatan-18';

/** In-memory tables with just the query operations the worker uses. */
class FakeDb {
  tables: Record<string, Row[]> = {
    inbox_notices: [], messages: [], threads: [], drafts: [], ai_jobs: [], audit_log: [],
    companies: [{ id: 'c1', name: 'Hjo Installation' }, { id: 'c2', name: 'Bygg AB' }],
    company_members: [{ company_id: 'c1', user_id: 'u1' }, { company_id: 'c1', user_id: 'u2' }, { company_id: 'c2', user_id: 'u3' }],
  };
  missing = new Set<string>();
  auth = { admin: { getUserById: vi.fn() } };

  from(table: string) {
    const preds: ((r: Row) => boolean)[] = [];
    let op: 'select' | 'delete' | 'upsert' = 'select';
    let head = false, count = false, single = false, upsertRows: Row[] = [];
    const db = this;
    const run = () => {
      if (db.missing.has(table)) return { data: null, error: { code: '42P01' }, count: null };
      const rows = db.tables[table]!;
      if (op === 'delete') { db.tables[table] = rows.filter(r => !preds.every(p => p(r))); return { data: null, error: null }; }
      if (op === 'upsert') {
        const inserted = upsertRows.filter(r => !rows.some(x => x['message_id'] === r['message_id']));
        rows.push(...inserted.map(r => ({ ...r, created_at: new Date(NOW).toISOString() })));
        return { data: inserted.map(r => ({ message_id: r['message_id'] })), error: null };
      }
      const found = rows.filter(r => preds.every(p => p(r)));
      if (single) return { data: found[0] ?? null, error: null };
      return { data: head ? null : found, error: null, count: count ? found.length : null };
    };
    const q: Record<string, unknown> = {
      select: (_c?: string, o?: { count?: string; head?: boolean }) => { count = !!o?.count; head = !!o?.head; return q; },
      eq: (c: string, v: unknown) => { preds.push(r => r[c] === v); return q; },
      neq: (c: string, v: unknown) => { preds.push(r => r[c] !== v); return q; },
      in: (c: string, v: unknown[]) => { preds.push(r => v.includes(r[c])); return q; },
      gte: (c: string, v: string) => { preds.push(r => String(r[c]) >= v); return q; },
      lt: (c: string, v: string) => { preds.push(r => String(r[c]) < v); return q; },
      order: () => q, limit: () => q,
      delete: () => { op = 'delete'; return q; },
      upsert: (rows: Row[]) => { op = 'upsert'; upsertRows = rows; return q; },
      insert: async (row: Row) => { db.tables[table]!.push({ ...row, created_at: new Date(NOW).toISOString() }); return { error: null }; },
      maybeSingle: async () => { single = true; return run(); },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  }

  /** A thread with one customer message and an AI job bound to it. */
  thread(id: string, o: { company?: string; channel?: string; at?: number; job?: string | null; jobAt?: number; draft?: string; pending?: boolean; providerId?: string } = {}) {
    const company = o.company ?? 'c1', channel = o.channel ?? 'email', at = ago(o.at ?? 5);
    this.tables['threads']!.push({ id, company_id: company, pending_sender: o.pending ? { email: null } : null });
    this.tables['drafts']!.push({ thread_id: id, text: o.draft ?? `Förslag: ${MARKER}` });
    this.tables['messages']!.push({ id: `m-${id}`, company_id: company, thread_id: id, channel, from: 'kund', text: MARKER, email_subject: MARKER, created_at: at, provider_message_id: o.providerId ?? null });
    if (o.job !== null) this.tables['ai_jobs']!.push({ incoming_message_id: `m-${id}`, state: o.job ?? 'done', updated_at: ago(o.jobAt ?? 3) });
  }
}

function setup() {
  const db = new FakeDb();
  const sent: SystemEmailInput[] = [];
  const deps = {
    db: db as never, env: ENV, now: () => NOW,
    send: vi.fn(async (m: SystemEmailInput) => { sent.push(m); return 'id'; }),
    userEmails: vi.fn(async (ids: string[]) => ids.map(id => `${id}@kund.se`).concat('notiser@estim.se')),
  };
  return { db, sent, deps };
}

describe('runInboxNotify', () => {
  it('does nothing without Resend, and reports a missing table', async () => {
    const { db, deps } = setup();
    db.thread('t1');
    expect(await runInboxNotify({ ...deps, env: {} })).toMatchObject({ ready: false, reason: 'resend_off' });
    db.missing.add('inbox_notices');
    expect(await runInboxNotify(deps)).toMatchObject({ ready: false, reason: 'table_missing' });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it('notifies a WhatsApp message with a draft, once, to every user except the system address', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1', { channel: 'wa' });
    const first = await runInboxNotify(deps);
    expect(first).toMatchObject({ ready: true, notified: 1, mails: 2 });
    expect(sent.map(m => m.to)).toEqual(['u1@kund.se', 'u2@kund.se']);
    expect(sent[0]!.subject).toBe('Nytt svarsutkast väntar på dig');
    expect(sent[0]!.text).toContain('via WhatsApp');
    expect(db.tables['inbox_notices']).toEqual([expect.objectContaining({ message_id: 'm-t1', kind: 'draft', company_id: 'c1' })]);
    expect(db.tables['audit_log']).toEqual([expect.objectContaining({ event: 'Notis skickad', after: expect.objectContaining({ thread_id: 't1', source: 'inbox_notify' }) })]);

    expect(await runInboxNotify(deps)).toMatchObject({ notified: 0, mails: 0 });
    expect(sent).toHaveLength(2);
  });

  it('never puts customer text, subject or draft text in the mail', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1');
    await runInboxNotify(deps);
    for (const m of sent) expect(`${m.subject}${m.html}${m.text}`).not.toContain(MARKER);
  });

  it('gives no_draft when the AI failed and review for an unverified sender', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1', { job: 'failed', company: 'c1' });
    db.thread('t2', { company: 'c2', providerId: 'p-2' });
    db.tables['audit_log']!.push({ company_id: 'c2', event: 'Overifierad avsändare', created_at: ago(5), after: { thread_id: 't2', provider_message_id: 'p-2' } });
    await runInboxNotify(deps);
    expect(sent.find(m => m.to === 'u1@kund.se')!.subject).toBe('Nytt meddelande – inget utkast kunde skapas');
    expect(sent.find(m => m.to === 'u3@kund.se')!.subject).toBe('Nytt meddelande att granska i estim');
  });

  it('gives review for a quarantined sender', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1', { pending: true });
    await runInboxNotify(deps);
    expect(sent[0]!.subject).toBe('Nytt meddelande att granska i estim');
  });

  it('waits for a running AI job, then gives up after 10 minutes', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1', { job: 'running', at: 4, jobAt: 0 });
    expect(await runInboxNotify(deps)).toMatchObject({ notified: 0 });
    expect(db.tables['inbox_notices']).toHaveLength(0);
    db.tables['messages']![0]!['created_at'] = ago(10);
    await runInboxNotify(deps);
    expect(sent[0]!.subject).toBe('Nytt meddelande – inget utkast kunde skapas');
  });

  it('records but does not mail what the email pipeline notified or someone answered', async () => {
    const { db, deps } = setup();
    db.thread('t1');
    db.tables['audit_log']!.push({ company_id: 'c1', event: 'Notis skickad', created_at: ago(2), after: { thread_id: 't1', key: 'job' } });
    db.thread('t2');
    db.tables['messages']!.push({ id: 'out', company_id: 'c1', thread_id: 't2', channel: 'wa', from: 'ai', created_at: ago(1) });
    expect(await runInboxNotify(deps)).toMatchObject({ notified: 0, mails: 0, recorded: 2 });
    expect(db.tables['inbox_notices']!.map(r => r['kind']).sort()).toEqual(['answered', 'covered']);
    expect(deps.send).not.toHaveBeenCalled();
  });

  it('sends one summary mail per company for several threads', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1');
    db.thread('t2', { job: 'failed' });
    await runInboxNotify(deps);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.subject).toBe('2 nya meddelanden i estim');
    expect(sent[0]!.text).toContain('1 utkast att godkänna · 1 utan utkast');
  });

  it('skips SMS and Samtal, and messages older than an hour', async () => {
    const { db, deps } = setup();
    db.thread('t1', { channel: 'sms' });
    db.thread('t2', { channel: 'samtal' });
    db.thread('t3', { at: 61 });
    expect(await runInboxNotify(deps)).toMatchObject({ notified: 0, recorded: 0 });
  });

  it('respects the hourly cap shared with the email pipeline and retries later', async () => {
    const { db, deps } = setup();
    for (let i = 0; i < 20; i++) db.tables['audit_log']!.push({ company_id: 'c1', event: 'Notis skickad', created_at: ago(30), after: { thread_id: `old${i}` } });
    db.thread('t1');
    expect(await runInboxNotify(deps)).toMatchObject({ notified: 0 });
    expect(db.tables['inbox_notices']).toHaveLength(0);
  });

  it('does not send twice when another run claimed the message first', async () => {
    const { db, deps } = setup();
    db.thread('t1');
    const realFrom = db.from.bind(db);
    db.from = (table: string) => {
      if (table === 'inbox_notices' && db.tables['inbox_notices']!.length === 0) {
        const q = realFrom(table) as Record<string, unknown>;
        const upsert = q['upsert'] as (rows: Row[]) => unknown;
        q['upsert'] = (rows: Row[]) => { db.tables['inbox_notices']!.push({ message_id: 'm-t1', kind: 'draft', created_at: ago(0) }); return upsert(rows); };
        return q;
      }
      return realFrom(table);
    };
    expect(await runInboxNotify(deps)).toMatchObject({ notified: 0, mails: 0 });
  });

  it('removes handled rows older than 30 days', async () => {
    const { db, deps } = setup();
    db.tables['inbox_notices']!.push({ message_id: 'old', created_at: ago(31 * 24 * 60) }, { message_id: 'new', created_at: ago(60) });
    await runInboxNotify(deps);
    expect(db.tables['inbox_notices']!.map(r => r['message_id'])).toEqual(['new']);
  });
});
