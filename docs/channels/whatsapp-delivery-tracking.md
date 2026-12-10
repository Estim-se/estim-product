# WhatsApp delivery tracking: parts, claims and Meta statuses (phases D2 and F)

Proposal, part of #309. Not built, not applied. SQL: [whatsapp-delivery-tracking.sql](whatsapp-delivery-tracking.sql)
(starts with an abort guard). n8n side: [whatsapp-n8n-v2.md](whatsapp-n8n-v2.md).

Depends on phase B (`uncertain` delivery status, block on resending, `estim_resolve_delivery`), proposed in
`docs/channels/whatsapp-uncertain-delivery.sql` on PR #310. Phase B must be operational before anything here takes
production traffic.

## Goal

1. Every outgoing WhatsApp **part** (text, quote PDF, each library document, each manual attachment) has its own key,
   claim and outcome. One delivered part never marks the whole message delivered.
2. n8n can send a part only once, whatever retries, replays or concurrent executions happen (see the duplicate table in
   [whatsapp-n8n-v2.md §5](whatsapp-n8n-v2.md)).
3. Meta's status webhooks settle uncertain parts, also when they arrive early, twice, or out of order.

Flag: `WHATSAPP_DELIVERY_TRACKING` (server, off by default) in both the app server and the Edge environment. Off: no
part plans, no keys, both routes answer 404, and everything behaves as today. Only new tables, new functions and one
new trigger on `messages` (the pattern `manual-attachments.sql` already uses) are added; no existing function changes.

## Parts and keys

A message's parts follow the order `deliverDocumentReply` already sends in:

| Documents in the reply | Parts (seq) |
|---|---|
| none | `0 text` |
| exactly one | `0` that document (the text is its caption) |
| two or more | `0 text`, then one part per document in send order |

| Kind | Key | `ref_id` |
|---|---|---|
| text | `<message id>:t` | – |
| quote PDF | `<message id>:q` | – |
| library document | `<message id>:d:<company_document_deliveries.id>` | delivery row |
| manual attachment | `<message id>:a:<message_attachments.id>` | attachment row |

Keys use ids, not positions, so a status always maps to the right part. They match PR #310's key pattern
(`[A-Za-z0-9:_-]{1,200}`) and Meta's `biz_opaque_callback_data`.

## Tables

**`whatsapp_message_parts`**: one row per part. `dispatch` is what happened to our request:
`planned → dispatching → accepted | refused | uncertain`. `progress` is what Meta reported afterwards: `sent`,
`delivered`, `read` or `failed`. Also `wamid` (unique per company), `error_code`, timestamps.

**`whatsapp_status_events`**: every Meta status once, unique on `(company_id, wamid, status)`, with `part_key` when it
could be matched. Early statuses wait here until their part is known.

Both have RLS: members read their own company's rows (for the Inbox, phase C); only the service role writes, through
the functions below.

## Functions (service role only)

| Function | Called by | Does |
|---|---|---|
| `estim_wa_plan_parts(message_id, parts)` | `deliverDocumentReply` (D2), once, before the first request | locks the message (must be WhatsApp, from `vv`/`ai`, `sending`), checks each `ref_id` belongs to this message and company, inserts the parts with their keys; an identical second call returns the same keys, a different one is refused |
| `estim_wa_claim_part(key, phone_number_id, to)` | send route, before Meta | locks message then part; checks the sender is the company's WhatsApp channel and `to` is the thread's customer; `planned` + message `sending` → `dispatching`, answer `claimed`. Otherwise answers `accepted` (+ wamid), `dispatching`, `uncertain`, `refused`, `closed`, `mismatch` or `unknown`, changing nothing |
| `estim_wa_complete_part(key, outcome, wamid, error_code)` | send route, after Meta | `dispatching` or `uncertain` → the outcome; the same outcome again is a no-op; anything else is a conflict and changes nothing. Attaches waiting statuses by wamid, then settles the message |
| `estim_wa_apply_status(phone_number_id, wamid, status, status_at, key, error_code)` | status route | finds the company by sender; stores the event once; matches the part by key **within that company**, else by wamid; records the wamid; recomputes progress; settles the message |
| `_estim_wa_settle_message(message_id)` | the functions above and the trigger | see below |

Trigger: when a WhatsApp message leaves `sending` for `uncertain` or `not_sent`, settle it. This covers statuses that
arrived before estim decided, and a `not_sent` from `estim_finish_send` after earlier parts were accepted.

### Progress (order-independent)

Progress is recomputed from all stored statuses of the wamid, never moved step by step: `read` if any read, else
`delivered` if any delivered, else `failed` if any failed, else `sent` if any sent. So duplicates and any arrival order
give the same result. Meta's rules are kept: never move back, and a late `sent` never replaces `failed`. A `failed`
after `delivered` or `read` keeps the further state, and the event is still stored. Any status for a part proves Meta
accepted that request, so `dispatching`/`uncertain` becomes `accepted`.

### Settling a message

Only a message in `uncertain` (or `not_sent` with parts) is touched; `sent` messages are never changed.

| Parts | Message becomes |
|---|---|
| all reached (accepted and progress not `failed`) | `sent` |
| none reached and none open (every part `refused`, `failed` or never dispatched) | `not_sent` (the draft stays, a new send is allowed) |
| anything else (some reached, or some still `dispatching`/`uncertain`) | `uncertain`, `delivery_error` "Delvis levererad: X av Y delar kom fram." or the phase B text; a person resolves it |

A `planned` part counts as never dispatched only once the message has left `sending`. The claim refuses parts of a
message that is no longer `sending`, so after estim gives up no further part can be sent.

## Routes (WhatsApp only, behind the flag)

Both copy `receive-message`'s guard: `x-estim-secret` compared with `timingSafeEqual`, body read with a byte limit
before parsing, service-role client, logs with stage and code only (no numbers, text or wamids).

**`POST /api/public/whatsapp-send-part`** (≤ 4 KB):
- `{action:"claim", key, phone_number_id, to}` → `{result, wamid?}`
- `{action:"complete", key, outcome:"accepted"|"refused"|"uncertain", wamid?, error_code?}` → `{result}`
- Validation: key `^[A-Za-z0-9:_-]{1,200}$`, sender `^\d{10,25}$`, recipient `^\d{6,20}$`, wamid 1–512 printable
  characters and required exactly when accepted, error code an integer.
- 401 wrong secret, 404 flag off, 413 too large, 400 invalid, 503 database error (n8n then answers `claim_unavailable`).

**`POST /api/public/whatsapp-status`** (≤ 64 KB, ≤ 100 statuses):
- `{statuses:[{phone_number_id, wamid, status, timestamp, key, error_code}]}`; statuses other than
  `sent|delivered|read|failed` are skipped.
- 200 with one result per item (`applied`, `duplicate`, `unmatched`, `unknown_channel`, `invalid`), so a bad item never
  makes n8n resend the good ones. 503 only when the database fails, so n8n's retry is safe.

## D2: change in `document-delivery.ts` (Dennis's file, coordinated with him after his email, link and PDF attachment testing)

When the flag is on, `deliverDocumentReply`:
1. builds the part list (table above) from the documents it already resolves;
2. calls `estim_wa_plan_parts` once before any request; if that fails nothing is sent and the send fails with
   "WhatsApp-leveransen kunde inte förberedas.";
3. passes each part's key as `idempotencyKey` to `deliverWhatsApp`.

Everything else stays as it is, including the existing `reserved → attempted → sent/unknown` states of documents and
manual attachments.

## Phase C (Inbox, later)

Show per part what arrived ("Text ✓, Offert #12 ✓, Ritning.pdf osäker"), using the members' read access to both tables.

## Test specification

The executable tests come with the implementation. Database behaviour runs against the real SQL in PGlite, as
`src/test/samtal-isolation.test.ts` does; while the SQL is unapplied those tests live in an opt-in suite, outside the
default globs. All data is synthetic: companies A and B, senders `100000000000001`/`100000000000002`, customers
`46700000001`/`46700000002`, wamids `wamid.TEST-…`.

**Claims (concurrency and replays)**
- C1 two concurrent claims for the same key → exactly one `claimed`, the other `dispatching`.
- C2 claim after `accepted` → `accepted` with the stored wamid; no state change.
- C3 claim after `refused` or `uncertain` → that state; never `claimed` again.
- C4 claim with company B's sender, or a recipient other than the thread's customer → `mismatch`.
- C5 claim when the message is no longer `sending` → `closed`.
- C6 unknown key → `unknown`.
- C7 complete twice with the same outcome → one change; complete without claim, or with a different wamid → conflict,
  no change.

**Statuses**
- S1 early, with key: `delivered` before `complete` → part `accepted`, wamid set; the later `complete(accepted, same
  wamid)` is a no-op.
- S2 early, without key: event stored unmatched; `complete` attaches it and recomputes progress.
- S3 early, before estim decides: message still `sending`, nothing settled; when it becomes `uncertain` the trigger
  settles it from the stored events.
- S4 duplicate: the same `(wamid, status)` twice → one event, `duplicate`, one audit entry.
- S5 out of order: every permutation of `sent`/`delivered`/`read` gives `read`; `failed` then `sent` stays `failed`;
  `delivered` then `failed` stays `delivered`.
- S6 forged (route): missing or wrong secret → 401 and no call into the database; flag off → 404; oversized → 413.
  The n8n signature cases are N9–N10 in the n8n document.
- S7 tenant isolation: company A's key sent with company B's sender → key ignored, matched only within B →
  `unmatched`, A's rows unchanged; B's members cannot read A's parts or events (RLS); unknown sender →
  `unknown_channel`, nothing stored.
- S8 invalid items (`played`, malformed wamid or key) are skipped without affecting valid items in the same request.

**Partial delivery**
- P1 text and quote PDF accepted, library document `uncertain` → message `uncertain`, "Delvis levererad: 2 av 3 delar
  kom fram."
- P2 all parts accepted → estim's `sent` stands; a later `failed` on one part changes only that part.
- P3 uncertain message, statuses `sent` for every part → `sent`.
- P4 uncertain message, one part `failed` and another `delivered` → stays `uncertain` (partial).
- P5 `estim_finish_send(not_sent)` after earlier parts were accepted → trigger makes it `uncertain`, so the draft cannot
  be resent unchecked.
- P6 every part refused, failed or never dispatched → `not_sent`.
- P7 plan validation: a `ref_id` of another message or company → refused; a second, different plan → refused; the
  same plan again → same keys.
- P8 one document → one part (the document), no text part.

**Application code (default suite, fakes only)**
- n8n Classify logic as a pure function: accepted; a code in the validated allowlist with 4xx and no wamid → refused;
  the same code with 5xx or with a wamid → uncertain; candidate codes not yet validated, throttling (4, 80007, 130429,
  131056), 131000, 131047 and unknown codes → uncertain; 4xx without a code, 2xx without wamid, timeout → uncertain;
  an empty allowlist makes every failure uncertain. Uncertain is never retried.
- Receive v2 decision logic as pure functions: signature compare (valid, tampered, malformed, missing, uppercase);
  "Split events" on synthetic batches (several entries, changes and messages; contact names; non-text skipped;
  statuses chunked by 100 and only when enabled; each message keeps today's payload and its change's
  `phone_number_id`); "Decide" (all 2xx → 200; a 5xx, timeout or 401 anywhere → 500; 400/404/413 acknowledged).
- D2: one key per part in send order; a failing plan sends nothing; flag off sends no key and calls no plan.
- Adapter: the v2 answers (`duplicate:true`, 409 with and without `sent:false`, 422 `meta_<code>`, 502) map to
  sent/failed/uncertain (extends PR #310's tests when that has merged).
