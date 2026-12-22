// IP-C (flag IP_NOTIFY_RULES, part email; plan C1.8): mailbox-lost reminders after 1, 3, 6, 11, 21 and 41 days.
import { describe, expect, it, vi } from 'vitest';
import { DAY_MS, connectionRemindersEnabled, dueStep, elapsedDays, reminderMail, stopReason } from '@/lib/connection-reminders';
import { definitelyNotSent, runConnectionReminders } from '@/lib/connection-reminders-worker.server';
import { cardMailText } from '@/lib/email-card';
import type { SystemEmailInput } from '@/lib/resend.server';

type Row = Record<string, unknown>;
const NOW = Date.parse('2026-12-21T07:00:00Z');
const daysAgo = (d: number) => new Date(NOW - d * DAY_MS).toISOString();
const ENV = { RESEND_NOTIFY_ENABLED: 'true', RESEND_API_KEY: 're_test', RESEND_FROM: 'estim <notiser@estim.se>', APP_URL: 'https://app.estim.se', IP_NOTIFY_RULES: 'email' };

describe('dueStep', () => {
  const lost = NOW - 0.5 * DAY_MS;
  it('follows 1, 3, 6, 11, 21 and 41 days (due 12 hours early, so a daily run is never a day late), then stops', () => {
    expect(dueStep(lost, [], lost + 0.4 * DAY_MS)).toBeNull();
    expect(dueStep(lost, [], lost + 0.5 * DAY_MS)).toBe(1);
    expect(dueStep(lost, [], lost + 1 * DAY_MS)).toBe(1);
    expect(dueStep(lost, [1], lost + 2 * DAY_MS)).toBeNull();
    expect(dueStep(lost, [1], lost + 3 * DAY_MS)).toBe(2);
    expect(dueStep(lost, [1, 2, 3, 4, 5], lost + 41 * DAY_MS)).toBe(6);
    expect(dueStep(lost, [1, 2, 3, 4, 5, 6], lost + 80 * DAY_MS)).toBeNull();
  });
  it('a missed run sends only the latest due step, never an earlier one afterwards', () => {
    expect(dueStep(lost, [1], lost + 12 * DAY_MS)).toBe(4);
    expect(dueStep(lost, [4], lost + 12 * DAY_MS)).toBeNull();
    expect(dueStep(lost, [4], lost + 21 * DAY_MS)).toBe(5);
  });
});

describe('elapsedDays', () => {
  it('states the whole days that actually passed, at least one', () => {
    expect(elapsedDays(NOW - 0.5 * DAY_MS, NOW)).toBe(1);
    expect(elapsedDays(NOW - 2.6 * DAY_MS, NOW)).toBe(3);
    expect(elapsedDays(NOW - 10.6 * DAY_MS, NOW)).toBe(11);
  });
});

describe('stopReason', () => {
  const base = { connection: { status: 'expired' }, disconnectedSince: false, company: { active: true }, owners: 1 };
  it('stops when reconnected or replaced, disconnected, inactive or deleted, or without an owner', () => {
    expect(stopReason(base)).toBeNull();
    expect(stopReason({ ...base, connection: { status: 'active' } })).toBe('reconnected');
    expect(stopReason({ ...base, connection: null })).toBe('reconnected');
    expect(stopReason({ ...base, disconnectedSince: true })).toBe('disconnected');
    expect(stopReason({ ...base, company: { active: false } })).toBe('inactive');
    expect(stopReason({ ...base, company: null })).toBe('inactive');
    expect(stopReason({ ...base, owners: 0 })).toBe('no_owner');
  });
});

describe('connectionRemindersEnabled', () => {
  it('needs the email part live, or the page while test companies are on', () => {
    expect(connectionRemindersEnabled({})).toBe(false);
    expect(connectionRemindersEnabled({ IP_NOTIFY_RULES: 'whatsapp' })).toBe(false);
    expect(connectionRemindersEnabled({ IP_NOTIFY_RULES: 'email' })).toBe(true);
    expect(connectionRemindersEnabled({ IP_NOTIFY_RULES: 'live' })).toBe(true);
    expect(connectionRemindersEnabled({ IP_NOTIFY_RULES: 'off', TEST_COMPANY: 'true' })).toBe(false);
    expect(connectionRemindersEnabled({ TEST_COMPANY: 'true' })).toBe(true);
  });
});

describe('reminderMail', () => {
  it('names the days, the mailbox and the company; the last one says so', () => {
    const m = reminderMail({ step: 3, days: 6, mailbox: 'info@firma.se', companyName: 'Hjo *Installation*', reconnectUrl: 'https://app.estim.se/kanaler' });
    const text = cardMailText({ ...m.card, appUrl: 'https://app.estim.se' });
    expect(m.subject).toBe('Påminnelse: E-postkopplingen i estim behöver förnyas');
    expect(text).toContain('avbruten i 6 dagar');
    expect(text).toContain('Brevlåda: info@firma.se');
    expect(text).toContain('Företag: Hjo Installation');
    expect(text).toContain('Koppla om e-posten: https://app.estim.se/kanaler');
    const last = reminderMail({ step: 6, days: 41, mailbox: '', companyName: null, reconnectUrl: 'https://app.estim.se/kanaler' });
    expect(last.subject).toBe('Sista påminnelsen: E-postkopplingen i estim behöver förnyas');
    expect(cardMailText({ ...last.card, appUrl: 'x' })).toContain('Det här är den sista påminnelsen.');
  });
});

/** In-memory tables with just the query operations the worker uses. */
class FakeDb {
  tables: Record<string, Row[]> = {
    audit_log: [], email_connections: [{ company_id: 'c1', status: 'expired', email: 'info@firma.se' }],
    companies: [{ id: 'c1', name: 'Hjo Installation', active: true }],
    company_members: [{ company_id: 'c1', user_id: 'u1', role: 'ägare' }, { company_id: 'c1', user_id: 'u2', role: 'användare' }],
  };
  auth = { admin: { getUserById: vi.fn() } };
  /** Like the unique index in docs/inbox/connection-reminders.sql: one reminder row per company, series and step. */
  uniqueClaims = true;
  ids = 0;
  from = (table: string) => {
    const preds: ((r: Row) => boolean)[] = [];
    let head = false, count = false, single = false;
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let row: Row = {}, patch: Row = {};
    const run = () => {
      const rows = this.tables[table]!;
      if (op === 'insert') {
        const a = row['after'] as Row | undefined;
        if (this.uniqueClaims && table === 'audit_log' && row['event'] === 'Koppla-om-påminnelse skickad' && (row['user_id'] ?? null) === null
          && rows.some(r => r['event'] === row['event'] && r['company_id'] === row['company_id'] && (r['user_id'] ?? null) === null
            && (r['after'] as Row)?.['series'] === a?.['series'] && (r['after'] as Row)?.['step'] === a?.['step'])) {
          return { data: null, error: { code: '23505' } };
        }
        const stored = { id: `a${++this.ids}`, ...row, created_at: new Date(NOW).toISOString() };
        rows.push(stored);
        return { data: { id: stored['id'] }, error: null };
      }
      if (op === 'update') { for (const r of rows.filter(r => preds.every(p => p(r)))) Object.assign(r, patch); return { data: null, error: null }; }
      if (op === 'delete') { this.tables[table] = rows.filter(r => !preds.every(p => p(r))); return { data: null, error: null }; }
      const found = rows.filter(r => preds.every(p => p(r)));
      if (single) return { data: found[0] ?? null, error: null };
      return { data: head ? null : found, error: null, count: count ? found.length : null };
    };
    const q: Record<string, unknown> = {
      select: (_c?: string, o?: { count?: string; head?: boolean }) => { count = !!o?.count; head = !!o?.head; return q; },
      eq: (c: string, v: unknown) => { preds.push(r => r[c] === v); return q; },
      is: (c: string, v: unknown) => { preds.push(r => (r[c] ?? null) === v); return q; },
      gte: (c: string, v: string) => { preds.push(r => String(r[c]) >= v); return q; },
      order: () => q, limit: () => q,
      insert: (r: Row) => { op = 'insert'; row = r; return q; },
      update: (p: Row) => { op = 'update'; patch = p; return q; },
      delete: () => { op = 'delete'; return q; },
      maybeSingle: async () => { single = true; return run(); },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  };
  lost(days: number) { this.tables['audit_log']!.push({ company_id: 'c1', event: 'Koppla-om-notis skickad', created_at: daysAgo(days), after: { state: 'expired' } }); }
}

function setup(env: Record<string, string> = ENV) {
  const db = new FakeDb();
  const sent: SystemEmailInput[] = [];
  const deps = {
    db: db as never, env, now: () => NOW,
    send: vi.fn(async (m: SystemEmailInput) => { sent.push(m); return 'id'; }),
    userEmails: vi.fn(async (ids: string[]) => ids.map(id => `${id}@firma.se`)),
  };
  return { db, sent, deps };
}

describe('runConnectionReminders', () => {
  it('sends the due step to the owners once, audited with its number', async () => {
    const { db, sent, deps } = setup();
    db.lost(3.2);
    expect(await runConnectionReminders(deps)).toMatchObject({ ready: true, reminders: 1, mails: 1 });
    expect(sent.map(m => m.to)).toEqual(['u1@firma.se']);
    expect(sent[0]!.text).toContain('avbruten i 3 dagar');
    expect(sent[0]!.idempotencyKey).toMatch(/:2:u1$/);
    const audit = db.tables['audit_log']!.filter(a => a['event'] === 'Koppla-om-påminnelse skickad');
    expect(audit).toEqual([expect.objectContaining({ after: { series: daysAgo(3.2), step: 2, transport: 'resend', mails: 1, sent: ['u1'] } })]);
    expect(await runConnectionReminders(deps)).toMatchObject({ reminders: 0, mails: 0 });
    expect(sent).toHaveLength(1);
  });

  it('nothing before the first day, and nothing after the sixth step', async () => {
    const early = setup();
    early.db.lost(0.4);
    expect(await runConnectionReminders(early.deps)).toMatchObject({ reminders: 0 });
    const done = setup();
    done.db.lost(42);
    done.db.tables['audit_log']!.push({ company_id: 'c1', event: 'Koppla-om-påminnelse skickad', created_at: daysAgo(1), after: { series: daysAgo(42), step: 6, sent: ['u1'], mails: 1 } });
    expect(await runConnectionReminders(done.deps)).toMatchObject({ reminders: 0 });
  });

  it('a new series (the connection worked in between) starts again from step 1', async () => {
    const { db, sent, deps } = setup();
    db.lost(30);
    db.tables['audit_log']!.push({ company_id: 'c1', event: 'Koppla-om-påminnelse skickad', created_at: daysAgo(9), after: { series: daysAgo(30), step: 5 } });
    db.lost(1.2);
    await runConnectionReminders(deps);
    expect(sent[0]!.text).toContain('avbruten i 1 dag.');
  });

  it('a step another run already claimed is not sent again', async () => {
    const { db, sent, deps } = setup();
    db.lost(3.2);
    db.tables['audit_log']!.push({ company_id: 'c1', event: 'Koppla-om-påminnelse skickad', created_at: daysAgo(1), after: { series: daysAgo(3.2), step: 2, sent: ['u1'], mails: 1 } });
    // Read as sent: nothing due.
    expect(await runConnectionReminders(deps)).toMatchObject({ reminders: 0 });
    // A claim that appears between the read and the insert hits the unique index.
    const race = setup();
    race.db.lost(3.2);
    const realFrom = race.db.from;
    race.db.from = (table: string) => {
      const q = realFrom(table) as Record<string, unknown>;
      const insert = q['insert'] as (r: Row) => unknown;
      q['insert'] = (r: Row) => { race.db.tables['audit_log']!.push({ company_id: 'c1', event: 'Koppla-om-påminnelse skickad', created_at: daysAgo(0), after: { series: daysAgo(3.2), step: 2 } }); return insert(r); };
      return q as never;
    };
    expect(await runConnectionReminders(race.deps)).toMatchObject({ reminders: 0, mails: 0 });
    expect(race.sent).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('an owner whose send failed gets the step on the next run, keyed by user id; the others not again', async () => {
    const { db, sent, deps } = setup();
    db.tables['company_members']!.push({ company_id: 'c1', user_id: 'u3', role: 'ägare' });
    db.lost(3.2);
    deps.send.mockImplementation(async (m: SystemEmailInput) => { if (m.to === 'u3@firma.se') throw new Error('resend_422'); sent.push(m); return 'id'; });
    expect(await runConnectionReminders(deps)).toMatchObject({ reminders: 1, mails: 1 });
    deps.send.mockImplementation(async (m: SystemEmailInput) => { sent.push(m); return 'id'; });
    expect(await runConnectionReminders(deps)).toMatchObject({ reminders: 0, mails: 1 });
    expect(sent.map(m => m.idempotencyKey!.split(':').slice(-2).join(':'))).toEqual(['2:u1', '2:u3']);
    const row = db.tables['audit_log']!.find(a => a['event'] === 'Koppla-om-påminnelse skickad')!;
    expect(row['after']).toMatchObject({ step: 2, mails: 2, sent: ['u1', 'u3'] });
    expect(await runConnectionReminders(deps)).toMatchObject({ mails: 0 });
  });

  it('the owners about to be mailed are in the claim while it sends; after a crash they are never mailed again', async () => {
    const { db, deps } = setup();
    db.lost(3.2);
    let atSend: unknown = null;
    deps.send.mockImplementation(async () => { atSend = (db.tables['audit_log']!.find(a => a['event'] === 'Koppla-om-påminnelse skickad')!['after'] as Row)['pending']; return 'id'; });
    await runConnectionReminders(deps);
    expect(atSend).toEqual(['u1']);
    expect(db.tables['audit_log']!.find(a => a['event'] === 'Koppla-om-påminnelse skickad')!['after']).not.toHaveProperty('pending');
    // A claim a crashed run left with its pending owners: an hour later they count as uncertain, not as free.
    const crashed = setup();
    crashed.db.tables['company_members']!.push({ company_id: 'c1', user_id: 'u3', role: 'ägare' });
    crashed.db.lost(3.2);
    crashed.db.tables['audit_log']!.push({ id: 'x', company_id: 'c1', event: 'Koppla-om-påminnelse skickad', created_at: new Date(NOW - 2 * 3_600_000).toISOString(), after: { series: daysAgo(3.2), step: 2, pending: ['u1'] } });
    expect(await runConnectionReminders(crashed.deps)).toMatchObject({ mails: 1 });
    expect(crashed.sent.map(m => m.to)).toEqual(['u3@firma.se']);
    expect(crashed.db.tables['audit_log']!.find(a => a['id'] === 'x')!['after']).toMatchObject({ sent: ['u3'], uncertain: ['u1'] });
  });

  it('a claim left without its recipient list (crash, failed release) is retried after an hour, not before', async () => {
    const fresh = setup();
    fresh.db.lost(3.2);
    fresh.db.tables['audit_log']!.push({ id: 'x', company_id: 'c1', event: 'Koppla-om-påminnelse skickad', created_at: new Date(NOW - 10 * 60_000).toISOString(), after: { series: daysAgo(3.2), step: 2 } });
    expect(await runConnectionReminders(fresh.deps)).toMatchObject({ mails: 0 });
    const stale = setup();
    stale.db.lost(3.2);
    stale.db.tables['audit_log']!.push({ id: 'x', company_id: 'c1', event: 'Koppla-om-påminnelse skickad', created_at: new Date(NOW - 2 * 3_600_000).toISOString(), after: { series: daysAgo(3.2), step: 2 } });
    expect(await runConnectionReminders(stale.deps)).toMatchObject({ mails: 1 });
    expect(stale.db.tables['audit_log']!.find(a => a['id'] === 'x')!['after']).toMatchObject({ step: 2, mails: 1, sent: ['u1'] });
  });

  it('a member\'s own audit rows neither block nor fake a reminder or a series', async () => {
    const { db, sent, deps } = setup();
    db.lost(3.2);
    for (const step of [2, 3, 4, 5, 6]) {
      db.tables['audit_log']!.push({ company_id: 'c1', user_id: 'u2', event: 'Koppla-om-påminnelse skickad', created_at: daysAgo(0.1), after: { series: daysAgo(3.2), step, sent: ['u1'], mails: 1 } });
    }
    expect(await runConnectionReminders(deps)).toMatchObject({ reminders: 1, mails: 1 });
    expect(sent[0]!.text).toContain('avbruten i 3 dagar');
    const forged = setup();
    forged.db.tables['audit_log']!.push({ company_id: 'c1', user_id: 'u2', event: 'Koppla-om-notis skickad', created_at: daysAgo(3.2) });
    expect(await runConnectionReminders(forged.deps)).toMatchObject({ reminders: 0, mails: 0 });
  });

  it('a send Resend may have accepted (timeout, 5xx) keeps the claim and is never sent again', async () => {
    expect([new Error('resend_422'), new Error('resend_429'), new Error('resend_invalid_to')].map(definitelyNotSent)).toEqual([true, true, true]);
    expect([new Error('resend_500'), new Error('resend_409'), new Error('resend_no_id'), new Error('The operation was aborted due to timeout')].map(definitelyNotSent)).toEqual([false, false, false, false]);
    const { db, deps } = setup();
    db.lost(3.2);
    deps.send.mockRejectedValue(new Error('resend_502'));
    expect(await runConnectionReminders(deps)).toMatchObject({ reminders: 0, mails: 0 });
    expect(deps.send).toHaveBeenCalledTimes(1);
    const row = db.tables['audit_log']!.find(a => a['event'] === 'Koppla-om-påminnelse skickad')!;
    expect(row['after']).toMatchObject({ step: 2, mails: 0, sent: [], uncertain: ['u1'] });
    deps.send.mockReset();
    deps.send.mockResolvedValue('id');
    expect(await runConnectionReminders(deps)).toMatchObject({ mails: 0 });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it('a reminder that reached nobody for sure gives its step back for the next run; a 409 counts as sent', async () => {
    const { db, deps } = setup();
    db.lost(3.2);
    deps.send.mockRejectedValue(new Error('resend_422'));
    expect(await runConnectionReminders(deps)).toMatchObject({ reminders: 0, mails: 0 });
    expect(deps.send).toHaveBeenCalledTimes(2);
    expect(db.tables['audit_log']!.some(a => a['event'] === 'Koppla-om-påminnelse skickad')).toBe(false);
    deps.send.mockReset();
    deps.send.mockRejectedValue(new Error('resend_409'));
    expect(await runConnectionReminders(deps)).toMatchObject({ reminders: 1, mails: 1 });
  });

  it.each([
    ['reconnected', (db: FakeDb) => { db.tables['email_connections']![0]!['status'] = 'active'; }],
    ['reconnected', (db: FakeDb) => { db.tables['email_connections'] = []; }],
    ['disconnected', (db: FakeDb) => { db.tables['audit_log']!.push({ company_id: 'c1', event: 'E-post frånkopplad', created_at: daysAgo(0.1) }); }],
    ['inactive', (db: FakeDb) => { db.tables['companies']![0]!['active'] = false; }],
    ['inactive', (db: FakeDb) => { db.tables['companies'] = []; }],
    ['no_owner', (db: FakeDb) => { db.tables['company_members'] = [{ company_id: 'c1', user_id: 'u2', role: 'användare' }]; }],
  ] as const)('stops at send time: %s', async (why, change) => {
    const { db, sent, deps } = setup();
    db.lost(6.5);
    change(db);
    const res = await runConnectionReminders(deps);
    expect(res.stopped[why]).toBe(1);
    expect(sent).toHaveLength(0);
    expect(db.tables['audit_log']!.some(a => a['event'] === 'Koppla-om-påminnelse skickad')).toBe(false);
  });

  it('only for companies the flag covers for email; reads nothing more without a series', async () => {
    const off = setup({ ...ENV, IP_NOTIFY_RULES: 'whatsapp' });
    off.db.lost(3.2);
    expect(await runConnectionReminders(off.deps)).toMatchObject({ reminders: 0 });
    expect(off.sent).toHaveLength(0);
    const none = setup();
    const from = vi.spyOn(none.db, 'from');
    await runConnectionReminders(none.deps);
    expect(from.mock.calls.map(c => c[0])).toEqual(['audit_log']);
  });

  it('does nothing without Resend', async () => {
    const { db, deps } = setup({ ...ENV, RESEND_NOTIFY_ENABLED: 'false' });
    db.lost(3.2);
    expect(await runConnectionReminders(deps)).toMatchObject({ ready: false, reason: 'resend_off' });
  });
});
