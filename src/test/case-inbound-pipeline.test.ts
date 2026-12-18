// Cases, step 9: the email adapter in ingestMail (supabase/functions/_shared/inbound-pipeline.ts) on the fake database
// (_shared/test-db.ts) with a stubbed fetch and a fake model answer. With CASES off the call list is the golden list of
// _shared/inbound_pipeline_test.ts; with CASES on for email the mail is routed to its case before it is stored, and a
// database without docs/channels/thread-cases.sql keeps today's path. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CASE_CLASSIFY_VERSION } from '../../supabase/functions/_shared/case-classify.ts';

type Row = Record<string, unknown>;
interface DbResult { data: unknown; error: { code?: string; message: string } | null }
interface TestDb {
  tables: Record<string, Row[]>;
  calls: string[];
  users: Record<string, string>;
  rpcs: Record<string, (args: Record<string, unknown>) => DbResult>;
  rows(table: string): Row[];
  note(line: string): void;
  normalized(): string[];
  fail(match: string | RegExp, error?: { code?: string; message: string }, times?: number): void;
}
interface Mail {
  companyId: string; messageKey: string; fromEmail: string; fromName: string | null; subject: string; text: string;
  ts: number | null; attachments: unknown[]; senderCheck?: 'pass' | 'fail' | 'unknown'; headers?: { name: string; value: string }[];
}

const env: Record<string, string | undefined> = {};
const BASE_ENV = {
  SUPABASE_URL: 'https://fake.supabase.test', INTERNAL_FUNCTION_KEY: 'DUMMY_internal', ESTIM_AI_JOB_SECRET: 'DUMMY_job',
  APP_URL: 'https://app.example.test', NYLAS_API_KEY: 'DUMMY_nylas', ANTHROPIC_API_KEY: 'DUMMY_anthropic',
};
const model = { answer: null as unknown, calls: 0, prompts: [] as string[] };
vi.stubGlobal('Deno', { env: { get: (name: string) => env[name] } });

// Edge-only modules are loaded at runtime so their Deno types stay out of the app's TypeScript program.
const pipelineModule = '../../supabase/functions/_shared/inbound-pipeline.ts';
const dbModule = '../../supabase/functions/_shared/test-db.ts';
const { ingestMail, pipelineTiming } = await import(/* @vite-ignore */ pipelineModule) as {
  ingestMail: (db: unknown, mail: Mail, tag: string) => Promise<{ retry?: boolean; after?: () => Promise<void> }>;
  pipelineTiming: { pollMs: number };
};
const { FakeDb, asClient } = await import(/* @vite-ignore */ dbModule) as {
  FakeDb: new (init: { tables: Record<string, Row[]> }) => TestDb;
  asClient: (db: TestDb) => unknown;
};
pipelineTiming.pollMs = 0;

let db: TestDb;
const TRIAGE_NEW = { category: 'forfragan', is_form_mail: false, customer: { name: null, email: null, phone: null } };

beforeEach(() => {
  for (const key of Object.keys(env)) delete env[key];
  Object.assign(env, BASE_ENV);
  model.answer = null;
  model.calls = 0;
  model.prompts = [];
  vi.stubGlobal('Deno', { env: { get: (name: string) => env[name] } });
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname === 'api.anthropic.com') {
      model.calls++;
      model.prompts.push(String((JSON.parse(String(init?.body ?? '{}')) as { messages?: { content?: string }[] }).messages?.[0]?.content ?? ''));
      db.note('fetch model');
      return Response.json({ model: 'fake-model', usage: { input_tokens: 1, output_tokens: 1 },
        content: [{ type: 'tool_use', name: 'sortera_arende', input: model.answer }] });
    }
    db.note(`fetch ${url.pathname}`);
    if (url.pathname.endsWith('/triage-email')) return Response.json(TRIAGE_NEW);
    if (url.pathname.endsWith('/interpret-request')) {
      for (const job of db.rows('ai_jobs')) job['state'] = 'done';
      for (const draft of db.rows('drafts')) draft['text'] = 'Hej! Här är ett utkast.';
      return Response.json({ ok: true });
    }
    if (url.pathname.endsWith('/messages/send')) return Response.json({ data: { id: 'sent_1' } });
    return new Response('not found', { status: 404 });
  });
});
afterEach(() => vi.unstubAllGlobals());

/** The company of the Deno golden tests, with fake receive functions and the case functions of thread-cases.sql. */
function pipelineDb(extra: Record<string, Row[]> = {}): TestDb {
  const fake = new FakeDb({ tables: {
    email_connections: [{ company_id: 'c1', grant_id: 'g-1111', email: 'info@foretag.se', status: 'active' }],
    companies: [{ id: 'c1', name: 'Firma AB' }],
    company_members: [{ company_id: 'c1', user_id: 'u1', role: 'ägare' }],
    thread_cases: [],
    ...extra,
  } });
  fake.users = { u1: 'agare@foretag.se' };
  let n = 0;
  const addMessage = (threadId: string, payload: Row) => {
    fake.tables['messages'] = [...fake.rows('messages'), { id: `msg${n}`, company_id: 'c1', channel: 'email', from: 'kund', thread_id: threadId,
      provider_message_id: payload['provider_message_id'], created_at: new Date().toISOString() }];
    const draft = fake.rows('drafts').find(d => d['thread_id'] === threadId);
    if (draft) Object.assign(draft, { text: '', warnings: [] });
    else fake.tables['drafts'] = [...fake.rows('drafts'), { thread_id: threadId, company_id: 'c1', text: '', warnings: [] }];
    fake.tables['ai_jobs'] = [...fake.rows('ai_jobs'), { id: `j${n}`, state: 'queued' }];
  };
  fake.rpcs['estim_receive'] = args => {
    n++;
    fake.tables['threads'] = [...fake.rows('threads'), { id: `t${n}`, company_id: 'c1', channel: 'email', status: 'ny' }];
    addMessage(`t${n}`, args['payload'] as Row);
    return { data: { id: `t${n}`, job_id: `j${n}`, duplicate: false }, error: null };
  };
  fake.rpcs['estim_receive_email'] = args => {
    n++;
    const payload = args['payload'] as Row;
    fake.tables['threads'] = [...fake.rows('threads'), { id: `t${n}`, company_id: 'c1', channel: 'email', status: 'analys',
      suggested_merge_thread_id: payload['suggested_merge_thread_id'] ?? null, customer_id: fake.rows('customers')[0]?.['id'] ?? null,
      job: payload['job'] ?? null, last_message_at: new Date().toISOString() }];
    addMessage(`t${n}`, payload);
    return { data: { id: `t${n}`, job_id: `j${n}`, duplicate: false }, error: null };
  };
  fake.rpcs['estim_case_receive'] = args => {
    n++;
    const thread = fake.rows('threads').find(t => t['id'] === args['target_thread'])!;
    if (args['mode'] === 'join') thread['status'] = 'analys';
    addMessage(String(thread['id']), args['payload'] as Row);
    return { data: { id: thread['id'], job_id: `j${n}`, duplicate: false }, error: null };
  };
  fake.rpcs['estim_case_route'] = () => ({ data: {}, error: null });
  // docs/channels/case-conversations.sql: the conversation key is the anchor's (its row, else its own id).
  fake.rpcs['estim_case_conversation_join'] = args => {
    const rows = (fake.tables['case_conversations'] ??= []);
    const anchor = String(args['anchor']), tid = String(args['tid']);
    const conv = String(rows.find(r => r['thread_id'] === anchor)?.['conversation_id'] ?? anchor);
    if (!rows.some(r => r['thread_id'] === anchor)) rows.push({ thread_id: anchor, company_id: 'c1', conversation_id: conv });
    const own = rows.find(r => r['thread_id'] === tid);
    if (own) own['conversation_id'] = conv;
    else rows.push({ thread_id: tid, company_id: 'c1', conversation_id: conv });
    return { data: { thread_id: tid, conversation_id: conv }, error: null };
  };
  fake.rpcs['estim_case_link_message'] = args => {
    (fake.tables['case_message_links'] ??= []).push({ message_id: args['mid'], thread_id: args['tid'], evidence: args['evidence'], linked_by: args['linked'] });
    return { data: { message_id: args['mid'], thread_id: args['tid'] }, error: null };
  };
  // docs/channels/case-receive-new.sql: the linked case's job, bound to the linked message, in one step.
  fake.rpcs['estim_case_queue_job'] = args => {
    const id = `lj-${String(args['tid'])}`;
    fake.tables['ai_jobs'] = [...fake.rows('ai_jobs'), { id, company_id: args['cid'], thread_id: args['tid'], interpret: true, incoming_message_id: args['mid'], state: 'queued' }];
    return { data: { thread_id: args['tid'], job_id: id }, error: null };
  };
  fake.rpcs['estim_case_choice_open'] = args => {
    (fake.tables['case_choices'] ??= []).push({ thread_id: args['tid'], parent_thread_id: args['parent'], state: 'vantar' });
    return { data: { thread_id: args['tid'], state: 'vantar' }, error: null };
  };
  return fake;
}

/** A classifier answer with one entry. */
const said = (key: string, relation: string, evidence: string, separate = false) =>
  ({ cases: [{ case: key, relation, separate, evidence: [evidence] }] });

const mail = (over: Partial<Mail> = {}): Mail => ({
  companyId: 'c1', messageKey: 'm1', fromEmail: 'kund@example.com', fromName: 'Kund', subject: 'Offert badrum',
  text: 'Hej, vi vill renovera.', ts: Math.floor(Date.now() / 1000) - 60,
  attachments: [{ name: 'ritning.pdf', type: 'application/pdf', size: 3, load: () => Promise.resolve(new Uint8Array([1, 2, 3])) }],
  ...over,
});
async function run(m: Mail = mail()): Promise<void> {
  const out = await ingestMail(asClient(db), m, 'nylas');
  expect(out.retry).toBeFalsy();
  if (out.after) await out.after();
}
const rpcCalls = (name: string) => db.calls.filter(c => c.startsWith(`rpc.${name}(`));
const rpcArgs = (name: string) => rpcCalls(name).map(c => JSON.parse(c.slice(`rpc.${name}(`.length, -1)) as Record<string, unknown>);

// The golden lists of _shared/inbound_pipeline_test.ts (all flags off), copied so CI runs the comparison.
const GOLDEN_NEW_SENDER = [
  'messages.select(id).eq(company_id,c1).eq(channel,email).eq(provider_message_id,m1).maybeSingle()',
  'messages.select(id,count).eq(company_id,c1).eq(from,kund).eq(channel,email).gte(created_at,<ts>)',
  'customers.select(id).eq(company_id,c1).ilike(email,kund@example.com).limit(5)',
  'ai_calls.select(id,count).eq(company_id,c1).gte(created_at,<ts>)',
  'fetch /functions/v1/triage-email',
  'storage.mail-attachments.upload(c1/inbox/ca0df2c95aa144c1d0ff2ff3/1-ritning.pdf,3,application/pdf)',
  'rpc.estim_receive({"cid":"c1","payload":{"channel":"email","customer_email":"kund@example.com","text":"Hej, vi vill renovera.","provider_message_id":"m1","customer_name":"Kund","sent_at":"<ts>","job":"Offert badrum"}})',
  'messages.update({"attachments":["ritning.pdf"],"attachment_files":[{"name":"ritning.pdf","type":"application/pdf","size":3,"path":"c1/inbox/ca0df2c95aa144c1d0ff2ff3/1-ritning.pdf"}],"email_subject":"Offert badrum"}).eq(company_id,c1).eq(channel,email).eq(provider_message_id,m1)',
  'ai_calls.select(id,count).eq(company_id,c1).gte(created_at,<ts>)',
  'fetch /functions/v1/interpret-request',
  'ai_jobs.select(state).eq(id,j1).maybeSingle()',
  'email_connections.select(grant_id,status,email).eq(company_id,c1).maybeSingle()',
  'audit_log.select(id,count).eq(company_id,c1).eq(event,Notis skickad).contains(after,{"key":"j1"})',
  'audit_log.select(id,count).eq(company_id,c1).eq(event,Notis skickad).gte(created_at,<ts>)',
  'drafts.select(text).eq(thread_id,t1).eq(company_id,c1).maybeSingle()',
  'companies.select(name).eq(id,c1).maybeSingle()',
  'company_members.select(user_id).eq(company_id,c1)',
  'auth.getUserById(u1)',
  'audit_log.insert({"company_id":"c1","event":"Notis skickad","after":{"thread_id":"t1","key":"j1"}})',
  'fetch /v3/grants/g-1111/messages/send',
];
const GOLDEN_KNOWN_SENDER = [
  'messages.select(id).eq(company_id,c1).eq(channel,email).eq(provider_message_id,m1).maybeSingle()',
  'messages.select(id,count).eq(company_id,c1).eq(from,kund).eq(channel,email).gte(created_at,<ts>)',
  'customers.select(id).eq(company_id,c1).ilike(email,kund@example.com).limit(5)',
  'threads.select(id).eq(company_id,c1).eq(channel,email).in(customer_id,["cu1"]).not(status,in,(vunnen,stangd)).limit(1)',
  ...GOLDEN_NEW_SENDER.slice(5),
];
const knownSender = { customers: [{ id: 'cu1', company_id: 'c1', email: 'Kund@Example.com' }],
  threads: [{ id: 't0', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'ny' }] };

describe('CASES off: the golden call lists are unchanged', () => {
  it.each([
    ['unset', {}],
    ['left to the page while TEST_COMPANY is off', { CASES: 'test' }],
  ])('a new sender, CASES %s', async (_name, vars) => {
    Object.assign(env, vars);
    db = pipelineDb();
    await run(mail({ headers: [{ name: 'In-Reply-To', value: '<x@example.com>' }] }));
    expect(db.normalized()).toEqual(GOLDEN_NEW_SENDER);
  });
  it('a sender with an open thread, CASES off', async () => {
    db = pipelineDb(knownSender);
    await run();
    expect(db.normalized()).toEqual(GOLDEN_KNOWN_SENDER);
  });
  it('CASES email is ticked for another company only: unchanged', async () => {
    Object.assign(env, { CASES: 'test', TEST_COMPANY: 'true' });
    db = pipelineDb({ feature_tests: [{ company_id: 'other', flag: 'CASES_EMAIL' }] });
    await run();
    const calls = db.normalized().filter(c => !c.startsWith('feature_tests.'));
    expect(calls).toEqual(GOLDEN_NEW_SENDER);
  });
});

// One customer with an open, a won and a completed case; the company sent out-1 in the won case and out-2 in the
// completed one; the customer's own earlier mail in-1 is in the open case.
const customerCases = (status: Record<string, string> = {}) => ({
  customers: [{ id: 'cu1', company_id: 'c1', email: 'kund@example.com' }],
  threads: [
    { id: 'open', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: status['open'] ?? 'svar', job: 'Badrum', last_message_at: '2026-12-10T09:00:00Z' },
    { id: 'won', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'vunnen', job: 'Kök', last_message_at: '2026-12-05T09:00:00Z' },
    { id: 'done', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'vunnen', job: 'Altan', last_message_at: '2026-11-01T09:00:00Z' },
  ],
  thread_cases: [{ thread_id: 'done', company_id: 'c1', kind: 'huvud', parent_thread_id: null, completed_at: '2026-11-20T00:00:00Z' }],
  quotes: [
    { thread_id: 'open', company_id: 'c1', nr: '1002', version: 1 },
    { thread_id: 'won', company_id: 'c1', nr: '1003', version: 1 },
    { thread_id: 'done', company_id: 'c1', nr: '1004', version: 2 },
  ],
  messages: [
    { id: 'o1', company_id: 'c1', channel: 'email', from: 'vv', thread_id: 'won', rfc_message_id: 'out-1@foretag.se', provider_message_id: 'p-out-1', created_at: '2026-12-05T09:00:00Z' },
    { id: 'o2', company_id: 'c1', channel: 'email', from: 'vv', thread_id: 'done', rfc_message_id: 'out-2@foretag.se', provider_message_id: 'p-out-2', created_at: '2026-11-01T09:00:00Z' },
    { id: 'i1', company_id: 'c1', channel: 'email', from: 'kund', thread_id: 'open', rfc_message_id: 'in-1@example.com', provider_message_id: 'p-in-1', created_at: '2026-12-10T09:00:00Z' },
  ],
});
const replyTo = (id: string) => [{ name: 'Message-ID', value: '<new-1@example.com>' }, { name: 'In-Reply-To', value: `<${id}>` }];
const draftWarnings = (threadId: string) => db.rows('drafts').find(d => d['thread_id'] === threadId)?.['warnings'];
const caseOn = () => Object.assign(env, { CASES: 'email', CHANNEL_AUTOREPLY: 'email' });

describe('CASES on for email: same mail thread', () => {
  it('a follow-up question on a won case stays in it with keep_status and records no auto-send proof', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    model.answer = said('A', 'foljdfraga', 'när kommer ni');
    await run(mail({ text: 'Hej! När kommer ni på måndag?', headers: replyTo('out-1@foretag.se') }));
    expect(rpcArgs('estim_case_receive')).toEqual([expect.objectContaining({ cid: 'c1', target_thread: 'won', mode: 'keep_status',
      payload: expect.objectContaining({ channel: 'email', rfc_message_id: 'new-1@example.com', in_reply_to: 'out-1@foretag.se' }) })]);
    expect(rpcCalls('estim_receive')).toEqual([]);
    expect(rpcCalls('estim_receive_email')).toEqual([]);
    expect(rpcCalls('estim_case_route')).toEqual([]);
    expect(rpcCalls('estim_record_email_sender_proof')).toEqual([]);
    expect(db.rows('threads').find(t => t['id'] === 'won')!['status']).toBe('vunnen');
    expect(draftWarnings('won')).toEqual([]);
    expect(model.calls).toBe(1);
    // The classifier call is logged under the mail-sorting step without content.
    expect(db.rows('ai_calls')).toEqual([expect.objectContaining({ step: 'triage-email', prompt_version: CASE_CLASSIFY_VERSION, input: { cases: 1 }, output: { accepted: true, entries: 1, rejected: 0 } })]);
  });

  it('a change on a won case becomes a new add-on thread linked as tillagg, with a notice to check', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    model.answer = said('A', 'andring', 'lägga till en diskmaskin');
    await run(mail({ text: 'Kan ni också lägga till en diskmaskin?', headers: replyTo('out-1@foretag.se') }));
    expect(rpcCalls('estim_case_receive')).toEqual([]);
    const [created] = rpcArgs('estim_receive_email');
    expect(created).toEqual(expect.objectContaining({ cid: 'c1', payload: expect.objectContaining({ mode: 'new_thread', customer_email: 'kund@example.com' }) }));
    expect((created!['payload'] as Row)['suggested_merge_thread_id']).toBeUndefined();
    const newThread = db.rows('threads').at(-1)!['id'];
    expect(rpcArgs('estim_case_route')).toEqual([{ cid: 'c1', tid: newThread, target: 'won', case_kind: 'tillagg', routed: 'ai', confidence: 0.8 }]);
    // The add-on joins the won case's conversation (the same mail thread).
    expect(rpcArgs('estim_case_conversation_join')).toEqual([{ cid: 'c1', tid: newThread, anchor: 'won' }]);
    expect(draftWarnings(String(newThread))).toEqual(['Sorterat som tillägg till #1003, kontrollera']);
    expect(db.rows('threads').find(t => t['id'] === 'won')!['status']).toBe('vunnen');
  });

  it('a reply in an open case stays in it (join) and may be sent automatically', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    model.answer = said('A', 'andring', 'två handfat');
    await run(mail({ text: 'Vi vill ha två handfat i stället.', headers: replyTo('in-1@example.com') }));
    expect(rpcArgs('estim_case_receive')).toEqual([expect.objectContaining({ target_thread: 'open', mode: 'join' })]);
    expect(rpcCalls('estim_record_email_sender_proof')).toHaveLength(1);
  });

  it('a customer Message-ID from another address is no signal', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    model.answer = said('new', 'ny_forfragan', 'två handfat');
    await run(mail({ fromEmail: 'annan@example.com', text: 'Vi vill ha två handfat i stället.', headers: replyTo('in-1@example.com') }));
    expect(rpcCalls('estim_case_receive')).toEqual([]);
    expect(rpcArgs('estim_receive_email')).toEqual([expect.objectContaining({ payload: expect.objectContaining({ customer_email: 'annan@example.com' }) })]);
    expect(model.calls).toBe(0);
  });

  it('a reply in a completed case becomes a new follow-up case without a model call', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    await run(mail({ text: 'Nu vill vi bygga ett förråd också.', headers: replyTo('out-2@foretag.se') }));
    expect(rpcCalls('estim_case_receive')).toEqual([]);
    const newThread = db.rows('threads').at(-1)!['id'];
    expect(rpcArgs('estim_case_route')).toEqual([{ cid: 'c1', tid: newThread, target: 'done', case_kind: 'uppfoljning', routed: 'rule', confidence: 1 }]);
    expect(model.calls).toBe(0);
  });
});

describe('CASES on for email: a new mail thread', () => {
  it('a quote number of the customer\'s open case joins it', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    model.answer = said('A', 'foljdfraga', 'offert 1002');
    await run(mail({ text: 'Hej, en fråga om offert 1002: ingår rivning?' }));
    expect(rpcArgs('estim_case_receive')).toEqual([expect.objectContaining({ target_thread: 'open', mode: 'join' })]);
  });

  it('without a safe signal the classifier\'s guess is only a merge suggestion, never sent automatically', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    model.answer = said('A', 'foljdfraga', 'badrummet');
    await run(mail({ text: 'Hej igen, hur blir det med badrummet?' }));
    expect(rpcCalls('estim_case_receive')).toEqual([]);
    expect(rpcArgs('estim_receive_email')).toEqual([expect.objectContaining({ payload: expect.objectContaining({ mode: 'new_thread', suggested_merge_thread_id: 'open' }) })]);
    const newThread = String(db.rows('threads').at(-1)!['id']);
    expect(rpcArgs('estim_case_route')).toEqual([{ cid: 'c1', tid: newThread, target: null, case_kind: 'huvud', routed: 'ai', confidence: 0.8 }]);
    expect(draftWarnings(newThread)).toEqual(['Gäller eventuellt #1002, kontrollera']);
    expect(rpcCalls('estim_record_email_sender_proof')).toEqual([]);
  });

  it('the classifier says a new job while the customer has cases: a new case that is never sent automatically', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    model.answer = said('new', 'ny_forfragan', 'carport');
    await run(mail({ text: 'Hej, vi funderar också på att bygga en carport.' }));
    const [created] = rpcArgs('estim_receive_email');
    expect(created).toEqual(expect.objectContaining({ cid: 'c1', payload: expect.objectContaining({ mode: 'new_thread', customer_email: 'kund@example.com' }) }));
    expect((created!['payload'] as Row)['suggested_merge_thread_id']).toBeUndefined();
    const newThread = db.rows('threads').at(-1)!['id'];
    expect(rpcArgs('estim_case_route')).toEqual([{ cid: 'c1', tid: newThread, target: null, case_kind: 'huvud', routed: 'ai', confidence: 0.8 }]);
    expect(rpcCalls('estim_record_email_sender_proof')).toEqual([]);
  });

  it('an answer whose evidence is not in the message is rejected: the latest open case is offered by rule', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    model.answer = said('A', 'foljdfraga', 'påhittat citat');
    await run(mail({ text: 'Hej igen, hur blir det med badrummet?' }));
    const newThread = String(db.rows('threads').at(-1)!['id']);
    expect(rpcArgs('estim_case_route')).toEqual([{ cid: 'c1', tid: newThread, target: null, case_kind: 'huvud', routed: 'rule', confidence: 0.5 }]);
    expect(rpcArgs('estim_receive_email')[0]!['payload']).toEqual(expect.objectContaining({ suggested_merge_thread_id: 'open' }));
    expect(db.rows('ai_calls')).toEqual([expect.objectContaining({ output: { accepted: false, entries: 0, rejected: 1 } })]);
  });

  it('a new customer gets a new case recorded by rule, without a model call', async () => {
    caseOn();
    db = pipelineDb();
    await run();
    expect(rpcArgs('estim_receive_email')).toEqual([expect.objectContaining({ payload: expect.objectContaining({ mode: 'new_thread', customer_name: 'Kund' }) })]);
    expect(rpcArgs('estim_case_route')).toEqual([{ cid: 'c1', tid: 't1', target: null, case_kind: 'huvud', routed: 'rule', confidence: 1 }]);
    expect(model.calls).toBe(0);
    expect(rpcCalls('estim_record_email_sender_proof')).toHaveLength(1);
  });
});

describe('CASES on for email: fallbacks', () => {
  it('without thread_cases (SQL not applied) the mail takes today\'s path', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    db.fail('thread_cases.select', { code: '42P01', message: 'relation "thread_cases" does not exist' });
    await run(mail({ headers: replyTo('out-1@foretag.se') }));
    expect(rpcCalls('estim_receive')).toHaveLength(1);
    expect(rpcCalls('estim_case_receive')).toEqual([]);
    expect(rpcCalls('estim_case_route')).toEqual([]);
    expect(model.calls).toBe(0);
  });

  it('without estim_case_receive the mail takes today\'s path', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    db.fail('rpc.estim_case_receive', { code: 'PGRST202', message: 'Could not find the function' });
    model.answer = said('A', 'andring', 'två handfat');
    await run(mail({ text: 'Vi vill ha två handfat i stället.', headers: replyTo('in-1@example.com') }));
    expect(rpcCalls('estim_case_receive')).toHaveLength(1);
    expect(rpcCalls('estim_receive')).toHaveLength(1);
  });

  it('a case that changed meanwhile (completed, wrong mode) is routed once more and stored, never retried', async () => {
    caseOn();
    env['CASE_RECEIVE_RETRY'] = 'live';
    db = pipelineDb(customerCases());
    db.fail('rpc.estim_case_receive', { code: 'P0001', message: 'Case completed' });
    model.answer = said('A', 'foljdfraga', 'när kommer ni');
    const out = await ingestMail(asClient(db), mail({ text: 'När kommer ni?', headers: replyTo('out-1@foretag.se') }), 'nylas');
    expect(out.retry).toBeFalsy();
    expect(rpcCalls('estim_case_receive')).toHaveLength(2);
  });

  it('a case the function keeps refusing takes today\'s path: the mail is stored and the provider is not asked to retry', async () => {
    caseOn();
    env['CASE_RECEIVE_RETRY'] = 'live';
    db = pipelineDb(customerCases());
    db.fail('rpc.estim_case_receive', { code: 'P0001', message: 'Wrong mode for thread' }, 2);
    model.answer = said('A', 'foljdfraga', 'när kommer ni');
    const out = await ingestMail(asClient(db), mail({ text: 'När kommer ni?', headers: replyTo('out-1@foretag.se') }), 'nylas');
    expect(out.retry).toBeFalsy();
    expect(rpcCalls('estim_case_receive')).toHaveLength(2);
    expect(rpcCalls('estim_receive').length + rpcCalls('estim_receive_email').length).toBe(1);
  });

  it('a failed case read is tried once more and then succeeds', async () => {
    caseOn();
    env['CASE_RECEIVE_RETRY'] = 'live';
    db = pipelineDb(customerCases());
    db.fail('thread_cases.select', { code: '57014', message: 'timeout' });
    const out = await ingestMail(asClient(db), mail({ headers: replyTo('out-1@foretag.se') }), 'nylas');
    expect(out.retry).toBeFalsy();
    expect(db.rows('messages').length).toBeGreaterThan(0);
  });

  it('a case read that keeps failing takes today\'s path instead of retrying for ever', async () => {
    caseOn();
    env['CASE_RECEIVE_RETRY'] = 'live';
    db = pipelineDb(customerCases());
    const before = db.rows('messages').length;
    db.fail('thread_cases.select', { code: '57014', message: 'timeout' }, 2);
    const out = await ingestMail(asClient(db), mail(), 'nylas');
    expect(out.retry).toBeFalsy();
    expect(rpcCalls('estim_case_receive')).toEqual([]);
    expect(db.rows('messages').length).toBe(before + 1);
  });

  it('a database that is down still asks the provider to retry', async () => {
    caseOn();
    env['CASE_RECEIVE_RETRY'] = 'live';
    db = pipelineDb(customerCases());
    db.fail('thread_cases.select', { code: '57014', message: 'timeout' }, 2);
    db.fail(/rpc\.estim_receive/, { code: '57014', message: 'timeout' });
    const out = await ingestMail(asClient(db), mail(), 'nylas');
    expect(out.retry).toBe(true);
  });

  it('with CASE_RECEIVE_RETRY off a refused case and a failed case read ask the provider to retry, as before', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    db.fail('rpc.estim_case_receive', { code: 'P0001', message: 'Case completed' });
    model.answer = said('A', 'foljdfraga', 'när kommer ni');
    const refused = await ingestMail(asClient(db), mail({ text: 'När kommer ni?', headers: replyTo('out-1@foretag.se') }), 'nylas');
    expect(refused.retry).toBe(true);
    expect(rpcCalls('estim_case_receive')).toHaveLength(1);
    expect(rpcCalls('estim_receive').length + rpcCalls('estim_receive_email').length).toBe(0);

    db = pipelineDb(customerCases());
    db.fail('thread_cases.select', { code: '57014', message: 'timeout' });
    const read = await ingestMail(asClient(db), mail({ headers: replyTo('out-1@foretag.se') }), 'nylas');
    expect(read.retry).toBe(true);
  });

  it('an unverified sender is never routed into a case', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    await run(mail({ senderCheck: 'fail', headers: replyTo('out-1@foretag.se') }));
    expect(db.calls.some(c => c.startsWith('thread_cases.'))).toBe(false);
    expect(rpcCalls('estim_case_receive')).toEqual([]);
  });

  it('a failed AI job leaves a won case won', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    env['AI_ENABLED'] = 'false';
    await run(mail({ text: 'När kommer ni?', headers: replyTo('out-1@foretag.se') }));
    expect(rpcArgs('estim_case_receive')).toEqual([expect.objectContaining({ mode: 'keep_status' })]);
    expect(db.calls).toContain('threads.update({"status":"svar"}).eq(id,won).eq(company_id,c1).neq(status,vunnen)');
    expect(db.rows('threads').find(t => t['id'] === 'won')!['status']).toBe('vunnen');
    expect(draftWarnings('won')).toEqual(['AI kunde inte svara just nu', 'Gäller eventuellt en ändring av #1003, kontrollera']);
  });
});

// The test from #362, replayed: a laddbox case, then "a separate job" in the same mail thread, then one reply about both.
const laddbox = (extra: { status?: string; sent?: Row[] } = {}) => ({
  customers: [{ id: 'cu1', company_id: 'c1', email: 'kund@example.com' }],
  threads: [{ id: 'ladd', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: extra.status ?? 'svar', job: 'Uttag och laddbox',
    last_message_at: '2026-12-10T09:00:00Z' }],
  quotes: [{ thread_id: 'ladd', company_id: 'c1', nr: '1010', version: 1 }],
  sent_quotes: extra.sent ?? [],
  messages: [
    { id: 'o-ladd', company_id: 'c1', channel: 'email', from: 'vv', thread_id: 'ladd', rfc_message_id: 'out-ladd@foretag.se', provider_message_id: 'p-out-ladd', created_at: '2026-12-10T09:00:00Z' },
  ],
});
const SEPARATE = 'Vi vill också ha ny belysning i badrummet, men det är ett separat jobb.';
const BOTH = 'Kan du ge info om vad ni använder för märke på laddbox? Jag tänker mig 5 spotlights.';

describe('CASES on for email: one mail thread is one conversation with separate cases', () => {
  it('a reply after Fråga kunden reuses the existing case and never creates another quote choice', async () => {
    caseOn();
    const initial = laddbox({ status: 'skickad' });
    db = pipelineDb({ ...initial,
      case_choices: [{ company_id: 'c1', thread_id: 'ladd', parent_thread_id: 'older', state: 'fraga' }],
      messages: [{ ...initial.messages[0], text: 'Vill du lägga jobbet i samma offert eller en egen offert?',
        delivery_status: 'sent', sent_at: '2026-12-10T09:00:00Z' }],
    });
    const text = 'Ca. 5 meter hög, två meter diameter.\nDen kan vi lägga i en egen offert.';
    // Reproduce the wrong classifier answer: the code must not create a second job from the customer's choice.
    model.answer = said('new', 'ny_forfragan', text, true);
    await run(mail({ text, headers: replyTo('out-ladd@foretag.se') }));
    expect(model.prompts[0]).toContain('väntar på kundens val: samma eller egen offert för detta jobb');
    expect(rpcArgs('estim_case_receive')).toEqual([expect.objectContaining({ target_thread: 'ladd', mode: 'join' })]);
    expect(rpcCalls('estim_receive_email')).toEqual([]);
    expect(rpcCalls('estim_case_choice_open')).toEqual([]);
    expect(db.rows('threads')).toHaveLength(1);
    expect(db.rows('case_choices')[0]!['state']).toBe('fraga');
    expect(rpcCalls('estim_record_email_sender_proof')).toEqual([]);
  });

  it('replays the test: a separate job becomes a new case in the conversation, a reply about both reaches both', async () => {
    caseOn();
    db = pipelineDb(laddbox());

    // 1. "a separate job": a new case, in the laddbox case's conversation, never offered as merge.
    model.answer = { cases: [{ case: 'new', relation: 'ny_forfragan', separate: true, evidence: ['ny belysning i badrummet', 'det är ett separat jobb'] }] };
    await run(mail({ messageKey: 'm1', subject: 'Re: Uttag och laddbox', text: SEPARATE, headers: replyTo('out-ladd@foretag.se') }));
    expect(rpcCalls('estim_case_receive')).toEqual([]);
    const [created] = rpcArgs('estim_receive_email');
    expect((created!['payload'] as Row)['suggested_merge_thread_id']).toBeUndefined();
    const ljus = String(db.rows('threads').at(-1)!['id']);
    expect(rpcArgs('estim_case_route')).toEqual([{ cid: 'c1', tid: ljus, target: null, case_kind: 'huvud', routed: 'ai', confidence: 0.8 }]);
    expect(rpcArgs('estim_case_conversation_join')).toEqual([{ cid: 'c1', tid: ljus, anchor: 'ladd' }]);
    expect(rpcCalls('estim_case_choice_open')).toEqual([]);
    expect(rpcCalls('estim_record_email_sender_proof')).toEqual([]); // the classifier decided: never sent automatically
    expect(draftWarnings(ljus)).toEqual([]);

    // The company answers in the new case; the customer replies to that mail about both jobs.
    db.tables['messages']!.push({ id: 'o-ljus', company_id: 'c1', channel: 'email', from: 'vv', thread_id: ljus, rfc_message_id: 'out-ljus@foretag.se',
      provider_message_id: 'p-out-ljus', created_at: new Date().toISOString() });
    db.calls.length = 0;
    model.prompts = [];
    // 2. The classifier is shown both cases of the conversation (the new one first), not only the replied-to case.
    model.answer = { cases: [
      { case: 'A', relation: 'foljdfraga', separate: false, evidence: ['Jag tänker mig 5 spotlights.'] },
      { case: 'B', relation: 'foljdfraga', separate: false, evidence: ['Kan du ge info om vad ni använder för märke på laddbox?'] },
    ] };
    await run(mail({ messageKey: 'm2', subject: 'Re: Uttag och laddbox', text: BOTH, headers: [{ name: 'Message-ID', value: '<new-2@example.com>' }, { name: 'In-Reply-To', value: '<out-ljus@foretag.se>' }] }));
    expect(model.prompts).toHaveLength(1);
    expect(model.prompts[0]).toMatch(/A \| ingen offert \| pågående \| Re: Uttag och laddbox/);
    expect(model.prompts[0]).toMatch(/B \| Offert #1010 \| pågående \| Uttag och laddbox/);
    // Stored in one case (the first of the answer) ...
    expect(rpcArgs('estim_case_receive')).toEqual([expect.objectContaining({ target_thread: ljus, mode: 'join' })]);
    expect(db.rows('messages').filter(m => m['provider_message_id'] === 'm2').map(m => m['thread_id'])).toEqual([ljus]);
    // ... linked to the other with the customer's own words for it ...
    const mid = db.rows('messages').find(m => m['provider_message_id'] === 'm2')!['id'];
    expect(rpcArgs('estim_case_link_message')).toEqual([{ cid: 'c1', mid, tid: 'ladd', evidence: ['Kan du ge info om vad ni använder för märke på laddbox?'], linked: 'ai' }]);
    for (const words of rpcArgs('estim_case_link_message')[0]!['evidence'] as string[]) expect(BOTH).toContain(words);
    // ... and both cases get an AI run: the stored case through receive, the linked one through its own job.
    // The linked case's job is bound to the linked message itself (stored in another case), so no automatic sender
    // (estim_prepare_auto_send, the channel auto-reply) can match it and send an old draft of that case.
    expect(db.rows('ai_jobs').filter(j => j['thread_id'] === 'ladd')).toEqual([expect.objectContaining({ company_id: 'c1', thread_id: 'ladd', interpret: true, incoming_message_id: mid })]);
    expect(rpcArgs('estim_case_queue_job')).toEqual([{ cid: 'c1', tid: 'ladd', mid }]);
    expect(db.calls.some(c => c.startsWith('ai_jobs.insert'))).toBe(false);
    expect(db.calls.filter(c => c === 'fetch /functions/v1/interpret-request')).toHaveLength(2);
    expect(rpcCalls('estim_record_email_sender_proof')).toEqual([]); // a message about two cases is for a person
    expect(rpcCalls('estim_case_conversation_join')).toEqual([]); // both are already in the conversation
  });

  it('a new job after a sent, unanswered quote: a new case in the conversation that waits for the craftsman\'s choice', async () => {
    caseOn();
    db = pipelineDb(laddbox({ sent: [{ thread_id: 'ladd', company_id: 'c1', decision: null, created_at: '2026-12-09T09:00:00Z' }] }));
    model.answer = said('new', 'ny_forfragan', 'byta alla uttag i garaget');
    await run(mail({ text: 'Vi vill också byta alla uttag i garaget.', headers: replyTo('out-ladd@foretag.se') }));
    const created = String(db.rows('threads').at(-1)!['id']);
    expect(created).not.toBe('ladd');
    expect(rpcArgs('estim_case_conversation_join')).toEqual([{ cid: 'c1', tid: created, anchor: 'ladd' }]);
    expect(rpcArgs('estim_case_choice_open')).toEqual([{ cid: 'c1', tid: created, parent: 'ladd' }]);
    expect(rpcCalls('estim_record_email_sender_proof')).toEqual([]);
    expect(model.prompts[0]).toContain('offerten skickad, kunden har inte svarat');
  });

  it('a new job while no quote was sent stays in the same case as a new version', async () => {
    caseOn();
    db = pipelineDb(laddbox({ sent: [{ thread_id: 'ladd', company_id: 'c1', decision: 'declined', created_at: '2026-12-09T09:00:00Z' }] }));
    model.answer = said('new', 'ny_forfragan', 'byta alla uttag i garaget');
    await run(mail({ text: 'Vi vill också byta alla uttag i garaget.', headers: replyTo('out-ladd@foretag.se') }));
    expect(rpcArgs('estim_case_receive')).toEqual([expect.objectContaining({ target_thread: 'ladd', mode: 'join' })]);
    expect(rpcCalls('estim_receive_email')).toEqual([]);
    expect(rpcCalls('estim_case_choice_open')).toEqual([]);
  });

  it('a link that cannot be written is shown to the craftsman and starts no job', async () => {
    caseOn();
    db = pipelineDb({ ...laddbox(), threads: [...laddbox().threads,
      { id: 'ljus', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'svar', job: 'Belysning', last_message_at: '2026-12-12T09:00:00Z' }],
      case_conversations: [{ thread_id: 'ladd', company_id: 'c1', conversation_id: 'ladd' }, { thread_id: 'ljus', company_id: 'c1', conversation_id: 'ladd' }] });
    db.fail('rpc.estim_case_link_message', { code: 'P0001', message: 'Invalid evidence' });
    model.answer = { cases: [
      { case: 'A', relation: 'foljdfraga', separate: false, evidence: ['5 spotlights'] },
      { case: 'B', relation: 'foljdfraga', separate: false, evidence: ['märke på laddbox'] },
    ] };
    await run(mail({ text: BOTH, headers: replyTo('out-ladd@foretag.se') }));
    expect(rpcArgs('estim_case_receive')).toEqual([expect.objectContaining({ target_thread: 'ljus', mode: 'join' })]);
    expect(db.rows('ai_jobs').filter(j => j['thread_id'] === 'ladd')).toEqual([]);
    expect(draftWarnings('ljus')).toEqual(['En del av meddelandet kunde inte knytas till ett ärende, kontrollera']);
  });

  it('without estim_case_queue_job the linked case gets no job (never a plain insert) and the draft says so', async () => {
    caseOn();
    db = pipelineDb({ ...laddbox(), threads: [...laddbox().threads,
      { id: 'ljus', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'svar', job: 'Belysning', last_message_at: '2026-12-12T09:00:00Z' }],
      case_conversations: [{ thread_id: 'ladd', company_id: 'c1', conversation_id: 'ladd' }, { thread_id: 'ljus', company_id: 'c1', conversation_id: 'ladd' }] });
    db.fail('rpc.estim_case_queue_job', { code: 'PGRST202', message: 'Could not find the function' });
    model.answer = { cases: [
      { case: 'A', relation: 'foljdfraga', separate: false, evidence: ['5 spotlights'] },
      { case: 'B', relation: 'foljdfraga', separate: false, evidence: ['märke på laddbox'] },
    ] };
    await run(mail({ text: BOTH, headers: replyTo('out-ladd@foretag.se') }));
    expect(rpcCalls('estim_case_link_message')).toHaveLength(1);
    expect(db.rows('ai_jobs').filter(j => j['thread_id'] === 'ladd')).toEqual([]);
    expect(db.calls.some(c => c.startsWith('ai_jobs.insert'))).toBe(false);
    expect(db.calls.filter(c => c === 'fetch /functions/v1/interpret-request')).toHaveLength(1);
    expect(draftWarnings('ljus')).toEqual(['Meddelandet gäller också ett annat ärende som inte uppdaterades, kontrollera det ärendet']);
  });

  it('without docs/channels/case-conversations.sql a separate job is a new case offered as merge, as before', async () => {
    caseOn();
    db = pipelineDb(laddbox());
    db.fail('case_conversations.select', { code: '42P01', message: 'relation "case_conversations" does not exist' });
    model.answer = { cases: [{ case: 'new', relation: 'ny_forfragan', separate: true, evidence: ['det är ett separat jobb'] }] };
    await run(mail({ text: SEPARATE, headers: replyTo('out-ladd@foretag.se') }));
    expect(rpcArgs('estim_receive_email')[0]!['payload']).toEqual(expect.objectContaining({ suggested_merge_thread_id: 'ladd' }));
    expect(rpcCalls('estim_case_conversation_join')).toEqual([]);
    expect(rpcCalls('estim_case_link_message')).toEqual([]);
  });
});

describe('CASES on for email: short replies follow the company\'s latest message', () => {
  const threeCases = (extraMessages: Row[], extraLinks: Row[] = []) => ({
    customers: [{ id: 'cu1', company_id: 'c1', email: 'kund@example.com' }],
    threads: [
      { id: 'kok', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'svar', job: 'Köksrenovering', last_message_at: '2026-12-01T09:00:00Z' },
      { id: 'ladd', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'svar', job: 'Laddbox', last_message_at: '2026-12-10T09:00:00Z' },
      { id: 'ljus', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'svar', job: 'Belysning', last_message_at: '2026-12-12T09:00:00Z' },
    ],
    quotes: [
      { thread_id: 'kok', company_id: 'c1', nr: '1001', version: 1 },
      { thread_id: 'ladd', company_id: 'c1', nr: '1010', version: 1 },
      { thread_id: 'ljus', company_id: 'c1', nr: '1011', version: 1 },
    ],
    case_conversations: [
      { thread_id: 'kok', company_id: 'c1', conversation_id: 'kok' },
      { thread_id: 'ladd', company_id: 'c1', conversation_id: 'kok' },
      { thread_id: 'ljus', company_id: 'c1', conversation_id: 'kok' },
    ],
    messages: [
      { id: 'o-kok', company_id: 'c1', channel: 'email', from: 'vv', thread_id: 'kok', text: 'Offert för köket.', delivery_status: 'sent', rfc_message_id: 'out-kok@foretag.se', provider_message_id: 'p-out-kok', sent_at: '2026-12-01T09:00:00Z', created_at: '2026-12-01T09:00:00Z' },
      ...extraMessages,
    ],
    case_message_links: extraLinks,
  });

  it('short reply after a company message about 1 job routes to that job and never the older job', async () => {
    caseOn();
    db = pipelineDb(threeCases([
      { id: 'k-ljus', company_id: 'c1', channel: 'email', from: 'kund', thread_id: 'ljus', text: 'Vi vill ha 5 spotlights.', delivery_status: 'sent', sent_at: '2026-12-12T08:00:00Z', created_at: '2026-12-12T08:00:00Z' },
      { id: 'o-ljus', company_id: 'c1', channel: 'email', from: 'vv', thread_id: 'ljus', text: 'Vi kan installera belysningen på måndag.', delivery_status: 'sent', rfc_message_id: 'out-ljus@foretag.se', provider_message_id: 'p-out-ljus', sent_at: '2026-12-12T09:00:00Z', created_at: '2026-12-12T09:00:00Z' },
    ]));
    // Even if customer replied to the old email header and classifier wrongly chose the older job (C = kok):
    model.answer = said('C', 'foljdfraga', 'Ja, kör');
    await run(mail({ messageKey: 'm-short-1', text: 'Ja, kör', headers: replyTo('out-kok@foretag.se') }));
    expect(model.prompts[0]).toContain('FIRMANS SENASTE MEDDELANDE (gällde: A (Offert #1011 – Belysning)):');
    expect(rpcArgs('estim_case_receive')).toEqual([expect.objectContaining({ target_thread: 'ljus', mode: 'join' })]);
    expect(rpcCalls('estim_case_link_message')).toEqual([]);
  });

  it('short reply after a joint company reply about 2 jobs routes to both, never the older job', async () => {
    caseOn();
    db = pipelineDb(threeCases(
      [
        { id: 'k-both', company_id: 'c1', channel: 'email', from: 'kund', thread_id: 'ljus', text: '5 spotlights och en laddbox.', delivery_status: 'sent', sent_at: '2026-12-12T08:00:00Z', created_at: '2026-12-12T08:00:00Z' },
        { id: 'o-both', company_id: 'c1', channel: 'email', from: 'vv', thread_id: 'ljus', text: 'Vi tar både belysningen och laddboxen på måndag.', delivery_status: 'sent', rfc_message_id: 'out-both@foretag.se', provider_message_id: 'p-out-both', sent_at: '2026-12-12T09:00:00Z', created_at: '2026-12-12T09:00:00Z' },
      ],
      [{ message_id: 'k-both', thread_id: 'ladd', company_id: 'c1', evidence: ['en laddbox'], linked_by: 'ai' }],
    ));
    model.answer = said('C', 'foljdfraga', 'Tack, det låter bra');
    await run(mail({ messageKey: 'm-short-2', text: 'Tack, det låter bra', headers: replyTo('out-both@foretag.se') }));
    expect(model.prompts[0]).toContain('FIRMANS SENASTE MEDDELANDE (gällde: A (Offert #1011 – Belysning), B (Offert #1010 – Laddbox)):');
    expect(rpcArgs('estim_case_receive')).toEqual([expect.objectContaining({ target_thread: 'ljus', mode: 'join' })]);
    const mid = db.rows('messages').find(m => m['provider_message_id'] === 'm-short-2')!['id'];
    expect(rpcArgs('estim_case_link_message')).toEqual([{ cid: 'c1', mid, tid: 'ladd', evidence: ['Tack, det låter bra'], linked: 'rule' }]);
    expect(rpcArgs('estim_case_queue_job')).toEqual([{ cid: 'c1', tid: 'ladd', mid }]);
    expect(db.calls.filter(c => c === 'fetch /functions/v1/interpret-request')).toHaveLength(2);
  });

  it('short reply answering a question about only 1 of 2 jobs in a joint reply routes only to that job', async () => {
    caseOn();
    db = pipelineDb(threeCases(
      [
        { id: 'k-both', company_id: 'c1', channel: 'email', from: 'kund', thread_id: 'ljus', text: '5 spotlights och en laddbox.', delivery_status: 'sent', sent_at: '2026-12-12T08:00:00Z', created_at: '2026-12-12T08:00:00Z' },
        { id: 'o-q', company_id: 'c1', channel: 'email', from: 'vv', thread_id: 'ljus', text: 'Vi återkommer om belysningen. Gällande laddboxen, har ni 3-fas i garaget?', delivery_status: 'sent', rfc_message_id: 'out-q@foretag.se', provider_message_id: 'p-out-q', sent_at: '2026-12-12T09:00:00Z', created_at: '2026-12-12T09:00:00Z' },
      ],
      [{ message_id: 'k-both', thread_id: 'ladd', company_id: 'c1', evidence: ['en laddbox'], linked_by: 'ai' }],
    ));
    // Classifier sees the question is only about B (ladd):
    model.answer = said('B', 'foljdfraga', 'Ja, det har vi');
    await run(mail({ messageKey: 'm-short-3', text: 'Ja, det har vi', headers: replyTo('out-q@foretag.se') }));
    expect(rpcArgs('estim_case_receive')).toEqual([expect.objectContaining({ target_thread: 'ladd', mode: 'join' })]);
    expect(rpcCalls('estim_case_link_message')).toEqual([]);
  });

  it('degrades gracefully when the optional latest-company-message lookup fails', async () => {
    caseOn();
    db = pipelineDb(threeCases([
      { id: 'o-ljus', company_id: 'c1', channel: 'email', from: 'vv', thread_id: 'ljus', text: 'Vi kör måndag.', delivery_status: 'sent', rfc_message_id: 'out-ljus@foretag.se', provider_message_id: 'p-out-ljus', sent_at: '2026-12-12T09:00:00Z', created_at: '2026-12-12T09:00:00Z' },
    ]));
    db.fail('messages.select(id,thread_id,text,sent_at,created_at)', { code: '57014', message: 'timeout' });
    model.answer = said('C', 'foljdfraga', 'Okej');
    await run(mail({ messageKey: 'm-short-4', text: 'Okej', headers: replyTo('out-kok@foretag.se') }));
    // Still succeeds and picks the latest case (ljus), never the older kok:
    expect(rpcArgs('estim_case_receive')).toEqual([expect.objectContaining({ target_thread: 'ljus', mode: 'join' })]);
  });
});
