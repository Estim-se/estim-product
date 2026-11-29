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

`a9/matching.ts` and the candidate lookup in SQL handle the customer. The employee is the caller of a voice note, so their number is never customer evidence and never stored on a customer.

**Matched when one of these holds:**
- a phone number said in the note belongs to exactly one customer, and nothing said contradicts it;
- name and street match exactly one customer, with or without the town;
- a full first and last name matches exactly one customer, no address was said, **and** the note names that customer's open or earlier work (corroboration by assignment). A unique name alone is held for review (`name_only`), never merged.

**Normalisation:** names and addresses are normalised. A first name only, the same name at another address, the same address under another name, or two known towns that differ is asked about; it is never merged.

**Created:** a clearly new customer and assignment are created automatically when name and address are known and no customer could be the same.

### Assignment

The AI interprets meaning; there are no Swedish phrase lists. Code checks three things:
- the citation is verbatim from the call;
- the identifiers are the customer's authorized candidates;
- with several open assignments, the cited words tell the chosen one apart (its work, its own address or a quote number) and name no competing one.

A customer without an open assignment gets a new one, never a quote change. *New assignment* is refused when the cited words name an open assignment's work.

### Appointments and follow-ups

The note separates the appointment types `platsbesok`, `arbetsstart`, `aterkoppling` (callback) and `annat`; the quote deadline and reminders are their own tasks (`offert`, `paminnelse`). A work start is never turned into a site visit. Each appointment keeps *bokad* or *preliminär* (`samtal_tasks.booking`).

A follow-up note moves the open task of the **same** type: the work start moves the work start, and a site visit is not created. The quote deadline is updated. Tasks and reminders with the same title are not duplicated (`a10/follow-up-tasks.ts`).

### Quote changes

A note that joins an existing assignment reaches Inkorg prefixed *"Tillägg till pågående uppdrag: tidigare arbeten, antal och tider i tråden gäller om de inte ändras eller tas bort nedan."*. Its sections *Ändringar av tidigare arbeten* and *Tas bort ur offerten* tell the existing quote engine what changes.

The existing engine (`interpret-request` → `estim_job_quote`) then:
- writes a new immutable quote version; earlier versions are kept;
- keeps lines without a catalogue price visible as *(Ej i prislista)* at 0 kr.

**Open point:** approving a quote that still has unpriced lines is not blocked. That would be a change to the existing quote engine and needs a decision.

## Configuration (server environment, set in Lovable)

| Variable | Value for the demonstration | Effect |
|---|---|---|
| `SAMTAL`, `SAMTAL_A9`, `SAMTAL_A10` | `1` | Samtal, matching and Inkorg handoff |
| `SAMTAL_PILOT_COMPANY_IDS` | Bygg Demo AB's company id | Testsamtal and processing for these companies only. **Replaces the former hard-coded company and e-mail list: without it Testsamtal is hidden.** |
| `SAMTAL_ALLOW_EXTERNAL_SEND` | unset | Unset means Samtal threads are never delivered externally |
| `BERGET_API_KEY` | needed for uploaded recordings | Without it a recording upload is refused with a clear message; pasted text works |
| `SAMTAL_DISPATCH` | unset | Not needed: the handoff starts the existing quote job for the handed-off thread only |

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

```
Create one new migration with exactly the SQL in docs/samtal/ring-estim-demo.sql from branch feat/ring-estim-demo (estim Samtal, Ring estim). It adds the function samtal_ring_ingest_app (service_role only), extends samtal_tasks (task kinds 'arbetsstart', 'uppgift' and 'paminnelse', and a nullable booking column), and replaces samtal_a9_candidates, samtal_a9_save and samtal_a10_handoff with the versions in the file.

Rules:
- Run the SQL unchanged.
- Change nothing else: no other table, policy, function, edge function, n8n flow or app code.
- Keep existing grants.

When done, report:
1. The migration file name.
2. That samtal_ring_ingest_app is executable only by service_role.
3. The new check constraint on samtal_tasks.kind.
```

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
