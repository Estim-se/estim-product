# WhatsApp n8n v2: send (phase D1) and receive (phase F0)

Proposal, part of #309. Nothing here is built or switched on. The two operational workflows, **"Estim – WhatsApp
Send"** (path `estim-wa-send`) and **"Estim – WhatsApp Receive"** (path `WhatsAppVerificationTAM`, GET and POST), are
**improved in place after testing**: same workflows, same production webhook URLs. "v2" below means the improved version
of an existing workflow, never a new one. All tests run in the existing temporary HMAC test workflow, which is deleted
after implementation and validation. No other workflows are created. The estim side (parts, claims, statuses) is in
[whatsapp-delivery-tracking.md](whatsapp-delivery-tracking.md); problems on the incoming side that remain open are in
[whatsapp-incoming-gaps.md](whatsapp-incoming-gaps.md).

All examples use synthetic data: sender `100000000000001`, customer `46700000001`, wamid `wamid.TEST-0001`, message id
`00000000-0000-4000-8000-000000000001`. No exported workflow, test or document may contain real customer names or
numbers, credential ids, secrets or the companies' real `phone_number_id` values.

Constraints decided on 2026-12-10: no n8n subscription upgrade (so no Variables or External Secrets); no additional permanent
workflows; secrets live only in n8n Credentials; estim's backend is used for signature checks only if the native n8n route cannot be validated
(section 9); WhatsApp, SMS and the automatic-reply settings are not changed.

## 1. What the operational workflows do today (from the exports of 2026-12-10)

### Send ("estim – skicka WhatsApp", path `estim-wa-send`)

| Node | What it does | Keep in v2 |
|---|---|---|
| Webhook | POST, header auth with the "estim app secret" credential, answers through Respond nodes | yes, path unchanged |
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
  parameter; how its execution is kept out of n8n's history is decision D-1 (section 4).
- **Verify token reference value:** `REF = HMAC-SHA256(App Secret, verify token)` in hex, computed once on your own
  machine. It is safe in a Code node and in exports: it is neither the secret nor the token, and neither can be derived
  from it. The workflow computes the same HMAC of the token Meta sends, using the Crypto credential, and compares.
- The webhook signature header itself is not secret (it is valid only for that exact body).

## 3. Send workflow ("Estim – WhatsApp Send", path `estim-wa-send` unchanged)

Flow:
Webhook → Lookup sender → If1 → Edit Fields → Build Meta request → [has key] Claim part → Claim decision → Meta send
→ Classify → [has key] Complete part → Respond.

### 3.1 Webhook
The existing node, unchanged: POST, header auth "estim app secret", response mode "Using Respond to Webhook
node", path `estim-wa-send`. **V-2:** confirm the credential's header name is `x-estim-secret` (estim sends that header).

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

## 4. Receive workflow ("Estim – WhatsApp Receive", URL unchanged)

The existing receive workflow keeps its production URL and both webhook nodes on the path `WhatsAppVerificationTAM`:
GET for Meta's verification and POST for deliveries. The changes below are added to it in place after testing.

**Decision D-1 (open):** the GET query carries the verify token, and n8n saves execution data per workflow, not per
webhook. The options are:
1. Turn off *Save successful production executions* for the receive workflow. Incoming customer messages also stop
   being kept in n8n's history, which is a privacy gain but leaves less to debug. Failed executions are still saved,
   so the GET branch is built so that it cannot fail.
2. Keep saving on, and delete the GET execution by hand after each verification. Meta verifies only when someone
   re-saves the callback in its dashboard, and the production URL does not change, so this is rare.

### 4.1 GET (existing webhook node, path unchanged)

The verify token is used only when Meta (re)verifies the callback. Rules:
- Choose a random token of 32–64 characters from `A–Z a–z 0–9` (no characters that need URL escaping). Keep it only in
  a password manager and Meta's dashboard, and enter it in Meta only when the callback is next re-verified (a Meta
  setting, changed later and only with approval).
- n8n never stores the token. It stores `REF`, the HMAC-SHA256 of the token under the App Secret (section 2), which is
  safe in a node and in exports.
- Never use *Listen for test event* with the real token: the editor would display it. Saved executions follow D-1.

Compute `REF` on your own machine with the same key handling as the Crypto node (the credential's secret string as
UTF-8 bytes):
```powershell
$secret = Read-Host 'App Secret'; $token = Read-Host 'Verify token'
$h = [System.Security.Cryptography.HMACSHA256]::new([Text.Encoding]::UTF8.GetBytes($secret))
(($h.ComputeHash([Text.Encoding]::UTF8.GetBytes($token))) | ForEach-Object { $_.ToString('x2') }) -join ''
```

Nodes:
1. **Webhook** GET (the existing node, path `WhatsAppVerificationTAM`), response "Using Respond to Webhook node", authentication none.
2. **Crypto** "Token HMAC": action *Hmac*, type SHA256, encoding hex, value `{{ String($json.query['hub.verify_token'] ?? '') }}`,
   property `token_mac`, credential "Meta app secret (HMAC)".
3. **Code** "Check token" (no secret here):
```js
const crypto = require('crypto');
const REF = '<64 lowercase hex characters, computed as above>';
const j = $input.first().json;
const q = j.query ?? {};
const mac = typeof j.token_mac === 'string' ? j.token_mac.toLowerCase() : '';
const challenge = typeof q['hub.challenge'] === 'string' ? q['hub.challenge'] : '';
let ok = false;
if (q['hub.mode'] === 'subscribe' && /^[0-9]{1,32}$/.test(challenge) && /^[0-9a-f]{64}$/.test(mac) && /^[0-9a-f]{64}$/.test(REF)) {
  ok = crypto.timingSafeEqual(Buffer.from(mac, 'hex'), Buffer.from(REF, 'hex'));   // two 32-byte buffers: constant time
}
return [{ json: { ok, challenge: ok ? challenge : '' } }];
```
   A repeated query parameter arrives as an array, fails the `typeof … === 'string'` checks and is refused. Comparing the
   HMACs (not the tokens) means the comparison time never depends on the token's length or content.
4. **IF** `ok` → **Respond 200**, *Respond With: Text*, body `{{ $json.challenge }}`. Else → **Respond 403**, empty body.

### 4.2 POST (existing webhook node, path unchanged)

Flow: the raw bytes are authenticated before anything is parsed.
```
Webhook (Raw Body) ─┬─> Crypto "Signature HMAC" ─> Merge input 1
                    └──────────────────────────> Merge input 2
Merge ─> Code "Verify signature" ─> IF valid ─┬─ no  ─> Respond 401 (stop)
                                              └─ yes ─> Code "Parse authenticated bytes" ─> IF parsed
IF parsed ─┬─ no  ─> Respond 400 ─> Stop and Error
           └─ yes ─> Split events ─> Forward ─> Decide ─> Respond 200 or 500
```

Verified on 2026-12-10 on n8n Cloud 2.49.7 with a Member account (synthetic secret and payload, no upgrade, Variables or
External Secrets):
- Crypto credentials hold the HMAC secret.
- The Webhook's *Raw Body* exposes the raw request bytes as binary property `data`.
- The Crypto node computes HMAC-SHA256 over that binary with hex output, and the result matched an independent
  PowerShell HMAC-SHA256 of the same bytes.
- The Crypto node keeps the request's JSON (headers) but **drops the binary**. A Merge node restores it (below). After
  the Merge, a Code node read the binary (`getBinaryDataBuffer`), and its length and unkeyed SHA-256 matched the sent
  payload.
- `require('crypto')` works in Code nodes. `timingSafeEqual` returned true for equal and false for different 32-byte
  buffers, and threw on a length mismatch.
- The full signature check (steps 1–5 below) accepted a valid signature and rejected an incorrect, missing, malformed
  or repeated signature and a tampered body (section 9.3, verified results).

1. **Webhook** POST (the existing node): *Options → Raw Body* on, response "Using Respond to Webhook node" (today it
   answers on receipt), authentication none. Its output goes to both the Crypto node and Merge input 2.
2. **Crypto** "Signature HMAC": action *Hmac*, type SHA256, encoding hex, *Binary File* on, binary property `data`,
   property `signature`, credential "Meta app secret (HMAC)". Outputs only the digest; the secret stays in the
   credential. Its output goes to Merge input 1.
3. **Merge** (verified configuration): *Mode* Combine, *Combine By* Position, *Number of Inputs* 2. Input 1 is the
   Crypto output (headers, `signature`), input 2 the Webhook output (headers, binary `data`). The webhook always yields
   exactly one item, so the positions always pair the digest with the bytes it was computed from.
4. **Code** "Verify signature" (*Run Once for All Items*; no secret here, nothing parsed; this exact code passed the
   signature tests in 9.3). `signature` is the HMAC the Crypto node computed, not the request header:
```js
const crypto = require('crypto');
const item = $input.first();
// n8n lower-cases header names; a repeated header arrives joined with ", " (or as an array) and fails the pattern.
const header = item.json.headers?.['x-hub-signature-256'];
const given = typeof header === 'string' ? /^sha256=([0-9a-fA-F]{64})$/.exec(header) : null;
const digest = typeof item.json.signature === 'string' && /^[0-9a-fA-F]{64}$/.test(item.json.signature)
  ? item.json.signature.toLowerCase() : null;
let reason = 'ok';
if (header === undefined) reason = 'missing';
else if (!given) reason = 'malformed';
else if (!digest) reason = 'no_digest';
else if (!crypto.timingSafeEqual(Buffer.from(given[1].toLowerCase(), 'hex'), Buffer.from(digest, 'hex'))) reason = 'mismatch';
return [{ json: { valid: reason === 'ok', reason }, binary: item.binary }];
```
   Header rules, all fail closed:

   | Header | `reason` |
   |---|---|
   | absent, or only `X-Hub-Signature` (SHA-1) | `missing` (only SHA-256 is accepted) |
   | empty, `sha256=` alone, not exactly 64 hex characters, non-hex, inner spaces, other prefix or casing of `sha256=` | `malformed` |
   | sent twice, in any order and even when both copies are correct (verified, tests S5a–S5c) | `malformed` |
   | well-formed but different from the computed HMAC | `mismatch` |
   | well-formed and equal, hex in upper or lower case | `ok` |

   Constant time: the format checks depend only on the header (public) and the digest's format, never on the secret.
   The only comparison of secret-derived values is `crypto.timingSafeEqual` on two 32-byte buffers, reached after the
   format checks, so it never throws and its time does not depend on where the values differ. `reason` stays in the
   execution for the owner and is never returned to the caller. No other comparison method is used.
5. **IF** `valid` → no: **Respond 401**, empty body, stop. Nothing is parsed and nothing reaches estim.
6. **Code** "Parse authenticated bytes": reached only after the signature matched, and reads the same binary:
```js
const item = $input.first();
const raw = await this.helpers.getBinaryDataBuffer(0, 'data');
let parsed = null;
try {
  const text = raw.toString('utf8');
  // Strict UTF-8: invalid sequences would be replaced on decoding, so the round trip would not reproduce the bytes.
  if (Buffer.from(text, 'utf8').equals(raw)) parsed = JSON.parse(text);   // a BOM or trailing garbage fails to parse
} catch { parsed = null; }
const ok = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
return [{ json: { parsed: ok, body: ok ? parsed : null } }];
```
7. **IF** `parsed` → no: **Respond 400**, empty body, then **Stop and Error** "authentic payload is not a UTF-8 JSON
   object", so it shows as a failed execution for the owner. Yes → Split events, which reads `$json.body`, the object
   parsed from the authenticated bytes.

8. **Code** "Split events": one item per incoming text message and per chunk of statuses, across **all** entries,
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
9. **IF** "Anything to forward" (`{{ $json.url !== null }}`). Split events returns either real items or the single
   `url: null` item, never both, so only one branch runs: false → **Respond 200** (only non-text messages, or statuses
   while forwarding is off; nothing to store); true → **HTTP Request** "Forward": `POST {{ $json.url }}`, credential
   "estim app secret", JSON body `{{ JSON.stringify($json.payload) }}`, timeout 8000 ms, *Include full response*,
   *Never error*, Retry On Fail off (Meta retries instead), *On Error: continue (regular output)* so every item reaches
   the next node through one input.
10. **Code** "Decide" (run once for all items):
```js
// Durably accepted: estim answered 2xx (stored, or a duplicate it already has). Permanent refusals are acknowledged so
// Meta does not retry them for days: 400 invalid, 404 channel not connected, 413 too large.
const PERMANENT = new Set([400, 404, 413]);
const items = $input.all().map(i => i.json);
const ack = items.length > 0 && items.every(j => (j.statusCode >= 200 && j.statusCode < 300) || PERMANENT.has(j.statusCode));
return [{ json: { ack } }];
```
11. **IF** `ack` → **Respond 200** `EVENT_RECEIVED`. Else → **Respond 500**: Meta retries the whole delivery ("retried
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

Both workflows are changed in place; their production webhook URLs never change, so neither estim's
`N8N_WA_SEND_URL` nor Meta's callback URL is touched.

**Backup before every production edit:** clear the workflow's pinned data, then *Download* it and keep the file
privately (it holds credential names, no secrets). Rollback means restoring that file into the same workflow; its
webhook paths, and so its URLs, stay the same. n8n's own version history is not relied on.

Gates, in order:
1. **Security tests pass** in the temporary test workflow (section 9). If any fails, stop and report.
2. **Receive workflow** (status forwarding off): signature check, durable acknowledgement and batch handling, in one
   edit. Then a text from the test phone. Rollback if that message does not arrive. **Decision D-2 (open):**
   - **Enforce at once:** the 401 is active from the first delivery. If real Meta signatures did not match (n8n-3),
     deliveries would be refused until rollback. Meta retries refused deliveries ("over the next 7 days"), and the
     URL stays the same, so they arrive once the backup is restored: delayed, not lost.
   - **Record first:** for a short window, record the verdict but forward as today. This adds no risk compared with
     today, but forwards unauthenticated requests during that window.
3. PR #310 (phase A) merged and deployed.
4. **Phase B operational:** its SQL applied by Lovable and its callers deployed (`docs/channels/whatsapp-uncertain-delivery.*`,
   PR #310). The send workflow's new classification must not go live before this.
5. Tracking SQL applied, routes deployed with `WHATSAPP_DELIVERY_TRACKING` on (no keys are sent yet, nothing changes).
6. **Send workflow** changed in place (3.4 to 3.12), after its steps were tested in the temporary test workflow
   (including the error-code validation in 9.5). Rollback: restore the backup.
7. D2 (keys and part plans in `document-delivery.ts`), coordinated with Dennis after his email, link and PDF
   attachment testing: claims become active. After it has run cleanly, a request without a key is answered 422
   `sent:false` `missing_key`.
8. `FORWARD_STATUSES = true` in the receive workflow.
9. Delete the temporary test workflow and its synthetic test credential.

## 7. Tests after each in-place change (test company and test number only, synthetic text)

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
| N12 | estim unreachable (temporarily wrong forward URL in the temporary test workflow) | 500 to the sender of the request; after the fix, the retried delivery arrives once |
| N13 | one webhook with three text messages (synthetic, sent with a valid synthetic signature to the temporary test workflow) | three messages in estim |
| N14 | restore of each backup | the previous version sends and receives as before |

## 8. Open points to verify before building

Confirmed on 2026-12-10 (n8n Cloud 2.49.7, Member account, synthetic data, no upgrade):
- **n8n-1:** a Member can create and use a Crypto credential with an HMAC secret.
- **n8n-2:** *Raw Body* exposes the request bytes as binary `data`. The Crypto node's HMAC-SHA256 over it (Binary
  File, hex) matches an independent PowerShell HMAC of the same bytes.
- **A-1:** the Crypto node keeps JSON and headers but drops the binary. The Merge in 4.2 (Combine, By Position, 2
  inputs) restores it, and a Code node reads it with `getBinaryDataBuffer`: its length and SHA-256 matched the
  payload.
- **A-2:** `require('crypto')` and `timingSafeEqual` work in Code nodes.
- **Signature validation** (section 9.3, verified results): valid accepted; incorrect, missing, malformed and
  repeated headers (both orders, and two identical correct copies) and a tampered body rejected with 401. Native
  Crypto credentials, the raw binary, HMAC-SHA256 and `crypto.timingSafeEqual` work without an n8n upgrade, so the
  estim fallback in section 10 is not needed for the signature check.

Remaining requirements, all in the existing temporary test workflow before any production edit (rollout gate 1):
- **Authenticated raw-body parsing** (4.2 steps 6–7): the parse node reads only the bytes that passed the signature
  check and accepts only strict UTF-8 holding a JSON object. Tests: S1 for p2–p5 (UTF-8, escapes, whitespace, 1 MB),
  S9 and S10 (the received bytes are hashed, not re-serialized JSON), S11 (authentic but unusable bodies → 400 and a
  failed execution), S12 (an unsigned body is never parsed), S13 (execution trace).
- **GET verification** (4.1): `hub.mode=subscribe`, the token compared as HMACs with `timingSafeEqual` against `REF`,
  a digits-only challenge returned as plain text, everything else 403. Tests G1–G7, together with decision D-1.
- **Signature variants not reported one by one:** upper-case hex (S2, expected 200), only the SHA-1 header (expected
  `missing`), and each malformed variant in S4. Low risk, because the code tested is the same; confirm them in the
  same run as the parse tests.
- **Leak checks S14 (n8n-4) and the constant-time review S15.**

Still open beyond the tests:
- **n8n-3:** the signature of a real Meta delivery matches (Meta's guide says only "the JSON payload"). Only a real
  delivery can show this: gate 2 and decision D-2.
- **n8n-6:** answer time for batches.
- **D-1:** where the GET execution data goes.
- **V-2:** header name of the "estim app secret" credential.
- **E-1:** payload equivalence between the new Meta HTTP call and today's WhatsApp nodes.

## 9. Security tests in the existing temporary test workflow (synthetic data only)

Nothing here touches the live workflows, Meta, estim or real secrets. Use a synthetic secret, token and payloads, the
"TEST synthetic HMAC" credential, and delete everything afterwards.

### 9.1 Prepare (PowerShell on your machine)
```powershell
$dir = New-Item -ItemType Directory -Force "$env:TEMP\meta-sig-test"
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
function New-Hex([int]$n) { $b = New-Object byte[] $n; $rng.GetBytes($b); ($b | ForEach-Object { $_.ToString('x2') }) -join '' }
$TEST_SECRET = New-Hex 32; $TEST_TOKEN = New-Hex 24          # synthetic, never reused
function Get-Sig([byte[]]$bytes, [string]$secret = $TEST_SECRET) {
  $h = [System.Security.Cryptography.HMACSHA256]::new([Text.Encoding]::UTF8.GetBytes($secret))
  ($h.ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') }) -join '' }
function Save-Bytes($name, [byte[]]$bytes) { [IO.File]::WriteAllBytes("$dir\$name", $bytes) }
$utf8 = [Text.UTF8Encoding]::new($false)
$p1 = '{"object":"whatsapp_business_account","entry":[{"changes":[{"field":"messages","value":{"metadata":{"phone_number_id":"100000000000001"},"messages":[{"from":"46700000001","id":"wamid.TEST-0001","type":"text","text":{"body":"Hej"}}]}}]}]}'
Save-Bytes p1.json $utf8.GetBytes($p1)
Save-Bytes p2.json $utf8.GetBytes($p1.Replace('"Hej"', '"G' + [char]0xE5 + 'r det bra p' + [char]0xE5 + ' tisdag? ' + [char]::ConvertFromUtf32(0x1F44D) + '"'))
Save-Bytes p3.json $utf8.GetBytes($p1.Replace('"Hej"', '"G\u00e5r"'))   # six-character JSON escape, ASCII bytes
Save-Bytes p3b.json $utf8.GetBytes($p1.Replace('"Hej"', '"G' + [char]0xE5 + 'r"'))   # the same text with a literal å (two UTF-8 bytes)
Save-Bytes p4.json $utf8.GetBytes("{`n  `"entry`": [ { `"changes`": [ { `"value`": { `"messages`": [ { `"text`": { `"body`": `"Hej`" }, `"type`": `"text`", `"id`": `"wamid.TEST-0001`", `"from`": `"46700000001`" } ], `"metadata`": { `"phone_number_id`": `"100000000000001`" } }, `"field`": `"messages`" } ] } ],`n  `"object`": `"whatsapp_business_account`"`n}`n")
Save-Bytes p5.json $utf8.GetBytes($p1.Replace('"Hej"', '"' + ('x' * 1000000) + '"'))
Save-Bytes bad-utf8.bin ([byte[]](0x7B,0x22,0x61,0x22,0x3A,0x22,0xC3,0x28,0x22,0x7D))  # {"a":"<invalid>"}
Save-Bytes bom.json ([byte[]](0xEF,0xBB,0xBF) + $utf8.GetBytes('{"a":1}'))
Save-Bytes array.json $utf8.GetBytes('[1,2]')
Save-Bytes empty.bin ([byte[]]@())
$TEST_REF = Get-Sig $utf8.GetBytes($TEST_TOKEN)
function Send($file, $header) {
  $h = if ($null -ne $header) { @('-H', "X-Hub-Signature-256: $header") } else { @() }
  curl.exe -s -o NUL -w "%{http_code}`n" -X POST -H 'Content-Type: application/json' @h --data-binary "@$dir\$file" $URL }
function SigOf($file) { 'sha256=' + (Get-Sig ([IO.File]::ReadAllBytes("$dir\$file"))) }
```
`--data-binary` sends the file's bytes unchanged. Never use `-d`, which strips line breaks.

### 9.2 Prepare the temporary test workflow
Use the existing temporary HMAC test workflow and its synthetic test credential; create no other workflow.
1. POST chain as 4.2 steps 1–5 on the test workflow's own path: Webhook (Raw Body, *Using Respond to Webhook node*) →
   Crypto → Merge → "Verify signature" → IF `valid` → no: Respond 401. For the tests, the yes branch continues
   into 4.2 steps 6–7, then a *Respond 200* with body
   `{{ JSON.stringify({ entries: $json.body.entry.length, text: $json.body.entry[0].changes[0].value.messages?.[0]?.text?.body ?? null }) }}`
   so the answer shows what was parsed.
2. Later, for G1–G7: a GET Webhook on the same test path with 4.1 steps 2–4 and `REF = $TEST_REF`.
3. Workflow setting: executions saved, needed for S13 and S14. Only synthetic data passes through.

### 9.3 Signature tests

| # | Command | Expected | Proves |
|---|---|---|---|
| S1 | `Send p1.json (SigOf p1.json)`, same for p2, p3, p3b, p4, p5 | 200; p2's text comes back with å and 👍 intact | valid signatures pass; parsing of the authenticated bytes is right for UTF-8, escapes, whitespace, key order and 1 MB |
| S2 | p1 with `SigOf p1.json` but its hex in upper case | 200 | hex case is accepted |
| S3 | p1 without the header | 401 | missing header |
| S4 | p1 with `''`, `'sha256='`, `'sha256= ' + hex`, 63 and 65 hex characters, `'SHA256=' + hex`, `'sha1=' + hex`, a non-hex character | 401 each | malformed headers |
| S5a | p1 with the header sent twice (`-H` twice, both correct) | 401 | repeated header |
| S5b | p1 with the header twice, correct then wrong | 401 | repeated header, order 1 |
| S5c | p1 with the header twice, wrong then correct | 401 | repeated header, order 2 |
| S6 | p1 with the signature of p2 | 401 | wrong signature |
| S7 | p1 with a signature from another random secret (`Get-Sig … (New-Hex 32)`) | 401 | the credential's secret is used |
| S8 | p1 with one byte changed after signing (copy, edit a letter, send with p1's signature) | 401 | tampering |
| S9 | p4 with the signature of its compact form (`ConvertFrom-Json` then `ConvertTo-Json -Compress -Depth 20`, signed) | 401 | the received bytes are hashed, not re-serialized JSON |
| S10 | p3 with p3b's signature, and p3b with p3's | 401 | the escaped `\u00e5` and a literal `å` parse to the same text but are different bytes |
| S11 | `bad-utf8.bin`, `bom.json`, `array.json`, `empty.bin`, each with its own correct signature | 400, and a failed execution | authentic but unusable payloads are not accepted |
| S12 | `bad-utf8.bin` and `empty.bin` without a valid signature | 401 | the signature is checked before any parsing; an unsigned body is never parsed |

**Verified results, 2026-12-10** (n8n Cloud 2.49.7, Member account, the temporary test workflow, synthetic secret
and payload, 4.2 steps 1–5 with the code shown there). All eight cases passed:

| Case | Result |
|---|---|
| valid signature (S1, p1) | accepted |
| incorrect signature (S6/S7) | rejected |
| missing signature (S3) | rejected |
| malformed signature (S4) | rejected |
| two identical correct headers (S5a) | rejected |
| correct, then wrong header (S5b) | rejected |
| wrong, then correct header (S5c) | rejected |
| tampered body (S8) | rejected |

Still to run: S1 for p2–p5, S2, the remaining S4 variants (including SHA-1 only), S9–S12 (parsing of the
authenticated bytes), S13–S15, and G1–G7. See section 8, remaining requirements.

Then inspect the saved executions and an export:
- **S13:** in the S1 execution, "Verify signature" shows `reason: ok` and "Parse authenticated bytes" shows
  `parsed: true`; in the S3–S10 executions, the parse node did not run.
- **S14 (n8n-4):** no node output in any execution shows `$TEST_SECRET`. *Download* the workflow JSON and search it for
  `$TEST_SECRET` and `$TEST_TOKEN`: neither may appear; the credential is named only by id and name.
- **S15 (constant time):** review "Verify signature" and "Check token": the only comparison of secret-derived values is
  `crypto.timingSafeEqual` on two 32-byte buffers, reached only after format checks. A timing measurement over the
  internet cannot prove constant time, so this is checked by review.

### 9.4 Verify-token tests
`$V` = the temporary test workflow's production URL (the same path as the POST tests), then `curl.exe -s -w "%{http_code}`n" "<url>"` with:

| # | Query | Expected |
|---|---|---|
| G1 | `hub.mode=subscribe&hub.verify_token=$TEST_TOKEN&hub.challenge=1234567890` | 200, body exactly `1234567890` |
| G2 | the same with a wrong token, with the token missing a character, with an extra character | 403 |
| G3 | without `hub.verify_token` | 403 |
| G4 | `hub.mode=unsubscribe` with the right token | 403 |
| G5 | right token with challenge missing, `abc`, or 33 digits | 403 |
| G6 | right token twice (`&hub.verify_token=…&hub.verify_token=…`) | 403 |
| G7 | after G1–G6: the GET executions are handled as decided in D-1, and the workflow's exported JSON contains neither `$TEST_TOKEN` nor `$TEST_SECRET` | as stated |

### 9.5 Error codes (later, in the temporary test workflow)
Only after the tests above pass. Use the test number and synthetic text: trigger each candidate in 3.9 that can be
triggered safely, record Meta's HTTP status, `error.code` and body, and confirm on the test phone that no message arrives
and that no status webhook for it follows within 24 hours. Only a code that passes is added to `REFUSED_CODES`, with the
date and evidence noted in this document. Authorization codes that cannot be triggered reliably stay uncertain.

### 9.6 Clean up
After the last validation (rollout gate 9): delete the temporary test workflow and its synthetic test credential, then
`Remove-Item -Recurse $dir` and close the PowerShell session (the variables hold the synthetic secret and token).

## 10. Fallback: signature check in estim (only if section 9 fails)

A WhatsApp-only estim route receives the raw body (base64) and the signature header from n8n, protected by the existing
"estim app secret" header, checks HMAC-SHA256 with a `META_APP_SECRET` stored in Lovable's secrets using
`timingSafeEqual`, and answers only `{valid}`; the verify token is checked the same way against a stored HMAC reference.
No new service. Trade-off: the payload reaches estim before it has been authenticated (it is not stored or processed
there before the check), which is weaker than rejecting in n8n, so it is used only if the native route cannot be
validated.
