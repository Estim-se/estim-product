# Avveckling av det gamla utseendet

## Genomfört 2026-12-09

Återgångslänken är borttagen från nya utseendets kontomeny på dator och från mobilens Mer-meny. Gemensamma kontomenyval, sparade utseendeval och `VITE_NEW_UI` är oförändrade. Inga kopplingar, serverfunktioner, hemligheter eller data har ändrats. Inte publicerat.

## Slutsats

Det gamla utseendet kan avvecklas, men inte genom att radera alla filer utanför `v2/`. Nya sidor använder flera befintliga komponenter och basstilar. Börja med att göra det nya utseendet obligatoriskt i alla visningsväxlar; ta sedan bort den gamla presentationen i små, verifierade steg.

Viktigt: att bara ta bort länken gör inte det gamla utseendet otillgängligt. Ett tidigare sparat `estim.newUi=0` kan fortfarande välja det i `default`-läget. Den gamla menyn har kvar ”Prova nya utseendet”, så dessa användare har fortfarande en väg till det nya.

## Kartlagda beroenden

| Område | Gammal presentation att avveckla senare | Funktionalitet att bevara |
| --- | --- | --- |
| Navigation | Gamla renderingsgrenen i `src/components/estim/app-shell.tsx` | Inloggningskontroll, samtalslänkar från aviseringar, oläst sidtitel, första laddning, `AccountStatusGate`, demoföretag och utloggning |
| Hem | Inkorg-fallback i `src/routes/index.tsx` | `HemPage`, `PrototypePageShell` och befintliga länkar |
| Inkorg | `InboxScreenCurrent` i `src/components/estim/inbox-screen.tsx` | `InboxV2`, kundöversikt, val av konversation, filter, historik, utkast och befintliga Samtal-flaggor |
| Offerter | Gamla grenen i `src/components/estim/offerter-page.tsx` | `OfferterV2`, gemensamt offertunderlag, offertlåda och sändningsregler |
| Anbud | Gammal sidgren i `src/routes/anbud.tsx` och därefter `tenders-page.tsx` om inga användningar återstår | `use-tender-workspace.ts`, `use-tender-calculation-draft.ts`, mängder, kalkyl, risker och export; `ANBUD_ENABLED` måste fortsatt styra åtkomst |
| Delade kontroller | Gamla visningsgrenar i `composer.tsx`, `status-card.tsx`, `quote-drawer.tsx` och `company-form.tsx` | Samma sparning, bilagor, AI-spärrar, kanaler, 24-timmarsregel och godkännande |
| Övriga sidor | Utseendevillkor i `settings-page.tsx`, `management-page.tsx`, `v2/scope.tsx` och `v2/use-customer-onboarding.ts` | Ägar-/administratörskontroller, separat onboarding-flagga, monterade formulär och befintliga läsningar |
| Stilar | Endast bevisat oanvända gamla sidselektorer i `src/styles.css` | Semantiska tokens, gemensamma knappar, formulär, dialoger, offert/PDF-stilar och regler som används under `.ui-v2`; `v2.css` är ett tillägg, inte en komplett ersättare |

`TopHeader` används även i inställningar, kanaler och mobilvyn. `StatusCard` används av `InboxV2`. De är inte automatiskt gamla eller oanvända bara för att de ligger utanför `v2/`.

## Rekommenderade nästa steg — ännu inte genomförda

1. Ersätt alla utseendeväxlar med det nya alternativet som enda visning, hantera gamla sparade browserval och ta bort båda växlingslänkarna. Avveckla därefter `src/lib/new-ui.ts`, dess importer, flaggdokumentation och växlingstester. Ändra inte separata funktionsflaggor.
2. Radera de gamla sidgrenarna ovan, en modul i taget. Behåll autentisering, kontoåtkomst, företagsisolering, gemensamt tillstånd och kanal-/offertfunktioner.
3. Förenkla delade komponenters gamla visningsgrenar. Radera en hel komponent först när en full referenssökning visar att ingen kvarvarande sida använder den.
4. Rensa gamla CSS-selektorer sist, efter kontroll av alla konsumenter inklusive mobil, inloggning, administration, dialoger, kanaler, onboarding, offerter och utskrift. Undvik en massradering av basstilar.
5. Kör godkänd isolerad testsuite, inklusive Inkorg, WhatsApp, mejl, offerter, kontoåtkomst och Anbud; kontrollera kompilering och inloggade dator-/mobilflöden innan merge eller publicering.

## Kontroll av första steget

- Automatisk kompilering: `build OK` efter menyändringen.
- `git diff --check`: godkänd.
- Befintliga menystester uppdaterade för bevarad desktop-/mobil-demoväxling utan ändring av sparat utseendeval. Övriga kontomeny- och åtkomsttester bevarade.
- Godkänd isolerad körning försökt via `bun run test -- src/test/app-shell-v2.test.tsx src/test/new-ui.test.ts --maxWorkers=2`. Först blockerad av root-skydd; samma launcher som vanlig användare blockerades när nätverksnamespace skulle aktivera loopback (`Operation not permitted`). Inga tester kördes och isoleringen kringgicks inte.
- Inloggad visuell kontroll av kontomenyn/Mer är inte tillgänglig: projektets användarhanterade Supabase kan inte ge Lovable en testinloggning. Inte verifierad i verklig kundsession.
- Full avveckling är endast kartlagd, inte genomförd eller verifierad.