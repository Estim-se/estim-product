# WhatsApp incoming: known gaps outside phases D and F

Recorded 2026-12-10 from the export of the operational receive workflow, so they are not forgotten. Each needs an
explicit yes from the WhatsApp/n8n owner.

Status: the receive v2 specification in [whatsapp-n8n-v2.md §4.2](whatsapp-n8n-v2.md) covers the signature and
verify-token checks, **1** (it answers Meta 200 only after estim has stored every message, 500 otherwise, so Meta
retries) and **2** (it forwards every message in a webhook). Until v2 is live, the live workflow keeps both problems.
3, 4 and 5 remain open.

## 1. Incoming messages can be lost

**Today:** the POST webhook answers Meta 200 as soon as the request arrives (`onReceived`). The forward to
`/api/public/receive-message` has no retry and no error output. If estim is down, slow, deploying or answers 5xx, or the
n8n execution fails, the message is gone: Meta has already been told it was delivered and will not retry, and nothing
records the failure.

**Why a fix is safe:** estim ignores repeats. `estim_receive` returns `{duplicate:true}` when the
`(company, channel, provider_message_id)` already exists, and `messages_provider_unique` enforces it for concurrent
deliveries (the second one fails and a retry then sees the duplicate). So retrying is harmless.

**Options, simplest first:**
1. Retry On Fail on the forward (for example 3 × 5 s). Covers short outages, not a failed execution.
2. Answer Meta only after estim accepted the message (Respond node after the forward; 200 on success or duplicate,
   500 otherwise). Meta then retries for hours (its docs say up to 7 days on the WhatsApp page, 36 hours on the
   generic Graph page). Needs the forward to finish well within Meta's response timeout.
3. An n8n error workflow that alerts when a forward finally fails.

## 2. Only the first message of a webhook is handled

**Today:** the filter and the forward read only `entry[0].changes[0].value.messages[0]`. Meta can put several entries,
changes or messages into one webhook ("batching cannot be guaranteed", up to 1000 updates), so the rest are dropped
silently. It is rare at low volume, and more likely after an outage, when Meta delivers a backlog.

**Fix:** a Code node that emits one item per message across all entries and changes (like "Split statuses" in the v2
spec), then the existing forward once per item. estim's duplicate check makes repeats harmless.

## 3. Non-text messages are dropped

**Today:** only `text.body` passes the filter. Images, documents, voice notes, locations, contacts, button and list
replies and reactions never reach estim, and the customer gets no answer.

**Fix (needs a product decision):** forward at least a placeholder text such as "[Bild – öppna WhatsApp för att se den]"
with the same `provider_message_id`, so the conversation shows that the customer wrote. Media download is a separate,
larger feature.

## 4. Errors inside incoming webhooks are ignored

Meta reports some problems inside the webhook (`value.errors`, `messages[].errors`, for example unsupported message
types). They are dropped today; at minimum they should be counted or logged without personal data.

## 5. Leftovers in the live receive workflow

- Prototype nodes (trigger, AI agent, Gmail tool, send node, model) are still there. All but the filter and the model
  sub-node are disabled; "Only Text Messages" reads the wrong path and passes everything on to the disabled agent. They
  do nothing today, but re-enabling one would make n8n answer customers directly. Remove them.
- Pinned test data holds a real customer's name and number. Pinned data is used only for manual runs; clear it.

Both are manual edits to the live workflow by its owner; nothing here changes it.
