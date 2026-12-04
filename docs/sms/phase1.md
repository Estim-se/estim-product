# Standalone SMS, phase 1: provider-independent foundation

The new module `src/lib/sms/` is off by default and does not change any existing feature. No SMS is ever delivered in phase 1.

## Activation

| Setting | Effect |
|---|---|
| `SMS_STANDALONE=1` | Server flag. Off unless set to `1`. |
| `SMS_PILOT_COMPANY_IDS` | Mandatory, comma-separated list of company UUIDs. With the flag on and an empty list, no company is active. |
| `SMS_DELIVERY_ENABLED` | Code constant, `false`. Delivery stays blocked whatever the flags say. Turning it on is a reviewed code change, made together with a real provider adapter. |

## Contracts (`contracts.ts`)

All schemas are strict: unknown fields are refused.

| Contract | Fields | Notes |
|---|---|---|
| Inbound | `provider, provider_message_id, to, from, text, received_at` | `to` is the company's own sender number and alone decides the company. `from` is the customer. Numbers are E.164. |
| Outbound | `idempotency_key, company_id, thread_id, message_id, from, to, text` | |
| Provider send result | `accepted, provider_message_id, error_code` | `accepted` means the provider took the message, not that it was delivered. |
| Status callback | `provider, provider_message_id, status, occurred_at, error_code?` | `status` is one of `accepted`, `sent`, `delivered`, `failed`, `undelivered`. |

## Routing and eligibility (`routing.ts`)

**Inbound** (`routeInboundSms`) is accepted only when all of these hold:
- the flag is on;
- the payload is valid;
- exactly one active SMS channel has the `to` number;
- that company is on the pilot list.

The customer's number never decides the company, so the same customer can text several companies.

**Outbound** sends only from the company's own single sender number (`smsSenderFor`). There is no fallback to another company's number.

**Eligibility** (`smsChannelEligible`): the company is in the pilot and has exactly one sender number of its own, which no other company uses.

## Outbound and delivery state (`delivery.ts`)

**Guards.** A send must pass all of these:
- the company is active in the pilot;
- the thread belongs to that company;
- the thread is standalone SMS: thread `channel = 'sms'` and not confirmed from Samtal. A Samtal thread with an SMS draft is never sent here;
- the sender is the company's own number.

**Idempotency.** The ledger reserves atomically on `idempotency_key`, and the same key never reaches the provider twice. The `submitted` state is stored before the network call.

**States.** The normal path is `reserved → submitted → accepted → sent → delivered`, or `failed`. Two other states:
- `blocked`: phase 1; nothing was sent.
- `uncertain`: no answer, an unreadable answer, or acceptance without a provider id. It is never resubmitted automatically; only a later callback or a person resolves it.

**Callbacks** (`handleSmsStatusCallback`):
- A duplicate is ignored.
- An older status arriving late never moves a message backwards.
- A final state (`delivered` or `failed`) is never replaced.
- A callback for an unknown id, or for another provider's id, changes nothing.
- A blocked or never-submitted message cannot become delivered.

## Needs approval before phase 2 (not changed here)

- **Channels (Dennis, per `AGENTS.md`):**
  - Call `routeInboundSms` in `src/routes/api/public/receive-message.ts` before `estim_receive` for `channel = 'sms'`. Today an incoming SMS is accepted wherever a `channels` row of type `sms` exists.
  - Use `sendStandaloneSms` for SMS threads in `src/lib/channel.functions.ts`.
  - The approval guard from the Lovable Draft commit `00f8ccd` (unconfigured SMS approval must not create an outgoing message) belongs in the same place. That commit is not on GitHub, so it has not been reviewed or merged.
- **UI (Inbox owner):** in real mode `composer.tsx` keeps the SMS option disabled. Enabling it for pilot companies is a UI change.
- **Database (docs SQL proposal, applied by Lovable after review):** a new table for the outbound ledger, plus a way to mark a channel row as an SMS sender. The ledger needs:
  - a unique `idempotency_key`;
  - `company_id` and `thread_id`, both under RLS;
  - a unique `(provider, provider_message_id)`;
  - `state` and `error_code`;
  - `last_status_at`.
- **n8n:** none needed for the foundation.

## Waiting for the provider's API documentation

- the provider adapter mapping;
- callback authentication (signature or secret);
- number format and sender registration;
- the delivery-status vocabulary and its ordering;
- whether the provider supports idempotency keys;
- retry and timeout behaviour;
- message length and encoding limits.

## Tests

`src/test/sms-phase1.test.ts` uses three companies, the same customer phone at all three, an in-memory ledger and a fake provider, with no network.
