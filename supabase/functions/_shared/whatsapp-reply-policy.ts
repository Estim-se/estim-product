// WhatsApp-only content guards; calculation and channel delivery remain separate.
export type ReplyMessage = { from: string; text: string };

export function whatsappReplyFocus(messages: ReplyMessage[]) {
  const latest = messages.filter(message => message.from === 'kund').at(-1)?.text.trim() ?? '';
  const pending = messages.filter(message => message.from !== 'kund')
    .flatMap(message => message.text.match(/[^.!?\n]*\?/g) ?? []).map(question => question.trim());
  return { latest, previousQuestions: [...new Set(pending)] };
}

export function whatsappPriceRelevant(latest: string): boolean {
  if (/(?:pris|kost(?:ar|nad)|hur mycket|vad blir|ROT|avdrag|offert|installera|byta|montera|lägga till|extra uttag)/i.test(latest)) return true;
  // An unrelated information question must not revive an old estimate, even if its totals changed.
  return !(/\?/.test(latest) || /^(?:har ni|är ni|kan jag|vilken|vilket|vilka|vem|var|när|hur|finns|skicka|visa)\b/i.test(latest));
}

function questionWords(text: string): Set<string> {
  return new Set((text.toLocaleLowerCase('sv').match(/[\p{L}\d]+/gu) ?? [])
    .map(word => word === 'byta' ? 'byte' : word)
    .filter(word => (word.length > 2 || /^\d+$/.test(word)) && !['kan', 'det', 'den', 'ska', 'som', 'och', 'att', 'har', 'hur', 'vilka', 'vilken', 'vill', 'alla', 'ett', 'med', 'för'].includes(word)));
}

// After the retry, any WhatsApp rule still broken needs a person: the draft is flagged for review, which also stops
// automatic sending (estim_prepare_auto_send refuses a draft that needs review and has warnings).
export function whatsappNeedsReview(problems: string[]): boolean {
  return problems.length > 0;
}

// A WhatsApp profile name is set by the customer and often is not a usable name ("Okänd kund", nicknames, emoji,
// company or family labels). Only a plain first name is used for the greeting; otherwise the reply greets without one.
const NOT_A_NAME = new Set(['okänd', 'kund', 'hej', 'info', 'admin', 'kontakt', 'privat', 'mamma', 'pappa', 'familjen', 'familj', 'whatsapp', 'user', 'test']);
export function reliableFirstName(name: string | null | undefined): string {
  const first = (name ?? '').trim().split(/\s+/)[0] ?? '';
  if (!/^\p{Lu}[\p{Ll}]+(?:-\p{Lu}[\p{Ll}]+)?$/u.test(first) || first.length < 2 || first.length > 20) return '';
  return NOT_A_NAME.has(first.toLocaleLowerCase('sv')) ? '' : first;
}

// Times, dates, availability and commitments. The reply declares each one with its basis; code checks the basis word
// for word against the conversation. Detecting a time phrase never rejects it by itself: it only requires a declaration.
export type Commitment = { quote: string; kind: 'kundens_onskemal' | 'forslag' | 'bekraftat'; evidence: string | null };
const TIME_OR_COMMITMENT = new RegExp([
  String.raw`\b(?:måndag|tisdag|onsdag|torsdag|fredag|lördag|söndag)(?:en|ar)?\b`,
  String.raw`\b(?:i\s?morgon|i\s?övermorgon|nästa vecka|i helgen|ikväll|i kväll|i eftermiddag|i förmiddag)\b`,
  String.raw`\bv(?:ecka|\.)\s?\d{1,2}\b`,
  String.raw`\b\d{1,2}\s(?:jan|feb|mar|apr|maj|jun|jul|aug|sep|okt|nov|dec)\p{L}*`,
  String.raw`\b\d{1,2}/\d{1,2}\b`,
  String.raw`\bkl(?:ockan|\.)?\s?\d{1,2}(?:[:.]\d{2})?\b`,
  String.raw`\b\d{1,2}:\d{2}\b`,
  String.raw`\b(?:kan (?:komma|börja|vara på plats|ta jobbet)|har (?:tid|en lucka)|ledig(?:a|t)? tid|bokat|bokar|bekräftar|leveranstid|startdatum)\b`,
].join('|'), 'iu');
const norm = (s: string) => s.toLocaleLowerCase('sv').replace(/\s+/g, ' ').trim();
const sentences = (text: string) => text.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);

export function whatsappCommitmentProblems(text: string, messages: ReplyMessage[], declared: unknown): string[] {
  const problems: string[] = [];
  const commitments = (Array.isArray(declared) ? declared : []).filter((c): c is Commitment =>
    !!c && typeof c === 'object' && typeof (c as Commitment).quote === 'string' && ['kundens_onskemal', 'forslag', 'bekraftat'].includes((c as Commitment).kind));
  const reply = norm(text);
  const said = (from: 'kund' | 'firma', evidence: string | null) => {
    const e = norm(evidence ?? '');
    return e.length >= 4 && messages.some(m => (from === 'kund' ? m.from === 'kund' : m.from !== 'kund') && norm(m.text).includes(e));
  };
  for (const c of commitments) {
    if (!c.quote.trim() || !reply.includes(norm(c.quote))) { problems.push('Åtagenderegel: varje angiven tid eller överenskommelse ska citera svaret ordagrant'); continue; }
    // A customer's wish is restated as a wish; a proposal or confirmation must already exist in what the firm sent.
    if (c.kind === 'kundens_onskemal' && !said('kund', c.evidence)) problems.push('Åtagenderegel: kundens önskade tid måste finnas i kundens meddelanden');
    if (c.kind === 'kundens_onskemal' && /\b(?:bokat|bekräftar|bekräftat|det är klart|ses (?:då|på))\b/i.test(c.quote)) problems.push('Åtagenderegel: bekräfta inte kundens önskade tid; säg att du återkommer');
    if (c.kind !== 'kundens_onskemal' && !said('firma', c.evidence)) problems.push('Åtagenderegel: lova inga tider, bokningar eller åtaganden som firman inte redan har skrivit i samtalet');
  }
  for (const s of sentences(text)) {
    if (TIME_OR_COMMITMENT.test(s) && !commitments.some(c => c.quote.trim() && norm(s).includes(norm(c.quote))))
      problems.push('Åtagenderegel: ange underlaget för varje tid, datum eller åtagande i commitments');
  }
  return [...new Set(problems)];
}

export function whatsappContentProblems(text: string, messages: ReplyMessage[], materialProductReference: unknown): string[] {
  const problems: string[] = [];
  const { previousQuestions } = whatsappReplyFocus(messages);
  for (const question of text.match(/[^.!?\n]*\?/g) ?? []) {
    const words = questionWords(question);
    if (previousQuestions.some(previous => {
      const oldWords = questionWords(previous);
      const common = [...words].filter(word => oldWords.has(word)).length;
      return words.size > 0 && (question.trim().toLowerCase() === previous.trim().toLowerCase() || common >= 2 && common / Math.min(words.size, oldWords.size) >= 0.75);
    })) problems.push('Samtalsregel: upprepa inte en fråga som firman redan ställt; låt den ligga');
  }
  const reference = typeof materialProductReference === 'string' ? materialProductReference.trim() : '';
  const exactProduct = reference.length >= 5 && /https?:\/\/\S+|(?=.*\p{L})(?=.*\d).{5,}/u.test(reference) &&
    messages.some(message => message.from === 'kund' && message.text.includes(reference));
  const claimsIncluded = /(?:\bmaterial(?:et)?\b[^.!?\n]{0,100}(?:ingår|inkluder|inkl\.|omfattas)|(?:ingår|inkluder|inkl\.|omfattar)[^.!?\n]{0,100}\bmaterial(?:et)?\b)/i.test(text);
  if (claimsIncluded && !exactProduct) problems.push('Materialregel: säg inte att material ingår utan exakt produkt angiven av kunden; priset bygger på standardmaterial från firmans prislista och dyrare produkter tillkommer');
  return problems;
}