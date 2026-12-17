import { describe, expect, it, vi } from 'vitest';
import { runInboxNotify } from '@/lib/inbox-notify-worker.server';
import type { SystemEmailInput } from '@/lib/resend.server';
import { CASE_CHOICE_WAIT } from '../../supabase/functions/_shared/case-reply';

type Row = Record<string, unknown>;
const NOW = Date.parse('2026-12-08T10:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const ENV = { RESEND_NOTIFY_ENABLED: 'true', RESEND_API_KEY: 're_test', RESEND_FROM: 'estim <notiser@estim.se>', APP_URL: 'https://app.estim.se' };
const SECRET = 'Svartbäcksgatan 18';

/** In-memory tables with just the query operations the worker uses. */
class FakeDb {
  tables: Record<string, Row[]> = {
    inbox_notices: [], inbox_notify_heartbeat: [], messages: [], threads: [], drafts: [], ai_jobs: [], audit_log: [],
    quotes: [], customers: [], case_conversations: [], case_choices: [],
    companies: [{ id: 'c1', name: 'Hjo Installation' }, { id: 'c2', name: 'Bygg AB' }],
    company_members: [
      { company_id: 'c1', user_id: 'u1', role: 'ägare' }, { company_id: 'c1', user_id: 'u2', role: 'användare' },
      { company_id: 'c1', user_id: 'sys', role: 'användare' }, { company_id: 'c2', user_id: 'u3', role: 'ägare' },
    ],
  };
  missing = new Set<string>();
  auth = { admin: { getUserById: vi.fn() } };

  from = (table: string) => {
    const preds: ((r: Row) => boolean)[] = [];
    let op: 'select' | 'delete' | 'upsert' = 'select';
    let head = false, count = false, single = false, upsertRows: Row[] = [];
    const run = () => {
      if (this.missing.has(table)) return { data: null, error: { code: '42P01' }, count: null };
      const rows = this.tables[table]!;
      if (op === 'delete') { this.tables[table] = rows.filter(r => !preds.every(p => p(r))); return { data: null, error: null }; }
      if (op === 'upsert') {
        if (table === 'inbox_notify_heartbeat') { this.tables[table] = upsertRows; return { data: null, error: null }; }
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
      upsert: (rows: Row | Row[]) => { op = 'upsert'; upsertRows = Array.isArray(rows) ? rows : [rows]; return q; },
      insert: async (row: Row) => { this.tables[table]!.push({ ...row, created_at: new Date(NOW).toISOString() }); return { error: null }; },
      maybeSingle: async () => { single = true; return run(); },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  };

  /** A conversation with one customer message, a customer, a quote and an AI job bound to the message. */
  thread(id: string, o: { company?: string; channel?: string; at?: number; job?: string | null; jobAt?: number; draft?: string; pending?: Row; providerId?: string } = {}) {
    const company = o.company ?? 'c1', channel = o.channel ?? 'email', at = ago(o.at ?? 5);
    this.tables['customers']!.push({ id: `k-${id}`, company_id: company, name: 'Karin Svensson', address: SECRET, place: 'Umeå' });
    this.tables['threads']!.push({ id, company_id: company, customer_id: `k-${id}`, job: 'Riva vägg', place: null, pending_sender: o.pending ?? null, interpretation: { unclear: ['Är väggen bärande?'] } });
    this.tables['drafts']!.push({ thread_id: id, text: o.draft ?? 'Hej Karin! Här är vårt förslag.' });
    this.tables['quotes']!.push(
      { thread_id: id, company_id: company, version: 1, add_on: false, lines: [{ t: 'Gammal rad', q: 1, u: 'st', p: 1 }] },
      { thread_id: id, company_id: company, version: 2, add_on: false, owners: 1, lines: [{ t: 'Rivning av vägg', typ: 'arbete', q: 12, u: 'h', p: 650, rot: true }] },
    );
    this.tables['messages']!.push({ id: `m-${id}`, company_id: company, thread_id: id, channel, from: 'kund', text: `Hej! Se https://evil.example/x om väggen.`, created_at: at, provider_message_id: o.providerId ?? null });
    if (o.job !== null) this.tables['ai_jobs']!.push({ incoming_message_id: `m-${id}`, state: o.job ?? 'done', updated_at: ago(o.jobAt ?? 3) });
  }
}

function setup() {
  const db = new FakeDb();
  const sent: SystemEmailInput[] = [];
  const deps = {
    db: db as never, env: ENV, now: () => NOW,
    send: vi.fn(async (m: SystemEmailInput) => { sent.push(m); return 'id'; }),
    userEmails: vi.fn(async (ids: string[]) => ids.map(id => (id === 'sys' ? 'notiser@estim.se' : `${id}@kund.se`))),
  };
  return { db, sent, deps };
}

describe('runInboxNotify', () => {
  it('does nothing without Resend, and reports a missing table', async () => {
    const { db, deps } = setup();
    db.thread('t1');
    expect(await runInboxNotify({ ...deps, env: {} })).toMatchObject({ ready: false, reason: 'resend_off' });
    db.missing.add('inbox_notify_heartbeat');
    expect(await runInboxNotify(deps)).toMatchObject({ ready: false, reason: 'table_missing' });
    db.missing.add('inbox_notices');
    expect(await runInboxNotify(deps)).toMatchObject({ ready: false, reason: 'table_missing' });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it('records a heartbeat on every run, also with nothing to send', async () => {
    const { db, deps } = setup();
    await runInboxNotify(deps);
    expect(db.tables['inbox_notify_heartbeat']).toEqual([{ id: true, last_run_at: new Date(NOW).toISOString() }]);
  });

  it('mails a WhatsApp draft once, with the full template and a link to the conversation', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1', { channel: 'wa' });
    expect(await runInboxNotify(deps)).toMatchObject({ ready: true, notified: 1, mails: 2 });
    expect(sent.map(m => m.to)).toEqual(['u1@kund.se', 'u2@kund.se']);
    const mail = sent[0]!;
    expect(mail.subject).toBe('Ny offertförfrågan: Riva vägg, Svartbäcksgatan 18');
    expect(mail.text).toContain('Karin Svensson · via WhatsApp');
    expect(mail.text).toContain('Rivning av vägg, 12 h: 7 800 kr');
    expect(mail.text).not.toContain('Gammal rad');
    expect(mail.text).toContain('Att kontrollera: Är väggen bärande?');
    expect(mail.html).toContain('https://app.estim.se/inkorg?konversation=t1');
    expect(mail.text).toContain('OBS: Meddelandet innehåller en länk.');
    expect(mail.html).toContain('>https://evil.example/x</a>');
    expect(mail.text).toContain('du är ägare i Hjo Installation');
    expect(sent[1]!.text).toContain('du är användare i Hjo Installation');
    expect(db.tables['inbox_notices']).toEqual([expect.objectContaining({ message_id: 'm-t1', kind: 'draft', company_id: 'c1' })]);
    expect(db.tables['audit_log']).toEqual([expect.objectContaining({ event: 'Notis skickad', after: expect.objectContaining({ thread_id: 't1', source: 'inbox_notify' }) })]);

    expect(await runInboxNotify(deps)).toMatchObject({ notified: 0, mails: 0 });
    expect(sent).toHaveLength(2);
  });

  it('sends one mail per conversation, never a bundle', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1');
    db.thread('t2', { job: 'failed' });
    await runInboxNotify(deps);
    const toOwner = sent.filter(m => m.to === 'u1@kund.se');
    expect(toOwner.map(m => m.subject)).toEqual([
      'Ny offertförfrågan: Riva vägg, Svartbäcksgatan 18',
      'Ny offertförfrågan: Riva vägg, Svartbäcksgatan 18 – inget utkast',
    ]);
    expect(toOwner[0]!.html).toContain('konversation=t1');
    expect(toOwner[1]!.html).toContain('konversation=t2');
  });

  it('carries no customer content for an unverified sender or a sender to approve', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1', { providerId: 'p-1' });
    db.tables['audit_log']!.push({ company_id: 'c1', event: 'Overifierad avsändare', created_at: ago(5), after: { thread_id: 't1', provider_message_id: 'p-1' } });
    db.thread('t2', { company: 'c2', pending: { source: 'form', name: 'Karin' } });
    await runInboxNotify(deps);
    expect(sent.find(m => m.to === 'u1@kund.se')!.subject).toBe('Nytt meddelande att granska i estim');
    expect(sent.find(m => m.to === 'u3@kund.se')!.subject).toBe('Ny avsändare att godkänna i estim');
    for (const m of sent) expect(`${m.subject}${m.html}${m.text}`).not.toMatch(/Karin|Svartbäcksgatan|Riva vägg|7 800/);
  });

  it('waits for a running AI job, then gives up after 4 minutes', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1', { job: 'running', at: 3, jobAt: 0 });
    expect(await runInboxNotify(deps)).toMatchObject({ notified: 0 });
    expect(db.tables['inbox_notices']).toHaveLength(0);
    db.tables['messages']![0]!['created_at'] = ago(4);
    await runInboxNotify(deps);
    expect(sent[0]!.subject).toContain('– inget utkast');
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

  it('writes a later message in a known conversation as a new message, not a new request', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1');
    db.tables['messages']!.push({ id: 'old', company_id: 'c1', thread_id: 't1', channel: 'email', from: 'kund', text: 'första', created_at: ago(2 * 24 * 60) });
    await runInboxNotify(deps);
    expect(sent[0]!.subject).toBe('Nytt meddelande från Karin Svensson');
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
    for (let i = 0; i < 19; i++) db.tables['audit_log']!.push({ company_id: 'c1', event: 'Notis skickad', created_at: ago(30), after: { thread_id: `old${i}` } });
    db.thread('t1');
    db.thread('t2');
    expect(await runInboxNotify(deps)).toMatchObject({ notified: 1 });
    expect(db.tables['inbox_notices']).toHaveLength(1);
  });

  it('does not send twice when another run claimed the message first', async () => {
    const { db, deps } = setup();
    db.thread('t1');
    const realFrom = db.from;
    db.from = (table: string) => {
      const q = realFrom(table) as Record<string, unknown>;
      if (table === 'inbox_notices') {
        const upsert = q['upsert'] as (rows: Row[]) => unknown;
        q['upsert'] = (rows: Row[]) => { db.tables['inbox_notices']!.push({ message_id: 'm-t1', kind: 'draft', created_at: ago(0) }); return upsert(rows); };
      }
      return q;
    };
    expect(await runInboxNotify(deps)).toMatchObject({ notified: 0, mails: 0 });
  });

  it('removes handled rows older than 30 days', async () => {
    const { db, deps } = setup();
    db.tables['inbox_notices']!.push({ message_id: 'old', created_at: ago(31 * 24 * 60) }, { message_id: 'new', created_at: ago(60) });
    await runInboxNotify(deps);
    expect(db.tables['inbox_notices']!.map(r => r['message_id'])).toEqual(['new']);
  });

  it('does not treat a system notice (from=sys) as a company reply', async () => {
    const { db, deps, sent } = setup();
    db.thread('t1');
    db.tables['messages']!.push({ id: 'sys-1', company_id: 'c1', thread_id: 't1', from: 'sys', channel: null, created_at: ago(1), text: 'Kunden godkände Offert #1004' });
    const res = await runInboxNotify(deps);
    expect(res).toMatchObject({ ready: true, notified: 1 });
    expect(sent.length).toBeGreaterThan(0);
  });
});

describe('runInboxNotify price gap (PRICE_GAP_BOX)', () => {
  const gapThread = (db: FakeDb, id: string, channel: string, over: Row = {}) => {
    db.thread(id, { channel, draft: '' });
    Object.assign(db.tables['drafts']!.find(d => d['thread_id'] === id)!, { warnings: ['Pris saknas: Installation av vägguttag'], edited: false, ...over });
    db.tables['threads']!.find(t => t['id'] === id)!['interpretation'] = { items: [{ moment_id: null, moment_name: 'Installation av vägguttag', quantity: 4, unit: 'st' }] };
  };
  const run = async (flag: string | undefined, channel: string, over: Row = {}) => {
    const { db, sent, deps } = setup();
    gapThread(db, 't1', channel, over);
    const selects: string[] = [];
    const from = db.from;
    db.from = (table: string) => {
      const q = from(table) as { select: (c?: string, o?: never) => unknown };
      const select = q.select;
      q.select = (c?: string, o?: never) => { if (table === 'drafts') selects.push(String(c)); return select(c, o); };
      return q as never;
    };
    await runInboxNotify({ ...deps, env: flag === undefined ? ENV : { ...ENV, PRICE_GAP_BOX: flag } });
    return { db, sent, selects };
  };
  const PRICE = 'estim efterfrågar ett pris för att kunna svara Karin';

  it.each([
    [undefined, 'email', false], [undefined, 'wa', false], ['off', 'email', false], ['off', 'wa', false],
    ['email', 'email', true], ['email', 'wa', false], ['whatsapp', 'wa', true], ['whatsapp', 'email', false],
    ['email,whatsapp', 'email', true], ['email,whatsapp', 'wa', true], ['email,whatsapp', 'form', false],
  ] as const)('flag %s, channel %s: price notice %s', async (flag, channel, expected) => {
    const { sent } = await run(flag, channel);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.subject === PRICE).toBe(expected);
    if (!expected) expect(sent[0]!.subject).toContain('inget utkast');
  });

  it('reads the draft exactly as before while the flag is unset or off', async () => {
    expect((await run(undefined, 'email')).selects).toEqual(['thread_id,text']);
    expect((await run('off', 'email')).selects).toEqual(['thread_id,text']);
    expect((await run('email', 'email')).selects).toEqual(['thread_id,text,warnings,edited']);
  });

  it('stores the claim as no_draft, records price_gap in the event, and mails the items with quantity and the link', async () => {
    const { db, sent } = await run('email', 'email');
    expect(db.tables['inbox_notices']!.map(r => r['kind'])).toEqual(['no_draft']);
    expect(db.tables['audit_log']!.map(r => (r['after'] as Row)['kind'])).toEqual(['price_gap']);
    expect(sent[0]!.text).toContain('Installation av vägguttag: 4 st');
    expect(sent[0]!.text).toContain('Kund: Karin Svensson');
    expect(sent[0]!.text).toContain('Lägg till pris: [REDACTED]/inkorg?konversation=t1'.replace('[REDACTED]', ENV.APP_URL));
  });

  it('sends it once: a second run mails nothing', async () => {
    const { db, sent, deps } = setup();
    gapThread(db, 't1', 'email');
    const env = { ...ENV, PRICE_GAP_BOX: 'email' };
    await runInboxNotify({ ...deps, env });
    await runInboxNotify({ ...deps, env });
    expect(sent).toHaveLength(2);
  });

  it('gives the ordinary no-draft notice when a person touched the draft, no name is saved, or the AI failed', async () => {
    expect((await run('email', 'email', { edited: true })).sent[0]!.subject).toContain('inget utkast');
    expect((await run('email', 'email', { warnings: ['Kontrollera adressen'] })).sent[0]!.subject).toContain('inget utkast');
    const { db, sent, deps } = setup();
    gapThread(db, 't1', 'email');
    db.tables['ai_jobs']![0]!['state'] = 'failed';
    await runInboxNotify({ ...deps, env: { ...ENV, PRICE_GAP_BOX: 'email' } });
    expect(sent[0]!.subject).toContain('inget utkast');
  });

  it('keeps the sender check first: an unverified sender gets no price notice', async () => {
    const { db, sent, deps } = setup();
    gapThread(db, 't1', 'email');
    db.tables['threads']![0]!['pending_sender'] = { source: 'unverified' };
    await runInboxNotify({ ...deps, env: { ...ENV, PRICE_GAP_BOX: 'email' } });
    expect(sent[0]!.subject).toBe('Nytt meddelande att granska i estim');
    expect(sent[0]!.text).not.toContain('vägguttag');
  });
});

describe('runInboxNotify price choice (QUOTE_KEEP_EDITS)', () => {
  const conflict = { name: 'Golvvärme', hand: { t: 'Golvvärme (Ej i prislista)', typ: 'arbete', q: 1, u: 'st', p: 900, rot: false },
    list: [{ t: 'Golvvärme', typ: 'arbete', q: 2, u: 'h', p: 500, rot: true }, { t: 'Golvvärme · material', typ: 'material', q: 1, u: 'st', p: 250, rot: false }] };
  const run = async (flag: string | undefined, channel: string, over: Row = {}) => {
    const { db, sent, deps } = setup();
    db.thread('t1', { channel, draft: '' });
    Object.assign(db.tables['drafts']!.find(d => d['thread_id'] === 't1')!, { warnings: ['Välj pris: Golvvärme'], edited: false, ...over });
    db.tables['threads']!.find(t => t['id'] === 't1')!['interpretation'] = { items: [], price_conflicts: [conflict] };
    await runInboxNotify({ ...deps, env: flag === undefined ? ENV : { ...ENV, QUOTE_KEEP_EDITS: flag } });
    return { db, sent };
  };
  const CHOICE = 'estim behöver veta vilket pris som gäller för att kunna svara Karin';

  it.each([
    [undefined, 'email', false], ['off', 'email', false], ['email', 'email', true], ['email', 'wa', false],
    ['whatsapp', 'wa', true], ['whatsapp', 'email', false], ['[REDACTED]', 'form', false],
  ] as const)('flag %s, channel %s: price choice notice %s', async (flag, channel, expected) => {
    const { sent } = await run(flag, channel);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.subject === CHOICE).toBe(expected);
    if (!expected) expect(sent[0]!.subject).toContain('inget utkast');
  });

  it('stores the claim as no_draft, records price_choice in the event, and mails both prices and the link', async () => {
    const { db, sent } = await run('email', 'email');
    expect(db.tables['inbox_notices']!.map(r => r['kind'])).toEqual(['no_draft']);
    expect(db.tables['audit_log']!.map(r => (r['after'] as Row)['kind'])).toEqual(['price_choice']);
    expect(sent[0]!.text).toContain('Ditt pris (1 st x 900 kr): 900 kr');
    expect(sent[0]!.text).toContain('Prislistan (2 tim x 500 kr + material 250 kr): 1 250 kr');
    expect(sent[0]!.text).toContain(`Välj pris: ${ENV.APP_URL}/inkorg?konversation=t1`);
  });

  it('gives the ordinary no-draft notice when a person touched the draft', async () => {
    expect((await run('email', 'email', { edited: true })).sent[0]!.subject).toContain('inget utkast');
  });
});


describe('runInboxNotify thanks (THANKS_NO_REPLY)', () => {
  // What interpret-request stores with the flag on, bound to the customer message it judged.
  const thanks = (messageId = 'm-t1', needed = false) => ({ needed, reason: needed ? null : 'tack', evidence: 'Tack!', message_id: messageId });
  const run = async (o: { reply?: unknown; draft?: string; job?: string; jobAt?: number; at?: number; pending?: Row } = {}) => {
    const { db, sent, deps } = setup();
    db.thread('t1', { draft: o.draft ?? '', ...(o.job ? { job: o.job } : {}), ...(o.jobAt !== undefined ? { jobAt: o.jobAt } : {}), ...(o.at !== undefined ? { at: o.at } : {}), ...(o.pending ? { pending: o.pending } : {}) });
    const thread = db.tables['threads']!.find(t => t['id'] === 't1')!;
    thread['interpretation'] = { ...(thread['interpretation'] as Row), ...(o.reply === undefined ? {} : { reply_needed: o.reply }) };
    const reads: string[] = [];
    const from = db.from;
    db.from = (table: string) => {
      const q = from(table) as { select: (c?: string, o?: never) => unknown };
      const select = q.select;
      q.select = (c?: string, opts?: never) => { reads.push(`${table} ${String(c)}`); return select(c, opts); };
      return q as never;
    };
    const res = await runInboxNotify(deps);
    return { db, sent, res, reads };
  };

  it('mails nothing when write-reply wrote nothing for a message that only thanks, and records it as answered', async () => {
    const { db, sent, res } = await run({ reply: thanks() });
    expect(sent).toEqual([]);
    expect(res).toMatchObject({ notified: 0, mails: 0, recorded: 1 });
    expect(db.tables['inbox_notices']!.map(r => [r['message_id'], r['kind']])).toEqual([['m-t1', 'answered']]);
    expect(db.tables['audit_log']).toEqual([]);
    // Handled once: a second run neither mails nor records it again.
    expect(await runInboxNotify({ db: db as never, env: ENV, now: () => NOW, send: vi.fn(), userEmails: vi.fn(async () => []) })).toMatchObject({ recorded: 0, mails: 0 });
  });

  it('reads nothing extra: the same reads as for an ordinary message without the field', async () => {
    const thanked = await run({ reply: thanks() });
    const plain = await run();
    // Up to the audit events both runs read the same; the ordinary empty draft is then mailed, the thanks only claimed.
    const decide = (reads: string[]) => reads.slice(0, reads.findIndex(r => r.startsWith('audit_log company_id')) + 1);
    expect(decide(thanked.reads)).toHaveLength(7);
    expect(decide(thanked.reads)).toEqual(decide(plain.reads));
    expect(thanked.reads).toEqual([...decide(plain.reads), 'inbox_notices message_id']);
    expect(plain.sent[0]!.subject).toContain('inget utkast');
  });

  it.each([
    ['the answer is for an earlier message', { reply: thanks('m-earlier') }],
    ['a reply is needed', { reply: thanks('m-t1', true) }],
    ['the answer is malformed', { reply: 'nej' }],
    ['no answer was stored (flag off)', {}],
    ['the AI job failed', { reply: thanks(), job: 'failed' }],
  ] as const)('%s: the ordinary no-draft notice', async (_name, o) => {
    const { sent, db } = await run(o);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.subject).toContain('inget utkast');
    expect(db.tables['inbox_notices']!.map(r => r['kind'])).toEqual(['no_draft']);
  });

  it('a draft that was put back (THANKS_NO_REPLY with a waiting draft) gets the ordinary draft notice', async () => {
    const { sent } = await run({ reply: thanks(), draft: 'Hej Karin! Här är vårt förslag.' });
    expect(sent).toHaveLength(2);
    expect(sent[0]!.subject).not.toContain('inget utkast');
    expect(sent[0]!.text).not.toMatch(/tackar|inget svar behövs/i);
  });

  it('waits for a running job, and when it gives up with the job still running, sends the no-draft notice', async () => {
    expect((await run({ reply: thanks(), job: 'running', at: 3, jobAt: 0 })).sent).toEqual([]);
    const late = await run({ reply: thanks(), job: 'running', at: 5, jobAt: 0 });
    expect(late.sent[0]!.subject).toContain('inget utkast');
  });

  it('keeps the sender check first: an unverified sender gets its review notice', async () => {
    const { sent } = await run({ reply: thanks(), pending: { source: 'unverified' } });
    expect(sent[0]!.subject).toBe('Nytt meddelande att granska i estim');
  });
});

describe('runInboxNotify case choice and one mail per conversation (CASES)', () => {
  const spyReads = (db: FakeDb) => {
    const reads: string[] = [];
    const from = db.from;
    db.from = (table: string) => {
      const q = from(table) as { select: (c?: string, o?: never) => unknown };
      const select = q.select;
      q.select = (c?: string, opts?: never) => { reads.push(`${table} ${String(c)}`); return select(c, opts); };
      return q as never;
    };
    return reads;
  };

  const choiceThread = (db: FakeDb, id: string, channel: string, over: Row = {}) => {
    db.thread(id, { channel, draft: '' });
    Object.assign(db.tables['drafts']!.find(d => d['thread_id'] === id)!, { warnings: [CASE_CHOICE_WAIT], edited: false, ...over });
  };

  const CHOICE_SUBJECT = 'Välj hur ett nytt jobb ska hanteras för Karin';

  it.each([
    [undefined, 'email', false], [undefined, 'wa', false], ['off', 'email', false], ['off', 'wa', false],
    ['email', 'email', true], ['email', 'wa', false], ['whatsapp', 'wa', true], ['whatsapp', 'email', false],
    ['email,whatsapp', 'email', true], ['email,whatsapp', 'wa', true], ['email,whatsapp', 'form', false],
  ] as const)('flag %s, channel %s: case choice notice %s', async (flag, channel, expected) => {
    const { db, sent, deps } = setup();
    choiceThread(db, 't1', channel);
    const reads = spyReads(db);
    await runInboxNotify({ ...deps, env: flag === undefined ? ENV : { ...ENV, CASES: flag } });
    expect(sent).toHaveLength(2);
    expect(sent[0]!.subject === CHOICE_SUBJECT).toBe(expected);
    if (!expected) {
      expect(sent[0]!.subject).toContain('inget utkast');
      // CASES off for this channel: zero extra DB reads.
      expect(reads.filter(r => r.startsWith('case_'))).toEqual([]);
      expect(reads.filter(r => r.startsWith('drafts '))).toEqual(['drafts thread_id,text']);
    }
  });

  it('stores case_choice claim as no_draft, records case_choice in audit_log, includes parent quote nr and opens the conversation', async () => {
    const { db, sent, deps } = setup();
    db.tables['quotes']!.push({ thread_id: 'parent', company_id: 'c1', version: 2, nr: '1004', add_on: false, lines: [] });
    choiceThread(db, 't2', 'email');
    db.tables['case_conversations']!.push(
      { thread_id: 'parent', company_id: 'c1', conversation_id: 'parent' },
      { thread_id: 't2', company_id: 'c1', conversation_id: 'parent' },
    );
    db.tables['case_choices']!.push({ thread_id: 't2', company_id: 'c1', parent_thread_id: 'parent', state: 'vantar' });
    const env = { ...ENV, CASES: 'email' };

    expect(await runInboxNotify({ ...deps, env })).toMatchObject({ ready: true, notified: 1, mails: 2 });
    expect(db.tables['inbox_notices']!.map(r => [r['message_id'], r['kind']])).toEqual([['m-t2', 'no_draft']]);
    expect(db.tables['audit_log']!.map(r => (r['after'] as Row)['kind'])).toEqual(['case_choice']);
    expect(sent[0]!.subject).toBe(CHOICE_SUBJECT);
    expect(sent[0]!.text).toContain('offert #1004');
    expect(sent[0]!.text).toContain('Lägg i samma offert, Eget ärende eller Fråga kunden.');
    expect(sent[0]!.text).toContain(`Öppna och välj: ${ENV.APP_URL}/inkorg?konversation=t2`);
    expect(sent[0]!.html).toContain(`href="${ENV.APP_URL}/inkorg?konversation=t2"`);

    // Sent once: a second run sends nothing.
    expect(await runInboxNotify({ ...deps, env })).toMatchObject({ notified: 0, mails: 0 });
    expect(sent).toHaveLength(2);
  });

  it('gives the ordinary no-draft notice when a person touched the draft, another warning is saved, or the AI failed', async () => {
    for (const over of [{ edited: true }, { warnings: ['Kontrollera adressen'] }]) {
      const { db, sent, deps } = setup();
      choiceThread(db, 't1', 'email', over);
      await runInboxNotify({ ...deps, env: { ...ENV, CASES: 'email' } });
      expect(sent[0]!.subject).toContain('inget utkast');
    }
    const { db, sent, deps } = setup();
    choiceThread(db, 't1', 'email');
    db.tables['ai_jobs']![0]!['state'] = 'failed';
    await runInboxNotify({ ...deps, env: { ...ENV, CASES: 'email' } });
    expect(sent[0]!.subject).toContain('inget utkast');
  });

  it('keeps sender review ahead of case_choice', async () => {
    const { db, sent, deps } = setup();
    choiceThread(db, 't1', 'email');
    db.tables['threads']![0]!['pending_sender'] = { source: 'unverified' };
    await runInboxNotify({ ...deps, env: { ...ENV, CASES: 'email' } });
    expect(sent[0]!.subject).toBe('Nytt meddelande att granska i estim');
    expect(sent[0]!.text).not.toContain('Karin');
  });

  it('sends ONE email per conversation when two cases share conversation_id, skips non-drafting sibling and records all message IDs', async () => {
    const { db, sent, deps } = setup();
    // t1 is the non-drafting sibling (empty draft); t2 holds the newest customer message and the draft.
    db.thread('t1', { channel: 'email', at: 6, jobAt: 4, draft: '' });
    db.thread('t2', { channel: 'email', at: 5, jobAt: 3, draft: 'Hej Karin! Här är vårt svar för båda jobben.' });
    db.tables['case_conversations']!.push(
      { thread_id: 't1', company_id: 'c1', conversation_id: 'conv-1' },
      { thread_id: 't2', company_id: 'c1', conversation_id: 'conv-1' },
    );
    const env = { ...ENV, CASES: 'email' };

    expect(await runInboxNotify({ ...deps, env })).toMatchObject({ ready: true, notified: 1, mails: 2 });
    // Exactly 1 email per recipient (2 recipients = 2 mails total), never a spurious no_draft for t1.
    expect(sent).toHaveLength(2);
    expect(sent[0]!.subject).not.toContain('inget utkast');
    expect(sent[0]!.html).toContain('konversation=t2');
    // Both messages recorded with their own thread_id so the next tick sends nothing.
    expect(db.tables['inbox_notices']!.map(r => [r['thread_id'], r['message_id'], r['kind']])).toEqual([
      ['t1', 'm-t1', 'draft'],
      ['t2', 'm-t2', 'draft'],
    ]);
    expect(db.tables['audit_log']).toHaveLength(1);
    expect(await runInboxNotify({ ...deps, env })).toMatchObject({ notified: 0, mails: 0 });
    expect(sent).toHaveLength(2);
  });

  it('sends ONE case_choice email when a sibling wrote nothing and the new case waits for the choice box', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1', { channel: 'wa', at: 6, jobAt: 4, draft: '' });
    choiceThread(db, 't2', 'wa');
    db.tables['case_conversations']!.push(
      { thread_id: 't1', company_id: 'c1', conversation_id: 'conv-wa' },
      { thread_id: 't2', company_id: 'c1', conversation_id: 'conv-wa' },
    );
    const env = { ...ENV, CASES: 'whatsapp' };

    expect(await runInboxNotify({ ...deps, env })).toMatchObject({ ready: true, notified: 1, mails: 2 });
    expect(sent).toHaveLength(2);
    expect(sent[0]!.subject).toBe(CHOICE_SUBJECT);
    expect(sent[0]!.html).toContain('konversation=t2');
    expect(db.tables['inbox_notices']!.map(r => [r['message_id'], r['kind']]).sort()).toEqual([
      ['m-t1', 'no_draft'],
      ['m-t2', 'no_draft'],
    ]);
    expect(db.tables['audit_log']!.map(r => (r['after'] as Row)['kind'])).toEqual(['case_choice']);
  });

  it('waits while a sibling case in the same conversation is still running, avoiding a premature no_draft mail', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1', { channel: 'email', at: 5, jobAt: 3, draft: '' });
    db.thread('t2', { channel: 'email', at: 2, job: 'running', jobAt: 0, draft: '' });
    db.tables['case_conversations']!.push(
      { thread_id: 't1', company_id: 'c1', conversation_id: 'conv-1' },
      { thread_id: 't2', company_id: 'c1', conversation_id: 'conv-1' },
    );
    const env = { ...ENV, CASES: 'email' };

    expect(await runInboxNotify({ ...deps, env })).toMatchObject({ ready: true, notified: 0, mails: 0 });
    expect(db.tables['inbox_notices']).toHaveLength(0);
    expect(sent).toHaveLength(0);

    // Once t2 finishes with its draft, one email goes out and both messages are claimed.
    const job2 = db.tables['ai_jobs']!.find(j => j['incoming_message_id'] === 'm-t2')!;
    job2['state'] = 'done';
    job2['updated_at'] = ago(2);
    db.tables['drafts']!.find(d => d['thread_id'] === 't2')!['text'] = 'Hej Karin! Klart nu.';
    expect(await runInboxNotify({ ...deps, env })).toMatchObject({ ready: true, notified: 1, mails: 2 });
    expect(sent[0]!.html).toContain('konversation=t2');
    expect(db.tables['inbox_notices']!.map(r => r['message_id']).sort()).toEqual(['m-t1', 'm-t2']);
  });

  it('sends no mail and marks all conversation messages answered when any sibling case answered after the latest customer message', async () => {
    const { db, sent, deps } = setup();
    // Only t1 has an unhandled customer message; sibling t2 (not in pending batch) already sent a reply after m-t1.
    db.thread('t1', { channel: 'email', at: 5, jobAt: 3 });
    db.tables['case_conversations']!.push(
      { thread_id: 't1', company_id: 'c1', conversation_id: 'conv-1' },
      { thread_id: 't2', company_id: 'c1', conversation_id: 'conv-1' },
    );
    db.tables['messages']!.push({ id: 'out-2', company_id: 'c1', thread_id: 't2', channel: 'email', from: 'vv', created_at: ago(1) });
    const env = { ...ENV, CASES: 'email' };

    expect(await runInboxNotify({ ...deps, env })).toMatchObject({ ready: true, notified: 0, mails: 0, recorded: 1 });
    expect(sent).toHaveLength(0);
    expect(db.tables['inbox_notices']!.map(r => [r['message_id'], r['kind']])).toEqual([['m-t1', 'answered']]);
  });

  it('keeps sending two independent mails with zero extra DB reads when CASES is off', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1', { channel: 'email', at: 6, jobAt: 4, draft: '' });
    db.thread('t2', { channel: 'email', at: 5, jobAt: 3, draft: 'Hej Karin!' });
    db.tables['case_conversations']!.push(
      { thread_id: 't1', company_id: 'c1', conversation_id: 'conv-1' },
      { thread_id: 't2', company_id: 'c1', conversation_id: 'conv-1' },
    );
    const reads = spyReads(db);

    expect(await runInboxNotify(deps)).toMatchObject({ ready: true, notified: 2, mails: 4 });
    expect(reads.filter(r => r.startsWith('case_'))).toEqual([]);
    expect(sent.filter(m => m.to === 'u1@kund.se')).toHaveLength(2);
  });

  it('falls back cleanly when case_conversations or case_choices tables are missing', async () => {
    const { db, sent, deps } = setup();
    choiceThread(db, 't1', 'email');
    db.thread('t2', { channel: 'email' });
    db.missing.add('case_conversations');
    db.missing.add('case_choices');

    expect(await runInboxNotify({ ...deps, env: { ...ENV, CASES: 'email' } })).toMatchObject({ ready: true, notified: 2, mails: 4 });
    const toOwner = sent.filter(m => m.to === 'u1@kund.se');
    expect(toOwner.map(m => m.subject)).toContain(CHOICE_SUBJECT);
    expect(toOwner.find(m => m.subject === CHOICE_SUBJECT)!.text).toContain('en tidigare offert');
  });
});

describe('runInboxNotify question round (QUESTION_NOTICE, plan item 5)', () => {
  const ASK = 'Hej Karin! För att kunna räkna på det behöver vi veta lite mer: är väggen bärande?';
  const LIST = { question_list: { items: [{ id: 'q1', text: 'Är väggen bärande?', status: 'oppen', asked: 0, asked_at: null, evidence: null, likely: false }] } };
  const ON = { ...ENV, QUESTION_NOTICE: 'email', QUESTION_LIST: 'email' };
  const build = (o: { queued?: boolean; earlier?: boolean; channel?: string } = {}) => {
    const s = setup();
    s.db.tables['channel_autoreply_jobs'] = [];
    s.db.thread('t1', { channel: o.channel ?? 'email', draft: ASK });
    s.db.tables['threads']!.find(t => t['id'] === 't1')!['interpretation'] = LIST;
    if (o.queued) s.db.tables['channel_autoreply_jobs']!.push({ company_id: 'c1', thread_id: 't1', trigger_message_id: 'm-t1', status: 'pending' });
    if (o.earlier) {
      s.db.tables['messages']!.push({ id: 'm-old', company_id: 'c1', thread_id: 't1', channel: 'email', from: 'kund', text: 'Hej', created_at: ago(300), provider_message_id: null });
      s.db.tables['inbox_notices']!.push({ company_id: 'c1', thread_id: 't1', message_id: 'm-old', kind: 'draft', created_at: ago(299) });
    }
    return s;
  };

  it('off: today\'s draft notice, and nothing extra is read', async () => {
    const { db, sent, deps } = build();
    const tables: string[] = [];
    const from = db.from;
    db.from = (table: string) => { tables.push(table); return from(table); };
    await runInboxNotify(deps);
    expect(sent[0]!.html).toContain('Offertutkast klart');
    expect(tables).not.toContain('channel_autoreply_jobs');
  });

  it('on, the draft waits for a person: "Frågor till kunden" with "Granska frågorna"', async () => {
    const { sent, deps } = build();
    await runInboxNotify({ ...deps, env: ON });
    expect(sent).toHaveLength(2);
    expect(sent[0]!.html).toContain('Frågor till kunden');
    expect(sent[0]!.html).toContain('Granska frågorna');
    expect(sent[0]!.html).not.toContain('Offertutkast klart');
  });

  it('on for another channel, or without the question flags for the channel: today\'s notice', async () => {
    const wa = build({ channel: 'wa' });
    await runInboxNotify({ ...wa.deps, env: ON });
    expect(wa.sent[0]!.html).toContain('Offertutkast klart');
    const alone = build();
    await runInboxNotify({ ...alone.deps, env: { ...ENV, QUESTION_NOTICE: 'email' } });
    expect(alone.sent[0]!.html).toContain('Offertutkast klart');
  });

  it('queued to go out automatically: one mail for the new request that says the AI asks', async () => {
    const { sent, deps } = build({ queued: true });
    await runInboxNotify({ ...deps, env: ON });
    expect(sent).toHaveLength(2);
    expect(sent[0]!.html).toContain('ställer frågorna till kunden');
    expect(sent[0]!.html).not.toContain('Granska frågorna');
  });

  it('queued to go out automatically later in the round: no mail, and the message is recorded once', async () => {
    const { db, sent, deps } = build({ queued: true, earlier: true });
    await runInboxNotify({ ...deps, env: ON });
    expect(sent).toHaveLength(0);
    expect(db.tables['inbox_notices']!.some(n => n['message_id'] === 'm-t1')).toBe(true);
    await runInboxNotify({ ...deps, env: ON });
    expect(sent).toHaveLength(0);
  });
});
