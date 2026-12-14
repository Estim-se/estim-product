# WhatsApp: uncertain deliveries (W1) and their conversation context (W6)

**Problem:** a WhatsApp reply whose request to n8n timed out may still have reached the customer. Today it is stored as `not_sent`, shown as "Försök igen", and missing from the AI's conversation context. Pressing Send again creates a new message, and the customer gets the reply twice. Automatic replies never retry, but they also don't treat such a reply as "already replied".

**Statuses:**
- `sending` → `sent` (confirmed);
- `not_sent` (nothing was sent);
- `uncertain` (the customer may have it), resolved later by a person or by a Meta status callback.

## Phase A: WhatsApp adapter only (this branch)

`supabase/functions/_shared/whatsapp.ts`: `deliverWhatsApp` returns `{ sent, uncertain, error, providerId }`.

| Outcome | Cases | Message |
|---|---|---|
| uncertain | a timeout or network failure after the request left; **any** error status, 4xx and 5xx alike; an unreadable or incomplete answer (`ok` without Meta's `message_id`); `ok:false` without an explicit `sent:false`; an unconfirmed sender | "WhatsApp-leveransen är osäker: svaret kan ha nått kunden. Kontrollera i WhatsApp innan du skickar igen." Never "Försök igen". |
| not sent | checks before the request (no target, not https, invalid sender, 24-hour window, missing number or secret, invalid key); an explicit `{ ok:false, sent:false }` from n8n, whatever the status | unchanged |

No HTTP status alone proves that nothing was sent: the n8n flow may answer with any status after it has called Meta, and no documented contract says otherwise. That is why a 4xx counts as uncertain. If the n8n flow later guarantees specific refusals, it should answer `{ ok:false, sent:false }`.
| sent | `{ ok:true, message_id, phone_number_id }` with the company's own sender | |

An optional `idempotencyKey` is sent to n8n as `message_id`, but only when a caller supplies one. No caller does yet: that needs `document-delivery.ts` (shared; Dennis has recent commits there).

**Effect today:** with no other change, every caller already stores the new message in `delivery_error`, so the person sees "Kontrollera i WhatsApp innan du skickar igen" instead of "Försök igen".

**Phase A does not prevent duplicate messages.** The message is still stored as `not_sent` and the draft is kept, so a person can still press Send again and the customer can get the reply twice. Phase A only stops the app from telling them to retry. Duplicates are prevented by phase B (the database block) and phase D (the n8n duplicate check).

## Phase B: database (proposal `whatsapp-uncertain-delivery.sql`, not applied)

1. **`estim_mark_send_uncertain(mid, failure, provider_id)`**, new, service role. A `sending` WhatsApp message becomes `uncertain`. The draft is kept, the thread is not marked as sent, and an audit row is written.
2. **`estim_prepare_send`**, replaced. While the thread has an `uncertain` message, it raises `Uncertain delivery`, so a person cannot send twice.
3. **`estim_resolve_delivery(mid, delivered)`**, new, for signed-in members.
   - Who: the message's author or an owner of the same company, for WhatsApp messages only.
   - Delivered: `sent`, the thread is marked sent, and the identical draft is removed.
   - Not delivered: `not_sent`.
4. **`estim_prepare_auto_send`**, replaced. An `uncertain` message blocks automatic replies, like `sending` does.
5. **`estim_channel_autoreply_prepare_send`** (the channel auto-reply module, built by Dennis) needs the same one-word change. It is described, not copied.

`estim_finish_send` stays unchanged, so its callers and signature don't move.

**Applying.** The file sits outside `supabase/migrations` and starts with a statement that aborts if it is run as-is. It is turned into a migration only after review, and Lovable applies it.

**Callers (shared files):** when `result.uncertain`, call `estim_mark_send_uncertain` instead of `estim_finish_send`.

| File | Change |
|---|---|
| `src/lib/channel.functions.ts` | the manual send |
| `supabase/functions/_shared/auto-send.ts` | the legacy automatic send |
| `src/lib/channel-autoreply-worker.server.ts` and its runner finish | the channel auto-reply |
| `supabase/functions/_shared/message-job.ts:51` | a crash after `sending` becomes `uncertain` instead of `not_sent` |
| `supabase/functions/_shared/document-delivery.ts` | pass `result.uncertain` through, and pass `idempotencyKey`: the message id for the text, `<message id>:doc:<n>` for each document part |

**Unchanged:** the automatic-reply on/off setting and the thread toggle. An unresolved uncertain message only blocks further sends in that thread.

### Who to coordinate with (from git history, 2026-12-10)

The WhatsApp and SMS integrations, including the n8n WhatsApp flows, belong to the WhatsApp/SMS owner. The n8n flows are not in this repository; `AGENTS.md` asks for a yes from the developer working on them. The files below are shared with other channels or under active development by others, so changes are coordinated before anyone touches them:

| File | Why coordinate |
|---|---|
| `document-delivery.ts`, `channel.functions.ts`, `message-job.ts`, `write-reply/index.ts`, `real-store.ts`, `channel-autoreply-worker.server.ts` | Dennis has recent commits in each (quote PDFs, attachments, channel auto-reply) |
| the channel auto-reply database functions | built by Dennis |
| `auto-send.ts`, `conversation.ts`, `can-send-draft.ts` | no recent commits from Dennis, but shared: `conversation.ts` also serves email, `can-send-draft.ts` is the Inbox send gate |

## Phase C: Inbox (Inbox owner)

- **`src/lib/real-store.ts`:** show an `uncertain` WhatsApp message in the conversation, marked "Leverans osäker", with **Kom fram** and **Kom inte fram** buttons that call `estim_resolve_delivery`. Today only `sent` messages are shown.
- **`src/lib/can-send-draft.ts`:** while uncertain, Send is disabled with the explanation "Kontrollera först om förra svaret kom fram."
- **Hem and the quote overview:** no change; anything other than `sent` already counts as not sent.

## Phase D: n8n (the WhatsApp n8n flow)

**Duplicate check.** Meta's Cloud API has no idempotency key for sending, so n8n has to keep one:
- store `message_id` → `{ wamid, phone_number_id, at }`, for example in an n8n data table or a small table of ours;
- on a repeat key, return the stored result with `duplicate: true` and do not call Meta again;
- keep each entry for at least 48 hours.

**Status callbacks.** Send `biz_opaque_callback_data: message_id` to Meta. Meta's status webhook includes that value when it was set on the outgoing message (up to 512 characters), so a status can be matched to our message even when the send response was lost.

**Response contract:**
- sent: `{ ok:true, message_id: <wamid>, phone_number_id, duplicate? }`;
- definite refusal: `{ ok:false, sent:false, reason }`;
- anything else counts as uncertain.

**Optional lookup:** look up a send by `message_id` (`{ found, wamid }`). That would allow automatic reconciliation of uncertain messages, as the SMS module does.

## Phase E: AI conversation context (W6)

- **Loading (`conversation.ts`, shared with email):** also load `uncertain` WhatsApp messages, and label them "[Firman … – leverans osäker, kan ha nått kunden]". Email stays exactly as today, and `not_sent` stays excluded.
- **Prompt:** in the WhatsApp section of `prompts.ts` (WhatsApp-only), say that an uncertain reply may have reached the customer, so it must not be repeated as if new, and nothing in it is confirmed.
- **Policy:** in `whatsapp-reply-policy.ts` (WhatsApp-only), an uncertain firm message never counts as evidence of a booking or commitment. That needs the message status passed through `write-reply/index.ts` (shared; Dennis has recent commits there).

## Phase F: Meta status callbacks (W2)

n8n forwards Meta's `statuses` (`sent`, `delivered`, `read`, `failed`) to a secret-verified route. That route:
- matches each status by `biz_opaque_callback_data`, or by the stored wamid;
- moves `uncertain` to `sent` or `not_sent`;
- never moves a message backwards.

This needs a new route, a database function (a docs SQL proposal), the n8n status flow and the Meta webhook subscription.

## Tests

| Phase | Where | What it covers |
|---|---|---|
| A (done) | `src/test/whatsapp-uncertain-delivery.test.ts` | timeouts, network errors, any 4xx or 5xx and unreadable answers are uncertain; only an explicit `{ ok:false, sent:false }` is a plain failure; checks before any request never contact n8n; the key is sent only when supplied |
| A (done) | `src/test/whatsapp-sender-routing.test.ts` | an unconfirmed sender is uncertain |
| B (proposal shape) | `src/test/whatsapp-uncertain-delivery-sql.test.ts` | the replaced functions differ only in the intended lines; no table, policy or constraint changes; the file aborts if run as-is |
| B | disposable local Postgres | `estim_mark_send_uncertain` keeps the draft; `estim_prepare_send` raises `Uncertain delivery`; resolving gives `sent` (draft removed) or `not_sent`, and only for the author or an owner of the same company; both automatic gates refuse while uncertain; email and SMS are unaffected |
| C | Inkorg | the uncertain message is shown with its two buttons; Send is blocked with the explanation |
| D | n8n | a repeated `message_id` never calls Meta twice |
| E | WhatsApp context | uncertain replies are included and labelled; email is unchanged; uncertain firm messages are never evidence |
