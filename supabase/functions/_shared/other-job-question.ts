// OTHER_JOB_QUESTION (parts email and whatsapp, off by default): a customer's question about another job of the same
// conversation is never turned away. The rule replaces the reply prompt's "Ny förfrågan i samma tråd" line (prices and
// items of an earlier job still stay out), and code checks that the reply does not send the customer elsewhere.

export const OTHER_JOB_QUESTION_RULE = `- Ny förfrågan i samma tråd: gäller kundens senaste meddelande ett annat jobb, ge pris och detaljer bara för det nya jobbet och blanda inte in moment eller tillval från tidigare jobb. Det är aldrig ett skäl att avvisa kunden. Frågar kunden om ett tidigare eller annat jobb i konversationen: besvara frågan om svaret finns i konversationen eller FAKTA, annars skriv kort att ni återkommer om just den frågan. Be aldrig kunden höra av sig separat, i en annan tråd eller i ett nytt mejl, och skriv aldrig att frågan inte kan besvaras här eller att den gäller "ett annat jobb".`;

export const OTHER_JOB_PROBLEM = 'Samtalsregel: avvisa inte kundens fråga om ett annat jobb och hänvisa inte kunden till separat kontakt; svara eller skriv att ni återkommer om frågan';

const ELSEWHERE = /(?:separat|i\s+en\s+(?:annan|ny|egen)\s+(?:mejl)?tråd|i\s+ett\s+(?:nytt|eget|separat)\s+(?:mejl|meddelande|ärende))/iu;
// Only what asks the customer to act; "Jag skickar offerten separat" is the company's own doing.
const CONTACT = /(?:hör\s+(?:du\s+|ni\s+)?(?:gärna\s+)?av\s+(?:dig|er)|kontakta\s+oss|mejla\s+oss|skriv\s+till\s+oss|återkom(?!mer)|skicka\s+(?:gärna\s+)?(?:ett|en)\s+(?:nytt|ny|separat|eget|egen))/iu;
const CANNOT_HERE = /inte\s+(?:svara|hjälpa|besvara|ta)[^.!?\n]{0,60}(?:den\s+här|denna|samma)\s+(?:mejl)?(?:tråd(?:en)?|konversation(?:en)?)/iu;
const OTHER_JOB = /(?:är|gäller)\s+ett\s+annat\s+jobb\s+än/iu;

/** The problem when a sentence turns the customer away or sends them to a separate contact; empty otherwise. */
export function otherJobProblems(text: string): string[] {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);
  return sentences.some(s => CANNOT_HERE.test(s) || OTHER_JOB.test(s) || CONTACT.test(s) && ELSEWHERE.test(s)) ? [OTHER_JOB_PROBLEM] : [];
}
