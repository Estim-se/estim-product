# Admin Support Mode (flag `SUPPORT_MODE`, off by default)

A platform admin opens a customer company from Administration and works in **the customer's own workspace**: the
same start page, sidebar, inbox, quotes, settings and channel page the customer uses, showing that company's data,
under a banner with "Avsluta supportläge". Nothing in a visit sends a message, approves a reply, queues an AI job or
calls the AI. With `SUPPORT_ADMIN` on for the company the admin can change what every member of the company may
change (company details, the price list, documents), through the customer's own settings pages; with
`SUPPORT_INTEGRATIONS` the channel help is shown on the customer's Kanaler page.

## The customer's own workspace (how a visit works)

```text
Administration -> "Öppna kundvy" -> /kundvy/<companyId> (names the company for this tab) -> /
   root layout: WorkspaceProvider (the admin's own, paused) > SupportBoundary > the customer's pages
   SupportBoundary -> SupportWorkspaceProvider: WorkspaceContext = the customer's company, via the support gateway
```

- **One seam.** Every customer page reads `useWorkspace()` and saves through `workspace.mutate` or the store.
  `src/components/estim/support/support-provider.tsx` replaces that context for the pages under it: the workspace is
  the target company's (`loadSupportCustomer` -> `src/lib/support/support-customer.server.ts`, the same shape as
  `loadWorkspace`, every query filtered on the company and every row checked again), and the store is a separate
  instance whose saves are planned by `src/lib/support/support-store.ts`. No page was copied.
- **Saves.** Only two kinds of save pass, both through yesterday's audited functions
  (`supportSaveCompany`, `supportSaveMoment` -> `docs/access/support-admin-changes.sql`): company details and
  price-list items ("Lägg till moment" and edits in Inställningar -> Priser, saved with the form's own button). Each
  changed field carries the value the admin saw, so a customer's newer edit is refused, never overwritten. Every other
  save (approve, send, drafts, quotes, conversations, new requests, automatic replies) is refused in the browser
  before any request, with "Det här går inte att göra i supportläget.". The store's AI and delivery hooks always
  refuse.
- **Owner-only rules.** The workspace says role `användare` and `platform: false`: the pages' own owner-only locks
  (docs/channels/owner-only-ai-settings.md) apply unchanged, Team and the onboarding card are not shown, and the admin
  is never a member or owner of the customer. The menu shows the admin's own name.
- **No way to the admin's own company.** Pages that talk to the server on their own (about 40 files: server
  functions under the caller's RLS, the browser database client, Edge Functions) would reach the admin's OWN company.
  While a company is open, the request guard in `src/lib/support/support-session.ts` refuses every request from the
  tab except the support gateway's server functions, sign-in housekeeping (`/auth/v1/`) and the signed upload link the
  gateway issued for this company's support folder. It is one place and fails closed (no gateway registered: every
  server function is refused). The admin's own workspace provider is paused (no read, no polling, no realtime), every
  cached answer is dropped when a visit starts and ends, and pages outside the customer's five (Administration,
  Anbud, Samtal, onboarding) show "Sidan är inte tillgänglig i supportläget".
- **Where a customer page cannot be used as it is.** Three places, each showing the gateway's own audited panel
  inside the customer's page (`support-pages.tsx`, loaded only in support mode): Inställningar -> Dokument (the
  library uploads straight to storage as the caller's company; the support editor adds and edits, never deletes or
  opens files), Kanaler (the cards connect the caller's own mailbox and number; the support panel shows the
  customer's channels and the audited WhatsApp steps) and the logo (hidden). Price import from a file and staged
  onboarding price files are hidden.
- **Support tools.** "Diagnostik" in the banner opens `/supportverktyg` inside the customer's page frame: the
  company diagnostics, one conversation's diagnostics and the support change log (the panels of phases 2 and 3).
- **Ending.** "Avsluta supportläge" records the exit, drops the store and every cached answer, returns to the
  company in Administration and reads the admin's own workspace again. Signing out ends the visit too. A refusal from
  the gate (session, admin role, flag, company, access record, expired support session) closes the view ("Kundvyn är
  stängd"), drops the data and keeps the guard on until the admin leaves; the access check runs every 15 seconds and
  on focus, the data is read again every 60 seconds.
- **In the tab.** Only the company id is kept (session storage, this tab), so a reload stays in the visit and passes
  the gate again; no customer data is stored in the browser.
- **Decision (2026-12-16).** The workspace rows are the ones the customer's own people see (including settings,
  delivery errors and the WhatsApp number id), because the pages need them; mailbox credentials are not part of the
  workspace and are never read. The reduced snapshot of phase 1 (`loadSupportWorkspace`, `loadSupportThread`) is no
  longer shown anywhere; its functions remain behind the same gate until they are removed.

Tests: `src/test/support-session.test.ts` (guard), `support-store.test.ts` (save rules), `support-customer.test.ts`
(company filter), `support-provider.test.tsx` (pages get the customer's company, refusals, exit),
`support-price-list.test.tsx` (the customer's original price list), `support-isolation.test.ts` (imports).

## How to turn it on (not done yet)

1. Lovable applies `docs/access/support-access-events.sql` (rollback beside it). Until then the view refuses to open:
   the gateway fails closed when it cannot record an access.
2. Secret `SUPPORT_MODE`: unset or `test` means the page "Tester" decides per company (needs `TEST_COMPANY=true`),
   `live` means every active company, `off` means none. See `docs/feature-flags.md`.
3. Lovable Preview only: secret `SUPPORT_MODE_PREVIEW=live` (off by default) makes `SUPPORT_MODE` count as `live`
   for a request only when all of these hold (`src/lib/support/support-preview.ts`): the server was built in
   `development` mode (fixed at build time: Lovable's sandbox dev server and preview builds; the published
   `vite build` is `production`, so the published app never turns it on), and the request's own URL is this project's
   editor preview host (`id-preview--<project id>.lovable.app`, `id-preview-<label>--<project id>.lovable.app` or
   `<project id>.lovableproject.com`; never another project, `preview--<slug>`, `project--<id>-dev`, which receives
   production webhooks, or a published host). Forwarded headers are never read. The host is defence in depth only: on
   a development server it comes from the Host header. Preview reads the same database, so the data is real and every
   access is recorded; the whole gate still applies. To stop it, remove the secret or set it to `off`.
   Assumption to confirm with Lovable: the published app is always built with `vite build` (mode `production`).
4. Production use also needs the customer agreements and privacy requirements to be confirmed.

## Flow

Administration → a company → Åtgärder → "Öppna kundvy" (shown only when `supportAvailability` says the flag is on for
that active company) → `/kundvy/<companyId>` → the customer's start page. The banner names the company and has
"Avsluta supportläge", which records the exit, removes the data and returns to the company in Administration.

## The gate (`src/lib/support/support-gate.server.ts`)

Every support server call (`src/lib/support/support.functions.ts`), in this order:

1. `SUPPORT_MODE` can be on at all (secrets only; no database read, no service-role client).
2. The caller's session is valid (`estim_session_valid`) and they are a platform admin now (`readAccess` on their own
   RLS client). Nothing is cached, so sign-out, session revocation or a removed admin role refuse the next call.
3. `featureForCompany(service role, target company, 'SUPPORT_MODE')`: the target company, never the admin's own.
4. The target company exists and is active. Deactivated companies are excluded.
5. A record in `support_access_events` (admin's user id, company, action). `open` and `exit` are always recorded;
   `refresh` (periodic reads and access checks) and `thread` (one conversation) only when the same admin has no such
   record for that company (and conversation) in the last 15 minutes, decided on the server. If the record cannot be
   looked up or written the call is refused.

Only then does `src/lib/support/support-snapshot.server.ts` read, with explicit columns and an explicit
`company_id` filter on every query, and every returned row is checked again against the company in code, so an
inconsistent foreign key or nested reference never brings another company's row in (a conversation's messages also
check the thread belongs to the company). Left out of the snapshot (diagnostics show some of them, masked or
redacted, see below):
`companies.inbound_address` and `settings`, message provider ids, storage paths, `delivery_error`,
`channels.phone_number_id` and every `email_connections` credential. No signed file links are created.

## Diagnostics (phase 2)

The tab "Diagnostik" and "Visa diagnostik" under a conversation explain what happened without changing anything.
They read through `loadSupportDiagnostics` (gate action `refresh`) and `loadSupportThreadDiagnostics` (gate action
`thread`, after the same ownership check as the conversation), only while the tab or section is open, so no new SQL
and no new audit action is needed. The reader is `src/lib/support/support-diagnostics.server.ts`; columns are listed
in `DIAGNOSTIC_COLUMNS` (`src/lib/support/support-diagnostics-rules.ts`) and every read is filtered on the company
(and conversation) and checked again in code.

- Company: WhatsApp number id (last four characters), whether WhatsApp sending is configured on the server (a
  boolean, never the address), WhatsApp number requests (phone masked), email connection (address, provider, status,
  last event; never `grant_id`), automatic-reply settings per channel, light prices, the `CHANNEL_AUTOREPLY` channels
  and whether its worker ran in the last 10 minutes, the inbox notice worker's last run, the document switches, the
  listed flags that are on for the company, the latest AI jobs (queued/running over 10 minutes marked stuck), AI call
  errors (step, model, prompt version, error, time, tokens; never the AI's input or output), automatic-reply jobs and
  messages with a delivery error.
- Conversation: status, autopilot and both automatic-reply overrides, the saved interpretation, each draft with its
  warnings, verified reply kind (`estim_reply_safety_kind`, valid only while the text is unchanged) and the price-guard
  answer, a person's held draft, every quote version, sent quotes (decision, opened, expiry; never the token, PDF paths
  or IP hash), AI and automatic-reply jobs, each message's delivery status and error and whether a person approved it
  (never the user id), the conversation's audit events and inbox notices.
- The price-guard answer comes from `estim_autoreply_block_reason`, the IMMUTABLE rule the send paths use, called with
  the same inputs (interpretation, draft text, attachments, light prices for the conversation's channel, verified
  kind). It reads only its arguments; it is the only database function the support code calls
  (`src/test/support-isolation.test.ts` enforces this). If it cannot be called, no answer is shown.
- Error and provider texts pass `redactDiagnostic` (tokens, keys, signed URL parameters, credentials in URLs, long
  key-like strings) and are cut to 400 characters. The two heartbeat tables are global (one time, no company data).
- A table that does not exist yet is listed as missing instead of shown as empty; any other failed read refuses.

## Customer administration (phase 3, flag `SUPPORT_ADMIN`, off by default)

With `SUPPORT_ADMIN` on for the company as well (same flag rules; `SUPPORT_MODE` must be on too) the view can change
what every member of the company may change (docs/channels/owner-only-ai-settings.md):

- Företag: name, signature, e-mail on quotes, hourly rate, travel fee; the price list (add an item, change any field,
  switch an item off; items are not deleted).
- Dokument: add a document (PDF or image, 10 MB), change its name, type and description. While the AI may
  attach library documents (the owner's switches `settings[3]`/`[7]`, shown read-only) the editor warns that a new
  document can be attached to future replies, and the admin must confirm that before the upload starts.
- Not offered: removing a document (deleting stays with the company's owner, decision 2026-12-15), the document
  switches, automatic replies (company, channel, conversation), light prices and the quote
  profile (all owner-only), anything in channels, conversations, drafts or quotes.

How a change is authorized:

1. `SUPPORT_MODE` and `SUPPORT_ADMIN` possible from the secrets (no read otherwise), the support gate (session,
   platform admin now, flag for the company, active company, access record as `refresh`), then `SUPPORT_ADMIN` for
   the company (`featureForCompany`).
2. One explicitly authorized database function per kind of change (`docs/access/support-admin-changes.sql`,
   service role only): it checks again that the actor is a platform admin, the company is active and the actor's
   latest access record for the company is an `open`/`refresh` from the last 20 minutes and not an `exit`; refuses
   unknown fields and bad values; compares every changed field with the value the admin saw and refuses a stale
   change (so a customer's own edit meanwhile is never overwritten); and, in the same transaction, appends a row to
   `support_change_events` (actor, company, operation, target, field names; no values) and a row to `audit_log` with
   `user_id` = the admin, so the change shows in the customer's "Händelser" as "Supportläge: …" under the admin's
   real name (the existing trigger fills the name from the admin's profile; field names only, no values; decision
   2026-12-15). No table is written directly.
3. Uploads: the server chooses `<company>/support/<upload id>-<name>` in the private `company-documents` bucket and
   returns a signed upload link for exactly that path; after the upload it checks age (10 minutes), size and real file
   type (same rules as onboarding uploads) before registering the file, and removes it on any refusal. Uploads that
   were never confirmed are removed after 20 minutes, the next time an upload is prepared for that company.

`support_change_events` is internal like `support_access_events` (not visible to customers, append-only, deleted with
the company); the customer sees the same changes through its own `audit_log` rows. The view lists the latest 50
changes. Until the SQL is applied the editors say so and nothing can be changed.

## Access record retention

Rows are append-only for the application (no role may change or delete them; only the database owner could), kept
with no expiry while the company exists, and deleted together with the company (`ON DELETE CASCADE`). Whether records
should outlive a deleted company, and for how long, is still to be decided before production.

## Phase 4: integrations and onboarding (flag `SUPPORT_INTEGRATIONS`, off by default)

Needs `SUPPORT_MODE` for the same company. Registered in `FEATURE_FLAGS`, so it can be switched on per test company
on the page "Tester" like the other support flags. With it on, the support view gets a "Kanaler" tab
(`src/components/estim/support/support-integrations.tsx`); with it off the tab is hidden and nothing else changes.
No SQL: phase 4 adds no table or database function.

Both server functions (`loadSupportIntegrations`, `supportManageWhatsApp` in `src/lib/support/support.functions.ts`)
check `SUPPORT_INTEGRATIONS` from the secrets, then run the whole support gate (session, platform admin now,
`SUPPORT_MODE` for the company, active company, access record), then `SUPPORT_INTEGRATIONS` for the company.

- **WhatsApp.** The tab shows the company's latest requests (number, display name, status, failure reason) and
  whether a number is connected (only the last four digits of `phone_number_id`). While `WHATSAPP_ONBOARDING` is `1`
  the admin can mark a request in progress, failed (with the reason shown to the customer) or cancelled, and connect
  or replace the number. These are the existing platform-admin steps in `src/lib/whatsapp-admin.server.ts`, called
  unchanged: `support-integrations.server.ts` first checks that the request is an open request of the gated company
  (that module's own status steps look a request up by id only), and the number is always saved for the gated
  company. Each step writes that module's own `audit_log` event with the admin's user id, as on the Administration
  page. Connecting asks for a confirmation that incoming WhatsApp messages to the number will reach this company.
  Nothing is sent and no AI job is queued.
- **Email.** Read-only: address, provider, status, last event and watch address (never the connection id), with what
  the owner should do and the owners' names and sign-in addresses to contact. Connecting, reconnecting and
  disconnecting stay the owner's own sign-in with Google or Microsoft (`nylas-connect` is owner-only); support mode
  cannot start, finish or revoke a mailbox connection.
- **Onboarding.** Read-only: status, each step's state and pending invitations (address, role, expiry; never the
  token). The onboarding is continued and invitations are sent from Administration, as today.

Limitations: disconnecting a WhatsApp number is not offered, because no existing authorized mechanism does it; the
email OAuth flow is not offered, by design. The refusals `integrations_off`, `wa_off`, `wa_failed` and `invalid` are
shown inside the tab; every other refusal closes the view as in phase 1.
