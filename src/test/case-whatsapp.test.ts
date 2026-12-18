// Cases, the WhatsApp adapter (src/lib/case-whatsapp.server.ts) on the fake database (_shared/test-db.ts) with a fake
// model. With CASES' whatsapp part off (or any other channel) the receive is exactly today's single estim_receive
// call; with it on, the chat is the conversation and the same core rules and records as email apply. Synthetic data.
import { describe, expect, it, vi } from 'vitest';
import { chatAnchor, receiveIncoming, type IncomingMessage } from '@/lib/case-whatsapp.server';
import type { ToolCall } from '../../supabase/functions/_shared/case-classify.ts';

type Row = Record<string, unknown>;
interface DbResult { data: unknown; error: { code?: string; message: string } | null }
interface TestDb {
  tables: Record<string, Row[]>;
  calls: string[];
  rpcs: Record<string, (args: Record<string, unknown>) => DbResult>;
  rows(table: string): Row[];
  fail(match: string | RegExp, error?: { code?: string; message: string }, times?: number): void;
}
// Edge-only test helper, loaded at runtime so its Deno types stay out of the app's TypeScript program.
const dbModule = '../../supabase/functions/_shared/test-db.ts';
const { FakeDb } = await import(/* @vite-ignore */ dbModule) as { FakeDb: new (init: { tables: Record<string, Row[]> }) => TestDb };

const INPUT: IncomingMessage = { channel: 'wa', phone_number_id: '123', customer_phone: '46701234567', customer_name: 'Eva',
  text: 'Kan du ge info om vad ni använder för märke på laddbox? Jag tänker mig 5 spotlights.', provider_message_id: 'wamid.1' };
const TODAY = `rpc.estim_receive(${JSON.stringify({ cid: 'c1', payload: INPUT })})`;

function waDb(extra: Record<string, Row[]> = {}): TestDb {
  const fake = new FakeDb({ tables: { thread_cases: [], ...extra } });
  let n = 0;
  const store = (threadId: string, payload: Row) => {
    fake.tables['messages'] = [...fake.rows('messages'), { id: `msg${++n}`, company_id: 'c1', channel: 'wa', from: 'kund', thread_id: threadId, provider_message_id: payload['provider_message_id'] }];
    return { data: { id: threadId, job_id: `j${n}`, duplicate: false }, error: null };
  };
  const create = (payload: Row) => {
    const id = `new${n + 1}`;
    fake.tables['threads'] = [...fake.rows('threads'), { id, company_id: 'c1', channel: 'wa', status: 'analys' }];
    return store(id, payload);
  };
  fake.rpcs['estim_receive'] = args => create(args['payload'] as Row);
  fake.rpcs['estim_case_receive_new'] = args => create(args['payload'] as Row);
  fake.rpcs['estim_case_receive'] = args => store(String(args['target_thread']), args['payload'] as Row);
  fake.rpcs['estim_case_queue_job'] = args => {
    const id = `lj-${String(args['tid'])}`;
    fake.tables['ai_jobs'] = [...fake.rows('ai_jobs'), { id, thread_id: args['tid'], interpret: true, incoming_message_id: args['mid'], state: 'queued' }];
    return { data: { thread_id: args['tid'], job_id: id }, error: null };
  };
  return fake;
}
const calls = (db: TestDb, name: string) => db.calls.filter(c => c.startsWith(`rpc.${name}(`)).map(c => JSON.parse(c.slice(`rpc.${name}(`.length, -1)) as Row);
const answer = (data: unknown): ToolCall => vi.fn(async () => ({ data, model: 'fake', inputTokens: 1, outputTokens: 1, durationMs: 1 }));

// The customer's chat: an open laddbox thread and a won kitchen thread; the phone is stored with spaces and a leading 0.
const chat = (open: Row = {}) => ({
  customers: [{ id: 'cu1', company_id: 'c1', phone: '070-123 45 67', created_at: '2026-11-01T00:00:00Z' }],
  threads: [
    { id: 'w-open', company_id: 'c1', channel: 'wa', customer_id: 'cu1', status: 'svar', job: 'Uttag och laddbox', last_message_at: '2026-12-12T09:00:00Z', created_at: '2026-12-10T09:00:00Z', ...open },
    { id: 'w-won', company_id: 'c1', channel: 'wa', customer_id: 'cu1', status: 'vunnen', job: 'Kök', last_message_at: '2026-12-05T09:00:00Z', created_at: '2026-11-05T09:00:00Z' },
  ],
  quotes: [{ thread_id: 'w-won', company_id: 'c1', nr: '1003', version: 1 }],
});

describe('CASES whatsapp part off: today\'s receive, byte for byte', () => {
  it.each([
    ['CASES unset', {}],
    ['CASES for email only', { CASES: 'email' }],
    ['CASES off', { CASES: 'off', TEST_COMPANY: 'true' }],
  ])('%s: one estim_receive call with today\'s arguments and nothing else', async (_name, env) => {
    const db = waDb(chat());
    const call = answer({});
    const out = await receiveIncoming(db, 'c1', INPUT, env, call);
    expect(db.calls).toEqual([TODAY]);
    expect(out).toEqual({ saved: { data: { id: 'new1', job_id: 'j1', duplicate: false }, error: null }, linkedJobs: [], keepWon: false });
    expect(call).not.toHaveBeenCalled();
  });
  it('another channel is never routed here, whatever the flag says', async () => {
    const db = waDb();
    const sms = { ...INPUT, channel: 'sms' as const };
    await receiveIncoming(db, 'c1', sms, { CASES: 'live' });
    expect(db.calls).toEqual([`rpc.estim_receive(${JSON.stringify({ cid: 'c1', payload: sms })})`]);
  });
});

describe('CASES whatsapp part on: the chat is the conversation', () => {
  const on = { CASES: 'whatsapp' };

  it('a reply to the same/separate quote question stays in the existing case, also on WhatsApp', async () => {
    const db = waDb({ ...chat({ status: 'skickad' }),
      case_choices: [{ company_id: 'c1', thread_id: 'w-open', parent_thread_id: 'w-won', state: 'fraga' }],
      messages: [{ id: 'out', company_id: 'c1', thread_id: 'w-open', from: 'vv', delivery_status: 'sent',
        text: 'Samma eller egen offert?', sent_at: '2026-12-13T09:00:00Z', created_at: '2026-12-13T09:00:00Z' }],
    });
    const text = 'Ca. 5 meter hög, två meter diameter.\nDen kan vi lägga i en egen offert.';
    const call = answer({ cases: [{ case: 'new', relation: 'ny_forfragan', separate: true, evidence: [text] }] });
    await receiveIncoming(db, 'c1', { ...INPUT, text }, on, call);
    expect(calls(db, 'estim_case_receive')).toEqual([expect.objectContaining({ target_thread: 'w-open', mode: 'join' })]);
    expect(calls(db, 'estim_case_receive_new')).toEqual([]);
    expect(calls(db, 'estim_receive')).toEqual([]);
    expect(calls(db, 'estim_case_choice_open')).toEqual([]);
    expect(db.rows('threads')).toHaveLength(2);
  });

  it('the chat\'s current case is the newest open thread, else the latest', () => {
    expect(chatAnchor(chat().threads as never)).toBe('w-open');
    expect(chatAnchor([chat().threads[1]] as never)).toBe('w-won');
    expect(chatAnchor([])).toBeNull();
  });

  it('a message about two cases of the chat: stored in one, linked to the other with an AI job that can never auto-send', async () => {
    const db = waDb(chat());
    const call = answer({ cases: [
      { case: 'A', relation: 'foljdfraga', separate: false, evidence: ['Jag tänker mig 5 spotlights.'] },
      { case: 'B', relation: 'foljdfraga', separate: false, evidence: ['märke på laddbox'] },
    ] });
    const out = await receiveIncoming(db, 'c1', INPUT, on, call);
    expect(calls(db, 'estim_receive')).toEqual([]);
    expect(calls(db, 'estim_case_receive')).toEqual([{ cid: 'c1', payload: { channel: 'wa', text: INPUT.text, provider_message_id: 'wamid.1' }, target_thread: 'w-open', mode: 'join' }]);
    // The won thread was not yet recorded in the chat's conversation: it joins first, then the link.
    expect(calls(db, 'estim_case_conversation_join')).toEqual([{ cid: 'c1', tid: 'w-won', anchor: 'w-open' }]);
    expect(calls(db, 'estim_case_link_message')).toEqual([{ cid: 'c1', mid: 'msg1', tid: 'w-won', evidence: ['märke på laddbox'], linked: 'ai' }]);
    expect(calls(db, 'estim_case_queue_job')).toEqual([{ cid: 'c1', tid: 'w-won', mid: 'msg1' }]);
    const job = db.rows('ai_jobs').find(j => j['thread_id'] === 'w-won')!;
    expect(job).toEqual(expect.objectContaining({ interpret: true, incoming_message_id: 'msg1', state: 'queued' }));
    expect(out.linkedJobs).toEqual([job['id']]);
    expect(out.keepWon).toBe(false);
    expect(db.rows('ai_calls')).toEqual([expect.objectContaining({ step: 'triage-email', input: { cases: 2, channel: 'wa' } })]);
  });

  it('a follow-up in the won thread when nothing is open stays there, won', async () => {
    const db = waDb({ ...chat(), threads: [chat().threads[1]!] });
    const out = await receiveIncoming(db, 'c1', { ...INPUT, text: 'När kommer ni på måndag?' }, on,
      answer({ cases: [{ case: 'A', relation: 'foljdfraga', separate: false, evidence: ['När kommer ni'] }] }));
    expect(calls(db, 'estim_case_receive')).toEqual([expect.objectContaining({ target_thread: 'w-won', mode: 'keep_status' })]);
    expect(out.keepWon).toBe(true);
  });

  it('a new job after a sent, unanswered quote: a new case of the chat next to the open one, waiting for the choice', async () => {
    const db = waDb({ ...chat({ status: 'skickad' }), quotes: [{ thread_id: 'w-open', company_id: 'c1', nr: '1010', version: 1 }] });
    const text = 'Vi vill också byta alla uttag i garaget.';
    await receiveIncoming(db, 'c1', { ...INPUT, text }, on,
      answer({ cases: [{ case: 'new', relation: 'ny_forfragan', separate: false, evidence: ['byta alla uttag i garaget'] }] }));
    expect(calls(db, 'estim_receive')).toEqual([]);
    expect(calls(db, 'estim_case_receive_new')).toEqual([{ cid: 'c1', payload: { channel: 'wa', text, provider_message_id: 'wamid.1' }, anchor: 'w-open' }]);
    expect(calls(db, 'estim_case_route')).toEqual([{ cid: 'c1', tid: 'new1', target: null, case_kind: 'huvud', routed: 'ai', confidence: 0.8 }]);
    expect(calls(db, 'estim_case_conversation_join')).toEqual([]); // estim_case_receive_new joins it itself
    expect(calls(db, 'estim_case_choice_open')).toEqual([{ cid: 'c1', tid: 'new1', parent: 'w-open' }]);
  });

  it('without the function for a new case next to an open one, today\'s receive takes the message', async () => {
    const db = waDb(chat({ status: 'skickad' }));
    db.fail('rpc.estim_case_receive_new', { code: 'PGRST202', message: 'Could not find the function' });
    const text = 'Vi vill också byta alla uttag i garaget.';
    await receiveIncoming(db, 'c1', { ...INPUT, text }, on,
      answer({ cases: [{ case: 'new', relation: 'ny_forfragan', separate: false, evidence: ['byta alla uttag i garaget'] }] }));
    expect(calls(db, 'estim_receive')).toEqual([{ cid: 'c1', payload: { ...INPUT, text } }]);
    expect(calls(db, 'estim_case_route')).toEqual([]);
  });

  it('a new customer: today\'s receive creates the case, recorded by rule, without a model call', async () => {
    const db = waDb();
    const call = answer({});
    await receiveIncoming(db, 'c1', INPUT, on, call);
    expect(calls(db, 'estim_receive')).toEqual([{ cid: 'c1', payload: INPUT }]);
    expect(calls(db, 'estim_case_route')).toEqual([{ cid: 'c1', tid: 'new1', target: null, case_kind: 'huvud', routed: 'rule', confidence: 1 }]);
    expect(call).not.toHaveBeenCalled();
  });

  it('without thread_cases (SQL not applied) the message takes today\'s path', async () => {
    const db = waDb(chat());
    db.fail('thread_cases.select', { code: '42P01', message: 'relation "thread_cases" does not exist' });
    const call = answer({});
    await receiveIncoming(db, 'c1', INPUT, on, call);
    expect(calls(db, 'estim_receive')).toEqual([{ cid: 'c1', payload: INPUT }]);
    expect(calls(db, 'estim_case_receive')).toEqual([]);
    expect(call).not.toHaveBeenCalled();
  });

  it('a refused case receive (the case changed meanwhile) falls back to today\'s receive', async () => {
    const db = waDb(chat());
    db.fail('rpc.estim_case_receive', { code: 'P0001', message: 'Wrong mode for thread' });
    await receiveIncoming(db, 'c1', INPUT, on, answer({ cases: [{ case: 'A', relation: 'foljdfraga', separate: false, evidence: ['5 spotlights'] }] }));
    expect(calls(db, 'estim_receive')).toEqual([{ cid: 'c1', payload: INPUT }]);
    expect(calls(db, 'estim_case_link_message')).toEqual([]);
  });

  it('short reply after company message about 1 job routes to that job, never an older job', async () => {
    const db = waDb({
      ...chat(),
      threads: [
        { id: 'w-ljus', company_id: 'c1', channel: 'wa', customer_id: 'cu1', status: 'svar', job: 'Belysning', last_message_at: '2026-12-12T10:00:00Z', created_at: '2026-12-12T08:00:00Z' },
        { id: 'w-open', company_id: 'c1', channel: 'wa', customer_id: 'cu1', status: 'svar', job: 'Laddbox', last_message_at: '2026-12-10T09:00:00Z', created_at: '2026-12-10T09:00:00Z' },
        { id: 'w-won', company_id: 'c1', channel: 'wa', customer_id: 'cu1', status: 'vunnen', job: 'Kök', last_message_at: '2026-12-05T09:00:00Z', created_at: '2026-11-05T09:00:00Z' },
      ],
      messages: [
        { id: 'm-old', company_id: 'c1', channel: 'wa', from: 'vv', thread_id: 'w-won', text: 'Klart i köket.', delivery_status: 'sent', sent_at: '2026-12-05T09:00:00Z', created_at: '2026-12-05T09:00:00Z' },
        { id: 'm-new', company_id: 'c1', channel: 'wa', from: 'vv', thread_id: 'w-ljus', text: 'Vi kör belysningen på måndag.', delivery_status: 'sent', sent_at: '2026-12-12T10:00:00Z', created_at: '2026-12-12T10:00:00Z' },
      ],
    });
    // Classifier wrongly picks C (older won kitchen job):
    const call = answer({ cases: [{ case: 'C', relation: 'foljdfraga', separate: false, evidence: ['Ja, kör'] }] });
    await receiveIncoming(db, 'c1', { ...INPUT, text: 'Ja, kör' }, on, call);
    expect(calls(db, 'estim_case_receive')).toEqual([expect.objectContaining({ target_thread: 'w-ljus', mode: 'join' })]);
    expect(calls(db, 'estim_case_link_message')).toEqual([]);
    expect(call).toHaveBeenCalledWith(expect.objectContaining({
      messages: [expect.objectContaining({ content: expect.stringContaining('FIRMANS SENASTE MEDDELANDE') })],
    }));
  });

  it('short reply after a joint company reply about 2 jobs routes to both', async () => {
    const db = waDb({
      ...chat(),
      threads: [
        { id: 'w-ljus', company_id: 'c1', channel: 'wa', customer_id: 'cu1', status: 'svar', job: 'Belysning', last_message_at: '2026-12-12T10:00:00Z', created_at: '2026-12-12T08:00:00Z' },
        { id: 'w-open', company_id: 'c1', channel: 'wa', customer_id: 'cu1', status: 'svar', job: 'Laddbox', last_message_at: '2026-12-10T09:00:00Z', created_at: '2026-12-10T09:00:00Z' },
        { id: 'w-won', company_id: 'c1', channel: 'wa', customer_id: 'cu1', status: 'vunnen', job: 'Kök', last_message_at: '2026-12-05T09:00:00Z', created_at: '2026-11-05T09:00:00Z' },
      ],
      messages: [
        { id: 'k-1', company_id: 'c1', channel: 'wa', from: 'kund', thread_id: 'w-ljus', text: 'Belysning och laddbox.', delivery_status: 'sent', sent_at: '2026-12-12T09:00:00Z', created_at: '2026-12-12T09:00:00Z' },
        { id: 'v-1', company_id: 'c1', channel: 'wa', from: 'ai', thread_id: 'w-ljus', text: 'Vi tar både belysningen och laddboxen på tisdag.', delivery_status: 'sent', sent_at: '2026-12-12T10:00:00Z', created_at: '2026-12-12T10:00:00Z' },
      ],
      case_message_links: [
        { message_id: 'k-1', thread_id: 'w-open', company_id: 'c1', evidence: ['laddbox'], linked_by: 'ai' },
      ],
    });
    const out = await receiveIncoming(db, 'c1', { ...INPUT, text: 'Okej, låter bra' }, on, answer({ cases: [] }));
    expect(calls(db, 'estim_case_receive')).toEqual([expect.objectContaining({ target_thread: 'w-ljus', mode: 'join' })]);
    expect(calls(db, 'estim_case_link_message')).toEqual([{ cid: 'c1', mid: 'msg1', tid: 'w-open', evidence: ['Okej, låter bra'], linked: 'rule' }]);
    expect(out.linkedJobs).toEqual(['lj-w-open']);
  });

  it('short reply answering a question about only 1 of 2 jobs in a joint reply routes only to that job', async () => {
    const db = waDb({
      ...chat(),
      threads: [
        { id: 'w-ljus', company_id: 'c1', channel: 'wa', customer_id: 'cu1', status: 'svar', job: 'Belysning', last_message_at: '2026-12-12T10:00:00Z', created_at: '2026-12-12T08:00:00Z' },
        { id: 'w-open', company_id: 'c1', channel: 'wa', customer_id: 'cu1', status: 'svar', job: 'Laddbox', last_message_at: '2026-12-10T09:00:00Z', created_at: '2026-12-10T09:00:00Z' },
        { id: 'w-won', company_id: 'c1', channel: 'wa', customer_id: 'cu1', status: 'vunnen', job: 'Kök', last_message_at: '2026-12-05T09:00:00Z', created_at: '2026-11-05T09:00:00Z' },
      ],
      messages: [
        { id: 'k-1', company_id: 'c1', channel: 'wa', from: 'kund', thread_id: 'w-ljus', text: 'Belysning och laddbox.', delivery_status: 'sent', sent_at: '2026-12-12T09:00:00Z', created_at: '2026-12-12T09:00:00Z' },
        { id: 'v-1', company_id: 'c1', channel: 'wa', from: 'vv', thread_id: 'w-ljus', text: 'Vi återkommer med belysningen. Gällande laddboxen, har ni 3-fas?', delivery_status: 'sent', sent_at: '2026-12-12T10:00:00Z', created_at: '2026-12-12T10:00:00Z' },
      ],
      case_message_links: [
        { message_id: 'k-1', thread_id: 'w-open', company_id: 'c1', evidence: ['laddbox'], linked_by: 'ai' },
      ],
    });
    const call = answer({ cases: [{ case: 'B', relation: 'foljdfraga', separate: false, evidence: ['Ja'] }] });
    const out = await receiveIncoming(db, 'c1', { ...INPUT, text: 'Ja' }, on, call);
    expect(calls(db, 'estim_case_receive')).toEqual([expect.objectContaining({ target_thread: 'w-open', mode: 'join' })]);
    expect(calls(db, 'estim_case_link_message')).toEqual([]);
    expect(out.linkedJobs).toEqual([]);
  });
});
