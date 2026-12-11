# Draft origin for automatic replies (proposal, not applied)

Status: proposed on 11 Dec 2026. Nothing here is applied, deployed or published. No app or Edge Function code
changes; the proposal is SQL only.

Files: `autoreply-draft-origin.sql`, `autoreply-draft-origin-rollback.sql`,
`tests/autoreply-draft-origin-sql.test.ts` (opt-in suite, `bun run test:channel-proposals`).

Findings: `00e511d2b9cda33a`, `1355825fa52b9972_0d280448` (fixed by this), `0395792b12ee1937` (intentional, see
"Manual sending"). Samtal and Anbud are out of scope.

## Decisions (confirmed by the team, 11 Dec 2026)

- Automatic replies are protected against changes of the draft's safety fields and content.
- A draft a person asks the AI to rewrite needs manual approval and sending.
- The confidence of the interpretation is protected in the same change.
- Every active member keeps editing, rewriting, approving and sending by hand.

## The gap (production and main `af20f1e`)

`public.drafts` has one row rule (`drafts_company`, own company) and full insert/update/delete rights for signed-in
users; `public.threads` likewise. The three functions that reserve an automatic send read these member-writable
fields and nothing else about where the draft came from:

| Field | Read by | A member could |
|---|---|---|
| `drafts.needs_review`, `warnings` | all three gates | clear a review mark so a flagged AI draft is sent |
| `drafts.edited` | all three gates | swap the text and leave `edited = false` |
| `drafts.text`, `attachments`, `document_ids`, `channel` | the content that is sent | change what goes out as an AI reply |
| `threads.interpretation.confidence` | `estim_autoreply_block_reason` | raise "låg" to "medel" so a held reply is sent |

The first test in the test file reproduces it on production's functions.

## The fix

The gates additionally require a record only the server can write. "The server" is a write made as `service_role`;
a signed-in user's write, and a write inside a function a signed-in user calls, is not.

| New table (no access for signed-in users; read-only for the service role) | Holds |
|---|---|
| `ai_job_origin` | AI jobs the service role created for a customer message that has a provider id |
| `thread_ai_interpretation` | checksum of the interpretation as the service role last saved it |
| `draft_ai_origin` | checksum of the draft as the service role wrote it, whether the customer's job confirmed it, the confidence at that moment, and whether a member set the attachments or documents |

Flow for one customer message (nothing new is called; `write-reply` already calls `estim_record_reply_safety` for
every job):

```text
webhook (service role)  estim_receive -> ai_jobs row            -> ai_job_origin
interpret-request       threads.interpretation saved            -> thread_ai_interpretation
write-reply             drafts saved (new text, not edited)     -> draft_ai_origin.content_md5 (unconfirmed)
write-reply             estim_record_reply_safety(job, text)    -> confirmed, if job, draft and interpretation
                                                                   are all the server's
gate                    estim_draft_origin_ok(draft, interpretation, customer message)
```

What removes or withholds the record:

- any change of the draft's safety fields or content by a signed-in user (also delete and re-create);
- a change between the AI's save and its confirmation;
- any server update that is not a new AI draft (a warning added later, an emptied draft); it never restores a record;
- a draft the AI rewrites on a person's request (it runs under that person's sign-in);
- a job a member causes (moving a message to a new conversation) or a typed-in request without a provider id;
- an interpretation a member changed before the draft, even if put back; no confidence at all;
- a confidence that differs from the one saved with the draft;
- attachments or documents a member set that the AI draft did not replace.

Changed functions, each by the lines marked "Draft origin" and nothing else (checked by a test):
`estim_record_reply_safety`, `_estim_channel_autoreply_build_snapshot`, `estim_channel_autoreply_prepare_send`,
`estim_prepare_auto_send`. Not changed: `estim_prepare_send`, `estim_autoreply_block_reason`,
`estim_reply_safety_kind`, every setting, RLS policy and grant on existing tables.

## Manual sending (`0395792b12ee1937`)

`estim_prepare_send` is untouched: any member sends a draft unless it is flagged and unedited; the message is stored
as `vv` with `approved_by` and an audit event "Svar godkänt" (tested for owner and employee, WhatsApp, e-mail and
SMS). Setting `edited` directly gives a member nothing the editor does not. The e-mail sender check stays in
`email-send` (`threads.pending_sender`). Intentional under the confirmed model; not dismissed.

Observed, not changed here: a member can clear `threads.pending_sender` directly, which approves a sender without
the "Avsändare godkänd" audit event (approving is every member's right through `estim_approve_email_sender`); and
`threads.last_customer_wa_at` is member-writable, though WhatsApp itself refuses a free-text send outside 24 hours.

## Impact when applied (production, 11 Dec 2026, 09:55 UTC)

- 15 drafts get an empty record: they stay drafts for a person, as they are today (none is waiting to be sent).
- Automatic-reply jobs: 0 pending, 0 sending (2 sent, 2 cancelled). AI jobs: 0 queued, 0 running.
- Existing conversations have no interpretation record; the next customer message writes one (every job
  interprets again), so automatic replies continue from the next message without any action.
- Automatic replies are on for Borås Estim (WhatsApp) and Hassan Bygg (e-mail); settings are not touched.
- Behaviour that changes: a draft a member touched, or asked the AI to rewrite, is no longer sent automatically;
  an identical-text AI draft whose warnings changed stays manual (fail closed).

## Deployment

1. Review of this pull request; CI "Channel proposal SQL tests".
2. Read-only preflight: the four checksums in the SQL header; `channel_autoreply_jobs` has no `pending`/`sending`
   row; `ai_jobs` has no `queued`/`running` row. If a job is waiting, wait for it or accept that it becomes a draft.
3. Apply `autoreply-draft-origin.sql` unchanged as one migration. No Edge Function deploy, no publish.
4. Check: three tables exist with RLS on and no policies; signed-in users have no rights on them; five triggers
   exist; 15 (or the current number of) draft records, none confirmed; settings fingerprints unchanged.
5. Live test with Borås Estim: one WhatsApp message, untouched, is sent automatically; one where an employee edits
   or rewrites the draft during the wait stays a draft and is sent by hand.
6. Move the test file to `src/test`, update `AGENTS.md`, re-run the security scan.

Rollback: run `autoreply-draft-origin-rollback.sql`; the four functions return to the checksums in its header and
the tables are dropped. Drafts, messages and settings are untouched; reply safety and the price guard stay applied.

## Limits

- Trust is the database role. A server function that writes a draft or an interpretation with the service role on
  a member's behalf would count as the server; none does today (checked: `write-reply`, `interpret-request`,
  `message-job`, `inbound-pipeline`, `receive-message`, `real.functions.ts`). New server code must not.
- A member can still influence what the AI reads (prices, earlier messages they insert, finding
  `854a2151cb8a1480`); the reply is then still the AI's own, checked by the price guard and reply safety.
