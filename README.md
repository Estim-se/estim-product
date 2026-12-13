# Setup Checklist

Generic setup and configuration steps for running and deploying the application.

## 1. Local Development

Requirements: Node.js 20+, npm, and Deno (for Edge Function tests).

```sh
git clone <repository-url>
cd <repository-name>
npm install
npm run dev
```

Useful local checks:

```sh
npx tsc --noEmit
npx vite build
deno test --allow-env --allow-net supabase/functions/_shared/
```

### Tests

Run required CI tests with `bun run test`. Run historical Samtal proposals explicitly with
`bun run test:samtal-proposals`. Both commands require Linux network-namespace isolation and installed dependencies;
see [Samtal test inventory, prerequisites and results](docs/samtal/testing.md).

## 2. Core Environment Variables / Secrets

Configure these in your hosting environment and Supabase Edge Function secrets (never commit secret values):

### Required
- `SUPABASE_URL` — Supabase project URL
- `SUPABASE_PUBLISHABLE_KEY` — Supabase anon/publishable key
- `SUPABASE_SERVICE_ROLE_KEY` — Supabase service-role key (server/Edge Functions only)
- `APP_URL` — Canonical HTTPS application URL (e.g. `https://app.example.com`)
- `INTERNAL_FUNCTION_KEY` — Random secret (32+ chars) for internal server-to-Edge-Function calls
- `ESTIM_AI_JOB_SECRET` — Random secret (32+ chars) for background AI job dispatch
- `ANTHROPIC_API_KEY` / `LOVABLE_API_KEY` — AI provider key (server/Edge Functions only)

### Email Provider (Unipile or Nylas)
- `EMAIL_PROVIDER` — `unipile` or `nylas`
- For Unipile: `UNIPILE_API_URL`, `UNIPILE_API_KEY`, `UNIPILE_WEBHOOK_SECRET`, optional `UNIPILE_REDIRECT_URI`
- For Nylas: `NYLAS_API_URI`, `NYLAS_CLIENT_ID`, `NYLAS_API_KEY`, `NYLAS_REDIRECT_URI`, `NYLAS_WEBHOOK_SECRET`
- Inbound protection flags (recommended in production):
  - `EMAIL_INBOUND_LEVEL` — `0` (off) to `3` (strict threading, quarantine, skip audit)
  - `EMAIL_SENDER_CHECK` — `true`
  - `EMAIL_FLOOD_GUARD_V2` — `true`
- Optional caps: `AI_DAILY_CAP`, `AI_UNKNOWN_SENDER_SHARE`, `EMAIL_HOURLY_CAP`, `EMAIL_INBOUND_HOURLY_CAP`, `EMAIL_INBOUND_HOURLY_HARD_CAP`, `EMAIL_SENDER_HOURLY_CAP`, `EMAIL_SENDER_HOURLY_HARD_CAP`, `NOTIFY_HOURLY_CAP`, `NOTIFY_ENABLED`

### System Email (Resend)
- `RESEND_API_KEY` — Resend sending-access key scoped to your sending subdomain
- `RESEND_FROM` — Verified sender address (e.g. `App <notify@mail.example.com>`)
- `RESEND_NOTIFY_ENABLED` — `true` (off by default)
- Optional: `RECONNECT_NOTIFY_COOLDOWN_HOURS` (default `24`), `OPS_ALERT_EMAIL`

### WhatsApp (Optional)
- `N8N_WA_SEND_URL` — HTTPS webhook URL for outbound WhatsApp delivery
- `N8N_SHARED_SECRET` — Shared secret (32+ chars) for inbound/outbound webhook auth

### Feature flags (all off by default)
- `VITE_NEW_UI` — `off` (fallback), `preview`, `on` or `default` for the new look. In `preview` each person opts in; `default` starts with the new look and allows switching to the old look (choice stored per browser); `on` forces the new look for everyone. This project uses `default` (build-time variable, rebuild after changing).
- `EMAIL_QUOTE_TRIM` — Edge Function secret read by `nylas-webhook`. Unset: received mail is cleaned exactly as before. `shadow`: the stored text is unchanged and the log gets one line per mail with the new rule's name and text lengths (never mail text). `true`: an email reply stores only the new text when the quoted history is confirmed word for word against a mail estim sent in that conversation; forwards and replies written inside or below the quote are stored whole; everything else, including any failed lookup, is cleaned as before. Applies to new mail only; not deployed or set anywhere yet
- `INVITE_FLOW_V2` — `true` turns on the new invitation flow (needs the Resend settings above and `APP_URL`)
- `INVITE_MAIL_CARD` — `true` sends invitation mails (flow v2) in the card layout with the estim icon and wordmark
- `MEMBER_REMOVAL_V2` — `true` disconnects a removed person's own mailbox and sends them an information mail
- `VITE_NO_COMPANY_PAGE` — `true` shows a signed-in person without a company how to get back in, instead of the empty app (build-time variable, rebuild after changing)
- `VITE_UNREAD_TITLE` — `true` shows the number of unread conversations in the browser tab's title while the tab is in the background, switching with the page title every 10 seconds; real companies only, never demo data. This project uses `true` (build-time variable, rebuild after changing)
- `DEACTIVATION_DISCONNECTS_EMAIL` — `true` disconnects a company's mailbox when a platform admin deactivates it, retries once a day for at most 7 days (reason in the audit log, then a warning in the admin panel and a mail to platform admins), with a "Koppla från e-post" button in the admin panel (needs `INTERNAL_FUNCTION_KEY` and `SUPABASE_URL` for the app server)
- `COMPANY_DEACTIVATION_NOTIFY` — `true` sends every current company member a separate information mail when a platform admin changes the company from active to deactivated, using the existing branded system-mail template and Resend settings. Off by default; already inactive companies and activation do not send a mail. Delivery failures are shown to the admin without undoing deactivation. Independent of mailbox disconnection and retention warnings; no schedule or database change is needed.
- `ACCOUNT_RETENTION` — `true` turns on deletion of accounts without a company: the daily run (`/api/public/account-retention`), warning mails, the settings in the admin panel and the date on the no-company page. Nothing is warned or deleted until a platform admin switches it on in the admin panel (off to begin with). Needs `docs/access/account-retention.sql` applied and its two Vault secrets
- `COMPANY_RETENTION` — `true` turns on deletion of deactivated companies with their files and their members' accounts, the same way, with its own switch in the admin panel. Needs `docs/access/company-retention.sql` applied as well
- `WHATSAPP_ONBOARDING` — `1` shows the new WhatsApp card on Kanaler (no webhook or phone_number_id fields) and 'WhatsApp att ansluta' in Administration (server secret, only the exact value `1` turns it on)
- `ONBOARDING_V2` — `1` turns on the admin wizard 'Nytt företag' in Administration and the owner's 'Kom igång' wizard, both only with the new look (server secret, only the exact value `1` turns it on)
- `CHANNEL_AUTOREPLY` — lists the channels the channel auto-reply module handles: `email`, `email,whatsapp`, or `1` for both (unset, empty or `0` keeps today's behaviour). Merged and active in production, currently configured as `email,whatsapp`; the database runtime contract, channel hooks and the scheduled `channel-autoreply-worker` are applied and live. A listed channel is handled by the module only while the worker's heartbeat is under 10 minutes old, and the worker fails closed when a capability is missing. Per-company auto-reply settings stay off by default until an owner enables them in Settings. Set the same value in the app secrets and the Edge Function secrets. See [channel auto-reply integration contract](docs/channels/channel-autoreply-integration.md).
- `CHANNEL_AUTOREPLY_WORKER_SECRET` — dedicated server-only credential (32+ characters) for `POST /api/public/channel-autoreply-worker`, supplied in `x-estim-autoreply-secret`. No credential or schedule is created by adding this code. Never reuse provider, inbound or AI-job secrets.
- `MAILBOX_CHANGE_REPLY` — Edge Function secret (read by `nylas-webhook`, `write-reply` and `email-send`; deploy all three), value exactly `true`. Once the table in `docs/channels/message-mailbox.sql` exists, each received mail's company mailbox is stored, and when the customer's latest mail came in to another mailbox than the connected one the e-mail draft itself starts with the new-address note and a sentence naming the earlier quote, so the person approving can edit or remove them; the approved text is then sent unchanged as a new mail with the conversation quoted (the earlier quote's PDF follows while the text still names it). For mail received before the table existed, or without the table: when a company has changed mailbox and the customer's mail therefore cannot be answered in its mail thread (Unipile answers 400 `provider/invalid_parameters`), the approved reply goes out as a new mail from the current mailbox with a first line saying the company replies from a new address, a sentence naming the quote sent earlier in the conversation (its PDF attached again when it fits and the quote is still current), and the customer's text and the company's latest reply quoted; the person who approved it gets a notice. Off: such a reply stays not sent with today's message
- `SENT_QUOTE_VIEW` — server secret for the app, value `true` or `1`: in Inkorgen the box under a sent quote message shows the price and lines that message carried (its `sent_quotes` row, read per message under the signed-in person's RLS), with a chevron that folds out the sent lines and "Öppna PDF" only when a PDF is stored. No row (sent before the table existed), a failed read or the flag off keeps today's box
- `QUOTE_AUTO_ATTACH` — server secret for the Edge Functions (read only by `write-reply`), value `true` or `1`: when the AI reply must contain a price (the first price or a changed one) the draft gets `Offert #<nr>` attached, as Bifoga in the quote panel does; other attachments are kept and the same quote is never added twice. Questions only or an unchanged price attach nothing. The auto-reply price guard keeps a draft with an attached quote for a person.
- `INBOX_NOTIFY` — `true` turns on one notice mail per conversation for every customer message in Inkorgen (email, WhatsApp, web form): draft ready, no draft could be made, an unverified sender or a sender to approve. Set it for both the app and the Edge functions (the email pipeline's own notice then stops while the worker runs). Needs the Resend settings above, `docs/inbox/inbox-notify-safe.sql` applied (tables and the every-minute schedule) and `INBOX_NOTIFY_WORKER_SECRET`
- `TEST_COMPANY` — `true` (or `1`, `on`, `live`) turns on test companies: "Nytt testföretag" for a platform admin without a company, "Gör till testföretag" on the admin's own company, the label "Testföretag" and the admin page "Tester", where a platform admin ticks which implementations are on in their own test company right now and adds pilot companies per implementation (sortable by date or A–Ö, grouped per implementation; nothing else is affected). Pilots are invisible to the company: no label and nothing in its event log; the change history is shown to platform admins only. Needs `docs/access/test-companies.sql` applied; without it nothing is marked. Off: none of this shows and nothing extra is read.
- Flags listed in `FEATURE_FLAGS` (`supabase/functions/_shared/feature-flag.ts`) — each one's own secret: `live` (or `1`, `true`, `on`) for every company, `off` (or `0`, `false`) for none whatever the page says, unset to let the page "Tester" decide (on in the companies chosen there: a test company where its admin ticked it, or a pilot company; off everywhere else). The choices stay saved while the secret is `live` or `off` and apply again once it is unset. Live is only ever set here, never on the page. A flag an Edge Function reads must be set for the Edge Functions too, and `TEST_COMPANY` as well when it is tested there
- `INBOX_NOTIFY_WORKER_SECRET` — dedicated server-only credential (32+ characters) for `POST /api/public/inbox-notify-worker`, supplied in `x-estim-inbox-notify-secret`; add it directly in Lovable Secrets and store the same value in Supabase Vault as `inbox_notify_worker_secret` before applying `docs/inbox/inbox-notify-safe.sql`. Never commit or print the value

- `estim_app_url` — add the canonical HTTPS app URL directly in Supabase Vault before applying `docs/inbox/inbox-notify-safe.sql`; configure the matching `APP_URL` in Lovable Secrets. The safe SQL uses these existing Vault entries and does not create or display them.

## 3. DNS & Transactional Email Setup (Resend)

1. Verify a dedicated sending subdomain (e.g. `mail.example.com`) with SPF, DKIM, and DMARC records.
2. Start DMARC with `p=none`, confirm SPF/DKIM pass, then tighten to `p=quarantine` -> `p=reject`.
3. Create a sending-only API key restricted to that subdomain and store it as `RESEND_API_KEY`.

## 4. Supabase Dashboard Configuration

1. **Authentication -> URL Configuration:**
   - Set **Site URL** to your canonical `APP_URL`.
   - Add exact **Redirect URLs** only (avoid broad wildcards).
2. **Authentication -> SMTP Settings** (requires Owner/Admin):
   - Enable Custom SMTP with `smtp.resend.com`, port `465`, username `resend`, password `<RESEND_API_KEY>`, and a verified sender on your subdomain.
3. **Authentication -> Email Templates:**
   - Localize Invite, Magic Link, and Reset Password templates as needed.
4. **Authentication -> Rate Limits & Bot Protection:**
   - Set appropriate hourly email limits and optionally enable Cloudflare Turnstile / hCaptcha.
5. **Storage:**
   - Verify private buckets (`mail-attachments`, `company-documents`, `company-logos`, `price-files`) have `public = false` and company-scoped RLS policies.

## 5. Email Webhook & Edge Functions

1. Deploy Edge Functions (`nylas-webhook`, `nylas-connect`, `email-send`, `triage-email`, `interpret-request`, `write-reply`, `extract-prices`).
2. Register the provider webhook endpoint pointing to `<SUPABASE_URL>/functions/v1/nylas-webhook` and copy the signing secret into `UNIPILE_WEBHOOK_SECRET` (or `NYLAS_WEBHOOK_SECRET`).
3. Subscribe to account lifecycle, inbound mail, and bounce events in your email provider dashboard.
