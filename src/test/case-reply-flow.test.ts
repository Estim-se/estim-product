// Cases, step 4 of #362: write-reply through the real handler with a fake database and model answer (the harness of
// thanks-reply-flow.test.ts). The scenario: one customer, one mail thread, two cases. Laddbox was won with Offert #1004;
// belysning is a new job. One customer message about both is stored in belysning and linked to laddbox. With CASES on
// for the channel belysning writes the one draft, which answers both with amounts only from their own quotes, and the
// laddbox job writes nothing; a waiting choice stops the price draft. With CASES off for the channel the job does
// exactly what it does today. Synthetic data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  handler: null as null | ((req: Request) => Promise<Response>),
  job: 'job-1' as string | null,
  channel: 'email',
  tables: {} as Record<string, Row[]>,
  // Tables that answer as if docs/channels/case-conversations.sql were not applied.
  missingTables: [] as string[],
  failTables: [] as string[],
  writes: [] as { table: string; data: Row | null; filters: string[] }[],
  reads: [] as string[],
  rpc: [] as string[],
  calls: [] as { system: string; messages: { content: string }[] }[],
  replies: [] as { text: string; why: string; answered_questions: string[]; document_ids: string[]; material_product_reference: null }[],
  env: {} as Record<string, string>,
}));
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireCompany: async () => ({ companyId: 'test-company', jobId: state.job, db: {
  from: (table: string) => {
    const b = {
      columns: '', filters: [] as string[], match: [] as ((row: Row) => boolean)[], sort: [] as { column: string; ascending: boolean }[],
      op: 'select' as 'select' | 'update', data: null as Row | null, max: Infinity,
      select: (columns?: string) => { b.columns = columns ?? '*'; return b; },
      eq: (column: string, value: unknown) => { b.filters.push(`${column}=${String(value)}`); b.match.push(row => !(column in row) || row[column] === value); return b; },
      neq: (column: string, value: unknown) => { b.filters.push(`${column}!=${String(value)}`); return b; },
      in: (column: string, values: readonly unknown[]) => { b.filters.push(`${column} in [${values.join(',')}]`); b.match.push(row => !(column in row) || values.includes(row[column])); return b; },
      order: (column: string, options?: { ascending?: boolean }) => { b.sort.push({ column, ascending: options?.ascending !== false }); return b; },
      limit: (n: number) => { b.max = n; return b; }, range: () => b,
      update: (data: Row) => { b.op = 'update'; b.data = data; return b; },
      rows: () => {
        const rows = (state.tables[table] ?? []).filter(row => b.match.every(keep => keep(row)));
        return [...rows].sort((x, y) => {
          for (const { column, ascending } of b.sort) {
            const a = String(x[column] ?? ''), c = String(y[column] ?? '');
            if (a !== c) return (a < c ? -1 : 1) * (ascending ? 1 : -1);
          }
          return 0;
        }).slice(0, b.max);
      },
      run: async (single: boolean) => {
        if (b.op === 'update') { state.writes.push({ table, data: b.data, filters: [...b.filters] }); return { data: null, error: null }; }
        state.reads.push(`${table} ${b.filters.join(' ')}`);
        if (state.missingTables.includes(table)) return { data: null, error: { code: 'PGRST205', message: 'missing' } };
        if (state.failTables.includes(table)) return { data: null, error: { code: 'XX000', message: 'failed' } };
        const rows = b.rows();
        return { data: single ? rows[0] ?? null : rows, error: null };
      },
      then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => b.run(false).then(resolve, reject),
      maybeSingle: () => b.run(true), single: () => b.run(true),
    };
    return b;
  },
  rpc: async (name: string) => { state.rpc.push(name); return { data: null, error: null }; },
} }) }));
vi.mock('../../supabase/functions/_shared/conversation.ts', () => ({
  loadConversation: async (_db: unknown, threadId: string) => (state.tables['messages'] ?? [])
    .filter(m => m['thread_id'] === threadId && m['delivery_status'] === 'sent')
    .sort((a, b) => String(a['sent_at']).localeCompare(String(b['sent_at'])))
    .map(m => ({ id: m['id'], from: m['from'], text: m['text'], sent_at: m['sent_at'], created_at: m['created_at'] })),
  formatConversation: (messages: { from: string; text: string }[]) => messages.map(m => `${m.from}: ${m.text}`).join('\n'),
}));
vi.mock('../../supabase/functions/_shared/log.ts', () => ({ logAiCall: async () => {} }));
vi.mock('../../supabase/functions/_shared/anthropic.ts', () => ({
  AiError: class extends Error {},
  callClaudeTool: async (input: { system: string; messages: { content: string }[] }) => {
    state.calls.push(structuredClone(input));
    const data = state.replies.shift();
    if (!data) throw new Error('Missing test reply');
    return { data, model: 'test', durationMs: 1, inputTokens: 1, outputTokens: 1 };
  },
}));

const SIG = 'Testfirma AB';
const NEWEST = 'Hej! Laddboxen laddar inte bilen längre. Och vad skulle sex spotlights i hallen kosta?';
const EVIDENCE = 'Laddboxen laddar inte bilen längre.';
const reply = (text: string) => ({ text, why: 'Test', answered_questions: [], document_ids: [], material_product_reference: null });
// Both cases answered; amounts only from each case's own quote (laddbox by its number).
const BOTH = 'Sex spotlights i hallen blir 5 250 kr inkl. moms, 4 125 kr efter ROT-avdrag. Laddboxen från offert #1004 på 25 000 kr felsöker vi, vi hör av oss.';

function scenario() {
  const channel = state.channel;
  state.tables = {
    companies: [{ name: 'Testfirma', signature: SIG, settings: [] }],
    customers: [{ name: 'Anna Lind' }],
    ai_jobs: [{ id: 'job-1', state: 'running' }],
    feature_tests: [],
    drafts: [{ thread_id: 'belysning', channel, variant: 'std', attachments: [] }, { thread_id: 'laddbox', channel, variant: 'std', attachments: [] }],
    threads: [
      { id: 'laddbox', company_id: 'test-company', customer_id: 'cust', job: 'Laddbox', status: 'vunnen',
        interpretation: { job_title: 'Laddbox i garaget', follow_up_questions: [], recommended_action: 'offert' } },
      { id: 'belysning', company_id: 'test-company', customer_id: 'cust', job: 'Belysning', status: 'analys',
        interpretation: { job_title: 'Spotlights i hallen', customer_questions: [{ question: 'Vad kostar sex spotlights?' }], follow_up_questions: [], recommended_action: 'offert' } },
    ],
    quotes: [
      { thread_id: 'laddbox', version: 2, nr: '1004', owners: 1, add_on: false, prisform: 'fast', lines: [
        { t: 'Installation laddbox', typ: 'arbete', q: 1, u: 'st', p: 8000, rot: true }, { t: 'Laddbox 11 kW', typ: 'material', q: 1, u: 'st', p: 12000, rot: false }] },
      { thread_id: 'belysning', version: 1, nr: '1005', owners: 1, add_on: false, prisform: 'fast', lines: [
        { t: 'Montering spotlights', typ: 'arbete', q: 6, u: 'st', p: 500, rot: true }, { t: 'Spotlight LED', typ: 'material', q: 6, u: 'st', p: 200, rot: false }] },
    ],
    messages: [
      { id: 'm1', thread_id: 'laddbox', from: 'kund', text: 'Hej, jag vill ha en laddbox i garaget.', delivery_status: 'sent', sent_at: '2026-12-01T09:00:00Z', created_at: '2026-12-01T09:00:00Z', attachments: [] },
      { id: 'm2', thread_id: 'laddbox', from: 'vv', text: 'Här kommer offerten.', delivery_status: 'sent', sent_at: '2026-12-01T10:00:00Z', created_at: '2026-12-01T10:00:00Z', attachments: ['Offert #1004 (PDF)'] },
      { id: 'm3', thread_id: 'belysning', from: 'kund', text: NEWEST, delivery_status: 'sent', sent_at: '2026-12-10T09:00:00Z', created_at: '2026-12-10T09:00:00Z', attachments: [] },
    ],
    case_conversations: [
      { thread_id: 'laddbox', company_id: 'test-company', conversation_id: 'laddbox' },
      { thread_id: 'belysning', company_id: 'test-company', conversation_id: 'laddbox' },
    ],
    case_message_links: [{ message_id: 'm3', thread_id: 'laddbox', company_id: 'test-company', evidence: [EVIDENCE], linked_by: 'ai' }],
    case_choices: [],
  };
}

beforeEach(async () => {
  Object.assign(state, { job: 'job-1', channel: 'email', missingTables: [], failTables: [], writes: [], reads: [], rpc: [], calls: [], replies: [], env: { CASES: 'email' } });
  scenario();
  vi.stubGlobal('Deno', { serve: (handler: (req: Request) => Promise<Response>) => { state.handler = handler; }, env: { get: (name: string) => state.env[name] } });
  vi.resetModules();
  // Through a variable, as whatsapp-reply-flow.test.ts does, so the project's type check does not reach the Edge code.
  const edgeModule = '../../supabase/functions/write-reply/index.ts';
  await import(/* @vite-ignore */ edgeModule);
});

/** One call for a thread: the response and everything stored or sent to the model, as bytes. */
async function call(threadId: string) {
  state.writes = []; state.reads = []; state.rpc = []; state.calls = [];
  const res = await state.handler!(new Request('https://test.example/write-reply', { method: 'POST', body: JSON.stringify({ thread_id: threadId }) }));
  const body = await res.json() as Record<string, unknown>;
  return { status: res.status, body, trace: JSON.stringify({ status: res.status, body, writes: state.writes, rpc: state.rpc, calls: state.calls }) };
}
const draftWrite = () => state.writes.find(w => w.table === 'drafts');
const statusWrite = () => state.writes.find(w => w.table === 'threads');
const caseReads = () => state.reads.filter(r => r.startsWith('case_'));

describe('write-reply with CASES on: one reply for the conversation', () => {
  it('belysning writes the one draft, answering both cases with amounts only from their own quotes', async () => {
    state.replies = [reply(BOTH)];
    const out = await call('belysning');
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ text: BOTH, warnings: [], needs_review: false, attempts: 1 });
    const context = state.calls[0]!.messages[0]!.content;
    expect(context).toContain('FAKTA (offert #1005, enda tillåtna belopp)');
    expect(context).toContain('ANDRA ÄRENDEN SOM KUNDENS SENASTE MEDDELANDE GÄLLER');
    expect(context).toContain('ÄRENDE: Laddbox i garaget');
    expect(context).toContain('Läge: vunnen');
    expect(context).toContain(`  ${EVIDENCE}`);
    expect(context).toContain('Offert #1004 (fast pris): totalt 25 000 kr inkl. moms, 22 000 kr efter ROT-avdrag.');
    // The laddbox block holds only its words for that case, never belysning's question.
    const block = context.slice(context.indexOf('ÄRENDE: Laddbox'), context.indexOf('REGLER FÖR ANDRA ÄRENDEN'));
    expect(block).not.toContain('spotlights');
    expect(draftWrite()).toEqual({ table: 'drafts', data: { text: BOTH, variant: 'std', channel: 'email', edited: false, warnings: [], needs_review: false }, filters: ['thread_id=belysning'] });
    expect(statusWrite()).toMatchObject({ data: { status: 'svar' }, filters: ['id=belysning', 'status!=vunnen'] });
    // Only belysning's draft and status are written; laddbox's quote and draft are never touched.
    expect(state.writes.map(w => w.table)).toEqual(['drafts', 'threads']);
    expect(state.writes.every(w => !w.filters.some(f => f.includes('laddbox')))).toBe(true);
    expect(state.rpc).toEqual(['estim_record_reply_safety']);
  });

  it('the laddbox job writes no draft, calls no model, does not fail and leaves the won case won', async () => {
    const out = await call('laddbox');
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ case_reply_in: 'belysning', nothing_written: true });
    expect(state.calls).toHaveLength(0);
    expect(draftWrite()).toBeUndefined();
    expect(state.rpc).toEqual([]);
    // A quote already reached the customer: back to "skickad", and a won case stays "vunnen".
    expect(state.writes).toEqual([{ table: 'threads', data: { status: 'skickad' }, filters: ['id=laddbox', 'company_id=test-company', 'status!=vunnen'] }]);
  });

  it('a linked case without a sent quote goes back to "svar"; a person\'s own call there is refused without writes', async () => {
    state.tables['messages'] = state.tables['messages']!.filter(m => m['id'] !== 'm2');
    expect((await call('laddbox')).body).toEqual({ case_reply_in: 'belysning', nothing_written: true });
    expect(state.writes).toEqual([{ table: 'threads', data: { status: 'svar' }, filters: ['id=laddbox', 'company_id=test-company', 'status!=vunnen'] }]);
    state.job = null;
    const person = await call('laddbox');
    expect(person.status).toBe(409);
    expect(person.body).toMatchObject({ code: 'case_reply_elsewhere', thread_id: 'belysning' });
    expect(state.writes).toEqual([]);
    expect(state.calls).toHaveLength(0);
  });

  it('another case\'s total without its quote number, or a re-quote, is retried and then needs a person', async () => {
    const wrong = 'Sex spotlights blir 5 250 kr inkl. moms. Laddboxen kostade 25 000 kr. Vi skickar en ny offert för offert #1004.';
    state.replies = [reply(wrong), reply(wrong)];
    const out = await call('belysning');
    expect(state.calls).toHaveLength(2);
    expect(state.calls[1]!.messages.at(-1)!.content).toContain('i samma mening som offertnumret');
    expect(out.body['needs_review']).toBe(true);
    expect(out.body['warnings']).toEqual([
      'Belopp för ett annat ärende utan offertnumret: 25000 kr (offert #1004). Nämn beloppet bara i samma mening som offertnumret',
      'Ärenderegel: prissätt eller ändra inte offert #1004 i det här svaret',
    ]);
    expect(draftWrite()!.data).toMatchObject({ needs_review: true });
  });

  it('an amount from no case\'s quote is a problem', async () => {
    state.replies = [reply('Sex spotlights blir 6 000 kr.'), reply('Sex spotlights blir 6 000 kr.')];
    const out = await call('belysning');
    expect(out.body['warnings']).toEqual(['Belopp som inte finns i kalkylen: 6000 kr']);
    expect(out.body['needs_review']).toBe(true);
  });

  it('a waiting choice (vantar): no price draft, the craftsman\'s notice instead, no model call', async () => {
    state.tables['case_choices'] = [{ thread_id: 'belysning', company_id: 'test-company', parent_thread_id: 'laddbox', state: 'vantar' }];
    const out = await call('belysning');
    expect(out.body).toEqual({ text: '', warnings: ['Kunden nämner ett nytt jobb: välj Lägg i samma offert, Eget ärende eller Fråga kunden.'], needs_review: true, case_choice: 'vantar' });
    expect(state.calls).toHaveLength(0);
    expect(draftWrite()!.data).toEqual({ text: '', variant: 'std', channel: 'email', edited: false, warnings: ['Kunden nämner ett nytt jobb: välj Lägg i samma offert, Eget ärende eller Fråga kunden.'], needs_review: true });
  });

  it('the choice "fraga": the reply asks whether the job goes in offert #1004, with no amount for the new job', async () => {
    state.tables['case_choices'] = [{ thread_id: 'belysning', company_id: 'test-company', parent_thread_id: 'laddbox', state: 'fraga' }];
    const ask = 'Laddboxen i offert #1004 felsöker vi. Vill du att spotlightsen läggs till i offert #1004, eller ska de bli en egen offert?';
    state.replies = [reply('Sex spotlights blir 5 250 kr.'), reply(ask)];
    const out = await call('belysning');
    const context = state.calls[0]!.messages[0]!.content;
    expect(context).toContain('VAL FÖR NYTT JOBB: Kunden har redan fått offert #1004 för ett annat jobb.');
    expect(context).toContain('FAKTA: Inga belopp för det nya jobbet i det här svaret.');
    expect(context).not.toContain('FAKTA (offert #1005');
    expect(state.calls[1]!.messages.at(-1)!.content).toContain('Ärenderegel: inga belopp för det nya jobbet');
    expect(out.body).toMatchObject({ text: ask, warnings: [], needs_review: false });
  });

  it('no conversation row or missing tables: today\'s draft, nothing else read', async () => {
    state.tables['case_conversations'] = [];
    state.replies = [reply('Sex spotlights blir 5 250 kr inkl. moms.')];
    const alone = await call('belysning');
    expect(alone.body).toMatchObject({ warnings: [], needs_review: false });
    expect(caseReads().map(r => r.split(' ')[0])).toEqual(['case_conversations', 'case_choices']);
    scenario(); state.missingTables = ['case_conversations', 'case_choices'];
    state.replies = [reply('Sex spotlights blir 5 250 kr inkl. moms.')];
    expect((await call('belysning')).trace).toBe(alone.trace);
  });

  it('a failed read writes today\'s draft for a person, with a warning', async () => {
    state.failTables = ['case_message_links'];
    state.replies = [reply('Sex spotlights blir 5 250 kr inkl. moms.')];
    const out = await call('belysning');
    expect(out.body['warnings']).toEqual(['Ärendena i konversationen kunde inte läsas: kontrollera att svaret gäller rätt ärende innan det skickas.']);
    expect(out.body['needs_review']).toBe(true);
  });
});

describe('write-reply with CASES off for the channel: exactly today', () => {
  // The same reply with the case tables gone is today's write-reply: the trace (response, writes, model input) must
  // not change, and no case table is read.
  it.each([
    ['email', {}], ['email', { CASES: '' }], ['email', { CASES: 'whatsapp' }], ['email', { TEST_COMPANY: '1', CASES: 'test' }],
    ['wa', {}], ['wa', { CASES: 'email' }],
  ] as const)('%s thread with %j', async (channel, env) => {
    state.channel = channel; scenario();
    const text = 'Sex spotlights blir 5 250 kr inkl. moms.';
    // Two answers, so a channel whose checks ask for a retry runs the same way both times.
    state.env = { ...env }; state.replies = [reply(text), reply(text)];
    const withCases = await call('belysning');
    expect(caseReads()).toEqual([]);
    // Today: no case tables at all.
    scenario();
    for (const t of ['case_conversations', 'case_message_links', 'case_choices']) delete state.tables[t];
    state.env = {}; state.replies = [reply(text), reply(text)];
    const today = await call('belysning');
    expect(withCases.trace).toBe(today.trace);
    expect(withCases.body).not.toHaveProperty('case_reply_in');
  });

  it.each(['email', 'wa'])('the laddbox job on a %s thread is refused as today (the company wrote last there)', async channel => {
    state.channel = channel; scenario(); state.env = channel === 'wa' ? { CASES: 'email' } : {};
    const out = await call('laddbox');
    expect(out.status).toBe(409);
    expect(out.body).toMatchObject({ code: 'customer_reply_required' });
    expect(caseReads()).toEqual([]);
    expect(state.writes).toEqual([]);
  });
});
