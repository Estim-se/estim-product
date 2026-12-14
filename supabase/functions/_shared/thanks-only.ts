// A customer who only thanks or confirms (flag THANKS_NO_REPLY, parts email and whatsapp; docs/feature-flags.md).
// "Tack!", "Toppen, tack!", "Okej, låter bra" need no new reply: when a draft was waiting, write-reply then calls no
// model and puts it back (_shared/person-draft.ts), with nothing shown to the craftsman about it. Two layers must both
// say so, and either one being unsure means today's normal flow:
//
// 1. interpret-request asks the model (only with the flag on for the thread's channel) for reply_needed, with the
//    customer's own words as evidence; code keeps the answer only when the evidence is written in the latest message.
// 2. thanksOnly below, code only: the latest customer message, without quoted text, greeting, sign-off, the customer's
//    own name, emoji and punctuation, consists only of thanks or confirmation words, has no question mark, no digits,
//    no request sentence and at most 30 words, and the company wrote the message before it without asking anything.
//    What follows a sign-off must look like a signature and may carry no digit, request or blocked word either, so a
//    time, a date or an errand after "Mvh" is a normal message.
//
// The words are an allowlist: any word not listed ("när", "kan", "men", "också", "ändra", "boka", a name of a job...)
// makes it a normal message. A missed question costs more than an unneeded draft, so the lists only grow with care.
// No Deno or browser APIs, so the Edge Functions and the app's tests share it.
import { requestSentences } from './whatsapp-reply-policy.ts';
import { stripQuoted } from './mail-quote.ts';

export const REPLY_NEEDED_FIELD = 'reply_needed';
export type ThanksReason = 'tack' | 'bekraftelse';
/** What interpret-request stores in the interpretation, bound to the customer message it judged. */
export interface ReplyNeeded { needed: boolean; reason: ThanksReason | null; evidence: string; message_id: string }

export const REPLY_NEEDED_RULE = `BEHÖVS ETT NYTT SVAR (reply_needed):
- needed: false bara när kundens senaste meddelande enbart tackar (reason "tack") eller enbart bekräftar något utan att be om något (reason "bekraftelse"), t.ex. "Tack!", "Toppen, tack!" eller "Okej, låter bra".
- needed: true så fort meddelandet också innehåller en fråga, en önskan, en ändring, ett tillägg, ett nytt jobb, en tid, ett antal, ett "men" eller något annat firman behöver svara på. Är du osäker: needed: true.
- evidence: kundens egna ord, ordagrant ur det senaste meddelandet, som visar att det bara är ett tack eller en bekräftelse. reason: null när needed är true.`;

/** The interpretation tool with the extra field; the original tool object is not changed. */
export function withReplyNeeded<T extends { input_schema: Record<string, unknown> }>(tool: T): T {
  const properties = (tool.input_schema['properties'] ?? {}) as Record<string, unknown>;
  const required = Array.isArray(tool.input_schema['required']) ? tool.input_schema['required'] as string[] : [];
  return {
    ...tool,
    input_schema: {
      ...tool.input_schema,
      properties: {
        ...properties,
        [REPLY_NEEDED_FIELD]: {
          type: 'object',
          description: 'Om kundens senaste meddelande behöver ett nytt svar från firman.',
          properties: {
            needed: { type: 'boolean', description: 'false bara för ett rent tack eller en ren bekräftelse; true annars och vid osäkerhet.' },
            reason: { type: ['string', 'null'], enum: ['tack', 'bekraftelse', null], description: 'tack eller bekräftelse när needed är false, annars null.' },
            evidence: { type: 'string', description: 'Kundens egna ord ordagrant ur det senaste meddelandet.' },
          },
          required: ['needed', 'reason', 'evidence'],
        },
      },
      required: [...required, REPLY_NEEDED_FIELD],
    },
  };
}

/** The tool unchanged (the same object) when `on` is false, so the flag off sends exactly today's tool. */
export function withReplyNeededIf<T extends { input_schema: Record<string, unknown> }>(on: boolean, tool: T): T {
  return on ? withReplyNeeded(tool) : tool;
}

const EMOJI = /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200D|\uFE0F|\u20E3/gu;
const EMOTICON = /(?:^|\s)[:;=]-?[)(DPp]+(?=\s|$)/g;
/** Lower case, letters and digits only, single spaces: for comparing the model's evidence with the message. */
const plain = (text: string) => text.normalize('NFC').replace(EMOJI, ' ').toLocaleLowerCase('sv')
  .replace(/[^\p{L}\d]+/gu, ' ').trim();

type Msg = { id?: string; from: string; text: string };
const latestCustomer = (messages: readonly Msg[]) => {
  const last = messages.at(-1);
  return last && last.from === 'kund' ? last : null;
};

/**
 * The model's answer as stored, or null when it is missing, malformed or its evidence is not written in the latest
 * customer message (null means unsure, i.e. today's flow).
 */
export function replyNeededAnswer(raw: unknown, messages: readonly Msg[]): ReplyNeeded | null {
  const latest = latestCustomer(messages);
  if (!latest || typeof latest.id !== 'string') return null;
  const field = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)[REPLY_NEEDED_FIELD] : null;
  if (!field || typeof field !== 'object' || Array.isArray(field)) return null;
  const { needed, reason, evidence } = field as Record<string, unknown>;
  if (typeof needed !== 'boolean') return null;
  if (needed) return { needed: true, reason: null, evidence: typeof evidence === 'string' ? evidence.slice(0, 300) : '', message_id: latest.id };
  if (reason !== 'tack' && reason !== 'bekraftelse') return null;
  if (typeof evidence !== 'string' || evidence.length > 300) return null;
  const said = plain(evidence);
  if (!said || !` ${plain(latest.text)} `.includes(` ${said} `)) return null;
  return { needed: false, reason, evidence, message_id: latest.id };
}

// Words that make a message something to answer. They are not in the allowlist either; listed so the intent is
// written down and a later addition to the allowlist cannot let them through.
const BLOCKED = new Set([
  'när', 'kan', 'kunde', 'vill', 'ville', 'behöver', 'behövs', 'men', 'också', 'även', 'ändra', 'ändring', 'lägga', 'till',
  'boka', 'bokar', 'avboka', 'undrar', 'fråga', 'frågor', 'hur', 'vad', 'var', 'vilken', 'vilket', 'vilka', 'varför',
  'kostar', 'pris', 'priset', 'går', 'skulle', 'ska', 'inte', 'ej', 'nej', 'ja', 'gärna', 'tyvärr', 'istället', 'dock',
  'fast', 'förutom', 'dessutom', 'mer', 'byta', 'flytta', 'senare', 'tidigare', 'idag', 'imorgon', 'vecka', 'kl',
]);
/** Words that carry the thanks. */
const THANKS = new Set(['tack', 'tacka', 'tackar', 'tackas', 'jättetack', 'tusentack', 'tacksam', 'tacksamma', 'uppskattat']);
/** Words that carry a plain confirmation; only allowed when the company asked nothing in its last message. */
const CONFIRM = new Set([
  'okej', 'ok', 'okay', 'oki', 'perfekt', 'toppen', 'kanon', 'kanonbra', 'utmärkt', 'super', 'superbra', 'jättebra',
  'toppenbra', 'bra', 'fint', 'finfint', 'strålande', 'härligt', 'underbart', 'fantastiskt', 'grymt', 'uppfattat',
  'noterat', 'låter', 'kul', 'trevligt', 'självklart', 'absolut', 'klart', 'visst',
]);
/** Words that may stand around them. */
const FILLER = new Set([
  'tusen', 'stort', 'stora', 'varmt', 'hjärtligt', 'så', 'mycket', 'jättemycket', 'väldigt', 'otroligt', 'verkligen',
  'för', 'det', 'detta', 'er', 'ert', 'era', 'din', 'ditt', 'dina', 'dig', 'snabbt', 'snabb', 'snabba', 'svar', 'svaret',
  'svaren', 'återkoppling', 'återkopplingen', 'besked', 'beskedet', 'hjälp', 'hjälpen', 'info', 'infon', 'information',
  'informationen', 'offert', 'offerten', 'då', 'vi', 'jag', 'väntar', 'på', 'ser', 'fram', 'emot', 'mot', 'att', 'höra',
  'från', 'igen', 'allt', 'är', 'ju', 'och', 'hej', 'hejsan', 'hejdå', 'senast',
]);
// "Offert tack" and "Svar tack" mean "please": such a noun counts only after "för" or "på" ("tack för svaret",
// "väntar på offerten") within three words, and "snabbt"/"snabb" only before such a noun.
const NOUNS = new Set(['svar', 'svaret', 'svaren', 'återkoppling', 'återkopplingen', 'besked', 'beskedet', 'hjälp', 'hjälpen',
  'info', 'infon', 'information', 'informationen', 'offert', 'offerten']);
const QUICK = new Set(['snabbt', 'snabb', 'snabba']);
const MAX_WORDS = 30;

/** Word order and noun rules that keep "please" requests and verb-first questions ("Är det okej") out. */
function wordOrderOk(words: readonly string[]): boolean {
  if ((words[0] === 'är' || words[0] === 'låter') && words[1] === 'det') return false;
  return words.every((w, i) => {
    if (NOUNS.has(w)) return words.slice(Math.max(0, i - 3), i).some((p) => p === 'för' || p === 'på');
    if (QUICK.has(w)) return NOUNS.has(words[i + 1] ?? '');
    return true;
  });
}

// A sign-off ends the message text; what follows is the signature block (name, company, address).
const CLOSING = /(?:^|[\s,.!])(?:mvh|m\.v\.h\.?|med vänliga hälsningar|med vänlig hälsning|vänliga hälsningar|vänlig hälsning|bästa hälsningar|varma hälsningar|hälsningar|kram|skickat från min|sent from my)(?![\p{L}])/iu;
const SLASH_NAME = /(?:^|\s)\/{1,2}\s*\p{L}[\p{L}\s.-]{0,40}$/u;
const GREETING = /^(?:hej hej|hejsan|hallå|god morgon|godmorgon|god kväll|tjena|hej)(?:\s+\p{Lu}[\p{L}-]*)?\s*[,!.:\n]+\s*/u;
const WELL_WISHES = /(?<![\p{L}])ha (?:det|en) (?:så )?(?:bra|gott|fin|fint|trevlig|skön|härlig)(?: (?:dag|kväll|helg|vecka|jul|sommar))?(?![\p{L}])/giu;
// The mail program's own line under a signature is not the customer's words.
const SENT_FROM = /^[ \t]*(?:skickat från min|sent from my)[^\n]*$/gim;
/** A signature line holds capitalised words (a name, a title, a company), a few lower-case company words, symbols, or
 * an e-mail or web address. Nothing else: a sentence after the sign-off is a normal message. */
const SIGNATURE_LOWERCASE = new Set(['ab', 'hb', 'kb', 'as', 'aps', 'och', 'av', 'för', 'i', 'på', 'via']);
const SIGNATURE_ADDRESS = /^\S+@\S+$|^(?:www\.|https?:\/\/)\S+$/i;
const signatureLine = (line: string) => line.split(/\s+/).every((w) => SIGNATURE_ADDRESS.test(w)
  || SIGNATURE_LOWERCASE.has(w.toLocaleLowerCase('sv')) || !/\p{L}/u.test(w) || w.charAt(0) === w.charAt(0).toLocaleUpperCase('sv'));
/** The customer's own name is not counted, here or in the message. */
const withoutName = (text: string, customerName: string | null | undefined) => {
  let out = text;
  for (const part of (customerName ?? '').split(/\s+/).filter((p) => p.length >= 2)) {
    out = out.replace(new RegExp(`(?<![\\p{L}])${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'giu'), ' ');
  }
  return out;
};
// The company's own invitation to get in touch is not a question the customer must answer.
const INVITATION = /(?:(?:har|om) (?:du|ni) (?:några |fler |andra |ytterligare )?(?:frågor|funderingar))|(?:hör (?:gärna )?av (?:dig|er))|(?:tveka inte)/iu;

/** True when the company's message asks the customer something (a question or a request), not counting invitations. */
export function companyAsked(text: string): boolean {
  return requestSentences(text).some((s) => !INVITATION.test(s));
}

/**
 * What follows a sign-off must be a signature: at most six short lines that look like one (see signatureLine), with no
 * digit, request sentence or blocked word. A phone number or an address has digits, so a signature with them makes a
 * normal message; that is the price of never taking a time or a date for a signature.
 */
function signatureOnly(tail: string, customerName: string | null | undefined): boolean {
  if (/\d/u.test(tail) || requestSentences(tail).length) return false;
  if ((plain(tail).match(/\p{L}+/gu) ?? []).some((w) => BLOCKED.has(w))) return false;
  // The mail program's whole line goes first: the closing words are only the start of it.
  const body = withoutName(tail.replace(SENT_FROM, ' ').replace(CLOSING, ' ').replace(WELL_WISHES, ' '), customerName);
  const lines = body.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.length <= 6 && lines.every((l) => l.split(/\s+/).length <= 8 && signatureLine(l));
}

/**
 * Code guard: true only when the latest message is the customer's, the one before it the company's (vv or ai) asking
 * nothing, and the customer's message is only thanks or a plain confirmation. `customerName` is removed from the text.
 */
export function thanksOnly(messages: readonly Msg[], customerName?: string | null): boolean {
  const latest = latestCustomer(messages);
  const before = messages.at(-2);
  if (!latest || !before || (before.from !== 'vv' && before.from !== 'ai')) return false;
  if (companyAsked(before.text)) return false;
  const text = stripQuoted(latest.text.replace(/\r\n?/g, '\n'));
  if (!text || /[?？]/u.test(text)) return false;

  // Message and signature block.
  const cut = text.search(CLOSING);
  const main = (cut >= 0 ? text.slice(0, cut) : text).trim().replace(SLASH_NAME, '').replace(GREETING, '').replace(WELL_WISHES, ' ');
  if (cut >= 0 && !signatureOnly(text.slice(cut), customerName)) return false;
  const body = withoutName(main.replace(EMOJI, ' ').replace(EMOTICON, ' '), customerName);
  if (/\d/u.test(body) || requestSentences(body).length) return false;

  const words = body.toLocaleLowerCase('sv').match(/\p{L}+/gu) ?? [];
  if (!words.length || words.length > MAX_WORDS) return false;
  if (words.some((w) => BLOCKED.has(w) || !(THANKS.has(w) || CONFIRM.has(w) || FILLER.has(w)))) return false;
  return wordOrderOk(words) && words.some((w) => THANKS.has(w) || CONFIRM.has(w));
}

/**
 * Both layers agree: the stored answer says no reply is needed for exactly the latest customer message, and the code
 * guard says so too. Anything else (flag off, missing or stale answer, a different message) is false.
 */
export function thanksAgreed(interpretation: unknown, messages: readonly Msg[], customerName?: string | null): boolean {
  const latest = latestCustomer(messages);
  const stored = interpretation && typeof interpretation === 'object' ? (interpretation as Record<string, unknown>)[REPLY_NEEDED_FIELD] : null;
  if (!latest || !stored || typeof stored !== 'object') return false;
  const answer = stored as Partial<ReplyNeeded>;
  if (answer.needed !== false || answer.message_id !== latest.id) return false;
  if (answer.reason !== 'tack' && answer.reason !== 'bekraftelse') return false;
  return thanksOnly(messages, customerName);
}
