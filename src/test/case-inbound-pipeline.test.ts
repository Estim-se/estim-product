// Cases, step 9: the email adapter in ingestMail (supabase/functions/_shared/inbound-pipeline.ts) on the fake database
// (_shared/test-db.ts) with a stubbed fetch and a fake model answer. With CASES off the call list is the golden list of
// _shared/inbound_pipeline_test.ts; with CASES on for email the mail is routed to its case before it is stored, and a
// database without docs/channels/thread-cases.sql keeps today's path. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
const model = { answer: null as unknown, calls: 0 };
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
  vi.stubGlobal('Deno', { env: { get: (name: string) => env[name] } });
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname === 'api.anthropic.com') {
      model.calls++;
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
      suggested_merge_thread_id: payload['suggested_merge_thread_id'] ?? null }];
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
  return fake;
}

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
    model.answer = { case_id: 'A', relation: 'foljdfraga', evidence: 'när kommer ni' };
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
    expect(db.rows('ai_calls')).toEqual([expect.objectContaining({ step: 'triage-email', prompt_version: 'case-classify-1', input: { cases: 1 }, output: { accepted: true } })]);
  });

  it('a change on a won case becomes a new add-on thread linked as tillagg, with a notice to check', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    model.answer = { case_id: 'A', relation: 'andring', evidence: 'lägga till en diskmaskin' };
    await run(mail({ text: 'Kan ni också lägga till en diskmaskin?', headers: replyTo('out-1@foretag.se') }));
    expect(rpcCalls('estim_case_receive')).toEqual([]);
    const [created] = rpcArgs('estim_receive_email');
    expect(created).toEqual(expect.objectContaining({ cid: 'c1', payload: expect.objectContaining({ mode: 'new_thread', customer_email: 'kund@example.com' }) }));
    expect((created!['payload'] as Row)['suggested_merge_thread_id']).toBeUndefined();
    const newThread = db.rows('threads').at(-1)!['id'];
    expect(rpcArgs('estim_case_route')).toEqual([{ cid: 'c1', tid: newThread, target: 'won', case_kind: 'tillagg', routed: 'ai', confidence: 0.8 }]);
    expect(draftWarnings(String(newThread))).toEqual(['Sorterat som tillägg till #1003, kontrollera']);
    expect(db.rows('threads').find(t => t['id'] === 'won')!['status']).toBe('vunnen');
  });

  it('a reply in an open case stays in it (join) and may be sent automatically', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    model.answer = { case_id: 'A', relation: 'andring', evidence: 'två handfat' };
    await run(mail({ text: 'Vi vill ha två handfat i stället.', headers: replyTo('in-1@example.com') }));
    expect(rpcArgs('estim_case_receive')).toEqual([expect.objectContaining({ target_thread: 'open', mode: 'join' })]);
    expect(rpcCalls('estim_record_email_sender_proof')).toHaveLength(1);
  });

  it('a customer Message-ID from another address is no signal', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    model.answer = { case_id: 'new', relation: 'ny_forfragan', evidence: 'två handfat' };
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
    model.answer = { case_id: 'A', relation: 'foljdfraga', evidence: 'offert 1002' };
    await run(mail({ text: 'Hej, en fråga om offert 1002: ingår rivning?' }));
    expect(rpcArgs('estim_case_receive')).toEqual([expect.objectContaining({ target_thread: 'open', mode: 'join' })]);
  });

  it('without a safe signal the classifier\'s guess is only a merge suggestion, never sent automatically', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    model.answer = { case_id: 'A', relation: 'foljdfraga', evidence: 'badrummet' };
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
    model.answer = { case_id: 'new', relation: 'ny_forfragan', evidence: 'carport' };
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
    model.answer = { case_id: 'A', relation: 'foljdfraga', evidence: 'påhittat citat' };
    await run(mail({ text: 'Hej igen, hur blir det med badrummet?' }));
    const newThread = String(db.rows('threads').at(-1)!['id']);
    expect(rpcArgs('estim_case_route')).toEqual([{ cid: 'c1', tid: newThread, target: null, case_kind: 'huvud', routed: 'rule', confidence: 0.5 }]);
    expect(rpcArgs('estim_receive_email')[0]!['payload']).toEqual(expect.objectContaining({ suggested_merge_thread_id: 'open' }));
    expect(db.rows('ai_calls')).toEqual([expect.objectContaining({ output: { accepted: false } })]);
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
    model.answer = { case_id: 'A', relation: 'andring', evidence: 'två handfat' };
    await run(mail({ text: 'Vi vill ha två handfat i stället.', headers: replyTo('in-1@example.com') }));
    expect(rpcCalls('estim_case_receive')).toHaveLength(1);
    expect(rpcCalls('estim_receive')).toHaveLength(1);
  });

  it('a case that changed meanwhile (completed, wrong mode) asks the provider to retry', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    db.fail('rpc.estim_case_receive', { code: 'P0001', message: 'Case completed' });
    model.answer = { case_id: 'A', relation: 'foljdfraga', evidence: 'när kommer ni' };
    const out = await ingestMail(asClient(db), mail({ text: 'När kommer ni?', headers: replyTo('out-1@foretag.se') }), 'nylas');
    expect(out.retry).toBe(true);
  });

  it('a failed read retries instead of guessing', async () => {
    caseOn();
    db = pipelineDb(customerCases());
    db.fail('thread_cases.select', { code: '57014', message: 'timeout' });
    const out = await ingestMail(asClient(db), mail(), 'nylas');
    expect(out.retry).toBe(true);
    expect(db.calls.some(c => c.startsWith('rpc.'))).toBe(false);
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
