import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { whatsappReplyFocus, whatsappPriceRelevant, whatsappContentProblems, whatsappCommitmentProblems, whatsappNeedsReview, reliableFirstName, whatsappClaimProblems, whatsappJobChanged, requestSentences, classifySentence, firmRequests } from '../../supabase/functions/_shared/whatsapp-reply-policy';

const history = [
  { from: 'kund', text: 'Jag vill ha en offert på spotlights och 23 uttag.' },
  { from: 'ai', text: 'Gäller det byte av alla 23 uttag? I priset ingår arbete, material och framkörning.' },
  { from: 'kund', text: 'har ni försäkring' },
];
describe('WhatsApp latest-turn reply rules', () => {
  it('makes only the latest insurance question authoritative, retaining history as background', () => {
    expect(whatsappReplyFocus(history).latest).toBe('har ni försäkring');
    expect(whatsappReplyFocus(history).previousQuestions).toEqual(['Gäller det byte av alla 23 uttag?']);
    expect(whatsappPriceRelevant('har ni försäkring')).toBe(false);
    expect(whatsappPriceRelevant('har ni försäkring?')).toBe(false);
    expect(whatsappPriceRelevant('Vad kostar det att montera ett uttag?')).toBe(true);
  });
  it('rejects repeating a pending 23-outlet question verbatim or rephrased', () => {
    expect(whatsappContentProblems('Gäller det byte av alla 23 uttag?', history, null)).toHaveLength(1);
    expect(whatsappContentProblems('Ska vi byta alla 23 uttag?', history, null)).toHaveLength(1);
    expect(whatsappContentProblems('Här är vårt försäkringsbevis.', history, null)).toEqual([]);
  });
  it('rejects generic material inclusion in the price sentence, even if it occurred in history', () => {
    for (const text of ['I priset ingår arbete, material och framkörning.', 'Materialet ingår i priset.', 'Priset inkluderar material.']) {
      expect(whatsappContentProblems(text, history, null)).toHaveLength(1);
    }
    expect(whatsappContentProblems('Priset bygger på standardmaterial från firmans prislista och dyrare produkter tillkommer.', history, null)).toEqual([]);
    expect(whatsappContentProblems('Ca 1 200 kr inkl. moms, baserat på standardmaterial från firmans prislista. Dyrare produkter tillkommer.', history, null)).toEqual([]);
  });
  it('allows inclusion only with an exact product reference found in a customer message', () => {
    const reference = 'https://butik.example/produkt/uttag-42';
    const text = 'Materialet ingår för produkten du länkade.';
    expect(whatsappContentProblems(text, history, reference)).toHaveLength(1);
    expect(whatsappContentProblems(text, [...history, { from: 'kund', text: reference }], reference)).toEqual([]);
    expect(whatsappContentProblems(text, [...history, { from: 'ai', text: reference }], reference)).toHaveLength(1);
    expect(whatsappContentProblems(text, [...history, { from: 'kund', text: 'standardmaterial' }], 'standardmaterial')).toHaveLength(1);
  });
});
// Demo safety (2026-12-01): commitments, names, review and the WhatsApp prompt.

const talk = [
  { from: 'kund', text: 'Hej, kan ni byta fyra uttag i köket? Passar det på tisdag förmiddag?' },
  { from: 'vv', text: 'Vi kan komma onsdag 10 december kl 8 om det passar dig.' },
  { from: 'kund', text: 'Ja, onsdag kl 8 passar bra.' },
  { from: 'vv', text: 'Toppen, då är det bokat onsdag 10 december kl 8.' },
  { from: 'kund', text: 'Ska jag flytta något innan ni kommer?' },
];
describe('WhatsApp commitments: grounded in the conversation, never invented', () => {
  it('accepts a confirmation the firm already sent, quoted from the conversation', () => {
    expect(whatsappCommitmentProblems('Töm gärna bänken närmast uttagen innan vi kommer onsdag kl 8.', talk,
      [{ quote: 'onsdag kl 8', kind: 'bekraftat', evidence: 'då är det bokat onsdag 10 december kl 8' }])).toEqual([]);
  });
  it('accepts the customer\'s own wish restated as a wish, but not confirmed as a booking', () => {
    const history = talk.slice(0, 1);
    expect(whatsappCommitmentProblems('Jag kollar om tisdag förmiddag fungerar och återkommer.', history,
      [{ quote: 'tisdag förmiddag', kind: 'kundens_onskemal', evidence: 'Passar det på tisdag förmiddag' }])).toEqual([]);
    expect(whatsappCommitmentProblems('Det är bokat på tisdag förmiddag.', history,
      [{ quote: 'Det är bokat på tisdag förmiddag', kind: 'kundens_onskemal', evidence: 'Passar det på tisdag förmiddag' }])).not.toEqual([]);
  });
  it('flags an invented time, start date or availability, declared or not', () => {
    const history = talk.slice(0, 1);
    expect(whatsappCommitmentProblems('Vi kan börja nästa vecka.', history, [])).toEqual(['Åtagenderegel: ange underlaget för varje tid, datum eller åtagande i commitments']);
    expect(whatsappCommitmentProblems('Vi kan komma på fredag kl 9.', history, [{ quote: 'fredag kl 9', kind: 'forslag', evidence: 'Vi kan komma på fredag kl 9' }]))
      .toContain('Åtagenderegel: lova inga tider, bokningar eller åtaganden som firman inte redan har skrivit i samtalet');
    expect(whatsappCommitmentProblems('Vi har bokat dig onsdag kl 8.', history, [{ quote: 'onsdag kl 8', kind: 'bekraftat', evidence: 'kl 8' }])).not.toEqual([]);
  });
  it('a reply without times or commitments needs no declaration; prices, sizes and amounts are not times', () => {
    expect(whatsappCommitmentProblems('Ca 3 200–3 900 kr för fyra uttag, 2.5 meter kabel ingår i uppskattningen.', talk, [])).toEqual([]);
    expect(whatsappCommitmentProblems('Tack, det ser bra ut.', talk, undefined)).toEqual([]);
  });
  it('a declared quote that is not in the reply is refused', () => {
    expect(whatsappCommitmentProblems('Vi hörs.', talk, [{ quote: 'onsdag kl 8', kind: 'bekraftat', evidence: 'bokat onsdag 10 december kl 8' }])).not.toEqual([]);
  });
});

// The prompt module belongs to the Deno edge functions; it is loaded at run time so Deno-only modules stay out of the
// application's TypeScript graph (as in whatsapp-reply-flow.test.ts).
type WriteReplySystem = (o: { companyName: string; signature: string; channel: 'email' | 'sms' | 'wa'; variant: 'std' | 'kort' | 'formell'; fixedPrice: boolean; firstReply?: boolean }) => string;
const promptsModule = '../../supabase/functions/_shared/prompts.ts';
const loadPrompt = async () => ((await import(/* @vite-ignore */ promptsModule)) as { writeReplySystem: WriteReplySystem }).writeReplySystem;
// The evidence must mean what the reply claims, not merely contain the same words.
const MENTIONED = 'Åtagenderegel: en nämnd eller föreslagen tid är ingen bekräftelse; bekräfta bara det firman uttryckligen har bekräftat';
const SHORT = 'Åtagenderegel: underlaget är för kort eller saknas; citera hela meningen ur samtalet';
const confirmed = (reply: string, quote: string, evidence: string, history: { from: string; text: string }[]) =>
  whatsappCommitmentProblems(reply, history, [{ quote, kind: 'bekraftat', evidence }]);
describe('WhatsApp commitments: the source message must mean what the reply claims', () => {
  it('a time the customer asked for is not a confirmed appointment', () => {
    const history = [{ from: 'kund', text: 'Kan ni komma på tisdag kl 10?' }];
    // Claimed as confirmed: the only source is the customer's question.
    expect(confirmed('Tisdag kl 10 är bokat.', 'Tisdag kl 10', 'Kan ni komma på tisdag kl 10', history)).not.toEqual([]);
    // Labelled a wish but worded as a booking.
    expect(whatsappCommitmentProblems('Tisdag kl 10 är bokat.', history, [{ quote: 'Tisdag kl 10 är bokat', kind: 'kundens_onskemal', evidence: 'Kan ni komma på tisdag kl 10' }])).not.toEqual([]);
    // Restated as the customer's wish: fine.
    expect(whatsappCommitmentProblems('Jag kollar om tisdag kl 10 fungerar och återkommer.', history, [{ quote: 'tisdag kl 10', kind: 'kundens_onskemal', evidence: 'Kan ni komma på tisdag kl 10' }])).toEqual([]);
  });
  it('a firm proposal, even accepted by the customer, is not a confirmation; it may be mentioned as a proposal', () => {
    const history = [
      { from: 'kund', text: 'Kan ni byta fyra uttag?' },
      { from: 'vv', text: 'Vi kan komma onsdag kl 8 om det passar dig.' },
      { from: 'kund', text: 'Ja, onsdag kl 8 passar bra.' },
    ];
    expect(confirmed('Då ses vi onsdag kl 8.', 'onsdag kl 8', 'Vi kan komma onsdag kl 8 om det passar dig', history)).toEqual([MENTIONED]);
    expect(confirmed('Då ses vi onsdag kl 8.', 'onsdag kl 8', 'Ja, onsdag kl 8 passar bra', history)).not.toEqual([]);
    expect(whatsappCommitmentProblems('Vi föreslog onsdag kl 8, jag stämmer av och återkommer med en bekräftelse.', history,
      [{ quote: 'onsdag kl 8', kind: 'forslag', evidence: 'Vi kan komma onsdag kl 8 om det passar dig' }])).toEqual([]);
  });
  it('a firm merely mentioning a time, asking about it or negating it is not a confirmation', () => {
    for (const firm of ['Elektrikern är på ett annat jobb onsdag kl 8 till lunch.', 'Ska vi boka onsdag kl 8?', 'Onsdag kl 8 är tyvärr inte bokat än.', 'Vi har avbokat onsdag kl 8 som var bokat.']) {
      const history = [{ from: 'kund', text: 'När kommer ni?' }, { from: 'vv', text: firm }];
      expect(confirmed('Vi ses onsdag kl 8.', 'onsdag kl 8', firm.replace(/[.?]$/, ''), history)).not.toEqual([]);
    }
    // A proposal claim needs proposal wording too: a mention is not a proposal.
    const mention = [{ from: 'vv', text: 'Elektrikern är på ett annat jobb onsdag kl 8 till lunch.' }];
    expect(whatsappCommitmentProblems('Vi föreslår onsdag kl 8.', mention, [{ quote: 'onsdag kl 8', kind: 'forslag', evidence: 'Elektrikern är på ett annat jobb onsdag kl 8' }])).not.toEqual([]);
  });
  it('very short or unrelated evidence never grounds a time', () => {
    const history = [{ from: 'vv', text: 'Tack för ditt meddelande idag. Då är det bokat onsdag 10 december kl 8.' }];
    expect(confirmed('Vi ses onsdag kl 8.', 'onsdag kl 8', 'kl 8', history)).toEqual([SHORT]);
    expect(confirmed('Vi ses onsdag kl 8.', 'onsdag kl 8', '', history)).toEqual([SHORT]);
    // A real firm sentence, but not the one with this time.
    expect(confirmed('Vi ses onsdag kl 8.', 'onsdag kl 8', 'Tack för ditt meddelande idag', history)).not.toEqual([]);
    // The confirmed sentence has another time than the reply claims.
    expect(confirmed('Vi ses torsdag kl 9.', 'torsdag kl 9', 'Då är det bokat onsdag 10 december kl 8', history)).not.toEqual([]);
    // Words that begin like a month ("marken", "separat") are not months.
    expect(confirmed('Vi ses onsdag kl 8, kabeln i marken dras separat.', 'onsdag kl 8, kabeln i marken dras separat', 'Då är det bokat onsdag 10 december kl 8', history)).toEqual([]);
  });
  it('an appointment the firm explicitly confirmed is acknowledged, in any of its written forms', () => {
    const history = [
      { from: 'kund', text: 'Passar onsdag morgon?' },
      { from: 'vv', text: 'Då är det bokat: vi kommer onsdag 10 december kl 08:00.' },
    ];
    expect(confirmed('Vi ses onsdag kl 8.', 'onsdag kl 8', 'Då är det bokat: vi kommer onsdag 10 december kl 08:00', history)).toEqual([]);
    expect(confirmed('Vi kommer onsdagen den 10 december kl 8.', 'onsdagen den 10 december kl 8', 'vi kommer onsdag 10 december kl 08:00', history)).toEqual([]);
  });
});

describe('WhatsApp review, names and prompt', () => {
  it('any problem left after the retry needs review; none does not', () => {
    expect(whatsappNeedsReview(['För långt: 95 ord före signaturen, max 80'])).toBe(true);
    expect(whatsappNeedsReview([])).toBe(false);
  });
  it('greets only by a plain first name; never "Okänd kund", nicknames or labels', () => {
    expect(reliableFirstName('Erik Svensson')).toBe('Erik');
    expect(reliableFirstName('Anna-Karin Lund')).toBe('Anna-Karin');
    for (const name of ['Okänd kund', 'erik', 'E', '🔨 Bygg-Pelle', 'Familjen Berg', 'Info', 'Erik123', '', null]) expect(reliableFirstName(name)).toBe('');
  });
  it('the WhatsApp prompt has the commitment, greeting and confirmation rules; the short WhatsApp variant gives prices only when asked', async () => {
    const writeReplySystem = await loadPrompt();
    const wa = writeReplySystem({ companyName: 'Testfirma', signature: 'Erik', channel: 'wa', variant: 'kort', fixedPrice: false, firstReply: false });
    for (const rule of ['Tider och åtaganden: lova eller hitta aldrig på', 'Hälsningar, fel nummer och annat', 'Inga onödiga bekräftelser', 'Pris bara när PRIS NU säger att pris behövs'])
      expect(wa).toContain(rule);
    expect(wa).not.toContain('Prisintervall inkl. moms och efter ROT i en enda mening.');
  });
  it('email and SMS prompts are unchanged by the WhatsApp rules', async () => {
    const writeReplySystem = await loadPrompt();
    for (const channel of ['email', 'sms'] as const) {
      const p = writeReplySystem({ companyName: 'Testfirma', signature: 'Erik', channel, variant: 'kort', fixedPrice: false, firstReply: true });
      expect(p).toContain('KORT VARIANT: högst 80 ord före signaturen. Prisintervall inkl. moms och efter ROT i en enda mening.');
      expect(p).not.toContain('Tider och åtaganden');
    }
  });
  it('automatic sending refuses a draft that needs review and has warnings (latest committed estim_prepare_auto_send)', () => {
    const files = readdirSync(resolve(__dirname, '../../supabase/migrations')).sort().map(f => readFileSync(resolve(__dirname, '../../supabase/migrations', f), 'utf8'));
    // Only definitions count; grants and revokes also name the function.
    const define = /CREATE (?:OR REPLACE )?FUNCTION public\.estim_prepare_auto_send\(/;
    const latest = files.filter(t => define.test(t)).at(-1) ?? '';
    const body = latest.slice([...latest.matchAll(new RegExp(define.source, 'g'))].at(-1)?.index ?? 0);
    expect(body.slice(0, body.indexOf('END $$'))).toContain('(d.needs_review AND jsonb_array_length(d.warnings)>0) THEN RETURN NULL');
  });
});

// Reliability (2026-12-02): provenance, claims, repeated requests, price relevance and the ROT sentence.
describe('WhatsApp provenance: an automatic AI reply is never evidence', () => {
  it('a "confirmation" the AI sent automatically does not ground a booking; the same words from a person do', () => {
    const ai = [{ from: 'kund', text: 'Kan ni komma?' }, { from: 'ai', text: 'Då är det bokat onsdag 10 december kl 8.' }];
    const vv = [{ from: 'kund', text: 'Kan ni komma?' }, { from: 'vv', text: 'Då är det bokat onsdag 10 december kl 8.' }];
    const claim = [{ quote: 'onsdag kl 8', kind: 'bekraftat', evidence: 'Då är det bokat onsdag 10 december kl 8' }];
    expect(whatsappCommitmentProblems('Vi ses onsdag kl 8.', ai, claim)).not.toEqual([]);
    expect(whatsappCommitmentProblems('Vi ses onsdag kl 8.', vv, claim)).toEqual([]);
  });
  it('insurance coverage and material supply are claimed only when a person at the firm has said so', () => {
    const coverage = 'Vår försäkring täcker skador på ledningar.', supply = 'Vi köper in allt material till jobbet.';
    const history = [{ from: 'kund', text: 'Har ni försäkring?' }, { from: 'ai', text: 'Ja, vår försäkring täcker skador på ledningar.' }];
    expect(whatsappClaimProblems(coverage, history)).toHaveLength(1);
    expect(whatsappClaimProblems(supply, history)).toHaveLength(1);
    expect(whatsappClaimProblems(coverage, [...history, { from: 'vv', text: 'Vår ansvarsförsäkring omfattar skador på ledningar.' }])).toEqual([]);
    expect(whatsappClaimProblems(supply, [{ from: 'vv', text: 'Vi står för materialet.' }])).toEqual([]);
    // Saying that the firm has insurance, or that the price builds on standard material, is not such a claim.
    expect(whatsappClaimProblems('Ja, vi har försäkring. Priset bygger på standardmaterial från vår prislista.', history)).toEqual([]);
  });
});

describe('WhatsApp repeated requests, with or without a question mark', () => {
  it('a request written as an instruction counts as a request', () => {
    expect(requestSentences('Tack! Skicka gärna modellnamnet på uttaget. Vi hörs.')).toEqual(['Skicka gärna modellnamnet på uttaget.']);
  });
  it('asking again for the same product model is caught, also when the earlier request had no question mark', () => {
    const history = [{ from: 'kund', text: 'Jag vill byta uttag.' }, { from: 'vv', text: 'Skicka gärna modellnamnet på uttaget.' }, { from: 'kund', text: 'Hur lång tid tar det?' }];
    expect(whatsappContentProblems('Det tar ungefär en dag. Kan du skicka modellnamnet på uttaget?', history, null)).toContain('Samtalsregel: upprepa inte en fråga som firman redan ställt; låt den ligga');
    expect(whatsappContentProblems('Det tar ungefär en dag.', history, null)).toEqual([]);
  });
});

describe('WhatsApp price relevance: a genuine change of the job since the last price', () => {
  const lines = (q: number, extra = false) => [{ t: 'Byte av uttag', typ: 'arbete', q }, { t: 'Framkörning', typ: 'resa', q: 1 }, ...(extra ? [{ t: 'Dimmer', typ: 'arbete', q: 1 }] : [])];
  const priced = [{ from: 'kund', text: 'Vad kostar 4 uttag?', time: '2026-12-01T09:00:00Z' }, { from: 'vv', text: 'Ca 3 000–3 600 kr.', time: '2026-12-01T09:10:00Z' }];
  it('an addition, removal or quantity change after the last price is a change of the job', () => {
    const base = { version: 1, created_at: '2026-12-01T09:05:00Z', lines: lines(4) };
    expect(whatsappJobChanged([base, { version: 2, created_at: '2026-12-01T10:00:00Z', lines: lines(6) }], priced)).toBe(true);
    expect(whatsappJobChanged([base, { version: 2, created_at: '2026-12-01T10:00:00Z', lines: lines(4, true) }], priced)).toBe(true);
  });
  it('a new version with the same work, a travel-only change, or no earlier price is not a change of the job', () => {
    const base = { version: 1, created_at: '2026-12-01T09:05:00Z', lines: lines(4) };
    expect(whatsappJobChanged([base, { version: 2, created_at: '2026-12-01T10:00:00Z', lines: lines(4) }], priced)).toBe(false);
    expect(whatsappJobChanged([base, { version: 2, created_at: '2026-12-01T10:00:00Z', lines: [{ t: 'Byte av uttag', typ: 'arbete', q: 4 }, { t: 'Framkörning', typ: 'resa', q: 2 }] }], priced)).toBe(false);
    expect(whatsappJobChanged([base, { version: 2, created_at: '2026-12-01T10:00:00Z', lines: lines(6) }], priced.slice(0, 1))).toBe(false);
  });
});

describe('WhatsApp ROT sentence', () => {
  it('WhatsApp uses the complete ROT sentence; email keeps its own wording', async () => {
    const writeReplySystem = await loadPrompt();
    const wa = writeReplySystem({ companyName: 'Testfirma', signature: 'Erik', channel: 'wa', variant: 'std', fixedPrice: false, firstReply: false });
    expect(wa).toContain('"Efter ROT blir det ca X–Y kr om du har rätt till avdraget."');
    expect(wa).not.toContain('blir det ca X kr efter ROT om du har rätt till det');
    const email = writeReplySystem({ companyName: 'Testfirma', signature: 'Erik', channel: 'email', variant: 'std', fixedPrice: false, firstReply: true });
    expect(email).toContain('"blir det ca X kr efter ROT om du har rätt till det"');
    expect(email).toContain('"om du har rätt till ROT"');
    expect(email).not.toContain('Källor: kundens egna meddelanden');
  });
});

describe('WhatsApp claims: the evidence must make the same specific claim', () => {
  const supply = 'Faktaregel: lova inte vem som köper eller ordnar material utan att firman själv har sagt just det';
  const coverage = 'Faktaregel: påstå inte vad försäkringen täcker utan att firman själv har sagt just det; hänvisa till försäkringsbeviset eller säg att du kontrollerar';
  const asked = [{ from: 'kund', text: 'Ska jag köpa materialet själv?' }];
  it('an indirect material commitment is caught, also when the material is only in the customer\'s question', () => {
    expect(whatsappClaimProblems('Nej, ni behöver inte köpa material, vi ordnar det.', asked)).toEqual([supply]);
    expect(whatsappClaimProblems('Nej, det ordnar vi.', asked)).toEqual([supply]);
    expect(whatsappClaimProblems('Det slipper du, vi tar med materialet.', asked)).toEqual([supply]);
  });
  it('the firm\'s own statement about the same party supports it; the opposite party or an automatic AI reply does not', () => {
    const claim = 'Nej, ni behöver inte köpa material, vi ordnar det.';
    expect(whatsappClaimProblems(claim, [...asked, { from: 'vv', text: 'Vi står för materialet.' }])).toEqual([]);
    expect(whatsappClaimProblems(claim, [...asked, { from: 'vv', text: 'Ni köper materialet själv, vi monterar.' }])).toEqual([supply]);
    expect(whatsappClaimProblems(claim, [...asked, { from: 'ai', text: 'Vi står för materialet.' }])).toEqual([supply]);
    // Words about material without saying who supplies it are not evidence either.
    expect(whatsappClaimProblems(claim, [...asked, { from: 'vv', text: 'Materialet kostar ca 400 kr.' }])).toEqual([supply]);
  });
  it('insurance coverage needs the firm to have stated coverage of the same things', () => {
    const claim = 'Ja, vår försäkring täcker skador på ledningar.';
    expect(whatsappClaimProblems(claim, [{ from: 'vv', text: 'Vår försäkring täcker vattenskador.' }])).toEqual([coverage]);
    expect(whatsappClaimProblems(claim, [{ from: 'vv', text: 'Vi har en ansvarsförsäkring hos ett stort bolag och skador på ledningar har hänt förr.' }])).toEqual([coverage]);
    expect(whatsappClaimProblems(claim, [{ from: 'vv', text: 'Vår ansvarsförsäkring omfattar skador på ledningar.' }])).toEqual([]);
    expect(whatsappClaimProblems('Ni är försäkrade om något går sönder.', [{ from: 'ai', text: 'Ni är försäkrade om något går sönder.' }])).toEqual([coverage]);
  });
  it('approved company information and ordinary wording are unaffected', () => {
    expect(whatsappClaimProblems('Ja, vi har försäkring. Här är vårt försäkringsbevis.', asked)).toEqual([]);
    expect(whatsappClaimProblems('Priset bygger på standardmaterial från vår prislista; dyrare produkter tillkommer.', asked)).toEqual([]);
    expect(whatsappClaimProblems('Behöver ni hjälp med något mer?', asked)).toEqual([]);
  });
});

// W5 (2026-12-10): questions, requests and statements; answered or not (conservatively); one legitimate reminder.
const SAME_Q = 'Samtalsregel: upprepa inte en fråga som firman redan ställt; låt den ligga';
const ANSWERED = 'Samtalsregel: kunden har redan svarat på frågan; fråga inte igen';
const REMIND = 'Samtalsregel: påminn om högst en obesvarad fråga, en gång, och bara när svaret behövs för att gå vidare';
const chat = (...turns: [string, string][]) => turns.map(([from, text]) => ({ from, text }));
const repeats = (reply: string, history: { from: string; text: string }[]) => whatsappContentProblems(reply, history, null).filter(p => p.startsWith('Samtalsregel'));

describe('W5: questions, requests and statements', () => {
  it('the firm\'s own statements and promises are never requests', () => {
    for (const s of ['Jag kan kolla det och återkommer.', 'Vi kontrollerar det.', 'Då kollar jag med elektrikern.', 'Hör av dig om du undrar något.', 'Vi kan komma och titta.'])
      expect(classifySentence(s)).toBe('statement');
  });
  it('questions and requests to the customer are recognised, with or without a question mark', () => {
    expect(classifySentence('Kan du skicka en bild?')).toBe('question');
    for (const s of ['Skicka gärna modellnamnet.', 'Kolla gärna säkringsskåpet.', 'Jag behöver veta hur många uttag det gäller.', 'Har du en bild på elcentralen kan du skicka den.', 'Hej Erik, skicka gärna en bild.'])
      expect(classifySentence(s)).toBe('request');
    expect(requestSentences('Tack! Jag kollar det. Skicka gärna en bild på centralen.')).toEqual(['Skicka gärna en bild på centralen.']);
  });
  it('a repeated firm statement is not a repeated question', () => {
    expect(repeats('Jag kollar det med elektrikern och återkommer.', chat(['vv', 'Jag kollar det med elektrikern.'], ['kund', 'Okej, tack.']))).toEqual([]);
  });
});

describe('W5: previously answered questions (conservative detection)', () => {
  const asked = ['vv', 'Hur många uttag gäller det?'] as [string, string];
  it('a clear quantity answer counts: a number with a unit, or next to the question\'s own subject', () => {
    for (const answer of ['Fyra stycken.', 'Vi vill ha 4 uttag i köket.', 'Ca 6'])
      expect(firmRequests(chat(asked, ['kund', answer]))[0]).toMatchObject({ answered: true });
    expect(repeats('Hur många uttag blir det totalt?', chat(asked, ['kund', 'Fyra stycken.'], ['kund', 'Vad kostar det?']))).toEqual([ANSWERED]);
  });
  it('an unrelated number, a time, a date or a phone number is not an answer', () => {
    for (const answer of ['Jag är hemma efter 14 på fredag.', 'Passar 14:00?', 'Den 12 december går bra.', 'Ring mig på 070-123 45 67.'])
      expect(firmRequests(chat(asked, ['kund', answer]))[0]).toMatchObject({ answered: false });
  });
  it('an ambiguous answer or one shared keyword is not an answer; ja/nej to a yes/no question is', () => {
    expect(firmRequests(chat(['vv', 'Gäller det byte av alla 23 uttag?'], ['kund', 'Kanske, jag får kolla med min sambo.']))[0]).toMatchObject({ answered: false });
    expect(firmRequests(chat(['vv', 'Vilken färg ska uttagen ha?'], ['kund', 'Uttagen sitter i köket.']))[0]).toMatchObject({ answered: false });
    expect(firmRequests(chat(['vv', 'Gäller det byte av alla 23 uttag?'], ['kund', 'Ja, alla 23.']))[0]).toMatchObject({ answered: true });
    // A later "ja" to something else does not answer an earlier question: only the first reply counts for yes/no.
    expect(firmRequests(chat(['vv', 'Gäller det byte av alla 23 uttag?'], ['kund', 'Har ni försäkring?'], ['kund', 'Ja tack, gärna offert.']))[0]).toMatchObject({ answered: false });
  });
  it('two shared content words, a model code or a link answer a question; re-asking it is flagged as answered', () => {
    expect(repeats('Vilken färg ska uttagen i köket ha?', chat(['vv', 'Vilken färg ska uttagen i köket ha?'], ['kund', 'Vita uttag i köket.']))).toEqual([ANSWERED]);
    expect(repeats('Kan du skicka modellnamnet på uttaget?', chat(['vv', 'Skicka gärna modellnamnet på uttaget.'], ['kund', 'Det är Schneider WDE002 tror jag.']))).toEqual([ANSWERED]);
    expect(firmRequests(chat(['vv', 'Skicka gärna modellnamnet på uttaget.'], ['kund', 'Jag skickar den imorgon.']))[0]).toMatchObject({ answered: false });
  });
});

describe('W5: unanswered questions and one legitimate reminder', () => {
  const asked = ['vv', 'Hur många uttag gäller det?'] as [string, string];
  it('one explicit reminder is allowed when the customer\'s latest message needs the answer to go on', () => {
    expect(repeats('Som jag frågade tidigare: hur många uttag gäller det?', chat(asked, ['kund', 'Vad kostar det ungefär?']))).toEqual([]);
  });
  it('no reminder when the answer is not needed now, and never a plain repeat', () => {
    expect(repeats('Som jag frågade tidigare: hur många uttag gäller det?', chat(asked, ['kund', 'Har ni försäkring?']))).toEqual([REMIND]);
    expect(repeats('Hur många uttag gäller det?', chat(asked, ['kund', 'Vad kostar det ungefär?']))).toEqual([SAME_Q]);
  });
  it('never a second reminder of the same question', () => {
    const history = chat(asked, ['kund', 'Vad kostar det?'], ['ai', 'Som jag frågade tidigare: hur många uttag gäller det?'], ['kund', 'Vad blir priset?']);
    expect(repeats('Påminner om att jag behöver veta: hur många uttag gäller det?', history)).toEqual([REMIND]);
  });
  it('several unanswered questions: at most one reminder per reply', () => {
    const history = chat(['vv', 'Hur många uttag gäller det? Vilken färg ska de ha?'], ['kund', 'Vad kostar det?']);
    expect(repeats('Som jag frågade tidigare: hur många uttag gäller det? Påminner också om färgen: vilken färg ska de ha?', history)).toEqual([REMIND]);
    expect(repeats('Som jag frågade tidigare: hur många uttag gäller det?', history)).toEqual([]);
  });
});

describe('W5: fewer false positives, same safety', () => {
  it('a short earlier question no longer matches every longer question that contains its words', () => {
    expect(repeats('Hur stort ska fönstret i badrummet vara?', chat(['vv', 'Hur stort är badrummet?'], ['kund', 'Vet inte.']))).toEqual([]);
    expect(repeats('Hur många uttag i köket?', chat(['vv', 'Vilken färg på uttagen i köket?'], ['kund', 'Vet inte än.']))).toEqual([]);
  });
  it('an exact or reworded repeat of an open question is still caught, and still needs review', () => {
    const history = chat(['ai', 'Gäller det byte av alla 23 uttag?'], ['kund', 'har ni försäkring']);
    expect(repeats('Gäller det byte av alla 23 uttag?', history)).toEqual([SAME_Q]);
    expect(repeats('Ska vi byta alla 23 uttag?', history)).toEqual([SAME_Q]);
    expect(whatsappNeedsReview(repeats('Ska vi byta alla 23 uttag?', history))).toBe(true);
  });
  it('the WhatsApp prompt allows one reminder and forbids re-asking answered questions; email is unchanged', async () => {
    const writeReplySystem = await loadPrompt();
    const wa = writeReplySystem({ companyName: 'Testfirma', signature: 'Erik', channel: 'wa', variant: 'std', fixedPrice: false, firstReply: false });
    for (const rule of ['Fråga aldrig igen om något kunden redan har svarat på', 'påminna om EN obesvarad fråga en gång', 'Påminn aldrig om samma fråga två gånger', 'Firmans egna besked och löften'])
      expect(wa).toContain(rule);
    const email = writeReplySystem({ companyName: 'Testfirma', signature: 'Erik', channel: 'email', variant: 'std', fixedPrice: false, firstReply: true });
    expect(email).not.toContain('påminna om EN obesvarad fråga');
  });
});

describe('W5 review: no false answers, no reminder bypass', () => {
  it('unrelated customer messages are not answers: a number after the subject, a non-unit, or a later turn', () => {
    expect(firmRequests(chat(['vv', 'Hur många uttag i köket?'], ['kund', 'Köket är 12 år gammalt.']))[0]).toMatchObject({ answered: false });
    expect(firmRequests(chat(['vv', 'Hur många uttag gäller det?'], ['kund', 'Vi har 3 rum.']))[0]).toMatchObject({ answered: false });
    // Only the customer's reply turn counts, not a message after the firm has spoken again.
    expect(firmRequests(chat(['vv', 'Vilken färg ska uttagen i köket ha?'], ['kund', 'Vet inte än.'], ['vv', 'Okej, jag återkommer.'], ['kund', 'Uttagen i köket fungerar inte.']))[0]).toMatchObject({ answered: false });
  });
  it('a bare number or ja/nej does not answer several questions asked at once', () => {
    expect(firmRequests(chat(['vv', 'Hur många uttag gäller det? Hur lång kabel behövs?'], ['kund', '4'])).map(r => r.answered)).toEqual([false, false]);
    expect(firmRequests(chat(['vv', 'Gäller det köket? Gäller det hallen?'], ['kund', 'Ja.'])).map(r => r.answered)).toEqual([false, false]);
  });
  const reminded = chat(['vv', 'Hur många uttag gäller det?'], ['kund', 'Vad kostar det?'], ['ai', 'Som jag frågade tidigare: hur många uttag gäller det?'], ['kund', 'Vad blir priset?']);
  it('a second reminder in different words is still a second reminder', () => {
    expect(repeats('Hann du kolla hur många uttag det blir?', reminded)).toEqual([REMIND]);
  });
  it('a reminder must be about exactly one earlier question: bundled or vague reminders are flagged', () => {
    const two = chat(['vv', 'Hur många uttag gäller det? Vilken färg ska de ha?'], ['kund', 'Vad kostar det?']);
    expect(repeats('Som jag frågade tidigare: hur många uttag och vilken färg ska de ha?', two)).toEqual([REMIND]);
    expect(repeats('Hann du kolla det jag frågade om?', chat(['vv', 'Hur många uttag gäller det?'], ['kund', 'Vad kostar det?']))).toEqual([REMIND]);
  });
  it('a reminder of an answered question, in any wording, is flagged as answered', () => {
    expect(repeats('Hann du kolla hur många uttag det blir?', chat(['vv', 'Hur många uttag gäller det?'], ['kund', 'Fyra stycken.'], ['kund', 'Vad kostar det?']))).toEqual([ANSWERED]);
  });
  it('an allowed reminder never hides the other rules: the draft still needs review for them', () => {
    const problems = whatsappContentProblems('Som jag frågade tidigare: hur många uttag gäller det? I priset ingår arbete, material och framkörning.', chat(['vv', 'Hur många uttag gäller det?'], ['kund', 'Vad kostar det?']), null);
    expect(problems.filter(p => p.startsWith('Samtalsregel'))).toEqual([]);
    expect(problems.some(p => p.startsWith('Materialregel'))).toBe(true);
    expect(whatsappNeedsReview(problems)).toBe(true);
  });
  it('the WhatsApp prompt names the reminder as the only exception to not reopening old topics', async () => {
    const writeReplySystem = await loadPrompt();
    expect(writeReplySystem({ companyName: 'Testfirma', signature: 'Erik', channel: 'wa', variant: 'std', fixedPrice: false, firstReply: false }))
      .toContain('enda undantaget är den enda tillåtna påminnelsen om en obesvarad fråga');
  });
});
