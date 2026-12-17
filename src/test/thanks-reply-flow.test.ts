// write-reply through the real handler with a fake database and model answer (the harness of
// whatsapp-reply-flow.test.ts), for the two draft flags of supabase/functions/_shared/person-draft.ts:
// THANKS_NO_REPLY and PERSON_DRAFT_KEEP. With both off for the thread the job writes exactly today's draft and reads
// nothing new; with THANKS_NO_REPLY on, a message that only thanks puts the waiting draft back without a model call
// when there is one for that message, and otherwise runs as today unless a quote already reached the customer; with
// PERSON_DRAFT_KEEP on, a person's held text stays in the draft and the AI's text becomes the suggestion in the hold.
// Synthetic data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  handler: null as null | ((req: Request) => Promise<Response>),
  channel: 'email',
  // Set: an AI job (how message-job.ts calls write-reply). Null: a person's own "Försök igen".
  job: 'job-1' as string | null,
  jobState: 'running',
  interpretation: {} as Record<string, unknown>,
  history: [] as { id: string; from: string; text: string; sent_at: string; created_at: string }[],
  // The row of draft_person_holds for the thread.
  hold: null as null | Record<string, unknown>,
  holdTable: 'there' as 'there' | 'missing',
  // False until the SQL that adds draft_person_holds.warnings is applied: that column cannot be read.
  warningsColumn: false,
  // The thread's messages as the messages table holds them (only their attachments are read here).
  messages: [] as { from: string; delivery_status: string; attachments: string[] | null }[],
  writes: [] as { table: string; op: 'update' | 'delete'; data: Record<string, unknown> | null; filters: string[] }[],
  reads: [] as string[],
  failRead: [] as string[],
  throwRead: [] as string[],
  failWrite: [] as string[],
  rpc: [] as { name: string; args: Record<string, unknown> }[],
  replies: [] as { text: string; why: string; answered_questions: string[]; document_ids: string[]; material_product_reference: null }[],
  modelCalls: 0,
  env: {} as Record<string, string>,
  // The boxes ticked on the page "Tester" for this company (test mode).
  ticks: new Set<string>(),
}));
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireCompany: async () => ({ companyId: 'test-company', jobId: state.job, db: {
  from: (table: string) => {
    const b = {
      columns: '', filters: [] as string[], match: [] as ((row: Record<string, unknown>) => boolean)[], op: 'select' as 'select' | 'update' | 'delete', data: null as Record<string, unknown> | null,
      select: (columns?: string) => { b.columns = columns ?? '*'; return b; },
      eq: (column: string, value: unknown) => { b.filters.push(`${column}=${String(value)}`); b.match.push(row => !(column in row) || row[column] === value); return b; },
      neq: (column: string, value: unknown) => { b.filters.push(`${column}!=${String(value)}`); return b; },
      in: (column: string, values: readonly unknown[]) => { b.filters.push(`${column} in [${values.join(',')}]`); b.match.push(row => !(column in row) || values.includes(row[column])); return b; },
      order: () => b, limit: () => b, range: () => b,
      update: (data: Record<string, unknown>) => { b.op = 'update'; b.data = data; return b; },
      delete: () => { b.op = 'delete'; return b; },
      run: async () => {
        if (b.op !== 'select') {
          state.writes.push({ table, op: b.op, data: b.data, filters: [...b.filters] });
          return state.failWrite.includes(table) ? { data: null, error: { code: 'XX000', message: 'write failed' } } : { data: null, error: null };
        }
        state.reads.push(`${table} ${b.columns}`);
        if (state.throwRead.includes(table)) throw new Error('connection lost');
        if (state.failRead.includes(table)) return { data: null, error: { code: 'XX000', message: 'read failed' } };
        if (table === 'feature_tests') return { data: [...state.ticks].map(flag => ({ company_id: 'test-company', flag })), error: null };
        if (table === 'draft_person_holds') {
          if (state.holdTable === 'missing') return { data: null, error: { code: '42P01', message: 'relation does not exist' } };
          // Postgres 42703: the warnings column is not there yet.
          if (b.columns.includes('warnings') && !state.warningsColumn) return { data: null, error: { code: '42703', message: 'column does not exist' } };
          return { data: state.hold, error: null };
        }
        const rows: Record<string, unknown> = {
          threads: { id: 'test-thread', customer_id: 'test-customer', interpretation: state.interpretation },
          companies: { name: 'Testfirma', signature: 'Testfirma AB', settings: [] },
          customers: { name: 'Anna Lind' }, quotes: null,
          drafts: { channel: state.channel, variant: 'std', attachments: [] },
          ai_jobs: { state: state.jobState },
          // The filters of the read are applied to the rows, so a customer's or an undelivered message is not taken.
          messages: state.messages.filter(row => b.match.every(keep => keep(row))),
        };
        return { data: rows[table] ?? null, error: null };
      },
      then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => b.run().then(resolve, reject),
      maybeSingle: () => b.run(), single: () => b.run(),
    };
    return b;
  },
  rpc: async (name: string, args: Record<string, unknown>) => { state.rpc.push({ args, name }); return { data: null, error: null }; },
} }) }));
vi.mock('../../supabase/functions/_shared/conversation.ts', () => ({
  loadConversation: async () => state.history,
  formatConversation: (messages: { from: string; text: string }[]) => messages.map(m => `${m.from}: ${m.text}`).join('\n'),
}));
vi.mock('../../supabase/functions/_shared/log.ts', () => ({ logAiCall: async () => {} }));
vi.mock('../../supabase/functions/_shared/anthropic.ts', () => ({
  AiError: class extends Error {},
  callClaudeTool: async () => {
    state.modelCalls++;
    // The queued answers first, then today's plain reply for every further call (counted in modelCalls).
    const data = state.replies.shift() ?? reply();
    return { data, model: 'test', durationMs: 1, inputTokens: 1, outputTokens: 1 };
  },
}));

const AT = '2026-12-01T10:00:00.000Z';
const REPLY = 'Det låter bra. Vi kollar på det och hör av oss.';
const PERSON = 'Hej Anna! Vi bokat in dig på tisdag.';
const OFFERT = ['Offert #1001 (PDF)'];
const reply = (text = REPLY) => ({ text, why: 'Test', answered_questions: [], document_ids: [], material_product_reference: null });
/** The customer thanks; the company's message before it asks nothing. */
const thanks = () => {
  state.history = [
    { id: 'm1', from: 'kund', text: 'Hej! Jag behöver hjälp med badrummet.', sent_at: '2026-12-01T09:00:00Z', created_at: '2026-12-01T09:00:00.000Z' },
    { id: 'm2', from: 'vv', text: 'Här kommer offerten för badrummet.', sent_at: '2026-12-01T09:10:00Z', created_at: '2026-12-01T09:10:00.000Z' },
    { id: 'm3', from: 'kund', text: 'Tack!', sent_at: '2026-12-01T10:00:00Z', created_at: AT },
  ];
  state.interpretation = { customer_questions: [], follow_up_questions: [], risks: [], assumptions: [], recommended_action: 'fragor',
    reply_needed: { needed: false, reason: 'tack', evidence: 'Tack!', message_id: 'm3' } };
};
/** The customer asks something: an ordinary message, both layers say a reply is needed. */
const question = () => {
  thanks();
  state.history[2]!.text = 'När kan ni komma?';
  (state.interpretation as { reply_needed: unknown }).reply_needed = { needed: true, reason: null, evidence: 'När kan ni komma?', message_id: 'm3' };
};
/** The waiting draft, held when the customer's message (created at AT) emptied it. */
const hold = (fields: Record<string, unknown> = {}) => { state.hold = { thread_id: 'test-thread', company_id: 'test-company',
  person_text: 'Tack själv! Vi hör av oss när offerten är klar.', by_person: false, held_at: AT, ai_text: null, ai_warnings: [], ai_at: null, ...fields }; };
const AI_TEXT = 'Tack själv! Vi hör av oss när offerten är klar.';
const sent = (from: string, attachments: string[], delivery = 'sent') => { state.messages.push({ attachments, delivery_status: delivery, from }); };

beforeEach(async () => {
  Object.assign(state, { channel: 'email', job: 'job-1', jobState: 'running', hold: null, holdTable: 'there', warningsColumn: false, messages: [], writes: [], reads: [],
    failRead: [], throwRead: [], failWrite: [], rpc: [], modelCalls: 0, env: {} });
  state.ticks = new Set();
  state.replies = [reply()];
  thanks();
  vi.stubGlobal('Deno', { serve: (handler: (req: Request) => Promise<Response>) => { state.handler = handler; }, env: { get: (name: string) => state.env[name] } });
  vi.resetModules();
  // Through a variable, as whatsapp-reply-flow.test.ts does, so the project's type check does not reach the Edge code.
  const edgeModule = '../../supabase/functions/write-reply/index.ts';
  await import(/* @vite-ignore */ edgeModule);
});

/** One call: the response, and everything it did that a person can see or that is stored, as bytes. */
async function call() {
  state.writes = []; state.rpc = []; state.modelCalls = 0;
  const res = await state.handler!(new Request('https://test.example/write-reply', { method: 'POST', body: JSON.stringify({ thread_id: 'test-thread' }) }));
  const body = await res.json() as Record<string, unknown>;
  return { status: res.status, body, modelCalls: state.modelCalls, rpc: state.rpc.map(r => r.name), trace: JSON.stringify({ body, modelCalls: state.modelCalls, writes: state.writes, rpc: state.rpc.map(r => r.name) }) };
}
const draftWrite = () => state.writes.find(w => w.table === 'drafts');
const statusWrite = () => state.writes.find(w => w.table === 'threads');
/** The suggestion's update of the hold (the restore's delete is checked on its own). */
const holdWrite = () => state.writes.find(w => w.table === 'draft_person_holds' && w.op === 'update');
const lastStatusWrite = () => state.writes.filter(w => w.table === 'threads').at(-1);
const holdReads = () => state.reads.filter(r => r.startsWith('draft_person_holds'));
const flagReads = () => state.reads.filter(r => r.startsWith('feature_tests')).length;
const messageReads = () => state.reads.filter(r => r.startsWith('messages')).length;

describe('write-reply in job mode with both flags off', () => {
  it.each(['email', 'wa'] as const)('on %s writes today\'s draft and reads neither the holds nor the messages', async channel => {
    state.channel = channel; hold();
    const out = await call();
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ text: REPLY, warnings: [], needs_review: false, attempts: 1 });
    expect(out.body).not.toHaveProperty('thanks_no_reply');
    expect(out.body).not.toHaveProperty('kept_person_draft');
    expect(out.modelCalls).toBe(1);
    expect(draftWrite()).toEqual({ table: 'drafts', op: 'update', data: { text: REPLY, variant: 'std', channel, edited: false, warnings: [], needs_review: false,
      ...(channel === 'wa' ? { document_ids: [] } : {}) }, filters: ['thread_id=test-thread'] });
    expect(statusWrite()).toMatchObject({ data: { status: 'svar' } });
    expect(out.rpc).toEqual(['estim_record_reply_safety']);
    expect(holdReads()).toEqual([]);
    expect(messageReads()).toBe(0);
  });

  it.each([
    {}, { THANKS_NO_REPLY: 'off' }, { THANKS_NO_REPLY: 'whatsapp', PERSON_DRAFT_KEEP: 'whatsapp' }, { THANKS_NO_REPLY: 'liv' },
    { TEST_COMPANY: '0', THANKS_NO_REPLY: 'test', PERSON_DRAFT_KEEP: 'test' }, { TEST_COMPANY: '1', THANKS_NO_REPLY: 'test', PERSON_DRAFT_KEEP: 'test' },
  ])('with %j for an email thread the job does exactly what it does with every flag off', async env => {
    const today = await call();
    expect(today.status).toBe(200);
    expect(today.modelCalls).toBe(1);
    hold({ by_person: true });
    const out = await call();
    expect(out.status, JSON.stringify(env)).toBe(today.status);
    expect(out.trace, JSON.stringify(env)).toBe(today.trace);
    expect(holdReads(), JSON.stringify(env)).toEqual([]);
    expect(messageReads(), JSON.stringify(env)).toBe(0);
  });

  it('with only PERSON_DRAFT_KEEP live for another channel, a hold is not read', async () => {
    hold({ by_person: true }); state.env = { PERSON_DRAFT_KEEP: 'whatsapp' };
    expect((await call()).body).toMatchObject({ text: REPLY });
    expect(holdReads()).toEqual([]);
  });
});

describe('write-reply in job mode with THANKS_NO_REPLY on and a hold for this customer message', () => {
  const restored = { ok: true, text: AI_TEXT, edited: true, warnings: [], needs_review: true, thanks_no_reply: true };

  it.each(['email', 'whatsapp'] as const)('on %s the AI\'s waiting draft is put back without a model call and the hold is deleted', async part => {
    state.channel = part === 'email' ? 'email' : 'wa'; hold(); state.env = { THANKS_NO_REPLY: part };
    const out = await call();
    expect(out.status).toBe(200);
    expect(out.body).toEqual(restored);
    expect(out.modelCalls).toBe(0);
    expect(out.rpc).toEqual([]);
    // Saved for review with nothing about the thanks. `edited` is what keeps every automatic send from taking the text later.
    expect(draftWrite()).toEqual({ table: 'drafts', op: 'update', data: { text: AI_TEXT, variant: 'std', channel: state.channel, edited: true, warnings: [], needs_review: true },
      filters: ['thread_id=test-thread', 'company_id=test-company'] });
    expect(state.writes[1]).toEqual({ table: 'draft_person_holds', op: 'delete', data: null, filters: ['thread_id=test-thread', 'company_id=test-company'] });
    // Only this company's thread.
    expect(statusWrite()).toMatchObject({ data: { status: 'svar' }, filters: ['id=test-thread', 'company_id=test-company'] });
    // The warnings column is asked for first and, until its SQL exists, the hold is read without it.
    expect(holdReads()).toEqual(['draft_person_holds person_text,by_person,held_at,ai_text,warnings', 'draft_person_holds person_text,by_person,held_at,ai_text']);
    expect(messageReads()).toBe(0);
  });

  it('the same with PERSON_DRAFT_KEEP on too, and for a company ticked on the page "Tester"', async () => {
    hold(); state.env = { THANKS_NO_REPLY: 'email', PERSON_DRAFT_KEEP: 'email' };
    expect((await call()).body).toEqual(restored);
    expect(state.modelCalls).toBe(0);
    state.ticks.add('THANKS_NO_REPLY_EMAIL'); state.ticks.add('PERSON_DRAFT_KEEP_EMAIL'); state.env = { TEST_COMPANY: '1', THANKS_NO_REPLY: 'test', PERSON_DRAFT_KEEP: 'test' };
    expect((await call()).body).toEqual(restored);
    expect(state.modelCalls).toBe(0);
    // Seven flags of today and the two draft flags, which a job reads.
    expect(flagReads()).toBe(9);
  });

  it('a person\'s held text comes back as the person\'s text, with only THANKS_NO_REPLY on', async () => {
    hold({ by_person: true, person_text: PERSON }); state.env = { THANKS_NO_REPLY: 'email' };
    const out = await call();
    expect(out.body).toEqual({ ...restored, text: PERSON });
    expect(out.modelCalls).toBe(0);
    expect(draftWrite()!.data).toMatchObject({ text: PERSON, edited: true, warnings: [], needs_review: true });
    expect(holdWrite()).toBeUndefined();
  });

  it('an AI draft that comes back with its warnings is the AI\'s own: not edited, with those warnings', async () => {
    state.warningsColumn = true;
    const warnings = ['Belopp som inte finns i kalkylen: 500 kr'];
    hold({ warnings }); state.env = { THANKS_NO_REPLY: 'email' };
    const out = await call();
    expect(out.body).toEqual({ ...restored, edited: false, warnings });
    expect(draftWrite()!.data).toMatchObject({ text: AI_TEXT, edited: false, warnings, needs_review: true });
    expect(holdReads()).toEqual(['draft_person_holds person_text,by_person,held_at,ai_text,warnings']);
  });

  it('an AI draft whose stored warnings are empty, or not a list of words, counts as one without warnings', async () => {
    state.warningsColumn = true; state.env = { THANKS_NO_REPLY: 'email' };
    for (const warnings of [[], 'inga', [5, null], null]) {
      hold({ warnings });
      expect((await call()).body).toEqual(restored);
      expect(draftWrite()!.data).toMatchObject({ edited: true, warnings: [] });
    }
  });

  it('only the words of a stored list count as warnings: one word left makes the draft the AI\'s own', async () => {
    state.warningsColumn = true; state.env = { THANKS_NO_REPLY: 'email' };
    hold({ warnings: ['Kontrollera adressen', 5] });
    expect((await call()).body).toEqual({ ...restored, edited: false, warnings: ['Kontrollera adressen'] });
    expect(draftWrite()!.data).toMatchObject({ edited: false, warnings: ['Kontrollera adressen'] });
  });

  // Decision: a person's hold comes back with the warnings it was held with, so nothing is lost; it stays edited, which
  // alone keeps every automatic send from taking it.
  it('a person\'s text with warnings stored on the hold is saved edited, with those warnings', async () => {
    state.warningsColumn = true;
    const warnings = ['Belopp som inte finns i kalkylen: 500 kr'];
    hold({ by_person: true, person_text: PERSON, warnings }); state.env = { THANKS_NO_REPLY: 'email' };
    expect((await call()).body).toEqual({ ...restored, text: PERSON, warnings });
    expect(draftWrite()!.data).toMatchObject({ text: PERSON, edited: true, warnings, needs_review: true });
  });

  it('a won case (CASES on) stays "vunnen": the status update leaves it alone', async () => {
    hold(); state.env = { THANKS_NO_REPLY: 'email', CASES: 'email' };
    expect((await call()).status).toBe(200);
    expect(statusWrite()).toEqual({ table: 'threads', op: 'update', data: { status: 'svar' }, filters: ['id=test-thread', 'company_id=test-company', 'status!=vunnen'] });
    expect(draftWrite()!.data).toMatchObject({ text: AI_TEXT, edited: true });
  });

  it('a job that is no longer running writes nothing', async () => {
    hold(); state.jobState = 'done'; state.env = { THANKS_NO_REPLY: 'email' };
    const out = await call();
    expect(out.status).toBe(500);
    expect(out.body).toEqual({ error: 'Kunde inte skriva svaret' });
    expect(state.writes).toEqual([]);
    expect(out.modelCalls).toBe(0);
  });

  it('a draft that cannot be saved keeps the hold and answers 500', async () => {
    hold(); state.failWrite = ['drafts']; state.env = { THANKS_NO_REPLY: 'email' };
    const out = await call();
    expect(out.status).toBe(500);
    expect(out.modelCalls).toBe(0);
    expect(state.writes.map(w => `${w.table}:${w.op}`)).toEqual(['drafts:update']);
  });

  it('a hold made before "Försök igen" (not for this customer message) is not put back', async () => {
    state.env = { THANKS_NO_REPLY: 'email' };
    // Older than the company's last message, and made by an earlier customer message: both are not this run's.
    for (const heldAt of ['2026-12-01T08:00:00.000Z', state.history[0]!.created_at, 'utan tid']) {
      hold({ held_at: heldAt });
      const out = await call();
      expect(out.body).toMatchObject({ text: REPLY });
      expect(out.modelCalls).toBe(1);
      expect(draftWrite()!.data).toMatchObject({ text: REPLY, edited: false });
    }
  });

  it('is never read for a person\'s own call (no job)', async () => {
    state.job = null; hold({ by_person: true }); state.env = { TEST_COMPANY: '1', THANKS_NO_REPLY: 'test', PERSON_DRAFT_KEEP: 'test' };
    const out = await call();
    expect(out.body).toMatchObject({ text: REPLY });
    expect(out.modelCalls).toBe(1);
    expect(holdReads()).toEqual([]);
    // The seven flags read for every call and the four reply-rule flags (CUSTOMER_TIME_ACK, VISIT_PERSON_CHOICE,
    // QUOTE_BASIS_TEXT, OTHER_JOB_QUESTION); the draft flags are read for a job only.
    expect(flagReads()).toBe(11);
  });
});

describe('write-reply in job mode with THANKS_NO_REPLY on and no hold', () => {
  type Row = [from: string, attachments: string[], delivery?: string];
  it.each<[string, Row[]]>([
    ['no message carried the quote', []],
    ['only the customer has an Offert attachment', [['kund', OFFERT]]],
    ['the company\'s quote is not delivered yet', [['ai', OFFERT, 'queued']]],
    ['the attachment is not named like a quote', [['ai', ['Villkor för offert.pdf']]]],
  ])('%s: today\'s flow writes the reply', async (_name, rows) => {
    for (const [from, attachments, delivery] of rows) sent(from, attachments, delivery);
    state.env = { THANKS_NO_REPLY: 'email' };
    const out = await call();
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ text: REPLY, warnings: [], needs_review: false });
    expect(out.body).not.toHaveProperty('thanks_no_reply');
    expect(out.modelCalls).toBe(1);
    expect(draftWrite()!.data).toMatchObject({ text: REPLY, edited: false });
    expect(statusWrite()).toMatchObject({ data: { status: 'svar' } });
    expect(out.rpc).toEqual(['estim_record_reply_safety']);
  });

  it.each(['ai', 'vv'])('a quote reached the customer in a %s message: nothing is written and the thread does not wait for the craftsman', async from => {
    sent('kund', ['Ritning.pdf']); sent(from, ['Offert #1001 (PDF)', 'Villkor.pdf']); state.env = { THANKS_NO_REPLY: 'email' };
    const out = await call();
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ thanks_no_reply: true, nothing_written: true });
    expect(out.modelCalls).toBe(0);
    expect(out.rpc).toEqual([]);
    // "skickad" is the status estim_finish_send gives a thread when the company's reply is delivered.
    expect(state.writes).toEqual([{ table: 'threads', op: 'update', data: { status: 'skickad' }, filters: ['id=test-thread', 'company_id=test-company'] }]);
    expect(messageReads()).toBe(1);
  });

  it('with a quote sent and PERSON_DRAFT_KEEP on there is no text to keep either: the same', async () => {
    sent('ai', OFFERT); state.env = { THANKS_NO_REPLY: 'email', PERSON_DRAFT_KEEP: 'email' };
    expect((await call()).body).toEqual({ thanks_no_reply: true, nothing_written: true });
    expect(state.modelCalls).toBe(0);
    expect(state.writes).toHaveLength(1);
  });

  it('a won case (CASES on) stays "vunnen" here too', async () => {
    sent('ai', OFFERT); state.env = { THANKS_NO_REPLY: 'email', CASES: 'email' };
    expect((await call()).body).toEqual({ thanks_no_reply: true, nothing_written: true });
    expect(state.writes).toEqual([{ table: 'threads', op: 'update', data: { status: 'skickad' }, filters: ['id=test-thread', 'company_id=test-company', 'status!=vunnen'] }]);
  });

  it.each([
    ['the messages cannot be read', () => { sent('ai', OFFERT); state.failRead = ['messages']; }],
    ['the read of the messages throws', () => { sent('ai', OFFERT); state.throwRead = ['messages']; }],
    ['the status cannot be saved', () => { sent('ai', OFFERT); state.failWrite = ['threads']; }],
    ['the hold table is missing (42P01)', () => { state.holdTable = 'missing'; }],
    ['the hold read fails', () => { state.failRead = ['draft_person_holds']; }],
    ['the hold read throws', () => { state.throwRead = ['draft_person_holds']; }],
  ])('%s: today\'s flow writes the reply', async (_name, arrange) => {
    arrange();
    state.env = { THANKS_NO_REPLY: 'email' };
    const out = await call();
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ text: REPLY });
    expect(out.modelCalls).toBe(1);
    expect(draftWrite()!.data).toMatchObject({ text: REPLY, edited: false });
    // After a failed "skickad" the thread's last status is today's "svar".
    expect(lastStatusWrite()).toMatchObject({ data: { status: 'svar' } });
  });

  it('a job that is no longer running is refused as today: no draft and no "skickad"', async () => {
    sent('ai', OFFERT); state.jobState = 'done'; state.env = { THANKS_NO_REPLY: 'email' };
    const out = await call();
    expect(out.status).toBe(500);
    // Today's path runs: the model is asked, the job check after it refuses the draft and the thread goes back to "svar".
    expect(state.writes).toEqual([{ table: 'threads', op: 'update', data: { status: 'svar' }, filters: ['id=test-thread'] }]);
    expect(out.modelCalls).toBe(1);
  });

  it.each([
    ['the hold table is missing (42P01)', () => { state.holdTable = 'missing'; }],
    ['the hold read fails', () => { state.failRead = ['draft_person_holds']; }],
    ['the hold read throws', () => { state.throwRead = ['draft_person_holds']; }],
  ])('%s, with a quote sent: there is no hold to restore, so nothing is written and the thread is "skickad"', async (_name, arrange) => {
    arrange(); sent('ai', OFFERT); state.env = { THANKS_NO_REPLY: 'email' };
    const out = await call();
    expect(out.body).toEqual({ thanks_no_reply: true, nothing_written: true });
    expect(out.modelCalls).toBe(0);
    expect(statusWrite()).toMatchObject({ data: { status: 'skickad' } });
  });

  it('the model alone says thanks (the customer also asks): today\'s flow', async () => {
    sent('ai', OFFERT);
    // The evidence is the customer's own words, so the answer is bound to the message; the code guard sees a question.
    state.history[2]!.text = 'Tack! När kan ni komma?';
    (state.interpretation as { reply_needed: unknown }).reply_needed = { needed: false, reason: 'tack', evidence: 'Tack!', message_id: 'm3' };
    state.env = { THANKS_NO_REPLY: 'email' };
    const out = await call();
    expect(out.body).toMatchObject({ text: REPLY });
    expect(out.modelCalls).toBe(1);
    expect(statusWrite()).toMatchObject({ data: { status: 'svar' } });
  });

  it('the code guard alone says thanks: today\'s flow', async () => {
    sent('ai', OFFERT);
    (state.interpretation as { reply_needed: unknown }).reply_needed = { needed: true, reason: null, evidence: 'Tack!', message_id: 'm3' };
    state.env = { THANKS_NO_REPLY: 'email' };
    const out = await call();
    expect(out.body).toMatchObject({ text: REPLY });
    expect(out.modelCalls).toBe(1);
  });

  it('an answer for an earlier customer message, with other words, or none at all, is not the model\'s say', async () => {
    sent('ai', OFFERT);
    const answers: unknown[] = [undefined, { needed: false, reason: 'tack', evidence: 'Tack!', message_id: 'm1' },
      { needed: false, reason: 'tack', evidence: 'Snällt!', message_id: 'm3' }, { needed: false, reason: 'annat', evidence: 'Tack!', message_id: 'm3' }];
    for (const answer of answers) {
      state.interpretation = { ...state.interpretation, reply_needed: answer };
      const out = await call();
      expect(out.body, JSON.stringify(answer)).toMatchObject({ text: REPLY });
      expect(out.modelCalls, JSON.stringify(answer)).toBe(1);
    }
  });

  it('with the flag live for WhatsApp only, an email thread runs as today', async () => {
    sent('ai', OFFERT); state.env = { THANKS_NO_REPLY: 'whatsapp' };
    expect((await call()).body).toMatchObject({ text: REPLY });
    expect(state.modelCalls).toBe(1);
    expect(messageReads()).toBe(0);
  });

  it('on WhatsApp the same: a quote sent means nothing written and "skickad"', async () => {
    state.channel = 'wa'; sent('ai', OFFERT); state.env = { THANKS_NO_REPLY: 'whatsapp' };
    expect((await call()).body).toEqual({ thanks_no_reply: true, nothing_written: true });
    expect(state.modelCalls).toBe(0);
    expect(statusWrite()).toMatchObject({ data: { status: 'skickad' } });
  });
});

describe('write-reply in job mode with PERSON_DRAFT_KEEP on', () => {
  const suggestion = { ...reply(), text: 'Vi kan komma på tisdag förmiddag. Passar det?' };

  it('a person\'s held text stays in the draft and the AI\'s text becomes the suggestion in the hold', async () => {
    question(); hold({ by_person: true, person_text: PERSON }); state.env = { PERSON_DRAFT_KEEP: 'email' }; state.replies = [suggestion];
    const out = await call();
    expect(out.status).toBe(200);
    expect(out.modelCalls).toBe(1);
    expect(out.body).toEqual({ text: suggestion.text, why: 'Test', answered_questions: [], calc: null, warnings: [], needs_review: false, attempts: 1, kept_person_draft: true });
    expect(holdWrite()).toEqual({ table: 'draft_person_holds', op: 'update', data: { ai_warnings: [], ai_at: expect.any(String) as string, ai_text: suggestion.text },
      filters: ['thread_id=test-thread', 'company_id=test-company'] });
    // The person's draft carries no warning of the AI's text: the price box and the price choice act only on an empty draft.
    expect(draftWrite()).toMatchObject({ op: 'update', data: { text: PERSON, variant: 'std', channel: 'email', edited: true, warnings: [], needs_review: true },
      filters: ['thread_id=test-thread', 'company_id=test-company'] });
    expect(statusWrite()).toMatchObject({ data: { status: 'svar' } });
    // The reply safety of a text nobody can send as it is (it is a suggestion) is not recorded.
    expect(out.rpc).toEqual([]);
    expect(messageReads()).toBe(0);
  });

  it('the rest of the response is today\'s', async () => {
    const today = await call();
    question(); hold({ by_person: true }); state.env = { PERSON_DRAFT_KEEP: 'email' };
    const kept = await call();
    expect(kept.body).toEqual({ ...today.body, kept_person_draft: true });
  });

  it('the warnings of the AI\'s text wait in the hold, never on the person\'s draft', async () => {
    question(); hold({ by_person: true }); state.env = { PERSON_DRAFT_KEEP: 'email' };
    // "Fast pris" for an estimate is flagged on both attempts.
    state.replies = [reply('Vi kan inte ge ett fast pris än.'), reply('Vi kan inte ge ett fast pris än.')];
    const out = await call();
    expect(out.modelCalls).toBe(2);
    const warning = "'Fast pris' används men offerten är en uppskattning";
    expect(out.body).toMatchObject({ warnings: [warning], needs_review: true, kept_person_draft: true });
    expect(holdWrite()!.data).toMatchObject({ ai_warnings: [warning], ai_text: 'Vi kan inte ge ett fast pris än.' });
    expect(draftWrite()!.data).toMatchObject({ text: AI_TEXT, edited: true, warnings: [], needs_review: true });
  });

  it('when no reply could be written because a price is missing (PRICE_GAP_BOX), the warnings wait in the hold', async () => {
    question(); hold({ by_person: true }); state.env = { PERSON_DRAFT_KEEP: 'email', PRICE_GAP_BOX: 'email' };
    state.interpretation = { ...state.interpretation, items: [{ moment_name: 'Flytta elcentral', quantity: 1, unit: 'st' }] };
    const out = await call();
    expect(out.modelCalls).toBe(0);
    expect(out.body).toEqual({ text: '', warnings: ['Pris saknas: Flytta elcentral'], needs_review: true,
      missing_prices: [{ name: 'Flytta elcentral', quantity: 1, unit: 'st' }], kept_person_draft: true });
    expect(holdWrite()!.data).toEqual({ ai_warnings: ['Pris saknas: Flytta elcentral'], ai_at: expect.any(String) as string });
    expect(draftWrite()!.data).toEqual({ text: AI_TEXT, variant: 'std', channel: 'email', edited: true, warnings: [], needs_review: true });
    expect(statusWrite()).toMatchObject({ data: { status: 'svar' } });
  });

  it('without a person\'s hold the price box still leaves today\'s empty draft', async () => {
    question(); state.env = { PERSON_DRAFT_KEEP: 'email', PRICE_GAP_BOX: 'email' };
    state.interpretation = { ...state.interpretation, items: [{ moment_name: 'Flytta elcentral', quantity: 1, unit: 'st' }] };
    const out = await call();
    expect(out.body).toEqual({ text: '', warnings: ['Pris saknas: Flytta elcentral'], needs_review: true, missing_prices: [{ name: 'Flytta elcentral', quantity: 1, unit: 'st' }] });
    expect(draftWrite()!.data).toMatchObject({ text: '', edited: false, warnings: ['Pris saknas: Flytta elcentral'] });
    expect(holdWrite()).toBeUndefined();
  });

  it('with both flags on and an ordinary message, the person\'s text is kept the same way', async () => {
    question(); hold({ by_person: true }); state.env = { THANKS_NO_REPLY: 'email', PERSON_DRAFT_KEEP: 'email' };
    expect((await call()).body).toMatchObject({ kept_person_draft: true });
    expect(draftWrite()!.data).toMatchObject({ text: AI_TEXT, edited: true });
    expect(state.modelCalls).toBe(1);
  });

  it.each(['email', 'wa'] as const)('on %s, and for a company ticked on the page "Tester"', async channel => {
    state.channel = channel;
    state.ticks.add('PERSON_DRAFT_KEEP_' + (channel === 'wa' ? 'WHATSAPP' : 'EMAIL'));
    question(); hold({ by_person: true }); state.env = { TEST_COMPANY: '1', PERSON_DRAFT_KEEP: 'test' };
    const out = await call();
    expect(out.body).toMatchObject({ text: REPLY, kept_person_draft: true });
    expect(draftWrite()!.data).toMatchObject({ text: AI_TEXT, channel, edited: true, warnings: [] });
    expect(holdWrite()!.data).toMatchObject({ ai_text: REPLY });
  });

  it('an AI\'s waiting draft is replaced as today, and its hold is left alone', async () => {
    question(); hold(); state.env = { PERSON_DRAFT_KEEP: 'email' };
    const out = await call();
    expect(out.body).toMatchObject({ text: REPLY });
    expect(out.body).not.toHaveProperty('kept_person_draft');
    expect(draftWrite()!.data).toMatchObject({ text: REPLY, edited: false });
    expect(holdWrite()).toBeUndefined();
    expect(out.rpc).toEqual(['estim_record_reply_safety']);
  });

  it('a suggestion that cannot be stored still puts the person\'s text back', async () => {
    question(); hold({ by_person: true }); state.env = { PERSON_DRAFT_KEEP: 'email' }; state.failWrite = ['draft_person_holds'];
    const out = await call();
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ text: REPLY, kept_person_draft: true });
    expect(draftWrite()!.data).toMatchObject({ text: AI_TEXT, edited: true });
  });

  it('is never read for a person\'s own call (no job)', async () => {
    state.job = null; hold({ by_person: true }); state.env = { PERSON_DRAFT_KEEP: 'email' };
    const out = await call();
    expect(out.body).toMatchObject({ text: REPLY });
    expect(out.body).not.toHaveProperty('kept_person_draft');
    expect(draftWrite()!.data).toMatchObject({ text: REPLY, edited: false });
    expect(holdReads()).toEqual([]);
  });
});
