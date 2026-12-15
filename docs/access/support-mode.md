# Admin Support Mode (flag `SUPPORT_MODE`, off by default)

A platform admin opens a customer company's workspace in a read-only "kundvy" to help with support questions.
Phase 1 is read-only: nothing in the view writes company data, queues an AI job, calls the AI or sends a message.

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

## Isolation from the admin's own workspace

The view (`src/components/estim/support/support-workspace.tsx`) never uses `useWorkspace`, the real store, the
customer-side server functions or the browser Supabase client (`src/test/support-isolation.test.ts` walks the
imports). It mounts only `v2/layout`, `v2/controls`, `v2/scope` and `Icon`. Its data lives only in this tab's query cache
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
