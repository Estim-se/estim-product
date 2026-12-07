# Standalone SMS, phase 1: provider-independent foundation

The new module `src/lib/sms/` is off by default and does not change any existing feature. No SMS is ever delivered, and nothing is sent automatically.

The persistence it needs is proposed in `docs/sms/sms-phase1.sql`. That file is **not applied**; Lovable applies it after review.

## Activation

| Setting | Effect |
|---|---|
| `SMS_STANDALONE=1` | Server flag. Off unless set to `1`. |
| `SMS_PILOT_COMPANY_IDS` | Mandatory, comma-separated list of company UUIDs. With the flag on and an empty list, no company is active. |
| `SMS_DELIVERY_ENABLED` | Code constant, `false`. Turning it on is a reviewed code change, made together with a real provider adapter. |

**Test gate:** the provider can be reached only through a gate that `testDeliveryGate()` creates. It needs the isolated test runner's environment (`ESTIM_TEST_MODE=local`, `ESTIM_TEST_NET_ISOLATED=1`, `VITEST=true`) and a private symbol. Production code can neither create nor forge it.

## Safety rules

**Tenants and senders**
- The company is decided only by its own sender number. The customer's number never decides it.
- A sender registered for more than one company, active or not, is shared. It is refused for incoming SMS (`shared_sender`) and outgoing SMS. In the database proposal, `sms_senders` has a global unique index, so a sender cannot be shared at all.
- An outgoing SMS needs:
  - a company in the pilot;
  - the company's own thread;
  - exactly one unshared sender of its own, used as `from`.

**Standalone SMS only.** A send is refused unless the thread has `channel = 'sms'` and is not confirmed from Samtal. Samtal threads keep their SMS drafts, but those are never sent here.

**Message-bound idempotency.** The ledger reserves by `message_id`, atomically:
- the same message never reaches the provider twice, whichever idempotency key a caller supplies;
- one key is never reused for another message (`key_reused`).

**Acceptance is not delivery.** `accepted` requires the provider's own id. `sent` and `delivered` come only from authenticated provider callbacks; estim never assumes them. A never-submitted or blocked message can never become accepted, sent or delivered.

**Uncertain outcomes**
- No answer, an unreadable answer, or acceptance without an id makes a message `uncertain`. It is never resubmitted.
- `reconcileSms`, run by a scheduled worker:
  - turns a `submitted` message with no answer for 10 minutes into `uncertain` (crash recovery);
  - resolves an `uncertain` message only through the provider's lookup by our `message_id`: found means accepted (with its status), not received means `failed`, so a person may send a new message;
  - leaves everything else `uncertain`.

**Callbacks**
- A callback is applied only when the integration asserts it was authenticated.
- Duplicates are ignored.
- An older status arriving late never moves a message backwards, and a final state is never replaced.
- A callback that arrives before its message has a provider id is deferred, deduplicated, and applied in order once the provider accepts or the lookup resolves the message. It never creates a record.

## Phase 2: minimal integration (needs approval, not changed here)

| Area | Minimal change | Reuses | Owner and approval |
|---|---|---|---|
| Incoming SMS webhook | A secret-verified public route, or `channel: 'sms'` on the existing `receive-message.ts`. It calls `routeInboundSms` (with `sms_senders`) and then the existing `estim_receive(cid, payload)`, which already accepts `sms`, dedupes on `provider_message_id`, matches the customer by phone, opens the thread and queues the AI job. | `estim_receive`, customer matching, AI job | Dennis (channels) |
| Delivery-status webhook | A secret-verified public route that calls `handleSmsStatusCallback(ledger, body, { authenticated })` | this module | Dennis (channels) |
| n8n | Provider-neutral contracts: n8n maps the provider's payloads to and from `contracts.ts` and posts to the two routes. Outgoing SMS go through an n8n send webhook that returns `providerSendResult`. | `contracts.ts` | Dennis (n8n) |
| Manual approval and sending | In `channel.functions.ts` `sendMessage`: for an SMS thread, call `sendStandaloneSms` with the database ledger instead of `deliverChannel`. Map ledger states to `estim_finish_send`: `blocked` and `failed` are not sent; `accepted` is pending delivery; `sent` and `delivered` come from callbacks. Approval guard from Lovable Draft `00f8ccd`: unconfigured SMS must not create an outgoing message. | `estim_prepare_send`, `estim_finish_send` | Dennis (channels) |
| Inbox and customer overview | `hide-sms.ts` hides SMS threads in real mode: show them for eligible pilot companies. Enable the SMS option in `composer.tsx` only for eligible companies. `opensCustomerOverview` already groups customers by phone. | Inkorg, `CustomerHub` | Inbox / UI owner |
| AI interpretation and reply | No change: `interpret-request` and `write-reply` already handle `channel: 'sms'`, including the SMS length and signature rules. | existing prompts | none |
| Pricing and quotes | No change: quotes are per thread and built in code from the catalog. | quote engine | none |
| Persistence | Apply `docs/sms/sms-phase1.sql`. | | Lovable, after review |

## Still needed from Telink

- the API and authentication for sending;
- whether it accepts our client reference or idempotency key, and echoes it in callbacks;
- callback authentication (signature scheme, secret, timestamp tolerance) and callback retry behaviour;
- the delivery-status vocabulary, how it maps to the statuses here, and its ordering;
- whether a status lookup by client reference exists, for reconciliation;
- sender registration: number or alphanumeric, per company, and how ownership is verified;
- number formats, message length, encoding (GSM-7/UCS-2) and multipart rules;
- send timeouts, rate limits and error codes;
- how inbound SMS is delivered (webhook payload and authentication) and whether ids are unique per account or globally.

## Tests

`src/test/sms-phase1.test.ts` uses synthetic data only:
- three companies and the same customer number;
- shared, unknown and unauthorized senders;
- cross-company attempts;
- duplicates with different keys;
- early, duplicate and out-of-order callbacks;
- reconciliation;
- disabled SMS and the pilot allowlist;
- protection of Samtal SMS drafts;
- the test gate.
