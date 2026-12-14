<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Standing rules for new features

- New features must not change existing ones: the tender engine (analysis, quantities, catalog, calculation, export), WhatsApp (receiving, sending, routing on phone_number_id), email via Nylas, the inbox, quotes and documents.
- New features are built as their own modules behind their own flag (off by default), use the existing entry points and only add new tables.
- A new feature may use the test mode (optional; a plain on/off secret stays fine). If it does, follow docs/feature-flags.md completely: list it in `FEATURE_FLAGS` (with `parts` when it is switched part by part) and guard every entry point (`requireFeature`/`requireFeaturePart`, `featureVisible`/`featurePartVisible`, `featureForCompany`/`featurePartsForCompany`), never only some of them.
- Changes to the n8n flows, email and channels need an explicit yes from the developer working on them; agents ask before touching them.
- After every merge: run the tender tests locally (totals unchanged) and all WhatsApp and email tests.
- Tests run the same in every terminal: `vitest.config.ts` normalises a lower-case Windows drive letter, so `vi.mock` applies; never trust a local result where mocks did not apply.

## CI and accepted tests

- `.github/workflows/ci.yml` is the source of truth for required checks. The default suite uses the Vitest discovery
  patterns in `vitest.config.ts` and runs through `scripts/run-tests-isolated.py`; locally use `bun run test`, and
  in CI use `python3 scripts/run-tests-isolated.py`. Direct Vitest runs or manually setting isolation variables are
  not valid CI evidence.
- The launcher creates a credential-free source copy and verifies a distinct network namespace with no external
  routes before setting `ESTIM_TEST_*`. It uses an unprivileged namespace where available; otherwise sudo is limited
  to namespace creation and test execution drops to the invoking user. Preserve this isolation and the CI check for
  root-owned files after tests.
- Tests matching `src/**/*.{test,spec}.{ts,tsx}` or `scripts/ci/**/*.test.ts` are required on every pull request.
  Keep the default suite deterministic and limited to committed behavior, synthetic data, fakes, and existing
  disposable local services. Do not use production/preview databases, customer data, real provider calls, secrets, or
  external network access.
- Do not put tests for proposed, unapplied, or otherwise unimplemented behavior in default discovery. Keep them
  outside the default globs in an explicit opt-in suite; current Samtal proposals use `docs/samtal/tests/` and
  `bun run test:samtal-proposals`. Proposed channel SQL uses `docs/channels/tests/` and
  `bun run test:channel-proposals`, which CI also runs as its own step ("Channel proposal SQL tests") through the same
  launcher. Never hide failing regression tests by skipping or deleting them.
- Get explicit user approval before adding tests that require a new service, binary, secret, external network,
  special permission, or separate workflow. Include approved setup, execution, isolation, and cleanup in CI, and
  document the exact local command in the same change; do not rely on an undocumented developer-machine setup.
- Changes to test discovery, isolation launchers, CI test commands, or test dependencies must update this policy,
  the relevant workflow, and its tests together.

## Pull requests and the review gate

- Every pull request targets `main`, so the gate reviews it; don't stack pull requests on other branches. Independent
  pull requests can be open side by side; work that depends on an open pull request waits until it has merged.
- Merge only after the user approves, never with `--admin`. Until the repo allows auto-merge (after the rulesets), use
  `gh pr merge --merge`; after that, `gh pr merge --auto --merge`, so GitHub merges once the required checks and
  reviews pass.
- Read review findings with `gh pr checks` and the `estim-review` check's details, as the fix-review-findings skill
  does. Only the estim-review App's check counts; PR comments are not findings.
- A paused `estim-review` (budget, too large and the like) is not a problem in the code. Don't change code to get
  past it; tell the user the reason.
- A schema change is SQL in a docs pull request (`docs/**/*.sql`), reviewed before anyone asks Lovable to apply it.

## App structure
- Refresh incoming AI interpretation before drafting; derive estimate ranges in code so follow-ups use current job details and catalog prices.
- Save company WhatsApp settings through authenticated RLS with a returned row; grant only the setting column and expose structural error codes, so denied/no-row writes cannot appear successful.
- Pin the shared Edge Supabase client to the available npm version used by the app; floating JSR versions can reference unpublished dependencies and block deployments.
- Authorize invitation and administration operations against RLS-readable role rows before loading privileged clients; company activation gates the existing tenant key and never grants platform-wide customer RLS access.
- Keep invite tokens hashed, email/company/role-bound and atomically single-use; permit Auth user creation only against a pending invitation and never trust user-editable role metadata.
- Bound raw requests before framework decoding and bound mutation collections before Zod on client and server; direct Zod 3 remains isolated from patched framework Zod 4 to avoid an unrelated migration.
- Keep prototype demo records in one browser-safe data module and render the shell and Inbox through focused React components and TanStack routes; this keeps staged implementation separate from connected services.
- Keep backend initialization in the workspace provider and server functions, not prototype screens; demo data stays local and no AI provider is initialized in R1.
- Preserve the demo store as an isolated local mode; real mode uses authenticated TanStack server functions and a separate timer-free store adapter so demo scripts cannot modify company records.
- Keep mutable prototype state in one per-app external store provided above the route outlet; store-owned timers preserve scripted replies across navigation without sharing state between SSR requests.
- Generate draft amounts through pure quote helpers rather than embedded prices; quote edits must update unedited variants consistently.
- Render quote and customer overlays through focused components backed by central store actions; keep signing timers visit-scoped and customer form values ephemeral because all approvals are mock-only.
- Mount shared overlays beside the root outlet and use leaf routes for each prototype page; route navigation must preserve store-backed settings and quote edits.
- Keep the mobile scene in its own leaf route with central-store screen actions and a stable phone scroll container; approvals reuse desktop send timers and navigation resets only the phone screen.
- Persist real-company mutations through company-scoped RLS and atomic database functions; quote changes append immutable versions and approval uses a tested channel adapter with explicit delivery state and no free-text WhatsApp delivery outside 24 hours.
- Stage real quote edits locally until drawer save, and allocate numbers inside the company-locked quote function; this prevents field-level history spam and concurrent numbering collisions.
- Define workspace React context in a separate component-free module so provider hot updates cannot replace the context identity used by mounted route consumers.
- AI steps run as Supabase Edge Functions (user-requested) that verify the JWT, resolve company_id from company_members and read/write under the user's RLS; quotes are built in code from the moments catalog and the server calc must match src/lib/quote.ts (parity test).
- Price gap (PRICE_GAP_BOX, channel list with a test mode per channel (flag parts), see docs/feature-flags.md; supabase/functions/_shared/price-gap.ts): write-reply writes no draft when a job item has no moment_id and saves "Pris saknas: X" on an empty draft without calling the model; validate links an exact name match to the price list.
- Job scope (JOB_SCOPE, test mode, part email; supabase/functions/_shared/job-scope.ts): WhatsApp's job rules (job_relation, active job only, kept catalog choices, unverified work for a person, address into an empty field) are written once (_shared/whatsapp-job.ts, WHATSAPP_INTERPRET_RULES/whatsappInterpretTool) and email uses the same ones when the flag covers it; never copy them per channel. WhatsApp always has them, unchanged. With the flag, write-reply also runs WhatsApp's reply checks on email (times and commitments with evidence, claims, material, repeated requests; whatsappNeedsReview) and adds the same three prompt rules, shared from one source in _shared/prompts.ts; not the 80-word limit or the first-name rule.
- Decline in the price box (PRICE_GAP_DECLINE, test mode, parts email and whatsapp; supabase/functions/_shared/price-decline.ts): a person ticks "Vi gör inte detta" per item or chooses "Tacka nej till hela förfrågan"; the browser sends declined_items/decline_all to interpret-request (a signed-in member only, never a job), which keeps the choice in threads.interpretation and leaves those items out of the job (a declined request gets no quote); write-reply names declined items as not included, or writes a short, friendly no without amount or quote that asks whether there is other work the company can help with. Drafts still need a person's approval.
- Quote keep edits (QUOTE_KEEP_EDITS, channel list with a test mode per channel (flag parts), see docs/feature-flags.md): interpret-request merges each new quote version with the current one and a person chooses between a hand price and the price list; rules in supabase/functions/_shared/AGENTS.md. estim_job_quote keeps owners, add_on and prisform when the payload has keep_settings and marks the audit entry with payload.by ('ai' or 'kund') once docs/channels/quote-keep-settings.sql is applied (checksum-guarded; rollback beside it); without those fields it is unchanged, so WhatsApp's job path is not affected.
- Portal choice version (docs/channels/portal-choice-version.sql, proposed; rollback beside it; app part behind PORTAL_CHOICE_VERSION, below): estim_quote_portal_decide_v2 wraps estim_quote_portal_decide and, in the same transaction, adds one version with the sent lines and the customer's owners/addOn only while the latest version is the sent one (otherwise conflict:true and no version); estim_quote_save_checked wraps estim_quote and refuses (newer_version, customer_decided) when the quote changed or the customer decided after the drawer opened. Existing functions are not changed.
- Portal choice version, app (PORTAL_CHOICE_VERSION, parts per thread channel email/whatsapp, off by default; docs/channels/portal-choice-version.sql; src/lib/portal-choice*.ts): the portal decides through estim_quote_portal_decide_v2 (the customer's owners/add-on become a quote version, or conflict when a newer version was saved), drawer and box saves go through estim_quote_save_checked with the version the edit started from and the newest decided_at the workspace knew (server strings, never the browser clock) and a refusal comes back as `{ refused }` with the edits kept; the box above the draft ("Kunden godkände #1002 v3 … medan du ändrade") offers "Ta med i offerten" and "Behåll mina ändringar" and never changes the draft text. A missing function (PGRST202/42883) falls back to estim_quote_portal_decide / estim_quote; flag off calls and reads exactly what it did before.
- Price import uploads originals to the private `price-files` bucket under `<company_id>/`, reviews rows with pure helpers in `src/lib/price-import.ts`, and writes only via `estim_import_prices` on "Spara prislista"; this keeps AI suggestions out of the price list until approved and keeps each value's source.
- Receive external channel messages through a secret-verified TanStack public route and atomic tenant-scoped ingestion; dispatch private durable AI jobs to the existing Edge worker so incoming requests return before Claude finishes.
- WhatsApp delivery posts only digit-normalized to/text with x-estim-secret, requires ok:true/message_id, and displays persisted delivery errors; connection UI reads only a server-side configuration boolean so secrets remain private.
- Separate incoming shared-secret authentication from private AI-job authentication; bind each AI job to its persisted company/thread and never accept company identity from untrusted payloads.
- Log incoming-message failures with stage, database code and allowlisted validation fields only; request data and provider error text may contain personal data or secrets.

Email (Nylas): Nylas notifications arrive at the nylas-webhook edge function (verify_jwt = false; the HMAC over the raw, possibly gzipped bytes is the authentication).

Received mail is stored through the existing estim_receive (same path as other channels), which queues the AI job; the webhook then starts it through interpret-request with {start_job} and x-estim-job-secret.

triage-email may be called in system mode (requireSystem in _shared/system-auth.ts, header x-internal-key = INTERNAL_FUNCTION_KEY, company id from our own database); no other AI function has system mode and _shared/auth.ts is not changed for mail.

Approved e-mail replies are delivered by deliverChannel -> the email-send edge function (internal key; recipient always from the database; escaped HTML from mail-format.ts); delivery status is saved by estim_finish_send and by Nylas status events.

Manual attachments (server flag MANUAL_ATTACHMENTS, off by default; docs/inbox/manual-attachments.sql): people attach library documents or device files (private bucket draft-attachments, company folder) to an email or WhatsApp draft through estim_add_draft_attachment; a trigger moves them to message_attachments when estim_prepare_send creates the approved reply, and email-send and deliverDocumentReply send them (a failed lookup blocks the send; a missing table means none). Sent attachments show on their message and follow it when conversations are merged or split; unsent ones stay with their draft (a merge discards them with it). Only library types every channel can send are offered; the same content (browser SHA-256) is refused twice per draft, a name clash offers Ersätt or Behåll båda with a new name, and delivery claims each attachment reserved→attempted once. The daily retention call drops draft attachments when the draft was untouched for 30 days and removes unreferenced uploads after 24 hours (estim_draft_attachment_cleanup); company deletion empties draft-attachments too.

Manually approved email replies carry the draft's library documents: triggers on messages copy the eligible draft documents into document_ids and reserve them for email-send (docs/channels/manual-email-documents.sql); the email choice is companies.settings[7], falling back to [3].

Customer name from the signature (flag CUSTOMER_NAME_SIGNATURE, test mode, part email; supabase/functions/_shared/signature-name.ts): interpret-request asks for the name the customer signs with and replaces the mail header's sender name only while the customer row is untouched since the mail created it (updated_at = created_at) and the name is written near the end of the latest message; a fact records the replaced sender name. inbound-pipeline.ts is not changed.

Received attachments (PDF/images, max 10 MB) are stored in the private bucket mail-attachments and referenced from messages.attachment_files.

A notification mail (link only, no customer text) is sent when the AI job is done. Email drafts require human approval.

Email (Unipile, API v2): EMAIL_PROVIDER=unipile sends new connections through Unipile; an existing connection keeps the provider that created it (Unipile account ids start with "acc_" and are stored in email_connections.grant_id), routed by _shared/mail-provider.ts. The existing nylas-connect and nylas-webhook functions serve both providers so no new edge function is needed. The account is bound to a company only by the signed account.add/account.reconnect webhook carrying our hashed single-use state, never by the browser redirect; the webhook (header unipile-signature, HMAC over `${t}.${rawBody}`, 5-minute tolerance) answers within Unipile's 5-second limit and processes afterwards with its own retries, re-fetching each mail by id.
The hosted auth link binds whatever mailbox signs in to the company that created it; it is valid 30 minutes and must not be shared (accepted risk).
Binding and revoking for both providers live in _shared/connection-binding.ts: a connection id referenced by any email_connections row is never revoked or deleted (a failed lookup counts as referenced; Nylas reuses the grant id on re-login), a replaced id is revoked only after the new row is saved, and disconnect answers 502 without changing anything when the provider does not confirm the revoke (500 when our own row cannot be read or marked; never ok).
A Unipile account is deleted only when it is a new account.add whose state is expired or used (never while that state's binding is in flight), whose save, account lookup or owner check still fails on the last retry (or hit a unique violation), or whose company/owner is no longer allowed; never on account.reconnect. /epost-klar reports success only from this state's "E-post ansluten" audit event.
Webhook bodies (1 MB) and attachment downloads (10 MB) are read with readBounded; the Unipile auth link offers Google and Outlook only, and Outlook email.new is handled only in the folder with role INBOX.
EMAIL_FLOOD_GUARD_V2 (default off) stores flood mail without AI instead of dropping it (per-sender EMAIL_SENDER_HOURLY_CAP, company EMAIL_INBOUND_HOURLY_CAP, drop only above EMAIL_INBOUND_HOURLY_HARD_CAP or the per-sender EMAIL_SENDER_HOURLY_HARD_CAP), never reads a failed count as 0, and limits unknown senders to AI_UNKNOWN_SENDER_SHARE of AI_DAILY_CAP; decisions live in _shared/mail-flood.ts. Mail-flow tests use the fake database in _shared/test-db.ts, and inbound_pipeline_test.ts holds the golden call list that must stay unchanged while flags are off.
EMAIL_SENDER_CHECK (default off) checks the topmost Authentication-Results header (_shared/sender-auth.ts, quote-aware, compauth/dmarc fail first); an unverified sender is audit-logged, gets a draft warning and no notification mail.
A received mail's sent_at is its Date only within [now - 30 days, now + 5 min], otherwise the receive time; notification mails never go to the connected mailbox itself and stop at NOTIFY_HOURLY_CAP per company and hour.
- Lazy inbox (server flag LAZY_INBOX, off by default; docs/inbox/lazy-inbox.sql): loadWorkspace reads only the rows the lists, cards, Hem and Offerter derive from (estim_workspace_messages/quotes/audit: per thread the latest visible, non-system, customer, outgoing, per-channel and quote messages, the latest quote version, the latest and "won" events) and reports lazy:true; views that show a conversation call useThreadHistory: it opens with the newest 30 messages (getThreadHistory), older pages are read when the view scrolls up to them (useLoadOlderOnScroll, getOlderMessages keyset on sent_at/created_at/id) and the shown conversation starts at the oldest read one; the views land at the end again when the newest messages arrive after opening (useHistoryArrived); src/lib/thread-history-cache.ts keeps pages until the workspace changes, re-reads only open conversations after a change, reads a failed page again after RETRY_MS while the conversation is open, forgets messages that left the conversation once its newest page is read again, and its pages are merged into every snapshot (src/lib/thread-history.ts), Inställningar → Händelser and "Kan vara samma kund" read their own data. The AI and server flows always read history themselves; src/test/lazy-inbox-sql.test.ts proves the lists derive the same values as from the full read.
- Inbox notices (server flag INBOX_NOTIFY, off by default; docs/inbox/inbox-notify.sql): a pg_cron worker (/api/public/inbox-notify-worker, INBOX_NOTIFY_WORKER_SECRET) reads the last hour of customer messages in email, WhatsApp and form threads and mails the company's users through Resend, one mail per conversation, once its AI job has finished (or 4 minutes after the message, per conversation): draft ready (request, customer, address, job, latest quote lines and total, one "Att kontrollera" from the interpretation), no draft, unverified sender or sender to approve (these two carry no customer content). Links are removed from customer text; the button opens /inkorg?konversation=<id> (src/components/estim/conversation-link.ts, remembered across login for 30 minutes). Every handled message is recorded in inbox_notices before sending (30 days); a conversation already answered gets no mail; NOTIFY_HOURLY_CAP is shared. While the worker's heartbeat (inbox_notify_heartbeat) is under 5 minutes old and INBOX_NOTIFY=true for the Edge functions too, notifyDraftReady sends nothing, so each message gets one mail; flag off means no extra read. Rules in src/lib/inbox-notify.ts, layout in src/lib/email-card.ts. The pipelines and n8n are not changed.
- Merge redraft (server flag MERGE_REDRAFT, off by default): after merging email threads the merge server function reports the flag and the browser rewrites the kept thread's draft through the same path as "Försök igen" (never sends) when the customer wrote last and no person wrote or changed the draft (pure rule in src/lib/merge-redraft.ts); a person's draft is kept with a notice.
- Channel auto-reply timing (wait, WhatsApp at most 22 hours, per-channel quiet hours in Swedish time) lives only in supabase/functions/_shared/channel-autoreply-timing.ts, used by both the Edge enqueue hook and decideAutoSend, so the queued time and the worker's send time cannot drift.
- Channel auto-reply (CHANNEL_AUTOREPLY lists channels, e.g. `email`): a listed channel is handled by the module only while the scheduled worker's heartbeat is under 10 minutes old; every other channel keeps the existing WhatsApp auto-send, setting and toggle (docs/channels/channel-autoreply-integration.md).
- Auto-reply price guard (docs/channels/autoreply-price-guard.sql, on once applied; rollback file beside it): estim_autoreply_block_reason, checked inside the three functions that reserve an automatic send, keeps a draft for a person when the interpretation is not hög/medel or when it carries a price (an amount or an attached Offert #…) unless light prices are on for the channel and the confidence is hög; a blocked draft stays an ordinary draft. Light prices (server flag AUTOREPLY_LIGHT_PRICES, off by default; src/lib/autoreply-price*.ts): one switch per channel under a channel that replies automatically in Inställningar → AI (also under the older WhatsApp button) and in both onboarding wizards (draft.ai.light_prices, written after estim_apply_onboarding); saved with the form through the owner-only estim_save_channel_autoreply_price. No row means off, and a missing table hides the switch.
- Questions before price (flag QUESTIONS_FIRST, test mode, parts email and whatsapp; supabase/functions/_shared/questions-first.ts): while the interpretation lists price-deciding follow-up questions (or recommends questions) and fewer than QUESTION_ROUNDS company replies were sent, write-reply only asks them: no amount, no attached quote, no price requirement, and the price box and price choice wait. The price guard and reply safety are unchanged, so such a reply may go out automatically; the price comes afterwards and waits for a person.
- Auto-reply reply safety (docs/channels/autoreply-reply-safety.sql, proposed; rollback beside it): job confidence and reply safety are separate. write-reply verifies in code (_shared/reply-safety.ts, no channel argument) whether an AI draft is a plain question or acknowledgement and records it through estim_record_reply_safety, bound to a checksum of the draft; estim_autoreply_block_reason lets a låg job through only with that verification and no price. Unverified means manual; never trust a model-declared type, and never add a channel-specific exception.
- Coming back counts as an acknowledgement (flag REPLY_DEFER_OK, test mode, parts email and whatsapp): write-reply reads the flag for an AI job and passes allowDefer to verifiedReplyKind (no channel argument); whole sentences like "Jag går igenom underlaget och återkommer med pris eller eventuella frågor." or "Tack, nu har jag det jag behöver" are then an acknowledgement, even after a customer's question, while times, days, dates, bookings, amounts and advice anywhere else still make the reply manual.
- Cases (docs/channels/thread-cases.sql, proposed; rollback beside it): a case is a thread; thread_cases links an add-on to its won parent (tillagg) or a new job to a completed one (uppfoljning) and marks a won case completed (estim_case_complete, no undo). estim_case_receive stores a customer message in an existing thread of any channel: join for an open one, keep_status for a won one (stays 'vunnen'); a completed case never receives. New cases still come from the existing receive functions. Add-ons keep ordinary quote numbers, because max(nr::bigint) in estim_quote/estim_job_quote cannot take '1002-T1'. Nothing uses these objects until the flag CASES is built (steps 9-11). In the inbox an add-on from the same mail thread shows inside its parent's conversation, separate underneath (docs/channels/thread-cases-display.md).
- Automatic WhatsApp sends inherit a default-off company setting unless a nullable thread override explicitly chooses on/off; bind jobs to incoming messages and atomically reserve one AI attempt per provider ID using the shared delivery adapter, so duplicates cannot trigger delivery and failed attempts preserve the draft.

- Invitee names (server flag INVITEE_NAMES, off by default; docs/access/invitee-names.sql): company settings and both onboarding wizards take an optional name per invited person (draft.team entries carry `name`); companyInviter stores it per invitation in company_invitee_names (service role only; a resend copies it within the same company; a failed write never stops the invitation) and both invitation pages fill it in as the editable display name. A new account never gets a blank name (accountNameError in src/lib/invitee-name.ts, and the accept schemas trim and require it). The admin wizard requires the owner's name (start and team step, checked on the server too); invitations an admin sends name the owner's account name, else that typed owner name (onboardingInviterName).
- Invitation card mail (server flag INVITE_MAIL_CARD, off by default; src/lib/invite-card-mail.ts): sendInvitation sends the invitation in the card layout of src/lib/email-card.ts. The owner a company is created for gets "Du är inbjuden till estim" with "Inbjuden av: estim"; everyone else gets "Du är inbjuden till {Företag}" with the inviter's name when known. Link, token, idempotency key and sending are unchanged; flag off keeps today's mail.
- Keep settings mounted; use form-linked save.
- Company documents: private `company-documents` bucket under `<company_id>/` plus company-scoped `company_documents` rows; keeps files tenant-isolated.

- Keep tender analysis isolated; see src/lib/AGENTS.md for its server and parsing boundaries.
- Keep Anbud PDF presentation separate from Excel and cost logic; use existing company identity and app palette, repeat page furniture, and paginate measured text so export styling cannot alter calculated data.
- Bundle Anbud PDF, unchanged formula workbook and source-backed questions in a browser ZIP prepared before download; company logos use private company-scoped storage and authenticated branding reads, never cross-company or demo identity.

- Keep tender room recipes and per-apartment quantity arithmetic in browser-safe pure helpers, and rerun quantities/calculation through the existing private job pipeline to preserve completed contract-analysis results.
- Tender quantities carry the reference calculation's levels: Bekräftad, Räknad and Antagen are counted in the total (Antagen marked for checking); Saknar mängd and posts without catalog type (Saknar pris) stay outside until filled in. Sanity bounds (0–6 bedrooms per apartment, at most 20 pieces per apartment for recipe/per-apartment posts) make a post Saknar mängd instead of summing it.
- Merge tender risks by issue while retaining all citations; index-linked questions enforce clarification coverage, and a private risk-only job preserves the existing analysis run and cost data.
- Persist low-quantity confirmation on calculation bindings and mirror exclusion gates in editable Excel formulas; certainty remains unchanged after confirmation.
- Keep Anbud file/result caches company-scoped and versioned; only approved catalog types enter totals, with unmatched proposals and shared scope-audit output preventing silent omissions.
- Reconcile risk facts and quantity subspaces; flat risk/checklist lists use AF-code links and code-resolved citations, flagging missing sources without failing.
- Store the object model with requirement-engine quantities and link Excel quantities to the Lägenheter sheet only when the sheet reproduces them exactly; the sheet is presentation and never changes calculated data.
- Anbud (server flag ANBUD_ENABLED, off by default; src/lib/anbud-flag.server.ts): loadWorkspace reports `anbudEnabled` and `anbudVisible` (src/lib/anbud-flag.ts) hides every Anbud entry (menus v1/v2, Hem, the onboarding step); /anbud mounts no tender view and returns to Hem, every tender server function refuses with requireAnbudEnabled (getTenderWatch answers enabled:false) and /api/public/tender-job answers 404. Tables, the tender-documents bucket and company logos stay untouched so the flag can be turned on again.
- Test companies and pilot companies (server flag TEST_COMPANY, off by default; docs/feature-flags.md, SQL in docs/access/test-companies.sql): platform admins choose per flag on the admin page "Tester" which companies get it; pilots are invisible to the company (history only in the admin-only feature_test_events, never in its audit log) and a test company sends email and WhatsApp for real.
- estim Samtal (flag SAMTAL, off by default): calls become requests, tasks and quote drafts; data model in docs/samtal/ (only new samtal_ tables, RLS via my_company(), owners see the company and employees their own; calls, jobs and audio are written only by the server; the private samtal-audio bucket has no storage policies and is reached only through short-lived signed links). Isolation is proven on the real SQL in PGlite (src/test/samtal-isolation.test.ts). Pilot companies come from SAMTAL_PILOT_COMPANY_IDS (never hard-coded); Samtal threads are never delivered externally unless SAMTAL_ALLOW_EXTERNAL_SEND=1. Ring estim voice notes enter only through ingestRingNote (provider account or app session) and reach Inkorg with a complete handoff_text for the existing quote engine (docs/samtal/ring-estim.md).
- Lovable plan files (.lovable/drafts, .lovable/plan*) are gitignored; the user does not want plans stored in the repo.
