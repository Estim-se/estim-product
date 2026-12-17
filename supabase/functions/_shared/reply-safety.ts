import { customerTimeAcknowledgement } from './customer-time-ack.ts';
// Shared automatic-reply policy, the same for every channel: is this reply, by its own content, a plain clarification
// question or a simple acknowledgement? The job's confidence (interpret-request) describes the job and its price, not
// the reply. A reply verified here may be sent automatically even when the confidence is "låg"
// (docs/channels/autoreply-reply-safety.sql); everything else keeps today's rule and waits for a person.
//
// The check is code only. It does not trust a type the model declares, and a question mark, a short text or a missing
// price is never enough: every sentence must be of a known harmless form, nothing in the text may read as advice, a
// commitment, a claim or a price, and the conversation must call for that kind of reply. Anything not recognised
// returns null, which means manual review.

export const REPLY_SAFETY_VERSION = 1;
export type SafeReplyKind = 'fraga' | 'kvittens';

export interface ReplySafetyInput {
  /** The draft exactly as it is saved. */
  text: string;
  /** The company signature the draft ends with. */
  signature: string;
  /** The customer's latest message. */
  latestCustomer: string;
  /** From the stored interpretation: only whether it asks for follow-up questions. */
  followUpQuestions: number;
  recommendedAction: string | null | undefined;
  /** Guard-rail problems left on the draft, attachments and documents: any of them means manual review. */
  warnings: number;
  needsReview: boolean;
  attachments: number;
  documents: number;
  /**
   * REPLY_DEFER_OK (read by the caller, never a channel argument): a sentence that only says the company will come back
   * ("Jag går igenom underlaget och återkommer med pris eller eventuella frågor.") counts as an acknowledgement, even
   * after a customer's question. It must name no time, day, date, booking or amount; anything else stays forbidden.
   */
  allowDefer?: boolean;
  customerTimeAck?: boolean;
}

const MAX_WORDS = 60;
const MAX_ACK_WORDS = 25;
const MAX_QUESTIONS = 2;

// Word beginnings that make a reply more than a question or a thank-you. A false hit only costs a manual approval.
const STARTS = [
  // price
  'kronor', 'gratis', 'kostnadsfri', 'rabatt', 'ingår', 'inklusive', 'exklusive', 'moms', 'billig', 'offert',
  // advice, rules, safety, claims
  'själv', 'borde', 'rekommender', 'rådgör', 'tips', 'måste', 'tillåt', 'kräv', 'behörig', 'auktoris', 'säker',
  'osäker', 'farlig', 'ofarlig', 'risk', 'garant', 'försäkr', 'certifi', 'godkän', 'laglig', 'olaglig', 'enligt',
  'brukar', 'lämplig', 'olämplig', 'bättre', 'enklast', 'normalt', 'vanligtvis', 'oftast', 'elsäkerhetsverket',
  'regler', 'föreskrift', 'ansvar', 'bygglov', 'asbest', 'bärande', 'tätskikt',
  // times, visits, commitments
  'kommer', 'boka', 'bokn', 'bekräft', 'lova', 'fixa', 'löser', 'ordna', 'utför', 'starta', 'börja', 'levere',
  'återkom', 'ringer', 'måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag', 'söndag', 'imorgon',
  'övermorgon', 'idag', 'ikväll', 'helgen', 'veckan', 'klockan', 'platsbesök', 'januari', 'februari', 'april',
  'augusti', 'september', 'oktober', 'november', 'december',
  // links
  'http', 'www',
];
const WORDS = [
  'kr', 'pris', 'priset', 'dyr', 'dyrt', 'bör', 'råd', 'rådet', 'lag', 'lagen', 'bäst', 'bästa', 'ses', 'kl', 'klar',
  'klart', 'klara', 'mars', 'maj', 'juni', 'juli', 'vecka', 'tid', 'tider', 'tiden', 'lucka', 'ledig', 'lediga',
];
const PHRASES = [
  'behöver inte', 'behövs inte', 'får inte', 'får ni', 'får du', 'går bra', 'inga problem', 'inget problem',
  'det räcker', 'ska ni', 'ska du', 'ska vi', 'kan vi', 'vi kan', 'jag kan', 'i morgon', 'i dag', 'i kväll',
  'nästa vecka', 'på plats', 'hör av oss', 'hör av mig', 'fast pris',
];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const FORBIDDEN = new RegExp(
  `(?<![\\p{L}])(?:(?:${STARTS.map(esc).join('|')})|(?:${[...WORDS, ...PHRASES].map((p) => esc(p).replace(/ /g, '\\s+')).join('|')})(?![\\p{L}]))`,
  'iu',
);
// Digits cover amounts, dates, clock times, quantities and phone numbers in one rule.
const STRUCTURED = /[\d@]|:-|\/\//u;

const NOUN = '(?:meddelande|meddelandet|mejl|mejlet|mail|mailet|svar|svaret|förfrågan|bild|bilden|bilder|bilderna|foto|fotot|foton|fotona|uppgifter|uppgifterna|information|informationen|mått|måtten)';
const POSS = '(?:ditt|ert|din|er|dina|era)';
const GREETING = /^(?:hej|hejsan|hallå|god morgon|god kväll)(?:\s+\p{L}+(?:-\p{L}+)?)?\s*(?:[,!.]+\s*|$)/iu;
const CLOSING = /^(?:med vänliga hälsningar|vänliga hälsningar|hälsningar|mvh)$/u;
const ACK = [
  new RegExp(`^tack(?: så mycket)?(?: för (?:${POSS} )?${NOUN})?$`, 'u'),
  new RegExp(`^tack(?: så mycket)? för att (?:du|ni) (?:hörde|hör) av (?:dig|er)$`, 'u'),
  new RegExp(`^(?:vi|jag) har (?:tagit emot|fått) (?:${POSS} )?${NOUN}$`, 'u'),
  /^(?:tack,? )?(?:det är )?noterat$/u,
];
// Coming back without a time: the only forms REPLY_DEFER_OK lets through. Each is checked whole, before the forbidden
// words, so "pris" or "återkommer" inside them is allowed while the same words anywhere else still stop the reply.
const DEFER_WHAT = '(?:pris|priset|ett pris|prisuppgift|offert|offerten|en offert|besked|svar|ett svar|underlag|nästa steg)';
const DEFER_MORE = `(?: (?:och|eller) (?:eventuella |ev\\. )?(?:frågor|följdfrågor|${DEFER_WHAT}))?`;
const DEFER_REVIEW = '(?:går igenom|tittar på|räknar på|ser över) (?:underlaget|det|förfrågan|ditt meddelande|era uppgifter|uppgifterna)';
const DEFER = [
  new RegExp(`^(?:tack,? )?nu har (?:jag|vi) (?:allt|det) (?:jag|vi) behöver$`, 'u'),
  new RegExp(`^(?:jag|vi) ${DEFER_REVIEW} och (?:återkommer|hör av (?:mig|oss))(?: med ${DEFER_WHAT}${DEFER_MORE})?$`, 'u'),
  new RegExp(`^(?:jag|vi) (?:återkommer|hör av (?:mig|oss))(?: med ${DEFER_WHAT}${DEFER_MORE})?(?: (?:när|så snart) (?:jag|vi) (?:har )?(?:gått igenom|tittat på|räknat på|sett över) (?:underlaget|det|förfrågan))?$`, 'u'),
];

const LEAD_IN = [
  /^för att (?:kunna )?(?:hjälpa (?:dig|er)|förstå (?:jobbet|uppdraget)|räkna på (?:det|jobbet|uppdraget)) behöver (?:vi|jag) (?:veta|få veta) lite mer$/u,
  /^(?:vi|jag) behöver (?:veta|få veta) lite mer(?: om (?:jobbet|uppdraget|arbetet))?$/u,
  /^(?:vi|jag) har (?:en|ett par|några|två) (?:fråga|frågor|följdfråga|följdfrågor)(?: först)?$/u,
];
const SEND = '(?:skicka|bifoga|ta|berätta|beskriva|säga|ange|mäta)';
const QUESTION = new RegExp(
  '^(?:och |samt |men )?(?:' + [
    'vad', 'vilken', 'vilket', 'vilka', 'hur', 'ungefär hur', 'var', 'vem', 'när',
    'är det', 'är den', 'är de', 'är ni', 'är du', 'har ni', 'har du', 'finns det', 'gäller det',
    'rör det sig om', 'handlar det om', 'vet ni', 'vet du', 'vill ni', 'vill du', 'önskar ni', 'önskar du',
    'äger ni', 'äger du', 'bor ni', 'bor du', 'behöver ni', 'behöver du', 'ska det', 'ska den', 'ska de',
    `kan ni ${SEND}`, `kan du ${SEND}`,
  ].join('|') + ')(?![\\p{L}])[^?]*\\?$',
  'u',
);
// A customer who asks or requests something needs an answer, not a thank-you.
const CUSTOMER_ASKS = /\?|(?<![\p{L}])(?:kan (?:ni|du|vi|jag)|går det|skulle (?:ni|du)|vill (?:ni|du)|boka|avboka|ångra|reklam|klag|pris|kosta|offert|när)/iu;

/** The reply with the company signature taken out. Text after the signature stays and is checked like the rest. */
function body(text: string, signature: string): string {
  const b = text.trim();
  const sig = signature.trim();
  const at = sig ? b.lastIndexOf(sig) : -1;
  const rest = at >= 0 ? `${b.slice(0, at)}\n${b.slice(at + sig.length)}` : b;
  return rest.replace(/\s*\/\s*$/, '').trim();
}

/**
 * 'fraga' for a plain clarification question, 'kvittens' for a simple acknowledgement, otherwise null. Null is the
 * default for anything that cannot be verified, and null means the draft waits for a person as it does today.
 */
export function verifiedReplyKind(input: ReplySafetyInput): SafeReplyKind | null {
  if (input.needsReview || input.warnings > 0 || input.attachments > 0 || input.documents > 0) return null;
  if (typeof input.text !== 'string' || typeof input.signature !== 'string') return null;
  const whole = body(input.text, input.signature);
  // REPLY_DEFER_OK: whole "come back" sentences are taken out before the checks; each still counts as an acknowledgement.
  let deferrals = 0;
  const b = input.allowDefer
    ? whole.split(/(?<=[.!?])\s+|\n+/).filter((part, i) => {
      const low = (i === 0 ? part.trim().replace(GREETING, '') : part.trim()).toLocaleLowerCase('sv').replace(/\s+/g, ' ').replace(/[.!,]+$/, '').trim();
      if (!DEFER.some((r) => r.test(low)) && !(input.customerTimeAck && customerTimeAcknowledgement(low, [{ from: 'kund', text: input.latestCustomer }]))) return true;
      deferrals++;
      return false;
    }).join('\n')
    : whole;
  if (!b && deferrals === 0) return null;
  if (STRUCTURED.test(b) || FORBIDDEN.test(b)) return null;
  if (b.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length > MAX_WORDS) return null;

  let questions = 0, acks = deferrals, words = 0;
  const parts = b.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    let s = parts[i]!;
    if (i === 0) s = s.replace(GREETING, '');
    if (!s) continue;
    const low = s.toLocaleLowerCase('sv').replace(/\s+/g, ' ');
    if (low.endsWith('?')) {
      if (!QUESTION.test(low)) return null;
      questions++;
      continue;
    }
    const plain = low.replace(/[.!,]+$/, '').trim();
    if (!plain || CLOSING.test(plain)) continue;
    words += plain.split(' ').length;
    if (ACK.some((r) => r.test(plain))) { acks++; continue; }
    if (LEAD_IN.some((r) => r.test(plain))) continue;
    return null;
  }

  if (questions > MAX_QUESTIONS) return null;
  if (questions > 0) {
    // A question is only "clarification" when the interpretation itself asks for follow-up questions.
    return input.followUpQuestions > 0 || input.recommendedAction === 'fragor' ? 'fraga' : null;
  }
  if (acks === 0 || words > MAX_ACK_WORDS) return null;
  // Coming back is an answer to a question too: it promises nothing but a reply.
  if (deferrals > 0) return 'kvittens';
  return CUSTOMER_ASKS.test(input.latestCustomer ?? '') ? null : 'kvittens';
}
