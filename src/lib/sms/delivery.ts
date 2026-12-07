// Outbound standalone SMS (phase 1): guards, message-bound idempotency, provider acceptance versus confirmed delivery,
// uncertain deliveries, their reconciliation, and delivery-status callbacks. Provider-independent; the ledger is an
// interface so persistence (proposal: docs/sms/sms-phase1.sql) and the tests share the same rules.
//
// States: reserved -> submitted -> accepted -> sent -> delivered, or failed. blocked: delivery is off, nothing was
// sent. uncertain: we cannot know whether the provider took it (no answer, crash, unreadable answer). An uncertain
// message is never resubmitted; only an authenticated callback, the provider's own lookup or a person resolves it.
// Only the provider marks a message accepted (with its id), sent or delivered; estim never assumes it.
import { SMS_DELIVERY_ENABLED, smsActiveFor, type SmsEnv } from './flag';
import { outboundSmsSchema, providerLookupResultSchema, providerSendResultSchema, smsStatusCallbackSchema, type OutboundSms, type SmsStatusCallback } from './contracts';
import { smsSenderCheck, type SmsChannel } from './routing';

export type SmsState = 'reserved' | 'blocked' | 'submitted' | 'uncertain' | 'accepted' | 'sent' | 'delivered' | 'failed';
export type SmsRecord = OutboundSms & {
  provider: string; state: SmsState; provider_message_id: string | null; error_code: string | null;
  submitted_at: string | null; last_status_at: string | null;
};
export type ReserveResult = { created: boolean; record: SmsRecord } | { conflict: 'key_reused' };
export interface SmsLedger {
  // Atomic and bound to the message: one record per message_id, whatever idempotency key a caller supplies, and one
  // idempotency key can never be reused for another message.
  reserve(record: SmsRecord): Promise<ReserveResult>;
  // Compare-and-set on the current state, so two workers can never both move the same record.
  update(messageId: string, from: SmsState, patch: Partial<SmsRecord>): Promise<SmsRecord | null>;
  byProviderMessage(provider: string, providerMessageId: string): Promise<SmsRecord | null>;
  byMessage(messageId: string): Promise<SmsRecord | null>;
  // Callbacks that arrive before their message can be matched are kept, deduplicated, and applied later.
  deferCallback(cb: SmsStatusCallback): Promise<'stored' | 'duplicate'>;
  takeDeferred(provider: string, providerMessageId: string, messageId: string): Promise<SmsStatusCallback[]>;
  unresolved(): Promise<SmsRecord[]>;
}
export interface SmsProvider {
  readonly id: string;
  send(sms: OutboundSms): Promise<unknown>;
  // Optional: the provider's status lookup by our message_id (client reference). Never used to send.
  lookup?(messageId: string): Promise<unknown>;
}
// The thread as the server reads it. samtal is true for any thread confirmed to come from Samtal (the existing send
// guard decides it); a Samtal SMS draft is never a standalone SMS.
export type SmsThread = { id: string; company_id: string; channel: string; samtal: boolean };

// Delivery can be reached only when the code constant is on (it is not in phase 1), or with a gate that only the
// isolated test runner can create: the symbol is private and the environment check fails in production.
const TEST_GATE = Symbol('sms-test-delivery');
export type DeliveryGate = { readonly [TEST_GATE]: true };
const insideIsolatedTests = (env: SmsEnv) => env['ESTIM_TEST_MODE'] === 'local' && env['ESTIM_TEST_NET_ISOLATED'] === '1' && env['VITEST'] === 'true';
export function testDeliveryGate(env: SmsEnv = process.env): DeliveryGate {
  if (!insideIsolatedTests(env)) throw new Error('sms_test_gate_outside_isolated_tests');
  return { [TEST_GATE]: true };
}
const deliveryAllowed = (gate?: DeliveryGate) => SMS_DELIVERY_ENABLED || (gate?.[TEST_GATE] === true && insideIsolatedTests(process.env));

export type SendRefusal = 'not_active' | 'invalid' | 'wrong_thread' | 'not_standalone_sms' | 'no_sender' | 'several_senders' | 'shared_sender' | 'wrong_sender' | 'key_reused';
export type SendOutcome =
  | { status: 'refused'; reason: SendRefusal }
  | { status: 'duplicate' | 'blocked' | 'uncertain' | 'accepted' | 'failed'; record: SmsRecord };

function guard(raw: unknown, thread: SmsThread, channels: readonly SmsChannel[], env?: SmsEnv): { sms: OutboundSms } | { reason: SendRefusal } {
  const parsed = outboundSmsSchema.safeParse(raw);
  if (!parsed.success) return { reason: 'invalid' };
  const sms = parsed.data;
  if (!smsActiveFor(sms.company_id, env)) return { reason: 'not_active' };
  if (thread.id !== sms.thread_id || thread.company_id !== sms.company_id) return { reason: 'wrong_thread' };
  if (thread.channel !== 'sms' || thread.samtal) return { reason: 'not_standalone_sms' };
  const sender = smsSenderCheck(sms.company_id, channels);
  if ('reason' in sender) return { reason: sender.reason };
  if (sms.from !== sender.sender) return { reason: 'wrong_sender' };
  return { sms };
}

const now = () => new Date().toISOString();
const done = async (ledger: SmsLedger, id: string, from: SmsState, patch: Partial<SmsRecord>) => (await ledger.update(id, from, patch)) ?? (await ledger.byMessage(id))!;

// Submits one SMS. Without the gate (production, phase 1) every SMS is reserved and marked blocked and the provider is
// never called. With the test gate, a fake provider proves the rules.
export async function submitSms(ledger: SmsLedger, provider: SmsProvider, raw: unknown, thread: SmsThread, channels: readonly SmsChannel[],
  opts: { env?: SmsEnv; gate?: DeliveryGate } = {}): Promise<SendOutcome> {
  const checked = guard(raw, thread, channels, opts.env);
  if ('reason' in checked) return { status: 'refused', reason: checked.reason };
  const { sms } = checked, id = sms.message_id;
  const reserved = await ledger.reserve({ ...sms, provider: provider.id, state: 'reserved', provider_message_id: null, error_code: null, submitted_at: null, last_status_at: null });
  if ('conflict' in reserved) return { status: 'refused', reason: reserved.conflict };
  // The same message never reaches the provider twice, whichever idempotency key is supplied the second time.
  if (!reserved.created) return { status: 'duplicate', record: reserved.record };
  if (!deliveryAllowed(opts.gate)) return { status: 'blocked', record: await done(ledger, id, 'reserved', { state: 'blocked', error_code: 'sms_delivery_blocked' }) };
  // Durable before the network call: a crash after this point leaves "submitted", which reconciliation makes uncertain.
  if (!(await ledger.update(id, 'reserved', { state: 'submitted', submitted_at: now() }))) return { status: 'duplicate', record: (await ledger.byMessage(id))! };
  let answer: unknown;
  try { answer = await provider.send(sms); }
  catch { return { status: 'uncertain', record: await done(ledger, id, 'submitted', { state: 'uncertain', error_code: 'provider_no_answer' }) }; }
  const result = providerSendResultSchema.safeParse(answer);
  if (!result.success || (result.data.accepted && !result.data.provider_message_id)) {
    return { status: 'uncertain', record: await done(ledger, id, 'submitted', { state: 'uncertain', error_code: 'provider_unreadable_answer' }) };
  }
  if (!result.data.accepted) return { status: 'failed', record: await done(ledger, id, 'submitted', { state: 'failed', error_code: result.data.error_code ?? 'provider_rejected' }) };
  // Accepted by the provider is not delivered: the record waits for a delivery callback. An early callback (or one a
  // racing callback already applied) is respected: done() re-reads instead of overwriting.
  const accepted = await done(ledger, id, 'submitted', { state: 'accepted', provider_message_id: result.data.provider_message_id });
  return { status: 'accepted', record: await applyDeferred(ledger, accepted) };
}

// Phase-1 entry point for standalone SMS: the same guards and reservation, with delivery always blocked.
export function sendStandaloneSms(ledger: SmsLedger, raw: unknown, thread: SmsThread, channels: readonly SmsChannel[], env?: SmsEnv) {
  const noProvider: SmsProvider = { id: 'none', send: async () => { throw new Error('sms_delivery_blocked'); } };
  return submitSms(ledger, noProvider, raw, thread, channels, env ? { env } : {});
}

// Status ordering: duplicates and older callbacks never move a record backwards, a final state is never replaced by a
// different final state, and a message that was never submitted cannot become accepted, sent or delivered.
const RANK: Record<SmsState, number> = { reserved: 0, blocked: 0, submitted: 1, uncertain: 1, accepted: 2, sent: 3, delivered: 4, failed: 4 };
const FINAL: ReadonlySet<SmsState> = new Set(['delivered', 'failed']);
export type StatusOutcome = 'applied' | 'duplicate' | 'stale' | 'conflict' | 'deferred' | 'unauthenticated' | 'invalid';
type CallbackStatus = 'accepted' | 'sent' | 'delivered' | 'failed';

export function applySmsStatus(record: Pick<SmsRecord, 'state'>, status: CallbackStatus): { outcome: StatusOutcome; state: SmsState } {
  const current = record.state;
  if (current === 'reserved' || current === 'blocked') return { outcome: 'conflict', state: current };
  if (current === status) return { outcome: 'duplicate', state: current };
  if (FINAL.has(current)) return { outcome: FINAL.has(status) ? 'conflict' : 'stale', state: current };
  if (RANK[status] <= RANK[current]) return { outcome: 'stale', state: current };
  return { outcome: 'applied', state: status };
}

async function applyOne(ledger: SmsLedger, record: SmsRecord, cb: SmsStatusCallback): Promise<{ outcome: StatusOutcome; record: SmsRecord }> {
  for (let attempt = 0, current = record; attempt < 3; attempt++) {
    const next = applySmsStatus(current, cb.status === 'undelivered' ? 'failed' : cb.status);
    if (next.outcome !== 'applied') return { outcome: next.outcome, record: current };
    const updated = await ledger.update(current.message_id, current.state, { state: next.state, last_status_at: cb.occurred_at,
      provider_message_id: current.provider_message_id ?? cb.provider_message_id,
      ...(next.state === 'failed' ? { error_code: cb.error_code ?? 'provider_failed' } : {}) });
    if (updated) return { outcome: 'applied', record: updated };
    // Lost a race with another callback: re-read and decide again, never overwrite blindly.
    current = (await ledger.byMessage(current.message_id)) ?? current;
  }
  return { outcome: 'conflict', record };
}

async function applyDeferred(ledger: SmsLedger, record: SmsRecord): Promise<SmsRecord> {
  if (!record.provider_message_id) return record;
  const pending = (await ledger.takeDeferred(record.provider, record.provider_message_id, record.message_id)).sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
  let current = record;
  for (const cb of pending) current = (await applyOne(ledger, current, cb)).record;
  return current;
}

// authenticated must be asserted by the integration from the provider's verified request (signature or secret, still to
// be specified by the provider); an unauthenticated callback changes nothing and is not stored.
export async function handleSmsStatusCallback(ledger: SmsLedger, raw: unknown, opts: { authenticated: boolean }): Promise<{ outcome: StatusOutcome; record?: SmsRecord }> {
  if (opts.authenticated !== true) return { outcome: 'unauthenticated' };
  const parsed = smsStatusCallbackSchema.safeParse(raw);
  if (!parsed.success) return { outcome: 'invalid' };
  const cb = parsed.data;
  let record = await ledger.byProviderMessage(cb.provider, cb.provider_message_id);
  if (!record && cb.client_reference) {
    const byRef = await ledger.byMessage(cb.client_reference);
    // The reference must be ours, from the same provider, and not already bound to another provider id.
    if (byRef && byRef.provider === cb.provider && (byRef.provider_message_id === null || byRef.provider_message_id === cb.provider_message_id)) record = byRef;
  }
  // Early: the message has no provider id yet (still submitting). Keep the callback; it never creates a record.
  if (!record || (record.state === 'submitted' && !record.provider_message_id)) {
    return { outcome: (await ledger.deferCallback(cb)) === 'stored' ? 'deferred' : 'duplicate' };
  }
  return applyOne(ledger, record, cb);
}

// Durable reconciliation, run by a scheduled worker: a submission older than staleMs without an answer becomes
// uncertain; an uncertain one is resolved only by the provider's own lookup. Nothing is ever resubmitted here.
export async function reconcileSms(ledger: SmsLedger, provider: SmsProvider, opts: { nowMs?: number; staleMs?: number } = {}) {
  const at = opts.nowMs ?? Date.now(), stale = opts.staleMs ?? 10 * 60_000;
  const summary = { madeUncertain: 0, resolved: 0, notReceived: 0, stillUncertain: 0 };
  for (const r of await ledger.unresolved()) {
    if (r.provider !== provider.id) continue;
    let record: SmsRecord = r;
    if (record.state === 'submitted') {
      if (!record.submitted_at || at - Date.parse(record.submitted_at) < stale) continue;
      record = await done(ledger, record.message_id, 'submitted', { state: 'uncertain', error_code: 'provider_no_answer' });
      if (record.state === 'uncertain') summary.madeUncertain++;
    }
    if (record.state !== 'uncertain') continue;
    let found: ReturnType<typeof providerLookupResultSchema.safeParse> | null = null;
    try { found = provider.lookup ? providerLookupResultSchema.safeParse(await provider.lookup(record.message_id)) : null; } catch { found = null; }
    if (!found?.success || (found.data.found && !found.data.provider_message_id)) { summary.stillUncertain++; continue; }
    if (!found.data.found) {
      // The provider confirms it never received the message: failed, so a person may send it again as a new message.
      await done(ledger, record.message_id, 'uncertain', { state: 'failed', error_code: 'provider_not_received' });
      summary.notReceived++;
      continue;
    }
    let current = await done(ledger, record.message_id, 'uncertain', { state: 'accepted', provider_message_id: found.data.provider_message_id, error_code: null });
    if (found.data.status && found.data.status !== 'accepted') {
      current = (await applyOne(ledger, current, { provider: provider.id, provider_message_id: found.data.provider_message_id!, status: found.data.status, occurred_at: new Date(at).toISOString() })).record;
    }
    await applyDeferred(ledger, current);
    summary.resolved++;
  }
  return summary;
}
