// Draft warnings in plain Swedish (plan item 27, src/lib/warning-text.ts): the saved texts stay as the reply rules
// wrote them (the model's retry feedback, needs_review and the price box read them), and the person who reads the
// draft never sees a rule name or a word meant for the model. prompts and write-reply import Deno-only modules, so
// the rule texts they push are read as text here, to be sure every one of them has a line of its own.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GENERIC_WARNING, REVIEW_NOTE, warningLine, warningLines } from '../lib/warning-text';
import {
  whatsappClaimProblems, whatsappCommitmentProblems, whatsappContentProblems,
} from '../../supabase/functions/_shared/whatsapp-reply-policy';
import {
  CASE_CHOICE_ASK_MISSING, CASE_CHOICE_ASK_PROBLEM, CASE_CHOICE_WAIT, CASE_READ_WARNING,
} from '../../supabase/functions/_shared/case-reply';
import {
  craftsmanNotices, countedQuestionsProblems, reminderProblems,
} from '../../supabase/functions/_shared/question-list';
import { QUESTIONS_FIRST_PROBLEM } from '../../supabase/functions/_shared/questions-first';
import { PRICE_GAP_PREFIX } from '../../supabase/functions/_shared/price-gap';
import { PRICE_CHOICE_PREFIX } from '../../supabase/functions/_shared/quote-merge';

const read = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8').replace(/\r\n/g, '\n');
/** Every rule text pushed onto the reply's problems; a push may hold a choice between texts. Rule texts start with a
 * capital letter, which leaves short quoted words and code between two strings out. */
const pushed = (source: string) => [...source.matchAll(/\b(?:problems|p)\.push\(((?:[^()]|\([^()]*\))*)\)/g)]
  .flatMap(m => [...m[1]!.matchAll(/'([A-ZÅÄÖ][^'\n]{19,})'/g)].map(x => x[1]!));
/** The texts the time rule's grounding() returns, which are pushed as they are. */
const groundingTexts = (source: string) => {
  const start = source.indexOf('function grounding(');
  const body = start < 0 ? '' : source.slice(start, source.indexOf('\n}\n', start));
  return [...body.matchAll(/'([A-ZÅÄÖ][^'\n]{19,})'/g)].map(m => m[1]!);
};

const history = [{ from: 'kund', text: 'Jag vill ha en offert på spotlights och 23 uttag.' }];
// The rule's name is misspelt in the saved texts; drafts saved before a correction keep that spelling.
const TIME_MENTIONED = 'Åtagenderegel: ange underlaget för varje tid, datum eller åtagande i commitments';
const TIME_PROMISED = 'Åtagenderegel: lova inga tider, bokningar eller åtaganden som firman inte redan har skrivit i samtalet';
const ONLY_FOR_THE_MODEL = /regel:|commitments|FAKTA|PRISINTERVALL|ANDRA ÄRENDEN|Frågelistan/;

describe('draft warnings in plain Swedish', () => {
  it('gives every rule text the reply checks push a line without a rule name', () => {
    const sources = ['supabase/functions/write-reply/index.ts', 'supabase/functions/_shared/whatsapp-reply-policy.ts'];
    const texts = [...new Set(sources.flatMap(p => [...pushed(read(p)), ...groundingTexts(read(p))]))];
    expect(texts.length).toBeGreaterThanOrEqual(20);
    for (const raw of texts) {
      const line = warningLine(raw);
      expect(line, raw).not.toBe(raw);
      expect(line, raw).not.toMatch(ONLY_FOR_THE_MODEL);
      expect(line, raw).toMatch(/\.$/);
      expect(line, raw).not.toContain('–');
    }
  });

  it('tells the person what is wrong with the draft', () => {
    expect(warningLine(TIME_MENTIONED)).toBe('Se över tider och dagar i utkastet. Kontrollera även andra löften mot konversationen, så att inget felaktigt utlovas.');
    expect(warningLine(TIME_MENTIONED.replace('Åtagenderegel', 'Åtaganderegel'))).toBe(warningLine(TIME_MENTIONED));
    expect(warningLine(TIME_PROMISED)).toBe('Utkastet lovar eller bekräftar en tid som firman inte har gett i konversationen.');
    expect(warningLine('Dokumentvalet är inte tillåtet')).toBe('Ett dokument som AI:n valde kunde inte bifogas.');
    expect(warningLine('Dokumentregel: lova inga dokument som inte väljs för utskick'))
      .toBe('Utkastet säger att ett dokument bifogas, men inget följer med. Bifoga dokumentet eller ta bort meningen.');
    expect(warningLine('Inget platsbesök för det här jobbet')).toBe('Utkastet föreslår platsbesök, men det här jobbet behöver inte det.');
    expect(warningLine('Pris saknas: ge priset från FAKTA nu')).toBe('Utkastet saknar priset.');
    expect(warningLine('Prisintervall saknas: använd båda ändpunkterna från PRISINTERVALL')).toBe('Utkastet visar inte hela prisintervallet.');
    expect(warningLine(QUESTIONS_FIRST_PROBLEM)).toBe('Utkastet ger ett pris innan frågorna till kunden är besvarade.');
    expect(warningLine(CASE_CHOICE_ASK_PROBLEM)).toBe('Utkastet ger ett pris för det nya jobbet. Fråga först kunden om det ska vara en egen offert.');
    expect(warningLine(CASE_CHOICE_ASK_MISSING)).toBe('Utkastet frågar inte kunden om det nya jobbet ska ligga i samma offert eller bli ett eget.');
    expect(warningLine("'Fast pris' används men offerten är en uppskattning")).toBe('Utkastet säger fast pris, men offerten är en uppskattning.');
  });

  it('keeps what the rule found: amounts, quote numbers and lengths', () => {
    expect(warningLine('Belopp som inte finns i kalkylen: 6000, 7000 kr')).toBe('Belopp som inte finns i offerten: 6000, 7000 kr.');
    expect(warningLine('Belopp som inte finns i det andra ärendets offert: 30000 kr (offert #1004). Nämn bara offertens total ur ANDRA ÄRENDEN'))
      .toBe('Ett belopp stämmer inte med det andra ärendets offert: 30000 kr (offert #1004).');
    expect(warningLine('Belopp för ett annat ärende utan offertnumret: 7000 kr (offert #1004), 500 kr (offert #1005). Nämn beloppet bara i samma mening som offertnumret'))
      .toBe('Ett belopp från ett annat ärende nämns utan offertnumret: 7000 kr (offert #1004), 500 kr (offert #1005). Skriv offertnumret i samma mening.');
    expect(warningLine('Ärenderegel: prissätt eller ändra inte offert #1004 i det här svaret'))
      .toBe('Utkastet ändrar priset på offert #1004, som hör till ett annat ärende.');
    expect(warningLine('För långt: 85 ord före signaturen, max 80')).toBe('Utkastet är för långt: 85 ord, högst 80.');
  });

  it('reads the texts the shared rules return, not only copies of them', () => {
    expect(warningLines(whatsappCommitmentProblems('Vi kan komma på tisdag.', history, [])))
      .toEqual(['Se över tider och dagar i utkastet. Kontrollera även andra löften mot konversationen, så att inget felaktigt utlovas.']);
    expect(warningLines(whatsappContentProblems('Gäller det byte av alla 23 uttag?', [
      ...history, { from: 'ai', text: 'Gäller det byte av alla 23 uttag?' },
    ], null))).toEqual(['Utkastet ställer en fråga som firman redan har ställt.']);
    expect(warningLines(whatsappContentProblems('I priset ingår arbete, material och framkörning.', history, null)))
      .toEqual(['Utkastet säger att material ingår utan att ange vilken produkt.']);
    expect(warningLines(whatsappClaimProblems('Försäkringen täcker 10 000 kr.', history)))
      .toEqual(['Utkastet säger vad försäkringen täcker. Det har firman inte sagt i konversationen.']);
    expect(warningLines(countedQuestionsProblems('Jag har två frågor.')))
      .toEqual(['Utkastet räknar antalet frågor. Skriv i stället att ni behöver veta lite mer.']);
    expect(warningLines(reminderProblems('Du har inte svarat på min fråga än.')))
      .toEqual(['Utkastet påpekar att kunden inte har svarat. Påminn i stället vänligt.']);
  });

  it('shows a warning it does not know exactly as saved', () => {
    const known = [
      'AI kunde inte svara just nu',
      PRICE_GAP_PREFIX + 'byta elcentral',
      PRICE_CHOICE_PREFIX + 'byta elcentral',
      CASE_CHOICE_WAIT, CASE_READ_WARNING,
      'Underlag saknas: byta elcentral är inte prissatt eftersom kunden inte har bett om det. Kontrollera innan svaret skickas.',
    ];
    expect(warningLines(known)).toEqual(known);
    expect(warningLines(undefined)).toEqual([]);
    expect(warningLines([])).toEqual([]);
    // Saved warnings are read as JSON, so a value that is not text is left out.
    expect(warningLines([5, '', ...known] as unknown as string[])).toEqual(known);
  });

  it('leaves the question list notices to the box "Frågor till kunden"', () => {
    const list = { items: [{ text: 'Hur många uttag?', status: 'obesvarad', asked: 2, evidence: null }] } as unknown as Parameters<typeof craftsmanNotices>[0];
    const notices = craftsmanNotices(list);
    expect(notices).toHaveLength(1);
    expect(warningLines([...notices, TIME_MENTIONED])).toEqual([warningLine(TIME_MENTIONED)]);
  });

  it('says the same thing once when two saved warnings mean the same to a person', () => {
    const other = 'Åtagenderegel: firman har inte föreslagit den tiden; säg att du stämmer av och återkommer';
    expect(warningLines([TIME_PROMISED, other, TIME_PROMISED])).toEqual([warningLine(TIME_PROMISED)]);
  });

  it('has the closing note and the line for a held draft without a specific warning', () => {
    expect(REVIEW_NOTE).toBe('Se över utkastet.');
    expect(GENERIC_WARNING).toBe('AI:ns utkast behöver ses över innan det skickas.');
  });
});
