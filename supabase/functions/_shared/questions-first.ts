// Questions before price (flag QUESTIONS_FIRST, parts email and whatsapp; docs/feature-flags.md). The first step of
// "Autosvar: underlag före pris": while the interpretation still has price-deciding questions, the reply only asks
// them. It carries no amount and no attached quote, so the price guard (estim_autoreply_block_reason) does not stop
// it and reply safety (_shared/reply-safety.ts) can verify it as a plain question: with automatic replies on for the
// channel it may go out during the day. When the questions are answered, or after QUESTION_ROUNDS company replies,
// the reply gives the price as today and waits for the craftsman. No imports, so the app's tests run it too.
//
// The guards are not changed: amounts, attached quotes, times and promises still keep a draft for a person.

/** At most this many company replies are spent on questions before the price is given anyway. */
export const QUESTION_ROUNDS = 2;

/** With the question list: after this many company replies a person takes over even if questions remain. */
export const QUESTION_SAFETY_ROUNDS = 4;

type Msg = { from: string; text: string };

/** Company replies (a person or the AI) after the customer's first message. */
export function companyReplies(messages: Msg[]): number {
  const first = messages.findIndex(m => m.from === 'kund');
  if (first < 0) return 0;
  return messages.slice(first + 1).filter(m => m.from === 'vv' || m.from === 'ai').length;
}

/**
 * True when this reply should only ask: the flag is on for the channel, the interpretation lists price-deciding
 * follow-up questions (or recommends questions), and fewer than QUESTION_ROUNDS company replies have been sent.
 */
export function questionsFirst(input: { on: boolean; followUps: number; recommended?: string | null; messages: Msg[]; listDone?: boolean | null }): boolean {
  if (!input.on) return false;
  // With the question list (QUESTION_LIST on for the channel): ask until every listed question is answered, unknown or
  // settled as unanswered, with QUESTION_SAFETY_ROUNDS as the last stop; a person then takes over.
  if (input.listDone === true) return false;
  if (input.listDone === false) return companyReplies(input.messages) < QUESTION_SAFETY_ROUNDS;
  if (input.followUps <= 0 && input.recommended !== 'fragor') return false;
  return companyReplies(input.messages) < QUESTION_ROUNDS;
}

/**
 * The reply never says how many questions or things it asks: the question list can add more in the next message, so a
 * count is wrong as soon as it is written. Shared by the price line here and by the list's own block
 * (_shared/question-list.ts), so the two prompts cannot drift apart.
 */
export const NO_QUESTION_COUNT_RULE = 'Säg aldrig hur många frågor eller saker det handlar om (inte "två saker", "ett par frågor" eller "några frågor"); skriv i stället till exempel "För att kunna räkna på det här behöver vi veta lite mer:"';

/** The price line in write-reply's context while only questions are asked. */
export const QUESTIONS_FIRST_PRICE_LINE = 'FRÅGA FÖRST: Ge inga belopp, ingen prisuppskattning och nämn ingen offert i det här svaret. '
  + 'Ställ bara de prisavgörande följdfrågor som fortfarande är obesvarade (högst tre om det behövs, helst två; finns FRÅGELISTA gäller den), kort och vänligt. '
  + `${NO_QUESTION_COUNT_RULE} `
  + 'Frågar kunden om pris: säg att priset beror på svaren och att det kommer när de är klara. '
  + 'Nämn inga tider, inget platsbesök och lova inget.';

/** The facts line while only questions are asked: the quote exists but no amount may be used yet. */
export const QUESTIONS_FIRST_FACTS_LINE = 'FAKTA: Inga belopp i det här svaret.';

/** The problem write-reply's check returns when an amount slipped in anyway. */
export const QUESTIONS_FIRST_PROBLEM = 'Fråga först: inga belopp ännu, ställ bara de prisavgörande frågorna';

/**
 * PRICE_GAP_FIRST (plan item 19): whether the price box may come before the questions. Only in a question round that
 * would otherwise hide work without a price, and never while a case choice asks or waits.
 */
export function priceBoxBeforeQuestions(input: { askFirst: boolean; caseAsk: boolean; choiceWait: boolean; missing: number }): boolean {
  return input.askFirst && !input.caseAsk && !input.choiceWait && input.missing > 0;
}
