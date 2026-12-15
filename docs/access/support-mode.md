# Admin Support Mode (flag `SUPPORT_MODE`, off by default)

A platform admin opens a customer company's workspace in a read-only "kundvy" to help with support questions.
Phase 1 is read-only: nothing in the view writes company data, queues an AI job, calls the AI or sends a message.
Phase 3 (flag `SUPPORT_ADMIN`, below) adds changes to what every member of the company may change; still nothing is
sent and no AI job is queued.

## How to turn it on (not done yet)

1. Lovable applies `docs/access/support-access-events.sql` (rollback beside it). Until then the view refuses to open:
   the gateway fails closed when it cannot record an access.
2. Secret `SUPPORT_MODE`: unset or `test` means the page "Tester" decides per company (needs `TEST_COMPANY=true`),
   `live` means every active company, `off` means none. See `docs/feature-flags.md`.
3. Production use also needs the customer agreements and privacy requirements to be confirmed.

## Flow

Administration → a company → Åtgärder → "Öppna kundvy" (shown only when `supportAvailability` says the flag is on for
that active company) → `/kundvy/<companyId>`. The banner names the company and has "Avsluta supportläge", which records
the exit, removes the data and returns to the company in Administration.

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
check the thread belongs to the company). Left out:
`companies.inbound_address` and `settings`, message provider ids, storage paths, `delivery_error`,
`channels.phone_number_id` and every `email_connections` credential. No signed file links are created.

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

## Isolation from the admin's own workspace

The view (`src/components/estim/support/support-workspace.tsx`) never uses `useWorkspace`, the real store, the
customer-side server functions or the browser Supabase client (`src/test/support-isolation.test.ts` walks the
imports). It mounts only `v2/layout`, `v2/controls`, `v2/scope`, `Icon` and its own `support-admin.tsx`. Its data lives only in this tab's query cache
under `support-*` keys (`gcTime` 0, no browser storage); a refusal or an exit unmounts the live view and removes them,
leaving the route removes them, and the view closes at once when its data leaves the cache by any other path
(sign-out clears the whole cache). The view checks its access every 15 seconds without reading data and re-reads the
data every 60 seconds (both also on window focus); each call passes the gate again, so a revoked session, a removed
admin role, the flag turned off or a deactivated company hides the data within about 15 seconds.

## Existing components not mounted (limitations)

The inbox, composer, conversation, message, context panel, quote drawer/table, Offerter, settings, company form,
document library, Cases, price boxes and Hem all read `useWorkspace`/the real store or call customer-side server
functions or the browser client (which resolve the caller's own company), or offer actions that write or send. They
cannot be reused without changing them, so phase 1 shows the same data in its own read-only views instead.

The root layout (`src/routes/__root.tsx`) still mounts the admin's own workspace provider, store and toasts on every
page, this one included; the support view never reads them. The admin's own quote drawer and customer view are mounted
through `OwnWorkspaceOverlays` (`src/components/estim/own-workspace-overlays.tsx`), which renders nothing on
`/kundvy` and `/kundvy/...` (`src/lib/support/support-path.ts`), so they cannot show over a support workspace however
the page is reached; their state is untouched and they show again on any other route.

## Access record retention

Rows are append-only for the application (no role may change or delete them; only the database owner could), kept
with no expiry while the company exists, and deleted together with the company (`ON DELETE CASCADE`). Whether records
should outlive a deleted company, and for how long, is still to be decided before production.
