# Channel auto-reply integration contract

Implementation status: merged and switched off. Each channel is switched on separately, and only once the scheduled
worker runs. This is an implementation contract, not the conversational plan.

## Flag and activation guard

`CHANNEL_AUTOREPLY` lists the channels the module handles (`supabase/functions/_shared/channel-autoreply-flag.ts`):

| Value | Email | WhatsApp |
| --- | --- | --- |
| unset, empty, `0` | today's behaviour (drafts for approval) | today's automatic send and setting (`companies.whatsapp_auto_reply`) |
| `email` | module | today's automatic send and setting |
| `email,whatsapp` or `1` | module | module |

A listed channel is handled by the module only while the scheduled worker has run within 10 minutes
(`estim_channel_autoreply_worker_live`, written by the worker after each run against ready runtime SQL). Until then,
and whenever the schedule stops, every channel keeps today's behaviour: the completed-job hook keeps the existing
automatic send, the settings screen keeps the existing WhatsApp switch, and conversations keep the existing toggle.
A reserved job for a channel no longer listed is aborted before dispatch and its draft kept.

The module's WhatsApp settings live in `company_channel_autoreply`, not in `companies.whatsapp_auto_reply`. Before
listing `whatsapp`, carry over each company's current choice, or companies relying on today's automatic WhatsApp
reply only get drafts.

## Present code

- Pure timing/cancellation/authorization rules, form-owned settings drafts with returned-row validation, shared Inbox controls, and the customer-last AI draft guard.
- `planChannelAutoReply`, message-bound positive email verification, completed-job enqueue adapter, claim-token runner adapter, and authenticated scheduler endpoint.
- Private company-library original validation, bounded streaming reads (10 MB aggregate), reservation checks and both providers' multipart request builders. Every library document type is eligible.
- `/api/public/channel-autoreply-worker` requires a dedicated credential and never accepts job/company/recipient data. Flag off means no database operation. Missing runtime capabilities means 503 before any claim.

## Timing

`supabase/functions/_shared/channel-autoreply-timing.ts` is shared by the Edge enqueue hook and the worker's `decideAutoSend`:

- Wait: email 15 minutes to 7 days; WhatsApp 15 minutes to 22 hours after the customer's latest message. Older
  WhatsApp rows with only `lead_minutes` keep "lead minutes before the window closes".
- Quiet hours per channel (Swedish time, 30 minutes to 12 hours, may cross midnight): a reply due inside them goes when
  they end. For WhatsApp, if the window would close first (last send time 30 minutes before it closes), the reply goes
  15 minutes before the quiet hours start instead; if they have already started it stays a draft.
- SQL: `docs/channels/channel-autoreply-timing.sql` (columns, checks, `estim_save_channel_autoreply`, snapshot).

## Database

The runtime functions are in `docs/channels/channel-autoreply-runtime.sql` (new tables and functions only, one transaction, safe to rerun). It does not replace `estim_prepare_send`. The schedule is `docs/channels/channel-autoreply-worker-cron.sql`.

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

## Channel connections

The completed message-job hook, trusted email intake (sender proof), `write-reply` email documents, `email-send` for
server-reserved AI email and the nullable thread override are wired (PR #198) and gated per channel as above. With no
channel listed, every call list is unchanged. No n8n flow changes: WhatsApp replies use the existing send webhook.

## Activation (email first)

1. Run `docs/channels/channel-autoreply-runtime.sql` in the Supabase SQL editor.
2. Run `docs/channels/channel-autoreply-worker-cron.sql`; copy the worker secret it shows.
3. Lovable -> Secrets (one store for the app server and Edge Functions): `CHANNEL_AUTOREPLY=email` and
   `CHANNEL_AUTOREPLY_WORKER_SECRET=<secret from step 2>`. Publish, so the live app gets them.
4. Within a few minutes `SELECT last_run_at FROM public.channel_autoreply_worker_heartbeat;` shows a recent time and
   Settings -> AI shows the email choices. The owner picks the email mode.

WhatsApp later: carry over the WhatsApp settings, then set `CHANNEL_AUTOREPLY=email,whatsapp`.

Real SQL concurrency and end-to-end delivery against the main project are not yet verified.

Emergency stop: set `CHANNEL_AUTOREPLY` to empty (and publish), or unschedule `channel-autoreply-worker`; within
10 minutes every channel is back to today's behaviour. This stops future claims and dispatch, not an already attempted
external request. Preserve jobs and drafts and reconcile attempted sends; do not delete data or blindly rerun them.
