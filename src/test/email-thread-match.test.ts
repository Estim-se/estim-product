// IP_THREAD_MATCH (test mode, part email; supabase/functions/_shared/inbound-pipeline.ts, rules in mail-identity.ts):
// a customer's reply to an AI reply finds its thread through the mail headers, and a mail from a customer whose only
// threads are won or closed is linked to them for a person to check (merge suggestion, warning, no auto-send proof).
// Flag off: the existing suites (email-triage-known-customer, inbound_pipeline_test) keep their golden call lists.
// Synthetic data and the fake database only.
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
  companyId: string;
  messageKey: string;
  fromEmail: string;
  fromName: string | null;
  subject: string;
  text: string;
  ts: number | null;
  attachments: { name: string; type: string; size: number; load: () => Promise<Uint8Array> }[];
  senderCheck?: 'pass' | 'fail' | 'unknown';
  threadHeaders?: { messageId: string | null; inReplyTo: string[]; references: string[] };
}
type SenderThread =
  | { kind: 'none' }
  | { kind: 'open'; threadId: string; earlier?: { threadId: string; status: string; job: string | null } }
  | { kind: 'ambiguous' }
  | { kind: 'earlier'; threadId: string; status: string; job: string | null };
type TRow = { id: string; status: string; job?: string | null; suggested_merge_thread_id?: string | null };
interface Candidate {
  threadId: string; from: 'vv' | 'kund'; rfcMessageId: string | null; providerMessageId: string | null;
  threadStatus: string; customerEmail: string | null;
}

const env: Record<string, string | undefined> = {};
const BASE_ENV = {
  SUPABASE_URL: 'https://fake.supabase.test',
  INTERNAL_FUNCTION_KEY: 'DUMMY_internal',
  ESTIM_AI_JOB_SECRET: 'DUMMY_job',
  APP_URL: 'https://app.example.test',
  NYLAS_API_KEY: 'DUMMY_nylas',
  ANTHROPIC_API_KEY: 'DUMMY_anthropic',
};
vi.stubGlobal('Deno', { env: { get: (name: string) => env[name] } });

const pipelineModule = '../../supabase/functions/_shared/inbound-pipeline.ts';
const identityModule = '../../supabase/functions/_shared/mail-identity.ts';
const dbModule = '../../supabase/functions/_shared/test-db.ts';
const { ingestMail, pipelineTiming } = await import(/* @vite-ignore */ pipelineModule) as {
  ingestMail: (db: unknown, mail: Mail, tag: string) => Promise<{ retry?: boolean; after?: () => Promise<void> }>;
  pipelineTiming: { pollMs: number };
};
const { pickSenderThread, earlierThreadByHeader, earlierCaseWarning, AMBIGUOUS_SENDER_WARNING } = await import(/* @vite-ignore */ identityModule) as {
  pickSenderThread: (ids: string[], found: { open: TRow | null; linked: TRow | null; latestEarlier: TRow | null }, opts: { trusted: boolean }) => SenderThread;
  earlierThreadByHeader: (replyIds: string[], candidates: Candidate[]) => { threadId: string; status: string } | null;
  earlierCaseWarning: (status: string, job: string | null) => string;
  AMBIGUOUS_SENDER_WARNING: string;
};
const { FakeDb, asClient } = await import(/* @vite-ignore */ dbModule) as {
  FakeDb: new (init: { tables: Record<string, Row[]> }) => TestDb;
  asClient: (db: TestDb) => unknown;
};
pipelineTiming.pollMs = 0;

const TRIAGE_NEW = { category: 'forfragan', is_form_mail: false, customer: { name: null, email: null, phone: null } };
const TRIAGE_REPLY = { category: 'svar', is_form_mail: false, customer: { name: null, email: null, phone: null } };
const TRIAGE_OTHER = { category: 'ovrigt', is_form_mail: false, customer: { name: null, email: null, phone: null } };

let db: TestDb;
let triageResponse: Record<string, unknown> = TRIAGE_NEW;
let triageBodies: Record<string, unknown>[] = [];

beforeEach(() => {
  for (const key of Object.keys(env)) delete env[key];
  Object.assign(env, BASE_ENV);
  triageResponse = TRIAGE_NEW;
  triageBodies = [];
  vi.stubGlobal('Deno', { env: { get: (name: string) => env[name] } });
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname === 'api.anthropic.com') {
      db.note('fetch model');
      return Response.json({ model: 'fake-model', usage: { input_tokens: 1, output_tokens: 1 }, content: [] });
    }
    db.note(`fetch ${url.pathname}`);
    if (url.pathname.endsWith('/triage-email')) {
      triageBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return Response.json(triageResponse);
    }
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

function pipelineDb(extra: Record<string, Row[]> = {}): TestDb {
  const fake = new FakeDb({
    tables: {
      email_connections: [{ company_id: 'c1', grant_id: 'g-1111', email: 'info@foretag.se', status: 'active' }],
      companies: [{ id: 'c1', name: 'Firma AB' }],
      company_members: [{ company_id: 'c1', user_id: 'u1', role: 'ägare' }],
      ...extra,
    },
  });
  fake.users = { u1: 'agare@foretag.se' };
  let n = 0;
  const store = (payload: Row, threadId: string | null) => {
    n++;
    const id = threadId ?? `et${n}`;
    const jobId = `ej${n}`;
    if (!threadId) {
      fake.tables['threads'] = [...fake.rows('threads'), {
        id, company_id: 'c1', channel: 'email', customer_id: `ecu${n}`, status: 'analys',
        suggested_merge_thread_id: payload['suggested_merge_thread_id'] ?? null,
      }];
    }
    fake.tables['messages'] = [...fake.rows('messages'), {
      id: `emsg${n}`, company_id: 'c1', channel: 'email', from: 'kund', thread_id: id, text: payload['text'],
      provider_message_id: payload['provider_message_id'], rfc_message_id: payload['rfc_message_id'] ?? null,
      created_at: new Date().toISOString(),
    }];
    const draft = fake.rows('drafts').find(d => d['thread_id'] === id);
    if (draft) { draft['text'] = ''; draft['warnings'] = []; }
    else fake.tables['drafts'] = [...fake.rows('drafts'), { thread_id: id, company_id: 'c1', text: '', warnings: [] }];
    fake.tables['ai_jobs'] = [...fake.rows('ai_jobs'), { id: jobId, state: 'queued' }];
    return { data: { id, job_id: jobId, duplicate: false }, error: null };
  };
  fake.rpcs['estim_receive'] = args => store(args['payload'] as Row, null);
  fake.rpcs['estim_receive_email'] = args => {
    const payload = args['payload'] as Row;
    const target = payload['mode'] === 'join_thread'
      ? fake.rows('threads').find(t => t['id'] === payload['target_thread_id'] && t['status'] !== 'vunnen' && t['status'] !== 'stangd')
      : undefined;
    return store(payload, target ? String(target['id']) : null);
  };
  return fake;
}

const mail = (over: Partial<Mail> = {}): Mail => ({
  companyId: 'c1',
  messageKey: 'm1',
  fromEmail: 'kund@example.com',
  fromName: 'Kund',
  subject: 'Re: Offert badrum',
  text: 'Tack, tisdag passar bra!',
  ts: Math.floor(Date.now() / 1000) - 60,
  attachments: [],
  ...over,
});

async function run(m: Mail = mail()): Promise<void> {
  const out = await ingestMail(asClient(db), m, 'nylas');
  expect(out.retry).toBeFalsy();
  if (out.after) await out.after();
}

const fetched = (what: string) => db.calls.some(c => c.startsWith('fetch ') && c.includes(what));
const rpcCalls = (name: string) => db.calls.filter(c => c.startsWith(`rpc.${name}(`));
const rpcArgs = (name: string) => rpcCalls(name).map(c => JSON.parse(c.slice(`rpc.${name}(`.length, -1)) as Record<string, unknown>);
const proofs = () => rpcCalls('estim_record_email_sender_proof');
const newThread = () => db.rows('threads').find(t => String(t['id']).startsWith('et'));
const draftOf = (threadId: string) => db.rows('drafts').find(d => d['thread_id'] === threadId);

const AI_REPLY_ROW = {
  id: 'ai1', company_id: 'c1', channel: 'email', from: 'ai', thread_id: 't0',
  rfc_message_id: 'ai-out-1@foretag.se', provider_message_id: 'p-ai-1', created_at: '2026-12-10T09:00:00Z',
};
const replyTo = (id: string) => ({ messageId: 'reply-1@example.com', inReplyTo: [id], references: [] });
const customerWith = (status: string, job = 'Badrum Storgatan') => ({
  customers: [{ id: 'cu1', company_id: 'c1', email: 'Kund@Example.com' }],
  threads: [{ id: 't0', company_id: 'c1', channel: 'email', customer_id: 'cu1', status, job, last_message_at: '2026-12-01T10:00:00Z' }],
});

describe('pure rules', () => {
  const none = { open: null, linked: null, latestEarlier: null };
  it('pickSenderThread: an open thread wins, from any customer with the address and any sender', () => {
    expect(pickSenderThread(['a', 'b'], { ...none, open: { id: 'o', status: 'svar' } }, { trusted: false }))
      .toEqual({ kind: 'open', threadId: 'o' });
  });
  it('pickSenderThread: an open thread started as a link to a won case carries that case', () => {
    const found = { open: { id: 'o', status: 'svar' }, linked: { id: 'w', status: 'vunnen', job: 'Tak' }, latestEarlier: null };
    expect(pickSenderThread(['a'], found, { trusted: true }))
      .toEqual({ kind: 'open', threadId: 'o', earlier: { threadId: 'w', status: 'vunnen', job: 'Tak' } });
    expect(pickSenderThread(['a'], { ...found, linked: { id: 'o2', status: 'svar' } }, { trusted: true }))
      .toEqual({ kind: 'open', threadId: 'o' });
    expect(pickSenderThread(['a', 'b'], found, { trusted: true })).toEqual({ kind: 'open', threadId: 'o' });
  });
  it('pickSenderThread: the newest earlier case for exactly one trusted customer', () => {
    expect(pickSenderThread(['a'], { ...none, latestEarlier: { id: 'w2', status: 'stangd', job: null } }, { trusted: true }))
      .toEqual({ kind: 'earlier', threadId: 'w2', status: 'stangd', job: null });
  });
  it('pickSenderThread: several customers with the address is ambiguous, an untrusted sender or no thread is none', () => {
    const won = { ...none, latestEarlier: { id: 'w', status: 'vunnen' } };
    expect(pickSenderThread(['a', 'b'], won, { trusted: true })).toEqual({ kind: 'ambiguous' });
    expect(pickSenderThread(['a'], won, { trusted: false })).toEqual({ kind: 'none' });
    expect(pickSenderThread(['a'], none, { trusted: true })).toEqual({ kind: 'none' });
  });
  it('earlierThreadByHeader: only the company\'s own mail in a won or closed thread', () => {
    const c = (from: 'vv' | 'kund', status: string): Candidate => ({
      threadId: `t-${from}-${status}`, from, rfcMessageId: 'x@y', providerMessageId: null, threadStatus: status, customerEmail: null,
    });
    expect(earlierThreadByHeader(['<x@y>'], [c('vv', 'svar')])).toBeNull();
    expect(earlierThreadByHeader(['<x@y>'], [c('kund', 'vunnen')])).toBeNull();
    expect(earlierThreadByHeader(['<x@y>'], [c('vv', 'vunnen')])).toEqual({ threadId: 't-vv-vunnen', status: 'vunnen' });
  });
  it('earlierCaseWarning names the case kind and the job', () => {
    expect(earlierCaseWarning('vunnen', 'Badrum')).toContain('en kund med ett vunnet jobb (Badrum)');
    expect(earlierCaseWarning('stangd', null)).toContain('ett avslutat ärende.');
    // It never claims the sender is that customer.
    expect(earlierCaseWarning('vunnen', null)).toContain('Kontrollera att det är samma person');
  });
});

describe('flag off: a reply to the AI\'s mail is not matched (today)', () => {
  it('level 2: the reply becomes a new thread and is triaged', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_REPLY;
    db = pipelineDb({ ...customerWith('svar'), messages: [AI_REPLY_ROW] });
    await run(mail({ threadHeaders: replyTo('ai-out-1@foretag.se') }));
    expect(fetched('triage-email')).toBe(true);
    expect(rpcArgs('estim_receive_email')[0]).toEqual(expect.objectContaining({
      payload: expect.objectContaining({ mode: 'new_thread', suggested_merge_thread_id: 't0' }),
    }));
    expect(triageBodies[0]).not.toHaveProperty('existing_customer');
    // Today's queries, unchanged: only 'vv' for the provider id, and the open-thread lookup.
    expect(db.normalized()).toEqual(expect.arrayContaining([
      'messages.select(thread_id,from,rfc_message_id,provider_message_id).eq(company_id,c1).eq(channel,email).in(rfc_message_id,["ai-out-1@foretag.se"]).limit(50)',
      'messages.select(thread_id,from,rfc_message_id,provider_message_id).eq(company_id,c1).eq(channel,email).eq(from,vv).in(provider_message_id,["ai-out-1@foretag.se"]).limit(50)',
      'threads.select(id).eq(company_id,c1).eq(channel,email).in(customer_id,["cu1"]).not(status,in,(vunnen,stangd)).limit(1)',
    ]));
    expect(db.normalized().some(c => c.includes('in(from,'))).toBe(false);
  });
});

describe('IP_THREAD_MATCH: replies to the AI\'s mail', () => {
  beforeEach(() => {
    env['IP_THREAD_MATCH'] = 'email';
    env['EMAIL_INBOUND_LEVEL'] = '2';
    env['CHANNEL_AUTOREPLY'] = 'email';
  });

  it('a reply to the AI\'s Message-ID joins the thread without triage and keeps the auto-send proof', async () => {
    db = pipelineDb({ ...customerWith('svar'), messages: [AI_REPLY_ROW] });
    await run(mail({ threadHeaders: replyTo('ai-out-1@foretag.se') }));
    expect(fetched('triage-email')).toBe(false);
    expect(rpcArgs('estim_receive_email')).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ mode: 'join_thread', target_thread_id: 't0' }) }),
    ]);
    expect(proofs()).toHaveLength(1);
  });

  it('a reply to the AI\'s provider message id (Unipile) joins the thread too', async () => {
    // Unipile stores the normalized RFC Message-ID of our sent mail as provider_message_id.
    db = pipelineDb({ ...customerWith('svar'), messages: [{ ...AI_REPLY_ROW, rfc_message_id: null, provider_message_id: 'ai-prov-1@foretag.se' }] });
    await run(mail({ threadHeaders: replyTo('ai-prov-1@foretag.se') }));
    expect(rpcArgs('estim_receive_email')).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ mode: 'join_thread', target_thread_id: 't0' }) }),
    ]);
  });

  it('an unverified sender replying to the AI\'s mail is quarantined like a reply to a person\'s mail', async () => {
    // The sender's address belongs to no customer, so the suggestion can only come from the AI's Message-ID.
    db = pipelineDb({ ...customerWith('svar'), messages: [AI_REPLY_ROW] });
    await run(mail({ fromEmail: 'annan@example.com', senderCheck: 'fail', threadHeaders: replyTo('ai-out-1@foretag.se') }));
    expect(rpcArgs('estim_receive_email')[0]).toEqual(expect.objectContaining({
      payload: expect.objectContaining({ mode: 'quarantine', suggested_merge_thread_id: 't0' }),
    }));
    expect(rpcArgs('estim_receive_email')[0]!['payload']).not.toHaveProperty('target_thread_id');
  });

  it('the AI\'s mail of another company is never matched', async () => {
    // The other company has the AI mail and its thread; our company has the customer but no thread to suggest.
    db = pipelineDb({
      customers: [{ id: 'cu1', company_id: 'c1', email: 'kund@example.com' }],
      threads: [{ id: 'tx', company_id: 'c2', channel: 'email', customer_id: 'cx', status: 'svar' }],
      messages: [{ ...AI_REPLY_ROW, company_id: 'c2', thread_id: 'tx' }],
    });
    triageResponse = TRIAGE_REPLY;
    await run(mail({ threadHeaders: replyTo('ai-out-1@foretag.se') }));
    expect(rpcArgs('estim_receive_email')[0]).toEqual(expect.objectContaining({ payload: expect.objectContaining({ mode: 'new_thread' }) }));
    expect(rpcArgs('estim_receive_email')[0]!['payload']).not.toHaveProperty('suggested_merge_thread_id');
    expect(db.rows('threads').find(t => t['id'] === 'tx')!['status']).toBe('svar');
  });
});

describe('IP_THREAD_MATCH: a customer with a won or closed case', () => {
  beforeEach(() => {
    env['IP_THREAD_MATCH'] = 'email';
    env['CHANNEL_AUTOREPLY'] = 'email';
  });

  it.each(['2', '0'])('level %s: a new mail is triaged with the hint, linked for a person and never auto-sent', async level => {
    env['EMAIL_INBOUND_LEVEL'] = level;
    triageResponse = TRIAGE_REPLY;
    db = pipelineDb(customerWith('vunnen'));
    await run(mail({ subject: 'Måndag', text: 'När kommer ni på måndag?' }));
    expect(triageBodies).toEqual([expect.objectContaining({ existing_customer: true })]);
    if (level === '2') {
      expect(rpcArgs('estim_receive_email')[0]).toEqual(expect.objectContaining({
        payload: expect.objectContaining({ mode: 'new_thread', suggested_merge_thread_id: 't0' }),
      }));
    } else {
      expect(rpcCalls('estim_receive')).toHaveLength(1);
    }
    expect(proofs()).toEqual([]);
    expect(draftOf(String(newThread()!['id']))).toEqual(expect.objectContaining({
      warnings: [earlierCaseWarning('vunnen', 'Badrum Storgatan')],
      needs_review: true,
    }));
    // The won case itself is untouched.
    expect(db.rows('threads').find(t => t['id'] === 't0')!['status']).toBe('vunnen');
  });

  it('a won customer\'s mail that triage still calls "ovrigt" is dropped, as before', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_OTHER;
    db = pipelineDb(customerWith('vunnen'));
    await run(mail({ text: 'Nyhetsbrev.' }));
    expect(rpcCalls('estim_receive_email')).toEqual([]);
  });

  it('a reply to our mail in a won case is suggested for that case, even when the sender has an open thread', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_REPLY;
    db = pipelineDb({
      customers: [{ id: 'cu1', company_id: 'c1', email: 'kund@example.com' }],
      threads: [
        { id: 'tw', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'vunnen', job: 'Tak', last_message_at: '2026-11-01T10:00:00Z' },
        { id: 'to', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'svar', job: 'Altan', last_message_at: '2026-12-01T10:00:00Z' },
      ],
      messages: [{ ...AI_REPLY_ROW, thread_id: 'tw', from: 'vv' }],
    });
    await run(mail({ threadHeaders: replyTo('ai-out-1@foretag.se') }));
    expect(rpcArgs('estim_receive_email')[0]).toEqual(expect.objectContaining({
      payload: expect.objectContaining({ mode: 'new_thread', suggested_merge_thread_id: 'tw' }),
    }));
    expect(proofs()).toEqual([]);
    expect(draftOf(String(newThread()!['id']))!['warnings']).toEqual([earlierCaseWarning('vunnen', null)]);
  });

  it('two customers with the same address: no link, a warning and no proof', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_NEW;
    db = pipelineDb({
      customers: [
        { id: 'cu1', company_id: 'c1', email: 'info@brf.example' },
        { id: 'cu2', company_id: 'c1', email: 'info@brf.example' },
      ],
      threads: [{ id: 't0', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'vunnen', job: 'Tak', last_message_at: '2026-12-01T10:00:00Z' }],
    });
    await run(mail({ fromEmail: 'info@brf.example', subject: 'Ny förfrågan', text: 'Vi vill måla trapphuset.' }));
    expect(triageBodies[0]).not.toHaveProperty('existing_customer');
    expect(rpcArgs('estim_receive_email')[0]!['payload']).not.toHaveProperty('suggested_merge_thread_id');
    expect(proofs()).toEqual([]);
    expect(draftOf(String(newThread()!['id']))!['warnings']).toEqual([AMBIGUOUS_SENDER_WARNING]);
  });

  it('the same address in another company never links', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_NEW;
    db = pipelineDb({
      customers: [{ id: 'cx', company_id: 'c2', email: 'kund@example.com' }],
      threads: [{ id: 'tx', company_id: 'c2', channel: 'email', customer_id: 'cx', status: 'vunnen', job: 'Tak', last_message_at: '2026-12-01T10:00:00Z' }],
    });
    await run(mail({ subject: 'Offert', text: 'Vi vill ha en offert på ett nytt tak.' }));
    expect(triageBodies[0]).not.toHaveProperty('existing_customer');
    expect(rpcArgs('estim_receive_email')[0]!['payload']).not.toHaveProperty('suggested_merge_thread_id');
    expect(proofs()).toHaveLength(1);
    expect(draftOf(String(newThread()!['id']))!['warnings']).toEqual([]);
  });

  it('an unverified sender using a won customer\'s address gets no link and no hint', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_NEW;
    db = pipelineDb(customerWith('vunnen'));
    await run(mail({ senderCheck: 'fail', text: 'Betala fakturan här.' }));
    expect(triageBodies[0]).not.toHaveProperty('existing_customer');
    const payload = rpcArgs('estim_receive_email')[0]!['payload'] as Row;
    expect(payload['suggested_merge_thread_id'] ?? null).toBeNull();
  });

  it('a customer with an open thread keeps today\'s path (merge suggestion, no warning)', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_NEW;
    db = pipelineDb(customerWith('svar'));
    await run(mail({ subject: 'Ny fråga', text: 'Kan ni även titta på altanen?' }));
    expect(triageBodies[0]).not.toHaveProperty('existing_customer');
    expect(rpcArgs('estim_receive_email')[0]).toEqual(expect.objectContaining({
      payload: expect.objectContaining({ mode: 'new_thread', suggested_merge_thread_id: 't0' }),
    }));
    expect(draftOf(String(newThread()!['id']))!['warnings']).toEqual([]);
  });

  it('a reply to the AI\'s mail in a won case is suggested for that case', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_REPLY;
    db = pipelineDb({ ...customerWith('vunnen'), messages: [AI_REPLY_ROW] });
    await run(mail({ threadHeaders: replyTo('ai-out-1@foretag.se') }));
    expect(rpcArgs('estim_receive_email')[0]).toEqual(expect.objectContaining({
      payload: expect.objectContaining({ mode: 'new_thread', suggested_merge_thread_id: 't0' }),
    }));
    expect(proofs()).toEqual([]);
  });

  it('a header join drops what the address suggested: proof kept, no warning (a won row of the same address)', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    db = pipelineDb({
      customers: [
        { id: 'anna', company_id: 'c1', email: 'anna@example.com' },
        { id: 'per', company_id: 'c1', email: 'per@example.com' },
      ],
      threads: [
        { id: 't1', company_id: 'c1', channel: 'email', customer_id: 'anna', status: 'vunnen', job: 'Tak', last_message_at: '2026-11-01T10:00:00Z' },
        { id: 't2', company_id: 'c1', channel: 'email', customer_id: 'per', status: 'svar', job: 'Altan', last_message_at: '2026-12-01T10:00:00Z' },
      ],
      messages: [{ ...AI_REPLY_ROW, thread_id: 't2', from: 'vv' }],
    });
    await run(mail({ fromEmail: 'anna@example.com', threadHeaders: replyTo('ai-out-1@foretag.se') }));
    expect(rpcArgs('estim_receive_email')).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ mode: 'join_thread', target_thread_id: 't2' }) }),
    ]);
    expect(proofs()).toHaveLength(1);
    expect(draftOf('t2')!['warnings']).toEqual([]);
  });

  it('a follow-up in the thread a won customer started stays manual (the open thread points at the won case)', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_NEW;
    db = pipelineDb({
      customers: [{ id: 'cu1', company_id: 'c1', email: 'kund@example.com' }],
      threads: [
        { id: 't0', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'vunnen', job: 'Badrum', last_message_at: '2026-11-01T10:00:00Z' },
        { id: 'tn', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'svar', job: 'Måndag', suggested_merge_thread_id: 't0', last_message_at: '2026-12-20T10:00:00Z' },
      ],
    });
    await run(mail({ subject: 'Portkod', text: 'Portkoden är 1234, kan ni även titta på altanen?' }));
    expect(rpcArgs('estim_receive_email')[0]).toEqual(expect.objectContaining({
      payload: expect.objectContaining({ mode: 'new_thread', suggested_merge_thread_id: 'tn' }),
    }));
    expect(proofs()).toEqual([]);
    expect(draftOf(String(newThread()!['id']))!['warnings']).toEqual([earlierCaseWarning('vunnen', 'Badrum')]);
  });

  it('an open thread older than many won ones is still found (today\'s path, no hint)', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_NEW;
    const won = Array.from({ length: 60 }, (_, i) => ({
      id: `w${i}`, company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'vunnen', job: 'X',
      last_message_at: `2026-12-${String(10 + (i % 15)).padStart(2, '0')}T10:00:00Z`,
    }));
    db = pipelineDb({
      customers: [{ id: 'cu1', company_id: 'c1', email: 'kund@example.com' }],
      threads: [{ id: 'old-open', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'svar', job: 'Y', last_message_at: '2026-01-01T10:00:00Z' }, ...won],
    });
    await run(mail({ subject: 'Fråga', text: 'Hur går det?' }));
    expect(triageBodies[0]).not.toHaveProperty('existing_customer');
    expect(rpcArgs('estim_receive_email')[0]).toEqual(expect.objectContaining({
      payload: expect.objectContaining({ suggested_merge_thread_id: 'old-open' }),
    }));
  });

  it('level 0: a form mail is not linked by the form service\'s address', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '0';
    triageResponse = { category: 'forfragan', is_form_mail: true, customer: { name: 'Eva', email: 'eva@example.com', phone: null } };
    db = pipelineDb({
      customers: [{ id: 'cu1', company_id: 'c1', email: 'formular@hemsida.example' }],
      threads: [{ id: 't0', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'vunnen', job: 'Tak', last_message_at: '2026-12-01T10:00:00Z' }],
    });
    await run(mail({ fromEmail: 'formular@hemsida.example', subject: 'Nytt formulär', text: 'Namn: Eva\nE-post: eva@example.com\nVi vill byta tak.' }));
    expect(rpcCalls('estim_receive')).toHaveLength(1);
    expect(draftOf(String(newThread()!['id']))!['warnings']).toEqual([]);
  });

  it('a failed lookup retries instead of guessing', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    db = pipelineDb(customerWith('vunnen'));
    db.fail('threads.select(id,status,job,suggested_merge_thread_id)');
    const out = await ingestMail(asClient(db), mail(), 'nylas');
    expect(out).toEqual({ retry: true });
    expect(fetched('triage-email')).toBe(false);
  });
});
