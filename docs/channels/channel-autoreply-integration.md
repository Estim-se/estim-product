# Channel auto-reply integration contract

Implementation status: prepared, disabled, **not ready for activation**. This is an implementation contract, not the conversational plan.

## Present code

- Pure timing/cancellation/authorization rules, form-owned settings drafts with returned-row validation, shared Inbox controls, and the customer-last AI draft guard.
- `planChannelAutoReply`, message-bound positive email verification, completed-job enqueue adapter, claim-token runner adapter, and authenticated scheduler endpoint.
- Private company-library original validation, bounded streaming reads (10 MB aggregate), reservation checks and both providers' multipart request builders. Every library document type is eligible.
- `/api/public/channel-autoreply-worker` requires a dedicated credential and never accepts job/company/recipient data. Flag off means no database operation. Missing runtime capabilities means 503 before any claim.

## Database dependencies — absent, not applied

Read-only inspection on 2026-12-03 found `estim_set_channel_autoreply`, `estim_prepare_send` and `estim_prepare_auto_send`, but no `estim_channel_autoreply_*` runtime functions. The existing settings/queue SQL alone is insufficient. Do not set the capability marker until all invariants exist.

The prepared adapter uses these service-role-only operations:

| Function | Input | Required result/behavior |
| --- | --- | --- |
| `estim_channel_autoreply_capabilities` | none | `{version:1, atomicSend:true, senderVerification:true, threadPermissions:true, documentReservations:true}` only after all prerequisites are implemented |
| `estim_channel_autoreply_source` | `p_ai_job_id` | Completed AI job's current source snapshot, or null if superseded. `job.id` here is the AI job ID. |
| `estim_channel_autoreply_require_approval` | AI job ID, trigger message ID, reason | Current-message-checked approval warning; preserve draft and prevent auto delivery |
| `estim_channel_autoreply_enqueue` | AI job ID, trigger message ID, due and expiry | Atomic tenant/current-message-checked unique enqueue; true only if accepted |
| `estim_channel_autoreply_due` | `p_limit` | At most the requested bounded number of server-derived job identities |
| `estim_channel_autoreply_claim` | queue job ID | `{job,lease}` with random UUID claim token, or null. Atomic due-state claim, bounded attempts, finite lease |
| `estim_channel_autoreply_snapshot` | queue job ID, lease | Bound current-message snapshot including current settings, explicit nullable override, reply history, draft safety and verification evidence |
| `estim_channel_autoreply_hold` | queue job ID, lease, due time | Release claim into pending, preserving expiry and current-message constraints |
| `estim_channel_autoreply_prepare_send` | queue job ID, lease, trigger message ID | `{action:'cancelled'}` / `{action:'draft'}` / `{action:'reserved',messageId,companyId,threadId,triggerMessageId,channel,reservation}` |
| `estim_channel_autoreply_begin_dispatch` | queue job ID, lease, reservation | Atomic revalidation/attempt marking; true only when dispatch is authorized |
| `estim_channel_autoreply_abort_send` | queue job ID, lease, reservation | Abort an unattempted reservation, retaining draft |
| `estim_channel_autoreply_record_delivery` | queue job ID, lease, reservation, delivered, provider ID, structural error | Persist actual outgoing message/document outcome atomically; unconfirmed delivery cannot be retried blindly |
| `estim_channel_autoreply_finish` | queue job ID, lease, queue status, reason | Token-checked/idempotent terminal transition. Approval drafts map to cancelled with `approval:*`; preserve the draft |

Snapshot fields are defined by `snapshotSchema` in `src/lib/channel-autoreply-runtime.ts`. Job identities contain UUID `id`, `companyId`, `threadId`, `triggerMessageId`. Channel is `whatsapp` or `email`; provider channel stays `wa` or `email`.

Email proof must be durable, written by trusted verified intake, and contain `{message_id,checked:true,status:'verified',checked_at}` for the exact triggering message. Missing proof, disabled verification, failed checks and unknown results all require human approval. Existing negative audit events are not positive verification evidence.

Additional database invariants:

- Use only new module tables for leases, positive sender proof and nullable email/thread overrides; preserve existing records. Never infer explicit email off from the legacy non-null `autopilot` default.
- Owner-only company settings and owner-only enablement when company mode is off must be enforced at the DB boundary. Direct legacy writes must not bypass the rule.
- Manual send and automatic reservation share one serialization point. A manual reply that wins prevents automatic dispatch. Once external dispatch is attempted, a manual send must wait/reconcile rather than creating a second reply.
- New inbound messages supersede stale queue jobs. Internal changes, opening threads and unsent drafts do not count as communication.
- Delayed delivery uses the latest reviewed draft and rejects stale edited/unsafe drafts; never overwrite a user's edits to refresh an automatic reply.
- WhatsApp delivery uses the persisted channel-window timestamp, current company sender and recipient from the database. Expired free-text delivery is impossible.
- All job/message/thread/company/document relations are checked atomically. Anonymous/authenticated users cannot invoke the queue functions.
- Pending/pre-dispatch expired leases may be reclaimed within bounded attempts; attempted/ambiguous sends require reconciliation, not automatic resend.
- Queue jobs are not automatically backfilled. Existing pending work requires explicit reviewed handling before activation.

SQL implementation/application is blocked in this draft. No SQL proposal or migration was created by this change.

## Protected channel connections — approval required

These have **not** been changed:

1. Existing completed message-job hook: when the new flag is on, call `enqueueCompletedChannelAutoReply` rather than the legacy immediate autosend path; with it off, preserve the previous call list exactly.
2. Trusted email intake: persist positive/negative/unknown sender evidence bound to the actual incoming message, without changing delivery/routing when the flag is off.
3. `write-reply` document selection for email: add library IDs only behind the new flag, preserve prompts outside that narrowly approved document addition, and refuse attachment promises without valid selections.
4. Existing manual send reservation: coordinate with module reservations atomically; never cancel solely because a draft was edited.
5. `email-send`: accept server-reserved AI email only after validating the durable queue reservation and exact sender proof. Existing human-approved behavior stays unchanged. Load originals and reservations before attempting provider delivery.
6. Nylas/Unipile sending helpers: wire `buildLibraryEmailRequest` into the existing connection-selected provider path for library attachments. Existing fetch helpers must not set JSON Content-Type on FormData. Require real provider acknowledgement for the automatic path.
7. Nullable thread override reads/writes: switch new flag-on controls to the approved DB operation once available. Existing draft controls still use the legacy fields until that support exists; do not enable the feature meanwhile.

No n8n changes, provider calls, secret writes, schedule creation, deployments or publication were performed.

## Verification and activation

`bun run test` remains the approved isolated command; its sandbox run refused root execution. No bypass or claimed passing suite. New tests cover actual prepared module behavior, not unapplied SQL. Real SQL concurrency and authenticated save/read-back remain unverified.

Local fixture browser checks cover desktop/mobile time selection and read-only member controls without real data. The worker returned 401 without credentials. Automatic compilation succeeded.

Release requires approved protected-hook implementation, main-project SQL support and isolated verification first; then explicit approvals for deployments, dedicated secret/scheduler, publication and company enablement. No action is authorized by this document.

Emergency stop: disable `CHANNEL_AUTOREPLY` in both relevant runtimes and pause the approved schedule. This stops future claims/dispatch, not an already attempted external request. Preserve jobs/drafts and reconcile attempted sends; do not delete data or blindly rerun them.