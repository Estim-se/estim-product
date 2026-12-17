// WhatsApp-only content guards; calculation and channel delivery remain separate.
export type ReplyMessage = { from: string; text: string };

// A request is a question or a sentence asking the customer for something ("Skicka gärna modellnamnet."), with or
// without a question mark.
const REQUEST = /(?:^|[^\p{L}])(?:skicka gärna|skicka|berätta|meddela|ange|uppge|bifoga|ta (?:en )?bild|fota|kontrollera|kolla|jag behöver (?:veta|få)|vi behöver (?:veta|få)|hör av dig med|vill du|kan du|har du|vet du)(?![\p{L}])/iu;
export function requestSentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(s => s && (s.endsWith('?') || REQUEST.test(s)));
}

export function whatsappReplyFocus(messages: ReplyMessage[]) {
  const latest = messages.filter(message => message.from === 'kund').at(-1)?.text.trim() ?? '';
  const pending = messages.filter(message => message.from !== 'kund').flatMap(message => requestSentences(message.text));
  return { latest, previousQuestions: [...new Set(pending)] };
}

export function whatsappPriceRelevant(latest: string): boolean {
  if (/(?:pris|kost(?:ar|nad)|hur mycket|vad blir|ROT|avdrag|offert|installera|byta|montera|lägga till|extra uttag)/i.test(latest)) return true;
  // An unrelated information question must not revive an old estimate, even if its totals changed.
  return !(/\?/.test(latest) || /^(?:har ni|är ni|kan jag|vilken|vilket|vilka|vem|var|när|hur|finns|skicka|visa)\b/i.test(latest));
}

/** True when two questions ask the same thing (same text, or mostly the same words). Shared with the question list. */
export function sameQuestion(question: string, previous: string): boolean {
  const words = questionWords(question);
  const oldWords = questionWords(previous);
  const common = [...words].filter(word => oldWords.has(word)).length;
  return words.size > 0 && (question.trim().toLowerCase() === previous.trim().toLowerCase() || common >= 2 && common / Math.min(words.size, oldWords.size) >= 0.75);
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
  // "kan komma att" is the future, never a time the company could come: the reply has to write "Olika faktorer kan
  // komma att ändra produkter och priser." whenever it names a price (REPLY_MATERIAL_RULE).
  String.raw`\b(?:kan (?:komma(?! att)|börja|vara på plats|ta jobbet)|har (?:tid|en lucka)|ledig(?:a|t)? tid|bokat|bokar|bekräftar|leveranstid|startdatum)\b`,
].join('|'), 'iu');
const norm = (s: string) => s.toLocaleLowerCase('sv').replace(/\s+/g, ' ').trim();
const sentences = (text: string) => text.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);

// The evidence must MEAN what the reply claims, read in its own sentence of the source message:
//   - a customer's wish: a sentence of the customer's;
//   - a proposal: a firm sentence that proposes (or confirms);
//   - a confirmation: a firm sentence that explicitly confirms, is not negated and is not a question. A time the firm
//     merely mentions, a firm proposal, or the customer accepting a proposal is never a confirmation.
// Every time in the reply's quote (weekday, date, clock time, relative day) must appear in that same sentence, and the
// evidence must be a real excerpt (at least 12 characters and three words), not a fragment such as "kl 8".
const CONFIRMED = /(?:^|[^\p{L}])(?:bokat|bokad|bokade|bekräftar|bekräftat|bekräftad|det är klart|då ses vi|vi ses|då kommer vi|vi kommer (?:då|på|kl))(?![\p{L}])/iu;
const PROPOSED = /(?:^|[^\p{L}])(?:förslag|föreslår|föreslog|passar det|om det passar|skulle det|går det|kan vi komma|vi kan komma|kan komma|har tid|ledig)(?![\p{L}])/iu;
const NEGATED = /(?:^|[^\p{L}])(?:inte|ej|ingen|inget|avbokat|avbokad|inställt|ställa in|flyttat|flytta)(?![\p{L}])/iu;
const TIME_TOKEN = /(?<![\p{L}\d])(?:(?:måndag|tisdag|onsdag|torsdag|fredag|lördag|söndag)(?:en)?|i\s?övermorgon|i\s?morgon|nästa vecka|i helgen|i\s?kväll|förmiddag(?:en)?|eftermiddag(?:en)?|januari|februari|mars|april|maj|juni|juli|augusti|september|oktober|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|okt|nov|dec|\d{1,2}(?:[:.]\d{2})?)(?![\p{L}\d])/giu;
function timeTokens(s: string): Set<string> {
  return new Set([...norm(s).matchAll(TIME_TOKEN)].map(([t]) => {
    if (/^\d/.test(t)) { const [h, m] = t.split(/[:.]/); return m && m !== '00' ? `${Number(h)}:${m}` : String(Number(h)); }
    if (/^(?:jan|feb|mar|apr|maj|jun|jul|aug|sep|okt|nov|dec)/.test(t)) return t.slice(0, 3);
    return t.replace(/\s/g, '').replace(/(dag|middag)en$/, '$1');
  }));
}
function grounding(c: Commitment, messages: ReplyMessage[]): string | null {
  const e = norm(c.evidence ?? '');
  if (e.length < 12 || e.split(' ').length < 3) return 'Åtagenderegel: underlaget är för kort eller saknas; citera hela meningen ur samtalet';
  const customer = c.kind === 'kundens_onskemal';
  // Firm evidence is what a person at the firm sent (vv: manual or approved). An automatic AI reply is never evidence.
  const contexts = messages.filter(m => customer ? m.from === 'kund' : m.from === 'vv')
    .flatMap(m => { const all = norm(m.text); if (!all.includes(e)) return []; const own = sentences(m.text).map(norm).filter(s => s.includes(e)); return own.length ? own : [all]; });
  const wanted = timeTokens(c.quote);
  const timed = contexts.filter(s => { const have = timeTokens(s); return [...wanted].every(t => have.has(t)); });
  if (!timed.length) return customer ? 'Åtagenderegel: kundens önskade tid måste finnas i kundens meddelanden'
    : 'Åtagenderegel: lova inga tider, bokningar eller åtaganden som firman inte redan har skrivit i samtalet';
  if (c.kind === 'bekraftat' && !timed.some(s => CONFIRMED.test(s) && !NEGATED.test(s) && !s.trim().endsWith('?')))
    return 'Åtagenderegel: en nämnd eller föreslagen tid är ingen bekräftelse; bekräfta bara det firman uttryckligen har bekräftat';
  if (c.kind === 'forslag' && !timed.some(s => PROPOSED.test(s) || CONFIRMED.test(s)))
    return 'Åtagenderegel: firman har inte föreslagit den tiden; säg att du stämmer av och återkommer';
  return null;
}

export function whatsappCommitmentProblems(text: string, messages: ReplyMessage[], declared: unknown, acknowledged?: (sentence: string) => boolean): string[] {
  const problems: string[] = [];
  const commitments = (Array.isArray(declared) ? declared : []).filter((c): c is Commitment =>
    !!c && typeof c === 'object' && typeof (c as Commitment).quote === 'string' && ['kundens_onskemal', 'forslag', 'bekraftat'].includes((c as Commitment).kind));
  const reply = norm(text);
  for (const c of commitments) {
    if (acknowledged?.(c.quote)) continue;
    if (!c.quote.trim() || !reply.includes(norm(c.quote))) { problems.push('Åtagenderegel: varje angiven tid eller överenskommelse ska citera svaret ordagrant'); continue; }
    if (c.kind === 'kundens_onskemal' && CONFIRMED.test(c.quote)) problems.push('Åtagenderegel: bekräfta inte kundens önskade tid; säg att du återkommer');
    const ground = grounding(c, messages);
    if (ground) problems.push(ground);
  }
  for (const s of sentences(text)) {
    if (acknowledged?.(s)) continue;
    if (TIME_OR_COMMITMENT.test(s) && !commitments.some(c => c.quote.trim() && norm(s).includes(norm(c.quote))))
      problems.push('Åtagenderegel: ange underlaget för varje tid, datum eller åtagande i commitments');
  }
  return [...new Set(problems)];
}

export function whatsappContentProblems(text: string, messages: ReplyMessage[], materialProductReference: unknown): string[] {
  const problems: string[] = [];
  const { previousQuestions } = whatsappReplyFocus(messages);
  for (const question of requestSentences(text)) {
    if (previousQuestions.some(previous => sameQuestion(question, previous))) problems.push('Samtalsregel: upprepa inte en fråga som firman redan ställt; låt den ligga');
  }
  const reference = typeof materialProductReference === 'string' ? materialProductReference.trim() : '';
  const exactProduct = reference.length >= 5 && /https?:\/\/\S+|(?=.*\p{L})(?=.*\d).{5,}/u.test(reference) &&
    messages.some(message => message.from === 'kund' && message.text.includes(reference));
  const claimsIncluded = /(?:\bmaterial(?:et)?\b[^.!?\n]{0,100}(?:ingår|inkluder|inkl\.|omfattas)|(?:ingår|inkluder|inkl\.|omfattar)[^.!?\n]{0,100}\bmaterial(?:et)?\b)/i.test(text);
  if (claimsIncluded && !exactProduct) problems.push('Materialregel: säg inte att material ingår utan exakt produkt angiven av kunden; priset bygger på standardmaterial från firmans prislista och olika faktorer kan komma att ändra produkter och priser (bara när svaret nämner ett pris)');
  return problems;
}

// Claims that need a person's word: what an insurance covers, and who supplies the material. Each sentence of the reply
// is classified by the specific claim it makes; it is allowed only when a sentence the firm itself sent (manual or
// approved, never an automatic AI reply) makes the same claim: the same party supplying the material, or coverage of
// the same things. Similar keywords alone are not evidence.
const split = (t: string) => t.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);
const B = '(?<![\\p{L}])', E = '(?![\\p{L}])';
const MATERIAL = new RegExp(`${B}(?:material\\p{L}*|\\p{L}*material\\p{L}*|grejer(?:na)?|produkt(?:en|er|erna)?|artiklar(?:na)?)${E}`, 'iu');
// Who supplies: "ni behöver inte köpa material", "det slipper du" = the firm; "ni köper materialet själv" = the customer.
const CUSTOMER_SPARED = new RegExp(`${B}(?:ni|du|kunden)${E}[^.!?\\n]{0,30}${B}(?:behöver inte|slipper)${E}|${B}(?:behöver (?:ni|du) inte|slipper (?:ni|du))${E}`, 'iu');
const CUSTOMER_SUPPLIES = new RegExp(`${B}(?:ni|du|kunden)\\s+(?:köper|står för|skaffar|handlar|tar med|beställer|ordnar|fixar)${E}`, 'iu');
const FIRM_SUPPLIES = new RegExp(`${B}(?:vi|firman|jag)\\s+(?:köper|står för|skaffar|tar med|beställer|ordnar|fixar|levererar|tar hand om)${E}|${B}(?:ordnar|fixar|köper|skaffar|beställer|tar hand om|står)\\s+(?:vi|firman|jag)${E}`, 'iu');
function supplyParty(sentence: string, materialContext: boolean): 'firma' | 'kund' | null {
  if (!MATERIAL.test(sentence) && !materialContext) return null;
  if (CUSTOMER_SPARED.test(sentence)) return 'firma';
  if (CUSTOMER_SUPPLIES.test(sentence)) return 'kund';
  return FIRM_SUPPLIES.test(sentence) ? 'firma' : null;
}
// What is covered: a sentence about insurance with a coverage verb ("täcker", "ingår", "ni är försäkrade").
const INSURANCE = /försäkr\p{L}*/iu;
const COVERS = new RegExp(`${B}(?:täcker|täcks|omfattar|omfattas|ersätter|ersätts|inkluderar|ingår|gäller för|står för|försäkrade? för)${E}|${B}(?:ni|du) (?:är|blir) försäkrad`, 'iu');
const COVER_STOP = new Set(['vår', 'våra', 'vårt', 'vi', 'ni', 'du', 'det', 'den', 'som', 'och', 'att', 'är', 'har', 'för', 'på', 'av', 'med', 'om', 'alla', 'allt', 'också', 'självklart', 'ja', 'nej', 'så', 'en', 'ett', 'i', 'till', 'eventuella', 'eventuell', 'era', 'ert', 'er', 'dig', 'er', 'oss', 'hos']);
const coverageClaim = (s: string) => INSURANCE.test(s) && COVERS.test(s);
const coveredThings = (s: string) => (s.toLocaleLowerCase('sv').match(/[\p{L}\d]+/gu) ?? [])
  .filter(w => w.length >= 3 && !COVER_STOP.has(w) && !INSURANCE.test(w) && !COVERS.test(w)).map(w => w.slice(0, 5));
export function whatsappClaimProblems(text: string, messages: ReplyMessage[]): string[] {
  const human = messages.filter(m => m.from === 'vv').flatMap(m => split(m.text));
  const latest = messages.filter(m => m.from === 'kund').at(-1)?.text ?? '';
  const problems: string[] = [];
  for (const s of split(text)) {
    if (coverageClaim(s)) {
      const things = coveredThings(s);
      const supported = human.some(h => coverageClaim(h) && things.every(t => h.toLocaleLowerCase('sv').includes(t)));
      if (!supported) problems.push('Faktaregel: påstå inte vad försäkringen täcker utan att firman själv har sagt just det; hänvisa till försäkringsbeviset eller säg att du kontrollerar');
    }
    const party = supplyParty(s, MATERIAL.test(latest));
    if (party && !human.some(h => supplyParty(h, false) === party))
      problems.push('Faktaregel: lova inte vem som köper eller ordnar material utan att firman själv har sagt just det');
  }
  return [...new Set(problems)];
}

// A genuine change of the job since the last price the firm sent: the quote's work lines (not travel) differ from the
// version that was current when that price was sent. A recalculated total alone is not a change of the job.
export type QuoteVersion = { version: number; created_at: string; lines: { t: string; typ?: string; q: number; opt?: boolean }[] };
const workSignature = (lines: QuoteVersion['lines']) => lines.filter(l => l.typ !== 'resa').map(l => `${l.t}|${l.typ ?? ''}|${l.q}|${l.opt ? 1 : 0}`).sort().join('\n');
export function whatsappJobChanged(versions: QuoteVersion[], messages: (ReplyMessage & { time?: string | null })[]): boolean {
  const priced = messages.filter(m => m.from !== 'kund' && m.time && /\d\s*(?:kr\b|kronor|:-)/i.test(m.text)).at(-1);
  if (!priced?.time || !versions.length) return false;
  const at = new Date(priced.time).getTime();
  const sorted = [...versions].sort((a, b) => b.version - a.version);
  const before = sorted.find(v => new Date(v.created_at).getTime() <= at);
  return !!before && workSignature(sorted[0]!.lines) !== workSignature(before.lines);
}