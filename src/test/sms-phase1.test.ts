// Standalone SMS phase 1 (src/lib/sms): flag and pilot allowlist, sender routing for three companies whose customers
// share a phone number, shared/unknown/unauthorized senders, Samtal isolation, message-bound idempotency, acceptance
// versus delivery, early/duplicate/out-of-order callbacks, reconciliation of uncertain outcomes, and that delivery
// cannot be switched on outside the isolated test runner. Synthetic data, an in-memory ledger, a fake provider.
import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { smsActiveFor, smsPilotCompanies, SMS_DELIVERY_ENABLED } from '@/lib/sms/flag';
import { inboundProviderKey, type OutboundSms, type SmsStatusCallback } from '@/lib/sms/contracts';
import { routeInboundSms, smsChannelEligible, smsSenderCheck, type SmsChannel } from '@/lib/sms/routing';
import { applySmsStatus, handleSmsStatusCallback, reconcileSms, sendStandaloneSms, submitSms, testDeliveryGate,
  type DeliveryGate, type SmsLedger, type SmsProvider, type SmsRecord, type SmsThread } from '@/lib/sms/delivery';

const A = '0000000a-0000-4000-8000-00000000000a', B = '0000000b-0000-4000-8000-00000000000b', C = '0000000c-0000-4000-8000-00000000000c';
const SENDER = { [A]: '+46701000001', [B]: '+46702000002', [C]: '+46703000003' } as Record<string, string>;
const CUSTOMER = '+46709999999'; // the same customer phone at all three companies
const channels: SmsChannel[] = [A, B, C].map(company_id => ({ company_id, sender: SENDER[company_id]!, active: true }));
const env = { SMS_STANDALONE: '1', SMS_PILOT_COMPANY_IDS: `${A}, ${B}` }; // C is not in the pilot
const gate = testDeliveryGate();
const inbound = (to: string, extra: Record<string, unknown> = {}) => ({ provider: 'fake', provider_message_id: randomUUID(), to, from: CUSTOMER, text: 'Hej, kan ni byta ett uttag?', received_at: '2026-12-07T09:00:00Z', ...extra });

function memoryLedger() {
  const rows = new Map<string, SmsRecord>(); const deferred: SmsStatusCallback[] = [];
  const ledger: SmsLedger = {
    async reserve(record) {
      const byKey = [...rows.values()].find(r => r.idempotency_key === record.idempotency_key);
      if (byKey && byKey.message_id !== record.message_id) return { conflict: 'key_reused' };
      const found = rows.get(record.message_id); if (found) return { created: false, record: { ...found } };
      rows.set(record.message_id, { ...record }); return { created: true, record: { ...record } };
    },
    async update(id, from, patch) { const row = rows.get(id); if (!row || row.state !== from) return null; const next = { ...row, ...patch }; rows.set(id, next); return { ...next }; },
    async byProviderMessage(provider, id) { return [...rows.values()].find(r => r.provider === provider && r.provider_message_id === id) ?? null; },
    async byMessage(id) { const r = rows.get(id); return r ? { ...r } : null; },
    async deferCallback(cb) { if (deferred.some(d => d.provider === cb.provider && d.provider_message_id === cb.provider_message_id && d.status === cb.status && d.occurred_at === cb.occurred_at)) return 'duplicate'; deferred.push(cb); return 'stored'; },
    async takeDeferred(provider, pmid, messageId) { const hit = deferred.filter(d => d.provider === provider && (d.provider_message_id === pmid || d.client_reference === messageId)); for (const h of hit) deferred.splice(deferred.indexOf(h), 1); return hit; },
    async unresolved() { return [...rows.values()].filter(r => r.state === 'submitted' || r.state === 'uncertain'); },
  };
  return { ledger, rows, deferred };
}
const thread = (company_id: string, extra: Partial<SmsThread> = {}): SmsThread => ({ id: randomUUID(), company_id, channel: 'sms', samtal: false, ...extra });
const outbound = (t: SmsThread, extra: Record<string, unknown> = {}) => ({ idempotency_key: randomUUID(), company_id: t.company_id, thread_id: t.id, message_id: randomUUID(), from: SENDER[t.company_id], to: CUSTOMER, text: 'Ca 1 200 kr.', ...extra });
function fakeProvider(answer: (sms: OutboundSms) => Promise<unknown>, lookup?: (id: string) => Promise<unknown>) {
  const send = vi.fn(answer); const provider: SmsProvider = { id: 'fake', send, ...(lookup ? { lookup } : {}) }; return { provider, send };
}
const accepting = () => { let n = 0; return fakeProvider(async () => ({ accepted: true, provider_message_id: `fake-${++n}`, error_code: null })); };
const submit = (l: SmsLedger, p: SmsProvider, raw: unknown, t: SmsThread, ch = channels, g: DeliveryGate | undefined = gate) => submitSms(l, p, raw, t, ch, { env, ...(g ? { gate: g } : {}) });
const callback = (status: string, extra: Record<string, unknown> = {}) => ({ provider: 'fake', provider_message_id: 'fake-1', status, occurred_at: '2026-12-07T10:00:00Z', ...extra });

describe('disabled SMS and the mandatory pilot allowlist', () => {
  it('nothing is active with the flag off, or with the flag on and no allowlist; delivery is off in code', () => {
    expect(SMS_DELIVERY_ENABLED).toBe(false);
    expect(smsActiveFor(A, {})).toBe(false);
    expect(smsActiveFor(A, { SMS_PILOT_COMPANY_IDS: A })).toBe(false);
    expect(smsActiveFor(A, { SMS_STANDALONE: '1' })).toBe(false);
    expect(smsActiveFor(A, env)).toBe(true);
    expect(smsActiveFor(C, env)).toBe(false);
    expect(smsPilotCompanies({ SMS_PILOT_COMPANY_IDS: `not-a-uuid,${A.toUpperCase()}` })).toEqual(new Set([A]));
  });
  it('incoming and outgoing SMS are refused with the flag off and for a company outside the pilot', async () => {
    expect(routeInboundSms(inbound(SENDER[A]!), channels, {})).toEqual({ accept: false, reason: 'disabled' });
    expect(routeInboundSms(inbound(SENDER[C]!), channels, env)).toEqual({ accept: false, reason: 'company_not_allowed' });
    const { ledger, rows } = memoryLedger(), { provider, send } = accepting(), tc = thread(C), ta = thread(A);
    expect(await submit(ledger, provider, outbound(tc), tc)).toEqual({ status: 'refused', reason: 'not_active' });
    expect(await submitSms(ledger, provider, outbound(ta), ta, channels, { env: {}, gate })).toEqual({ status: 'refused', reason: 'not_active' });
    expect(send).not.toHaveBeenCalled(); expect(rows.size).toBe(0);
  });
});

describe('three companies and the same customer number', () => {
  it('each incoming SMS goes to the company whose sender number it was sent to; the customer number decides nothing', () => {
    expect(routeInboundSms(inbound(SENDER[A]!), channels, env)).toMatchObject({ accept: true, companyId: A });
    expect(routeInboundSms(inbound(SENDER[B]!), channels, env)).toMatchObject({ accept: true, companyId: B });
  });
  it('a shared sender is refused in both directions, also when the other company\'s row is inactive', async () => {
    const shared = [...channels, { company_id: B, sender: SENDER[A]!, active: false }];
    expect(routeInboundSms(inbound(SENDER[A]!), shared, env)).toEqual({ accept: false, reason: 'shared_sender' });
    expect(smsSenderCheck(A, shared)).toEqual({ reason: 'shared_sender' });
    expect(smsChannelEligible(A, shared, env)).toBe(false);
    const { ledger } = memoryLedger(), { provider, send } = accepting(), t = thread(A);
    expect(await submit(ledger, provider, outbound(t), t, shared)).toEqual({ status: 'refused', reason: 'shared_sender' });
    expect(send).not.toHaveBeenCalled();
  });
  it('unknown, inactive or forged senders and payloads naming a company are refused', () => {
    expect(routeInboundSms(inbound('+46700000000'), channels, env)).toEqual({ accept: false, reason: 'unknown_sender' });
    expect(routeInboundSms(inbound(SENDER[A]!), channels.map(c => ({ ...c, active: c.company_id !== A })), env)).toEqual({ accept: false, reason: 'unknown_sender' });
    expect(routeInboundSms(inbound(SENDER[A]!, { company_id: B }), channels, env)).toEqual({ accept: false, reason: 'invalid' });
    expect(routeInboundSms(inbound('0701000001'), channels, env)).toEqual({ accept: false, reason: 'invalid' });
  });
  it('cross-company delivery attempts are refused: another company\'s sender or thread, none or several own senders', async () => {
    const { ledger } = memoryLedger(), { provider, send } = accepting(), t = thread(A), other = thread(B);
    expect(await submit(ledger, provider, outbound(t, { from: SENDER[B] }), t)).toEqual({ status: 'refused', reason: 'wrong_sender' });
    expect(await submit(ledger, provider, outbound(t, { thread_id: other.id }), other)).toEqual({ status: 'refused', reason: 'wrong_thread' });
    expect(await submit(ledger, provider, outbound(t, { company_id: B, from: SENDER[B] }), t)).toEqual({ status: 'refused', reason: 'wrong_thread' });
    expect(await submit(ledger, provider, outbound(t), t, channels.filter(c => c.company_id !== A))).toEqual({ status: 'refused', reason: 'no_sender' });
    expect(await submit(ledger, provider, outbound(t), t, [...channels, { company_id: A, sender: '+46701000099', active: true }])).toEqual({ status: 'refused', reason: 'several_senders' });
    expect(send).not.toHaveBeenCalled();
  });
  it('two pilot companies sending to the same customer each send from their own number', async () => {
    const { ledger } = memoryLedger(), { provider, send } = accepting();
    for (const company of [A, B]) { const t = thread(company); expect((await submit(ledger, provider, outbound(t), t)).status).toBe('accepted'); }
    expect(send.mock.calls.map(([sms]) => [sms.from, sms.to])).toEqual([[SENDER[A], CUSTOMER], [SENDER[B], CUSTOMER]]);
  });
  it('a duplicate incoming SMS keeps its provider-namespaced key; another provider\'s equal id does not collide', () => {
    const m = inbound(SENDER[A]!);
    expect(inboundProviderKey(m)).toBe(inboundProviderKey({ ...m }));
    expect(inboundProviderKey(m)).not.toBe(inboundProviderKey({ ...m, provider: 'other' }));
  });
});

describe('Samtal isolation and blocked delivery', () => {
  it('existing Samtal SMS drafts, threads confirmed from Samtal and WhatsApp threads are never sent as standalone SMS', async () => {
    const { ledger, rows } = memoryLedger(), { provider, send } = accepting();
    for (const t of [thread(A, { channel: 'samtal' }), thread(A, { samtal: true }), thread(A, { channel: 'wa' })])
      expect(await submit(ledger, provider, outbound(t), t)).toEqual({ status: 'refused', reason: 'not_standalone_sms' });
    expect(send).not.toHaveBeenCalled(); expect(rows.size).toBe(0);
  });
  it('without the test gate every SMS is reserved and blocked and no provider is called', async () => {
    const { ledger, rows } = memoryLedger(), { provider, send } = accepting(), t = thread(A);
    expect(await sendStandaloneSms(ledger, outbound(t), t, channels, env)).toMatchObject({ status: 'blocked', record: { state: 'blocked', error_code: 'sms_delivery_blocked' } });
    expect((await submitSms(ledger, provider, outbound(t), t, channels, { env })).status).toBe('blocked');
    // A forged gate object is not the private gate.
    expect((await submitSms(ledger, provider, outbound(t), t, channels, { env, gate: {} as DeliveryGate })).status).toBe('blocked');
    expect(send).not.toHaveBeenCalled();
    expect([...rows.values()].map(r => r.state)).toEqual(['blocked', 'blocked', 'blocked']);
  });
  it('the test gate cannot be created outside the isolated test runner (production delivery cannot be switched on)', () => {
    for (const e of [{}, { ESTIM_TEST_MODE: 'local' }, { ESTIM_TEST_MODE: 'local', ESTIM_TEST_NET_ISOLATED: '1' }, { VITEST: 'true', ESTIM_TEST_NET_ISOLATED: '1' }])
      expect(() => testDeliveryGate(e)).toThrow('sms_test_gate_outside_isolated_tests');
  });
});

describe('message-bound idempotency, acceptance and uncertain outcomes', () => {
  it('the same message is submitted once, even with different idempotency keys and when sent concurrently', async () => {
    const { ledger } = memoryLedger(), { provider, send } = accepting(), t = thread(A), sms = outbound(t);
    const [first, second] = await Promise.all([submit(ledger, provider, sms, t), submit(ledger, provider, { ...sms, idempotency_key: randomUUID() }, t)]);
    expect([first.status, second.status].sort()).toEqual(['accepted', 'duplicate']);
    expect((await submit(ledger, provider, { ...sms, idempotency_key: randomUUID() }, t)).status).toBe('duplicate');
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('one idempotency key can never be reused for another message', async () => {
    const { ledger } = memoryLedger(), { provider, send } = accepting(), t = thread(A), sms = outbound(t);
    await submit(ledger, provider, sms, t);
    expect(await submit(ledger, provider, outbound(t, { idempotency_key: sms.idempotency_key }), t)).toEqual({ status: 'refused', reason: 'key_reused' });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('acceptance is not delivery; a rejection is a failure; no answer or an unreadable answer is uncertain and never resubmitted', async () => {
    const t = thread(A);
    const ok = memoryLedger();
    expect(await submit(ok.ledger, accepting().provider, outbound(t), t)).toMatchObject({ status: 'accepted', record: { state: 'accepted', provider_message_id: 'fake-1' } });
    const rejecting = fakeProvider(async () => ({ accepted: false, provider_message_id: null, error_code: 'invalid_number' }));
    expect(await submit(ok.ledger, rejecting.provider, outbound(t), t)).toMatchObject({ status: 'failed', record: { state: 'failed', error_code: 'invalid_number' } });
    for (const answer of [async () => { throw new Error('timeout'); }, async () => ({ ok: true }), async () => ({ accepted: true, provider_message_id: null, error_code: null })]) {
      const { ledger } = memoryLedger(), { provider, send } = fakeProvider(answer), sms = outbound(t);
      expect(await submit(ledger, provider, sms, t)).toMatchObject({ status: 'uncertain', record: { state: 'uncertain' } });
      expect((await submit(ledger, provider, { ...sms, idempotency_key: randomUUID() }, t)).status).toBe('duplicate');
      expect(send).toHaveBeenCalledTimes(1);
    }
  });
});

describe('delivery callbacks: authenticated, early, duplicate and out of order', () => {
  async function accepted() {
    const { ledger, rows, deferred } = memoryLedger(), t = thread(A);
    await submit(ledger, accepting().provider, outbound(t), t);
    const cb = (status: string, extra: Record<string, unknown> = {}) => handleSmsStatusCallback(ledger, callback(status, extra), { authenticated: true });
    return { ledger, rows, deferred, cb, record: () => [...rows.values()][0]! };
  }
  it('an unauthenticated callback changes and stores nothing', async () => {
    const s = await accepted();
    expect((await handleSmsStatusCallback(s.ledger, callback('delivered'), { authenticated: false })).outcome).toBe('unauthenticated');
    expect(s.record().state).toBe('accepted'); expect(s.deferred).toHaveLength(0);
  });
  it('delivery is confirmed only by a delivery callback; duplicates change nothing', async () => {
    const s = await accepted();
    expect((await s.cb('sent')).outcome).toBe('applied');
    expect((await s.cb('delivered')).outcome).toBe('applied');
    expect((await s.cb('delivered')).outcome).toBe('duplicate');
    expect(s.record().state).toBe('delivered');
  });
  it('an older callback arriving late never moves the message backwards, and a final state is never replaced', async () => {
    const s = await accepted();
    await s.cb('delivered');
    expect((await s.cb('sent')).outcome).toBe('stale');
    expect((await s.cb('failed')).outcome).toBe('conflict');
    expect((await s.cb('undelivered')).outcome).toBe('conflict');
    expect(s.record().state).toBe('delivered');
  });
  it('a callback that arrives before the submission\'s own answer is kept and applied once the provider accepts', async () => {
    const { ledger, rows, deferred } = memoryLedger(), t = thread(A), sms = outbound(t);
    const { provider } = fakeProvider(async () => {
      // The provider delivers and calls back before its submit answer reaches us.
      expect((await handleSmsStatusCallback(ledger, callback('delivered', { client_reference: sms.message_id }), { authenticated: true })).outcome).toBe('deferred');
      expect((await handleSmsStatusCallback(ledger, callback('delivered', { client_reference: sms.message_id }), { authenticated: true })).outcome).toBe('duplicate');
      return { accepted: true, provider_message_id: 'fake-1', error_code: null };
    });
    expect(await submit(ledger, provider, sms, t)).toMatchObject({ status: 'accepted', record: { state: 'delivered', provider_message_id: 'fake-1' } });
    expect(rows.get(sms.message_id)?.state).toBe('delivered'); expect(deferred).toHaveLength(0);
  });
  it('a callback for an unknown message is only deferred and never creates a record; foreign providers never match', async () => {
    const s = await accepted();
    expect((await handleSmsStatusCallback(s.ledger, callback('delivered', { provider_message_id: 'nope' }), { authenticated: true })).outcome).toBe('deferred');
    expect((await handleSmsStatusCallback(s.ledger, callback('delivered', { provider: 'other' }), { authenticated: true })).outcome).toBe('deferred');
    expect((await s.cb('delivered', { company_id: B })).outcome).toBe('invalid');
    expect(s.rows.size).toBe(1); expect(s.record().state).toBe('accepted');
  });
  it('a never-submitted or blocked message can never become accepted, sent or delivered', () => {
    for (const state of ['reserved', 'blocked'] as const) for (const status of ['accepted', 'sent', 'delivered'] as const)
      expect(applySmsStatus({ state }, status)).toEqual({ outcome: 'conflict', state });
  });
});

describe('durable reconciliation of uncertain outcomes', () => {
  it('a stale submission becomes uncertain; the provider lookup resolves it without ever resubmitting', async () => {
    const t = thread(A);
    const found = memoryLedger(), sms = outbound(t);
    const lookupFound = fakeProvider(async () => { throw new Error('timeout'); }, async () => ({ found: true, provider_message_id: 'fake-9', status: 'delivered' }));
    await submit(found.ledger, lookupFound.provider, sms, t);
    expect(await reconcileSms(found.ledger, lookupFound.provider)).toMatchObject({ resolved: 1 });
    expect(found.rows.get(sms.message_id)).toMatchObject({ state: 'delivered', provider_message_id: 'fake-9' });
    expect(lookupFound.send).toHaveBeenCalledTimes(1);

    const missing = memoryLedger(), sms2 = outbound(t);
    const lookupMissing = fakeProvider(async () => { throw new Error('timeout'); }, async () => ({ found: false, provider_message_id: null, status: null }));
    await submit(missing.ledger, lookupMissing.provider, sms2, t);
    expect(await reconcileSms(missing.ledger, lookupMissing.provider)).toMatchObject({ notReceived: 1 });
    expect(missing.rows.get(sms2.message_id)).toMatchObject({ state: 'failed', error_code: 'provider_not_received' });
    expect(lookupMissing.send).toHaveBeenCalledTimes(1);
  });
  it('without a usable lookup the outcome stays uncertain; a crashed submission is made uncertain only after it is stale', async () => {
    const t = thread(A), { ledger, rows } = memoryLedger(), sms = outbound(t);
    const p = fakeProvider(async () => { throw new Error('timeout'); }, async () => { throw new Error('down'); });
    await submit(ledger, p.provider, sms, t);
    expect(await reconcileSms(ledger, p.provider)).toMatchObject({ stillUncertain: 1, resolved: 0 });
    expect(rows.get(sms.message_id)?.state).toBe('uncertain');
    const crashed = outbound(t);
    rows.set(crashed.message_id, { ...(crashed as SmsRecord), from: SENDER[A]!, provider: 'fake', state: 'submitted', provider_message_id: null, error_code: null, submitted_at: new Date().toISOString(), last_status_at: null });
    expect((await reconcileSms(ledger, p.provider)).madeUncertain).toBe(0);
    expect((await reconcileSms(ledger, p.provider, { nowMs: Date.now() + 11 * 60_000 })).madeUncertain).toBe(1);
    expect(rows.get(crashed.message_id)?.state).toBe('uncertain');
    expect(p.send).toHaveBeenCalledTimes(1);
  });
});
