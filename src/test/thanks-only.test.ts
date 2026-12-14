// THANKS_NO_REPLY: the pure code guard (supabase/functions/_shared/thanks-only.ts). Two layers must agree before a
// message counts as a mere thanks: the model's answer, bound to the customer's own words, and thanksOnly below. A
// missed question costs more than an unneeded draft, so every case here that carries a question, a change, a number,
// a time or a request must stay a normal message. Synthetic data only.
import { describe, expect, it } from 'vitest';
import * as thanksModule from '../../supabase/functions/_shared/thanks-only';
import {
  REPLY_NEEDED_FIELD, REPLY_NEEDED_RULE, companyAsked, replyNeededAnswer, thanksAgreed, thanksOnly, withReplyNeeded, withReplyNeededIf,
} from '../../supabase/functions/_shared/thanks-only';
import { FEATURE_FLAGS } from '../../supabase/functions/_shared/feature-flag';
import { HOLD_REFUSED } from '@/lib/person-draft';
import { PERSON_DRAFT_TEXT } from '@/components/estim/person-draft-box';

type Msg = { id: string; from: string; text: string };
// The company's message before asks nothing.
const COMPANY = 'Hej Anna! Här kommer offerten för badrummet.';
const thread = (text: string, before: string | null = COMPANY): Msg[] => [
  { id: 'm1', from: 'kund', text: 'Hej! Vi behöver hjälp med badrummet.' },
  ...(before === null ? [] : [{ id: 'm2', from: 'ai' as const, text: before }]),
  { id: 'm3', from: 'kund', text },
];
const isThanks = (text: string, name: string | null = 'Anna Lind') => thanksOnly(thread(text), name);

// The eight from the brief, then variations: capital letters, extra punctuation, emoji, a greeting, a sign-off with a
// name, a signature block, quoted history.
const THANKS: [string, string][] = [
  ['Tack!', 'Tack!'],
  ['Tack så mycket!', 'Tack så mycket!'],
  ['Tusen tack 🙏', 'Tusen tack 🙏'],
  ['Stort tack för snabbt svar! Mvh Anna', 'Stort tack för snabbt svar! Mvh Anna'],
  ['Toppen, tack!', 'Toppen, tack!'],
  ['Okej, låter bra', 'Okej, låter bra'],
  ['Perfekt 👍', 'Perfekt 👍'],
  ['Tack, då väntar vi på offerten', 'Tack, då väntar vi på offerten'],
  ['capital letters', 'TACK!'],
  ['capital letters, several words', 'Tack Så Mycket!'],
  ['extra punctuation', 'Tack!!!'],
  ['extra punctuation, dots', 'Tack...'],
  ['brackets', '(Tack!)'],
  ['quotes around the word', '"Tack!"'],
  ['no exclamation mark', 'tack'],
  ['emoji after', 'Tack! 😊'],
  ['emoji before', '👌 Tack!'],
  ['emoticon', 'Tack ;)'],
  ['several emoji', 'Tack 🙏🙏'],
  ['greeting', 'Hej! Tack för hjälpen!'],
  ['greeting with the customer\'s name', 'Hej Anna, tack för senast.'],
  ['thanks for the quote', 'Tack för offerten!'],
  ['thanks for the answer', 'Tack för svaret.'],
  ['thanks for the help', 'Tack för hjälpen!'],
  ['thanks for the quick answer', 'Tack för ert snabba svar!'],
  ['sign-off with a name', 'Tack!\nMvh Anna'],
  ['sign-off, several lines', 'Tack!\nMed vänliga hälsningar,\nAnna Andersson'],
  ['sign-off with a comma and the name', 'Tack! Vänliga hälsningar, Anna Lind'],
  ['signature block: name, title, company', 'Tack!\nBästa hälsningar\nAnna Andersson\nEkonomiavdelningen\nFöretaget AB'],
  ['signature with an e-mail address', 'Tack!\nMed vänlig hälsning\nAnna Andersson\nFöretaget och Bygg AB\nanna@foretag.se'],
  ['the mail program\'s line under the signature', 'Tack!\nSkickat från min iPhone\n\nAnna Andersson'],
  ['a name after a slash', 'Tack! 🙏\n/Anna'],
  ['a kind closing', 'Tack för allt!\nKram\nAnna'],
  ['quoted history with a question is not the customer\'s words', 'Tack!\n\n> Kan ni komma på tisdag?\n> Anna Andersson\n\n> Den 10 dec. 2026 kl 13:39 skrev estim <hej@estim.se>:'],
  ['plain confirmation', 'Okej!'],
  ['plain confirmation, another word', 'Perfekt!'],
  ['confirmation', 'Utmärkt, tack.'],
  ['confirmation with thanks', 'Tack, det låter bra.'],
  ['appreciation', 'Uppskattat, tack!'],
  ['confirmation, several words', 'Självklart, tack!'],
  ['a wish to wait for the quote', 'Tack, vi väntar på offerten.'],
];

// Each must stay a normal message: a question, a change, a new job, a number, a "men", a time or a day, a request,
// quoted words with a question, an earlier question from the company, nothing from the company before, too many words,
// digits or an errand after the sign-off.
const NORMAL: [string, string | (() => boolean)][] = [
  ['thanks and a question', 'Tack! När kan ni komma?'],
  ['a change', 'Tack, men kan ni ändra till tre uttag i stället?'],
  ['a change without a question mark', 'Tack, men kan ni ändra till tre uttag i stället.'],
  ['a new job', 'Tack! Jag har också en ny förfrågan: badrummet behöver nya eluttag.'],
  ['a new job as a side question', 'Tack! Kan ni också kolla på badrummet?'],
  ['an amount', 'Tack för offerten! Den blir dock 25 000 kr, stämmer det?'],
  ['a number', 'Tack, 2 st räcker.'],
  ['a number written out', 'Tack för offerten, vi tar tre stycken.'],
  ['a men', 'Tack, men...'],
  ['a time and a day', 'Tack, vi ses kl 14 på tisdag'],
  ['a day', 'Tack, vi ses på tisdag.'],
  ['a time after the sign-off', 'Tack!\nMvh Anna\nVi ses kl 14 på tisdag'],
  ['digits after the sign-off (a phone number)', 'Tack!\nMvh Anna\nTel 070-123 45 67'],
  ['a sentence after the sign-off', 'Tack!\nMvh Anna\nVi ses på tisdag'],
  ['a request after the sign-off', 'Tack!\nMvh Anna\nSkicka offerten till mig'],
  ['an offer after the sign-off', 'Tack!\nMvh Anna\nNi får ringa mig'],
  ['a request', 'Tack, när kommer ni?'],
  ['kan ni', 'Tack! Kan ni skicka offerten igen?'],
  ['a request without a question mark', 'Tack! Skicka offerten igen.'],
  ['vill', 'Tack, jag vill ha offerten i PDF.'],
  ['behöver', 'Tack! Jag behöver offerten i PDF.'],
  ['behöver and också', 'Tack! Vi behöver också el i garaget.'],
  ['a booking', 'Tack! Boka gärna tisdag.'],
  ['lägga till', 'Tack! Vill ni lägga till en dimmer?'],
  ['a verb-first question', 'Tack! Är det okej att jag betalar senare?'],
  ['quoted words with a question that are not a quote block', 'Tack! (Kan ni bekräfta tisdag?)'],
  ['"Offert tack" means please', 'Tack! Offert tack.'],
  ['"Svar tack" means please', 'Tack! Svar tack.'],
  ['something about the price', 'Tack! Vad kostar det att lägga till en dimmer?'],
  ['a question about time', 'Tack! Hur lång tid tar det?'],
  ['a wonder', 'Tack! Jag undrar om ni också kan montera den.'],
  ['taking the quote', 'Tack för offerten, vi tar den.'],
  ['hearing from them', 'Tack, vi hör av oss.'],
  ['paying later', 'Tack, det går bra att ni hör av er nästa vecka.'],
  ['nothing at all', '   '],
  ['only emoji', '🙏'],
  ['only a greeting', 'Hej!'],
  ['the company asked something before', () => thanksOnly(thread('Tack!', 'Passar det att vi kommer på tisdag?'), 'Anna Lind')],
  ['the company asked without a question mark', () => thanksOnly(thread('Tack!', 'Skicka gärna modellnamnet på dimmern.'), 'Anna Lind')],
  ['no company message before', () => thanksOnly(thread('Tack!', null), 'Anna Lind')],
  ['the company wrote last', () => thanksOnly([...thread('Tack!'), { id: 'm4', from: 'vv', text: 'Vad kul!' }], 'Anna Lind')],
  ['more than 30 words of thanks', Array(16).fill('Tack för svaret.').join(' ')],
  ['a name that is not the customer\'s, lower case', 'Tack!\nMvh eva'],
  ['a lower-case title in the signature', 'Tack!\nMvh Anna\ngrundare och vd'],
];

describe('thanksOnly: the code guard', () => {
  it.each(THANKS)('recognises %s: %j', (_label, text) => {
    expect(isThanks(text)).toBe(true);
  });

  it.each(NORMAL)('keeps %s as a normal message', (label, text) => {
    expect(typeof text === 'function' ? text() : isThanks(text)).toBe(false);
  });

  it('has at least 25 of each kind', () => {
    expect(THANKS.length).toBeGreaterThanOrEqual(25);
    expect(NORMAL.length).toBeGreaterThanOrEqual(25);
  });

  it('reads the company\'s message from a person or the AI alike', () => {
    const ai = thread('Tack!');
    expect(thanksOnly(ai, 'Anna Lind')).toBe(true);
    expect(thanksOnly(ai.map((m) => (m.id === 'm2' ? { ...m, from: 'vv' } : m)), 'Anna Lind')).toBe(true);
  });

  it('counts a customer\'s own name as no words, and a job named by someone else as words', () => {
    expect(thanksOnly([{ id: 'a', from: 'vv', text: COMPANY }, { id: 'b', from: 'kund', text: 'Tack!\nAnna Lind' }], 'Anna Lind')).toBe(true);
    expect(thanksOnly([{ id: 'a', from: 'vv', text: COMPANY }, { id: 'b', from: 'kund', text: 'Tack!\nAnna Lind' }], null)).toBe(false);
  });

  it('finds a question or a request in the company\'s message, but not its invitation to ask', () => {
    expect(companyAsked('Passar det att vi kommer på tisdag?')).toBe(true);
    expect(companyAsked('Skicka gärna modellnamnet på dimmern.')).toBe(true);
    expect(companyAsked('Har du några frågor?')).toBe(false);
    expect(companyAsked('Hör gärna av dig om något är oklart.')).toBe(false);
    expect(companyAsked('Här kommer offerten.')).toBe(false);
  });
});

describe('the tool and the flag', () => {
  // Shaped like INTERPRET_TOOL (_shared/prompts.ts imports Deno-only code, so the real one is not imported here).
  const INTERPRET_TOOL = { name: 'save_interpretation', description: 'x', input_schema: { type: 'object', properties: { summary: { type: 'string' }, items: { type: 'array' } }, required: ['summary'] } as Record<string, unknown> };

  it('adds the field to a copy of the tool and leaves the original as it is', () => {
    const before = JSON.stringify(INTERPRET_TOOL);
    const tool = withReplyNeeded(INTERPRET_TOOL);
    const schema = tool.input_schema as { properties: Record<string, unknown>; required: string[] };
    expect(schema.properties[REPLY_NEEDED_FIELD]).toMatchObject({ type: 'object', required: ['needed', 'reason', 'evidence'] });
    expect(schema.required).toEqual(['summary', REPLY_NEEDED_FIELD]);
    expect(JSON.stringify(INTERPRET_TOOL)).toBe(before);
    expect(Object.keys(schema.properties)).toEqual(['summary', 'items', REPLY_NEEDED_FIELD]);
  });

  it('is the very same tool object when the flag is off, so the model is sent exactly today\'s tool', () => {
    expect(withReplyNeededIf(false, INTERPRET_TOOL)).toBe(INTERPRET_TOOL);
    expect(withReplyNeededIf(true, INTERPRET_TOOL)).not.toBe(INTERPRET_TOOL);
  });

  it('is a test-mode flag for email and WhatsApp, in the Inbox group', () => {
    for (const name of ['PERSON_DRAFT_KEEP', 'THANKS_NO_REPLY'] as const) {
      expect(FEATURE_FLAGS[name]).toMatchObject({ group: 'Inkorgen', added: '2026-12-14', parts: ['email', 'whatsapp'] });
    }
    expect(REPLY_NEEDED_RULE).toContain('reply_needed');
    expect(REPLY_NEEDED_RULE).toContain('Är du osäker: needed: true');
  });
});

describe('replyNeededAnswer: the model\'s answer, bound to the customer\'s words', () => {
  // The customer wrote last; the message before it is the AI's.
  const messages = [{ id: 'a1', from: 'ai', text: 'Vad kul!' }, { id: 'k1', from: 'kund', text: 'Tack!' }];
  const answer = (needed: boolean, reason: string | null, evidence: string) => ({ [REPLY_NEEDED_FIELD]: { needed, reason, evidence } });

  it('is stored for exactly the latest customer message when its evidence is written there', () => {
    expect(replyNeededAnswer(answer(false, 'tack', 'Tack!'), messages)).toEqual({ needed: false, reason: 'tack', evidence: 'Tack!', message_id: 'k1' });
    expect(replyNeededAnswer(answer(false, 'tack', 'tack!'), messages)).toMatchObject({ needed: false, message_id: 'k1' });
    expect(replyNeededAnswer(answer(true, null, 'När kommer ni?'), messages)).toMatchObject({ needed: true, reason: null, message_id: 'k1' });
  });

  it('is unsure (null) when the evidence is not in the message, or the answer is malformed', () => {
    for (const raw of [null, {}, { other: 1 }, answer(false, 'tack', 'Tack, vad kul!'), answer(false, 'tack', ''), answer(false, 'annat', 'Tack!'),
      answer(false, null, 'Tack!'), { [REPLY_NEEDED_FIELD]: { needed: 'no', reason: 'tack', evidence: 'Tack!' } }, answer(false, 'tack', 'x'.repeat(301))]) {
      expect(replyNeededAnswer(raw, messages)).toBeNull();
    }
  });

  it('is unsure when the latest message is not the customer\'s or has no id', () => {
    expect(replyNeededAnswer(answer(false, 'tack', 'Vad kul!'), [...messages, { id: 'x', from: 'vv', text: 'Vad kul!' }])).toBeNull();
    expect(replyNeededAnswer(answer(false, 'tack', 'Tack!'), [{ from: 'kund', text: 'Tack!' }])).toBeNull();
    // An earlier customer message is not the one judged.
    expect(replyNeededAnswer(answer(false, 'tack', 'Tack!'), [{ id: 'k0', from: 'kund', text: 'Tack!' }, ...messages])).toMatchObject({ message_id: 'k1' });
  });
});

describe('thanksAgreed: both layers must say so', () => {
  const messages = thread('Tack!');
  const stored = { [REPLY_NEEDED_FIELD]: { needed: false, reason: 'tack', evidence: 'Tack!', message_id: 'm3' } };

  it('is true only when the stored answer is for the latest customer message and the code guard agrees', () => {
    expect(thanksAgreed(stored, messages, 'Anna Lind')).toBe(true);
    expect(thanksAgreed(stored, thread('Tack! När kan ni komma?'), 'Anna Lind')).toBe(false);
    expect(thanksAgreed({ [REPLY_NEEDED_FIELD]: { ...stored[REPLY_NEEDED_FIELD], message_id: 'm1' } }, messages, 'Anna Lind')).toBe(false);
    expect(thanksAgreed({ [REPLY_NEEDED_FIELD]: { ...stored[REPLY_NEEDED_FIELD], needed: true } }, messages, 'Anna Lind')).toBe(false);
    expect(thanksAgreed({ [REPLY_NEEDED_FIELD]: { ...stored[REPLY_NEEDED_FIELD], reason: null } }, messages, 'Anna Lind')).toBe(false);
  });

  it('is unsure without a stored answer', () => {
    for (const interpretation of [null, undefined, {}, 'x', { other: 1 }]) expect(thanksAgreed(interpretation, messages, 'Anna Lind')).toBe(false);
  });
});

describe('what the craftsman sees', () => {
  it('nothing about the thanks: the module exports no warning text', () => {
    expect('THANKS_WARNING' in thanksModule).toBe(false);
    expect(Object.values(thanksModule).filter((v) => typeof v === 'string').join('\n')).not.toMatch(/[Tt]ackade/);
  });

  it('the box\'s Swedish lines, the store\'s toast and the flags\' labels have no en dash and no "kanske"', () => {
    const shown = [...Object.values(PERSON_DRAFT_TEXT), HOLD_REFUSED, FEATURE_FLAGS.PERSON_DRAFT_KEEP.label, FEATURE_FLAGS.THANKS_NO_REPLY.label];
    expect(shown.length).toBeGreaterThan(10);
    for (const text of shown) {
      expect(text, text).not.toContain('\u2013');
      expect(text, text).not.toMatch(/kanske/i);
      expect(text.trim().length, text).toBeGreaterThan(0);
    }
    expect(PERSON_DRAFT_TEXT.suggestion).toBe('Nytt meddelande från kunden. AI har ett nytt förslag.');
    expect(PERSON_DRAFT_TEXT.show).toBe('Visa förslaget');
    expect(PERSON_DRAFT_TEXT.useAi).toBe('Använd AI:s text');
    expect(PERSON_DRAFT_TEXT.keepMine).toBe('Behåll min text');
  });
});
