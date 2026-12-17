import { describe, expect, it } from 'vitest';
import { customerTimeAcknowledgement } from '../../supabase/functions/_shared/customer-time-ack';
import { whatsappCommitmentProblems } from '../../supabase/functions/_shared/whatsapp-reply-policy';
import { verifiedReplyKind, type ReplySafetyInput } from '../../supabase/functions/_shared/reply-safety';
import { visitScope, visitProposalProblems } from '../../supabase/functions/_shared/visit-person-choice';
import { quoteBasisProblems } from '../../supabase/functions/_shared/quote-basis';
import { personVisitDraft, visitChoiceOn, visitSlotsValid } from '@/lib/visit-person-choice';

const sentence = 'Vad gäller nästa vecka på förmiddagar stämmer jag av det internt och återkommer med besked om det passar.';
const customer = 'Skulle nästa vecka på förmiddagar passa?';
const messages = [{ from: 'kund', text: customer }];
const ack = (s: string) => customerTimeAcknowledgement(s, messages);
const safety = (text = sentence): ReplySafetyInput => ({ text, signature: '', latestCustomer: customer, followUpQuestions: 0, recommendedAction: null, warnings: 0, needsReview: false, documents: 0, attachments: 0, allowDefer: true, customerTimeAck: true });

describe('unconfirmed customer timing', () => {
  it('accepts the reported full acknowledgement only with customer evidence', () => {
    expect(ack(sentence)).toBe(true);
    expect(customerTimeAcknowledgement(sentence, [{ from: 'vv', text: customer }])).toBe(false);
    expect(customerTimeAcknowledgement(sentence, [{ from: 'kund', text: 'nästa vecka på eftermiddagar' }])).toBe(false);
    expect(customerTimeAcknowledgement(sentence, [{ from: 'kund', text: 'Har ni möjlighet att komma ut någon gång nästa vecka? Förmiddagar passar oss bäst.' }])).toBe(true);
    expect(customerTimeAcknowledgement(sentence, [{ from: 'kund', text: 'Inte nästa vecka. Förmiddagar passar annars.' }])).toBe(false);
    expect(whatsappCommitmentProblems(sentence, messages, [], ack)).toEqual([]);
    expect(whatsappCommitmentProblems(sentence, messages, [])).not.toEqual([]);
  });
  it.each(['Vi kan komma nästa vecka på förmiddagar.', 'Nästa vecka på förmiddagar passar.', 'Det är bokat nästa vecka på förmiddagar.', sentence + ' Jag återkommer imorgon.', sentence.replace('återkommer med besked', 'återkommer imorgon med besked')])('does not exempt commitments: %s', text => {
    expect(ack(text)).toBe(false);
    expect(verifiedReplyKind(safety(text))).toBeNull();
  });
  it('also requires the existing acknowledgement opt-in for automatic eligibility', () => {
    expect(verifiedReplyKind(safety())).toBe('kvittens');
    expect(verifiedReplyKind({ ...safety(), allowDefer: false })).toBeNull();
    expect(verifiedReplyKind({ ...safety(), customerTimeAck: false })).toBeNull();
    expect(verifiedReplyKind({ ...safety(), warnings: 1 })).toBeNull();
  });
  it('does not clear another sentence’s time warning', () => {
    expect(whatsappCommitmentProblems(sentence + ' Vi kan komma på fredag.', messages, [], ack)).not.toEqual([]);
  });
});

describe('person-controlled visits', () => {
  it('requires a selected time and never asks the customer to supply one', () => {
    expect(personVisitDraft('Anna', 'badrumsrenovering och elcentral', [''], 'Volt')).toBeNull();
    const proposal = personVisitDraft('Anna', 'badrumsrenovering och elcentral', ['2026-12-17T09:00'], 'Volt', '', new Date('2026-12-16T09:00'));
    expect(proposal).toContain('torsdag 17 december kl. 09:00');
    expect(proposal).toContain('titta på förutsättningarna på plats');
    expect(proposal).not.toMatch(/föreslå en tid|bokat|bekräftat/);
  });
  it('keeps rejection scope through reordered items and ignores AI notes, but notices changed work', () => {
    const items = [{ moment_id: 'a', quantity: 1, unit: 'st', note: 'först' }, { moment_name: 'elcentral', quantity: 1, unit: 'st' }];
    const scope = visitScope('Badrum', 'Hem', items);
    expect(visitScope('Badrum', 'Hem', [...items].reverse())).toBe(scope);
    expect(visitScope('Badrum', 'Hem', items.map(i => ({ ...i, note: 'ny text' })))).toBe(scope);
    expect(visitScope('Badrum', 'Hem', [{ moment_id: 'a', quantity: 2, unit: 'st' }])).not.toBe(scope);
  });
  it('blocks autonomous visit proposals and requests for times', () => {
    expect(visitProposalProblems('Vi vill gärna göra ett platsbesök.')).not.toEqual([]);
    expect(visitProposalProblems('Hör av dig om du vill föreslå en tid för det.')).not.toEqual([]);
    expect(visitProposalProblems('Jag går igenom förutsättningarna och återkommer med nästa steg.')).toEqual([]);
  });
  it('does not enable another channel', () => {
    const ws = { data: { features: { on: [], parts: { VISIT_PERSON_CHOICE: ['email'] }, testCompany: true, testCompanies: true } } };
    expect(visitChoiceOn(ws, 'email')).toBe(true);
    expect(visitChoiceOn(ws, 'wa')).toBe(false);
    expect(visitChoiceOn(null, 'email')).toBe(false);
  });
});

describe('natural quote basis without unilateral fixed-price changes', () => {
  it('accepts different factual formulations, not an exact template', () => {
    for (const text of ['Vi har tagit fram en offert utifrån det du har berättat.', 'Utifrån uppgifterna du skickat har vi räknat på jobbet.']) expect(quoteBasisProblems(text, true)).toEqual([]);
  });
  it('retains the selected fixed-price constraint', () => {
    expect(quoteBasisProblems('Priset kan behöva justeras.', true)).not.toEqual([]);
    expect(quoteBasisProblems('Priset kan behöva justeras.', false)).toEqual([]);
  });
});
describe('visit references and valid chosen times', () => {
  it('does not create proposals from invalid date/time input', () => {
    for (const slot of ['2026-13-17T09:00', '2026-12-17T25:00', '2026-12-17T09:77', '2026-02-31T09:00']) expect(personVisitDraft('Anna', 'Jobbet', [slot], '')).toBeNull();
  });
  it('permits only a reference to a genuinely person-approved earlier proposal', () => {
    const text = 'Vad gäller vårt tidigare föreslagna platsbesök återkommer jag.';
    expect(visitProposalProblems(text, [{ from: 'vv', text: 'Vi föreslår ett platsbesök.' }])).toEqual([]);
    expect(visitProposalProblems(text, [{ from: 'ai', text: 'Vi föreslår ett platsbesök.' }])).not.toEqual([]);
    expect(visitProposalProblems('Vårt tidigare föreslagna platsbesök blir på fredag kl 9.', [{ from: 'vv', text: 'Vi föreslår ett platsbesök.' }])).not.toEqual([]);
  });
});

describe('future visits preserve the existing quote draft', () => {
  const now = new Date('2026-12-17T10:08');
  it('refuses past dates and past or current times today', () => {
    for (const slot of ['2026-12-16T12:00', '2026-12-17T09:00', '2026-12-17T10:08']) {
      expect(visitSlotsValid([slot], now)).toBe(false);
      expect(personVisitDraft('Anna', 'Jobbet', [slot], '', 'Offert 4969 kr', now)).toBeNull();
    }
    expect(visitSlotsValid(['2026-12-17T10:09'], now)).toBe(true);
  });
  it('refuses a partially selected list instead of silently dropping invalid slots', () => {
    expect(visitSlotsValid(['2026-12-18T09:00', ''], now)).toBe(false);
    expect(visitSlotsValid(['2026-12-18T09:00', '2026-12-17T09:00'], now)).toBe(false);
  });
  it('keeps quote amounts, explanation, questions and signature with the proposal before closing', () => {
    const existing = 'Hej Anna!\n\nVi har räknat på dina uppgifter. Offerten är 4969 kr.\n\nÄr väggen av betong?\n\nMed vänlig hälsning\nVolt';
    const result = personVisitDraft('Anna', 'Re: Uttag och laddbox', ['2026-12-18T13:30'], 'Volt', existing, now)!;
    expect(result).toContain('Vi har räknat på dina uppgifter. Offerten är 4969 kr.');
    expect(result).toContain('Är väggen av betong?');
    expect(result).toContain('titta på förutsättningarna på plats.');
    expect(result).toContain('kl. 13:30');
    expect(result.indexOf('Vi föreslår')).toBeLessThan(result.indexOf('Med vänlig hälsning'));
    expect(result.match(/Hej Anna!/g)).toHaveLength(1);
    expect(result.endsWith('Med vänlig hälsning\nVolt')).toBe(true);
  });
  it('retains all existing text even without a sign-off', () => {
    expect(personVisitDraft('Anna', 'Jobbet', ['2026-12-18T09:00'], 'Volt', 'Min offerttext', now)).toMatch(/^Min offerttext\n\nVi föreslår/);
  });
  it('replaces the pending timing acknowledgement while retaining the quote and other follow-ups', () => {
    const existing = 'Hej Anna!\n\nOfferten är 4969 kr.\n\nGällande tisdag återkommer jag när jag har stämt av det.\n\nJag återkommer med dokumentationen.\n\nMed vänlig hälsning\nVolt';
    const result = personVisitDraft('Anna', 'Uttag och laddbox', ['2026-12-18T16:00'], 'Volt', existing, now)!;
    expect(result).not.toContain('Gällande tisdag');
    expect(result).toContain('Offerten är 4969 kr.');
    expect(result).toContain('Jag återkommer med dokumentationen.');
    expect(result).toContain('titta på förutsättningarna på plats.\nPassar fredag');
    expect(result).not.toContain('på plats.\n\nPassar');
    expect(result.endsWith('Med vänlig hälsning\nVolt')).toBe(true);
  });
  it('replaces Angående timing but preserves unrelated or confirmed statements', () => {
    const existing = 'Offert 4969 kr.\n\nAngående tisdag återkommer jag med besked.\n\nAngående offerten återkommer jag med dokumentationen.\n\nAngående tisdag har vi bokat arbetet.\n\nAngående tisdag är arbetet bokat och jag återkommer med dokumentationen.';
    const result = personVisitDraft('Anna', 'Jobbet', ['2026-12-18T16:00'], '', existing, now)!;
    expect(result).not.toContain('Angående tisdag återkommer');
    expect(result).toContain('Angående offerten återkommer jag med dokumentationen.');
    expect(result).toContain('Angående tisdag har vi bokat arbetet.');
    expect(result).toContain('Angående tisdag är arbetet bokat och jag återkommer med dokumentationen.');
  });
  it.each([
    'Om tisdag passar för oss återkommer jag med besked om det.',
    'Om nästa tisdag passar återkommer jag när vi stämt av internt.',
    'Om fredag förmiddag passar för oss återkommer jag med besked.',
  ])('replaces the conditional unconfirmed timing: %s', pending => {
    const other = 'Laddbox är ett annat område än det vi offererat här. Återkom gärna om det är aktuellt.';
    const existing = `Offerten är 4969 kr.\n\n${pending}\n\n${other}\n\nMed vänlig hälsning\nVolt`;
    const result = personVisitDraft('Anna', 'Jobbet', ['2026-12-18T14:15'], 'Volt', existing, now)!;
    expect(result).not.toContain(pending);
    expect(result).toContain('Offerten är 4969 kr.');
    expect(result).toContain(other);
    expect(result).toContain('Passar fredag 18 december kl. 14:15?');
    expect(result.endsWith('Med vänlig hälsning\nVolt')).toBe(true);
  });
  it.each([
    'Om tisdag passar är arbetet redan bokat och jag återkommer med besked.',
    'Om tisdag passar återkommer jag med dokumentationen.',
    'Om laddboxen passar återkommer jag med besked.',
    'Om tisdag blir aktuellt återkommer jag med besked om laddboxen.',
  ])('keeps confirmed bookings and unrelated conditional statements: %s', kept => {
    expect(personVisitDraft('Anna', 'Jobbet', ['2026-12-18T14:15'], '', kept, now)).toContain(kept);
  });
});
