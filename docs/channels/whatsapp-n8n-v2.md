# WhatsApp n8n v2: send (phase D1) and receive (phase F0)

Proposal, part of #309. Nothing here is built or switched on. The operational workflows ("estim – skicka WhatsApp" for
sending, the Meta webhook workflow for receiving) stay exactly as they are; everything below describes **isolated v2
copies** at new webhook paths. The estim side (parts, claims, statuses) is in
[whatsapp-delivery-tracking.md](whatsapp-delivery-tracking.md); problems on the incoming side that are outside D and F
are in [whatsapp-incoming-gaps.md](whatsapp-incoming-gaps.md).

All examples use synthetic data: sender `100000000000001`, customer `46700000001`, wamid `wamid.TEST-0001`, message id
`00000000-0000-4000-8000-000000000001`. No exported workflow, test or document may contain real customer names or
numbers, credential ids, secrets or the companies' real `phone_number_id` values.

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

## 2. Secrets in n8n

Secrets are never typed into a node, because node parameters are part of every workflow export.

| Secret | Use | Where |
|---|---|---|
| Meta App Secret | HMAC of incoming webhooks | n8n Variable `META_APP_SECRET`, or an External Secret (`$secrets.<vault>.META_APP_SECRET`) where the plan has it |
| Verify token | Meta's GET verification | n8n Variable `META_VERIFY_TOKEN` (random, ≥ 32 characters), same rule |
| estim shared secret | header to estim and from estim | existing "estim app secret" header credential (unchanged) |
| WhatsApp access token | Meta calls | existing WhatsApp credential (unchanged) |

Variables are referenced as `$vars.NAME`; only the name appears in an export. **Dependency V-1:** confirm that the n8n
Cloud plan offers Variables or External Secrets. If it offers neither, stop here and decide: Code nodes cannot read
credentials, and a secret inside a node is not acceptable.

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
response*, *Never error*, **Retry On Fail off**, *On Error: continue (using error output)*. Without a key the flow goes
straight to 3.8, exactly like v1 (needed until estim sends keys, see the rollout).

**Claim decision** (Switch on `statusCode` 200 and `body.result`):

| Result | Meaning | Answer to estim (Meta not called by this execution) |
|---|---|---|
| `claimed` | first and only claim | continue to 3.8 |
| `accepted` | an earlier execution already sent this part | 200 `{ok:true, message_id:<stored wamid>, phone_number_id, duplicate:true}` |
| `dispatching`, `uncertain` | an earlier execution may have sent it | 409 `{ok:false, reason:"claim_<result>"}` → estim: uncertain |
| `refused`, `unknown`, `mismatch`, `closed` | nothing may be sent for this key | 409 `{ok:false, sent:false, reason:"claim_<result>"}` |
| error output, non-200 | estim unreachable or flag off | 503 `{ok:false, sent:false, reason:"claim_unavailable"}` |

### 3.8 Meta send (HTTP Request)
`POST {{ $json.url }}`, authentication *Predefined credential type → WhatsApp API* (the existing WhatsApp credential, as
the lookup node already does), JSON body `{{ JSON.stringify($json.payload) }}`, timeout 15000 ms (below estim's 20 s),
*Include full response*, *Never error*, **Retry On Fail off**, *On Error: continue (using error output)*. Both outputs go
to 3.9. Never configure retries here: Meta has no idempotency key, so a retry after a timeout can send twice.

### 3.9 Classify (Code)
Meta documents that error handling must use the error **code**, not the HTTP status, and documents nothing about
whether a message went out when a call fails or times out. The rule is therefore: definite failure only for codes whose
documented meaning is that the request itself was rejected (authorization, invalid request, throttling), only with a 4xx
answer and only without a wamid. Everything else is uncertain.

```js
// Codes from Meta's Cloud API error table (fetched 2026-12-10) whose meaning is "request rejected".
const REJECTED = new Set([0, 3, 4, 10, 100, 190, 80007, 130429, 131005, 131008, 131009, 131021, 131051, 131056]);
const r = $input.first().json;                 // full response, or the error output (no statusCode)
const status = Number(r.statusCode);
const body = r.body && typeof r.body === 'object' ? r.body : {};
const wamid = body.messages?.[0]?.id;
const code = Number.isInteger(body.error?.code) ? body.error.code : null;
let outcome = 'uncertain';
if (status >= 200 && status < 300 && typeof wamid === 'string' && wamid.length > 0 && wamid.length <= 512) outcome = 'accepted';
else if (status >= 400 && status < 500 && wamid === undefined && code !== null && (REJECTED.has(code) || (code >= 200 && code <= 299))) outcome = 'refused';
return [{ json: { outcome, wamid: outcome === 'accepted' ? wamid : null, code } }];
```

| Code(s) | Meta's description (abridged) | Outcome |
|---|---|---|
| 0, 190, 3, 10, 200–299, 131005 | authentication, expired token, missing permission | refused |
| 100, 131008, 131009, 131021, 131051 | unsupported/missing/invalid parameter, same sender and recipient, unsupported type | refused |
| 4, 80007, 130429, 131056 | rate or throughput limit reached | refused |
| 1, 2, 131000, 131016, 133004, 135000 | unknown error, downtime, service temporarily unavailable | uncertain |
| 131026, 131047, 131048, 131049, 131042, 131052, 131053 | delivery, 24-hour window, spam limit, ecosystem, payment, media errors (also reported asynchronously as `failed`) | uncertain |
| 368, 130497, 131031, 131037, 131045, 131057, 133010, 130472 | account, policy, registration, maintenance, experiment | uncertain |
| any code with 5xx, no code, timeout, network error, 2xx without wamid | | uncertain |

A 2xx with `message_status` `held_for_quality_assessment` or `paused` is still `accepted` (there is a wamid); the
status webhooks settle what happened. **Decision needed:** this list is our reading of Meta's descriptions; Meta does not
state which codes are synchronous or whether nothing was sent. Removing codes from `REJECTED` is always safe.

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
node would skip the claim. Error outputs on every external call keep the Meta node from ever being the failed node.

## 4. Receive v2 (`estim-wa-in-v2`)

Flow: GET → Verify token → Respond. POST → Verify signature → [invalid] 401, stop / [valid] Respond 200 → existing
text branch (unchanged) and new status branch.

### 4.1 Webhook GET + Verify token (Code)
```js
const crypto = require('crypto');
const q = $input.first().json.query ?? {};
const expected = $vars.META_VERIFY_TOKEN;
const challenge = String(q['hub.challenge'] ?? '');
let ok = false;
if (typeof expected === 'string' && expected.length >= 32 && q['hub.mode'] === 'subscribe' && /^[0-9]{1,20}$/.test(challenge)) {
  const a = crypto.createHash('sha256').update(String(q['hub.verify_token'] ?? '')).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  ok = crypto.timingSafeEqual(a, b);           // equal-length digests: constant time for any input length
}
return [{ json: { ok, challenge: ok ? challenge : '' } }];
```
If `ok` → Respond 200, text `{{ $json.challenge }}`; else Respond 403, empty body.

### 4.2 Webhook POST
*Options → Raw Body* on, response mode "Using Respond to Webhook node". **V-3:** confirm on n8n Cloud that the raw bytes
arrive as binary property `data` with binary mode "separate".

### 4.3 Verify signature (Code)
Meta signs the payload with the App Secret and sends `X-Hub-Signature-256: sha256=<hex>`. The HMAC is computed over the
raw bytes as received (never over re-serialized JSON), and the body that continues is parsed **from those same bytes**.
```js
const crypto = require('crypto');
const item = $input.first();
const secret = $vars.META_APP_SECRET;
const header = String(item.json.headers?.['x-hub-signature-256'] ?? '');
let valid = false, body = null;
if (typeof secret === 'string' && secret.length >= 16 && /^sha256=[0-9a-f]{64}$/.test(header)) {
  const raw = await this.helpers.getBinaryDataBuffer(0, 'data');
  const expected = crypto.createHmac('sha256', secret).update(raw).digest();
  const given = Buffer.from(header.slice(7), 'hex');
  valid = given.length === expected.length && crypto.timingSafeEqual(given, expected);
  if (valid) { try { body = JSON.parse(raw.toString('utf8')); } catch { valid = false; } }
}
return [{ json: { valid, body } }];
```
Missing secret, missing or malformed header, or a mismatch all fail closed. **V-4:** confirm that `crypto` is allowed in
Code nodes on the plan; if not, the HMAC can come from the Crypto node (secret as `{{ $vars.META_APP_SECRET }}`), with
the comparison kept in a Code node using a constant-time loop.

### 4.4 Gate
IF `{{ $json.valid }}` is true → **Respond 200** `EVENT_RECEIVED` immediately (keeps today's fast answer to Meta), then
both branches below. Else → **Respond 401** and stop: nothing is forwarded to estim. Meta retries non-200 deliveries
(Meta's docs say for up to 7 days on the WhatsApp page and 36 hours on the generic Graph page), so a wrong secret during
rollout delays messages rather than losing them, as long as the rollback is quick.

### 4.5 Text branch
The existing **Filter** and **HTTP Request** nodes, copied with unchanged parameters. They read `$json.body…`, which the
verify node keeps. Batch handling and loss are documented separately ([whatsapp-incoming-gaps.md](whatsapp-incoming-gaps.md)).

### 4.6 Status branch (disabled until the estim route is live)
Code "Split statuses":
```js
const out = [];
const body = $input.first().json.body;
for (const entry of Array.isArray(body?.entry) ? body.entry : [])
  for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
    const v = change?.value;
    if (change?.field !== 'messages' || !v) continue;
    const phone_number_id = String(v.metadata?.phone_number_id ?? '');
    for (const s of Array.isArray(v.statuses) ? v.statuses : []) out.push({
      phone_number_id, wamid: String(s?.id ?? ''), status: String(s?.status ?? ''), timestamp: String(s?.timestamp ?? ''),
      key: typeof s?.biz_opaque_callback_data === 'string' ? s.biz_opaque_callback_data : null,
      error_code: Number.isInteger(s?.errors?.[0]?.code) ? s.errors[0].code : null,
    });
  }
const chunks = [];
for (let i = 0; i < out.length; i += 100) chunks.push({ json: { statuses: out.slice(i, i + 100) } });
return chunks;
```
Recipient numbers, pricing and conversation data are not forwarded. Then HTTP Request
`POST https://<estim-app>/api/public/whatsapp-status`, credential "estim app secret", JSON body `{{ JSON.stringify($json) }}`,
timeout 10000 ms, Retry On Fail 3 × 5 s (the route is idempotent), *On Error: continue*.

### 4.7 Not copied
The prototype nodes and all pinned data. **Manual step for you (not done here):** clear the pinned data in the live
receive workflow, since it holds a real customer's name and number; pinned data is only used for manual runs, so this
does not change production behaviour.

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
| Manual retry of an n8n execution | **yes**: reruns with the saved input | n8n behaviour | claim; error outputs; rule in 3.12 |
| n8n worker restart re-running an execution | not documented by n8n; treated as possible | — | claim |
| Replay of an estim→n8n request | **yes**, by anyone with the shared secret (no nonce or timestamp) | export | claim |
| Concurrent identical requests | only through the two rows above | — | claim (row lock, one winner) |
| Meta | no idempotency key exists | Meta docs | the claim stops us sending twice; Meta itself cannot |

Conclusion: estim never repeats a key, but n8n can, so the claim stays. It is implemented as the per-part table
estim needs anyway for partial deliveries ([whatsapp-delivery-tracking.md](whatsapp-delivery-tracking.md)), so there is
one mechanism, not two.

## 6. Rollout and rollback

Gates, in order:
1. **F0 first (security):** receive v2 with the status branch disabled. Test with the test number (section 7). Switch
   the Meta app's callback URL to v2 (or, if available, a callback override for the test number's WABA first).
   Rollback: point the callback URL back to v1.
2. PR #310 (phase A) merged and deployed.
3. **Phase B operational:** its SQL applied by Lovable and its callers deployed (see
   [whatsapp-uncertain-delivery.md](whatsapp-uncertain-delivery.md), PR #310). Send v2 must not take production traffic
   before this.
4. Tracking SQL applied, routes deployed with `WHATSAPP_DELIVERY_TRACKING` on (no keys are sent yet, nothing changes).
5. Send v2 tested on the test company, then `N8N_WA_SEND_URL` switched to v2 in both environments (app server and Edge
   functions). Rollback: switch back; v1 is untouched.
6. D2 (keys and part plans in `document-delivery.ts`, with Dennis) deployed: claims become active.
7. After D2 has run cleanly, change the "has key" branch so a request without a key is answered 422 `sent:false`
   `missing_key`.
8. Enable the status branch in receive v2.

## 7. Manual tests (you, test company and test number only, synthetic text)

| # | Test | Expected |
|---|---|---|
| N1 | text without key, v1 and v2 | same message on the phone; v2 answers 200 with a wamid |
| N2 | one document with caption; three documents | same as v1 (E-1) |
| N3 | wrong `x-estim-secret` | refused by the webhook, Meta not called |
| N4 | `phone_number_id` the token cannot read | 422 `sent:false`, Meta not called |
| N5 | invalid recipient (synthetic) | `meta_<code>` with `sent:false` only for a code in `REJECTED`, else 502 |
| N6 | Meta timeout (temporarily set 3.8's timeout to 1 ms) | 502 uncertain; Complete part records `uncertain` |
| N7 | same key twice, in parallel and one after the other | one Meta call; the second gets `duplicate:true` or 409 |
| N8 | status webhook for a v2 text | carries our key in `biz_opaque_callback_data`; reaches the status route |
| N9 | POST to receive v2 without signature, with a wrong one, with one over altered bytes | 401, nothing forwarded |
| N10 | GET with wrong verify token | 403; right token returns the challenge |
| N11 | a text from the test phone through receive v2 | arrives in the Inbox as today |
| N12 | rollback of both URLs | v1 sends and receives as before |

## 8. Open points to verify before building

V-1 Variables or External Secrets on the plan. V-2 header name of the "estim app secret" credential. V-3 raw body
option on n8n Cloud. V-4 `crypto` in Code nodes. E-1 payload equivalence with the v1 WhatsApp nodes. Whether Meta
offers a per-WABA callback override for a staged switch.
