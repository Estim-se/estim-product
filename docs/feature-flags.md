# Feature flags with a test mode, test companies and pilot companies

A new implementation can be tried in the live app without changing anything for the companies that use it. Its flag
is off for everyone, on only in the companies a platform admin chooses (their own test company and any pilot
companies), or live for everyone. Using the test mode is optional: a plain on/off secret, as every older flag has, is
still fine.

- Shared rules: `supabase/functions/_shared/feature-flag.ts` (app server, browser and Edge Functions run the same code)
- App server: `src/lib/test-company.server.ts`, `src/lib/test-company.functions.ts`, `src/lib/test-company-rules.ts`
- Browser: `src/lib/feature-flag.ts`, `src/components/estim/test-company.tsx`, `src/components/estim/test-company-chip.tsx`
- SQL: `docs/access/test-companies.sql` (rollback beside it), applied by Lovable
- Tests: `src/test/feature-flag.test.ts`, `src/test/test-company-*.test.ts(x)`, `src/test/test-companies-sql.test.ts`

## Secrets

All secrets are set in Lovable → Secrets. Edge Functions have their own secrets: a flag that an Edge Function reads
must be set there too, and so must `TEST_COMPANY` when the flag is tested there.

| Secret | Value | Effect |
|---|---|---|
| `TEST_COMPANY` | `true` (also `1`, `on`, `live`) | Main switch. Turns on test companies, pilot companies, the label "Testföretag" and the admin page "Tester". |
| `TEST_COMPANY` | not set, or anything else | Everything below is off: nothing shows, nothing extra is read, flags left to the page are off for everyone. |
| a listed flag, e.g. `NY_GREJ` | `test` (or not set / empty) | The page "Tester" decides: on in the companies chosen there, off everywhere else. `test` says so explicitly; an empty or missing secret means the same. |
| a listed flag | `live` (also `1`, `true`, `on`) | On for every company. The page shows the row locked as "Live för alla (Secrets)". |
| a listed flag | `off` (also `0`, `false`) | Off for every company, chosen companies included (an emergency stop). The page shows it locked as "Avstängd i Secrets". |
| a listed flag | anything else (a typo) | Off, so a mistake never turns something on. |

Live is only ever set in the secrets; the page cannot make anything visible to every customer. The choices on the page
stay saved while a flag is `live` or `off`, and apply again once the secret is set back to `test` (or removed). A row disappears from the page
only when its flag is removed from `FEATURE_FLAGS` in the code.

## Flags with parts (channels, steps, kinds, …)

A flag can be split into parts that are switched one by one: `parts: ['email', 'whatsapp']` for something that works
per channel (today `PRICE_GAP_BOX`, `QUOTE_KEEP_EDITS`, `QUESTIONS_FIRST` and `PORTAL_CHOICE_VERSION`, whose part is the thread's channel), or any names the implementation needs
(`parts: ['offert', 'faktura']`). Part names are lower case (a-z, 0-9, _). The page "Tester" shows one box per part
(e.g. "Prisrutan … · E-post" and "… · WhatsApp") for your test company and for each pilot company; each choice is saved
as the flag's name plus the part (`PRICE_GAP_BOX_EMAIL`). Nothing else has to be registered: adding a part to the list
is enough. A nicer name on the page can be added in `PART_LABELS` (otherwise "offert" is shown as "Offert").

The secret names the live parts, so every combination works:

| Secret | Email | WhatsApp |
|---|---|---|
| `test` (or not set / empty) | on the page | on the page |
| `email,test` | live for every company | on the page |
| `whatsapp,test` | on the page | live for every company |
| `live` (or `email,whatsapp`) | live | live |
| `email` | live | off |
| `whatsapp` | off | live |
| `off` (or `0`, `false`) | off | off |

`live` turns every part on at once, however many there are. **CASES:** its parts are `email` and `whatsapp` since
#362 step 2, so `CASES=live` now also turns WhatsApp's case routing on for every company; set `CASES=email` to keep
email live and WhatsApp off. Unknown words are ignored, so a typo turns nothing on,
and the values the channel lists had before mean what they always meant for every company not chosen on the page. To
test only email, tick only the email box; add WhatsApp later.

A secret read by the app server (Lovable → Secrets) and by the Edge Functions (their own secrets) needs the same value
in both, and `TEST_COMPANY=true` for the Edge Functions too when testing there.

**Channels:** a flag whose parts are conversation channels is read with the channel helpers, which also map a thread's
stored channel (`wa` is WhatsApp). A new channel such as SMS goes into `CHANNELS` in
`supabase/functions/_shared/feature-flag.ts` once a feature handles it, and into the feature's `parts`.

## Example: two small implementations

**A. An on/off flag: notes on the customer card.**

```ts
// 1. supabase/functions/_shared/feature-flag.ts: the only list
KUNDNOTERING: { label: 'Anteckningar på kundkortet', added: '2026-12-14' },

// 2. src/lib/customer-notes.functions.ts: every server function starts with the check
export const saveCustomerNote = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parseCustomerNote)
  .handler(async ({ context, data }) => {
    await requireFeature(context.supabase, 'KUNDNOTERING');
    // ... save the note
  });

// 3. The customer card
{featureVisible(workspace, 'KUNDNOTERING') && <CustomerNotes customerId={id} />}
```

Secret `KUNDNOTERING=test`: tick it on the page for your test company (and pilots). Secret `KUNDNOTERING=live`: on for
every company; the page shows it locked as live.

**B. A flag with parts: automatic reminders for quotes and invoices.**

```ts
// 1. The only list
PAMINNELSE: { label: 'Automatiska påminnelser', added: '2026-12-14', parts: ['offert', 'faktura'] },

// 2. Server functions of one part
await requireFeaturePart(context.supabase, 'PAMINNELSE', 'offert');

// 3. The browser, per part
{featurePartVisible(workspace, 'PAMINNELSE', 'faktura') && <InvoiceReminders />}

// 4. A daily job with the service role, per company
const parts = await featurePartsForCompany(supabaseAdmin, companyId, 'PAMINNELSE'); // e.g. ['offert']
if (parts.includes('offert')) await remindQuotes(companyId);

// 5. An Edge Function
const parts = await featurePartsForCompany(name => Deno.env.get(name), db, companyId, 'PAMINNELSE'); // from ../_shared/feature-flag.ts
```

Secret `PAMINNELSE=offert,test`: quote reminders live for everyone, invoice reminders only where ticked. `PAMINNELSE=live`:
both live. A misspelt part (`'fakture'`) does not compile, because the parts come from the list.

**Tests for either:** stub the secrets with `vi.stubEnv`, and check that off refuses before the database, that a
company chosen on the page gets it (and only the chosen part), and that `live` gives it to everyone.

## Turning it on (once)

1. Ask Lovable to apply `docs/access/test-companies.sql` (`docs/inbox/check-applied-sql.sql` shows whether it is applied).
2. Set `TEST_COMPANY=true` in the secrets.
3. As a platform admin in Administration: without a company, "Nytt testföretag" creates one and makes you its owner
   (no invitation). With a company, "Åtgärder → Gör till testföretag" marks your own company; nothing is moved,
   deleted or disconnected, and "Ta bort testmarkering" undoes it (its choices on the page go with it).

A test company is an ordinary company: a mailbox or WhatsApp number connected to it receives and sends for real.

## The admin page "Tester"

Administration → Tester lists every flag in `FEATURE_FLAGS`, sortable newest first, oldest first or A–Ö, grouped by
`group`, with a search over names, descriptions, groups and pilot company names. Per flag:

- **The box** turns it on or off in your own test company (locked when you have none).
- **Pilot companies**: "Lägg till pilotföretag…" turns it on for an active ordinary company, × turns it off again at
  once (its server functions refuse straight away; the screen follows on the next refresh).
- **Pilots are invisible to the company**: no label, nothing in its event log. Only platform admins see the label
  "Pilot" in the company list and the history "Senaste ändringar" at the bottom of the page.

## Adding a flag with a test mode

Do every step, or none: a listed flag whose server functions lack `requireFeature` (or `requireFeaturePart`) stays reachable while it is off. The steps below are for an on/off flag; a flag with parts uses the part helpers shown in the example above.

**1. List the flag** in `FEATURE_FLAGS` (`supabase/functions/_shared/feature-flag.ts`). The name is also the secret's
name. `added` is the day it was listed and sorts the page; `group` puts the flags of one implementation under one
heading. A test checks the format.

```ts
export const FEATURE_FLAGS = {
  SAMTAL_UPPDRAG: { label: 'Uppdrag från samtal', group: 'Samtal', added: '2026-12-13' },
} as const satisfies Record<string, FeatureInfo>;
```

**2. Server functions**: the first line, before any read or write. Off refuses without touching the database, live
passes without a read, otherwise one read under the caller's RLS.

```ts
import { requireFeature } from './test-company.server';

export const createUppdrag = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .handler(async ({ context, data }) => {
    await requireFeature(context.supabase, 'SAMTAL_UPPDRAG');
    // ...
  });
```

**3. The browser**: show entries only when the workspace says the flag is on here.

```tsx
import { featureVisible } from '@/lib/feature-flag';

{featureVisible(workspace, 'SAMTAL_UPPDRAG') && <UppdragPanel />}
```

**4. Edge Functions**: the same rules, with the Edge secrets. The client may be the caller's RLS client or the service
role; the check reads only that company's choice.

```ts
import { featureForCompany } from '../_shared/feature-flag.ts';

if (!(await featureForCompany(name => Deno.env.get(name), db, companyId, 'SAMTAL_UPPDRAG'))) return;
```

**5. Jobs and workers on the app server** (service role, per company):

```ts
import { featureForCompany } from './test-company.server';

if (!(await featureForCompany(supabaseAdmin, companyId, 'SAMTAL_UPPDRAG'))) continue;
```

**6. SQL** stays passive: new tables only, used only by code that already checked the flag, and a missing table
(not applied yet) handled as "off" or "none".

**7. Tests**: off refuses before the database (a proxy that fails on any access, as in
`src/test/anbud-flag-server.test.ts`), the chosen companies get it, other companies do not, and `live` gives it to
everyone. Use `vi.stubEnv` for the secrets.

## Releasing and cleaning up

1. Set the flag to `live` in the secrets (and in the Edge secrets if it is read there). It is now on for everyone.
2. Later, remove the flag: delete its entry in `FEATURE_FLAGS` and its `requireFeature` / `featureVisible` /
   `featureForCompany` calls, so the code runs unconditionally, then remove the secret. Left-over choices in
   `feature_tests` for that name do nothing and may be deleted.

To stop a test: untick it or remove the pilot companies. To stop it everywhere at once: set it to `off`.

## How it works

- `test_companies` marks a test company. `estim_create_test_company` creates company, mark and owner membership in one
  transaction (platform admin without a company only). Members read only their own company's mark.
- `feature_tests` holds the choices: one row per company and flag (a test company or a pilot company). Only
  `estim_set_feature_test` writes it, for a platform admin; turning on needs an active company. Members read only their
  own active company's rows, so one RLS read answers "is it on here" for `loadWorkspace`, `requireFeature` and
  `featureForCompany`. Removing a test mark removes that company's rows; deleting a company removes everything.
- `feature_test_events` records every change (who, what, which company, when). Only the service role reads it; it
  feeds the history on the page and is never written to a company's audit log.
- `loadWorkspace` adds `features` (`on`, `parts`, `testCompany`, `testCompanies`) only while `TEST_COMPANY` is on or a listed
  flag is live; otherwise there is no extra read.
- Every server function of the module refuses while `TEST_COMPANY` is off and checks the platform role on the caller's
  own client before the service-role client is loaded.
