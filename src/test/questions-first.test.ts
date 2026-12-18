import { describe, expect, it } from 'vitest';
import {
  QUESTION_ROUNDS, QUESTIONS_FIRST_FACTS_LINE, QUESTIONS_FIRST_PRICE_LINE, QUESTIONS_FIRST_PROBLEM, companyReplies, priceBoxBeforeQuestions, questionsFirst,
} from '../../supabase/functions/_shared/questions-first';
import { FEATURE_FLAGS } from '../../supabase/functions/_shared/feature-flag';

// Questions before price (QUESTIONS_FIRST, parts email and whatsapp): while price-deciding questions are open, the
// reply only asks them. write-reply wires this in; here the pure rule.

const customer = (text: string) => ({ from: 'kund', text });
const company = (text: string) => ({ from: 'vv', text });
const ai = (text: string) => ({ from: 'ai', text });

describe('companyReplies', () => {
  it('counts the company\'s and the AI\'s replies after the customer\'s first message', () => {
    expect(companyReplies([])).toBe(0);
    expect(companyReplies([customer('Hej')])).toBe(0);
    expect(companyReplies([company('Välkommen'), customer('Hej'), ai('Hur många uttag?'), customer('Fyra'), company('Tack')])).toBe(2);
  });
});

describe('questionsFirst', () => {
  const open = { on: true, followUps: 2, recommended: 'offert', messages: [customer('Vad kostar fyra uttag?')] };

  it('asks first while the flag is on, questions are open and fewer than the allowed rounds have been sent', () => {
    expect(questionsFirst(open)).toBe(true);
    expect(questionsFirst({ ...open, followUps: 0, recommended: 'fragor' })).toBe(true);
    expect(questionsFirst({ ...open, messages: [customer('Hej'), ai('Hur många?'), customer('Fyra')] })).toBe(QUESTION_ROUNDS > 1);
  });

  it('gives the price as today when the flag is off, nothing is open, or the rounds are used up', () => {
    expect(questionsFirst({ ...open, on: false })).toBe(false);
    expect(questionsFirst({ ...open, followUps: 0 })).toBe(false);
    expect(questionsFirst({ ...open, followUps: 0, recommended: 'platsbesok' })).toBe(false);
    const rounds = [customer('Hej'), ...Array.from({ length: QUESTION_ROUNDS }, (_, i) => [ai(`Fråga ${i}?`), customer('Svar')]).flat()];
    expect(questionsFirst({ ...open, messages: rounds })).toBe(false);
  });
});

describe('the instructions', () => {
  it('carry no amount, so the price guard has nothing to stop', () => {
    for (const line of [QUESTIONS_FIRST_PRICE_LINE, QUESTIONS_FIRST_FACTS_LINE, QUESTIONS_FIRST_PROBLEM]) {
      expect(line).not.toMatch(/\d/);
      expect(line).not.toMatch(/\bkr\b|kronor/i);
    }
    expect(QUESTIONS_FIRST_PRICE_LINE).toMatch(/Ge inga belopp/);
  });

  it('is a test-mode flag for email and WhatsApp', () => {
    expect(FEATURE_FLAGS.QUESTIONS_FIRST.parts).toEqual(['email', 'whatsapp']);
  });
});

describe('the price box before the questions (PRICE_GAP_FIRST, plan item 19)', () => {
  const round = { askFirst: true, caseAsk: false, choiceWait: false, missing: 1 };
  it('comes first only in a question round with work that has no price', () => {
    expect(priceBoxBeforeQuestions(round)).toBe(true);
    expect(priceBoxBeforeQuestions({ ...round, missing: 0 })).toBe(false);
    expect(priceBoxBeforeQuestions({ ...round, askFirst: false })).toBe(false);
  });
  it('never while a case choice asks the customer or waits for the craftsman', () => {
    expect(priceBoxBeforeQuestions({ ...round, caseAsk: true })).toBe(false);
    expect(priceBoxBeforeQuestions({ ...round, choiceWait: true })).toBe(false);
  });
  it('is a test-mode flag for email and WhatsApp', () => {
    expect(FEATURE_FLAGS.PRICE_GAP_FIRST.parts).toEqual(['email', 'whatsapp']);
  });
});
