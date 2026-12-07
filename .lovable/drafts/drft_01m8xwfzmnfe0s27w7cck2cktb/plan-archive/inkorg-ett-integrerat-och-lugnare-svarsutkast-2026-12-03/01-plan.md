# Inkorg: ett integrerat och lugnare svarsutkast

## Mål och avgränsning
Förfina den nya inkorgens svarsutkast på dator och mobil utifrån de tre bilderna. Behåll befintliga meddelanden, kundöversikt, offerter, kanalval och säkerhetskontroller. Allt arbete sker i denna Draft; ingen publicering, driftsättning eller ändring av kunddata, hemligheter eller databas ingår.

**AI-instruktioner förblir avstängda.** Den här planen gör inte textfältet till instruktioner för AI:n. Egen filuppladdning och manuella uppföljningar genomförs bara om befintlig säker lagring och sändning stöder dem; annars stoppas den delen för ett separat godkännande i huvudprojektet.

## Designriktning — frontend-design
Behåll appens identitet, inte en ny kortdesign:
- **Färger:** befintliga token för vit yta `#FFFFFF`, sidyta `#F7F7F6`, text `#18181B`, sekundär text `#52525B`, tunn avgränsning `#E9E9E8` och varning `#7A4E04`. Värdena är referenser; genomförandet använder appens token.
- **Typografi:** befintliga Instrument Sans för text och Host Grotesk för rubriker. Vänsterställd svarstext, 16 px, tydlig radavstånd och inga nya typsnitt.
- **Layout:** senaste meddelandet följt av en integrerad svarsyta, inte ett upphöjt kort ovanpå ett annat kort. Endast textfältet får tunn grå ram och tydlig fokusmarkering.
- **Princip:** texten är huvudpersonen. En verktygsrad, bilagor bara när de finns och en tydlig sändningsrad.

**Designgranskning:** ett mindre skuggat kort skulle fortfarande lämna samma visuella problem. Därför tas kortets yttre skugga och kort-i-kort-inramning bort helt i konversationsvyn. Övriga appytor och den gamla vyn lämnas oförändrade.

## Stegvis genomförande

### 1. Integrera utkastet och rätta bredden — punkt 1 och 8
- Utkastet ligger i normalt sidflöde direkt under senaste meddelandet, utan uppåtriktad skugga och utan att täcka meddelandet.
- Ge svarstexten en tunn grå ram, diskret hörnradie och synlig fokusmarkering. Texten växer på höjden; undvik en andra intern rullyta.
- Gör AI-symbolen liten, centrerad och med fast storlek, utan utdragen bakgrund. Behåll dess betydelse som AI-verktyg, inte en ny logotyp.
- Byt de tre synliga valen mot en meny **AI-förslaget** med **AI-förslaget**, **Kortare** och **Mer formell**. Behåll befintlig variantfunktion och markerat val. Menyns öppnande ska inte starta AI.
- Placera **+** för Bifoga på samma verktygsrad. När bilagor finns visas nästa rad: **Bifogat:** följt av klickbara dokument med möjlighet att ta bort dem. Visa ingen tom bilagerad.
- Långa filnamn får en begränsad bredd och tillgängligt fullständigt namn. Verktyg och kanalval får radbrytas utan horisontell scroll; lös orsaken, inte genom att klippa innehållet.

### 2. Stabil fäst rubrik och information — punkt 7 och 9
- Behåll full rubrik med ärende och kanal tills hela dess informationsdel passerat den fästa radens nederkant. Kompakt läge ska inte starta efter en godtycklig liten scrollning.
- Behåll platsen för det fulla rubrikområdet när den kompakta raden visas, så att meddelandena inte hoppar. Använd separata trösklar för in- och utgång för att undvika flimmer.
- Lägg en nedåtpil med menyn **Information** i toppraden på både dator och mobil: **Kund och jobb**, **Förberett för dig** och **Visa all information**.
- De två första valen visar respektive befintlig information i en gemensam sidopanel på dator och panel på mobil; det tredje öppnar befintlig fullständig kund-/jobbpanel. Skapa inte parallella versioner av informationen.
- Behåll **Offert** och befintliga åtgärder i toppraden. Öppnande av information ska inte ändra lässtatus, urval, utkast eller offert.
- Bevara tidigare beslut: 20 senaste meddelanden på dator, 10 på mobil, öppna vid botten och visa kompakt utkastslist först när utkastet är en bra bit utanför synfältet.

### 3. Ren sändningsrad och tydlig spärr — punkt 6, 10 och 11
- Behåll befintlig bekräftelse före sändning, men ta bort pappersflygplanet från både öppet och kompakt utkast. Behåll knappens text och sändningsförlopp.
- Placera **Utanför 24-timmarsfönstret** i en egen tydlig rad intill kanalvalen, inte under eller delvis bakom dem.
- När WhatsApp är valt och fönstret är stängt ska Godkänn/Skicka vara gråmarkerad och omöjlig att aktivera med mus, tangentbord eller kompakt utkastslist. E-post förblir möjlig om dess vanliga villkor är uppfyllda. Ingen förändring av serverns WhatsApp-regler.
- Byt **Ändra offerten** mot bilagan **Offert #…**, utan penna, endast när just offerten faktiskt är bifogad. Klick öppnar befintlig offertvy. En existerande men ej bifogad offert nås bara genom toppradens **Offert**.
- Använd den befintliga toasten för bekräftad sändning i stället för den stora rutan **Svar skickat / Svaret har skickats via e-post**. Visa varaktig leveransstatus i meddelandehistoriken. Fel och pågående sändning får inte döljas eller felaktigt visas som lyckade.

### 4. Manuellt uppföljningsmeddelande — punkt 5
- Efter lyckad sändning ska en tom svarsruta vara tillgänglig direkt, utan att invänta kunden och utan automatisk AI-körning.
- Börja utan bilagor; kopiera inte föregående svar eller offert automatiskt. Behåll valt kanalval om det fortfarande är tillåtet.
- Spara det nya meddelandet som ett separat manuellt utkast och använd samma godkännande och leveransväg. Tidigare skickad text och leveranshistorik måste förbli oförändrade.
- Vid sändningsfel behåll skriven text och bilagor. Byt till tom ruta först efter bekräftad lyckad sändning.
- **Kontroll före implementation:** klarlägg hur ett nytt manuellt utkast skapas efter att föregående skickats. Om det saknas ett godkänt stöd i befintliga funktioner behövs separat godkännande för den delen, inte en frontend-lösning som skriver över det skickade utkastet.

### 5. Egna filer genom Bifoga — punkt 4
- Lägg **Ladda upp fil…** under **+**, tillsammans med redan tillåtna offert-/dokumentval.
- Användaren väljer filen; visa uppladdning, fel, öppna och ta bort. Blockera sändning tills valda filer är färdiguppladdade och giltiga.
- Bevara företagets isolering, privat lagring och befintliga gränser för filtyp/storlek. Återanvänd befintliga tillåtna typer och gränser; utvidga dem inte i denna plan.
- Håll användarvalda bilagor separata från AI:ns dokumentval. AI får inte läsa, välja eller skicka dessa filer automatiskt och får inga nya bilagerättigheter.
- **Godkännandespärr:** nuvarande Bifoga är dokument-/offertval, inte ett verifierat stöd för egna utgående filer. Granska befintlig uppladdning och varje berörd kanal innan denna del byggs. Om leverans eller lagring behöver förändras ska huvudprojektet få ett avgränsat förslag först; skapa inte ett falskt fungerande uppladdningsval.

### 6. AI-instruktioner förblir utanför arbetet — punkt 2 och 3
Ingen aktivering eller ändring av AI-promptar ingår. Nästa avsnitt innehåller en kopierbar prompt till huvudchatten för att bedöma ett eventuellt separat, avstängt stöd inför framtiden.