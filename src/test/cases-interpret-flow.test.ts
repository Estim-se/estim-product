// interpret-request per case (#362 step 3) through the real handler with a fake database and model answer (the harness
// of whatsapp-interpret-flow.test.ts and thanks-interpret-flow.test.ts). One customer, one conversation, two cases:
// case A (outlets) and case B (a charger). The customer's message a3 is stored in A and linked to B with the words
// about the charger. With CASES on for the thread's channel each case sees only its own words, prices only its own
// items, keeps an earlier job's items on a "new request", gets background facts from the other case (never amounts)
// and keeps its own question list. With CASES off the prompt, the tool, the database calls and the saved result are
// today's. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flagParts } from '../../supabase/functions/_shared/feature-flag.ts';

type Msg = { id: string; thread_id: string; from: string; text: string; sent_at: string; created_at: string; delivery_status: string };
type Query = { table: string; columns: string | undefined; filters: [string, unknown][]; update?: Record<string, unknown> };
const state = vi.hoisted(() => ({
  handler: null as null | ((req: Request) => Promise<Response>),
  env: {} as Record<string, string>,
  channel: 'email',
  answer: {} as Record<string, unknown>,
  threads: {} as Record<string, Record<string, unknown>>,
  messages: [] as Msg[],
  links: [] as { message_id: string; thread_id: string; company_id: string; evidence: string[]; linked_by: string }[],
  linksError: null as null | { code: string; message: string },
  calls: [] as { content: { text: string }[]; tool: { input_schema: { properties: Record<string, unknown> } } }[],
  queries: [] as Query[],
  rpc: [] as { name: string; args: Record<string, unknown> }[],
}));
const catalog = [
  { id: 'plain', name: 'Byte av uttag', unit: 'st', role: 'elektriker', hours_per_unit: 0.5, material_per_unit_ex_vat: 60, rot_eligible: true },
  { id: 'charger', name: 'Installation av laddbox', unit: 'st', role: 'elektriker', hours_per_unit: 4, material_per_unit_ex_vat: 900, rot_eligible: true },
  { id: 'dimmer', name: 'Dimmer', unit: 'st', role: 'elektriker', hours_per_unit: 0.5, material_per_unit_ex_vat: 300, rot_eligible: true },
];
const filter = (q: Query, column: string) => q.filters.find(([c]) => c === column)?.[1];
/** The fake database's answer to one query. */
function respond(q: Query, one: boolean): { data: unknown; error: unknown } {
  if (q.update) return { data: null, error: null };
  switch (q.table) {
    case 'threads': {
      const id = filter(q, 'id');
      if (one) return { data: state.threads[String(id)] ?? null, error: null };
      // The customer's cases, newest first.
      const rows = Object.values(state.threads).filter(t => t['customer_id'] === filter(q, 'customer_id'))
        .sort((a, b) => String(b['last_message_at']).localeCompare(String(a['last_message_at'])));
      return { data: rows, error: null };
    }
    case 'companies': return { data: { hourly_rate_ex_vat: 600, travel_fee: 400 }, error: null };
    case 'moments': return { data: catalog, error: null };
    case 'customers': return { data: { name: 'Erik', place: null, address: null }, error: null };
    case 'quotes': return one ? { data: { nr: '1001' }, error: null }
      : { data: [{ thread_id: 'B', nr: '1002', version: 1 }, { thread_id: 'A', nr: '1001', version: 1 }], error: null };
    case 'case_message_links': {
      if (state.linksError) return { data: null, error: state.linksError };
      const byId = new Map(state.messages.map(m => [m.id, m]));
      const here = filter(q, 'thread_id'), stored = filter(q, 'messages.thread_id');
      const rows = state.links.filter(l => l.company_id === filter(q, 'company_id'))
        .filter(l => here !== undefined ? l.thread_id === here : byId.get(l.message_id)?.thread_id === stored)
        .map(l => ({ message_id: l.message_id, thread_id: l.thread_id, evidence: l.evidence, linked_by: l.linked_by,
          messages: here !== undefined ? byId.get(l.message_id) : { thread_id: byId.get(l.message_id)?.thread_id } }));
      return { data: rows, error: null };
    }
    case 'feature_tests': return { data: one ? null : [], error: null };
    case 'messages': {
      // The messages of the cases that store messages linked to this one (shared replies).
      if (!one) {
        const threads = filter(q, 'thread_id') as string[];
        return { data: state.messages.filter(m => threads.includes(m.thread_id)), error: null };
      }
      // The latest customer message of a case: the age of its facts.
      const latest = state.messages.filter(m => m.thread_id === filter(q, 'thread_id') && m.from === 'kund').sort((a, b) => b.sent_at.localeCompare(a.sent_at))[0];
      return { data: latest ? { sent_at: latest.sent_at } : null, error: null };
    }
    default: return { data: null, error: null };
  }
}
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireCompany: async () => ({ companyId: 'test-company', db: {
  from: (table: string) => {
    const q: Query = { table, columns: undefined, filters: [] };
    state.queries.push(q);
    const builder = {
      select: (columns?: string) => { q.columns = columns; return builder; },
      eq: (column: string, value: unknown) => { q.filters.push([column, value]); return builder; },
      in: (column: string, value: unknown) => { q.filters.push([column, value]); return builder; },
      neq: (column: string, value: unknown) => { q.filters.push([`neq:${column}`, value]); return builder; },
      or: () => builder, order: () => builder, limit: () => builder,
      update: (data: Record<string, unknown>) => { q.update = data; return builder; },
      maybeSingle: async () => respond(q, true), single: async () => respond(q, true),
      then: (resolve: (data: unknown) => unknown) => Promise.resolve(respond(q, false)).then(resolve),
    };
    return builder;
  },
  rpc: async (name: string, args: Record<string, unknown>) => { state.rpc.push({ name, args }); return { data: null, error: null }; },
} }) }));
vi.mock('../../supabase/functions/_shared/conversation.ts', () => ({
  loadConversation: async (_db: unknown, threadId: string) => state.messages.filter(m => m.thread_id === threadId)
    .map(({ id, from, text, sent_at, created_at }) => ({ id, from, text, sent_at, created_at })),
  formatConversation: (messages: { from: string; text: string }[]) => messages.map(m => `${m.from}: ${m.text}`).join('\n'),
}));
vi.mock('../../supabase/functions/_shared/log.ts', () => ({ logAiCall: async () => {} }));
vi.mock('../../supabase/functions/_shared/message-job.ts', () => ({ startMessageJob: async () => null }));
vi.mock('../../supabase/functions/_shared/anthropic.ts', () => ({
  AiError: class extends Error {},
  callClaudeTool: async (input: { messages: { content: { text: string }[] }[]; tool: { input_schema: { properties: Record<string, unknown> } } }) => {
    state.calls.push({ content: input.messages[0]!.content, tool: input.tool });
    return { data: structuredClone(state.answer), model: 'test', durationMs: 1, inputTokens: 1, outputTokens: 1 };
  },
}));

const interpretation = (o: Record<string, unknown>) => ({ job_title: 'Uttag', place: null, items: [], assumptions: [], unclear: [], risks: [], customer_questions: [], follow_up_questions: [],
  facts: [], recommended_action: 'offert', confidence: 'hög', why: 'Test', ...o });
const item = (id: string, quantity: number, evidence: string | null) =>
  ({ moment_id: id, moment_name: catalog.find(c => c.id === id)!.name, quantity, unit: 'st', note: null, evidence });
const msg = (id: string, thread: string, from: string, text: string, at: string): Msg =>
  ({ id, thread_id: thread, from, text, sent_at: `2026-12-01T${at}:00+00:00`, created_at: `2026-12-01T${at}:00+00:00`, delivery_status: 'sent' });
const thread = (id: string, channel: string, interp: unknown, at: string) =>
  ({ id, customer_id: 'test-customer', place: null, channel, interpretation: interp, last_message_at: `2026-12-01T${at}:00+00:00` });

const CHARGER_WORDS = 'Laddboxen ska sitta i garaget, 11 kW.';
/** The conversation: two cases of one customer on one channel; a3 is stored in A and its charger words linked to B. */
function conversation(channel: 'email' | 'wa') {
  state.channel = channel;
  state.threads = {
    A: thread('A', channel, { items: [item('plain', 4, 'byta 4 uttag i köket')], facts: [] }, '10:00'),
    B: thread('B', channel, { items: [item('charger', 1, 'en laddbox installerad')], place: 'Villa med betongplatta',
      facts: [{ kind: 'info', text: 'Kunden vill bli kontaktad via sms' }, { kind: 'info', text: 'Garaget har betonggolv' },
        { kind: 'info', text: 'Uppskattat pris 18 000 kr inkl. moms' }] }, '09:40'),
  };
  state.messages = [
    msg('a1', 'A', 'kund', 'Hej! Jag vill byta 4 uttag i köket.', '09:00'),
    msg('a2', 'A', 'vv', 'Tack! Hur långt är det till elcentralen?', '09:10'),
    msg('b1', 'B', 'kund', 'Hej, jag vill också ha en laddbox installerad.', '09:30'),
    msg('b2', 'B', 'vv', 'Hur långt är det till elcentralen?', '09:40'),
    msg('a3', 'A', 'kund', `Vi tar 6 uttag i köket. ${CHARGER_WORDS} Det är 15 meter till elcentralen från garaget.`, '10:00'),
  ];
  state.links = [{ message_id: 'a3', thread_id: 'B', company_id: 'test-company', evidence: [CHARGER_WORDS, 'Det är 15 meter till elcentralen från garaget.'], linked_by: 'ai' }];
}

beforeEach(async () => {
  Object.assign(state, { env: {}, answer: {}, calls: [], queries: [], rpc: [], linksError: null });
  conversation('email');
  // Two weeks after the conversation: within FACT_FRESH_DAYS.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));
  vi.stubGlobal('Deno', { serve: (handler: (req: Request) => Promise<Response>) => { state.handler = handler; }, env: { get: (name: string) => state.env[name] } });
  vi.resetModules();
  const edgeModule = '../../supabase/functions/interpret-request/index.ts';
  await import(/* @vite-ignore */ edgeModule);
});

afterEach(() => { vi.useRealTimers(); });

/** One run for a case: what the model was asked, the database calls and what was saved. */
async function run(threadId: string, env: Record<string, string>, answer: Record<string, unknown>) {
  Object.assign(state, { env, answer: interpretation(answer), calls: [], queries: [], rpc: [] });
  const res = await state.handler!(new Request('https://test.example/interpret-request', { method: 'POST', body: JSON.stringify({ thread_id: threadId }) }));
  const saved = state.queries.find(q => q.table === 'threads' && q.update && 'interpretation' in q.update)?.update as { facts: string[][]; interpretation: Record<string, unknown> } | undefined;
  const quote = state.rpc.find(r => r.name === 'estim_quote')?.args['payload'] as { lines: { t: string; q: number }[] } | undefined;
  return {
    status: res.status, prompt: state.calls[0]?.content.map(c => c.text).join('\n\n') ?? '', asked: JSON.stringify(state.calls),
    saved, savedJson: JSON.stringify(saved), queries: JSON.stringify(state.queries), rpc: JSON.stringify(state.rpc),
    lines: (quote?.lines ?? []).filter(l => l.t !== 'Framkörning').map(l => `${l.t}: ${l.q}`),
  };
}
const caseTables = (queries: string) => (JSON.parse(queries) as Query[]).filter(q => q.table === 'case_message_links' || (q.table === 'threads' && q.filters.some(([c]) => c === 'customer_id')));

// The registry gets CASES' WhatsApp part in step 2; until then a WhatsApp thread is covered by the flag-off tests only.
const CASE_CHANNELS = flagParts('CASES').includes('whatsapp') ? (['email', 'wa'] as const) : (['email'] as const);
const casesOn = (channel: 'email' | 'wa') => ({ CASES: channel === 'wa' ? 'whatsapp' : 'email', JOB_SCOPE: 'email' });
const casesOff = (channel: 'email' | 'wa') => ({ JOB_SCOPE: 'email', ...(channel === 'wa' ? { CASES: 'email' } : {}) });

describe.each(CASE_CHANNELS)('CASES on (%s): a reply about two cases', channel => {
  const both = { job_relation: 'andring', items: [item('plain', 6, 'Vi tar 6 uttag i köket'), item('charger', 1, 'Laddboxen ska sitta i garaget')] };

  it('case A sees its own words only and prices only the outlets', async () => {
    conversation(channel);
    const a = await run('A', casesOn(channel), both);
    expect(a.status).toBe(200);
    expect(a.prompt).toContain('kund: Vi tar 6 uttag i köket.');
    expect(a.prompt).not.toContain('Laddboxen ska sitta');
    expect(a.prompt).not.toContain('15 meter');
    expect(a.lines).toEqual(['Byte av uttag: 3', 'Byte av uttag · material: 6']);
    expect(a.saved!.facts).toContainEqual(['warn', 'Utelämnat, hör till ett annat ärende i konversationen: Installation av laddbox']);
  });

  it('case B sees its own messages and the linked words in time order, and prices only the charger', async () => {
    conversation(channel);
    const b = await run('B', casesOn(channel), both);
    expect(b.status).toBe(200);
    expect(b.prompt).toContain(`kund: Hej, jag vill också ha en laddbox installerad.\nvv: Hur långt är det till elcentralen?\nkund: ${CHARGER_WORDS} … Det är 15 meter till elcentralen från garaget.`);
    expect(b.prompt).not.toContain('6 uttag');
    expect(b.lines).toEqual(['Installation av laddbox: 4', 'Installation av laddbox · material: 1']);
    expect(b.saved!.facts).toContainEqual(['warn', 'Utelämnat, hör till ett annat ärende i konversationen: Byte av uttag']);
  });

  it('with CASES off the same answer prices both items in case A, as today', async () => {
    conversation(channel);
    const off = await run('A', casesOff(channel), both);
    expect(off.prompt).toContain(CHARGER_WORDS);
    expect(off.lines).toEqual(['Byte av uttag: 3', 'Byte av uttag · material: 6', 'Installation av laddbox: 4', 'Installation av laddbox · material: 1']);
  });

  it('facts from the other case: customer facts are used, place facts wait for one question; never amounts, items, the place, a fact here or a warning', async () => {
    conversation(channel);
    const a = await run('A', casesOn(channel), { job_relation: 'andring', place: 'Villa med betongplatta',
      facts: [{ kind: 'info', text: 'Garaget har betonggolv' }, { kind: 'info', text: 'Köket ska ha 6 uttag' }],
      items: [item('plain', 6, 'Vi tar 6 uttag i köket'), item('dimmer', 1, 'Garaget har betonggolv')] });
    expect(a.prompt).toContain('BAKGRUND FRÅN TIDIGARE ÄRENDEN (endast fakta, aldrig beställning eller pris)');
    expect(a.prompt).toContain('GÄLLER (nyligen, samma plats eller om kunden): använd utan att fråga.\n- b2 [hämtat, offert #1002, 2026-12-01] Kunden: Kunden vill bli kontaktad via sms');
    expect(a.prompt).toContain('SAMMA PLATS? p1 (Villa med betongplatta): gäller bara om jobbet är på samma plats.');
    expect(a.prompt).toContain('"Gäller det samma hus som förra gången?", aldrig en fråga per uppgift.\n- b1 [hämtat, offert #1002, 2026-12-01] Boende: Villa med betongplatta\n- b3 [hämtat, offert #1002, 2026-12-01] Material: Garaget har betonggolv');
    // The other case's amount and items never reach the background (the catalog lists every moment anyway).
    const block = a.prompt.slice(a.prompt.indexOf('BAKGRUND FRÅN TIDIGARE ÄRENDEN'));
    expect(block).not.toContain('18 000');
    expect(block).not.toContain('laddbox');
    expect(Object.keys(state.calls[0]!.tool.input_schema.properties)).toContain('borrowed_facts_check');
    // The dimmer rests only on a borrowed fact: not priced, silently, and the confidence is not lowered for it.
    expect(a.lines).toEqual(['Byte av uttag: 3', 'Byte av uttag · material: 6']);
    const facts = a.saved!.facts;
    expect(facts.filter(f => f[0] === 'warn')).toEqual([]);
    expect(a.saved!.interpretation).toMatchObject({ confidence: 'hög', place: null });
    // The craftsman only sees what the AI uses, without marks; the model's borrowed fact and place are not this case's.
    expect(facts).toContainEqual(['info', 'Hämtat från tidigare ärende: Kunden vill bli kontaktad via sms (offert #1002)']);
    expect(facts).not.toContainEqual(['info', 'Garaget har betonggolv']);
    expect(facts).toContainEqual(['info', 'Köket ska ha 6 uttag']);
    expect(state.queries.some(q => q.update && 'place' in q.update)).toBe(false);
    expect((a.saved!.interpretation['borrowed_facts'] as { id: string; scope: string; state: string; thread_id: string; source_date: string }[])
      .map(f => [f.id, f.scope, f.state, f.thread_id, f.source_date]))
      .toEqual([['b1', 'plats', 'samma_plats', 'B', '2026-12-01T09:30:00.000Z'], ['b2', 'kund', 'galler', 'B', '2026-12-01T09:30:00.000Z'], ['b3', 'plats', 'samma_plats', 'B', '2026-12-01T09:30:00.000Z']]);
    expect(a.saved!.interpretation['borrowed_place']).toEqual({});
  });

  it('the customer says it is the same house: the place facts apply', async () => {
    conversation(channel);
    state.messages.push(msg('a4', 'A', 'kund', 'Ja, det är samma hus som förra gången.', '10:05'));
    const a = await run('A', casesOn(channel), { job_relation: 'andring', items: [], borrowed_facts_check: [{ id: 'p1', status: 'samma', evidence: 'samma hus som förra gången' }] });
    expect(a.saved!.interpretation['borrowed_place']).toEqual({ 'plats:villa med betongplatta': { state: 'samma', by: 'kund', evidence: 'samma hus som förra gången' } });
    expect(a.saved!.facts).toContainEqual(['info', 'Hämtat från tidigare ärende: Villa med betongplatta (offert #1002); Kunden vill bli kontaktad via sms (offert #1002); Garaget har betonggolv (offert #1002)']);
  });

  it('another place drops the place facts silently and keeps the customer facts', async () => {
    conversation(channel);
    state.messages.push(msg('a4', 'A', 'kund', 'Uttagen gäller sommarstugan, inte huset.', '10:05'));
    const a = await run('A', casesOn(channel), { job_relation: 'andring', items: [] });
    expect(a.prompt).toContain('Kunden vill bli kontaktad via sms');
    expect(a.prompt).not.toContain('betonggolv');
    expect(a.prompt).not.toContain('SAMMA PLATS');
    expect(a.savedJson).not.toContain('betonggolv');
    expect(a.saved!.facts.filter(f => f[0] === 'warn')).toEqual([]);
  });

  it(`an old fact is not shown to the craftsman; the AI uses it only after asking the customer, when it decides the price`, async () => {
    conversation(channel);
    vi.setSystemTime(new Date('2027-02-15T12:00:00Z'));
    state.messages.push(msg('a4', 'A', 'kund', 'Det är samma hus.', '10:05'));
    const a = await run('A', casesOn(channel), { job_relation: 'andring', items: [] });
    expect(a.prompt).toContain('ÄLDRE ÄN 30 DAGAR: kan ha ändrats. Avgör uppgiften priset: bekräfta den med kunden i en kort fråga bland de andra frågorna (follow_up_questions)');
    expect(a.prompt).not.toContain('GÄLLER');
    expect(a.savedJson).not.toContain('Hämtat från tidigare ärende');
    expect(a.saved!.facts.filter(f => f[0] === 'warn')).toEqual([]);
  });

  it('the question list runs per case: an answer written for the other case never closes this case\'s question', async () => {
    const list = (asked: string) => ({ items: [{ id: 'q1', text: 'Hur långt är det till elcentralen?', status: 'stalld', asked: 1, asked_at: asked, evidence: null, likely: false }] });
    const answer = { job_relation: 'foljdfraga', items: [], question_answers: [{ question_id: 'q1', status: 'besvarad', evidence: '15 meter till elcentralen' }] };
    const env = { ...casesOn(channel), QUESTION_LIST: channel === 'wa' ? 'whatsapp' : 'email' };
    conversation(channel);
    state.threads['A']!['interpretation'] = { items: [], question_list: list('2026-12-01T09:10:00+00:00') };
    state.threads['B']!['interpretation'] = { items: [], question_list: list('2026-12-01T09:40:00+00:00') };
    const a = await run('A', env, answer);
    expect((a.saved!.interpretation['question_list'] as { items: { status: string }[] }).items[0]!.status).toBe('stalld');
    const b = await run('B', env, answer);
    expect((b.saved!.interpretation['question_list'] as { items: { status: string; evidence: string }[] }).items[0]).toMatchObject({ status: 'besvarad', evidence: '15 meter till elcentralen' });
    // With CASES off the whole message is case A's, and the same answer closes A's question.
    state.threads['A']!['interpretation'] = { items: [], question_list: list('2026-12-01T09:10:00+00:00') };
    const off = await run('A', { ...casesOff(channel), QUESTION_LIST: channel === 'wa' ? 'whatsapp' : 'email' }, answer);
    expect((off.saved!.interpretation['question_list'] as { items: { status: string }[] }).items[0]!.status).toBe('besvarad');
  });

  it('the shared reply stored in A counts in B when it answers a message linked to B; A\'s own replies do not', async () => {
    conversation(channel);
    state.messages.push(msg('a5', 'A', 'vv', 'Tack! Vilken ampere har huvudsäkringen för laddboxen?', '10:10'));
    const list = { items: [{ id: 'q1', text: 'Vilken ampere har huvudsäkringen för laddboxen?', status: 'oppen', asked: 0, asked_at: null, evidence: null, likely: false }] };
    state.threads['B']!['interpretation'] = { items: [], question_list: list };
    const env = { ...casesOn(channel), QUESTION_LIST: channel === 'wa' ? 'whatsapp' : 'email' };
    const b = await run('B', env, { job_relation: 'foljdfraga', items: [] });
    expect(b.prompt).toContain('vv: Tack! Vilken ampere har huvudsäkringen för laddboxen?');
    // A's reply to its own first message (a2) is not B's.
    expect(b.prompt).not.toContain('vv: Tack! Hur långt är det till elcentralen?');
    expect((b.saved!.interpretation['question_list'] as { items: { status: string; asked: number }[] }).items[0]).toMatchObject({ status: 'stalld', asked: 1 });
    // With CASES off B reads only its own messages: the question is not asked there.
    const off = await run('B', { ...casesOff(channel), QUESTION_LIST: channel === 'wa' ? 'whatsapp' : 'email' }, { job_relation: 'foljdfraga', items: [] });
    expect(off.prompt).not.toContain('vv: Tack! Vilken ampere');
    expect((off.saved!.interpretation['question_list'] as { items: { status: string }[] }).items[0]!.status).toBe('oppen');
  });

  it('a person link shows the whole message to the linked case', async () => {
    conversation(channel);
    state.links = [{ message_id: 'a3', thread_id: 'B', company_id: 'test-company', evidence: [], linked_by: 'person' }];
    const b = await run('B', casesOn(channel), { job_relation: 'andring', items: [] });
    expect(b.prompt).toContain(`kund: ${state.messages[4]!.text}`);
    // A person's link to B carries no words, so A still sees its whole message too.
    const a = await run('A', casesOn(channel), { job_relation: 'andring', items: [] });
    expect(a.prompt).toContain(`kund: ${state.messages[4]!.text}`);
  });

  it('a missing case_message_links table is today\'s path; a failed read stops before the model is asked', async () => {
    conversation(channel);
    state.linksError = { code: 'PGRST205', message: 'missing' };
    const missing = await run('A', casesOn(channel), both);
    expect(missing.status).toBe(200);
    expect(missing.prompt).toContain(CHARGER_WORDS);
    state.linksError = { code: '57014', message: 'timeout' };
    const failed = await run('A', casesOn(channel), both);
    expect(failed.status).toBe(400);
    expect(state.calls).toEqual([]);
  });
});

describe.each(CASE_CHANNELS)('CASES on (%s): scoping inside a case', channel => {
  // One case, no links: the customer adds a dimmer, and the model calls it a new request.
  const single = () => {
    conversation(channel);
    state.messages = state.messages.filter(m => m.thread_id === 'A');
    state.messages[2] = msg('a3', 'A', 'kund', 'Sen vill jag ha en dimmer i hallen också.', '10:00');
    state.links = [];
    state.threads = { A: state.threads['A']! };
  };
  const newRequest = { job_relation: 'ny_forfragan', items: [item('plain', 4, 'byta 4 uttag i köket'), item('dimmer', 1, 'en dimmer i hallen')] };

  it('"ny_forfragan" keeps the earlier job\'s items under CASES', async () => {
    single();
    const on = await run('A', casesOn(channel), newRequest);
    expect(on.lines).toEqual(['Byte av uttag: 2', 'Byte av uttag · material: 4', 'Dimmer: 0.5', 'Dimmer · material: 1']);
    expect(on.savedJson).not.toContain('Utelämnat från ett tidigare jobb');
  });

  it('and still drops them with CASES off, as today', async () => {
    single();
    const off = await run('A', casesOff(channel), newRequest);
    expect(off.lines).toEqual(['Dimmer: 0.5', 'Dimmer · material: 1']);
    expect(off.saved!.facts).toContainEqual(['warn', 'Utelämnat från ett tidigare jobb: Byte av uttag']);
  });

  it('a first request (no interpretation yet) is still scoped as a new job', async () => {
    single();
    state.threads['A']!['interpretation'] = null;
    const first = await run('A', casesOn(channel), { job_relation: 'foljdfraga', items: [item('plain', 4, 'byta 4 uttag i köket'), item('dimmer', 1, 'en dimmer i hallen')] });
    expect(first.lines).toEqual(['Dimmer: 0.5', 'Dimmer · material: 1']);
  });

  it('without links or other cases the prompt and the tool are the same bytes as with CASES off', async () => {
    single();
    const on = await run('A', casesOn(channel), { job_relation: 'andring', items: [item('plain', 4, 'byta 4 uttag i köket')] });
    const off = await run('A', casesOff(channel), { job_relation: 'andring', items: [item('plain', 4, 'byta 4 uttag i köket')] });
    expect(on.asked).toBe(off.asked);
    expect(on.savedJson).toBe(off.savedJson);
  });
});

describe.each(['email', 'wa'] as const)('CASES off (%s): byte-identical to today', channel => {
  const answer = { job_relation: 'ny_forfragan', items: [item('plain', 6, 'Vi tar 6 uttag i köket'), item('charger', 1, 'Laddboxen ska sitta i garaget')],
    question_answers: [{ question_id: 'q1', status: 'besvarad', evidence: '15 meter till elcentralen' }] };
  // Unset, off, empty, a typo, the other channel only, or left to the page while TEST_COMPANY is off.
  const offEnvs = [{}, { CASES: 'off' }, { CASES: '' }, { CASES: 'sms' }, { CASES: channel === 'wa' ? 'email' : 'whatsapp' }, { CASES: 'test' }];

  it.each([{}, { JOB_SCOPE: 'email', QUESTION_LIST: 'email,whatsapp' }])('prompt, tool, database calls and saved result do not change (other flags %j)', async others => {
    conversation(channel);
    state.threads['A']!['interpretation'] = { items: [item('plain', 4, 'byta 4 uttag i köket')], question_list: { items: [{ id: 'q1', text: 'Hur långt är det till elcentralen?', status: 'stalld', asked: 1, asked_at: null, evidence: null, likely: false }] } };
    const today = await run('A', others, answer);
    expect(today.status).toBe(200);
    expect(caseTables(today.queries)).toEqual([]);
    // Today's result: the whole message is A's, and the charger is priced in A.
    expect(today.prompt).toContain(CHARGER_WORDS);
    expect(today.lines).toContain('Installation av laddbox · material: 1');
    for (const env of offEnvs) {
      const off = await run('A', { ...others, ...env }, answer);
      expect(off.asked, JSON.stringify(env)).toBe(today.asked);
      expect(off.queries, JSON.stringify(env)).toBe(today.queries);
      expect(off.rpc, JSON.stringify(env)).toBe(today.rpc);
      expect(off.savedJson, JSON.stringify(env)).toBe(today.savedJson);
    }
  });
});
