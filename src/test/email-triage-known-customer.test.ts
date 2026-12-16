// Robustness fix (punkt 6): on EMAIL_INBOUND_LEVEL >= 2, a mail from a known customer with an open email thread
// is never dropped when triage classifies it as "ovrigt". It is stored in that open thread without AI, and level 3
// logs an audit event without customer content or addresses. Levels 0 and 1 keep the exact golden call lists.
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

// Edge-only modules are loaded at runtime so their Deno types stay out of the app's TypeScript program.
const pipelineModule = '../../supabase/functions/_shared/inbound-pipeline.ts';
const identityModule = '../../supabase/functions/_shared/mail-identity.ts';
const dbModule = '../../supabase/functions/_shared/test-db.ts';
const { ingestMail, pipelineTiming } = await import(/* @vite-ignore */ pipelineModule) as {
  ingestMail: (db: unknown, mail: Mail, tag: string) => Promise<{ retry?: boolean; after?: () => Promise<void> }>;
  pipelineTiming: { pollMs: number };
};
const { TRIAGE_OTHER_KEPT_WARNING } = await import(/* @vite-ignore */ identityModule) as {
  TRIAGE_OTHER_KEPT_WARNING: string;
};
const { FakeDb, asClient } = await import(/* @vite-ignore */ dbModule) as {
  FakeDb: new (init: { tables: Record<string, Row[]> }) => TestDb;
  asClient: (db: TestDb) => unknown;
};
pipelineTiming.pollMs = 0;

const TRIAGE_NEW = { category: 'forfragan', is_form_mail: false, customer: { name: null, email: null, phone: null } };
const TRIAGE_OTHER = { category: 'ovrigt', is_form_mail: false, customer: { name: null, email: null, phone: null } };

let db: TestDb;
let triageResponse: Record<string, unknown> = TRIAGE_NEW;
let anthropicCalls = 0;

beforeEach(() => {
  for (const key of Object.keys(env)) delete env[key];
  Object.assign(env, BASE_ENV);
  triageResponse = TRIAGE_NEW;
  anthropicCalls = 0;
  vi.stubGlobal('Deno', { env: { get: (name: string) => env[name] } });
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname === 'api.anthropic.com') {
      anthropicCalls++;
      db.note('fetch model');
      return Response.json({ model: 'fake-model', usage: { input_tokens: 1, output_tokens: 1 }, content: [] });
    }
    db.note(`fetch ${url.pathname}`);
    if (url.pathname.endsWith('/triage-email')) return Response.json(triageResponse);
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
  fake.rpcs['estim_receive'] = args => {
    const payload = args['payload'] as Row;
    n++;
    const threadId = `t${n}`;
    const jobId = `j${n}`;
    fake.tables['threads'] = [...fake.rows('threads'), { id: threadId, company_id: 'c1', channel: 'email', status: 'ny' }];
    fake.tables['messages'] = [
      ...fake.rows('messages'),
      { id: `msg${n}`, company_id: 'c1', channel: 'email', from: 'kund', thread_id: threadId,
        provider_message_id: payload['provider_message_id'], created_at: new Date().toISOString() },
    ];
    fake.tables['drafts'] = [...fake.rows('drafts'), { thread_id: threadId, company_id: 'c1', text: '', warnings: [] }];
    fake.tables['ai_jobs'] = [...fake.rows('ai_jobs'), { id: jobId, state: 'queued' }];
    return { data: { id: threadId, job_id: jobId, duplicate: false }, error: null };
  };
  fake.rpcs['estim_receive_email'] = args => {
    const payload = args['payload'] as Row;
    n++;
    const mode = String(payload['mode'] ?? 'new_thread');
    const target = mode === 'join_thread' && typeof payload['target_thread_id'] === 'string'
      ? fake.rows('threads').find(t => t['id'] === payload['target_thread_id'] && t['channel'] === 'email' && t['status'] !== 'vunnen' && t['status'] !== 'stangd')
      : undefined;
    const threadId = target ? String(target['id']) : `et${n}`;
    const jobId = `ej${n}`;
    if (target) {
      target['status'] = 'analys';
    } else {
      const custId = mode === 'quarantine' ? `qcu${n}` : `ecu${n}`;
      fake.tables['threads'] = [
        ...fake.rows('threads'),
        { id: threadId, company_id: 'c1', channel: 'email', customer_id: custId, status: 'analys',
          pending_sender: payload['pending_sender'] ?? null,
          suggested_merge_thread_id: payload['suggested_merge_thread_id'] ?? null },
      ];
    }
    fake.tables['messages'] = [
      ...fake.rows('messages'),
      { id: `emsg${n}`, company_id: 'c1', channel: 'email', from: 'kund', thread_id: threadId,
        text: payload['text'], provider_message_id: payload['provider_message_id'],
        rfc_message_id: payload['rfc_message_id'] ?? null, in_reply_to: payload['in_reply_to'] ?? null,
        created_at: new Date().toISOString() },
    ];
    const existingDraft = fake.rows('drafts').find(d => d['thread_id'] === threadId);
    if (existingDraft) {
      existingDraft['text'] = '';
      existingDraft['warnings'] = [];
    } else {
      fake.tables['drafts'] = [...fake.rows('drafts'), { thread_id: threadId, company_id: 'c1', text: '', warnings: [] }];
    }
    fake.tables['ai_jobs'] = [...fake.rows('ai_jobs'), { id: jobId, state: 'queued' }];
    return { data: { id: threadId, job_id: jobId, duplicate: false }, error: null };
  };
  return fake;
}

const mail = (over: Partial<Mail> = {}): Mail => ({
  companyId: 'c1',
  messageKey: 'm1',
  fromEmail: 'kund@example.com',
  fromName: 'Kund',
  subject: 'Offert badrum',
  text: 'Hej, vi vill renovera.',
  ts: Math.floor(Date.now() / 1000) - 60,
  attachments: [
    { name: 'ritning.pdf', type: 'application/pdf', size: 3, load: () => Promise.resolve(new Uint8Array([1, 2, 3])) },
  ],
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

const openCustomer = (status = 'svar', channel = 'email') => ({
  customers: [{ id: 'cu1', company_id: 'c1', email: 'Kund@Example.com' }],
  threads: [{ id: 't0', company_id: 'c1', channel, customer_id: 'cu1', status }],
});

describe('EMAIL_INBOUND_LEVEL 0 and 1: golden call lists unchanged', () => {
  it.each(['', '0'])('level %s: new and known sender match the golden call lists', async raw => {
    if (raw) env['EMAIL_INBOUND_LEVEL'] = raw;
    db = pipelineDb();
    await run();
    expect(db.normalized()).toEqual(GOLDEN_NEW_SENDER);

    db = pipelineDb(openCustomer('ny'));
    await run();
    expect(db.normalized()).toEqual(GOLDEN_KNOWN_SENDER);
  });

  it('level 1: known sender skips triage with no extra DB reads', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '1';
    db = pipelineDb(openCustomer('ny'));
    await run();
    expect(db.normalized()).toEqual(GOLDEN_KNOWN_SENDER);
  });

  it('level 1: unknown sender triaged as ovrigt is still skipped with no audit row', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '1';
    triageResponse = TRIAGE_OTHER;
    db = pipelineDb();
    await run();
    expect(rpcCalls('estim_receive')).toEqual([]);
    expect(rpcCalls('estim_receive_email')).toEqual([]);
    expect(db.rows('audit_log')).toEqual([]);
  });
});

describe('EMAIL_INBOUND_LEVEL 2: known customer with open thread is never dropped on triage ovrigt', () => {
  it('unknown sender triaged as ovrigt is still skipped', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_OTHER;
    db = pipelineDb();
    await run(mail({ text: 'Nyhetsbrev som inte hör hit.' }));
    expect(fetched('triage-email')).toBe(true);
    expect(rpcCalls('estim_receive_email')).toEqual([]);
    expect(db.rows('messages')).toEqual([]);
    expect(db.rows('audit_log')).toEqual([]);
  });

  it.each(['vunnen', 'stangd'])('known customer with only %s thread is still skipped on triage ovrigt', async status => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_OTHER;
    db = pipelineDb(openCustomer(status));
    await run(mail({ text: 'Tack!' }));
    expect(fetched('triage-email')).toBe(true);
    expect(rpcCalls('estim_receive_email')).toEqual([]);
    expect(db.rows('messages')).toEqual([]);
  });

  it('known customer with only an open WhatsApp thread is still skipped on triage ovrigt', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_OTHER;
    db = pipelineDb(openCustomer('svar', 'wa'));
    await run(mail({ text: 'Det är 8 spotlights.' }));
    expect(fetched('triage-email')).toBe(true);
    expect(rpcCalls('estim_receive_email')).toEqual([]);
  });

  it('known customer with an open email thread is stored in that thread without AI', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_OTHER;
    db = pipelineDb(openCustomer('svar'));
    await run(mail({
      subject: 'Sv: Spotlights i köket',
      text: 'Det är 8 spotlights.',
      threadHeaders: { messageId: 'cust-short@example.com', inReplyTo: [], references: [] },
    }));

    expect(fetched('triage-email')).toBe(true);
    expect(fetched('interpret-request')).toBe(false);
    expect(fetched('/messages/send')).toBe(false);
    expect(rpcArgs('estim_receive_email')).toEqual([
      expect.objectContaining({
        cid: 'c1',
        payload: expect.objectContaining({
          mode: 'join_thread',
          target_thread_id: 't0',
          text: 'Det är 8 spotlights.',
          provider_message_id: 'm1',
          rfc_message_id: 'cust-short@example.com',
        }),
      }),
    ]);
    // No extra thread was created; the message landed in t0.
    expect(db.rows('threads').map(t => ({ id: t['id'], status: t['status'] }))).toEqual([{ id: 't0', status: 'svar' }]);
    expect(db.rows('messages')).toEqual([
      expect.objectContaining({ thread_id: 't0', text: 'Det är 8 spotlights.', provider_message_id: 'm1' }),
    ]);
    expect(db.rows('ai_jobs').map(j => j['state'])).toEqual(['failed']);
    expect(db.rows('drafts')).toEqual([
      expect.objectContaining({
        thread_id: 't0',
        text: '',
        warnings: [TRIAGE_OTHER_KEPT_WARNING],
        needs_review: true,
      }),
    ]);
    expect(db.rows('audit_log')).toEqual([]);
  });

  it('unverified sender claiming a known customer address is still skipped on triage ovrigt', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_OTHER;
    db = pipelineDb(openCustomer('svar'));
    await run(mail({ senderCheck: 'fail', text: 'Spoofed spam.' }));
    expect(rpcCalls('estim_receive_email')).toEqual([]);
    expect(db.rows('messages')).toEqual([]);
  });

  it('no-reply bounce replying to our Message-ID is still skipped on triage ovrigt', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_OTHER;
    db = pipelineDb({
      ...openCustomer('svar'),
      messages: [
        { id: 'sent1', company_id: 'c1', channel: 'email', from: 'vv', thread_id: 't0',
          provider_message_id: 'reply-123@foretag.se', created_at: new Date().toISOString() },
      ],
    });
    await run(mail({
      fromEmail: 'noreply@example.com',
      text: 'Automatiskt svar: jag är på semester.',
      threadHeaders: { messageId: 'oof@example.com', inReplyTo: ['reply-123@foretag.se'], references: [] },
    }));
    expect(fetched('triage-email')).toBe(true);
    expect(rpcCalls('estim_receive_email')).toEqual([]);
  });

  it('DB lookup failure for open customer thread retries instead of silently dropping', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_OTHER;
    db = pipelineDb(openCustomer('svar'));
    db.fail('threads.select(id).eq(company_id,c1).eq(channel,email)');
    const out = await ingestMail(asClient(db), mail({ text: 'Det är 8 spotlights.' }), 'nylas');
    expect(out).toEqual({ retry: true });
    expect(fetched('triage-email')).toBe(false);
  });

  it('with CASES and CHANNEL_AUTOREPLY on, known-customer triage ovrigt still stores without AI or auto-reply proof', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    env['CASES'] = 'email';
    env['CHANNEL_AUTOREPLY'] = 'email';
    triageResponse = TRIAGE_OTHER;
    db = pipelineDb({ ...openCustomer('svar'), thread_cases: [] });
    await run(mail({ text: 'Det är 8 spotlights.' }));
    expect(anthropicCalls).toBe(0);
    expect(fetched('interpret-request')).toBe(false);
    expect(rpcCalls('estim_case_receive')).toEqual([]);
    expect(rpcCalls('estim_record_email_sender_proof')).toEqual([]);
    expect(rpcArgs('estim_receive_email')).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({ mode: 'join_thread', target_thread_id: 't0' }),
      }),
    ]);
    expect(db.rows('ai_jobs').map(j => j['state'])).toEqual(['failed']);
  });
});

describe('EMAIL_INBOUND_LEVEL 3: audit logs kept known-customer triage ovrigt without PII', () => {
  it('stores in open thread without AI and writes a short-code audit row without customer text or email', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '3';
    triageResponse = TRIAGE_OTHER;
    db = pipelineDb(openCustomer('svar'));
    await run(mail({
      subject: 'Hemligt ämne',
      text: 'Det är 8 spotlights i vårt kök.',
      threadHeaders: { messageId: 'cust-l3@example.com', inReplyTo: [], references: [] },
    }));

    expect(fetched('interpret-request')).toBe(false);
    expect(fetched('/messages/send')).toBe(false);
    expect(rpcArgs('estim_receive_email')).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({ mode: 'join_thread', target_thread_id: 't0' }),
      }),
    ]);
    expect(db.rows('ai_jobs').map(j => j['state'])).toEqual(['failed']);
    expect(db.rows('drafts')[0]!['warnings']).toEqual([TRIAGE_OTHER_KEPT_WARNING]);

    const audit = db.rows('audit_log');
    expect(audit).toEqual([
      expect.objectContaining({
        company_id: 'c1',
        event: 'Mejl sparat utan AI',
        after: { thread_id: 't0', reason: 'triage_other', provider: 'nylas' },
      }),
    ]);
    const serialized = JSON.stringify(audit);
    expect(serialized).not.toContain('kund@example.com');
    expect(serialized).not.toContain('spotlights');
    expect(serialized).not.toContain('Hemligt');
  });

  it('unknown sender on level 3 still skips and logs Mejl hoppat över', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '3';
    triageResponse = TRIAGE_OTHER;
    db = pipelineDb();
    await run(mail({ text: 'Reklam.' }));
    expect(rpcCalls('estim_receive_email')).toEqual([]);
    expect(db.rows('audit_log')).toEqual([
      expect.objectContaining({
        company_id: 'c1',
        event: 'Mejl hoppat över',
        after: { reason: 'triage_other', provider: 'nylas' },
      }),
    ]);
  });
});

// Irrelevant automatic replies: a mail triage calls a reply ("svar") without a header match to one of our threads is
// stored and drafted for a person, but records no auto-send proof, so the email auto-reply never sends it
// (mail-identity.ts unverifiedReplyClaim; the same withholding as an uncertain CASES route). Synthetic mails only.
const TRIAGE_REPLY = { category: 'svar', is_form_mail: false, customer: { name: null, email: null, phone: null } };
const FINANCING = {
  fromEmail: 'saljare@finansbolag.example', fromName: 'Erik Säljare', subject: 'Re: Finansiering för ditt företag',
  text: 'Hej! Jag följer upp mitt tidigare mejl. Vi erbjuder smidig företagsfinansiering och leasing. Har du tid för ett kort samtal den här veckan?',
};
const proofs = () => rpcCalls('estim_record_email_sender_proof');

describe('CHANNEL_AUTOREPLY email: no auto-send proof for an unverified reply', () => {
  beforeEach(() => { env['CHANNEL_AUTOREPLY'] = 'email'; });

  it('the reported unsolicited financing mail is stored and drafted but never auto-sent', async () => {
    triageResponse = TRIAGE_REPLY;
    db = pipelineDb();
    await run(mail({ ...FINANCING, attachments: [] }));
    expect(rpcCalls('estim_receive')).toHaveLength(1);
    expect(fetched('interpret-request')).toBe(true);
    expect(proofs()).toEqual([]);
  });

  it('a cold "Re:" follow-up from a sender with an open thread (no header match) records no proof, at level 2 too', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_REPLY;
    db = pipelineDb(openCustomer('svar'));
    await run(mail({ subject: 'Re: Vårt samarbete', text: 'Hej igen, har du hunnit titta på vårt erbjudande?', attachments: [] }));
    expect(rpcCalls('estim_receive_email')).toHaveLength(1);
    expect(proofs()).toEqual([]);
  });

  it.each([
    ['newsletter', 'Veckans nyheter: 20 % rabatt på alla verktyg!'],
    ['spam', 'Grattis! Du har vunnit ett presentkort. Klicka här.'],
  ])('%s triaged as ovrigt is not stored at all', async (_name, text) => {
    triageResponse = TRIAGE_OTHER;
    db = pipelineDb();
    await run(mail({ fromEmail: 'nyhetsbrev@butik.example', subject: 'Nyheter', text, attachments: [] }));
    expect(rpcCalls('estim_receive')).toEqual([]);
    expect(proofs()).toEqual([]);
  });

  it('a genuine new customer inquiry still records the proof (unchanged)', async () => {
    triageResponse = TRIAGE_NEW;
    db = pipelineDb();
    await run(mail({ attachments: [] }));
    expect(proofs()).toHaveLength(1);
    expect(rpcArgs('estim_record_email_sender_proof')[0]).toEqual(expect.objectContaining({ p_company_id: 'c1', p_message_id: 'msg1' }));
  });

  it('a real reply matched by its headers to our sent mail still records the proof, with no triage', async () => {
    env['EMAIL_INBOUND_LEVEL'] = '2';
    triageResponse = TRIAGE_REPLY;
    db = pipelineDb({
      ...openCustomer('svar'),
      messages: [{ id: 'out1', company_id: 'c1', channel: 'email', from: 'vv', thread_id: 't0', rfc_message_id: 'out-1@foretag.se', provider_message_id: 'p-out-1', created_at: '2026-12-10T09:00:00Z' }],
    });
    await run(mail({ subject: 'Re: Offert badrum', text: 'Tack, tisdag passar bra!', attachments: [],
      threadHeaders: { messageId: 'reply-1@example.com', inReplyTo: ['out-1@foretag.se'], references: [] } }));
    expect(fetched('triage-email')).toBe(false);
    expect(rpcArgs('estim_receive_email')).toEqual([expect.objectContaining({ payload: expect.objectContaining({ mode: 'join_thread', target_thread_id: 't0' }) })]);
    expect(proofs()).toHaveLength(1);
  });

  it('sender authentication is unchanged: a failed check is recorded as unverified', async () => {
    triageResponse = TRIAGE_NEW;
    db = pipelineDb();
    await run(mail({ senderCheck: 'fail', attachments: [] }));
    expect(rpcArgs('estim_record_email_sender_proof')).toEqual([expect.objectContaining({ p_checked: true, p_status: 'unverified' })]);
  });

  it('without CHANNEL_AUTOREPLY email nothing about the proof changes', async () => {
    delete env['CHANNEL_AUTOREPLY'];
    triageResponse = TRIAGE_REPLY;
    db = pipelineDb();
    await run(mail({ ...FINANCING, attachments: [] }));
    expect(proofs()).toEqual([]);
    expect(rpcCalls('estim_receive')).toHaveLength(1);
  });
});
