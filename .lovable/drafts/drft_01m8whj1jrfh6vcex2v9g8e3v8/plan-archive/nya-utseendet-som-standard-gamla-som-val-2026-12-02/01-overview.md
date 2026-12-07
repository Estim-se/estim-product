# Nya utseendet som standard, gamla som val

## Mål
Alla får nya utseendet (v2) från start. Den som vill kan välja "Använd gamla utseendet" och byta tillbaka med "Prova nya utseendet". Valet sparas per webbläsare, precis som idag fast omvänt.

## Hur det fungerar idag
- `VITE_NEW_UI` har tre lägen: `off`, `preview` (alla ser gamla, kan välja nya) och `on` (alla ser nya, ingen väg tillbaka).
- Valet sparas i webbläsaren (`estim.newUi = '1'`). Knappen "Prova nya utseendet" finns i gamla menyn och "Tillbaka till gamla utseendet" i nya menyn, men bara i läget `preview`.

## Ändring
1. Nytt fjärde läge `default`: nya utseendet visas om personen inte aktivt valt bort det.
2. Bortval sparas som `estim.newUi = '0'`. Den som redan valt nya (`'1'`) eller inte valt alls får nya. Ingen förlorar sitt val.
3. Knapparna visas i både `preview` och `default`: "Använd gamla utseendet" i nya menyn och "Prova nya utseendet" i gamla.
4. `.env` ändras från `VITE_NEW_UI=preview` till `VITE_NEW_UI=default`. Det börjar gälla vid nästa publicering.
5. README och AGENTS.md får en rad om läget.
6. Tester i `src/test/new-ui.test.ts`: `default` utan val ger nytt, `'0'` ger gammalt, `'1'` ger nytt, och `preview`/`on`/`off` fungerar som förut.

## Att känna till
- Första sidvisningen renderas på servern. I läget `default` visas därför nya utseendet direkt, och de som valt gamla kan se ett kort blink innan det byts. Samma sak gäller idag, fast åt andra hållet.
- Gamla utseendet och all logik finns kvar orörda. Det här byter bara vilket som är standard.
- Om ni vill tillbaka till dagens beteende räcker det att sätta `VITE_NEW_UI=preview` och publicera igen.

## Tekniska detaljer
- `src/lib/new-ui.ts`: `NewUiMode` får `'default'`. `newUiActive(mode, choice)` tar valet som `'on' | 'off' | null`. `useNewUi` läser valet även i `default`, och dess startvärde för `default` är `true`, så att servern och klienten är överens.
- `saveNewUiChoice(on)` sparar `'1'`/`'0'` i stället för att ta bort nyckeln. `preview` behandlar fortfarande bara `'1'` som påslaget.
- `app-shell.tsx` och `v2/app-shell-v2.tsx` visar knapparna när läget är `preview` eller `default`. Andra filer som importerar `new-ui` använder bara `useNewUi` och behöver inte ändras.
