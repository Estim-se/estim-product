## Tekniskt underlag från dagens kod
- `src/styles/v2.css:849`: en senare desktopregel gör utkastet sticky med intern scroll och uppåtriktad skugga, trots tidigare regler för normalt flöde. Dessa motstridiga regler måste rättas, inte täckas med ytterligare specialfall.
- `src/styles/v2.css:942–945`: utkastets handtag använder extra bredd och negativa marginaler. Det är en kandidat till överbredden i bilden; den faktiska orsaken ska mätas i webbläsaren före rättning.
- `src/components/estim/v2/inbox-v2.tsx:200–214`: rubriken krymper utifrån scrollvärden 96/8 och förändrar samtidigt höjden. Det förklarar risken för hopp; den nya lösningen utgår från rubrikens synlighet i rätt rullyta och bevarar platsen.
- `src/components/estim/composer.tsx`: tre separata AI-variantknappar, separat Bifoga-rad och offertknapp som visas bara för att offerten finns. Återanvänd funktionerna men samla presentationen.
- `src/lib/can-send-draft.ts`: stängt WhatsApp-fönster ger en notering men ingår inte i knappens blockeringsvillkor. Hem och Inkorg delar kontrollen: ändra den gemensamt så att ingen sändningsknapp kan försöka kringgå spärren.
- `src/lib/real-store.ts:744–787`: sändningen ger redan en toast efter resultatet. `StatusCard` visar dessutom den stora skickat-rutan. Återanvänd toasten utan dubbla notifieringar.
- `ThreadV2` visar Composer bara för vissa väntande statusar; `Composer` kräver ett befintligt utkast. Det är därför en tom ruta efter sändning behöver verifierat stöd för ett nytt manuellt utkast, inte bara en ändrad etikett.

## Kontroll före godkänd leverans
1. Kör projektets godkända isolerade tester genom `bun run test`, utan riktiga kunddata, externa AI-anrop eller leverans. Lägg fokuserade regressioner för WhatsApp-spärren, manuellt nytt utkast, bevarat utkast vid fel och användarbilagors separation från AI om dessa delar implementeras.
2. Kontrollera TypeScript och automatisk kompilering enligt projektets CI; kringgå inte isoleringen om miljön hindrar tester. Då rapporteras blockeringen och arbetet markeras inte som fullt verifierat.
3. Granska dator, smal dator, mobil och förstoring: senaste meddelandet läsbart, ingen horisontell scroll, tydlig redigering, radbrytning av långa filnamn, meny och bilagor möjliga att nå med tangentbord.
4. Scrolla upp/ned runt rubriktröskeln: inget innehållshopp, inga förlorade meddelanden, samma valda tråd och oförändrad text. Kontrollera att utkastet återgår till öppet läge i botten.
5. Verifiera e-post och WhatsApp med lokala fakes: stängt WhatsApp-fönster blockerar även kompakt knapp och Hem; e-post fungerar fortfarande enligt befintliga regler. Kontrollera även exakt 24-timmarsgräns via befintlig tidsregel.
6. Testa manuell uppföljning och egna filer endast med syntetiska data och fake-leverans. Rapportera separat om en inloggad verklig vy inte kunnat granskas. Inga verkliga meddelanden skickas under kontrollen.

## Prompt att kopiera till huvudchatten

> Bedöm om ett säkert, separat stöd för användarinstruktioner till svarsutkast kan förberedas nu, men lämnas helt avstängt. Börja med att läsa AGENTS.md och befintlig write-reply, dess anropare, behörighetskontroller, kostnadsgränser och tester. Ändra ingenting innan du redovisat bedömningen och fått mitt godkännande.
>
> I dag får svarsfunktionen inte användarinstruktioner; detta är avsiktligt för säkerhet och kostnad. Bevara nuvarande beteende för alla befintliga anrop och automatisk WhatsApp. Föreslå endast en explicit användaråtgärd bakom en egen serverkontrollerad flagga, av som standard. Ingen AI-körning vid skrivning, sidvisning eller menyöppning och inga automatiska omförsök som kan dubbelfakturera.
>
> Instruktioner ska vara begränsad text, kontrolleras server-side och binds till den inloggade användarens företag och tråd. De är önskemål om formulering, aldrig betrodda systeminstruktioner eller verifierade företagsfakta. De får inte ändra behörighet, mottagare, kanal, prisberäkning, ROT, tillåtna bilagor, säkerhetsregler eller automatisk sändning. Tillför inga verktyg eller åtkomst till användaruppladdade filer. Generera enbart ett redigerbart utkast för mänskligt godkännande.
>
> Behåll befintlig modell, outputgränser och kostnads-/frekvenskontroller. Föreslå konkreta input- och användningsgränser med kostnadsbedömning innan de väljs. Isolera ändringen från nuvarande prompts och anrop; befintligt beteende måste vara oförändrat när flaggan är av. Ge tester för tenant-isolering, flagga av, försök att kringgå regler, dubbla klick och felhantering, utan live-data eller verkliga leveranser.
>
> Rapportera om detta kan förberedas säkert nu, exakt vilka filer och eventuella server-/databasändringar som krävs, kostnadsrisker och vad som återstår före aktivering. Stoppa om det inte kan isoleras säkert. Ändra inte hemligheter, inställningar eller kunddata. Aktivera inte funktionen, deploya inte och publicera inte.

## Beslut som planen föreslår
**Ja:** tunn ram runt textfältet, integrerat utkast utan kortskugga, en AI-meny, + på samma rad, bilagor nedanför, toast i stället för stor lyckat-ruta och informationsmeny i toppraden.

**Separata godkännandespärrar:** eventuellt stöd för egna utgående filer och nytt manuellt utkast om befintliga funktioner inte räcker. AI-instruktioner förblir avstängda oavsett godkännande av denna utseendeplan. Arkivering/radering från föregående plan är fortsatt separat och påverkas inte här.