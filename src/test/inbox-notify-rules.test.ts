// IP_NOTIFY_RULES (plan workstream C): a notice mail only when a person is needed. Pure rules, the mails, and the
// worker against an in-memory database; with the flag off (or on for the other channel) every read and mail is the same
// as today's.
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInboxNotify } from '@/lib/inbox-notify-worker.server';
import {
  FLOOD_WARNING, TRIAGE_OTHER_KEPT_WARNING, atText, decideConversation, decideThread, floodMail, inertLinks, noticeMail, storedKind,
  type NoticeContent, type RuleFacts, type ThreadFacts,
} from '@/lib/inbox-notify';
import { cardMailHtml, cardMailText } from '@/lib/email-card';
import type { SystemEmailInput } from '@/lib/resend.server';

type Row = Record<string, unknown>;
const NOW = Date.parse('2026-12-08T10:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const ENV = { RESEND_NOTIFY_ENABLED: 'true', RESEND_API_KEY: 're_test', RESEND_FROM: 'estim <notiser@estim.se>', APP_URL: 'https://app.estim.se' };
const EMAIL = { ...ENV, IP_NOTIFY_RULES: 'email' };

// ---------------------------------------------------------------------------------------------------------------
// Pure rules

const rules = (over: Partial<RuleFacts> = {}): RuleFacts => ({
  replies: [], firstContact: false, autoQueued: null, draftEdited: false, draftEditedAfter: false, holdBox: null, jobAsk: [],
  caseChoiceOpen: false, caseAnswer: false, flood: false, storedOther: false, ...over,
});
const facts = (over: Partial<ThreadFacts> = {}, r: Partial<RuleFacts> = {}): ThreadFacts => ({
  newestAt: NOW - 5 * 60_000, oldestAt: NOW - 5 * 60_000, job: { state: 'done', updatedAt: NOW - 3 * 60_000 },
  draftText: 'Hej! Här är vårt svar.', review: null, notifiedSince: false, answeredSince: false, rules: rules(r), ...over,
});
const after = (min: number) => NOW - 5 * 60_000 + min * 60_000;

describe('decideThreadRules', () => {
  it('a person answered: nothing', () => {
    expect(decideThread(facts({}, { replies: [{ at: after(1), from: 'vv', status: 'not_sent' }] }), NOW)).toBe('answered');
  });

  it('a delivered automatic reply: nothing for a follow-up, one short mail for a new request', () => {
    const sent = [{ at: after(1), from: 'ai', status: 'sent' }];
    expect(decideThread(facts({}, { replies: sent }), NOW)).toBe('answered');
    expect(decideThread(facts({}, { replies: sent, firstContact: true }), NOW)).toBe('new_request');
  });

  it('an automatic reply that did not go out: a red mail; one still sending: wait, then red', () => {
    expect(decideThread(facts({}, { replies: [{ at: after(1), from: 'ai', status: 'not_sent' }] }), NOW)).toBe('autoreply_failed');
    expect(decideThread(facts({}, { replies: [{ at: after(1), from: 'ai', status: 'sending' }] }), NOW)).toBeNull();
    expect(decideThread(facts({}, { replies: [{ at: NOW - 16 * 60_000, from: 'ai', status: 'sending' }] }), NOW)).toBe('autoreply_failed');
  });

  it('today\'s rules count any ai row as answered (the bug the rules fix)', () => {
    expect(decideThread({ ...facts(), rules: undefined, answeredSince: true }, NOW)).toBe('answered');
  });

  it('the new-job choice is notified as soon as routing opens it, while the AI still runs; a sender to review first', () => {
    expect(decideThread(facts({ job: { state: 'running', updatedAt: NOW } }, { caseChoiceOpen: true }), NOW)).toBe('case_choice');
    expect(decideThread(facts({ job: { state: 'running', updatedAt: NOW }, review: 'approve' }, { caseChoiceOpen: true }), NOW)).toBe('approve');
  });

  it('waits while the AI job is queued or running, instead of "Inget utkast" after 4 minutes', () => {
    const running = facts({ job: { state: 'running', updatedAt: NOW }, newestAt: NOW - 10 * 60_000, draftText: '' });
    expect(decideThread(running, NOW)).toBeNull();
    expect(decideThread({ ...running, rules: undefined }, NOW)).toBe('no_draft');
    expect(decideThread({ ...running, newestAt: NOW - 41 * 60_000 }, NOW)).toBe('no_draft');
  });

  it('a sender to review without an AI job is notified at once', () => {
    expect(decideThread(facts({ job: null, review: 'approve', newestAt: NOW - 30_000 }), NOW)).toBe('approve');
  });

  it('a queued automatic reply: only an "always" reply due soon is awaited; every other keeps the draft mail', () => {
    expect(decideThread(facts({}, { autoQueued: { dueAt: after(4), mode: 'always' } }), NOW)).toBeNull();
    // Due after quiet hours: never recorded as handled while the reply may still be refused or fail.
    expect(decideThread(facts({}, { autoQueued: { dueAt: after(600), mode: 'always' } }), NOW)).toBe('draft');
    expect(decideThread(facts({}, { autoQueued: { dueAt: after(600), mode: 'always' }, firstContact: true }), NOW)).toBe('draft');
    // Stuck in the queue: a person is needed.
    expect(decideThread(facts({ newestAt: NOW - 30 * 60_000 }, { autoQueued: { dueAt: NOW - 11 * 60_000, mode: 'always' } }), NOW)).toBe('draft');
    expect(decideThread(facts({}, { autoQueued: { dueAt: after(4), mode: 'deadline' } }), NOW)).toBe('draft');
    // A failed mode read gives 'off': fail safe towards the draft mail.
    expect(decideThread(facts({}, { autoQueued: { dueAt: after(4), mode: 'off' } }), NOW)).toBe('draft');
  });

  it('a person\'s draft survives a failed AI job and is mailed as their draft, not as "Inget utkast"', () => {
    const failed = { state: 'failed', updatedAt: NOW - 3 * 60_000 };
    expect(decideThread(facts({ job: failed }, { draftEdited: true }), NOW)).toBe('draft');
    expect(decideThread(facts({ job: failed, draftText: '' }, { draftEdited: true }), NOW)).toBe('no_draft');
  });

  it('a person\'s draft: nothing only when changed after the message and the AI; a kept older draft is mailed', () => {
    expect(decideThread(facts({}, { draftEdited: true, draftEditedAfter: true }), NOW)).toBe('quiet');
    expect(decideThread(facts({}, { draftEdited: true }), NOW)).toBe('draft');
    expect(decideThread(facts({}, { draftEdited: true, draftEditedAfter: true, holdBox: 'price_gap' }), NOW)).toBe('price_gap');
  });

  it('job-bank question, case answer, flood, other mail and thanks', () => {
    expect(decideThread(facts({ draftText: '' }, { jobAsk: ['Solceller'] }), NOW)).toBe('job_ask');
    expect(decideThread(facts({}, { caseAnswer: true }), NOW)).toBe('case_answer');
    expect(decideThread(facts({ draftText: '', job: { state: 'failed', updatedAt: NOW - 3 * 60_000 } }, { flood: true }), NOW)).toBe('flood');
    expect(decideThread(facts({ draftText: '', job: { state: 'failed', updatedAt: NOW - 3 * 60_000 } }, { storedOther: true }), NOW)).toBe('quiet');
    expect(decideThread(facts({ thanksOnly: true }), NOW)).toBe('no_reply_needed');
    expect(decideThread(facts({ draftText: '', job: { state: 'failed', updatedAt: NOW - 3 * 60_000 } }), NOW)).toBe('no_draft');
  });

  it('decideConversation: a new case\'s "Ny förfrågan" beats answered or quiet siblings; an open choice waits for no one', () => {
    const c = (id: string, f: ThreadFacts) => ({ id, facts: f, data: id });
    const sent = [{ at: after(1), from: 'ai', status: 'sent' }];
    const answered = c('a', facts({}, { replies: sent }));
    const newCase = c('n', facts({}, { replies: sent, firstContact: true }));
    expect(decideConversation([answered, newCase], NOW)).toMatchObject({ winner: { id: 'n' }, outcome: 'new_request' });
    const quiet = c('q', facts({}, { draftEdited: true, draftEditedAfter: true }));
    expect(decideConversation([quiet, newCase], NOW)).toMatchObject({ winner: { id: 'n' }, outcome: 'new_request' });
    const thanks = c('t', facts({ thanksOnly: true }));
    expect(decideConversation([thanks, newCase], NOW)).toMatchObject({ outcome: 'new_request' });
    // A sibling that needs a person still wins.
    expect(decideConversation([c('d', facts()), newCase], NOW)).toMatchObject({ winner: { id: 'd' }, outcome: 'draft' });
    // The open choice does not wait for a sibling's running AI job.
    const running = c('r', facts({ job: { state: 'running', updatedAt: NOW }, draftText: '' }));
    const choice = c('ch', facts({ job: { state: 'running', updatedAt: NOW } }, { caseChoiceOpen: true }));
    expect(decideConversation([running, choice], NOW)).toMatchObject({ winner: { id: 'ch' }, outcome: 'case_choice' });
    expect(decideConversation([running, c('x', facts())], NOW)).toBeNull();
    // A sender to review in a sibling case still wins over the open choice.
    const review = c('rv', facts({ review: 'approve' }));
    expect(decideConversation([choice, review], NOW)).toMatchObject({ winner: { id: 'rv' }, outcome: 'approve' });
  });

  it('names a later day in the time: today, tomorrow, or the date', () => {
    expect(atText(Date.parse('2026-12-08T13:30:00Z'), NOW)).toBe('kl 14:30');
    expect(atText(Date.parse('2026-12-09T06:00:00Z'), NOW)).toBe('i morgon kl 07:00');
    expect(atText(Date.parse('2026-12-23T06:00:00Z'), NOW)).toBe('den 23 dec kl 07:00');
  });

  it('stores the new kinds on the existing check constraint', () => {
    expect(['autoreply_failed', 'job_ask', 'case_answer', 'flood', 'new_request', 'quiet'].map(k => storedKind(k as never)))
      .toEqual(['no_draft', 'no_draft', 'no_draft', 'no_draft', 'draft', 'answered']);
  });

  it('keeps the copied pipeline warnings equal to the Edge source', () => {
    const root = resolve(__dirname, '../..');
    const flood = readFileSync(resolve(root, 'supabase/functions/_shared/mail-flood.ts'), 'utf8');
    const identity = readFileSync(resolve(root, 'supabase/functions/_shared/mail-identity.ts'), 'utf8');
    expect(flood).toContain(`FLOOD_WARNING = "${FLOOD_WARNING}"`);
    expect(identity.replace(/\s+/g, ' ')).toContain(`TRIAGE_OTHER_KEPT_WARNING = "${TRIAGE_OTHER_KEPT_WARNING}"`);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Mails

const content = (over: Partial<NoticeContent> = {}): NoticeContent => ({
  kind: 'draft', channel: 'email', firstContact: true, customerName: 'Karin Svensson', address: 'Storgatan 1', job: 'Riva vägg',
  message: { text: 'Hej! Se https://evil.example/x och evil.top om väggen.', at: NOW - 60_000 },
  quote: { lines: [{ t: 'Rivning av vägg', typ: 'arbete', q: 12, u: 'h', p: 650, rot: true }], addOn: false, owners: 1 },
  draftText: 'Hej Karin! Vi kan komma på tisdag.', check: null, rules: true, ...over,
});
const render = (c: NoticeContent) => {
  const m = noticeMail(c, { companyName: 'Hjo Installation', role: 'ägare', threadUrl: 'https://app.estim.se/inkorg?konversation=t1', now: NOW });
  const card = { ...m.card, appUrl: 'https://app.estim.se' };
  return { subject: m.subject, html: cardMailHtml(card), text: cardMailText(card) };
};

describe('IP_NOTIFY_RULES mails', () => {
  it('links in customer text cannot be clicked, also from the wider list of domains', () => {
    expect(inertLinks('se https://evil.example/x, www.a.se och evil.top')).toBe('se https[:]//evil[.]example/x, www[.]a[.]se och evil[.]top');
    expect(inertLinks('mejla anna@firma.se')).toBe('mejla anna@firma.se');
    expect(inertLinks('se 192.168.1.10:8080/x och evil.sbs')).toBe('se 192[.]168[.]1[.]10:8080/x och evil[.]sbs');
    // By shape, not by a list: any two-letter-or-longer domain; Swedish abbreviations and email addresses stay.
    expect(inertLinks('logga in på evil.gg/login, paypal-x.one eller site.fyi')).toBe('logga in på evil[.]gg/login, paypal-x[.]one eller site[.]fyi');
    expect(inertLinks('t.ex. bl.a. o.s.v. till anna.berg@firma.se')).toBe('t.ex. bl.a. o.s.v. till anna.berg@firma.se');
    // One-letter names: a link with a path or a known domain, never a bare abbreviation.
    expect(inertLinks('t.me/evilbot x.com/login t.co/abc g.co a.se/b x.one'))
      .toBe('t[.]me/evilbot x[.]com/login t[.]co/abc g[.]co a[.]se/b x[.]one');
    const m = render(content());
    expect(m.html).not.toContain('href="https://evil.example');
    expect(m.text).toContain('https[:]//evil[.]example/x');
    expect(m.text).toContain('evil[.]top');
    expect(m.text).toContain('Den går inte att klicka på här.');
  });

  it('always shows the reply text, and quote lines only when the draft attaches the quote', () => {
    const plain = render(content());
    expect(plain.text).toContain('Svar till kunden:\n"Hej Karin! Vi kan komma på tisdag."');
    expect(plain.text).not.toContain('Rivning av vägg');
    const attached = render(content({ attachesQuote: true }));
    expect(attached.text).toContain('Svar till kunden:');
    expect(attached.text).toMatch(/Rivning av vägg, 12 h: 7\s800 kr/);
  });

  it('defangs links in every section, not only the customer\'s message', () => {
    const m = render(content({ draftText: 'Se www.vår-sida.se för bilder.' }));
    expect(m.text).toContain('www[.]vår-sida[.]se');
    const failed = render(content({ kind: 'autoreply_failed', failedReply: 'Läs mer på http://a.b.se/x' }));
    expect(failed.text).toContain('http[:]//a[.]b[.]se/x');
  });

  it('a person\'s kept draft is mailed as such', () => {
    const m = render(content({ ownDraft: true }));
    expect(m.text).toContain('Ditt utkast finns kvar och har inte skickats.');
    expect(m.text).toContain('Ditt utkast:\n"Hej Karin! Vi kan komma på tisdag."');
  });

  it('says when estim answers by itself instead of "Inget skickas…"', () => {
    const m = render(content({ auto: { at: Date.parse('2026-12-08T13:30:00Z') } }));
    expect(m.text).toContain('estim svarar automatiskt kl 14:30 om ingen har svarat.');
    expect(m.text).not.toContain('Inget skickas till kunden utan ditt godkännande');
  });

  it('new request in auto mode: short, says estim answered, no approval note', () => {
    const m = render(content({ kind: 'new_request', auto: { sent: true } }));
    expect(m.subject).toBe('Ny förfrågan från Karin Svensson: Riva vägg');
    expect(m.text).toContain('estim har svarat kunden automatiskt');
    expect(m.text).not.toContain('Inget skickas');
    expect(m.text).not.toContain('Vi kan komma på tisdag');
  });

  it('failed auto-reply, job-bank question and case answer', () => {
    const failed = render(content({ kind: 'autoreply_failed', failedReply: 'Hej Karin, tack!' }));
    expect(failed.subject).toBe('Autosvaret till Karin kunde inte skickas');
    expect(failed.text).toContain('Svaret som inte skickades:\n"Hej Karin, tack!"');
    const ask = render(content({ kind: 'job_ask', jobAsk: ['Solceller'] }));
    expect(ask.subject).toBe('Gör ni detta: Solceller? Svara i estim så att AI:n kan fortsätta');
    expect(ask.text).not.toMatch(/inget utkast|försök igen/i);
    const answer = render(content({ kind: 'case_answer' }));
    expect(answer.text).toContain('Kunden svarade:\n"');
    expect(answer.subject).toBe('Karin svarade om det nya jobbet: bekräfta i estim');
  });

  it('price, choice and case-choice mails list unanswered questions; the case choice names a missing price', () => {
    const gap = render(content({ kind: 'price_gap', missing: [{ name: 'Laddbox' }], unanswered: ['Hur lång är kabeln?'] }));
    expect(gap.text).toContain('Obesvarade frågor\nHur lång är kabeln?');
    const choice = render(content({ kind: 'case_choice', missing: [{ name: 'Laddbox' }], unanswered: ['Vilken säkring?'] }));
    expect(choice.text).toContain('Pris saknas\nLaddbox');
    expect(choice.text).toContain('Vilken säkring?');
  });

  it('flood digest: cause, one row per mail without body, at most 20 rows', () => {
    const rows = Array.from({ length: 23 }, (_, i) => ({ senderName: 'Leads', senderAddress: 'leads@x.se', subject: `Offert ${i} https://spam.example`, at: NOW - i * 60_000, known: i === 0 }));
    const m = floodMail({ rows, cause: { kind: 'company', count: 23, from: Date.parse('2026-12-08T09:02:00Z'), to: Date.parse('2026-12-08T09:41:00Z'), cap: 20 }, resumeAt: Date.parse('2026-12-08T10:02:00Z') },
      { companyName: 'Hjo', role: 'ägare', inboxUrl: 'https://app.estim.se/inkorg', now: NOW });
    const text = cardMailText({ ...m.card, appUrl: 'https://app.estim.se' });
    expect(m.subject).toBe('23 mejl väntar på dig: AI:n har inte läst dem');
    expect(text).toContain('23 mejl mellan 10:02 och 10:41, gränsen är 20 i timmen.');
    expect(text).toContain('AI:n tar nya mejl igen från kl 11:02.');
    expect(text).toContain('och 3 till');
    expect(text).toContain('befintlig kund');
    expect(text).toContain('ny avsändare');
    expect(text).not.toContain('spam.example');
    expect((text.match(/Offert \d+/g) ?? []).length).toBe(20);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Worker

class FakeDb {
  tables: Record<string, Row[]> = {
    inbox_notices: [], inbox_notify_heartbeat: [], messages: [], threads: [], drafts: [], ai_jobs: [], audit_log: [],
    quotes: [], customers: [], case_conversations: [], case_choices: [], draft_person_holds: [], channel_autoreply_jobs: [],
    company_channel_autoreply: [],
    companies: [{ id: 'c1', name: 'Hjo Installation', active: true }],
    company_members: [{ company_id: 'c1', user_id: 'u2', role: 'användare' }, { company_id: 'c1', user_id: 'u1', role: 'ägare' }],
  };
  log: string[] = [];
  rpcs: { name: string; args: Row }[] = [];
  rpcResult: (name: string, args: Row) => { data: unknown; error: unknown } = () => ({ data: null, error: { code: 'PGRST202' } });
  auth = { admin: { getUserById: vi.fn() } };

  rpc = async (name: string, args: Row) => { this.rpcs.push({ name, args }); return this.rpcResult(name, args); };

  from = (table: string) => {
    const preds: ((r: Row) => boolean)[] = [];
    let op: 'select' | 'delete' | 'upsert' = 'select';
    let head = false, count = false, single = false, upsertRows: Row[] = [];
    const calls: string[] = [];
    const run = () => {
      this.log.push(`${table}:${op}:${calls.join('|')}`);
      const rows = this.tables[table];
      if (!rows) return { data: null, error: { code: '42P01' }, count: null };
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
      select: (c?: string, o?: { count?: string; head?: boolean }) => { calls.push(`select(${c})`); count = !!o?.count; head = !!o?.head; return q; },
      eq: (c: string, v: unknown) => { calls.push(`eq(${c},${String(v)})`); preds.push(r => r[c] === v); return q; },
      neq: (c: string, v: unknown) => { preds.push(r => r[c] !== v); return q; },
      in: (c: string, v: unknown[]) => { calls.push(`in(${c},${v.join(',')})`); preds.push(r => v.includes(r[c])); return q; },
      gte: (c: string, v: string) => { calls.push(`gte(${c},${v})`); preds.push(r => String(r[c]) >= v); return q; },
      lt: (c: string, v: string) => { calls.push(`lt(${c},${v})`); preds.push(r => String(r[c]) < v); return q; },
      order: () => q, limit: () => q,
      delete: () => { op = 'delete'; return q; },
      upsert: (rows: Row | Row[]) => { op = 'upsert'; upsertRows = Array.isArray(rows) ? rows : [rows]; calls.push(`upsert(${JSON.stringify(upsertRows)})`); return q; },
      insert: async (row: Row) => { this.log.push(`${table}:insert:${JSON.stringify(row)}`); this.tables[table]!.push({ ...row, created_at: new Date(NOW).toISOString() }); return { error: null }; },
      maybeSingle: async () => { single = true; return run(); },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  };

  thread(id: string, o: { channel?: string; at?: number; job?: string | null; jobAt?: number; draft?: string; draftRow?: Row } = {}) {
    const channel = o.channel ?? 'email', at = ago(o.at ?? 5);
    this.tables['customers']!.push({ id: `k-${id}`, company_id: 'c1', name: 'Karin Svensson', address: 'Storgatan 1', place: 'Umeå', email: 'karin@kund.se' });
    this.tables['threads']!.push({ id, company_id: 'c1', customer_id: `k-${id}`, job: 'Riva vägg', place: null, pending_sender: null, interpretation: {} });
    this.tables['drafts']!.push({ thread_id: id, text: o.draft ?? 'Hej Karin! Här är vårt förslag.', warnings: [], edited: false, attachments: [], ...o.draftRow });
    this.tables['quotes']!.push({ thread_id: id, company_id: 'c1', version: 1, add_on: false, owners: 1, lines: [{ t: 'Rivning av vägg', typ: 'arbete', q: 12, u: 'h', p: 650, rot: true }] });
    this.tables['messages']!.push({ id: `m-${id}`, company_id: 'c1', thread_id: id, channel, from: 'kund', text: 'Hej! Se https://evil.example/x om väggen.', created_at: at, provider_message_id: null, email_subject: 'Vägg' });
    if (o.job !== null) this.tables['ai_jobs']!.push({ incoming_message_id: `m-${id}`, state: o.job ?? 'done', updated_at: ago(o.jobAt ?? 3) });
  }
  reply(threadId: string, from: string, status: string, min = 1, text = 'Hej Karin, tack!') {
    this.tables['messages']!.push({ id: `r-${threadId}-${this.tables['messages']!.length}`, company_id: 'c1', thread_id: threadId, channel: 'email', from, delivery_status: status, created_at: ago(min), text });
  }
  earlier(threadId: string) {
    this.tables['messages']!.push({ id: `e-${threadId}`, company_id: 'c1', thread_id: threadId, channel: 'email', from: 'kund', text: 'förra veckan', created_at: ago(7 * 24 * 60) });
    this.tables['inbox_notices']!.push({ message_id: `e-${threadId}`, created_at: ago(60) });
  }
}

function setup(env: Record<string, string> = EMAIL) {
  const db = new FakeDb();
  const sent: SystemEmailInput[] = [];
  const deps = {
    db: db as never, env, now: () => NOW,
    send: vi.fn(async (m: SystemEmailInput) => { sent.push(m); return 'id'; }),
    userEmails: vi.fn(async (ids: string[]) => ids.map(id => `${id}@firma.se`)),
  };
  return { db, sent, deps };
}

describe('runInboxNotify, flag off or for the other channel: exactly today', () => {
  const scenario = (db: FakeDb, channel: string) => {
    db.thread('t1', { channel });
    db.thread('t2', { channel, draft: '', job: 'failed' });
    db.thread('t3', { channel });
    db.reply('t3', 'ai', 'not_sent');
    db.thread('t4', { channel, draftRow: { edited: true } });
  };
  const runWith = async (env: Record<string, string>, channel: string) => {
    const s = setup(env);
    scenario(s.db, channel);
    const res = await runInboxNotify(s.deps);
    return { res, log: s.db.log, sent: s.sent, notices: s.db.tables['inbox_notices'], rpcs: s.db.rpcs };
  };

  it.each(['email', 'wa', 'form'])('unset, off and test (no test company) give the same reads and mails (%s)', async channel => {
    const today = await runWith(ENV, channel);
    expect(today.sent.length).toBeGreaterThan(0);
    for (const value of ['off', 'test', '']) {
      const other = await runWith({ ...ENV, IP_NOTIFY_RULES: value }, channel);
      expect(other.log).toEqual(today.log);
      expect(other.sent).toEqual(today.sent);
      expect(other.rpcs).toEqual([]);
    }
  });

  it('live for WhatsApp changes nothing for an email conversation, and live for email nothing in a WhatsApp mail', async () => {
    const today = await runWith(ENV, 'email');
    const wa = await runWith({ ...ENV, IP_NOTIFY_RULES: 'whatsapp' }, 'email');
    expect(wa.log).toEqual(today.log);
    expect(wa.sent).toEqual(today.sent);
    const todayWa = await runWith(ENV, 'wa');
    const email = await runWith(EMAIL, 'wa');
    expect(email.sent).toEqual(todayWa.sent);
    expect(email.notices).toEqual(todayWa.notices);
    // Only the global parts move (the heartbeat, which covers the email pipeline, and the catch-up's reads: its start
    // and the messages that left the window); no rule read touches the WhatsApp conversations.
    const global = (l: string) => l.startsWith('inbox_notify_heartbeat') || l.includes('in(channel,wa,form)')
      || l.startsWith('inbox_notices:select:select(created_at)');
    expect(email.log.filter(l => !global(l))).toEqual(todayWa.log.filter(l => !global(l)));
    expect(email.log.filter(l => l.includes('in(channel,wa,form)'))).toHaveLength(1);
  });
});

describe('runInboxNotify with IP_NOTIFY_RULES', () => {
  it('a delivered auto-reply to a follow-up sends nothing; to a new request one short mail', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1');
    db.earlier('t1');
    db.reply('t1', 'ai', 'sent');
    db.thread('t2');
    db.reply('t2', 'ai', 'sent');
    expect(await runInboxNotify(deps)).toMatchObject({ ready: true, notified: 1 });
    expect(new Set(sent.map(m => m.subject))).toEqual(new Set(['Ny förfrågan från Karin Svensson: Riva vägg']));
    expect(sent[0]!.html).toContain('konversation=t2');
    expect(db.tables['inbox_notices']!.find(n => n['message_id'] === 'm-t1')!['kind']).toBe('answered');
  });

  it('a failed auto-reply gets a red mail, owners first', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1');
    db.earlier('t1');
    db.reply('t1', 'ai', 'not_sent');
    await runInboxNotify(deps);
    expect(sent.map(m => m.to)).toEqual(['u1@firma.se', 'u2@firma.se']);
    expect(sent[0]!.subject).toBe('Autosvaret till Karin kunde inte skickas');
    expect(sent[0]!.text).toContain('Svaret som inte skickades');
    expect(sent.map(m => m.idempotencyKey)).toEqual(['inbox:t1:m-t1:u1', 'inbox:t1:m-t1:u2']);
  });

  it('waits for a pending always auto-reply due soon, and mails a deadline draft with the time', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1');
    db.tables['channel_autoreply_jobs']!.push({ company_id: 'c1', thread_id: 't1', trigger_message_id: 'm-t1', due_at: new Date(NOW + 60_000).toISOString(), status: 'pending' });
    db.tables['company_channel_autoreply']!.push({ company_id: 'c1', channel: 'email', mode: 'always' });
    await runInboxNotify(deps);
    expect(sent).toHaveLength(0);
    expect(db.tables['inbox_notices']).toHaveLength(0);
    db.tables['company_channel_autoreply']![0]!['mode'] = 'deadline';
    await runInboxNotify(deps);
    expect(sent[0]!.text).toContain('estim svarar automatiskt kl 11:01 om ingen har svarat.');
    expect(sent[0]!.text).not.toContain('Inget skickas till kunden utan ditt godkännande');
  });

  it('a failed read of the auto-reply mode gives the draft mail instead of waiting', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1');
    db.tables['channel_autoreply_jobs']!.push({ company_id: 'c1', thread_id: 't1', trigger_message_id: 'm-t1', due_at: new Date(NOW + 60_000).toISOString(), status: 'pending' });
    delete (db.tables as Record<string, unknown>)['company_channel_autoreply'];
    await runInboxNotify(deps);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.text).toContain('estim svarar automatiskt kl 11:01 om ingen har svarat.');
  });

  it('an "always" reply queued for tomorrow morning keeps the draft mail now, with its day and time', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1');
    db.tables['channel_autoreply_jobs']!.push({ company_id: 'c1', thread_id: 't1', trigger_message_id: 'm-t1', due_at: '2026-12-09T06:00:00.000Z', status: 'pending' });
    db.tables['company_channel_autoreply']!.push({ company_id: 'c1', channel: 'email', mode: 'always' });
    await runInboxNotify(deps);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.text).toContain('estim svarar automatiskt i morgon kl 07:00 om ingen har svarat.');
  });

  it('a draft a person changed after the message gets no mail; a kept older one does; a held box always does', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1', { draftRow: { edited: true, updated_at: ago(1) } });
    db.thread('t2', { draftRow: { edited: true, updated_at: ago(1) } });
    db.tables['draft_person_holds']!.push({ thread_id: 't2', ai_warnings: ['Pris saknas: Laddbox'], ai_at: ago(3) });
    db.thread('t3', { draftRow: { edited: true, updated_at: ago(3 * 24 * 60) } });
    await runInboxNotify(deps);
    const byThread = (t: string) => sent.filter(m => m.html.includes(`konversation=${t}`));
    expect(byThread('t1')).toHaveLength(0);
    expect(byThread('t2')[0]!.subject).toBe('estim efterfrågar ett pris för att kunna svara Karin');
    expect(byThread('t2')[0]!.text).toContain('Laddbox');
    expect(byThread('t3')[0]!.text).toContain('Ditt utkast finns kvar och har inte skickats.');
  });

  it('the job-bank question gets its own mail instead of "Inget utkast"', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1', { draft: '', draftRow: { warnings: ['Gör ni detta: Solceller'] } });
    await runInboxNotify(deps);
    expect(sent[0]!.subject).toBe('Gör ni detta: Solceller? Svara i estim så att AI:n kan fortsätta');
  });

  it('CASES: an open new-job choice is mailed while the AI still runs', async () => {
    const { db, sent, deps } = setup({ ...EMAIL, CASES: 'email' });
    db.thread('t1', { job: 'running', jobAt: 0, at: 1 });
    db.tables['case_choices']!.push({ thread_id: 't1', company_id: 'c1', parent_thread_id: 'p1', state: 'vantar', chosen_at: null });
    await runInboxNotify(deps);
    expect(sent[0]!.subject).toBe('Välj hur ett nytt jobb ska hanteras för Karin');
  });

  it('a message that only thanks gets no mail, also when a held draft was put back; a question before it does', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1');
    db.tables['threads']![0]!['interpretation'] = { reply_needed: { needed: false, message_id: 'm-t1' } };
    await runInboxNotify(deps);
    expect(sent).toHaveLength(0);
    const two = setup();
    two.db.thread('t1');
    two.db.tables['messages']!.push({ id: 'm-q', company_id: 'c1', thread_id: 't1', channel: 'email', from: 'kund', text: 'Kan ni komma på fredag?', created_at: ago(6) });
    two.db.tables['threads']![0]!['interpretation'] = { reply_needed: { needed: false, message_id: 'm-t1' } };
    await runInboxNotify(two.deps);
    expect(two.sent).toHaveLength(2);
  });

  it('flood mail: one digest per company and hour, without the mail body', async () => {
    const { db, sent, deps } = setup();
    for (const id of ['t1', 't2']) db.thread(id, { draft: '', job: 'failed', draftRow: { warnings: [FLOOD_WARNING] } });
    await runInboxNotify(deps);
    expect(sent.map(m => m.subject)).toEqual(['2 mejl väntar på dig: AI:n har inte läst dem', '2 mejl väntar på dig: AI:n har inte läst dem']);
    expect(sent[0]!.text).not.toContain('evil.example');
    expect(sent[0]!.text).toContain('Vägg – Karin Svensson <karin@kund.se>');
    expect(db.tables['audit_log']!.some(a => a['event'] === 'Flodnotis skickad')).toBe(true);
    expect(db.tables['audit_log']!.some(a => a['event'] === 'Notis skickad')).toBe(false);
    db.thread('t3', { draft: '', job: 'failed', draftRow: { warnings: [FLOOD_WARNING] } });
    await runInboxNotify(deps);
    expect(sent).toHaveLength(2);
    expect(db.tables['inbox_notices']!.some(n => n['message_id'] === 'm-t3')).toBe(false);
  });

  it('coalesces: no second mail within 10 minutes for the same conversation', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1');
    db.tables['audit_log']!.push({ company_id: 'c1', event: 'Notis skickad', created_at: ago(8), after: { thread_id: 't1', source: 'inbox_notify' } });
    await runInboxNotify(deps);
    expect(sent).toHaveLength(0);
    expect(db.tables['inbox_notices']).toHaveLength(0);
  });

  it('retries a failed send once; a mail that reached nobody gives its message back and writes no audit', async () => {
    const { db, deps } = setup();
    db.thread('t1');
    deps.send.mockRejectedValue(new Error('resend_down'));
    expect(await runInboxNotify(deps)).toMatchObject({ notified: 0, mails: 0 });
    expect(deps.send).toHaveBeenCalledTimes(4);
    expect(db.tables['inbox_notices']).toHaveLength(0);
    expect(db.tables['audit_log']).toHaveLength(0);
    deps.send.mockReset();
    deps.send.mockRejectedValueOnce(new Error('blip')).mockResolvedValue('id');
    expect(await runInboxNotify(deps)).toMatchObject({ notified: 1, mails: 2 });
    expect(db.tables['audit_log']).toEqual([expect.objectContaining({ event: 'Notis skickad', after: expect.objectContaining({ key: 'inbox:t1:m-t1' }) })]);
  });

  it('a 409 for the same idempotency key counts as sent', async () => {
    const { db, deps } = setup();
    db.thread('t1');
    deps.send.mockRejectedValue(new Error('resend_409'));
    expect(await runInboxNotify(deps)).toMatchObject({ notified: 1, mails: 2 });
    expect(deps.send).toHaveBeenCalledTimes(2);
    expect(db.tables['inbox_notices']).toHaveLength(1);
  });

  it('under the hourly cap a mail that needs a person goes before "Ny förfrågan"', async () => {
    const { db, sent, deps } = setup({ ...EMAIL, NOTIFY_HOURLY_CAP: '1' });
    db.thread('t2');
    db.reply('t2', 'ai', 'sent');
    db.thread('t1');
    db.earlier('t1');
    db.reply('t1', 'ai', 'not_sent');
    await runInboxNotify(deps);
    expect(new Set(sent.map(m => m.subject))).toEqual(new Set(['Autosvaret till Karin kunde inte skickas']));
  });

  it('a deactivated company gets no mail', async () => {
    const { db, sent, deps } = setup();
    db.tables['companies']![0]!['active'] = false;
    db.thread('t1');
    await runInboxNotify(deps);
    expect(sent).toHaveLength(0);
  });

  it('skips a conversation another run holds the lock for', async () => {
    const { db, sent, deps } = setup();
    db.thread('t1');
    db.rpcResult = name => (name === 'estim_inbox_notify_lock' ? { data: [], error: null } : { data: null, error: null });
    await runInboxNotify(deps);
    expect(sent).toHaveLength(0);
    expect(db.rpcs.map(r => r.name)).toEqual(['estim_inbox_notify_lock', 'estim_inbox_notify_unlock']);
  });

  it('live for email: the heartbeat follows a successful run; after an outage an ops alert and one catch-up mail', async () => {
    const { db, sent, deps } = setup({ ...EMAIL, IP_NOTIFY_RULES: 'email,whatsapp', OPS_ALERT_EMAIL: 'drift@estim.se' });
    db.tables['inbox_notify_heartbeat'] = [{ id: true, last_run_at: ago(120) }];
    db.tables['inbox_notices']!.push({ message_id: 'seed', created_at: ago(48 * 60) }); // the worker ran before
    db.tables['messages']!.push({ id: 'old-wa', company_id: 'c1', thread_id: 'tw', channel: 'wa', from: 'kund', text: 'hej', created_at: ago(90) });
    await runInboxNotify(deps);
    expect(db.tables['inbox_notify_heartbeat']).toEqual([{ id: true, last_run_at: new Date(NOW).toISOString() }]);
    expect(sent.map(m => m.to)).toEqual(['drift@estim.se', 'u1@firma.se', 'u2@firma.se']);
    expect(sent[1]!.subject).toBe('1 meddelande utan notis i estim');
    expect(sent[0]!.text).not.toContain('hej');
    expect(db.tables['inbox_notices']!.find(n => n['message_id'] === 'old-wa')!['kind']).toBe('covered');
    // Live for every channel: the candidates are asked from SQL first (missing here, so today's read follows).
    expect(db.rpcs[0]!.name).toBe('estim_inbox_notify_candidates');
  });

  it('live for email: a failed catch-up is tried again on the next run, behind a fresh heartbeat', async () => {
    const { db, sent, deps } = setup({ ...EMAIL, OPS_ALERT_EMAIL: 'drift@estim.se' });
    db.tables['inbox_notify_heartbeat'] = [{ id: true, last_run_at: ago(120) }];
    db.tables['inbox_notices']!.push({ message_id: 'seed', created_at: ago(48 * 60) }); // the worker ran before
    db.tables['messages']!.push({ id: 'old-wa', company_id: 'c1', thread_id: 'tw', channel: 'wa', from: 'kund', text: 'hej', created_at: ago(90) });
    // EMAIL is live for email only: WhatsApp messages need the whatsapp part, forms the email part.
    db.tables['messages']!.push({ id: 'old-form', company_id: 'c1', thread_id: 'tf', channel: 'form', from: 'kund', text: 'hej', created_at: ago(95) });
    deps.send.mockImplementation(async (m: SystemEmailInput) => { if (m.to !== 'drift@estim.se') throw new Error('resend_down'); sent.push(m); return 'id'; });
    await runInboxNotify(deps);
    expect(db.tables['inbox_notices']!.some(n => n['message_id'] === 'old-form')).toBe(false);
    expect(db.tables['inbox_notify_heartbeat']).toEqual([{ id: true, last_run_at: new Date(NOW).toISOString() }]);
    deps.send.mockImplementation(async (m: SystemEmailInput) => { sent.push(m); return 'id'; });
    await runInboxNotify(deps);
    expect(sent.filter(m => m.subject === '1 meddelande utan notis i estim').map(m => m.to)).toEqual(['u1@firma.se', 'u2@firma.se']);
    expect(db.tables['inbox_notices']!.find(n => n['message_id'] === 'old-form')!['kind']).toBe('covered');
    expect(db.tables['inbox_notices']!.some(n => n['message_id'] === 'old-wa')).toBe(false);
    // At most one catch-up mail an hour.
    db.tables['messages']!.push({ id: 'old-form-2', company_id: 'c1', thread_id: 'tf', channel: 'form', from: 'kund', text: 'igen', created_at: ago(70) });
    await runInboxNotify(deps);
    expect(sent.filter(m => m.subject.includes('utan notis'))).toHaveLength(2);
  });

  it('no catch-up for messages from before the worker recorded anything (turning the flag on sends no burst)', async () => {
    const { db, sent, deps } = setup({ ...EMAIL, IP_NOTIFY_RULES: 'email,whatsapp' });
    db.tables['messages']!.push({ id: 'old-wa', company_id: 'c1', thread_id: 'tw', channel: 'wa', from: 'kund', text: 'hej', created_at: ago(90) });
    await runInboxNotify(deps);
    expect(sent).toHaveLength(0);
    db.tables['inbox_notices']!.push({ message_id: 'seed', created_at: ago(80) }); // the worker started after it
    await runInboxNotify(deps);
    expect(sent).toHaveLength(0);
  });

  it('a broken lock function in test mode (heartbeat already written) skips only the rule conversations', async () => {
    const { db, sent, deps } = setup({ ...ENV, IP_NOTIFY_RULES: 'whatsapp' });
    db.thread('t1', { channel: 'wa' });
    db.thread('t2');
    db.rpcResult = name => (name === 'estim_inbox_notify_lock' ? { data: null, error: { code: '42501' } } : { data: null, error: null });
    expect(await runInboxNotify(deps)).toMatchObject({ ready: true, notified: 1 });
    expect(sent.every(m => m.html.includes('konversation=t2'))).toBe(true);
    expect(db.tables['inbox_notices']!.map(n => n['message_id'])).toEqual(['m-t2']);
  });

  it('a broken lock function fails the run, so the heartbeat does not move and no rule mail is silenced', async () => {
    const { db, sent, deps } = setup();
    db.tables['inbox_notify_heartbeat'] = [{ id: true, last_run_at: ago(1) }];
    db.thread('t1');
    db.rpcResult = name => (name === 'estim_inbox_notify_lock' ? { data: null, error: { code: '42501' } } : { data: null, error: null });
    expect(await runInboxNotify(deps)).toMatchObject({ ready: false, reason: 'read_failed' });
    expect(sent).toHaveLength(0);
    expect(db.tables['inbox_notify_heartbeat']).toEqual([{ id: true, last_run_at: ago(1) }]);
    expect(db.tables['inbox_notices']).toHaveLength(0);
  });

  it('live for email: a failing run alerts operations once the heartbeat is stale and writes no heartbeat', async () => {
    const { db, sent, deps } = setup({ ...EMAIL, OPS_ALERT_EMAIL: 'drift@estim.se' });
    db.tables['inbox_notify_heartbeat'] = [{ id: true, last_run_at: ago(10) }];
    db.thread('t1');
    delete (db.tables as Record<string, unknown>)['threads'];
    expect(await runInboxNotify(deps)).toMatchObject({ ready: false });
    expect(sent.map(m => m.subject)).toEqual(['[estim drift] Notisworkern misslyckas']);
    expect(db.tables['inbox_notify_heartbeat']).toEqual([{ id: true, last_run_at: ago(10) }]);
  });
});
