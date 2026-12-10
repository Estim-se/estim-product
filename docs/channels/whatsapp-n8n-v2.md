# WhatsApp n8n v2: send (phase D1) and receive (phase F0)

Proposal, part of #309. Nothing here is built or switched on. The operational workflows ("estim – skicka WhatsApp" for
sending, the Meta webhook workflow for receiving) stay exactly as they are; everything below describes **isolated v2
copies** at new webhook paths. The estim side (parts, claims, statuses) is in
[whatsapp-delivery-tracking.md](whatsapp-delivery-tracking.md); problems on the incoming side that remain open are in
[whatsapp-incoming-gaps.md](whatsapp-incoming-gaps.md).

All examples use synthetic data: sender `100000000000001`, customer `46700000001`, wamid `wamid.TEST-0001`, message id
`00000000-0000-4000-8000-000000000001`. No exported workflow, test or document may contain real customer names or
numbers, credential ids, secrets or the companies' real `phone_number_id` values.

Constraints decided on 2026-12-10: no n8n subscription upgrade (so no Variables or External Secrets); secrets live only
in n8n Credentials; estim's backend is used for signature checks only if the native n8n route cannot be validated
(section 9); WhatsApp, SMS and the automatic-reply settings are not changed.

## 1. What the operational workflows do today (from the exports of 2026-12-10)

### Send ("estim – skicka WhatsApp", path `estim-wa-send`)

| Node | What it does | Keep in v2 |
|---|---|---|
| Webhook | POST, header auth with the "estim app secret" credential, answers through Respond nodes | yes, new path |
| HTTP Request (lookup) | `GET graph.facebook.com/v23.0/<phone_number_id>?fields=id,display_phone_number,verified_name` with the WhatsApp credential; a non-numeric id is replaced by `0`; errors continue | yes, plus a 5 s timeout |
| If1 | sender accepted only when there is no error, the id is 10–25 digits, Meta returns the same id and a display number | yes. Its `rightValue` allow-list is never applied (the operator is a boolean "is true"), so the real check is "the shared token can read this number"; remove the dead value so nobody relies on it |
| Respond to Webhook1 | 422 `{ok:false, error:"invalid_phone_number_id"}` | yes, plus `"sent": false` (Meta was not called) |
| Edit Fields | restores the request body | yes |
| If | `document_url` not empty → document, else text | replaced by the request builder (3.6) |
| Send message / Send message1 | n8n WhatsApp node: text, or document with filename and the text as caption. No retry, no error output | replaced by one HTTP Request (3.8) |
| Respond to Webhook | 200 `{ok:true, message_id:<wamid>, phone_number_id:<request's id>}` | yes, values written with `JSON.stringify` |

Facts that matter: the request's `message_id` field (sent by PR #310 when a key is supplied) is ignored by every node, so
v1 works with and without it. A failing WhatsApp node stops the execution and n8n answers with its generic error, which
estim (after #310) treats as uncertain. The n8n WhatsApp node has no field for `biz_opaque_callback_data`.

### Receive (path `WhatsAppVerificationTAM`)

| Node | What it does |
|---|---|
| Webhook (GET) | answers `hub.challenge` **without checking `hub.verify_token`** |
| META->WhatsApp (POST) | answers 200 at once (`onReceived`), **no signature check** |
| Filter | keeps only `entry[0].changes[0].value.messages[0].text.body`; statuses and non-text messages stop here |
| HTTP Request | forwards one text message to `/api/public/receive-message` with the "estim app secret" credential; no retry |
| Receive Message, Only Text Messages, AI Agent, Anthropic Chat Model, Send message, Send a message in Gmail | prototype nodes, disabled except the filter and the model sub-node. "Only Text Messages" reads the wrong path, so it passes everything on to the disabled agent |
| pinData | contains a real customer's name and number |

Anyone who learns the POST URL can therefore make n8n forward invented customer messages to estim, with our secret.
Meta is told 200 before estim has stored anything, so a message is lost when the forward fails.

## 2. Secrets and what may appear where

| Secret | Use | Kept in | Never in |
|---|---|---|---|
| Meta App Secret | HMAC of incoming webhooks | new **Crypto credential** "Meta app secret (HMAC)", field *Hmac Secret* | nodes, Code, exports, execution data |
| Verify token | Meta's GET verification | only in Meta's dashboard and a password manager; n8n holds a **reference value** (below) | nodes, exports, saved executions |
| estim shared secret | header to and from estim | existing "estim app secret" credential (unchanged) | nodes |
| WhatsApp access token | Meta calls | existing WhatsApp credential (unchanged) | nodes |

How the rules are met:
- **Exports:** n8n exports a credential only as its id and name, never its values. No node parameter holds a secret.
- **Execution data:** the Crypto node outputs only the digest, never the secret. The verify token arrives as a query
  parameter, so the GET verification runs in its **own workflow with execution saving turned off** (4.1).
- **Verify token reference value:** `REF = HMAC-SHA256(App Secret, verify token)` in hex, computed once on your own
  machine. It is safe in a Code node and in exports: it is neither the secret nor the token, and neither can be derived
  from it. The workflow computes the same HMAC of the token Meta sends, using the Crypto credential, and compares.
- The webhook signature header itself is not secret (it is valid only for that exact body).

## 3. Send v2 (`estim-wa-send-v2`)

Flow:
Webhook → Lookup sender → If1 → Edit Fields → Build Meta request → [has key] Claim part → Claim decision → Meta send
→ Classify → [has key] Complete part → Respond.

### 3.1 Webhook
Copy of the v1 node: POST, header auth "estim app secret", response mode "Using Respond to Webhook node", path
`estim-wa-send-v2`. **V-2:** confirm the credential's header name is `x-estim-secret` (estim sends that header).

### 3.2 Lookup sender, 3.3 If1, 3.5 Edit Fields
Unchanged, except the lookup gets *Options → Timeout* 5000 ms and If1 loses its unused `rightValue`.

### 3.4 Respond: sender refused
422, body `{"ok":false,"sent":false,"error":"invalid_phone_number_id"}`. Meta was not called, so `sent:false` is true.

### 3.6 Build Meta request (Code, run once for all items)
```js
const b = $('Edit Fields').first().json.body;
const key = typeof b.message_id === 'string' && /^[A-Za-z0-9:_-]{1,200}$/.test(b.message_id) ? b.message_id : null;
const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to: String(b.to) };
const payload = b.document_url
  ? { ...base, type: 'document', document: { link: b.document_url, filename: b.document_filename, caption: b.text } }
  : { ...base, type: 'text', text: { preview_url: false, body: b.text } };
if (key) payload.biz_opaque_callback_data = key;   // echoed by Meta in status webhooks
return [{ json: { url: `https://graph.facebook.com/v23.0/${b.phone_number_id}/messages`, payload, key,
  phone_number_id: b.phone_number_id, to: String(b.to) } }];
```
`phone_number_id` is already checked by If1. **E-1 (equivalence):** compare the payload with what the v1 WhatsApp nodes
send for a text and for a document (preview flag, empty caption) on the test number before relying on it.

### 3.7 Claim part (only when `key` is set)
IF `{{ $json.key }}` is not empty → HTTP Request `POST https://<estim-app>/api/public/whatsapp-send-part`, credential
"estim app secret", JSON body `{"action":"claim","key":…,"phone_number_id":…,"to":…}`, timeout 5000 ms, *Include full
response*, *Never error*, **Retry On Fail off**, *On Error: continue (regular output)*. Without a key the flow goes
straight to 3.8, exactly like v1 (needed until estim sends keys, see the rollout).

**Claim decision** (Switch on `statusCode` 200 and `body.result`):

| Result | Meaning | Answer to estim (Meta not called by this execution) |
|---|---|---|
| `claimed` | first and only claim | continue to 3.8 |
| `accepted` | an earlier execution already sent this part | 200 `{ok:true, message_id:<stored wamid>, phone_number_id, duplicate:true}` |
| `dispatching`, `uncertain` | an earlier execution may have sent it | 409 `{ok:false, reason:"claim_<result>"}` → estim: uncertain |
| `refused`, `unknown`, `mismatch`, `closed` | nothing may be sent for this key | 409 `{ok:false, sent:false, reason:"claim_<result>"}` |
| error, non-200 | estim unreachable or flag off | 503 `{ok:false, sent:false, reason:"claim_unavailable"}` |

### 3.8 Meta send (HTTP Request)
`POST {{ $json.url }}`, authentication *Predefined credential type → WhatsApp API* (the existing WhatsApp credential, as
the lookup node already does), JSON body `{{ JSON.stringify($json.payload) }}`, timeout 15000 ms (below estim's 20 s),
*Include full response*, *Never error*, **Retry On Fail off**, *On Error: continue (regular output)*. Never configure
retries here: Meta has no idempotency key, so a retry after a timeout can send twice.

### 3.9 Classify (Code)

**This classification is an engineering inference from Meta's error descriptions. Meta does not document that any
error guarantees the message was not sent.** What Meta does document (error-codes page, current WhatsApp docs): build
error handling "around error codes instead of subcodes or HTTP response status codes"; errors are returned
"synchronously …, asynchronously via Webhook, or sometimes through both methods"; no code is marked synchronous-only; no
HTTP status is given per code; nothing is said about retry safety of sending.

Rule: a send is **refused** (definitely not sent) only when all of these hold: HTTP 4xx, no wamid in the answer, and
`error.code` is in an explicit allowlist of codes **validated on the test number** (9.4). Everything else is
**uncertain**: any other 4xx, every 5xx, throttling, timeouts, network errors, unknown codes, missing codes and any
answer that carries a wamid. Uncertain deliveries are never retried automatically, by n8n or by estim.

```js
// Only codes validated on the test number (docs/channels/whatsapp-n8n-v2.md §9.4). Starts empty: until a code has
// been observed there, it is uncertain.
const REFUSED_CODES = new Set([]);
const r = $input.first().json;                 // full response, or an item carrying `error` (no statusCode)
const status = Number(r.statusCode);
const body = r.body && typeof r.body === 'object' ? r.body : {};
const wamid = body.messages?.[0]?.id;
const code = Number.isInteger(body.error?.code) ? body.error.code : null;
let outcome = 'uncertain';
if (status >= 200 && status < 300 && typeof wamid === 'string' && wamid.length > 0 && wamid.length <= 512) outcome = 'accepted';
else if (status >= 400 && status < 500 && wamid === undefined && code !== null && REFUSED_CODES.has(code)) outcome = 'refused';
return [{ json: { outcome, wamid: outcome === 'accepted' ? wamid : null, code } }];
```

Candidate codes (option 2, approved as the strategy) and their status. Descriptions quoted from Meta's WhatsApp
error-codes page (`developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes`, read
2026-12-10):

| Code | Meta's description | Group | Can be triggered safely on the test number | Status |
|---|---|---|---|---|
| 100 | "The request included one or more unsupported or misspelled parameters." | invalid request | yes: an unknown field | uncertain until validated |
| 131008 | "The request is missing a required parameter." | invalid request | yes: omit `to` | uncertain until validated |
| 131009 | "One or more parameter values are invalid." | invalid request | yes: an invalid value | uncertain until validated |
| 131021 | "Sender and recipient phone number is the same." | invalid request | yes: send to the sender itself | uncertain until validated |
| 131051 | "Unsupported message type." | invalid request | yes: an unknown `type` | uncertain until validated |
| 190 | "Your access token has expired." | authorization | yes: an expired token in a separate test credential | uncertain until validated |
| 0 | "We were unable to authenticate the app user." | authorization | not reliably | uncertain until validated |
| 3 | "Capability or permissions issue." | authorization | not reliably | uncertain until validated |
| 10 | "Permission is either not granted or has been removed." | authorization | not reliably | uncertain until validated |
| 131005 | "Permission is either not granted or has been removed." | authorization | not reliably | uncertain until validated |
| 200–299 | "Permission is either not granted or has been removed." | authorization | not reliably | uncertain until validated |

Always uncertain, whatever testing shows: throttling (4, 80007, 130429, 131056: Meta advises trying again later), 1, 2,
131000, 131016, 133004, 135000 (unknown or server-side), 368 (Meta's Graph and WhatsApp pages disagree on its meaning),
delivery, policy, account and media codes (131026, 131047, 131048, 131049, 131042, 131052, 131053, 130497, 131031,
131037, 131045, 131057, 133010, 130472), 131030 (not in Meta's current tables) and any code not listed.

A 2xx with `message_status` `held_for_quality_assessment` or `paused` is `accepted` (there is a wamid); status webhooks
settle what happened.

### 3.10 Complete part (only when `key` is set)
HTTP Request `POST …/api/public/whatsapp-send-part`, body
`{"action":"complete","key":…,"outcome":…,"wamid":…,"error_code":…}`, timeout 5000 ms, *Never error*, Retry On Fail
2 × 1 s (complete is idempotent), *On Error: continue*. Its result never changes the answer to estim; if it is lost, the
status webhooks still record the outcome.

### 3.11 Respond
| Outcome | Answer |
|---|---|
| accepted | 200 `{"ok":true,"message_id":<wamid>,"phone_number_id":<request's id>}` (values through `JSON.stringify`) |
| refused | 422 `{"ok":false,"sent":false,"reason":"meta_<code>"}` |
| uncertain | 502 `{"ok":false,"error":"delivery_uncertain"}` |

estim after PR #310 reads these as sent / not sent / uncertain; before #310 everything except 200 is a failure, as today.

### 3.12 Workflow settings
No pinned data. Do not retry v2 send executions by hand from the executions list: a retry that starts after the claim
node would skip the claim. Every external call continues on error, so the Meta node is never the failed node.

## 4. Receive v2

Two workflows, both new and both isolated from the live one:
- **"estim – WhatsApp verify v2"**: GET only, execution saving off.
- **"estim – WhatsApp in v2"**: POST only.

Both use the path `estim-wa-in-v2`. **n8n-5:** confirm that two workflows can register the same path with different
methods. If not, both go into one workflow whose execution saving is off, which also keeps customer messages out of
n8n's history.

### 4.1 GET: "estim – WhatsApp verify v2"
Workflow settings: *Save successful production executions* **off**, *Save failed production executions* **off**,
*Save manual executions* **off**, so the verify token in the query never reaches saved execution data.

1. **Webhook** GET, path `estim-wa-in-v2`, response "Using Respond to Webhook node", authentication none.
2. **Crypto** "Token HMAC": action *Hmac*, type SHA256, encoding hex, value `{{ $json.query['hub.verify_token'] ?? '' }}`,
   property `token_mac`, credential "Meta app secret (HMAC)".
3. **Code** "Check token" (no secret here; `REF` is the reference value from section 2):
```js
const crypto = require('crypto');
const REF = '<64 hex characters: HMAC-SHA256(App Secret, verify token), computed offline>';
const j = $input.first().json;
const q = j.query ?? {};
const mac = String(j.token_mac ?? '').toLowerCase();
const challenge = String(q['hub.challenge'] ?? '');
let ok = false;
if (q['hub.mode'] === 'subscribe' && /^[0-9]{1,20}$/.test(challenge) && /^[0-9a-f]{64}$/.test(mac) && /^[0-9a-f]{64}$/.test(REF)) {
  ok = crypto.timingSafeEqual(Buffer.from(mac, 'hex'), Buffer.from(REF, 'hex'));   // both 32 bytes: constant time
}
return [{ json: { ok, challenge: ok ? challenge : '' } }];
```
4. **IF** `ok` → Respond 200, text `{{ $json.challenge }}`; else Respond 403, empty body.

### 4.2 POST: "estim – WhatsApp in v2"

Flow: Webhook → Signature HMAC → Compare → [invalid] 401 / [valid] Split events → Forward → Decide → 200 or 500.

1. **Webhook** POST, path `estim-wa-in-v2`, *Options → Raw Body* on, response "Using Respond to Webhook node",
   authentication none. n8n's Webhook source stores `req.rawBody` (the bytes as received, before JSON parsing) as binary
   property `data`; the parsed JSON stays in `json.body`.
2. **Crypto** "Signature HMAC": action *Hmac*, type SHA256, encoding hex, *Binary File* on, binary property `data`,
   property `computed`, credential "Meta app secret (HMAC)". The node reads the secret from the credential
   (`getCredentials('crypto')` in n8n's source) and outputs only the digest.
3. **Code** "Compare signature" (no secret here):
```js
const crypto = require('crypto');
const j = $input.first().json;
const header = String(j.headers?.['x-hub-signature-256'] ?? '').toLowerCase();
const computed = String(j.computed ?? '').toLowerCase();
let valid = false;
if (/^sha256=[0-9a-f]{64}$/.test(header) && /^[0-9a-f]{64}$/.test(computed)) {
  valid = crypto.timingSafeEqual(Buffer.from(header.slice(7), 'hex'), Buffer.from(computed, 'hex'));   // 32 bytes each
}
return [{ json: { valid, body: valid ? j.body : null } }];
```
   Format checks first, so both buffers are always 32 bytes and `timingSafeEqual` never throws; the comparison takes the
   same time wherever the bytes differ. Missing or malformed header, or a missing digest, is invalid (fail closed).
4. **IF** `valid` → Split events. Else → **Respond 401**, empty body, and stop: nothing reaches estim.
5. **Code** "Split events": one item per incoming text message and per chunk of statuses, across **all** entries,
   changes and messages (Meta can batch). Each message keeps exactly today's payload, so tenant routing (by
   `phone_number_id` from the change's own `metadata`) and estim's handling do not change.
```js
const FORWARD_STATUSES = false;   // true only once /api/public/whatsapp-status is live (rollout step 8)
const base = 'https://<estim-app>/api/public/';
const out = [], statuses = [];
const body = $input.first().json.body;
for (const entry of Array.isArray(body?.entry) ? body.entry : [])
  for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
    const v = change?.value;
    if (change?.field !== 'messages' || !v) continue;
    const phone_number_id = v.metadata?.phone_number_id;
    const contacts = Array.isArray(v.contacts) ? v.contacts : [];
    for (const m of Array.isArray(v.messages) ? v.messages : []) {
      if (typeof m?.text?.body !== 'string') continue;   // non-text: skipped as today (see incoming gaps)
      const name = contacts.find(c => c?.wa_id === m.from)?.profile?.name ?? contacts[0]?.profile?.name;
      out.push({ json: { url: base + 'receive-message', payload: {
        channel: 'wa', phone_number_id, customer_phone: m.from, customer_name: name, text: m.text.body, provider_message_id: m.id } } });
    }
    for (const s of Array.isArray(v.statuses) ? v.statuses : []) statuses.push({
      phone_number_id: String(phone_number_id ?? ''), wamid: String(s?.id ?? ''), status: String(s?.status ?? ''),
      timestamp: String(s?.timestamp ?? ''),
      key: typeof s?.biz_opaque_callback_data === 'string' ? s.biz_opaque_callback_data : null,
      error_code: Number.isInteger(s?.errors?.[0]?.code) ? s.errors[0].code : null });
  }
if (FORWARD_STATUSES)
  for (let i = 0; i < statuses.length; i += 100) out.push({ json: { url: base + 'whatsapp-status', payload: { statuses: statuses.slice(i, i + 100) } } });
return out.length ? out : [{ json: { url: null } }];
```
6. **IF** "Anything to forward" (`{{ $json.url !== null }}`). Split events returns either real items or the single
   `url: null` item, never both, so only one branch runs: false → **Respond 200** (only non-text messages, or statuses
   while forwarding is off; nothing to store); true → **HTTP Request** "Forward": `POST {{ $json.url }}`, credential
   "estim app secret", JSON body `{{ JSON.stringify($json.payload) }}`, timeout 8000 ms, *Include full response*,
   *Never error*, Retry On Fail off (Meta retries instead), *On Error: continue (regular output)* so every item reaches
   the next node through one input.
7. **Code** "Decide" (run once for all items):
```js
// Durably accepted: estim answered 2xx (stored, or a duplicate it already has). Permanent refusals are acknowledged so
// Meta does not retry them for days: 400 invalid, 404 channel not connected, 413 too large.
const PERMANENT = new Set([400, 404, 413]);
const items = $input.all().map(i => i.json);
const ack = items.length > 0 && items.every(j => (j.statusCode >= 200 && j.statusCode < 300) || PERMANENT.has(j.statusCode));
return [{ json: { ack } }];
```
8. **IF** `ack` → **Respond 200** `EVENT_RECEIVED`. Else → **Respond 500**: Meta retries the whole delivery ("retried
   immediately, then a few more times with decreasing frequency over the next 7 days" per Meta's webhook guide).
   Retried messages that estim already stored come back as duplicates, because `estim_receive` checks
   `provider_message_id` and `messages_provider_unique` enforces it, so a retry never creates a second message or AI
   job. The status route is idempotent in the same way.

**n8n-6:** measure the time from request to answer with a batch of messages; Meta's response timeout is not stated in the
pages read. If an answer is late, Meta retries and the duplicate check absorbs it.

Not copied from the live workflow: the prototype nodes and all pinned data. **Manual step for the owner (not done
here):** clear the pinned data in the live receive workflow; it holds a real customer's name and number and is only
used for manual runs.

## 5. Duplicate sends: what can repeat the same part

| Path | Can it send the same part twice? | Evidence | Covered by |
|---|---|---|---|
| Double click on Send | no: `estim_prepare_send` locks the thread and refuses while a message is `sending` | migration 20261119102557 | existing |
| Send again after a failure | new message id, so new keys; a real second send | — | Phase B (block while uncertain) |
| Edge auto-send rerun | no: `estim_prepare_auto_send` returns nothing while a reply is sending or already answers the message | migration 20261209150535 | existing |
| Channel auto-reply worker rerun | no: one dispatch per job (`dispatch_attempted_at`, reservation token) | migration 20261209150535 | existing |
| `deliverWhatsApp` | no: one `fetch`, no retry, redirects not followed | `whatsapp.ts` | existing |
| Library documents, manual attachments | no: claimed `reserved → attempted` before the request | `document-delivery.ts` | existing |
| Text part and quote PDF | not claimed today; safe only because nothing repeats a message | `document-delivery.ts` | parts plan + claim |
| n8n Retry On Fail | off on both send nodes | export | stays off in v2 |
| Manual retry of an n8n execution | **yes**: reruns with the saved input | n8n behaviour | claim; continue-on-error; rule in 3.12 |
| n8n worker restart re-running an execution | not documented by n8n; treated as possible | — | claim |
| Replay of an estim→n8n request | **yes**, by anyone with the shared secret (no nonce or timestamp) | export | claim |
| Concurrent identical requests | only through the two rows above | — | claim (row lock, one winner) |
| Meta | no idempotency key exists | Meta docs | the claim stops us sending twice; Meta itself cannot |

Conclusion: estim never repeats a key, but n8n can, so the claim stays. It is implemented as the per-part table
estim needs anyway for partial deliveries ([whatsapp-delivery-tracking.md](whatsapp-delivery-tracking.md)), so there is
one mechanism, not two.

## 6. Rollout and rollback

Gates, in order:
1. **Isolated Crypto tests (section 9) pass** with a synthetic secret. If they cannot be validated, stop and use the
   estim fallback (section 10) instead.
2. **F0, receive v2** (status forwarding off). Create the real "Meta app secret (HMAC)" credential and the reference
   value. Switch the Meta app's callback URL to v2 (or, if Meta offers it, a callback override for the test number's
   WABA first) and validate n8n-3 with real deliveries from the test phone. Rollback: point the callback URL back to v1.
   Deliveries v2 refused (401/500) are retried by Meta, so a quick rollback delays them rather than losing them.
   **Open:** whether Meta sends those retries to the URL configured at retry time.
3. PR #310 (phase A) merged and deployed.
4. **Phase B operational:** its SQL applied by Lovable and its callers deployed (`docs/channels/whatsapp-uncertain-delivery.*`,
   PR #310). Send v2 must not take production traffic before this.
5. Tracking SQL applied, routes deployed with `WHATSAPP_DELIVERY_TRACKING` on (no keys are sent yet, nothing changes).
6. Send v2 tested on the test company, including the error-code validation in 9.4, then `N8N_WA_SEND_URL` switched to v2
   in both environments (app server and Edge functions). Rollback: switch back; v1 is untouched.
7. D2 (keys and part plans in `document-delivery.ts`), coordinated with Dennis after his email, link and PDF
   attachment testing: claims become active. After it has run cleanly, a request without a key is answered 422
   `sent:false` `missing_key`.
8. `FORWARD_STATUSES = true` in receive v2.

## 7. Manual tests of the v2 workflows (test company and test number only, synthetic text)

| # | Test | Expected |
|---|---|---|
| N1 | text without key, v1 and v2 | same message on the phone; v2 answers 200 with a wamid |
| N2 | one document with caption; three documents | same as v1 (E-1) |
| N3 | wrong `x-estim-secret` | refused by the webhook, Meta not called |
| N4 | `phone_number_id` the token cannot read | 422 `sent:false`, Meta not called |
| N5 | each candidate code from 9.4 | `meta_<code>` with `sent:false` only for validated codes, else 502 |
| N6 | Meta timeout (temporarily set 3.8's timeout to 1 ms) | 502 uncertain; Complete part records `uncertain`; nothing is retried |
| N7 | same key twice, in parallel and one after the other | one Meta call; the second gets `duplicate:true` or 409 |
| N8 | status webhook for a v2 text | carries our key in `biz_opaque_callback_data`; reaches the status route |
| N9 | POST to receive v2 without signature, with a wrong one, with one over altered bytes | 401, nothing forwarded |
| N10 | GET with wrong verify token / right token | 403 / the challenge; no saved execution either way |
| N11 | a text from the test phone through receive v2 | arrives in the Inbox as today, routed to the test company |
| N12 | estim unreachable (temporarily wrong forward URL in a test copy) | 500 to the sender of the request; after the fix, the retried delivery arrives once |
| N13 | one webhook with three text messages (synthetic, sent with a valid synthetic signature to the test copy) | three messages in estim |
| N14 | rollback of both URLs | v1 sends and receives as before |

## 8. Open points to verify before building

- **n8n-1:** a Member can create and use a Crypto credential.
- **n8n-2:** the Crypto node hashes the exact raw bytes with this workflow's binary mode ("separate").
- **n8n-3:** the signature of a real Meta delivery matches (Meta's guide says only "the JSON payload").
- **n8n-4:** no secret or token appears in exports or saved executions.
- **n8n-5:** two workflows on one path with different methods.
- **n8n-6:** answer time for batches.
- **V-2:** header name of the "estim app secret" credential.
- **E-1:** payload equivalence with the v1 WhatsApp nodes.
- Whether Meta offers a per-WABA callback override for a staged switch.

## 9. Testing Crypto credentials in an isolated workflow (synthetic data only)

Nothing here touches the live workflows, Meta, estim or real secrets. Use a synthetic secret and synthetic payloads;
delete everything afterwards.

### 9.1 Prepare on your own machine
1. Create a synthetic secret and token (never reuse them anywhere):
   `openssl rand -hex 32` → `TEST_SECRET`; `openssl rand -hex 24` → `TEST_TOKEN`.
2. Create payload files with an editor that saves exactly what you type (UTF-8, no BOM):
   - `p1.json`: `{"object":"whatsapp_business_account","entry":[{"changes":[{"field":"messages","value":{"metadata":{"phone_number_id":"100000000000001"},"messages":[{"from":"46700000001","id":"wamid.TEST-0001","type":"text","text":{"body":"Hej"}}]}}]}]}`
   - `p2.json`: the same with body `"Går det bra på tisdag? 👍"` written literally (multi-byte UTF-8).
   - `p3.json`: the same with body `"Går det bra"` written with the escape (different bytes, same JSON value as p2's start).
   - `p4.json`: `p1.json` pretty-printed with spaces, line breaks and a different key order.
   - `p5.json`: about 1 MB (for example p1 with a 1 MB text body of synthetic characters).
3. For each file compute the expected signature over its exact bytes:
   `openssl dgst -sha256 -hmac "$TEST_SECRET" -r p1.json | cut -d' ' -f1` → `SIG1`, and so on.
4. Compute the reference value for the verify-token test:
   `printf %s "$TEST_TOKEN" | openssl dgst -sha256 -hmac "$TEST_SECRET" -r | cut -d' ' -f1` → `TEST_REF`.

### 9.2 Build the test workflows in n8n
1. *Credentials → Create → Crypto*, name "TEST synthetic HMAC", *Hmac Secret* = `TEST_SECRET`. Save. (n8n-1: if a
   Member cannot create it, stop and report.)
2. New workflow "TEST – Meta signature", settings: binary mode "separate" (as the receive workflow), executions saved
   (needed to inspect them in 9.3 step 6). Build 4.2 steps 1–4 with path `test-meta-sig-<random>` and the test
   credential; after the IF put Respond 200 `{"valid":true}` and Respond 401.
3. New workflow "TEST – Meta verify", built as 4.1 with path `test-meta-verify-<random>`, `REF = TEST_REF`, the test
   credential, and execution saving **off** as specified.
4. Activate both (production URLs) or use *Listen for test event*.

### 9.3 Run the checks (signature)
Always send with `--data-binary` (keeps bytes and line breaks exactly):
`curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Content-Type: application/json' -H "X-Hub-Signature-256: sha256=$SIG1" --data-binary @p1.json https://<n8n-host>/webhook/test-meta-sig-<random>`

| # | Send | Expected | Proves |
|---|---|---|---|
| 1 | p1 … p5 each with its own signature | 200 | HMAC is right, including UTF-8, escapes, whitespace and size (n8n-2) |
| 2 | p4 with the signature of a compact re-serialization of p4 (`jq -c . p4.json` signed separately) | 401 | the node hashes the received bytes, not re-serialized JSON |
| 3 | p3 with p2's signature, and p2 with p3's | 401 | escaped and literal characters are different bytes |
| 4 | p1 with one byte changed after signing | 401 | tampering is detected |
| 5 | no header; `sha256=` with 63 or 65 hex characters; `sha1=` header only; uppercase hex of the right value | 401, 401, 401, 200 | fail closed; uppercase accepted by design |
| 6 | p1 signed with another random secret | 401 | the credential's secret is used |

Then inspect the saved executions and an export (n8n-4):
- Open each node's output in the executions: the Crypto node shows only `computed`; no node shows `TEST_SECRET`.
- *Download* the workflow JSON and search it for `TEST_SECRET` and `TEST_TOKEN`: neither may appear; the credential is
  referenced only by id and name.
- Constant time: confirm by review that the comparison is the `timingSafeEqual` call in "Compare signature" on two
  32-byte buffers after format checks (a timing measurement over the internet cannot show it).

### 9.4 Run the checks (verify token and error codes)
Verify token:
- `curl "https://<n8n-host>/webhook/test-meta-verify-<random>?hub.mode=subscribe&hub.verify_token=$TEST_TOKEN&hub.challenge=1234567890"` → 200, body `1234567890`.
- Wrong token, missing token, `hub.mode=unsubscribe`, non-numeric challenge → 403.
- The executions list of "TEST – Meta verify" stays empty, and its export contains neither `TEST_TOKEN` nor `TEST_SECRET`.

Error codes (send v2 test copy, test number, synthetic text, only after the signature tests pass): trigger each
candidate in 3.9 that can be triggered safely, record Meta's HTTP status, `error.code` and body, and confirm on the test
phone that no message arrives and that no status webhook for it follows within 24 hours. Only a code that passes is
added to `REFUSED_CODES`, with the date and evidence noted in this document. The authorization codes that cannot be
triggered reliably stay uncertain.

### 9.5 Clean up
Deactivate and delete both test workflows and the "TEST synthetic HMAC" credential; delete the local secret, token and
payload files.

## 10. Fallback: signature check in estim (only if section 9 fails)

A WhatsApp-only estim route receives the raw body (base64) and the signature header from n8n, protected by the existing
"estim app secret" header, checks HMAC-SHA256 with a `META_APP_SECRET` stored in Lovable's secrets using
`timingSafeEqual`, and answers only `{valid}`; the verify token is checked the same way against a stored HMAC reference.
No new service. Trade-off: the payload reaches estim before it has been authenticated (it is not stored or processed
there before the check), which is weaker than rejecting in n8n, so it is used only if the native route cannot be
validated.
