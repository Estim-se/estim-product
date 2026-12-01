import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { whatsappReplyFocus, whatsappPriceRelevant, whatsappContentProblems, whatsappCommitmentProblems, whatsappNeedsReview, reliableFirstName } from '../../supabase/functions/_shared/whatsapp-reply-policy';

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
    expect(whatsappCommitmentProblems('Vi kan komma på fredag kl 9.', history, [{ quote: 'fredag kl 9', kind: 'forslag', evidence: 'fredag kl 9' }]))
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
