# Prototype rebuild

## Check draft warnings (17 Dec)
- [x] Add reversible visit-local checks through shared DraftTools for Inbox, Hem and phone, behind LOOK_FIXES.review_checks; count remaining, fold on last check and reopen with check icon. No send-rule changes.
- [x] Browser check with real DraftTools and synthetic data passed: count, final-check fold, reopen/undo, new-text reset and flag off, desktop and phone; build OK.
- [x] Independent review: fixed old checks returning after A→B→A draft/warning changes; browser restoration check and build passed, regression added.
- [ ] Ordinary isolated test launcher refuses the sandbox user; added regressions need CI. Publish/enable from main after approval.

## Duplicate job after asking the customer (17 Dec)
- [x] Clarify WhatsApp impact: CASES whatsapp off retains today's receive; on shares the routing fix, not delivery or the 24-hour rule.
- [x] Review fixes: only bare measurement answers may accompany a code-recognised quote choice; unrelated new-work evidence keeps its route. Log regression follows CASE_CLASSIFY_VERSION.
- [x] Share choice-state context and a conservative same/separate-quote reply rule across email/WhatsApp; synthetic direct checks keep the existing case and manual approval.
- [x] Add pure routing and email/WhatsApp adapter regressions; no UI-only deduplication (Hem and Inkorg read the same cases).
- [ ] Isolated regressions cannot start: the required launcher fails to enable loopback as an unprivileged user. Run the four case regression files in CI; no isolation bypass.
- [ ] Inlogged preview verification unavailable: user-managed Supabase cannot mint a preview session. Automatic build passed.
- [ ] Existing duplicate #1010/#1009 remains: live cleanup needs approval. Deploy the changed shared receive rules from main with the channel owner's approval; no SQL required.

## Current production requests (2026-12-15)
- [x] Apply Cases publication SQL unchanged; verify all four tables are published.
- [x] Read-only Phase 1 readiness review completed: SQL compatible, executable SQL/rollback match prior review; explicit-off published flag state unverified and no verified admin MFA. No support migration, secret or deployment changes.

## Quote keep edits (QUOTE_KEEP_EDITS, 2026-12-11)
- [x] Decisions (Dennis): always merge (current order kept); a failed read saves no new version; notes carry no dash ("... Kontrollera."); a hand-priced "X (Ej i prislista)" stays alone with a note when the price list later gets X.
- [x] Built: _shared/quote-merge.ts, interpret-request wiring, tests (16 merge + 6 flow), AGENTS.md line; local run only, not CI evidence. No SQL in this step; settings still reset in job mode until the later estim_job_quote SQL.
- [x] Fix (plan step 5, Dennis's yes 2026-12-11): hand edits are compared against the AI's own lines of its previous run (interpretation.quote_ai_lines), so they survive message after message; audit_log is used only before the first run with the flag on.
- [x] Price choice (plan steps 6-8): a hand price on "X (Ej i prislista)" that meets X in the price list holds the draft ("Välj pris: X"), the box in Inkorg, Hem and the phone view shows both prices, the choice is kept for the conversation, and the quote drawer has "Ersätt" (icon + word, full text as tooltip) with a popup naming the item and both prices. A line still at 0 kr is replaced by the price list without asking.
- [x] Notice mail (plan step 9): kind price_choice in the inbox worker and the older notice path, in the missing-price layout with both prices per item; stored as no_draft, audit event price_choice.
- [x] Tests: merge 26, interpret flow, reply flow, box/button/store (price-choice-ui), notices and worker; whole suite in the local stand-in 2631 passed, the 50 failures are the sandbox's git and Postgres limits in CI-guard and Samtal files (not CI evidence). Deno notify_test 7/7, deno check clean.
- [ ] Not deployed, not published, QUOTE_KEEP_EDITS not set. Switch-on: deploy interpret-request, write-reply and nylas-webhook (older notice path), set QUOTE_KEEP_EDITS for the Edge functions and the app, publish, then test with Borås Estim. Needs Dennis's yes; not seen signed in.
- [ ] Known limits: job mode still resets owners/add-on/price form until the later estim_job_quote SQL; a quote edited in the seconds between read and save can be overwritten; no way back from "Ersätt" other than editing the line.

## Price-gap email notices (2026-12-11)
- [x] Read-only genomgång av dubblettskydd: worker reserverar message_id före utskick, äldre väg avstår vid färsk heartbeat, no_draft för prisnotiser bevarar samma reservation. Befintliga tester täcker upprepad worker-körning och redan reserverat meddelande.
- [ ] Slutkontroll av verkliga utskick och övergång mellan aviseringsvägarna kräver korrekt aktivering, godkända tester och driftsättning; inget utskickstest gjort.
- [ ] Extra knapp upptill och fast datum visas i exempelbilderna men är ännu inte införda i mailmallen.
- [x] Prisnotisens länk begär fokus på första prisfältet i rätt konversation; gäller samma flik efter inloggning i högst 30 minuter. Sparning och sändning är oförändrade.
- [x] Webbläsarkontroll med riktig PriceGapBox och syntetiska uppgifter: första prisfältet fokuserat/synligt på dator och mobil, vanligt öppnande tar inte fokus, sidbyte bevarar fokusbegäran och senare redigering behåller fokus.
- [ ] Ordinarie fokus-/notisregressioner blockerade av sandlådans nätverksisolering även som obehörig systemanvändare; verklig inloggning och maillänk återstår före driftsättning. Ingen publicering eller driftsättning.
- [x] Read the uploaded brief and verified the channel parser and production notice-kind constraint.
- [x] Explain the no-schema-change storage option and show proposed inbox/legacy email wording.
- [x] Wording and storage agreed by Dennis (2026-12-11): his subject/heading/intro, customer details added, the quote-draft card template reused; stored as `no_draft` in inbox_notices, `price_gap` in the audit event.
- [x] Built: `price_gap` in src/lib/inbox-notify.ts (only a done job, empty untouched draft, flag covers the channel), worker and legacy helper read warnings only when PRICE_GAP_BOX is set; tests added.
- [ ] Not deployed or published; nylas-webhook must be redeployed for the legacy helper, the app published for the worker. No live mail sent.
- [ ] Later (Dennis's idea): answer the notice mail with a price and let the AI read it. Needs inbound mail on the system address; not built.

## Prisruta vid saknat pris (PRICE_GAP_BOX, 2026-12-11)
- [x] Flagga till appen (priceGapChannels i loadWorkspace), rena regler (src/lib/price-gap.ts), rutan i Inkorg, Hem och mobil, sparning via estim_import_prices med source [{kind:"utkast",thread_id,date}] och därefter tolkning + svar.
- [x] Tester för reglerna, butikens steg och Composer (12 st) plus berörda skärmtester: 293/293 lokalt via ersättningsstartare (inte CI-bevis); lint ren.
- [ ] Inte sett i inloggad vy: PRICE_GAP_BOX är inte satt och inloggning går mot levande data. Kvar efter godkänt utkast: sätt PRICE_GAP_BOX, publicera, testa med Borås Estim.
- [x] Fråga om roll besvarad: vanligaste rollen bland aktiva moment, annars utelämnad (databasen sätter elektriker).

## Email reply trimming — approved milestone workflow
- [x] Working agreement (2026-12-11): prepare and statically review code and regression tests without running tests or CI; report after each milestone and wait for explicit user approval before the next. Preserve isolation, test discovery and required checks; do not claim unexecuted tests pass.
- [x] M0 static inventory: reviewed the required CI workflow, Vitest discovery, isolated launcher and existing mail tests. Default CI discovers `src/**/*.{test,spec}.{ts,tsx}` and `scripts/ci/**/*.test.ts`, not the Deno email suites under `supabase/functions/_shared/`. No test or CI run was started.
- [ ] M0 execution evidence remains unavailable: previous attempts were blocked by sandbox permissions and missing cached Deno dependencies. Static review is not a passing baseline and cannot guarantee CI or unchanged behaviour.
- [x] M0.5 code (no flag, approved 2026-12-11): mail cleaning moved unchanged to the pure `supabase/functions/_shared/mail-quote.ts` (re-exported by `nylas.ts` and `src/lib/mail-quote.ts`); new attribution rule for Swedish Gmail, Apple Mail and Thunderbird lines (full date + clock time + "skrev" + closing colon, also wrapped before/inside the address); "På … skrev" now needs a digit before "skrev". No existing test expectation changed; new cases in `src/test/mail-quote.test.ts` (CI discovery) and appended to `nylas_test.ts` (Deno, not in CI).
- [x] M0.5 read-only comparison on stored email messages (20): the new rule cuts exactly the three known mails from 2026-12-10 and no other; no stored line matches "date … skrev" without being cut. "Old rule cut, new rule keeps" cannot be measured on stored data because the cut part was never stored.
- [ ] M0.5 evidence still missing: neither the Vitest suite nor the Deno suites nor CI were run (by agreement); only lint on the changed files, the automatic type check and a direct run of the example cases against the rule. `nylas-webhook` is not deployed; deployment needs the email-flow owner's yes.
- [x] M1 preparation: `docs/inbox/reply-formats.md` lists every test reply (code, mail program, setting, expected marker as an assumption) and the questions the evidence must answer. The plan file is restored in the draft (gitignored).
- [x] M1 sampling simplified (2026-12-11): only one ordinary Swedish Gmail web reply and one Outlook web reply requested; reuse replies already sent. Outlook P is observed (labelled RF-G1). All other clients/settings and repeat Q/P samples are optional; no classic Outlook or Apple installation needed. Unobserved variants remain assumptions, not verified client coverage.
- [ ] M1 evidence review: reuse existing samples and request only the missing Gmail reply, if any. Capture script approved (`scripts/mail-capture/capture.ts`, hand-run, read-only, refuses mail without its RF code); Outlook P capture exists. Review available evidence and its limits before requesting approval for M2; no tests or CI runs.
- [ ] Deferred from M0.5 to M2: the English "On … wrote:" line is unchanged (still cut without a date, still missed when wrapped onto two lines).
- [x] M1 evidence accepted for proceeding by the user (2026-12-11): no more manual replies requested. Outlook P fixture has surviving Outlook HTML markers; Gmail RF-G5 has surviving gmail_quote/gmail_attr and a quoted card. The user pasted the price rows before that boundary manually: they are new reply content and must remain. RF-G2/RF-G3 originals returned 404; their stored text alone cannot prove client settings. Other clients are unobserved.
- [x] M2 code prepared, not wired: additive import-free `mail-quote-v2.ts` with bounded tag scanner, separate entity decoder, structural candidates and conservative ordered comparison; `src/lib/mail-quote.ts` re-exports it for CI-discovered synthetic regression cases. Legacy `mailText`/`stripQuoted`, the webhook, triage, secrets and deployments are unchanged.
- [ ] M2 execution evidence: tests and CI intentionally not run. Static lint and automatic typecheck are reported in the milestone summary, not as passing test evidence. Optional client samples and full entity coverage remain limitations; unknown comparison/structure keeps the whole text. M3–M5 await explicit approval after M2 review.
- [x] M3 code wired behind `EMAIL_QUOTE_TRIM` (2026-12-11, approved by the user): `mail-quote-refs.ts` + one call in `nylas-webhook`; unset returns today's text with no extra read, `shadow` logs rule/lengths only, `true` stores per `receivedReplyText`. The plan file was lost again after the refresh, so M3 follows the summary of the plan, not its text. Not deployed, flag not set.
- [x] M3 corrected against the recovered plan (2026-12-11): triage-email keeps reading today's text (`InboundMail.triageText`, set only when the stored text differs). Deviations kept: `body_plain` is not passed through (the engine requires confirmation for every cut, so the plain part adds nothing), and an unconfirmed HTML-marker cut stores today's text instead of the marker result (stricter than the plan).
- [x] M4 (compare with what we sent) is in `mail-quote-refs.ts`: In-Reply-To/References from `msg.headers` → our stored ids → rebuilt plain reply, reply with quoted parent, quote card with/without portal button, plus the customer's stored messages. Stop condition checked by a one-off local script (not a test run): the stored text of test reply RF-G5 matches the card rebuilt from its `sent_quotes.snapshot` (210 of 210 quoted words in order, portal variant). That check found and fixed a bug: a customer line directly above the attribution ("100 kr") was swallowed by the wrapped-attribution rule.
- [ ] Open: no tests or CI run (by agreement); `mail-quote-refs.ts` database reads have no test (Deno suites are outside CI); only Gmail (sv) quoting a card and Outlook web quoting a plain reply are observed, every other client is an assumption; mailbox-change notes in a sent mail are not rebuilt, so such replies keep today's text; legacy English "On … wrote:" is unchanged.
- [x] Review round (2026-12-11): three lookup tests on the fake database (`mail_quote_refs_test.ts`: failed lookup, empty lookup, another company's id) plus a positive control; a failed read now always stores today's text; `keep:mailbox-context` is a signal only and stores today's text (departs from plan layer 6, because a missing stored id would otherwise show a customer's whole history); "On … wrote:" in `stripQuoted` needs a digit before "wrote" (no flag); `test-db.ts` gained `order()`.
- [x] Local runs (2026-12-11, not CI): `deno test --no-remote --allow-env` with an empty environment: nylas_test 13/13, mail_test 4/4, inbound_pipeline_test 21/21 (golden list included), mail_quote_refs_test 5/5. With the sandbox's own environment variables 6 inbound_pipeline tests fail identically on a865f1a (before this work) and on this branch. `bun run test` still refuses to start here; the Vitest file passes 74/74 only in a standalone copy under bun's runner.
- [ ] Waiting for the user: a single "Från:"/"From:" line still cuts. Requiring three header lines would change two existing expectations (`mailText('<p>Hej!</p><p>Från: Anna</p><p>gammalt</p>')` → 'Hej!' in nylas_test.ts and mail-quote.test.ts, and the two-line `From:`/`Sent:` case), which the request also says must hold.
- [ ] M5 (user's steps, from main, not this draft): accept the draft/merge, deploy `nylas-webhook`, set `EMAIL_QUOTE_TRIM=shadow` in Supabase Edge Function secrets, send test replies, review the shadow lines, then `true`. Rollback: unset the flag (M0.5's attribution fix needs a redeploy of the earlier code).

## CI-regressioner och giltighetstid (2026-12-11)
- [x] Rätta PDF-testets läsordning, företagsavaktiveringens ofullständiga mock, offertfältets etikett och lokala migrationsordning utan produktändringar.
- [x] Lint godkänd för alla fyra regressionstestfiler, giltighetstidens kod och båda onboardingflödenas tester; diff-kontroll ren och automatisk kompilering OK. Lokala migrationsförutsättningens body_md5 matchar oförändrad pre-check exakt.
- [ ] Isolerade regressionstester inklusive giltighetstid måste köras i CI: befintlig startare körd som vanlig användare men sandlådan nekar att aktivera loopback innan Vitest startar; ingen förbikoppling. Grön CI ännu inte verifierad. Ingen publicering eller levande dataändring.

## Nya offertutkast på Hem (2026-12-10)
- [x] Visa även offerter som är bifogade svarsutkast i Hem-listan; samma urval som Offerter och sammanställningen, utan ändrad sparning eller sändning.
- [x] Lägg till regression för bifogat offertutkast och öppning utan sändning; behåll kontrollen att skickade/vunna offerter inte listas som utkast.
- [x] Automatisk kompilering utan fel; lokal app öppnas och visar inloggningssidan utan sidfel.
- [ ] Isolerade Hem-tester blockerade innan Vitest startar av sandlådans loopback-behörighet; inloggad offertöppning kan inte verifieras eftersom projektets Supabase-session inte är tillgänglig här. Ingen publicering.

## Offertuppgifter i onboardingen (2026-12-10)
- [x] Lägg till valfria offertuppgifter i både admin- och kundonboarding med befintlig sparning; tillämpas efter godkännande bakom QUOTE_DELIVERY.
- [x] Flytta E-post på offerter under Offertuppgifter i inställningarna och båda onboardingflödena.
- [x] Lägg till regressionstester för båda formulären, sparning vid godkännande, äldre utkast och flagga av; lint och automatisk kompilering utan fel, appen öppnas utan webbläsarfel.
- [ ] Isolerad testkörning blockerad av miljöns loopback-behörighet. Inloggad kontroll av båda onboardingflödena och sparning är inte tillgänglig med projektets användarhanterade Supabase-inloggning. Ingen publicering.

## Systemmejl i nya kortmallen (2026-12-10)
- [x] Kortmallen delas mellan app och Edge; knappen är valfri så informationsmejl saknar knapp och länk.
- [x] Företag avaktiverat, borttagen medlem, raderingsvarningar (konto, företag) och adminmejlet om stoppad frånkoppling använder kortmallen.
- [x] Reservmejlet för nytt svarsutkast/formulär (Resend-läget i notifyDraftReady) använder kortmallen; äldre brevlådeläget är oförändrat.
- [ ] Driftsättning av Edge-funktionerna som använder notify.ts inväntar att utkastet accepterats.

## Avisering vid företagsavaktivering (2026-12-10)
- [x] Separat modul bakom COMPANY_DEACTIVATION_NOTIFY=true (av som standard), via befintlig administratörsåtgärd och Resend; mejl till företagets medlemmar endast vid aktiv → avaktiverad.
- [x] Befintlig e-postfrånkoppling och raderingsvarningar lämnas oförändrade; misslyckat mejl återaktiverar inte företaget och visas som en notis.
- [x] Följ befintlig mejlmall: samma brandedEmailHtml som informationsmejlet vid medlemsborttagning, med estim-logotyp och befintlig supportadress; ingen ny mall.
- [x] Automatisk kompilering och lint på ändrade kod-/testfiler utan fel; regressionstester tillagda för utskick, behörighet, flagga av, återaktivering och leveransfel.
- [ ] Isolerade tester blockerade innan Vitest startar: sandlådan nekar att aktivera loopback även med projektets vanliga användarstartare. Verklig avaktivering/leverans inte kontrollerad eftersom det skulle ändra levande företagsdata och skicka mejl från utkastet.
- [ ] Aktivering och verkligt utskick inväntar godkännande efter att utkastet accepterats; inga hemligheter eller levande data ändras här.

## Öppna och stäng hela offertkortet (2026-12-10)
- [x] Klick på hela skickade offertkortet öppnar/stänger raderna; Öppna PDF och Dra in offert fungerar separat.
- [x] Dragning eller långtryck för textmarkering lämnar kortet öppet; nästa vanliga klick stänger.
- [x] Lokal kontroll med syntetiskt kort och verklig musdragning: text markeras utan stängning, nästa klick stänger och separata knappar fungerar; lint och automatisk kompilering OK.
- [ ] Fokuserade isolerade tester blockerade av sandlådans loopback-behörighet; inloggad Inkorg inte verifierad eftersom projektets Supabase-session inte kan hämtas här. Ingen publicering.

## Notismejlets summor och Att kontrollera-ikon (2026-12-09)
- [x] Notismejlet visar "Summa exkl. moms" och "Kunden betalar inkl. moms" (efter ROT när ROT gäller), räknat med calc i src/lib/quote.ts; förhandsraden följer samma belopp. Ingen PDF.
- [x] "Att kontrollera" har en röd cirkel med vitt utropstecken som inline-HTML; textversionen är oförändrad.
- [x] Tester: ROT, utan ROT, 0 kr arbete, tak per ägare, tillval och ikonen.

## Offertportalens öppningsregistrering
- [x] Byt catch på Supabase-frågeobjektet till try/catch runt await, utan andra ändringar i lookupPortalQuote.
- [x] Regression tillagd med then-only-klient för lyckad registrering, RPC-fel och avvisat anrop; samtliga ska returnera samma offertvy och konsumera registreringsanropet.
- [x] Lint på båda ändrade filerna och automatisk kompilering OK; separat manuell typkontroll inte körd enligt miljöns instruktioner.
- [ ] Före/efter-test och hela bun run test blockerade innan Vitest startar av sandlådans loopback-behörighet. Verklig öppen offert i produktion inte kontrollerad; ingen publicering.

## Offertkortets summering och godkännandetext
- [x] Ta bort den extra summan inklusive moms och behåll den stora slutsumman i offertmejlet utan att ändra beräkningen.
- [x] Ändra notistexten till ”Inget skickas till kunden utan ditt godkännande.”
- [x] Lokala HTML-exempel kontrollerade på dator och mobil: endast den stora slutsumman återstår och godkännandetexten stämmer; automatisk kompilering OK.
- [ ] Befintliga isolerade offert-/notistester blockerade av sandlådans loopback-behörighet; verklig mejlleverans inte kontrollerad. Ingen publicering eller driftsättning.

## Företagets ärenden och kanaler
- [x] Visa företagets e-postadress, leverantör och anslutningsstatus under Kanaler via befintlig, behörighetsstyrd företagsläsning utan att ändra e-postflöden; fliken visas även utan WhatsApp.
- [x] E-postvisningen kontrollerad med lokala dator-/mobilexempel: adresser, leverantörer och aktiv/utgången status syns utan frånkopplingsknappar; automatisk kompilering OK.
- [x] Inkomna ärenden öppnas först under företaget och visar dess WhatsApp-ärenden; Kanaler ersätter WhatsApp-fliken och behåller kopplingsåtgärderna.
- [x] Ta bort flikradens onödiga vertikala rullning och behåll horisontell rullning på smala skärmar.
- [x] Flikrad kontrollerad med lokala layoutexempel på dator och mobil: ingen vertikal rullning, horisontell rullning kvar på mobil; automatisk kompilering OK.
- [ ] Isolerade administrationstester blockerade av sandlådans loopback-behörighet även som vanlig användare; inloggad företagsvy kan inte kontrolleras eftersom projektets Supabase-inloggning inte är tillgänglig här. Ingen publicering.

## Avveckla gamla utseendet (2026-12-09)
- [x] Ta bort återgångslänken från nya utseendets kontomeny och mobilens Mer, utan att ändra kopplingar eller sparade val.
- [ ] Isolerade menutester och inloggad dator-/mobilkontroll: blockerade av sandlådans loopback-behörighet respektive otillgänglig Supabase-inloggning; automatisk kompilering OK.
- [x] Kartlagt säker avveckling i docs/ui-retirement.md: gamla sidgrenar kan rensas stegvis, delade svar-/offert-/kalkylfunktioner och basstilar måste bevaras; full rensning ännu inte genomförd.

## Luft och gemensam utkastredigering (2026-12-04)
- [x] Luft under chattutkast vid öppning och återgång till senaste meddelandet.
- [x] Hem Granska återanvänder Inkorgens Composer vid redigering, utan dubbel sändningsknapp i granskningspanelen.
- [x] Godkänn-hjälpen väntar vid muspassage; offertöppning markerar det öppnade svarsutkastet på desktop.
- [ ] Kontrollera lokala vyer och befintliga regressioner innan avslut.

## Kanalikonernas ordning och placering
- [x] Fast ordning: e-post, telefon, SMS, WhatsApp efter vilka som finns; urkopplat SMS visas inte bland ikonerna.
- [x] Två kolumner under initialerna: tredje ikonen centrerad, fyra ikoner i 2×2-rutnät; befintliga övriga kanaler kvar efter prioriterade kanaler.
- [x] Lokala mobil-/datorexempel verifierar 1–4 ikoner, centrerad tredje ikon och 2×2-rutnät utan SMS eller sidfel; automatisk kompilering OK.
- [ ] Isolerade kanal-/Inkorgstester blockerade av sandlådans loopback-behörighet även som vanlig användare; ingen förbikoppling. Inloggad kundvy inte verifierad.

## Redigera direkt på Hem
- [x] Redigeringsikonen i Granska öppnar ett svarsfält på Hem via befintlig utkastssparning; Öppna och Skicka behåller sina funktioner.
- [x] Mobil/dator kontrollerade med lokala exempel: ändrad text visas på Hem, bilagor kvar, ingen navigation eller sändning och inga sidfel; automatisk kompilering OK.
- [ ] Isolerade Hem-tester blockerade av sandlådans loopback-behörighet; ingen förbikoppling. Inloggad kundvy inte verifierad.

## Mobilikoner och redigering i Granska
- [x] Listikon och antal på mobil; en större ikon per använd kanal under kundinitialerna.
- [x] Redigeringsikon överst till höger i Granska öppnar befintlig svarsruta utan att skicka.
- [x] Mobil/dator kontrollerade med lokala exempel: två kanalikoner, mobilantal och redigering till befintlig svarsruta, inga sidfel; förhandsvisningen kompilerar.
- [ ] Fokuserade isolerade tester blockerade: sandlådan tillåter inte nätverksisoleringens loopback; ingen förbikoppling. Inloggad kundvy inte verifierad.

## V2 as default
- [x] Add default-on mode with browser-local old/new choice, desktop/mobile menu links and documentation.
- [ ] Verify focused isolated regressions and signed-in layout switching: blocked by sandbox loopback permission and unavailable user-managed Supabase browser session; regression tests added, no isolation bypass, merge or publication.

- [x] Hem/Inkorg draft copy: shortened quote button to Offert, counted prepared drafts, removed duplicate job text from Granska and used Ärende for the inbox job label; sending behavior unchanged.

- [x] Samtal CI review: current regressions retained; three historical files and one nested V1 suite opt-in only. Isolated runs: 519 focused checks and 81 proposal checks passed; default CI still exposes 48 sandbox Git failures (documented, not hidden). No product/database changes.

- [x] Samtal staging documentation: isolated setup permissions/costs, source branch, explicit outbound denial, safe installation, voice-note identity alternatives and transcript validation documented; accepted patches/tests unchanged.
- [ ] Samtal staging creation: blocked on management approval, budget and enforceable outbound isolation; no environment, live changes or providers authorized.

- [x] Samtal Priority 1 preparation: schema-compatible cleanup error handling; 110 existing + 13 new tests pass. SQL drafts are documentation only; no live changes or deployment.
- [x] Samtal Priority 1 local database design: coordinated documentation SQL and rollout/rollback plan; all four former TODOs execute locally; all 123 previous + 44 new tests pass (167 total, no skips). Production code/schema unchanged.
- [ ] Samtal Priority 1 live readiness: independent-session Postgres races, real Storage/dispatch/staging verification and separately approved live migration/integration remain required. PGlite proves local SQL invariants, not production concurrency; do not proceed to Priority 2.
- [x] Samtal Priority 1 application preparation: independent review, test-only guarded workflow, genuine PostgreSQL 17.12 multi-session checks, local scale samples/estimates and activation report; 167 accepted +34 new tests pass (201). No live or production-code changes.
- [ ] Samtal Priority 1 activation blockers: durable dispatch/shared-running recovery, lawful erasure/finite ledger policy, cleanup capacity/priorities, remaining lease corrections, token amendment approval, uncertainty/replay policy and synthetic real-service staging. Await explicit approval; no Priority 2.
- [x] Samtal Priority 1 blocker resolution: coordinated V2 documentation SQL, test-only integration, conditional finite cleanup/erasure and independent-session regression proofs; 201 accepted +53 new checks pass (254); no production or shared-worker changes.
- [ ] Samtal V2 activation dependencies: shared-running recovery approval, validated provider closure/redelivery and external erasure, lawful minimal-evidence retention, real-service/runtime/capacity staging and explicit migration/code/deployment approval. No Priority 2/3.
- [x] Samtal Priority 1 implementation readiness: mapped all 37 accepted V2 functions, existing modules and Swedish authorized-review UI; specified provider/shared-worker gates, minimal staging/order and next unapplied patch. Documentation only; all 254 tests pass; waiting for explicit implementation approval.

- [x] Database-only receipt migration: restored the empty-email guard, removed fixture tests, kept cleanup unchanged and applied one migration. Read-only checks confirm three duplicates merged, no remaining duplicate pairs or orphan threads, and unchanged service-role-only execution grants; no app changes or publication.

- [x] Simplified Anbud risk extraction into flat risk and Risk/Normalt/Ej nämnt checklist lists, requiring only display fields on risks. Code resolves AF citations, links checklist areas and flags missing sources; incomplete-output retries narrow to AFC/AFD. No special-case tender data added. 437 tests pass; automatic build OK.
- [ ] Nine-run/fasit verification stopped on 2026-11-22: Testlärkan and Provbänken run 1 reached risks:3 but exhausted three attempts with empty/incomplete risk output without a completely sourced Normalt checklist. Format accepted (HTTP 200); the previous grammar-complexity error is gone. Baggen run 1 stopped during risks:3; runs 2–3 of all tenders not started. Document classification, key data and risk calls 1–2 remain saved. No valid fresh totals or fasit result; nothing published. Further analysis attempts wait for user instruction under the three-identical-failures stop rule.
- [ ] Authenticated page end-to-end proof remains unavailable for external Supabase; private real-job verification is not a signed-in browser check.

- [x] Anbud reliability: call-local checklist recovery, flagged invalid references/numbers, two status-aware retries, preserved completed steps. Focused 119 tests and automatic build pass.
- [x] Company/hash/version caches, bounded PDF/Office chunks, digital PDF text extraction with scanned-page AI fallback, explicit reread and catalog-only proposals.
- [x] Shared 18-area scope audit and proposals in page/PDF/Excel; fasit expectations isolated in test-only helper. Desktop/mobile proposal approval and confirmation verified with isolated fixtures.
- [ ] Nine-run/fasit release proof NOT passed: latest Testlärkan ran three times identically but fasit still missed the cellar-light row; source-completeness correction added, not yet rerun. Provbänken/Baggen proof incomplete; authenticated page E2E unavailable with external Supabase. Running test jobs paused with completed steps preserved. No publication; do not mark ready. Separate live regression tests encountered database statement timeouts; unrelated modules unchanged.

- [x] Anbud: merged duplicate risks retaining citations; risk-linked questions and date contradictions covered; risk-only rerun and low-quantity confirmation in app/PDF/Excel. Baggen saved Analyserat: 19 risks (7 high, 11 medium, 1 low), 12 sourced questions including the prior three; all eight clarification risks covered. Classifications, key data, quantities and calculation matches unchanged. 401 tests and build OK; saved-data desktop/phone views and Excel/PDF checks pass. Full question report prepared; no publication.
- [ ] Verify authenticated Baggen-page risk-only button and confirmation save/read-back; blocked by unavailable permitted external-Supabase preview session. Private job and company-isolation tests passed; saved-result UI tested separately.

- [x] Baggen: panel estimate gating, kitchen recipe fallback, apartment/local demolition, four example catalog types, distinct address/floor estimates and missing-post coverage check. Recalculated and saved Analyserat: 34 rows, 31 priced, 3406 h, provisional subtotal 3349896.39 kr excl. VAT. Earlier analysis unchanged; 383 tests and build pass; saved-data desktop/phone estimate editing verified. Authenticated button flow unavailable on external Supabase; no publication.

- [x] Fixed Baggen semantic matching, preserved merged assumption rows, added 14 company example types and editable room recipes, per-apartment rounding and targeted two-step background rerun. Baggen saved as Analyserat: 28 rows, 24 priced, 1887.4 h, subtotal 1826988.02 kr excl. VAT. Original classifications/insights unchanged. 363 tests and automatic compilation passed; desktop/phone saved-result controls verified. Full calculation report delivered; no publication.
- [ ] Verify authenticated Baggen-page targeted rerun and real recipe saving; blocked by unavailable permitted external-Supabase preview session.

- [x] Bundled reference-layout Anbud PDF, unchanged formula kalkyl.xlsx and source-backed questions TXT in one ZIP. Added optional company-private logo upload/replace/remove in Företag, authenticated current branding and own-company RLS. 323 tests pass, build OK; desktop/mobile fixture ZIP downloads have no click errors, six PDF pages inspected with uploaded-logo and initials variants, workbook retains 91 formulas and TXT five questions. Logo save/read-back and denied-save cleanup verified with mocks; real signed-in flow unavailable on external Supabase. No publication.

- [x] Redesigned only Anbud PDF against the six-page uploaded reference: company identity/initials, repeated header/footer, overview KPIs/warning/deadlines, full calculation, short references and analysis sections. Saved Testlärkan generates six pages; inspected each and corrected spacing, merged assumption sources and vector logo rendering. Desktop/phone isolated download controls deliver PDF and unchanged Excel; 315 tests pass, final eight export tests pass, automatic build OK. Actual signed-in tender page and uploaded-company-logo branch remain unverified; no publication or company-data changes.

- [x] Anbud step 6: formula-based Excel with yellow company/time/price inputs and six sheets; four-page PDF summary with sorted risks, questions and assumptions. Saved Testlärkan download checks pass at desktop/current-size/phone; 91 formulas recalculate without errors, rate 700 and manually completed stigarledningar update totals. All 312 tests and automatic build pass. PDF pages inspected without clipping/overlap. Actual signed-in tender route remains unverified on external Supabase; no publication or company-data writes.

- [x] Corrected Anbud additions to base-cost percentages and retained unpriced assumption items with sources/manual quantity/time/price. Testlärkan saved inputs read back: 15 visible rows, 1597.8 priced hours, 1520482.38 kr priced subtotal excl. VAT; stigarledningar excluded pending completion. 307 tests and build pass; desktop/phone fixture manual entry verified; authenticated UI unverified. Totals shown; publication requested after checks.

- [x] Anbud step 5: unique document references with Excel sheet/rows and two displayed assumptions; company-private editable settings seeded with labelled requested examples; AI-only catalog matching plus AF-backed demolition for 54 apartments; deterministic decimal calculations and settings-only recalculation. Testlärkan matches saved/read back: 14 rows, 1597.8 hours, 1535840.78 kr excl. VAT. 306 tests and automatic build pass; saved-result desktop/current-viewport/phone fixtures and live company-isolation checks pass. Actual signed-in Analysera UI remains unverified on external Supabase. No publication or unrelated-module changes.

- [x] Anbud step 4: third AI step returns source-backed quantity rules; original Excel cell selections counted in code and fixed-point arithmetic calculates totals. Company-private run-bound tender_quantities, Swedish Mängder/Antaganden sections. Testlärkan: 13 quantities and 3 assumptions saved/read back, arithmetic and PDF citations verified; full result shown. 280 tests and automatic build pass; desktop/tablet/phone saved-result fixtures and live company-isolation tests pass. Actual signed-in Analysera page remains unverified because external preview session creation is unavailable. No hours, prices or publication; earlier tender results preserved.

- [x] Mandatory 13-area tender risk checklist with validated area/risk coverage; Testlärkan rerun yields 11 risks including AFC.13 and combined AFC.61/AFC.65. Physical-page citations verified, risk list saved/read back; existing key data, questions, classifications and status preserved. 252 tests pass, final 27 focused tests pass and automatic build OK. Actual authenticated UI remains unavailable on external Supabase; old browser fixture failed on QueryClient context and is not claimed verified. Updated risks shown; no publication.

- [x] Anbud step 3: AF-first extraction after classification; company-private run-bound JSON with source validation and Swedish result sections; no quantity extraction, price calculations or publication. All 235 tests and automatic build pass.
- [x] Testlärkan: 17 key-data rows, nine risks and five questions generated from original documents, every citation checked against its physical PDF page, saved and read back. Desktop/tablet/phone result-section fixtures pass; full authenticated Analysera flow remains unavailable on external Supabase. Complete result shown for review.

- [x] Anbud step 2: sequential document classification, exact 100-page PDF cutoff, bounded DOCX/XLSX text extraction, saved results and retry UI. 225 tests and automatic build pass; live Claude reads both testanbud PDFs and results are saved. Desktop/tablet/phone fixtures verify sequential calls and reanalysis; authenticated actual-page E2E unavailable on external Supabase. New Edge functions blocked by platform, so uses authenticated server functions and required gateway key instead of existing direct reply key.
- [x] Show changed files and actual testanbud results before publication; no publication in this step.
- [ ] Publish Anbud analysis stage after review; waiting for user approval.

- [x] Anbud upload stage: company-private PDF/DOCX/XLSX and bounded ZIP unpacking, tender/file lists and open actions. 216 tests pass including real private-storage/readback and cross-company denial; desktop/mobile fixture upload/open/close checks pass. Authenticated production-page flow unavailable on external Supabase. No AI or existing-module changes beyond the menu; no publication.
- [ ] Publish Anbud upload stage only after changed-file/table review; awaiting user approval.

- [x] Portal quote preview above the whole page with shared modal styling, pinned header, document-only scrolling, keyboard/focus handling and restored page scroll. 208 tests pass; desktop/current-size/mobile browser fixture checks pass and print remains A4/unclipped. Authenticated quotes-page navigation unavailable; quote data/download handler unchanged, no publication.
- [x] Allow customer-requested WhatsApp document resends with per-incoming-message idempotency; block document promises without attachments in draft and delivery code. Live private-storage/RLS tests verify human resend, same-request/replay denial and automatic resend reservation; n8n mocked, no customer send. Claude examples confirm resend document selection and repeated insurance question without attachment; n8n/email/calculation unchanged.
- [ ] Release reviewed document-resend correction: awaiting example review; app and Edge changes not deployed. Reservation schema is applied and remains compatible with the previous selection code.
- [x] Clarify that library-supported WhatsApp company facts are direct, not price-qualified; Claude returned exactly “Ja, vi har försäkring. Här är vårt försäkringsbevis.” with the library document selected. 194 tests and automatic build pass; write-reply@10 deployed. No real customer send verified.
- [x] Correct WhatsApp latest-message focus, leave previously asked questions pending, and enforce material wording in price replies; calculation and delivery/email code unchanged. 193 tests pass; real Claude test-catalog examples generated without delivery, plus mocked real-handler retry/persistence checks. Show examples before release; no production or customer-send verification performed.
- [x] Release reviewed WhatsApp reply correction through write-reply@10; app publication requested with the same reviewed example.

- [x] Separate Estim context identity from the refreshable provider to prevent disconnected mounted page consumers. Desktop/mobile PrototypePageShell fixtures render without errors; actual signed-out routes reach login without crashes; 186 tests and automatic build pass. Authenticated external-Supabase navigation remains unverified.

- [x] Implement WhatsApp document selection, durable duplicate protection, 24-hour signed delivery and clickable history. Tests cover actual private storage/readback and RLS with disposable accounts; n8n is mocked, not a real customer send. Show files and on/off examples before release.
- [x] Review document labels and click-through in desktop/mobile message and phone-view fixtures; correct contrast and long-name overflow and add the missing phone-view links. All four document types open successfully in fixtures; 185 tests pass. Production auth and real WhatsApp remain unverified.
- [ ] Release WhatsApp document integration after review; Edge functions and app remain unpublished. Live browser and real WhatsApp verification require an available authorized session and recipient.

- [x] Audit UI navigation/action wiring: prevent the embedded WhatsApp switch from submitting unrelated settings, restore mobile account/admin/phone actions and allow return from signed-out Live to Demo. 168 app tests and 12 email tests pass; desktop/390/938 navigation, settings tabs, demo approval/send, mobile Info/back/login and mode recovery checked without browser errors; automatic build passes. Live signed-in connection/saving/customer-delivery verification remains blocked by unavailable external Supabase browser session (tracked below).

- [x] Replace mobile view controls with Live/Demo, rename Chatt to Meddelanden and add a compact Inkorg label above the customer name; 165 tests pass, phone list/thread/Info/back checked without horizontal overflow. Live selection reaches the existing signed-out access gate; signed-in real-mode content is unverified.

- [x] Move Team to Företag, rename Administration to Händelser, widen settings cards and place shared save action after all cards. 165 tests pass including external-button submission; desktop/tablet/phone fixtures check widths and order. Live signed-in saving remains unavailable.

- [x] Group settings into inbox-style AI/Priser/Företag/Administration pills; one Inställningar navigation link, shared saving, compact expandable work steps. 164 tests pass; demo and real-component fixtures checked desktop/phone, pending edits preserved. Live signed-in saving remains unavailable on external Supabase.

- [x] Move company WhatsApp auto-reply switch into “Det här får AI:n göra själv” and hide the incoming address there; 164 tests pass, card checked desktop/phone.

- [x] Bring real inbox UI to demo: bounded independent panel scrolling, waiting count beside Inkorg, request button above list, grouped AI/Ring actions, unified middle scroll and mobile Chatt/Info/main navigation. Demo data/scripts unchanged; 164 tests, build and desktop/phone demo checks pass.

- [x] Apply thin stable hover/focus scrollbars to all inbox panels where scrollable in real/demo modes, and rename the shared waiting filter to Väntande. 164 tests and preview build pass; real-component desktop/phone fixtures verify scrolling, hover/focus without width/overflow changes and navigation; live demo filter/scrollbar styling/send checked. Existing scroll behavior preserved; authenticated real-mode E2E remains unavailable on external Supabase.

- [x] Polish real inbox request placement, grouped thread actions, channel descriptions and thin stable hover/focus details scrollbar. 164 tests and preview build pass; desktop/phone fixture checks verify layout, scrolling, connect-form/disconnect controls and existing send action; demo unchanged. Live signed-in delivery remains unavailable on external Supabase.

- [x] Place real inbox waiting count beside title, stack Ring beneath AI controls before identity is squeezed, and scroll the entire middle column together (header/messages/draft). 164 tests pass; desktop/phone fixture scroll/navigation/send checks pass, demo preserved; live signed-in delivery remains unavailable.

- [x] Match WhatsApp connect button spacing; real inbox has independent scroll surfaces, pinned draft, presentation-only latest activity sorting and fixed mobile Chatt/Info/main navigation. 164 tests and automatic build pass; desktop/phone fixture checks cover no page overflow, opening latest message, non-jumping new messages, tabs/back and existing approve/send action. Public demo checked; real signed-in delivery remains unavailable on external Supabase, no service behavior changed.

- [x] Simplify WhatsApp controls: single show/hide connection button, no Avancerat/copy action, floppy-disk save icon and adjacent Stäng; 161 tests and automatic build pass. Desktop/phone fixture checks confirm toggle and close actions without overflow; existing save handler unchanged, live signed-in verification unavailable.

- [x] Polish channel layout: removed email “Anslut till”, restored left-aligned information/actions, aligned WhatsApp Avancerat right, editable incoming address and Spara inside Avancerat. 161 tests and automatic build pass; connection/disconnection/save covered by component tests and desktop/phone fixture layouts checked. Address edits remain local (no service change); live signed-in verification unavailable on external Supabase.

- [x] Correct real Kanaler presentation: collapsed masked technical details for everyone with copy action/help text, configuration/company-ID status, no unsupported disconnect, centered larger email connection choices. Connect/disconnect/WhatsApp save/settings actions covered by component tests; isolated desktop/937/390 layouts and expanded details checked without overflow, automatic build passes. Live signed-in verification remains unavailable on external Supabase.

- [x] Polish logged-in Kanaler in place: email provider buttons/address row/disconnect warning, owner-only incoming address, accurate WhatsApp ID and demo-only header controls. Existing connect/disconnect/WhatsApp save/settings actions pass component tests; desktop/937/390 layouts and confirmation/cancel/disconnect checked with isolated fixtures, automatic build passes. Live signed-in checks remain unavailable on external Supabase; no WhatsApp disconnect handler exists and none was added.

- [x] Fix pre-handler login 500: rebuild bounded requests from public fields and capture lazy metadata before reading the body. Size protections and login behavior unchanged; 154 application tests pass, browser login denial returns HTTP 200 without page errors, automatic preview build passes. Successful account sign-in not verified without credentials.

- [x] UI-only: logged-in Kanaler and AI och inställningar reuse demo cards, grids, switches, buttons and tokens in existing files; active-company headings and unchanged handlers/text. 153 application tests and 12 email tests pass; automatic build/typecheck passes. Demo and isolated real-component layouts checked at 1280/937/390 widths with no horizontal overflow.
- [ ] UI-only: live signed-in mailbox connect/disconnect, WhatsApp connect and settings save — external Supabase cannot supply a browser session; all four actions pass isolated component tests, but live end-to-end confirmation is unavailable.

- [x] Complete paginated, tenant-scoped chronological customer/manual/automatic history in interpretation and replies; write-reply@6 checks unchanged sent prices and prompts against already-answered questions. 146 app tests and 12 mail tests pass; deployed disposable manual/AI histories verify earlier answers, no repeated unchanged prices and explicit price reminders. Intake/delivery/demo unchanged; publication requested. Signed-in customer UI verification remains unavailable on external Supabase.

- [x] Reverified deployed WhatsApp pricing in standard/short/formal variants, short acknowledgement one turn later and structural-risk visit suggestion; made ROT explicitly conditional and removed forced repeat estimates for acknowledgements. 138 app tests pass; desktop/phone public views checked in the single theme, build passes. Signed-in real-mode browser access remains unavailable on external Supabase; no customer delivery attempted.

- [x] Update real AI pricing and WhatsApp conversation style for drafts and automatic replies: refreshed follow-up interpretation, code-derived ±10% estimate ranges with VAT/ROT, selective questions/visits and first-reply-only greeting/signature. 137 app tests and 12 mail tests pass, including company isolation; deployed greeting-to-eight-spots flow with farax catalog/rates passed without delivery, and preview build passes. Intake and delivery untouched; signed-in browser/customer-delivery checks unavailable on external Supabase.

- [x] Fix company WhatsApp setting save: live migration existed but authenticated lacked UPDATE on its new column; added column-only grant, safe Swedish structural errors and confirmed returned-row saves. All 128 existing tests plus 3 new failure tests passed, including authenticated own-company on/off readback and cross-company denial; preview build passes. Farax remains off; signed-in browser verification unavailable on external Supabase.

- [x] Company-wide WhatsApp auto-reply: default-off company setting, inherited new threads and explicit per-thread on/off overrides; 126 tests pass including live company defaults, new customers, override precedence, failed drafts, duplicates and company isolation. Setting on/off visuals inspected at desktop and phone widths; preview build passes; farax verified off and receive-message unchanged. Signed-in setting-to-customer delivery remains unverified on external Supabase.

- [x] Automatic WhatsApp replies: per-thread opt-in, shared delivery adapter, durable provider-message reservation, AI attribution and retained failed drafts; 122 app tests and 12 mail tests pass, including live isolation/reservation and deployed AI-to-failure flow; preview build and desktop/narrow demo checks pass. Receive-message and demo logic unchanged.
- [ ] Automatic WhatsApp replies: signed-in UI/customer delivery verification — external Supabase does not allow a preview session to be minted; user must test their WhatsApp thread.

- [x] WhatsApp sending: exact n8n request/acknowledgement, saved provider ID, persistent thread errors and configuration-based connection indicator; 120 tests and preview build pass, including live finalisation/isolation. Signed-in customer delivery is unverified on external Supabase; publication requested.

- [x] Nylas merge checklist: all seven paths and merge confirmed; deployed functions untouched; requested notes and URL secrets saved; 115 application tests and 12 mail tests passed; application typecheck/build passed. Existing EdgeRuntime check error is reported without changing functions.

- [x] Shared channels: secret-verified incoming endpoint, atomic deduplication/company routing, shared background AI and manual requests.
- [x] Shared channels: approval delivery adapters, WhatsApp 24-hour window and real-mode channel settings; delivery URL is configured securely.
- [x] Shared channels: saved shared secret; live wrong-secret/WhatsApp/duplicate/AI-draft checks passed.
- [ ] Shared channels: signed-in channel settings and approval UI verification — external Supabase cannot mint a preview session.
- [x] Shared channels final audit: delivery adapter tests cover all channels, failed delivery and the 24-hour cutoff; AI startup failures preserve a manual draft and displayed endpoint follows the app origin.

- [x] R2: Claude edge functions with JWT/company checks, code-built quotes, guarded drafts, composer variants/warnings/regeneration; calc parity tests pass; Maria request run through Claude with farax catalog.
- [ ] R2: signed-in in-app run of the full flow — cannot sign in to the external Supabase from here; user to test via Ny förfrågan.

- [x] R1b: real-mode password/recovery screens, invitation-bound acceptance, seven-day application invitation expiry and global logout with session validity checks.
- [x] R1b: server-authorized platform administration and owner team management; atomic owner checks, last-owner protection, immutable audit history, activation-only admin rights and unchanged tenant isolation.
- [x] R1b: 77 tests passed, including live two-company isolation, expired/revoked/single-use invitations, role denials, last-owner and revoked-session checks; real password-login owner/admin desktop and phone flows verified.
- [x] R1b: application login locks after 5 failures for 15 minutes, identical “Fel e-post eller lösenord” errors, audited locks including unknown emails, Supabase limits retained.
- [x] R1b: moi-ali@hotmail.com assigned as verified platform admin; seven-day protected pending admin invitations created for selden.dennis@gmail.com and hassan@futureventures.se.
- [ ] R1b: two admin invitation emails blocked by external Supabase email rate limit; resend after delivery settings allow it. Invitation/recovery email click-through remains unverified.
- [ ] R1b: external Supabase dashboard must disable “Allow new users to sign up”, set matching email-token expiry/redirect allowlists, and configure a provider-side password-attempt hook for non-bypassable custom limiting; app counters alone do not cover direct Auth calls.

- [x] Security-only fixes: revoked elevated trigger execution; patched dependencies without migrating direct Zod 3; bounded requests and inputs before validation; 66 tests including live two-company isolation passed; signed-in desktop/phone regression and oversized HTTP/form rejection passed; deep scan found no code-security issues. Password protection remains for the user to enable; direct Zod 3 advisory remains with input-limit mitigation.

- [x] Real-mode fixes: company quote sequence from 1001; save-only quote revisions/events; approval-only attribution; company sender identity; attachment-aware sent status; signed-in creation/save/send/reload and five-page verification; 57 tests passed, demo unchanged.

- [x] Stage 1: shell, design tokens, Inbox list and mock-data interactions; verified desktop and narrow layouts.
- [x] Stage 2: central mock store, quote calculations and drafts, thread conversation/composer/status/context, scripted replies; all five customers and Sofia verified against the prototype.
- [x] Stage 3: quote drawer, customer approval screens, live draft recalculation; Sara's edit, preview, optional total, signing and week-50 handover verified on desktop and phones.
- [x] Confirm Stage 3 user-facing text stays Swedish and matches the prototype; code comments stay English.
- [x] Final audit: both entry points and all five customers checked at desktop and phone widths, including quote edits, preview blocking, signing fields, approval and sent handovers; Wallin's no-quote visit flow preserved. The prototype has one theme.
- [x] Stage 4: Offerter, Kanaler and AI/settings routes, shared navigation, persistent toggles; all quote editors, Sara's approved table row, every channel test and upload toasts verified on desktop and two phone widths.
- [x] Stage 5: mobile scene, shared approval flow, desktop return; Jonas's edited phone reply and later BankID approval, Sara's price drawer and scroll retention verified on desktop and phone widths.
- [x] Stage 5 final audit: both entry points from all four desktop pages, every notification and customer, text edits, all available price drawers, sent screens and follow-ups, empty lock/list states and screen scroll resets checked at desktop and phone widths in the prototype's single theme.
- [ ] Later stage: guided demo — waiting for the user's next-stage instruction.
- [x] R1: external Supabase schema, company isolation and automated isolation test against two disposable companies.
- [x] R1: magic-link login screens, display-name-only profile for “Godkänd av”, and company onboarding with ten editable moments.
- [x] R1: real/demo switch, persistent Inbox, manual requests, versioned quotes, drafts, approval history and settings.
- [x] R1: verified signed-in creation/edit/approval/readback and unchanged demo on desktop and phone; no AI or external delivery.
- [ ] R1: email-link delivery and click-through — external Supabase mail delivery and redirect allowlist unverified; disposable authenticated accounts verified the real-data flow instead.
- [x] Fix preview workspace-context identity during live provider updates; all five pages and Jonas approval verified on desktop and phone, with 19 targeted tests passing.- Quote PDF preview on Offerter (done); sending by mail/business system pending
- Delete WhatsApp threads for Hassan + Mohamed (done)

- [x] Anbud: unsourced calculation posts are flagged (Låg, "Källa saknas – kontrollera", Antaganden) instead of failing; demolition looked up in el-rambeskrivning/AF

## Samtal live test (Bygg Demo AB, Daniel)
- [x] Plan approved incl. list of shared DB changes
- [x] Stage A1–A10 additive migrations in draft (not applied until accept)
- [x] Testsamtal entry on Samtal page -> real pipeline (code) — end-to-end check waits on accept + flags SAMTAL/SAMTAL_A9/SAMTAL_A10
- [x] Samtal never starts shared AI jobs (SAMTAL_DISPATCH off); only Bygg Demo AB processed; WhatsApp/email code unchanged
- [x] Run only Samtal/WhatsApp/email/quote/tender test files, network-isolated
- [x] Backup snapshot saved + verified (Files: estim-Samtal-Backup-Snapshot-2026-11-27)
- [x] Server-side send block for threads with a test call; WhatsApp auto-reply off for Bygg Demo AB; old Samtal schedules paused
- [x] Accept draft (applies 13 Samtal migrations) — separate turn, no edits
- [x] Verify migrations applied + company restriction + send block on live schema
- [x] Only then set SAMTAL_A9=1 and SAMTAL_A10=1 (SAMTAL_DISPATCH stays unset)
- [ ] (blocked: no signed-in browser session on external Supabase; user tests) End-to-end test with Daniel: pasted call -> Inkorg -> Offertutkast

- [x] Samtal i Inkorg (signed-in browser check unavailable): unconfirmed calls in the normal list, confirmation inside the selected conversation, remove separate section, tasks shown in conversation, transcript accessible.
- [x] Samtal tasks/reminders DB fix, due day + time-of-day words, dismiss duplicate calls.
- [x] Samtal: clearly new customers/assignments handed off automatically; confirmation only on ambiguity; tasks right column, transcript center; separate quote review removed from Inkorg.

## WhatsApp release (draft "WhatsApp customer overview")
- [x] Tenant-safe sender routing: sender phone_number_id resolved server-side per message company for manual, automatic and document replies; n8n must echo it back. Automatic replies off for Borås Estim.
- [ ] Isolated tests via CI (sandbox cannot run the isolated launcher).
- [ ] Sync draft with latest main (PR #173 reliability changes) and resolve conflicts.
- [ ] n8n send flow update per contract (needs n8n owner's yes).
- [ ] After n8n + merge: deploy write-reply/interpret-request/auto-send functions, publish, one controlled send per company, then re-enable automatic replies.

## Remove Live Demo Mentions
- [x] Remove visible Live/demo labels and switches; preserve Visa demoföretag and isolated demo functionality.
- [x] Remove Appen i mobilen navigation links on desktop and mobile.
- [ ] Verification blocked: isolated runner cannot enable loopback (Operation not permitted); signed-in preview unavailable for user-managed Supabase. Automatic build OK and diff check clean; no publication.

## Svarsrutan och Granska (Hem)
- [x] Ta bort SMS från "Skicka via".
- [x] V-pil för att minimera svarsrutan; fast i botten även på dator.
- [x] Granska: kundinfo ovanför och växling mellan kundens meddelande och svaret.
- [x] Granska centreras vertikalt när den öppnas.

## Inkorg: smoother thread view (new look)
- [x] "Offertutkast" label on Hem (was "Granska offertutkast").
- [x] Show 20 newest messages on desktop, 10 on mobile before "Visa tidigare meddelanden".
- [x] Open at the bottom with the draft in the flow under the newest message; compact draft bar only after scrolling well away.
- [x] Sticky header on desktop; restyled "Kund och jobb" / "Förberett för dig"; lighter draft panel.
- [ ] AI button that turns typed text into a draft: waits on approval to let the AI reply function take instructions.
- [ ] Overview before the messages (step 9): not built yet.
- [ ] Archive/delete: SQL proposal in docs/inbox/thread-archive.sql waits on review and applying from main.
- [ ] Signed-in visual check: not possible here (own Supabase sign-in); tests blocked by sandbox isolation.

## Inkorg: integrerat svarsutkast (plan 2026-12-03)
- [x] WhatsApp-information: förklara hur autosvar kan minska risken att missa 24-timmarsfönstret och länka till befintlig AI-inställning via informationsknappen i varningsraden; ingen inställning ändrad.
- [x] Tydlig gul 24-timmarsvarning ovanför kanalvalet, gul WhatsApp-knapp och knapprad som bryts efter svarsrutans faktiska bredd; bilagor stannar under knapparna. Sändningsregler oförändrade.
- [x] Integrerat utkast utan skugga, tunn ram, AI-meny, + på samma rad, Bifogat-rad, inget pappersflygplan, WhatsApp utanför 24 h spärrar Godkänn, toast i stället för skickat-rutan, informationsmeny och stabil fäst rubrik.
- [ ] Nytt manuellt meddelande efter skickat svar: kräver nytt utkast i befintligt flöde; väntar på godkännande.
- [ ] Egna filer via Bifoga: kräver granskad uppladdning och leverans per kanal; väntar på godkännande.

## Hem och kompakt kanalvarning (2026-12-03)
- [x] Begränsa Hem-informationens bredd; fast 240px svarsfält med intern scroll.
- [x] Kort 24-timmarsvarning under avdelaren; WhatsApp gul endast när vald, telefonnummer finns och fönstret gått ut. Saknade kontaktuppgifter förblir grå.
- [x] Grå och inaktiv + när inget finns att bifoga; inga sändningsregler ändrade.
- [x] Lokala layoutexempel vid 740/440/340/290px: ingen horisontell överströmning, intern textscroll och varning under avdelaren; en rad från 340px. Automatisk kompilering OK.
- [ ] Isolerade Hem-/sändningsregressioner blockerade av loopback-behörighet även som vanlig användare; inloggad appvy inte verifierad. Ingen säkerhetskontroll kringgången.

## WhatsApp-hjälptext (2026-12-03)
- [x] Använd angiven kort text med länken Inställningar; samma mörka design som befintlig Godkänn-hjälp.
- [x] Samma klickbara information på Godkänn i Hem/Inkorg när 24-timmarsfönstret blockerar; andra förklaringar och sändningsregler oförändrade.
- [x] Automatisk kompilering OK; lokalt popup-exempel kontrollerat med mörk bakgrund, ljus text och Inställningar-länk till AI-delen.
- [ ] Isolerade regressioner blockerade av sandlådans loopback-behörighet; inloggad hover-/klickkontroll inte verifierad. Ingen isolering kringgången.

## Channel auto-reply (CHANNEL_AUTOREPLY, off by default)
- [x] Prepared durable claim-token database adapter, authenticated bounded worker, completed-job scheduling adapter, fail-closed message-bound email verification, private original/attachment preparation and provider multipart builders. Capability check prevents any claim against the existing incomplete schema.
- [x] Company-form-owned setting drafts save only through the existing form, validate returned values and scope reads/cache to the company; explicit thread-on preserves company deadline timing. Desktop/mobile synthetic fixtures verify time changes, readable labels/info and disabled member editing without browser errors or overflow.
- [x] (2026-12-09: hooks approved, merged and deployed; live in production.) Protected message-job/intake/manual-send/email-send/provider/document-selection hooks require the responsible developer's explicit approval (question open). Those shared paths are unchanged; nullable email override/DB permission integration remains dependent on new main-project DB support.
- [x] Database tables and owner-only save applied in main.
- [x] Settings: WhatsApp and Mejl headings, Alltid / Innan fristen / Av, time choice and info icons; owners edit, others read.
- [x] Decision rules (decideAutoSend, canSetThreadAutoReply) with focused tests; tests not yet run, the isolated runner is blocked in this sandbox.
- [x] Inbox per-conversation toggle uses canSetThreadAutoReply; owners may enable when company is off, everyone may disable. Authenticated server reads owner/company/channel under RLS, requires a returned save row, and the old mutation cannot bypass this server check. Flag-off keeps the previous control.
- [x] Prepared provider-independent deadline worker orchestration: disabled/duplicate/superseded/manual-replied jobs cannot send; unverified email and unsafe drafts require approval; final delivery must use an atomic current-message reservation. Synthetic regression tests added, not executed successfully here.
- [x] (2026-12-09: runtime SQL and the 2-minute `channel-autoreply-worker` schedule applied; worker answers enabled and ready.) Durable scheduler/delivery integration blocked on reviewed main-project database support: current estim_prepare_auto_send accepts only running ai_jobs and WhatsApp, not delayed queue jobs/email. Need atomic queue claims + shared manual-send reservation, email nullable thread inheritance, database-enforced thread permissions, and confirmed failed-send retry semantics. No SQL/schema/live changes made here.
- [x] (2026-12-09: email-send wired behind the flag and deployed; `CHANNEL_AUTOREPLY=email,whatsapp` in production.) Email attachment preparation and Nylas/Unipile multipart builders are implemented, but wiring into existing email-send/provider functions awaits developer approval. No function deployment, schedules, activation or provider calls authorized/performed.
- [ ] Isolated helper/server/worker/toggle/settings/document regressions await Dennis's manual checks: approved launcher refused root execution; no bypass. Authenticated flag-on save/read-back and real SQL concurrency remain unverified; feature kept off. Draft acceptance and deployment are separate main-project actions.

## Customer-last AI draft guard
- [x] Shared pure guard in Composer and real-store AI actions; Hem has no generation trigger. Manual editing/sending unchanged.
- [x] write-reply refuses before model calls and rechecks before saving; incoming processing/prompts/delivery untouched.
- [x] Automatic build/typecheck OK; actual Composer verified locally with synthetic messages and fake AI: hidden after our reply, manual input/send enabled, restored after customer message, generated text displayed without page errors or live writes.
- [ ] Focused isolated helper, store, Composer and handler regressions blocked: unprivileged launcher cannot enable namespace loopback (Operation not permitted); no bypass. Signed-in real-customer flow unverified.
- [ ] Deploy write-reply only after explicit approval; no publication.

## Offertnotis: granskning och alla rader (2026-12-09)
- [x] Samma granskningslänk under Förfrågan/Meddelande och längst ned för offertutkast; alla ingående offertrader visas, totalsumma och tillvalsregler oförändrade.
- [x] Mejllayout kontrollerad med 13 syntetiska rader på dator och mobil: två identiska granskningslänkar, alla rader och ingen horisontell överströmning; automatisk kompilering OK. Inga utskick eller liveändringar.
- [ ] Isolerade notistester blockerade: godkänd teststartare vägrar root-användare i sandlådan; ingen isolering kringgången.

## Offertmejl: öppna under översikten (2026-12-09)
- [x] Samma portalknapp direkt under översikten och längst ned; endast mejlets presentation ändrad.
- [x] Lokalt mejlexempel med 25 poster kontrollerat på dator och mobil; båda länkarna har samma mål. Lint och automatisk kompilering OK.
- [ ] Isolerade tester blockerade: godkänd teststartare vägrar root-användare i sandlådan. Ingen driftsättning eller mejlsändning gjord.

## Svar efter brevlådebyte och offertsidans knappar (2026-12-10)
- [x] Flagga MAILBOX_CHANGE_REPLY (av): avvisat trådsvar skickas som nytt mejl med rad om ny adress; godkännaren får notis.
- [x] Nytt mejl bär sammanhang: rad om tidigare skickad offert, offertens PDF bifogad igen, vårt senaste svar citerat.
- [x] Kanaler: varning vid frånkoppling om väntande e-postkonversationer och råd om vidarebefordran.
- [x] Offertmejl: knappen för prisuppskattning visar att kunden kan godkänna på sidan.
- [x] Kundens offertsida: "Ja, gå vidare" och "Avböj" ska se ut som knappar.
- [ ] Driftsätt email-send: godkänt av användaren 2026-12-10, men driftsättning vägras från ett utkast; görs från huvudprojektet när utkastet är godkänt. Användaren sätter MAILBOX_CHANGE_REPLY=true i Edge-secrets.
- [ ] Inte kontrollerat: riktigt utskick efter brevlådebyte, Kanaler-varningen inloggad, och isolerad testkörning (startaren går inte i sandlådan).
- [x] WhatsApp-länken för prisuppskattning heter "Öppna och godkänn prisuppskattning" (godkänt av användaren).
- [x] Raden om ny adress och tidigare offert hamnar i svarsutkastet (write-reply) när kundens senaste mejl kom in till en annan brevlåda; mottagningen sparar adressen (nylas-webhook) och email-send skickar den godkända texten oförändrad som nytt mejl. Bakom MAILBOX_CHANGE_REPLY; saknad tabell = som förut.
- [ ] Väntar på användaren: docs/channels/message-mailbox.sql körs i huvudprojektet (tabellen fanns inte 2026-12-10 11:15 UTC); utkastet godkänns; därefter driftsätts nylas-webhook, write-reply och email-send från huvudprojektet.
- [ ] Inte kontrollerat: riktigt mejl in och utkast efter brevlådebyte (kräver tabellen och driftsatta funktioner).

## Efter testet: kvarvarande punkter i ordning (2026-12-16)
Each behaviour change sits behind its own flag in FEATURE_FLAGS (group "Efter testet"), off by default; rules in docs/after-test-flags.md.

- [x] 17, 5, 6 (rest), 20, 11: errors the craftsman meets
- [x] 31, 28, 29, 19 (price box before the questions); 27 was already done in #392
- [x] 26, 30, 14, 16, 21 (rest), 18 (texts only)
- [ ] 18 rest: the switch "AI skriver svaret" and the visual redo; waits on a look at the box in the app
- [ ] 4 and 10: card height, clipped border, quote card width; need the signed-in app to see them
- [ ] 11: read the logs for why no draft was written (read-only)
- [ ] 5: the Edge notifyDraftReady path is unchanged (mail pipeline)
- [ ] 2, 15 (rest), 9, 22, 23: new features; wait on the user's decisions (2 needs new SQL from the main project)
- [ ] Edge functions (write-reply, interpret-request, nylas-webhook) need deploying from the main project after merge
- The user takes: SEND_WITH_WARNINGS for D Test's email, the mail receive test at level 3, trying Cases in the app

### Andra omgången (2026-12-16)
- [x] 6: flagga CASE_RECEIVE_RETRY. 4, 10, 18: nya delar i LOOK_FIXES. 9: QUESTION_CONTROL. 2: AUTOREPLY_NATURAL_DELAY. 22 + 19: JOB_BANK. 15: PROCEED_CARD.
- [ ] Apply docs/channels/question-control.sql and docs/channels/job-bank.sql from the main project (waits on the user; never run anywhere yet).
- [ ] Deploy write-reply, interpret-request and nylas-webhook after merge (waits on the merge).
- [ ] 23: build from docs/channels/mail-history-import.md (waits on the mail owner's yes and a reviewed SQL proposal).
- [ ] 4, 10, 18, 15, 22: look at them signed in (the sandbox cannot sign in to this project).

## Customer timing, site visits and quote basis (approved 2026-12-17)
- [x] Grounded customer-time acknowledgement behind CUSTOMER_TIME_ACK; preserve other warnings and send gates. Stored warning and split-sentence customer request verified read-only; synthetic browser check passed.
- [x] Internal visit recommendation and person-selected date/time drafts behind VISIT_PERSON_CHOICE; desktop/phone synthetic browser checks passed.
- [ ] Durable rejection waits on reviewed docs/channels/visit-person-choice.sql applied from main; missing storage disables the action rather than pretending to save.
- [x] Natural quote-basis instructions behind QUOTE_BASIS_TEXT; fixed-price guard and exact-product rules preserved. Real model output not exercised.
- [ ] Required isolated regressions: bun run test as lovable is blocked before Vitest by denied loopback setup. No bypass or passing claim. New regression tests retained.
- [ ] Signed-in checks, live AI output, SQL application, write-reply deployment and flag activation wait on main-project approval. No live writes, secrets or deployments in this draft.

## Site-visit panel corrections (2026-12-17)
- [x] Replace locale-dependent native date/time field with Swedish calendar and explicit 00–23 hour/minute choices; use neutral recommendation styling and consistent buttons.
- [x] Preserve existing quote/person text and insert the visit proposal before its sign-off; refuse past or incomplete selected times, rechecked on click.
- [x] Synthetic browser checks at desktop and phone widths: explicit 24-hour choice, past dates disabled, past times refused, quote explanation/sign-off retained, neutral panel and warnings.
- [ ] Required isolated regressions blocked before Vitest by sandbox loopback permissions (also as lovable); signed-in customer-data verification remains unavailable.

## Compact draft support (2026-12-17)
- [x] Add Frågor till kunden to the shared question panel header and rename the warning panel header Kontrollera utkast, both beside the close button; button labels stay short.
- [x] Follow-up: visit attention now means an unresolved choice, not an unopened panel; remove local added/opened state so regeneration immediately restores the choice. Generic visit text, Angående timing cleanup and shared warning header row added.
- [x] Follow-up synthetic browser at 1280/748/390/320px verifies attention through open/close and immediate in-place regeneration, Angående cleanup, generic proposal, preserved quote and warning title/close row. Review fix preserves confirmed bookings with unrelated follow-ups.
- [ ] Follow-up required regressions blocked before Vitest by sandbox loopback permission; signed-in flow unavailable and rejection still waits on the reviewed SQL from main. No live or settled records changed.
- [x] Read saved visit proposals when reopening Inbox/Hem/phone; suppress repeated recommendation, replace pending timing acknowledgement on insertion, keep introduction/time together and show question progress as answered/total.
- [x] Update visit heading/instruction to Dennis's wording and remove repetitive approval/help footers from visit, questions, saved draft, price choice and next-step boxes; preserve actionable warnings, failures and disabled states.
- [x] Reserve a separate line for the shared close button so it cannot overlap question status or any panel content.
- [x] Synthetic browser checks with actual shared components at 1280/635/390/320px: reopening keeps the visit resolved, quote/signature remain, pending time removed, visit lines adjacent, question 1/2→2/2 styling, new copy and non-overlapping close button. Independent review's Swedish-boundary finding fixed and browser exercised.
- [ ] Required isolated regressions remain blocked before Vitest by denied loopback setup; live signed-in check waits on an available permitted session. No settled messages, live data, permissions, secrets or deployments changed.
- [x] Platsbesök label and question-mark icon for Frågor; all buttons stay purple including unopened visits and selected panels. Only count/unopened circles are light red; the completed checkmark circle is green. Synthetic checks use the app's stylesheet; signed-in verification remains unavailable.
- [x] Short labels Frågor/Besök/Min text/Kontrollera, counts/checkmark, two columns on narrow phones; one panel at a time in the new Inbox, Hem and phone thread. Older appearance retains existing boxes.
- [x] Closing warnings only folds the panel; changed warnings reopen it. Existing flags, choices, draft text and send gates stay unchanged.
- [x] Synthetic browser checks: single panel, preserved time and quote draft, changed warnings reopen; controls fit at 320/390/723 px and desktop. Review finding fixed: question actions keep the embedded question body accessible.
- [ ] Required isolated regressions blocked before Vitest by sandbox loopback permission; signed-in verification unavailable. Document warning confirmed in D Test with empty final document_ids; raw rejected model selection is not retained, so exact cause cannot be established from saved output. No document delivery change.

## Hem mobile demo send (2026-12-17)
- [x] Confirmed demo sets confirmation state but hid its dialog; mount the same confirmation in both modes and retain all send gates. Regression covers row/review, cancel and exactly one confirmed send.
- [x] Synthetic browser with the real Hem component: demo row and review at 390px both open confirmation, cancel sends nothing, confirmed send calls once; desktop remains one-tap. Build OK.
- [ ] Required isolated tests blocked before Vitest by sandbox loopback permissions. Actual signed-in demo entry remains unavailable; direct page opens login.

## Utkastets hjälptext och platsbesöksrubrik (2026-12-17)
- [x] Ta bort extra text om manuell sändning i Inkorg, Hem och telefonvyn; sändregler och varningar oförändrade.
- [x] Lägg ”Platsbesök rekommenderas för:” i panelhuvudet bredvid krysset, utan dubbel rubrik.
- [x] Rubriken ligger bredvid krysset i webbläsarkontroll med exempeldata på 1280/748/390/320 px; automatisk kompilering OK.
- [ ] Ordinarie tester blockerade innan start av sandlådans loopback-behörighet; inloggad kontroll ej gjord.

## Villkorat tidsbesked vid platsbesök (2026-12-17)
- [x] Utöka befintlig rensning till ”Om tisdag passar … återkommer …” vid tillägg av platsbesök; behåll offert, övrig text och bekräftade bokningar. Ingen ny AI-generering.
- [x] Lägg regressioner för bildens formulering, andra dagar och bevarade bokningar/dokumentlöften.
- [x] Webbläsarkontroll med riktig platsbesöksruta och exempeldata vid 1280/802/390 px: gammalt tidsbesked borta; offert, bekräftad bokning och signatur kvar; vald tid infogad. Automatisk kompilering OK.
- [ ] Ordinarie tester blockerade före Vitest av sandlådans loopback-behörighet.

## Knappraden: hanterat platsbesök, nytt jobb, frågor om annat jobb (2026-12-17)
- [x] Platsbesök stays in the row with a check once the proposal is in the draft; "Ändra tider" replaces the proposal (never a second one). Times are not prefilled: only the draft text holds them.
- [x] The CASES new-job choice is the row's "Nytt jobb" entry (opens first while waiting); views without the row keep the old box.
- [x] OTHER_JOB_QUESTION (email/whatsapp, off): write-reply never turns away a question about another job; a reply that still does is rewritten, else kept for a person.
- [ ] Not built: showing the customer's unanswered question on its own under Kontrollera. The earlier job disappearing from a thread without CASES is left to CASES.
- [ ] Tests written but not run: the isolated launcher is refused in the sandbox. Checked instead with a script on the pure rules and Playwright on synthetic data (desktop, 390, 320 px). Not deployed; write-reply needs deploying and the flag ticking.

## Pågående, Möjlig fortsättning och tider i platsbesöksrutan (2026-12-17)
- [x] ONGOING_LIST (email/whatsapp, off): the v2 conversation card's "Öppna frågor" becomes "Pågående" (Väntar på dig / Väntar på kunden / Bokat) with sent promises to come back and the sent visit proposal, derived in code from shown messages; never from a draft.
- [x] LOOK_FIXES part merge_hint_off hides "Möjlig fortsättning"; manual merging unchanged.
- [x] The Platsbesök panel shows the proposed dates and times, read from the draft text.
- [ ] The tick that closes a point needs docs/channels/ongoing-closed.sql applied from the main project; until then the list shows without ticks and points stay. Hem does not show the list yet.
- [ ] Tests written (src/test/ongoing.test.ts) but not run: the isolated launcher is refused in the sandbox. Pure rules checked by script, the list by Playwright on synthetic data. Not seen signed in; flags not ticked.

## Offertens uppdragsnamn (2026-12-17)
- [x] QUOTE_JOB_NAME (email/whatsapp, off, group Kundportalen): a sent quote's "Uppdrag" is the interpretation's job title instead of the mail subject. "Re:"-style prefixes are removed when only the subject exists. Sent quotes are unchanged.
- [ ] Not changed: the conversation's heading in the inbox without CASES still shows the mail subject. Tests written, not run (launcher refused). Not seen in a sent mail.

## Knappraden efter skickat svar (2026-12-17)
- [x] Platsbesök no longer asks for a choice when a proposal was already sent: check, the sent times and "Föreslå nya tider". The other row entries (Frågor, Kontrollera, Sparad text, Nytt jobb) were checked and do not have this fault.
- [x] LOOK_FIXES part draft_height: the reply box is as high as its text (84-240px).
- [x] LOOK_FIXES part settings_indent: choices under an auto-reply switch are indented.
- [ ] Tests updated, not run (launcher refused); checked with Playwright on synthetic data only.

## Platsbesök i knappraden (2026-12-17, later)
- [x] Platsbesök is hidden when a proposal was already sent (replaces "Föreslå nya tider"), and while questions to the customer are open (needs QUESTION_LIST for the channel; without it the client cannot see the question round).
- [x] Customer hub: the won check shows only when every case of the conversation is won.
- [x] Pen beside the quote's name in the quote drawer (QUOTE_JOB_NAME); needs docs/channels/quote-job-name.sql applied from the main project to save.
- [x] ONGOING_LIST: the customer's question about a site visit waits under "Väntar på dig" until a proposal is sent.
- [ ] Not seen signed in; the pen is not checked in a browser.
- [ ] Tests updated, not run (launcher refused).

## Offerter i offertrutan (2026-12-17)
- [x] CASES: row of the conversation's quotes at the top of the quote drawer; switching blocked while edits are unsaved; "Bifoga" only for the case the reply is written for.
- [x] After a sent reply (no case has a reply in progress), "Bifoga" starts that case's own reply with the quote attached.
- [x] Customer overview card lists all the conversation's quotes with state, won ones to the right.
- [ ] Open: attaching another case's quote while a reply is already in progress elsewhere is still off.
- [ ] Tests written, not run (launcher refused); not seen in a browser.
- [x] Settings → AI: quiet-hours off text is "Svar skickas dygnet runt."; no text under the wait row with AUTOREPLY_NATURAL_DELAY.
- [x] Light prices: two sub-settings (price-list prices, estimate with estimate quote); final quote always manual; owner-only save kept; SQL proposal checked against WhatsApp path.
- [x] Give the user the full step list with prompts for taking this draft into the main project (merge, SQL files in order, edge deploys, flags).
- [x] Inbox number: the menu's and "Väntar på dig"'s count use one rule (waitingForPerson), never below Hem's Svarsutkast under CASES.
- [x] "Nästa steg" card (PROCEED_CARD): shared visit time list (no past days, 24 h), Platsbesök shows as chosen, purple buttons, "Förslag på nästa steg:" inside the card, Följdfrågor only when the AI can write.
- [x] Decided 17 Dec: Följdfrågor stays hidden unless the customer wrote last; the AI does not write right after "Gå vidare".
- [x] Price before new job: the "Nytt jobb" choice waits while the price box or "Gör ni detta?" is shown; declining the whole job in the price box closes the choice as its own case.
- [x] Tests (17 Dec): run in a clean copy without .env (as the launcher does), src/test and the channel proposals pass; only the samtal-* suites cannot start here (they need a local Postgres via initdb).
- [x] "Pågående": a job that waits on the craftsman (price missing, new-job choice) must not be listed under "Väntar på kunden".
- [x] Hide every draft-tool button while the price box waits (PRICE_BEFORE_NEW_JOB).
- [x] Go through all failing tests (Samtal only if this draft touched what it uses).
- [x] Price box heading ("Pris saknas i prislistan"): purple with white text in the new look.
- [x] Price box: make "Spara" versus "Tacka nej till förfrågan" clear when an item is ticked "Vi gör inte detta".
- [x] "Svarar på: …": place it where it is seen (inside the reply box), without adding clutter.
- [x] Price box heading: the title itself must be white (not only the box purple).
- [x] While the price box waits: grey out / lock the composer footer (AI-förslag etc. must not start a new draft).
- [x] Price box: field labels wrap ("Material (kr per st, exkl. moms)"); find a layout that does not.
- [x] Price box: clearer intro (price is saved in the price list; a no is saved as work the company does not do) and clear buttons when an item is ticked "Vi gör inte detta" / when a price is typed.
- [ ] Idea from the user, not built: treat obviously foreign work as "not done" from the company's trade (electrician, cleaning, builder). Needs a decision.
- [x] "Spara svar" button (question box): same shape as "Avbryt", still purple.
- [x] Wording when the AI asks the customer about a new job: kept "egen offert" (the customer's word); "ärende" is internal. Told the user.
- [ ] Tests missing for the new price box behaviour (one button when every item is ticked; a no to the request keeps typed prices; ticked items saved in the job bank) and for the locked composer footer and "Svarar på" inside the box.
- [ ] Not seen in a browser (17 Dec): price first, the Pågående steps, the purple price heading, "Svarar på" in the box, the answer-row buttons.
