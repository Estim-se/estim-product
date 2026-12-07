// Provider-independent SMS contracts (phase 1). A provider adapter, added once its API documentation is known, maps
// its own payloads to and from these shapes; nothing here names a provider. Strict schemas: unknown fields (a
// company_id, a different sender, provider-specific flags) are refused instead of silently trusted.
import { z } from 'zod';

const e164 = z.string().regex(/^\+[1-9]\d{6,14}$/);
const providerName = z.string().regex(/^[a-z0-9_]{1,40}$/);
const providerMessageId = z.string().trim().min(1).max(200);
const errorCode = z.string().regex(/^[A-Za-z0-9_.-]{1,60}$/);

// An incoming SMS: `to` is the company's own sender number, which alone decides the company; `from` is the customer.
export const inboundSmsSchema = z.object({
  provider: providerName,
  provider_message_id: providerMessageId,
  to: e164,
  from: e164,
  text: z.string().trim().min(1).max(1600),
  received_at: z.string().datetime({ offset: true }),
}).strict();
export type InboundSms = z.infer<typeof inboundSmsSchema>;

// An outgoing SMS as estim hands it to a provider. idempotency_key is unique per outgoing message and is sent to the
// provider too, so a provider that supports it can refuse a second submission.
export const outboundSmsSchema = z.object({
  idempotency_key: z.string().uuid(),
  company_id: z.string().uuid(),
  thread_id: z.string().uuid(),
  message_id: z.string().uuid(),
  from: e164,
  to: e164,
  text: z.string().trim().min(1).max(1600),
}).strict();
export type OutboundSms = z.infer<typeof outboundSmsSchema>;

// The provider's synchronous answer to a submission. accepted means the provider took the message, not that the
// customer received it; only a later delivery status can confirm that.
export const providerSendResultSchema = z.object({
  accepted: z.boolean(),
  provider_message_id: providerMessageId.nullable(),
  error_code: errorCode.nullable(),
}).strict();
export type ProviderSendResult = z.infer<typeof providerSendResultSchema>;

// A delivery-status callback. Callbacks can arrive twice or out of order; see applySmsStatus.
export const SMS_PROVIDER_STATUSES = ['accepted', 'sent', 'delivered', 'failed', 'undelivered'] as const;
// client_reference is our message_id echoed by the provider, if it supports that; it lets a callback that arrives
// before the submission's own answer, or for an uncertain submission, find its message.
export const smsStatusCallbackSchema = z.object({
  provider: providerName,
  provider_message_id: providerMessageId,
  client_reference: z.string().uuid().nullable().optional(),
  status: z.enum(SMS_PROVIDER_STATUSES),
  occurred_at: z.string().datetime({ offset: true }),
  error_code: errorCode.nullable().optional(),
}).strict();
export type SmsStatusCallback = z.infer<typeof smsStatusCallbackSchema>;

// The answer of a provider's status lookup by our message_id, used only to reconcile uncertain submissions.
export const providerLookupResultSchema = z.object({
  found: z.boolean(),
  provider_message_id: providerMessageId.nullable(),
  status: z.enum(SMS_PROVIDER_STATUSES).nullable(),
}).strict();
export type ProviderLookupResult = z.infer<typeof providerLookupResultSchema>;

// The key the existing ingestion (estim_receive) dedupes on: namespaced by provider so two providers' ids never collide.
export const inboundProviderKey = (m: Pick<InboundSms, 'provider' | 'provider_message_id'>) => `${m.provider}:${m.provider_message_id}`;
