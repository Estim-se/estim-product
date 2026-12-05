// Outbound standalone SMS (phase 1): guards, idempotent reservation, provider acceptance versus confirmed delivery,
// uncertain deliveries and delivery-status callbacks. Provider-independent; the ledger is an interface so the
// persistence (a new table, proposed separately) and the tests share the same rules.
//
// States: reserved -> submitted -> accepted -> sent -> delivered, or failed. blocked: delivery is off, nothing was
// sent. uncertain: we cannot know whether the provider took it (timeout, crash, unreadable answer); it is never
// resubmitted automatically, only a later callback or a person resolves it.
import { SMS_DELIVERY_ENABLED, smsActiveFor, type SmsEnv } from './flag';
import { outboundSmsSchema, providerSendResultSchema, smsStatusCallbackSchema, type OutboundSms } from './contracts';
import { smsSenderFor, type SmsChannel } from './routing';

export type SmsState = 'reserved' | 'blocked' | 'submitted' | 'uncertain' | 'accepted' | 'sent' | 'delivered' | 'failed';
export type SmsRecord = OutboundSms & {
  provider: string; state: SmsState; provider_message_id: string | null; error_code: string | null; last_status_at: string | null;
};
export interface SmsLedger {
  // Atomic on idempotency_key: returns the existing record instead of creating a second one.
  reserve(record: SmsRecord): Promise<{ record: SmsRecord; created: boolean }>;
  // Compare-and-set on the current state, so two workers can never both move the same record.
  update(key: string, from: SmsState, patch: Partial<SmsRecord>): Promise<SmsRecord | null>;
  byProviderMessage(provider: string, providerMessageId: string): Promise<SmsRecord | null>;
}
export interface SmsProvider { readonly id: string; send(sms: OutboundSms): Promise<unknown> }
// The thread as the server reads it. samtal is true for any thread confirmed to come from Samtal (the existing
// send guard decides it); a Samtal SMS draft is never a standalone SMS.
export type SmsThread = { id: string; company_id: string; channel: string; samtal: boolean };

export type SendRefusal = 'not_active' | 'invalid' | 'wrong_thread' | 'not_standalone_sms' | 'no_sender' | 'wrong_sender';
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
  const sender = smsSenderFor(sms.company_id, channels);
  if (!sender) return { reason: 'no_sender' };
  if (sms.from !== sender) return { reason: 'wrong_sender' };
  return { sms };
}

// Submits one SMS through a provider. deliveryEnabled defaults to the phase-1 constant (false): every outgoing SMS is
// reserved and marked blocked, and the provider is never called. Tests pass true with a fake provider to prove the rules.
export async function submitSms(ledger: SmsLedger, provider: SmsProvider, raw: unknown, thread: SmsThread, channels: readonly SmsChannel[],
  opts: { env?: SmsEnv; deliveryEnabled?: boolean } = {}): Promise<SendOutcome> {
  const checked = guard(raw, thread, channels, opts.env);
  if ('reason' in checked) return { status: 'refused', reason: checked.reason };
  const { sms } = checked;
  const reserved = await ledger.reserve({ ...sms, provider: provider.id, state: 'reserved', provider_message_id: null, error_code: null, last_status_at: null });
  // The same idempotency key never reaches the provider twice, whatever happened the first time.
  if (!reserved.created) return { status: 'duplicate', record: reserved.record };
  const key = sms.idempotency_key;
  if (!(opts.deliveryEnabled ?? SMS_DELIVERY_ENABLED)) {
    return { status: 'blocked', record: (await ledger.update(key, 'reserved', { state: 'blocked', error_code: 'sms_delivery_blocked' }))! };
  }
  // Durable before the network call: a crash after this point leaves "submitted", which is treated as uncertain.
  const submitted = await ledger.update(key, 'reserved', { state: 'submitted' });
  if (!submitted) return { status: 'duplicate', record: reserved.record };
  let answer: unknown;
  try { answer = await provider.send(sms); }
  catch { return { status: 'uncertain', record: (await ledger.update(key, 'submitted', { state: 'uncertain', error_code: 'provider_no_answer' }))! }; }
  const result = providerSendResultSchema.safeParse(answer);
  if (!result.success || (result.data.accepted && !result.data.provider_message_id)) {
    return { status: 'uncertain', record: (await ledger.update(key, 'submitted', { state: 'uncertain', error_code: 'provider_unreadable_answer' }))! };
  }
  if (!result.data.accepted) {
    return { status: 'failed', record: (await ledger.update(key, 'submitted', { state: 'failed', error_code: result.data.error_code ?? 'provider_rejected' }))! };
  }
  // Accepted by the provider is not delivered: the record waits for a delivery callback.
  return { status: 'accepted', record: (await ledger.update(key, 'submitted', { state: 'accepted', provider_message_id: result.data.provider_message_id }))! };
}

// Phase-1 entry point for standalone SMS: the same guards and reservation, with delivery always blocked.
export function sendStandaloneSms(ledger: SmsLedger, raw: unknown, thread: SmsThread, channels: readonly SmsChannel[], env?: SmsEnv) {
  const noProvider: SmsProvider = { id: 'none', send: async () => { throw new Error('sms_delivery_blocked'); } };
  return submitSms(ledger, noProvider, raw, thread, channels, { ...(env ? { env } : {}), deliveryEnabled: false });
}

// Delivery-status callbacks: duplicates and out-of-order callbacks never move a record backwards, a final state is
// never changed by a later different final state, and a message that was never submitted cannot be "delivered".
const RANK: Record<SmsState, number> = { reserved: 0, blocked: 0, submitted: 1, uncertain: 1, accepted: 2, sent: 3, delivered: 4, failed: 4 };
const FINAL: ReadonlySet<SmsState> = new Set(['delivered', 'failed']);
export type StatusOutcome = 'applied' | 'duplicate' | 'stale' | 'conflict' | 'unknown' | 'invalid';

export function applySmsStatus(record: SmsRecord, status: 'accepted' | 'sent' | 'delivered' | 'failed'): { outcome: StatusOutcome; state: SmsState } {
  const current = record.state;
  if (current === 'reserved' || current === 'blocked') return { outcome: 'conflict', state: current };
  if (current === status) return { outcome: 'duplicate', state: current };
  if (FINAL.has(current)) return { outcome: FINAL.has(status) ? 'conflict' : 'stale', state: current };
  if (RANK[status] <= RANK[current]) return { outcome: 'stale', state: current };
  return { outcome: 'applied', state: status };
}

export async function handleSmsStatusCallback(ledger: SmsLedger, raw: unknown, attempt = 0): Promise<{ outcome: StatusOutcome; record?: SmsRecord }> {
  const parsed = smsStatusCallbackSchema.safeParse(raw);
  if (!parsed.success) return { outcome: 'invalid' };
  const cb = parsed.data;
  // Only messages we submitted are updated; a callback for an unknown id never creates anything.
  const record = await ledger.byProviderMessage(cb.provider, cb.provider_message_id);
  if (!record) return { outcome: 'unknown' };
  const next = applySmsStatus(record, cb.status === 'undelivered' ? 'failed' : cb.status);
  if (next.outcome !== 'applied') return { outcome: next.outcome, record };
  const updated = await ledger.update(record.idempotency_key, record.state, { state: next.state, last_status_at: cb.occurred_at,
    ...(next.state === 'failed' ? { error_code: cb.error_code ?? 'provider_failed' } : {}) });
  // Lost a race with another callback: re-read and decide again, never overwrite blindly.
  if (!updated) return attempt < 2 ? handleSmsStatusCallback(ledger, raw, attempt + 1) : { outcome: 'conflict', record };
  return { outcome: 'applied', record: updated };
}
