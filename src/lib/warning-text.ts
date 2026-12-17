// What the craftsman reads about a draft's warnings (plan item 27).
//
// The warnings saved on a draft are the reply rules' own texts: they are fed back to the model on the retry and read
// by code (needs_review, the price box, the notice mail), so they are never changed here or in the database. This
// module only turns them into plain Swedish for the person who reads the draft: one line per warning, no rule names
// and no words meant for the model. The question list's notices are left out because the box "Frågor till kunden"
// shows them, and a warning this module does not know is shown exactly as saved.
import { withoutCraftsmanNotices } from '../../supabase/functions/_shared/question-list';

/** Shown once, after the lines, where the draft waits for the person's review. */
export const REVIEW_NOTE = 'Se över utkastet.';
/** The only line when a draft is held for review and nothing more specific is left to say. */
export const GENERIC_WARNING = 'AI:ns utkast behöver ses över innan det skickas.';

type Line = string | ((match: RegExpMatchArray) => string);

// The rule's name is misspelt in the saved texts ("Åtagenderegel"), so both spellings are matched.
const TIME_RULE = '^Åtag(?:ande|ende)regel: ';

/** First match wins. Every pattern is anchored at the start of the saved warning. */
const RULES: readonly (readonly [RegExp, Line])[] = [
  // Times and promises
  [new RegExp(`${TIME_RULE}(?:lova inga tider|firman har inte föreslagit|en nämnd eller föreslagen tid|bekräfta inte kundens|kundens önskade tid)`),
    'Utkastet lovar eller bekräftar en tid som firman inte har gett i konversationen.'],
  [new RegExp(TIME_RULE), 'Se över tider och dagar i utkastet. Kontrollera även andra löften mot konversationen, så att inget felaktigt utlovas.'],
  // Claims about insurance and material
  [/^Faktaregel: påstå inte vad försäkringen täcker/, 'Utkastet säger vad försäkringen täcker. Det har firman inte sagt i konversationen.'],
  [/^Faktaregel: lova inte vem som köper/, 'Utkastet lovar vem som köper eller ordnar material. Det har firman inte sagt i konversationen.'],
  [/^Materialregel: /, 'Utkastet säger att material ingår utan att ange vilken produkt.'],
  // Questions
  [/^Samtalsregel: upprepa inte en fråga/, 'Utkastet ställer en fråga som firman redan har ställt.'],
  [/^Frågelistan: påminn vänligt/, 'Utkastet påpekar att kunden inte har svarat. Påminn i stället vänligt.'],
  [/^Frågelistan: säg inte hur många frågor/, 'Utkastet räknar antalet frågor. Skriv i stället att ni behöver veta lite mer.'],
  [/^Frågelistan: fråga inte igen/, 'Utkastet frågar om något som redan är besvarat eller som kunden inte hunnit svara på.'],
  [/^För många följdfrågor: /, 'Utkastet ställer för många frågor. Behåll bara de viktigaste.'],
  [/^Fråga först: /, 'Utkastet ger ett pris innan frågorna till kunden är besvarade.'],
  // Documents
  [/^Dokumentvalet är inte tillåtet$/, 'Ett dokument som AI:n valde kunde inte bifogas.'],
  [/^Dokumentregel: lova inga dokument/, 'Utkastet säger att ett dokument bifogas, men inget följer med. Bifoga dokumentet eller ta bort meningen.'],
  [/^Dokumentregel: välj dokumentet kunden/, 'Kunden har bett om ett dokument som inte bifogas. Bifoga det innan du skickar.'],
  [/^Dokumentregel: hänvisa inte kunden/, 'Utkastet säger åt kunden att leta i tidigare meddelanden.'],
  // Prices. "Pris saknas: <arbete>" belongs to the price box and is left as saved, so only the model's own rule matches.
  [/^Pris saknas: ge priset från FAKTA nu$/, 'Utkastet saknar priset.'],
  [/^Prisintervall saknas: /, 'Utkastet visar inte hela prisintervallet.'],
  [/^Belopp som inte finns i kalkylen: (.+)$/, m => `Belopp som inte finns i offerten: ${m[1]}.`],
  [/^'Fast pris' används men offerten är en uppskattning$/, 'Utkastet säger fast pris, men offerten är en uppskattning.'],
  [/^Priset är redan skickat och oförändrat: /, 'Priset har redan gått till kunden, så utkastet behöver inte upprepa det.'],
  // Cases: the new job of another case, and amounts that belong to another case's quote
  [/^Ärenderegel: inga belopp för det nya jobbet/, 'Utkastet ger ett pris för det nya jobbet. Fråga först kunden om det ska vara en egen offert.'],
  [/^Ärenderegel: fråga kunden om det nya jobbet/, 'Utkastet frågar inte kunden om det nya jobbet ska ligga i samma offert eller bli ett eget.'],
  [/^Ärenderegel: prissätt eller ändra inte (offert #\d+)/, m => `Utkastet ändrar priset på ${m[1]}, som hör till ett annat ärende.`],
  [/^Belopp som inte finns i det andra ärendets offert: ([^.]+)\./, m => `Ett belopp stämmer inte med det andra ärendets offert: ${m[1]}.`],
  [/^Belopp för ett annat ärende utan offertnumret: ([^.]+)\./, m => `Ett belopp från ett annat ärende nämns utan offertnumret: ${m[1]}. Skriv offertnumret i samma mening.`],
  [/^Samtalsregel: avvisa inte kundens fråga om ett annat jobb/, 'Utkastet avvisar kundens fråga om ett annat jobb. Svara på den eller skriv att ni återkommer.'],
  // Length and visits
  [/^För långt: (\d+) ord före signaturen, max (\d+)$/, m => `Utkastet är för långt: ${m[1]} ord, högst ${m[2]}.`],
  [/^Inget platsbesök för det här jobbet$/, 'Utkastet föreslår platsbesök, men det här jobbet behöver inte det.'],
];

/** One saved warning as the craftsman reads it; a warning without a rule is shown as saved. */
export function warningLine(warning: string): string {
  for (const [test, line] of RULES) {
    const match = warning.match(test);
    if (match) return typeof line === 'function' ? line(match) : line;
  }
  return warning;
}

/**
 * The lines to show above a draft: one per warning, in order, without the question list's notices (the box "Frågor
 * till kunden" shows them) and without repeats. A draft can carry two warnings that say the same thing to a person.
 */
export function warningLines(warnings: readonly string[] | null | undefined): string[] {
  // Saved warnings are read as unknown JSON elsewhere; anything that is not text is left out.
  const saved = (warnings ?? []).filter((w): w is string => typeof w === 'string' && w.trim().length > 0);
  const lines = withoutCraftsmanNotices(saved).map(warningLine);
  return [...new Set(lines)];
}
