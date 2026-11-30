# Ring estim: voice note to Inkorg (demonstration flow)

**Status: branch `feat/ring-estim-demo`. Not merged, not deployed. The migration is prepared, not applied.**

A tradesperson describes a completed customer visit. The note becomes a request in the existing Inkorg with a quote draft, materials, tasks and reminders. Nothing is sent to anyone.

## The flow

Each step reuses an existing component:

```
voice note ──▶ ingestRingNote ──▶ worker (runSamtalJobs → processRingJob)
  (Testsamtal now,          transcription (Berget) or a validated transcript
   provider adapter later)  AI interpretation (validated against the transcript)
                            employee and company: the app session or a verified provider account
                            customer matching ─▶ assignment matching (A9)
                            existing Inkorg: samtal_a10_handoff (thread + complete message)
                            existing quote job: interpret-request → catalogue prices → quote draft
                            tasks and reminders: samtal_tasks (appointments moved, never duplicated)
```

- **The Inkorg message** (`ring/summary.ts`, `ringRequestText`) carries every work item. Each quantity is marked *angivet* (said) or *uppskattat – kontrollera* (estimated), or *antal saknas*. It also carries:
  - changed and removed work from follow-up notes;
  - measurements;
  - materials, which are never ordered automatically;
  - agreements, and appointments marked booked or preliminary;
  - the quote deadline and the uncertain points.

  The existing quote engine reads the whole thread and prices from the company catalogue. Work it cannot price becomes *(Ej i prislista)*.
- **Tasks** (`ringTasks`, `a10/follow-up-tasks.ts`) are created for appointments, tasks, reminders and the quote deadline.
  - A follow-up moves the open site visit (new day, time, booked or preliminary) instead of adding a second one.
  - It updates the open quote deadline, and never repeats a reminder or task with the same title.
- **Nothing is sent.** Replies in threads that contain a Samtal message are blocked server-side in every company unless `SAMTAL_ALLOW_EXTERNAL_SEND=1`. An approval is saved; the external delivery is skipped. No material is ordered anywhere.

## Matching

### Customer

`a9/matching.ts` and the candidate lookup in SQL handle the customer, the same way for customer calls (Kundsamtal) and voice notes. The employee is the caller of a voice note, so their number is never customer evidence and never stored on a customer. On a customer call the caller's own number is evidence.

**Matched when one of these holds:**
- a phone number said in the note belongs to exactly one customer, and nothing said contradicts it;
- name and street match exactly one customer, with or without the town;
- a full first and last name matches exactly one customer, no address was said, **and** the note names that customer's open or earlier work (corroboration by assignment). A unique name alone is held for review (`name_only`), never merged.

**Normalisation:** names and addresses are normalised. The address variants below are the same address (`parseAddress`):
- the house letter written apart or together ("Storgatan 5 B", "Storgatan 5b");
- an abbreviated street type ("Storg. 5", "Kyrkv. 4");
- flat or floor details and postcodes ("lgh 1102", "2 tr", "222 22 Lund");
- with or without the town;
- a house number or letter said on one side only.

These are asked about and never merged:
- a first name only;
- the same name at another address or house number;
- the same address under another name;
- two known towns that differ;
- a known number with another name.

**Created:** a clearly new customer and assignment are created automatically when no customer could be the same and a name plus one reliable contact is known:
- an address;
- a phone said in the call or note;
- on a customer call, the caller's own number when it belongs to no other customer.

A name alone never creates a customer. Without an address, the database reuses an existing customer only on the same name **and** phone (`docs/samtal/samtal-matching.sql`).

### Assignment

The AI interprets meaning; there are no Swedish phrase lists. Code checks three things:
- the citation is verbatim from the call (anywhere in it; a slightly wrong time span is not a reason to ask, a paraphrase is);
- the identifiers are the customer's authorized candidates;
- with several open assignments, the cited words tell the chosen one apart (its work, its own address or a quote number) and name no competing one.

A customer without an open assignment gets a new one, never a quote change. *New assignment* is refused when the cited words name an open assignment's work at the same place. The same kind of work at another address the call gives is a new assignment. Abbreviated street addresses in the citation ("Sommarstugev. 3") tell assignments apart like written-out ones.

A held call logs its reason codes (`[samtal-a9-hold]`, including `identity_missing`), never personal data.

### Appointments and follow-ups

**Times:** the AI quotes the whole time phrase, day and clock time. Code reads the clock time from:
- digits ("kl 9", "09:00");
- Swedish number words ("klockan nio");
- half and quarter hours ("halv tio", "kvart över åtta");
- ordinal days ("den åttonde december").

A follow-up that says the same day again without a time keeps the saved time.

**Display:** Inkorg shows the open tasks of every call on the assignment, each once, soonest first. The Samtal page also shows date-only tasks and whether an appointment is booked.

The note separates the appointment types `platsbesok`, `arbetsstart`, `aterkoppling` (callback) and `annat`; the quote deadline and reminders are their own tasks (`offert`, `paminnelse`). A work start is never turned into a site visit. Each appointment keeps *bokad* or *preliminär* (`samtal_tasks.booking`).

A follow-up note moves the open task of the **same** type: the work start moves the work start, and a site visit is not created. The quote deadline is updated. Tasks and reminders with the same title are not duplicated (`a10/follow-up-tasks.ts`).

### Scope across consecutive notes

Every work item has a **type of work**, chosen by the AI: *nyinstallation*, *byte*, *reparation*, *demontering* or *annat*. A replacement and a new installation of the same product are therefore different items.

The first note of an assignment stores its items as the assignment's scope (`extraction.scope`, ids S1, S2 …).

A later note that joins the same assignment is **reconciled** before the handoff (`ring/scope.ts`, `ring/scope.server.ts`):
- **The AI** gets the earlier scope and the new note. For every earlier item it says *unchanged*, *changed* (the new total) or *removed*, and it lists added items with their type. Each change cites the new note.
- **Code** decides:
  - an earlier item stays unchanged unless the cited passage names it;
  - a new quantity must be said there;
  - an addition needs the same evidence;
  - anything without evidence stays as it was and is listed under *Oklart – kontrollera*.
- **The Inkorg message** carries the complete current list ("Gällande arbeten för uppdraget efter denna anteckning"). Each line has its status (*oförändrat*, *ändrat från …*, *nytt i denna anteckning*), followed by *Tas bort ur offerten*. The existing quote engine reads one authoritative list instead of combining messages.

The reconciliation uses only existing database functions: it re-stages the extraction under the worker's lease with `samtal_a9_ring_stage`. It is idempotent per assignment (`scope_for`).

If the AI answer is unusable, the note's own changes are handed off as before, with a check note. A transient error makes the job retry.

A note handed off manually after review, and a thread started before this change, use the note's own changes.

### Quote changes

A note that joins an existing assignment reaches Inkorg prefixed *"Tillägg till pågående uppdrag: tidigare arbeten, antal och tider i tråden gäller om de inte ändras eller tas bort nedan."*. The complete current list follows (see above).

The message also states that a catalogue item for another type of work does not cover a line. Such a line stays without an item, as *(Ej i prislista)*, and blocks final approval until it is priced or removed.

Estimated quantities, of work and of materials, are marked *uppskattat – kontrollera*.

The existing engine (`interpret-request` → `estim_job_quote`) then:
- writes a new immutable quote version; earlier versions are kept;
- keeps lines without a catalogue price visible as *(Ej i prislista)* at 0 kr.

**Final approval is blocked while a price is missing** (Ring estim only). In a thread that a Ring estim voice note was handed to, *Godkänn och skicka* is refused while the latest quote version still has a line marked *(Ej i prislista)* without a positive price. The message names the lines.

Reviewing, editing and saving the draft and the quote work as before. Pricing or removing the line and saving the quote unblocks approval. Other threads and quote workflows are not checked. Only a thread confirmed to come from a voice note can be blocked: if that lookup fails, the send goes on as before, so ordinary email and WhatsApp threads are never stopped by it.

The code is `ring/quote-approval.ts` (pure) and `ring/quote-approval.server.ts`, called first in `sendMessage` before the draft becomes a message.

## Configuration (server environment, set in Lovable)

| Variable | Value for the demonstration | Effect |
|---|---|---|
| `SAMTAL`, `SAMTAL_A9`, `SAMTAL_A10` | `1` | Samtal, matching and Inkorg handoff |
| `SAMTAL_PILOT_COMPANY_IDS` | Bygg Demo AB's company id | Testsamtal and processing for these companies only. **Replaces the former hard-coded company and e-mail list: without it Testsamtal is hidden.** |
| `SAMTAL_ALLOW_EXTERNAL_SEND` | unset | Unset means a thread confirmed to come from Samtal (created by Samtal, or holding a Samtal message) is never delivered externally. If the message lookup fails, an ordinary email or WhatsApp thread is sent as before and an error code is logged (`samtal/send-guard.server.ts`). |
| `BERGET_API_KEY` | needed for uploaded recordings | Without it a recording upload is refused with a clear message; pasted text works |
| `SAMTAL_DISPATCH` | unset | Not needed. The A10 handoff (`continueAfterHandoff`) starts the existing AI quote job for the handed-off thread only. `SAMTAL_DISPATCH` only drains the older Samtal outbox in the worker route. |

**What `SAMTAL_PILOT_COMPANY_IDS` limits:** only Samtal itself, that is, Testsamtal access and the Samtal call-job worker. Email, WhatsApp, Inkorg, quotes and the existing AI jobs never read it. It replaces the previous hard-coded company with the same behaviour.

A job of a non-pilot company is left queued (stopped), as before. Verify before the demo that no such jobs are queued (see the prompt below).

## Migration

[ring-estim-demo.sql](ring-estim-demo.sql) is prepared and not applied. Apply it only after approval, as one Lovable migration. Every replaced function is a verbatim copy with only marked lines changed, proven by `src/test/samtal-ring-estim-sql.test.ts`.

| Part | What changes |
|---|---|
| `samtal_ring_ingest_app` (new, server only) | A voice note from a signed-in employee. Provider id `estim_app` only. Membership and an active company are verified in the database. Then the same call creation, transcript and audio steps as `samtal_ring_ingest`. |
| `samtal_tasks` | Kinds `arbetsstart`, `uppgift` and `paminnelse`; the `booking` column (bokad / preliminar). |
| `samtal_a9_candidates` | Names equal or a first name only; addresses by street with or without the town; newest first; the customer's place. |
| `samtal_a9_save` | A new customer needs the code's decision *new* with no remaining alternatives. |
| `samtal_a10_handoff` | The Inkorg message is the complete `handoff_text`, marked as an addition on an existing assignment; a new customer gets its place. |

### Review against the migration history (latest Samtal migrations up to 20261127131507)

| Check | Result |
|---|---|
| **Existing data** | No row is changed or deleted. The kind check only widens, and every existing kind stays valid. `booking` is nullable. |
| **Company isolation** | Every candidate branch is filtered by `company_id = p_company`. `samtal_ring_ingest_app` verifies membership, an active company and a non-retired tenant in the database, not only in the app. |
| **Function permissions** | The new function is `service_role` only (revoked from PUBLIC, anon and authenticated). Replaced functions keep their grants, because `CREATE OR REPLACE` keeps grants. |
| **Deployed app** | The current app keeps working with the new SQL: the extra `place` field is ignored, the save rule is compatible, and the message falls back when `handoff_text` is missing. The branch's app needs the migration **first** (the app ingest and `booking`). |
| **Workers** | No pause is needed: each function is swapped atomically, and worker writes are lease-fenced. |
| **Idempotency** | Safe to run twice: `CREATE OR REPLACE`, the check is replaced as a whole, and `ADD COLUMN IF NOT EXISTS`. |
| **Destructive changes** | None. Only the old kind check is dropped, and it is replaced by a superset in the same migration. |

### Lovable prompt (only after approval)

See *Lovable integration prompt* at the end of this document.

## Testing Ring estim in Lovable (after merge or branch preview, migration and configuration)

1. In Bygg Demo AB's catalogue (Inställningar → Priser), make sure there are moments for the work you will describe, for example *Vägguttag*, *Taklampa*, *Laddbox*. Otherwise the quote lines are *(Ej i prislista)*.
2. Sign in as a member of Bygg Demo AB. Open **Samtal** → **Testsamtal** → **Ring estim – röstanteckning**.
3. Paste a note with a new fictional customer, for example:
   ```
   Var hos Karin Lund på Björkvägen 3 i Bromma idag.
   Hon vill ha tre dubbla uttag i köket och en ny taklampa i hallen.
   Det går åt femton meter kabel.
   Vi bokade arbetsstart den 7 december klockan 8.
   Påminn mig att beställa dimmer. Offert senast den 4 december.
   ```
   Press **Skicka in texten**. The status says *Klart*.
4. Open **Inkorg**. Expect one new request for Karin Lund in channel Samtal, with:
   - the complete summary as the message (all work, quantities, materials, appointment);
   - tasks: booked work start (not a site visit), reminder, quote deadline;
   - after the existing AI job: a quote draft priced from the catalogue.
5. Send a follow-up note, for example:
   ```
   Ringde Karin Lund på Björkvägen 3 igen.
   Hon vill ha fyra dubbla uttag i köket i stället för tre, och taklampan i hallen stryker vi.
   Arbetsstarten flyttas preliminärt till den 9 december klockan 13.
   ```
   Expect the **same** request with a second message and a new quote version (the earlier one kept). The work start moves to 9 December, preliminary, without a duplicate and without a site visit. The new quote version has 4 outlets and no ceiling lamp; the dimmer stays visible as *(Ej i prislista)*.
6. Approve a reply draft. Expect *Testläge: godkänt och sparat, men inget skickades till kunden.*
7. **Optional:** upload a short recording (m4a, mp3 or wav, at most 20 MB) under the same mode. This needs `BERGET_API_KEY`.

## Not done, and depending on Lynes

**Telephony:** no phone line, greeting or recording by phone exists. A real telephone demonstration has not been tested and must not be claimed until a real call has gone through.

**Lynes:** see [lynes-integration-interface.md](lynes-integration-interface.md) for what estim needs and the questions for the meeting.

**Prepared seam:** `ring/provider-bridge.server.ts` turns a completed, verified provider call into a `RingNote` for `ingestRingNote`. It has no public route, recording fetch is off by default, and the provider's account verification must be asserted by the real integration. It is filled in after the Lynes specification is confirmed.

**Assignee and tasks in Inkorg:** they show in the conversation's Samtal panel.

**Tests:** the isolated test launcher needs Linux namespaces, which are not available on the development PC (Windows, no WSL). The new focused tests must be run in CI or on Linux:

```
python3 scripts/run-tests-isolated.py src/test/samtal-ring-estim.test.ts src/test/samtal-ring-estim-sql.test.ts src/test/samtal-ring-estim-e2e.test.ts src/test/samtal-a9-matching.test.ts src/test/samtal-a3-a4-ring.test.ts src/test/samtal-test-mode.test.ts src/test/samtal-consecutive-calls.test.ts src/test/samtal-final-local-workflows.test.ts
```

## Lovable integration prompt

Send after the CI run on `feat/ring-estim-demo` has passed and the migration is approved. It checks first and stops before anything is changed if a check fails.

```
estim Samtal – Ring estim test on branch feat/ring-estim-demo. Do not merge into main and do not publish. Work in this order and STOP and report if any check fails.

A. Read-only checks (change nothing):
1. Company: run SELECT id, name, active, created_at FROM companies WHERE name ILIKE 'Bygg Demo AB%'. Several companies may share the name. Report all rows, and which one has the test users as members (SELECT company_id, role FROM company_members WHERE company_id IN (those ids)). Use only the id I confirm; the expected one is f9df621c-a4f6-4fd1-acff-a89a67d4aa9e.
2. Schema matches the repository:
   - the latest applied migration is 20261128231419 or later;
   - public.samtal_ring_ingest_app does not exist yet;
   - samtal_tasks has no column booking, and its kind check is exactly ('ring_tillbaka','platsbesok','offert');
   - samtal_a9_candidates(uuid,uuid,uuid,uuid,text,text,text), samtal_a9_save(uuid,uuid,uuid,uuid,jsonb,jsonb) and samtal_a10_handoff(uuid,uuid,integer,uuid,uuid,uuid,boolean,jsonb,text,uuid,uuid,uuid) exist with exactly these argument types.
   Report any difference instead of continuing.
3. Permissions now: list the EXECUTE grants on samtal_ring_ingest, samtal_a9_candidates, samtal_a9_save and samtal_a10_handoff (information_schema.routine_privileges), so they can be compared after step B.
4. Backup: confirm that a database backup or point-in-time recovery exists from today. Report its time; do not create anything if it is missing, just report it.
5. External sending: confirm SAMTAL_ALLOW_EXTERNAL_SEND is unset, and SAMTAL_DISPATCH is unset. Confirm that Bygg Demo AB's company setting for automatic WhatsApp replies is off.
6. Queue: SELECT company_id, count(*) FROM samtal_jobs WHERE state IN ('queued','running') GROUP BY company_id. Report it (expected: none, or only Bygg Demo AB).

B. Migration (only after my explicit "apply"): create one new migration with exactly the SQL in docs/samtal/ring-estim-demo.sql, unchanged. Change nothing else: no other table, policy, function, edge function, n8n flow or app code. Afterwards report:
   - the migration file name;
   - that samtal_ring_ingest_app is executable only by service_role;
   - the new samtal_tasks.kind check;
   - that the grants from A3 are unchanged.

C. Configuration (server environment only, never print secret values):
   - SAMTAL=1, SAMTAL_A9=1, SAMTAL_A10=1
   - SAMTAL_PILOT_COMPANY_IDS = the company id confirmed in A1
   - SAMTAL_ALLOW_EXTERNAL_SEND unset and SAMTAL_DISPATCH unset
   - BERGET_API_KEY only if already present
   Report each as set/unset.

D. Verify in the branch preview as a Bygg Demo AB member: follow "Testing Ring estim in Lovable" in docs/samtal/ring-estim.md, steps 1–6. Also:
   - Before pricing, press "Godkänn och skicka" on the request whose quote has a "(Ej i prislista)" line. Expect it to be refused with the message naming the line, and the draft kept.
   - Set a price on that line, save the quote, and approve again. Expect "Testläge: godkänt och sparat, men inget skickades till kunden."
   Report the request, the tasks (type, booked/preliminary), both quote versions with their lines, and the messages shown.
```

## Matching migration (docs/samtal/samtal-matching.sql)

Prepared and not applied. It replaces two functions with verbatim copies of their current definitions plus the marked changes, proven by `src/test/samtal-matching-sql.test.ts`:
- **`samtal_a9_candidates`:** finds customers by street name and house number in any common written variant.
- **`samtal_a10_handoff`:** creates a new customer without an address when a phone identifies them.

There are no table, policy or grant changes, and no rows change. It is safe to run again and the worker needs no pause.

**Behaviour tests:** they apply the migration to a disposable database and run in the opt-in suite only (`bun run test:samtal-proposals`, `docs/samtal/tests/samtal-matching-e2e.test.ts`). The default suite tests committed behaviour.

**Order:** apply it before or together with the app code. Until it is applied, a new customer without an address waits for confirmation, as before.

Lovable prompt (only after approval):

```
Create one new migration with exactly the SQL in docs/samtal/samtal-matching.sql from main. Run it unchanged and change nothing else (no table, policy, grant, edge function, n8n flow or app code). Before applying, confirm that public.samtal_a9_candidates and public.samtal_a10_handoff still match their definitions in supabase/migrations/20261130075251_188a4ea9-071d-4891-ad81-e614f0b1e3c1.sql, and report any difference instead of applying. Afterwards report the migration file name and that the EXECUTE grants on both functions are unchanged.
```
