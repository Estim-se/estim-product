// Standalone SMS phase 1 (src/lib/sms): flag and pilot allowlist, sender routing for three companies whose customers
// share a phone number, Samtal isolation, outbound idempotency, acceptance versus delivery, uncertain deliveries and
// duplicate or out-of-order callbacks. Synthetic data, an in-memory ledger and a fake provider; no network.
import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { smsActiveFor, smsPilotCompanies, SMS_DELIVERY_ENABLED } from '@/lib/sms/flag';
import { inboundProviderKey, type OutboundSms } from '@/lib/sms/contracts';
import { routeInboundSms, smsChannelEligible, smsSenderFor, type SmsChannel } from '@/lib/sms/routing';
import { applySmsStatus, handleSmsStatusCallback, sendStandaloneSms, submitSms, type SmsLedger, type SmsProvider, type SmsRecord, type SmsThread } from '@/lib/sms/delivery';

const A = '0000000a-0000-4000-8000-00000000000a', B = '0000000b-0000-4000-8000-00000000000b', C = '0000000c-0000-4000-8000-00000000000c';
const SENDER = { [A]: '+46701000001', [B]: '+46702000002', [C]: '+46703000003' } as Record<string, string>;
const CUSTOMER = '+46709999999'; // the same customer phone at all three companies
const channels: SmsChannel[] = [A, B, C].map(company_id => ({ company_id, sender: SENDER[company_id]!, active: true }));
const env = { SMS_STANDALONE: '1', SMS_PILOT_COMPANY_IDS: `${A}, ${B}` }; // C is not in the pilot
const inbound = (to: string, extra: Record<string, unknown> = {}) => ({ provider: 'fake', provider_message_id: randomUUID(), to, from: CUSTOMER, text: 'Hej, kan ni byta ett uttag?', received_at: '2026-12-04T09:00:00Z', ...extra });

function memoryLedger() {
  const rows = new Map<string, SmsRecord>();
  const ledger: SmsLedger = {
    async reserve(record) { const found = rows.get(record.idempotency_key); if (found) return { record: found, created: false }; rows.set(record.idempotency_key, { ...record }); return { record: { ...record }, created: true }; },
    async update(key, from, patch) { const row = rows.get(key); if (!row || row.state !== from) return null; const next = { ...row, ...patch }; rows.set(key, next); return { ...next }; },
    async byProviderMessage(provider, id) { return [...rows.values()].find(r => r.provider === provider && r.provider_message_id === id) ?? null; },
  };
  return { ledger, rows };
}
const thread = (company_id: string, extra: Partial<SmsThread> = {}): SmsThread => ({ id: randomUUID(), company_id, channel: 'sms', samtal: false, ...extra });
const outbound = (t: SmsThread, extra: Record<string, unknown> = {}) => ({ idempotency_key: randomUUID(), company_id: t.company_id, thread_id: t.id, message_id: randomUUID(), from: SENDER[t.company_id], to: CUSTOMER, text: 'Ca 1 200 kr.', ...extra });
const fakeProvider = (answer: () => Promise<unknown>) => { const send = vi.fn(async (_sms: OutboundSms) => answer()); return { provider: { id: 'fake', send } as SmsProvider, send }; };
const accepting = () => { let n = 0; return fakeProvider(async () => ({ accepted: true, provider_message_id: `fake-${++n}`, error_code: null })); };

describe('flag and mandatory pilot allowlist', () => {
  it('nothing is active with the flag off, or with the flag on and no allowlist', () => {
    expect(SMS_DELIVERY_ENABLED).toBe(false);
    expect(smsActiveFor(A, {})).toBe(false);
    expect(smsActiveFor(A, { SMS_PILOT_COMPANY_IDS: A })).toBe(false);
    expect(smsActiveFor(A, { SMS_STANDALONE: '1' })).toBe(false);
    expect(smsActiveFor(A, env)).toBe(true);
    expect(smsActiveFor(C, env)).toBe(false);
    expect(smsPilotCompanies({ SMS_PILOT_COMPANY_IDS: `not-a-uuid,${A.toUpperCase()}` })).toEqual(new Set([A]));
  });
  it('incoming SMS is refused while the flag is off, and for a company outside the pilot', () => {
    expect(routeInboundSms(inbound(SENDER[A]!), channels, {})).toEqual({ accept: false, reason: 'disabled' });
    expect(routeInboundSms(inbound(SENDER[C]!), channels, env)).toEqual({ accept: false, reason: 'company_not_allowed' });
  });
  it('a company is SMS-eligible only in the pilot, with exactly one sender of its own that nobody else uses', () => {
    expect(smsChannelEligible(A, channels, env)).toBe(true);
    expect(smsChannelEligible(C, channels, env)).toBe(false);
    expect(smsChannelEligible(A, [...channels, { company_id: A, sender: '+46701000099', active: true }], env)).toBe(false);
    expect(smsChannelEligible(A, [...channels, { company_id: B, sender: SENDER[A]!, active: true }], env)).toBe(false);
  });
});

describe('sender routing with the same customer phone at three companies', () => {
  it('each incoming SMS goes to the company whose sender number it was sent to; the customer number decides nothing', () => {
    expect(routeInboundSms(inbound(SENDER[A]!), channels, env)).toMatchObject({ accept: true, companyId: A });
    expect(routeInboundSms(inbound(SENDER[B]!), channels, env)).toMatchObject({ accept: true, companyId: B });
  });
  it('unknown, inactive, shared or forged senders are refused, and strict payloads reject a company id', () => {
    expect(routeInboundSms(inbound('+46700000000'), channels, env)).toEqual({ accept: false, reason: 'unknown_sender' });
    expect(routeInboundSms(inbound(SENDER[A]!), channels.map(c => ({ ...c, active: c.company_id !== A })), env)).toEqual({ accept: false, reason: 'unknown_sender' });
    expect(routeInboundSms(inbound(SENDER[A]!), [...channels, { company_id: B, sender: SENDER[A]!, active: true }], env)).toEqual({ accept: false, reason: 'ambiguous_sender' });
    expect(routeInboundSms(inbound(SENDER[A]!, { company_id: B }), channels, env)).toEqual({ accept: false, reason: 'invalid' });
    expect(routeInboundSms(inbound('0701000001'), channels, env)).toEqual({ accept: false, reason: 'invalid' });
  });
  it('a duplicate incoming SMS has the same provider-namespaced key; another provider\'s equal id does not collide', () => {
    const m = inbound(SENDER[A]!);
    expect(inboundProviderKey(m)).toBe(inboundProviderKey({ ...m }));
    expect(inboundProviderKey(m)).not.toBe(inboundProviderKey({ ...m, provider: 'other' }));
  });
  it('outgoing SMS uses only the company\'s own number: another company\'s sender, none or two are refused', async () => {
    const { ledger } = memoryLedger(), { provider, send } = accepting();
    const t = thread(A);
    expect(smsSenderFor(A, channels)).toBe(SENDER[A]);
    expect(await submitSms(ledger, provider, outbound(t, { from: SENDER[B] }), t, channels, { env, deliveryEnabled: true })).toEqual({ status: 'refused', reason: 'wrong_sender' });
    expect(await submitSms(ledger, provider, outbound(t), t, channels.filter(c => c.company_id !== A), { env, deliveryEnabled: true })).toEqual({ status: 'refused', reason: 'no_sender' });
    expect(await submitSms(ledger, provider, outbound(t), t, [...channels, { company_id: A, sender: '+46701000099', active: true }], { env, deliveryEnabled: true })).toEqual({ status: 'refused', reason: 'no_sender' });
    const other = thread(B);
    expect(await submitSms(ledger, provider, outbound(t, { thread_id: other.id }), other, channels, { env, deliveryEnabled: true })).toEqual({ status: 'refused', reason: 'wrong_thread' });
    expect(send).not.toHaveBeenCalled();
  });
  it('two companies sending to the same customer each send from their own number', async () => {
    const { ledger } = memoryLedger(), { provider, send } = accepting();
    for (const company of [A, B]) { const t = thread(company); expect((await submitSms(ledger, provider, outbound(t), t, channels, { env, deliveryEnabled: true })).status).toBe('accepted'); }
    expect(send.mock.calls.map(([sms]) => [sms.from, sms.to])).toEqual([[SENDER[A], CUSTOMER], [SENDER[B], CUSTOMER]]);
  });
});

describe('Samtal isolation and disabled delivery', () => {
  it('a Samtal SMS draft, a WhatsApp thread or a thread confirmed from Samtal is never a standalone SMS', async () => {
    const { ledger } = memoryLedger(), { provider, send } = accepting();
    for (const t of [thread(A, { channel: 'samtal' }), thread(A, { samtal: true }), thread(A, { channel: 'wa' })])
      expect(await submitSms(ledger, provider, outbound(t), t, channels, { env, deliveryEnabled: true })).toEqual({ status: 'refused', reason: 'not_standalone_sms' });
    expect(send).not.toHaveBeenCalled();
  });
  it('phase 1 never delivers: the SMS is reserved and marked blocked, and no provider is called', async () => {
    const { ledger, rows } = memoryLedger(), { provider, send } = accepting(), t = thread(A), sms = outbound(t);
    expect(await sendStandaloneSms(ledger, sms, t, channels, env)).toMatchObject({ status: 'blocked', record: { state: 'blocked', error_code: 'sms_delivery_blocked' } });
    expect((await submitSms(ledger, provider, outbound(t), t, channels, { env })).status).toBe('blocked');
    expect(send).not.toHaveBeenCalled();
    expect([...rows.values()].map(r => r.state)).toEqual(['blocked', 'blocked']);
    // Flag off or company outside the pilot: refused before anything is reserved.
    expect(await sendStandaloneSms(ledger, outbound(t), t, channels, {})).toEqual({ status: 'refused', reason: 'not_active' });
    expect(await sendStandaloneSms(ledger, outbound(thread(C)), thread(C), channels, env)).toEqual({ status: 'refused', reason: 'not_active' });
    expect(rows.size).toBe(2);
  });
});

describe('outbound idempotency, acceptance and uncertain deliveries', () => {
  it('the same outgoing message is submitted once, also when sent twice at the same time', async () => {
    const { ledger } = memoryLedger(), { provider, send } = accepting(), t = thread(A), sms = outbound(t);
    const [first, second] = await Promise.all([submitSms(ledger, provider, sms, t, channels, { env, deliveryEnabled: true }), submitSms(ledger, provider, sms, t, channels, { env, deliveryEnabled: true })]);
    expect([first.status, second.status].sort()).toEqual(['accepted', 'duplicate']);
    expect((await submitSms(ledger, provider, sms, t, channels, { env, deliveryEnabled: true })).status).toBe('duplicate');
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('provider acceptance is not delivery; a rejection is a failure', async () => {
    const { ledger } = memoryLedger(), t = thread(A);
    expect(await submitSms(ledger, accepting().provider, outbound(t), t, channels, { env, deliveryEnabled: true })).toMatchObject({ status: 'accepted', record: { state: 'accepted', provider_message_id: 'fake-1' } });
    const rejecting = fakeProvider(async () => ({ accepted: false, provider_message_id: null, error_code: 'invalid_number' }));
    expect(await submitSms(ledger, rejecting.provider, outbound(t), t, channels, { env, deliveryEnabled: true })).toMatchObject({ status: 'failed', record: { state: 'failed', error_code: 'invalid_number' } });
  });
  it('no answer, an unreadable answer or acceptance without an id is uncertain and never resubmitted', async () => {
    const t = thread(A);
    for (const answer of [async () => { throw new Error('timeout'); }, async () => ({ ok: true }), async () => ({ accepted: true, provider_message_id: null, error_code: null })]) {
      const { ledger } = memoryLedger(), { provider, send } = fakeProvider(answer), sms = outbound(t);
      expect(await submitSms(ledger, provider, sms, t, channels, { env, deliveryEnabled: true })).toMatchObject({ status: 'uncertain', record: { state: 'uncertain' } });
      expect((await submitSms(ledger, provider, sms, t, channels, { env, deliveryEnabled: true })).status).toBe('duplicate');
      expect(send).toHaveBeenCalledTimes(1);
    }
  });
});

describe('delivery-status callbacks: duplicates and out-of-order', () => {
  async function accepted() {
    const { ledger, rows } = memoryLedger(), t = thread(A);
    await submitSms(ledger, accepting().provider, outbound(t), t, channels, { env, deliveryEnabled: true });
    const cb = (status: string, extra: Record<string, unknown> = {}) => handleSmsStatusCallback(ledger, { provider: 'fake', provider_message_id: 'fake-1', status, occurred_at: '2026-12-04T10:00:00Z', ...extra });
    return { ledger, rows, cb, state: () => [...rows.values()][0]!.state };
  }
  it('confirmed delivery comes only from a delivery callback; duplicates change nothing', async () => {
    const s = await accepted();
    expect(s.state()).toBe('accepted');
    expect((await s.cb('sent')).outcome).toBe('applied');
    expect((await s.cb('delivered')).outcome).toBe('applied');
    expect((await s.cb('delivered')).outcome).toBe('duplicate');
    expect(s.state()).toBe('delivered');
  });
  it('an older callback arriving late never moves the message backwards, and a final state is never replaced', async () => {
    const s = await accepted();
    await s.cb('delivered');
    expect((await s.cb('sent')).outcome).toBe('stale');
    expect((await s.cb('accepted')).outcome).toBe('stale');
    expect((await s.cb('failed')).outcome).toBe('conflict');
    expect((await s.cb('undelivered')).outcome).toBe('conflict');
    expect(s.state()).toBe('delivered');
  });
  it('a failure is final; unknown, foreign-provider or malformed callbacks create and change nothing', async () => {
    const s = await accepted();
    expect((await s.cb('undelivered', { error_code: 'handset_off' })).outcome).toBe('applied');
    expect([...s.rows.values()][0]).toMatchObject({ state: 'failed', error_code: 'handset_off' });
    expect((await s.cb('delivered')).outcome).toBe('conflict');
    expect((await handleSmsStatusCallback(s.ledger, { provider: 'fake', provider_message_id: 'nope', status: 'delivered', occurred_at: '2026-12-04T10:00:00Z' })).outcome).toBe('unknown');
    expect((await handleSmsStatusCallback(s.ledger, { provider: 'other', provider_message_id: 'fake-1', status: 'delivered', occurred_at: '2026-12-04T10:00:00Z' })).outcome).toBe('unknown');
    expect((await s.cb('delivered', { company_id: B })).outcome).toBe('invalid');
    expect(s.rows.size).toBe(1);
  });
  it('a callback can resolve an uncertain delivery; a blocked or never-submitted message cannot become delivered', () => {
    const base = { state: 'uncertain' } as SmsRecord;
    expect(applySmsStatus(base, 'delivered')).toEqual({ outcome: 'applied', state: 'delivered' });
    expect(applySmsStatus({ ...base, state: 'blocked' }, 'delivered')).toEqual({ outcome: 'conflict', state: 'blocked' });
    expect(applySmsStatus({ ...base, state: 'reserved' }, 'accepted')).toEqual({ outcome: 'conflict', state: 'reserved' });
  });
});
