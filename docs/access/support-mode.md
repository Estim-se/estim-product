# Admin Support Mode (flag `SUPPORT_MODE`, off by default)

A platform admin opens a customer company's workspace in a read-only "kundvy" to help with support questions.
Phases 1 (view) and 2 (diagnostics) are read-only: nothing in the view writes company data, queues an AI job, calls
the AI or sends a message.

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

## Isolation from the admin's own workspace

The view (`src/components/estim/support/support-workspace.tsx`) never uses `useWorkspace`, the real store, the
customer-side server functions or the browser Supabase client (`src/test/support-isolation.test.ts` walks the
imports). It mounts only `v2/layout`, `v2/controls`, `v2/scope`, `Icon` and its own `support-diagnostics.tsx`. Its data lives only in this tab's query cache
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
