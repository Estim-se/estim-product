import { describe, expect, it } from 'vitest';
import { OTHER_JOB_PROBLEM, otherJobProblems } from '../../supabase/functions/_shared/other-job-question';
import { withoutVisitProposal } from '@/lib/visit-person-choice';

describe('a question about another job is never turned away', () => {
  it.each([
    'Laddbox är ett annat jobb än det här, så jag kan tyvärr inte svara på det i den här tråden. Hör du av dig separat om laddboxen så tittar vi på det.',
    'Hör gärna av dig i ett nytt mejl om laddboxen.',
    'Det kan jag tyvärr inte svara på i den här konversationen.',
    'Kontakta oss separat om laddboxen.',
  ])('needs a rewrite: %s', text => expect(otherJobProblems(text)).toEqual([OTHER_JOB_PROBLEM]));
  it.each([
    'Jag återkommer om vilket märke vi använder på laddboxen.',
    'För badrumsbelysningen blir det ca 5 625 kr inkl. moms. Jag skickar offerten separat.',
    'Hör av dig om du har fler frågor.',
    'Belysningen i badrummet tar vi som ett eget jobb.',
  ])('is left alone: %s', text => expect(otherJobProblems(text)).toEqual([]));
});

describe('changing visit times', () => {
  it('removes a single-time and a list proposal and keeps the rest', () => {
    expect(withoutVisitProposal('Offert.\n\nVi föreslår ett platsbesök för att titta på förutsättningarna på plats.\nPassar fredag 18 december kl. 16:00?\n\nMvh\nVolt')).toBe('Offert.\n\nMvh\nVolt');
    expect(withoutVisitProposal('Offert.\n\nVi föreslår ett platsbesök för att gå igenom Uttag.\nPassar någon av de här tiderna?\n- fredag 18 december kl. 16:00\n- måndag 21 december kl. 09:00\n\nMvh')).toBe('Offert.\n\nMvh');
    expect(withoutVisitProposal('Passar fredag kl. 16:00 för leverans?')).toBe('Passar fredag kl. 16:00 för leverans?');
  });
});
