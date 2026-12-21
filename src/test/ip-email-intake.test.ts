// IP-B1 (IP_EMAIL_LOOP_GUARD) and IP-B2 (IP_EMAIL_INTAKE): the pure rules in supabase/functions/_shared/mail-intake.ts,
// the auto-reply headers on both providers' requests, and ingestMail (inbound-pipeline.ts) on the fake database
// (_shared/test-db.ts) with a stubbed fetch. Without `intake` the pipeline is today's: the Deno golden lists in
// _shared/inbound_pipeline_test.ts cover that. Synthetic data only; no network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  attachmentWanted, auditedSkip, AUTO_REPLY_HEADER_TIERS, AUTO_REPLY_HEADERS, BULK_KEPT_WARNING, calendarReply, emailFlagMayBeOn,
  EMPTY_BODY_WARNING, emptyMailText, envelopeRecipients, hourlyCapSenders, intakeSkip, keptType, loopSkipReason, nameForType,
  offeredAttachments, pickIntakeAttachments, refusedRequest, REPLY_TO_LEAD_WARNING, replyToAddress, sniffType, TRIAGE_CAP_WARNING,
  triagedBulk, trustedReplyTo, unreadableWarning,
} from '../../supabase/functions/_shared/mail-intake.ts';
import { buildLibraryEmailRequest } from '../../supabase/functions/_shared/library-email-request.ts';
import { FEATURE_FLAGS, registryProblems } from '../../supabase/functions/_shared/feature-flag.ts';

type Row = Record<string, unknown>;
interface DbResult { data: unknown; error: { code?: string; message: string } | null }
interface TestDb {
  tables: Record<string, Row[]>;
  calls: string[];
  users: Record<string, string>;
  rpcs: Record<string, (args: Record<string, unknown>) => DbResult>;
  rows(table: string): Row[];
  note(line: string): void;
}
interface Mail {
  companyId: string; messageKey: string; fromEmail: string; fromName: string | null; subject: string; text: string;
  ts: number | null; attachments: { name: string; type: string; size: number; load: () => Promise<Uint8Array> }[];
  headers?: { name: string; value: string }[]; noAutoProof?: boolean;
  intake?: { bulk?: 'mailing_list' | 'bulk' | null; replyTo?: string | null; emptyBody?: boolean } | undefined;
}

const env: Record<string, string | undefined> = {};
const BASE_ENV = {
  SUPABASE_URL: 'https://fake.supabase.test', INTERNAL_FUNCTION_KEY: 'DUMMY_internal', ESTIM_AI_JOB_SECRET: 'DUMMY_job',
  APP_URL: 'https://app.example.test', NYLAS_API_KEY: 'DUMMY_nylas', UNIPILE_API_KEY: 'DUMMY_unipile',
};
vi.stubGlobal('Deno', { env: { get: (name: string) => env[name] } });

// Edge-only modules are loaded at runtime so their Deno types stay out of the app's TypeScript program.
const pipelineModule = '../../supabase/functions/_shared/inbound-pipeline.ts';
const dbModule = '../../supabase/functions/_shared/test-db.ts';
const providerModule = '../../supabase/functions/_shared/mail-provider.ts';
const { ingestMail, pipelineTiming } = await import(/* @vite-ignore */ pipelineModule) as {
  ingestMail: (db: unknown, mail: Mail, tag: string) => Promise<{ retry?: boolean; after?: () => Promise<void> }>;
  pipelineTiming: { pollMs: number };
};
const { FakeDb, asClient } = await import(/* @vite-ignore */ dbModule) as {
  FakeDb: new (init: { tables: Record<string, Row[]> }) => TestDb;
  asClient: (db: TestDb) => unknown;
};
const { sendReplyWithRfcId } = await import(/* @vite-ignore */ providerModule) as {
  sendReplyWithRfcId: (args: Record<string, unknown>) => Promise<{ id: string; rfcMessageId: string | null }>;
};
pipelineTiming.pollMs = 0;

let db: TestDb;
let triage: { status: number; body: unknown };
const requests: { url: string; body: string }[] = [];
const sendStatus: number[] = [];

beforeEach(() => {
  for (const key of Object.keys(env)) delete env[key];
  Object.assign(env, BASE_ENV);
  triage = { status: 200, body: { category: 'forfragan', is_form_mail: false, customer: { name: null, email: null, phone: null } } };
  requests.length = 0;
  sendStatus.length = 0;
  vi.stubGlobal('Deno', { env: { get: (name: string) => env[name] } });
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    requests.push({ url: url.pathname, body: typeof init?.body === 'string' ? init.body : '' });
    db?.note(`fetch ${url.pathname}`);
    if (url.pathname.endsWith('/triage-email')) return Response.json(triage.body, { status: triage.status });
    if (url.pathname.endsWith('/interpret-request')) {
      for (const job of db.rows('ai_jobs')) job['state'] = 'done';
      for (const draft of db.rows('drafts')) draft['text'] = 'Hej! Här är ett utkast.';
      return Response.json({ ok: true });
    }
    if (url.pathname.endsWith('/messages/send') || url.pathname.endsWith('/emails/send')) {
      const status = sendStatus.shift() ?? 200;
      if (status !== 200) return new Response('{}', { status, headers: { 'content-type': 'application/json' } });
      return Response.json(url.pathname.endsWith('/emails/send') ? { id: 'u_1', message_id: '<u1@unipile.test>' } : { data: { id: 'sent_1', message_id: 'n1@nylas.test' } });
    }
    return new Response('not found', { status: 404 });
  });
});
afterEach(() => vi.unstubAllGlobals());

/** The company of the Deno golden tests with fake receive functions. */
function pipelineDb(extra: Record<string, Row[]> = {}): TestDb {
  const fake = new FakeDb({ tables: {
    email_connections: [{ company_id: 'c1', grant_id: 'g-1111', email: 'info@foretag.se', status: 'active' }],
    companies: [{ id: 'c1', name: 'Firma AB' }],
    company_members: [{ company_id: 'c1', user_id: 'u1', role: 'ägare' }],
    ...extra,
  } });
  fake.users = { u1: 'agare@foretag.se' };
  let n = 0;
  const store = (payload: Row, pending: unknown) => {
    n++;
    fake.tables['threads'] = [...fake.rows('threads'), { id: `t${n}`, company_id: 'c1', channel: 'email', status: 'ny', pending_sender: pending }];
    fake.tables['messages'] = [...fake.rows('messages'), { id: `msg${n}`, company_id: 'c1', channel: 'email', from: 'kund', thread_id: `t${n}`,
      provider_message_id: payload['provider_message_id'], rfc_message_id: payload['rfc_message_id'] ?? null, created_at: new Date().toISOString() }];
    fake.tables['drafts'] = [...fake.rows('drafts'), { thread_id: `t${n}`, company_id: 'c1', text: '', warnings: [] }];
    fake.tables['ai_jobs'] = [...fake.rows('ai_jobs'), { id: `j${n}`, state: 'queued' }];
    return { data: { id: `t${n}`, job_id: `j${n}`, duplicate: false }, error: null };
  };
  fake.rpcs['estim_receive'] = args => store(args['payload'] as Row, null);
  fake.rpcs['estim_receive_email'] = args => {
    const payload = args['payload'] as Row;
    return store(payload, payload['pending_sender'] ?? null);
  };
  fake.rpcs['estim_record_email_sender_proof'] = () => ({ data: true, error: null });
  return fake;
}

const NOW_S = Math.floor(Date.now() / 1000);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
const mail = (over: Partial<Mail> = {}): Mail => ({
  companyId: 'c1', messageKey: 'm1', fromEmail: 'kund@example.com', fromName: 'Kund', subject: 'Offert badrum',
  text: 'Hej, vi vill renovera.', ts: NOW_S - 60, attachments: [], intake: {}, ...over,
});
async function run(m: Mail): Promise<void> {
  const out = await ingestMail(asClient(db), m, 'nylas');
  expect(out.retry).toBeFalsy();
  if (out.after) await out.after();
}
const stored = () => db.calls.some(c => c.startsWith('rpc.estim_receive'));
const audits = () => db.rows('audit_log').filter(r => r['event'] === 'Mejl hoppat över').map(r => (r['after'] as Row)['reason']);
const draftWarnings = () => (db.rows('drafts')[0]?.['warnings'] ?? []) as string[];

describe('flags', () => {
  it('lists both flags with the email part, and the registry stays valid', () => {
    expect(FEATURE_FLAGS.IP_EMAIL_LOOP_GUARD.parts).toEqual(['email']);
    expect(FEATURE_FLAGS.IP_EMAIL_INTAKE.parts).toEqual(['email']);
    expect(registryProblems(FEATURE_FLAGS)).toEqual([]);
  });

  it('can be on only when the secret allows it, without any read', () => {
    const read = (vars: Record<string, string>) => (name: string) => vars[name];
    expect(emailFlagMayBeOn(read({}), 'IP_EMAIL_INTAKE')).toBe(false);
    expect(emailFlagMayBeOn(read({ IP_EMAIL_INTAKE: 'test' }), 'IP_EMAIL_INTAKE')).toBe(false);
    expect(emailFlagMayBeOn(read({ IP_EMAIL_INTAKE: 'test', TEST_COMPANY: 'true' }), 'IP_EMAIL_INTAKE')).toBe(true);
    expect(emailFlagMayBeOn(read({ TEST_COMPANY: 'true' }), 'IP_EMAIL_INTAKE')).toBe(true);
    expect(emailFlagMayBeOn(read({ IP_EMAIL_INTAKE: 'live' }), 'IP_EMAIL_INTAKE')).toBe(true);
    expect(emailFlagMayBeOn(read({ IP_EMAIL_INTAKE: 'email' }), 'IP_EMAIL_INTAKE')).toBe(true);
    expect(emailFlagMayBeOn(read({ IP_EMAIL_INTAKE: 'off', TEST_COMPANY: 'true' }), 'IP_EMAIL_INTAKE')).toBe(false);
    expect(emailFlagMayBeOn(read({ IP_EMAIL_INTAKE: 'whatsapp', TEST_COMPANY: 'true' }), 'IP_EMAIL_INTAKE')).toBe(false);
  });
});

describe('IP-B1 loop protection', () => {
  const plain = { from: [{ email: 'kund@example.com' }], subject: 'Offert badrum', headers: [] as { name: string; value: string }[] };
  it('skips auto-replies, bounces and estim AI mail by header', () => {
    const h = (name: string, value: string) => loopSkipReason({ ...plain, headers: [{ name, value }] });
    expect(h('X-Estim-Auto', '1')).toBe('estim_auto_reply');
    expect(h('Precedence', 'auto_reply')).toBe('auto_reply');
    expect(h('X-Autoreply', 'yes')).toBe('auto_reply');
    expect(h('X-Autorespond', 'Out of office')).toBe('auto_reply');
    expect(h('X-Failed-Recipients', 'a@b.se')).toBe('bounce');
    expect(h('Content-Type', 'multipart/report; report-type=delivery-status')).toBe('bounce');
    expect(h('Content-Type', 'multipart/mixed; boundary=x')).toBeNull();
    expect(h('Precedence', 'first-class')).toBeNull();
  });

  it('skips Exchange reports and auto-reply subjects, never an ordinary customer subject', () => {
    expect(loopSkipReason({ ...plain, from: [{ email: 'MicrosoftExchange329e71ec88ae4615bbc36ab6ce41109e@kund.se' }] })).toBe('automated_sender');
    for (const subject of ['Autosvar: Re: Offert', 'Automatiskt svar: SV: Offert', 'Out of Office: Re: Offert', 'Frånvaro: Re: Offert',
      'Frånvaromeddelande', 'Automatic reply: Offert', 'Undeliverable: Re: Offert', 'Delivery Status Notification (Failure)']) {
      expect(loopSkipReason({ ...plain, subject })).toBe('auto_reply_subject');
    }
    for (const subject of ['Frånvaro av värme i badrummet', 'Autosvaret ni skickade var bra', 'Re: Offert badrum', '',
      'SV: Automatiskt svar: Offert', 'Out of office (kontor) renovering']) {
      expect(loopSkipReason({ ...plain, subject })).toBeNull();
    }
  });

  it('lets a subject decide only without headers or together with a header only automatic mail carries', () => {
    const subject = 'Frånvaro';
    expect(loopSkipReason({ ...plain, subject })).toBe('auto_reply_subject');
    expect(loopSkipReason({ ...plain, subject, headers: [{ name: 'Received', value: 'from x' }] })).toBeNull();
    expect(loopSkipReason({ ...plain, subject, headers: [{ name: 'Return-Path', value: '<>' }] })).toBe('auto_reply_subject');
    expect(loopSkipReason({ ...plain, subject, headers: [{ name: 'X-MS-Exchange-Generated-Message-Source', value: 'Mailbox Rules Agent' }] }))
      .toBe('auto_reply_subject');
  });

  it('counts AI replies in the hourly cap only for an AI send with the flag, and retries a refused request only', () => {
    expect(hourlyCapSenders(false, false)).toEqual(['vv']); // flag off: today's query
    expect(hourlyCapSenders(false, true)).toEqual(['vv']);
    expect(hourlyCapSenders(true, false)).toEqual(['vv']); // a person's send is never blocked by AI replies
    expect(hourlyCapSenders(true, true)).toEqual(['vv', 'ai']);
    expect(refusedRequest(new Error('nylas_send_400'))).toBe(true);
    expect(refusedRequest(Object.assign(new Error('unipile_send_422'), { status: 422 }))).toBe(true);
    expect(refusedRequest(new Error('nylas_send_500'))).toBe(false);
    expect(refusedRequest(Object.assign(new Error('x'), { status: 401 }))).toBe(false);
  });

  it('puts custom_headers in both providers\' JSON and multipart requests only when asked', () => {
    const base = { to: { email: 'kund@example.com' }, subject: 'Re: Offert', html: '<p>Hej</p>', replyToMessageId: null, attachments: [] };
    const json = (p: 'nylas' | 'unipile', extra = {}) => JSON.parse(String(buildLibraryEmailRequest(p, { ...base, ...extra }).body)) as Row;
    expect(json('nylas')).not.toHaveProperty('custom_headers');
    expect(json('nylas', { customHeaders: AUTO_REPLY_HEADERS })['custom_headers']).toEqual(AUTO_REPLY_HEADERS);
    expect(json('unipile', { customHeaders: AUTO_REPLY_HEADERS })['custom_headers']).toEqual(AUTO_REPLY_HEADERS);
    const file = [{ filename: 'a.pdf', contentType: 'application/pdf', bytes: PDF }];
    const nylasForm = buildLibraryEmailRequest('nylas', { ...base, attachments: file, customHeaders: AUTO_REPLY_HEADERS }).body as FormData;
    expect((JSON.parse(String(nylasForm.get('message'))) as Row)['custom_headers']).toEqual(AUTO_REPLY_HEADERS);
    const unipileForm = buildLibraryEmailRequest('unipile', { ...base, attachments: file, customHeaders: AUTO_REPLY_HEADERS }).body as FormData;
    expect(unipileForm.get('custom_headers[0][name]')).toBe('Auto-Submitted');
    expect(unipileForm.get('custom_headers[2][value]')).toBe('1');
    const plainForm = buildLibraryEmailRequest('unipile', { ...base, attachments: file }).body as FormData;
    expect(plainForm.get('custom_headers[0][name]')).toBeNull();
  });

  it('sends an AI reply with the headers, then only X- headers, then none when the provider refuses the request', async () => {
    db = pipelineDb();
    const args = { grantId: 'g-1111', to: { email: 'kund@example.com' }, subject: 'Re: Offert', html: '<p>Hej</p>' };
    const headersOf = (r: { body: string }) => (JSON.parse(r.body) as Row)['custom_headers'];
    await sendReplyWithRfcId({ ...args, autoReplyHeaders: true });
    expect(headersOf(requests.at(-1)!)).toEqual(AUTO_REPLY_HEADERS);
    expect(AUTO_REPLY_HEADER_TIERS[1]!.every(h => h.name.startsWith('X-'))).toBe(true);
    // Delivery reports (NDR/DR) are not suppressed: a bounced AI reply must still come back.
    for (const tier of AUTO_REPLY_HEADER_TIERS) {
      expect(tier.find(h => h.name === 'X-Auto-Response-Suppress')?.value).toBe('OOF, AutoReply');
    }

    requests.length = 0;
    sendStatus.push(400);
    const sent = await sendReplyWithRfcId({ ...args, autoReplyHeaders: true });
    let sends = requests.filter(r => r.url.endsWith('/messages/send'));
    expect(sends.map(headersOf)).toEqual([AUTO_REPLY_HEADERS, AUTO_REPLY_HEADER_TIERS[1]]);
    expect(sent.id).toBe('sent_1');

    requests.length = 0;
    sendStatus.push(400, 422);
    await sendReplyWithRfcId({ ...args, autoReplyHeaders: true });
    sends = requests.filter(r => r.url.endsWith('/messages/send'));
    expect(sends.map(headersOf)).toEqual([AUTO_REPLY_HEADERS, AUTO_REPLY_HEADER_TIERS[1], undefined]);

    // Unipile (Outlook through Microsoft Graph) refusing the non-X- header: the reply still goes out, with X-Estim-Auto.
    requests.length = 0;
    sendStatus.push(400);
    const unipileSent = await sendReplyWithRfcId({ ...args, grantId: 'acc_1', autoReplyHeaders: true });
    sends = requests.filter(r => r.url.endsWith('/emails/send'));
    expect(sends.map(headersOf)).toEqual([AUTO_REPLY_HEADERS, AUTO_REPLY_HEADER_TIERS[1]]);
    expect(unipileSent.id).toBe('u1@unipile.test');

    // Unipile's threaded send answered 404 (the mail is gone from this mailbox): the new-mail retry keeps the headers.
    requests.length = 0;
    sendStatus.push(404);
    await sendReplyWithRfcId({ ...args, grantId: 'acc_1', replyToMessageId: 'gone', autoReplyHeaders: true });
    sends = requests.filter(r => r.url.endsWith('/emails/send'));
    expect(sends.map(headersOf)).toEqual([AUTO_REPLY_HEADERS, AUTO_REPLY_HEADERS]);
    expect(sends.map(r => (JSON.parse(r.body) as Row)['reply_to_provider_id'])).toEqual(['gone', undefined]);

    // ... and when the new mail is then refused for its headers, the next tier starts again from the threaded send.
    requests.length = 0;
    sendStatus.push(404, 400);
    await sendReplyWithRfcId({ ...args, grantId: 'acc_1', replyToMessageId: 'gone', autoReplyHeaders: true });
    sends = requests.filter(r => r.url.endsWith('/emails/send'));
    expect(sends.map(headersOf)).toEqual([AUTO_REPLY_HEADERS, AUTO_REPLY_HEADERS, AUTO_REPLY_HEADER_TIERS[1]]);
    expect(sends.map(r => (JSON.parse(r.body) as Row)['reply_to_provider_id'])).toEqual(['gone', undefined, 'gone']);

    requests.length = 0;
    await sendReplyWithRfcId({ ...args, grantId: 'acc_1', autoReplyHeaders: true });
    expect((JSON.parse(requests.at(-1)!.body) as Row)['custom_headers']).toEqual(AUTO_REPLY_HEADERS);

    requests.length = 0;
    sendStatus.push(500);
    await expect(sendReplyWithRfcId({ ...args, autoReplyHeaders: true })).rejects.toThrow('nylas_send_500');
    expect(requests.filter(r => r.url.endsWith('/messages/send'))).toHaveLength(1);

    requests.length = 0;
    await sendReplyWithRfcId(args);
    expect(JSON.parse(requests.at(-1)!.body)).not.toHaveProperty('custom_headers');
  });
});

describe('IP-B2 pure intake rules', () => {
  it('stores an empty mail with its subject or a placeholder', () => {
    expect(emptyMailText('Offert badrum', 2)).toBe('Offert badrum');
    expect(emptyMailText('  ', 2)).toBe('(inget meddelande, se bilagor)');
    expect(emptyMailText(null, 0)).toBe('(inget meddelande)');
  });

  it('reads Reply-To and the envelope recipients', () => {
    expect(replyToAddress([{ name: 'Reply-To', value: '"Anna Kund" <Anna@Kund.se>' }], 'noreply@form.se')).toBe('anna@kund.se');
    expect(replyToAddress([{ name: 'reply-to', value: 'noreply@form.se' }], 'NoReply@form.se')).toBeNull();
    expect(replyToAddress([], 'noreply@form.se')).toBeNull();
    expect(envelopeRecipients([{ name: 'Delivered-To', value: 'offert@foretag.se' }, { name: 'X-Original-To', value: '<a@b.se>, c@d.se' }, { name: 'To', value: 'x@y.se' }]))
      .toEqual(['offert@foretag.se', 'a@b.se', 'c@d.se']);
  });

  it('audits every skip but our own mail and mail to other addresses; loop reasons also with the loop guard alone', () => {
    const intake = { loopGuard: false, intake: true }, loop = { loopGuard: true, intake: false };
    expect(auditedSkip('mailing_list', intake)).toBe(true);
    expect(auditedSkip('auto_submitted', intake)).toBe(true);
    expect(auditedSkip('estim_auto_reply', intake)).toBe(true);
    expect(auditedSkip('own_message', intake)).toBe(false);
    expect(auditedSkip('not_addressed_to_watch_address', intake)).toBe(false);
    expect(auditedSkip('auto_reply_subject', loop)).toBe(true);
    expect(auditedSkip('estim_auto_reply', loop)).toBe(true);
    expect(auditedSkip('mailing_list', loop)).toBe(false);
    expect(auditedSkip('bounce', { loopGuard: false, intake: false })).toBe(false);
    expect(triagedBulk('mailing_list')).toBe(true);
    expect(triagedBulk('bulk')).toBe(true);
    expect(triagedBulk('auto_response')).toBe(false);
    expect(triagedBulk(null)).toBe(false);
  });

  it('decides skips: watch address for list mail too, hidden auto-replies, calendar answers', () => {
    const both = { loopGuard: true, intake: true };
    const base = { from: [{ email: 'nyhet@butik.se' }], subject: 'Nyheter', to: [{ email: 'agare@privat.se' }], cc: [], headers: [] as { name: string; value: string }[] };
    // A newsletter to the owner's other address stays out (shouldSkip returned at the list header before the watch check).
    expect(intakeSkip(base, 'mailing_list', 'offert@foretag.se', both)).toEqual({ reason: 'not_addressed_to_watch_address', bulk: null });
    expect(intakeSkip({ ...base, to: [{ email: 'Offert@foretag.se' }] }, 'mailing_list', 'offert@foretag.se', both)).toEqual({ reason: null, bulk: 'mailing_list' });
    expect(intakeSkip(base, 'bulk', null, both)).toEqual({ reason: null, bulk: 'bulk' });
    // BCC: only Delivered-To names the watch address.
    const bcc = { ...base, headers: [{ name: 'Delivered-To', value: 'offert@foretag.se' }] };
    expect(intakeSkip(bcc, 'not_addressed_to_watch_address', 'offert@foretag.se', both)).toEqual({ reason: null, bulk: null });
    expect(intakeSkip(bcc, 'not_addressed_to_watch_address', 'offert@foretag.se', { loopGuard: true, intake: false }).reason).toBe('not_addressed_to_watch_address');
    // An auto-reply behind list headers is not sorted.
    const hidden = { ...base, to: [{ email: 'offert@foretag.se' }], headers: [{ name: 'List-Id', value: 'x' }, { name: 'Auto-Submitted', value: 'auto-replied' }] };
    expect(intakeSkip(hidden, 'mailing_list', null, { loopGuard: false, intake: true })).toEqual({ reason: 'auto_submitted', bulk: null });
    const suppress = { ...hidden, headers: [{ name: 'List-Id', value: 'x' }, { name: 'X-Auto-Response-Suppress', value: 'All' }] };
    expect(intakeSkip(suppress, 'mailing_list', null, both)).toEqual({ reason: 'auto_response', bulk: null });
    expect(intakeSkip({ ...hidden, headers: [{ name: 'Auto-Submitted', value: 'no' }] }, 'mailing_list', null, both)).toEqual({ reason: null, bulk: 'mailing_list' });
    // The loop guard's reasons win over the list header; calendar answers are skipped with intake.
    expect(intakeSkip({ ...base, headers: [{ name: 'X-Estim-Auto', value: '1' }] }, 'mailing_list', null, both).reason).toBe('estim_auto_reply');
    const accepted = { ...base, subject: 'Accepterat: Platsbesök', attachments: [{ content_type: 'text/calendar; method=REPLY; charset=utf-8' }] };
    expect(calendarReply(accepted)).toBe(true);
    expect(calendarReply({ ...accepted, attachments: [{ content_type: 'text/calendar; method=REQUEST' }] })).toBe(false);
    expect(intakeSkip(accepted, null, null, both).reason).toBe('calendar_reply');
    expect(intakeSkip(accepted, null, null, { loopGuard: true, intake: false }).reason).toBeNull();
    // Both flags off is never asked (the webhook keeps shouldSkip's answer), and returns it unchanged anyway.
    expect(intakeSkip(base, 'mailing_list', 'offert@foretag.se', { loopGuard: false, intake: false })).toEqual({ reason: 'mailing_list', bulk: null });
  });

  it('offers Reply-To only from an authenticated sender, and never the company\'s own address', () => {
    const h = [{ name: 'Reply-To', value: 'Anna <anna@kund.se>' }];
    expect(trustedReplyTo(h, 'noreply@form.se', 'pass', ['info@foretag.se', null])).toBe('anna@kund.se');
    expect(trustedReplyTo(h, 'noreply@form.se', 'unknown', ['info@foretag.se'])).toBeNull();
    expect(trustedReplyTo(h, 'noreply@form.se', 'fail', [])).toBeNull();
    expect(trustedReplyTo([{ name: 'Reply-To', value: 'Info@Foretag.se' }], 'noreply@form.se', 'pass', ['info@foretag.se'])).toBeNull();
    expect(trustedReplyTo([{ name: 'Reply-To', value: 'offert@foretag.se' }], 'noreply@form.se', 'pass', ['info@foretag.se', 'offert@foretag.se'])).toBeNull();
  });

  it('keeps inline photos, not signature logos, after the real files', () => {
    const files = [
      { id: 'logo', is_inline: true, content_type: 'image/png', size: 2_000 },
      { id: 'photo', is_inline: true, content_type: 'image/jpeg', size: 300_000 },
      { id: 'pdf', is_inline: false, content_type: 'application/pdf', size: 10 },
    ];
    expect(offeredAttachments(files).map(f => f.id)).toEqual(['pdf', 'photo']);
    expect(attachmentWanted({ is_inline: false, content_type: 'application/pdf', size: 10 })).toBe(true);
    expect(attachmentWanted({ is_inline: true, content_type: 'image/jpeg', size: 300_000 })).toBe(true);
    expect(attachmentWanted({ is_inline: true, content_type: 'image/png', size: 4_000 })).toBe(false);
    expect(attachmentWanted({ is_inline: true, content_type: 'text/calendar', size: 300_000 })).toBe(false);
  });

  it('decides a mislabelled file from its bytes and reports what the AI cannot read', () => {
    const heic = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(sniffType(PDF)).toBe('application/pdf');
    expect(sniffType(png)).toBe('image/png');
    expect(sniffType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffType(heic)).toBe('image/heic');
    expect(sniffType(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(keptType('application/octet-stream', PDF)).toBe('application/pdf');
    expect(keptType('', png)).toBe('image/png');
    expect(keptType('application/octet-stream', heic)).toBeNull();
    expect(keptType('application/octet-stream', new Uint8Array([1, 2]))).toBeNull();
    expect(keptType('image/jpeg; name=a.jpg', new Uint8Array([1]))).toBe('image/jpeg');
    expect(nameForType('offert', 'application/pdf')).toBe('offert.pdf');
    expect(nameForType('bild.JPEG', 'image/jpeg')).toBe('bild.JPEG');
    const picked = pickIntakeAttachments([
      { type: 'application/octet-stream', size: 0 }, { type: 'application/pdf', size: 10 },
      { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 10 }, { type: 'image/png', size: 0 },
    ]);
    expect(picked.kept.map(a => a.type)).toEqual(['application/octet-stream', 'application/pdf']);
    expect(picked.dropped).toBe(2);
    expect(unreadableWarning(1)).toBe('1 bilaga kunde inte läsas.');
    expect(unreadableWarning(3)).toBe('3 bilagor kunde inte läsas.');
  });
});

describe('IP-B2 in ingestMail', () => {
  it('without intake a no-reply mail that could not be sorted is still dropped silently (today)', async () => {
    db = pipelineDb();
    triage.status = 500;
    await run(mail({ fromEmail: 'noreply@formular.se', intake: undefined }));
    expect(stored()).toBe(false);
    expect(db.rows('audit_log')).toEqual([]);
  });

  it('quarantines a no-reply lead at level 0 when sorting failed, with Reply-To as the suggested address', async () => {
    db = pipelineDb();
    triage.status = 500;
    await run(mail({ fromEmail: 'noreply@formular.se', intake: { replyTo: 'anna@kund.se' } }));
    const receive = db.calls.find(c => c.startsWith('rpc.estim_receive_email'))!;
    expect(receive).toContain('"mode":"quarantine"');
    expect(db.rows('threads')[0]!['pending_sender']).toEqual({ name: null, email: 'anna@kund.se', phone: null, source: 'no_reply' });
    expect(draftWarnings()).toContain(REPLY_TO_LEAD_WARNING);

    // No auto-send proof for a quarantined mail: the reply would go to an address a person approves later.
    db = pipelineDb();
    env['CHANNEL_AUTOREPLY'] = 'email';
    await run(mail({ fromEmail: 'noreply@formular.se', intake: { replyTo: 'anna@kund.se' } }));
    expect(stored()).toBe(true);
    expect(db.calls.some(c => c.startsWith('rpc.estim_record_email_sender_proof'))).toBe(false);
    delete env['CHANNEL_AUTOREPLY'];

    db = pipelineDb();
    await run(mail({ fromEmail: 'noreply@formular.se', intake: {} }));
    expect((db.rows('threads')[0]!['pending_sender'] as Row)['email']).toBeNull();
    expect(draftWarnings()).toContain('Mejlet kom från en no-reply-adress utan tydlig kundadress. Kontrollera och lägg till kunduppgifter innan du svarar.');
    expect(db.calls.some(c => c.startsWith('rpc.estim_receive(') )).toBe(false);
  });

  it('never suggests a no-reply Reply-To, and drops the lead (audited) when estim_receive_email is missing', async () => {
    db = pipelineDb();
    triage.status = 500;
    await run(mail({ fromEmail: 'noreply@formular.se', intake: { replyTo: 'no-reply@formular.se' } }));
    expect((db.rows('threads')[0]!['pending_sender'] as Row)['email']).toBeNull();

    db = pipelineDb();
    db.rpcs['estim_receive_email'] = () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } });
    await run(mail({ fromEmail: 'noreply@formular.se', intake: {} }));
    expect(db.rows('threads')).toEqual([]);
    expect(audits()).toEqual(['no_reply_address']);
  });

  it('keeps a list mail that sorting calls a request, with a warning and no automatic-send proof', async () => {
    db = pipelineDb();
    env['CHANNEL_AUTOREPLY'] = 'email';
    await run(mail({ intake: { bulk: 'mailing_list' } }));
    expect(stored()).toBe(true);
    expect(draftWarnings()).toContain(BULK_KEPT_WARNING);
    expect(db.calls.some(c => c.startsWith('rpc.estim_record_email_sender_proof'))).toBe(false);
  });

  it('audits and drops a list mail that is not a request, or that could not be sorted', async () => {
    db = pipelineDb();
    triage.body = { category: 'ovrigt', is_form_mail: false, customer: { name: null, email: null, phone: null } };
    await run(mail({ intake: { bulk: 'mailing_list' } }));
    expect(stored()).toBe(false);
    // 'ovrigt' leaves through the triage branch (thread matching's, unchanged here), which audits from level 3 only;
    // AGENTS.md says so. Auditing it with IP_EMAIL_INTAKE belongs to that branch (PR #405).
    expect(audits()).toEqual([]);
    db = pipelineDb();
    env['EMAIL_INBOUND_LEVEL'] = '3';
    await run(mail({ intake: { bulk: 'mailing_list' } }));
    expect(audits()).toEqual(['triage_other']);
    delete env['EMAIL_INBOUND_LEVEL'];

    db = pipelineDb();
    triage.status = 500;
    await run(mail({ intake: { bulk: 'bulk' } }));
    expect(stored()).toBe(false);
    expect(audits()).toEqual(['bulk']);
  });

  it('sorts list mail within half of the sorting cap only, counting real sorting calls, not the case classifier', async () => {
    const sorted = (n: number, version = 'triage-email@1') =>
      Array.from({ length: n }, (_, i) => ({ id: `a${i}`, company_id: 'c1', step: 'triage-email', prompt_version: version, created_at: new Date().toISOString() }));
    db = pipelineDb({ ai_calls: sorted(8, 'case-classify-3') });
    env['AI_TRIAGE_DAILY_CAP'] = '10';
    await run(mail({ intake: { bulk: 'mailing_list' } }));
    expect(requests.some(r => r.url.endsWith('/triage-email'))).toBe(true);
    expect(stored()).toBe(true);
    requests.length = 0;

    db = pipelineDb({ ai_calls: sorted(5) });
    env['AI_TRIAGE_DAILY_CAP'] = '10';
    await run(mail({ intake: { bulk: 'mailing_list' } }));
    expect(requests.some(r => r.url.endsWith('/triage-email'))).toBe(false);
    expect(stored()).toBe(false);
    expect(audits()).toEqual(['mailing_list']);

    db = pipelineDb({ ai_calls: sorted(5) });
    await run(mail()); // an ordinary new sender still gets sorted
    expect(requests.some(r => r.url.endsWith('/triage-email'))).toBe(true);
  });

  it('keeps a list mail that a header joins to one of our threads, without sorting it and without proof', async () => {
    db = pipelineDb({
      customers: [{ id: 'cu1', company_id: 'c1', email: 'kund@example.com' }],
      threads: [{ id: 't0', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'skickad' }],
      messages: [{ id: 'our', company_id: 'c1', channel: 'email', from: 'vv', thread_id: 't0', rfc_message_id: 'our@foretag.se', provider_message_id: 'p0' }],
    });
    env['EMAIL_INBOUND_LEVEL'] = '2';
    env['CHANNEL_AUTOREPLY'] = 'email';
    triage.body = { category: 'ovrigt', is_form_mail: false, customer: { name: null, email: null, phone: null } };
    await run(mail({ intake: { bulk: 'mailing_list' }, headers: [{ name: 'In-Reply-To', value: '<our@foretag.se>' }] }));
    expect(db.calls.find(c => c.startsWith('rpc.estim_receive_email'))).toContain('"mode":"join_thread"');
    expect(requests.some(r => r.url.endsWith('/triage-email'))).toBe(false);
    expect(db.calls.some(c => c.startsWith('rpc.estim_record_email_sender_proof'))).toBe(false);
  });

  it('control: an ordinary mail a header joins to our thread at level 2 does record the proof', async () => {
    db = pipelineDb({
      customers: [{ id: 'cu1', company_id: 'c1', email: 'kund@example.com' }],
      threads: [{ id: 't0', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'skickad' }],
      messages: [{ id: 'our', company_id: 'c1', channel: 'email', from: 'vv', thread_id: 't0', rfc_message_id: 'our@foretag.se', provider_message_id: 'p0' }],
    });
    env['EMAIL_INBOUND_LEVEL'] = '2';
    env['CHANNEL_AUTOREPLY'] = 'email';
    await run(mail({ headers: [{ name: 'In-Reply-To', value: '<our@foretag.se>' }] }));
    expect(db.calls.find(c => c.startsWith('rpc.estim_receive_email'))).toContain('"mode":"join_thread"');
    expect(db.calls.some(c => c.startsWith('rpc.estim_record_email_sender_proof'))).toBe(true);
  });

  it('stores a mail without text of its own with a warning and no automatic-send proof', async () => {
    db = pipelineDb();
    env['CHANNEL_AUTOREPLY'] = 'email';
    await run(mail({ text: 'Offert badrum', intake: { emptyBody: true } }));
    expect(stored()).toBe(true);
    expect(draftWarnings()).toContain(EMPTY_BODY_WARNING);
    expect(db.calls.some(c => c.startsWith('rpc.estim_record_email_sender_proof'))).toBe(false);
  });

  it('writes one audit row per mail even when the provider delivers it again', async () => {
    const now = new Date().toISOString();
    db = pipelineDb({ messages: Array.from({ length: 60 }, (_, i) => ({ id: `o${i}`, company_id: 'c1', channel: 'email', from: 'kund', created_at: now })) });
    await run(mail());
    await run(mail());
    expect(audits()).toEqual(['inbound_rate_limited']);
  });

  it('sorts a list mail even from a sender with an open thread', async () => {
    db = pipelineDb({
      customers: [{ id: 'cu1', company_id: 'c1', email: 'kund@example.com' }],
      threads: [{ id: 't0', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'ny' }],
    });
    await run(mail({ intake: { bulk: 'bulk' } }));
    expect(requests.some(r => r.url.endsWith('/triage-email'))).toBe(true);
  });

  it('records automatic-send proof as before, but not for a mail fetched without headers', async () => {
    db = pipelineDb();
    env['CHANNEL_AUTOREPLY'] = 'email';
    await run(mail());
    expect(db.calls.some(c => c.startsWith('rpc.estim_record_email_sender_proof'))).toBe(true);

    db = pipelineDb();
    await run(mail({ noAutoProof: true }));
    expect(stored()).toBe(true);
    expect(db.calls.some(c => c.startsWith('rpc.estim_record_email_sender_proof'))).toBe(false);
  });

  it('skips the same mail under another provider id by its Message-ID from level 2, where it is stored', async () => {
    const seen = { messages: [{ id: 'old', company_id: 'c1', channel: 'email', from: 'kund', rfc_message_id: 'abc@kund.se', provider_message_id: 'other' }] };
    env['EMAIL_INBOUND_LEVEL'] = '2';
    db = pipelineDb(seen);
    await run(mail({ headers: [{ name: 'Message-ID', value: '<abc@kund.se>' }] }));
    expect(stored()).toBe(false);

    db = pipelineDb();
    await run(mail({ headers: [{ name: 'Message-ID', value: '<abc@kund.se>' }] }));
    expect(stored()).toBe(true);
    expect(db.rows('messages')[0]!['rfc_message_id']).toBe('abc@kund.se'); // what the next copy is matched against

    // Below level 2 nothing stores the id, so nothing is read for it.
    delete env['EMAIL_INBOUND_LEVEL'];
    db = pipelineDb(seen);
    await run(mail({ headers: [{ name: 'Message-ID', value: '<abc@kund.se>' }] }));
    expect(db.calls.some(c => c.includes('eq(rfc_message_id'))).toBe(false);
  });

  it('stores a PDF sent as octet-stream as a PDF and warns about files the AI cannot read', async () => {
    db = pipelineDb();
    const heic = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
    await run(mail({ attachments: [
      { name: 'ritning', type: 'application/octet-stream', size: 0, load: () => Promise.resolve(PDF) },
      { name: 'IMG_1.HEIC', type: 'application/octet-stream', size: 12, load: () => Promise.resolve(heic) },
      { name: 'offert.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 10, load: () => Promise.resolve(PDF) },
    ] }));
    const files = db.rows('messages')[0]!['attachment_files'] as Row[];
    expect(files).toEqual([{ name: 'ritning.pdf', type: 'application/pdf', size: PDF.length, path: expect.stringMatching(/\/1-ritning\.pdf$/) }]);
    expect(db.calls.some(c => c.includes('storage.mail-attachments.upload') && c.endsWith(',application/pdf)'))).toBe(true);
    expect(draftWarnings()).toContain('2 bilagor kunde inte läsas.');
  });

  it('keeps sniffed files within the 25 MB total, counted from the downloaded bytes', async () => {
    db = pipelineDb();
    const big = () => { const b = new Uint8Array(9 * 1024 * 1024); b.set(PDF); return Promise.resolve(b); };
    await run(mail({ attachments: [1, 2, 3].map(i => ({ name: `fil${i}`, type: 'application/octet-stream', size: 0, load: big })) }));
    expect((db.rows('messages')[0]!['attachment_files'] as Row[])).toHaveLength(2);
    expect(draftWarnings()).toContain('1 bilaga kunde inte läsas.');
  });

  it('has its own cap for sorting: a new sender is kept for a person without AI, and replies are not used up by sorting', async () => {
    const sorted = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, company_id: 'c1', step: 'triage-email', created_at: new Date().toISOString() }));
    db = pipelineDb({ ai_calls: sorted(3) });
    env['AI_TRIAGE_DAILY_CAP'] = '3';
    env['CHANNEL_AUTOREPLY'] = 'email';
    await run(mail());
    expect(requests.some(r => r.url.endsWith('/triage-email'))).toBe(false);
    expect(requests.some(r => r.url.endsWith('/interpret-request'))).toBe(false);
    expect(stored()).toBe(true);
    expect(draftWarnings()).toEqual([TRIAGE_CAP_WARNING]);
    expect(db.calls.some(c => c.startsWith('rpc.estim_record_email_sender_proof'))).toBe(false);

    // A known sender needs no sorting; 5 sorting calls do not count against a reply cap of 2.
    db = pipelineDb({
      ai_calls: sorted(5),
      customers: [{ id: 'cu1', company_id: 'c1', email: 'kund@example.com' }],
      threads: [{ id: 't0', company_id: 'c1', channel: 'email', customer_id: 'cu1', status: 'ny' }],
    });
    env['AI_DAILY_CAP'] = '2';
    await run(mail());
    expect(requests.some(r => r.url.endsWith('/interpret-request'))).toBe(true);
  });

  it('audits a mail the company cap drops at level 0', async () => {
    const now = new Date().toISOString();
    db = pipelineDb({ messages: Array.from({ length: 60 }, (_, i) => ({ id: `o${i}`, company_id: 'c1', channel: 'email', from: 'kund', created_at: now })) });
    await run(mail());
    expect(stored()).toBe(false);
    expect(audits()).toEqual(['inbound_rate_limited']);
  });
});
