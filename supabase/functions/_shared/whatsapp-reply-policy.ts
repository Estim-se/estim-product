// WhatsApp-only content guards; calculation and channel delivery remain separate.
export type ReplyMessage = { from: string; text: string };

// Sentences are classified by what they do, not by a keyword anywhere in them:
//   question:  ends with "?";
//   request:   asks the customer for something without a question mark: an imperative first ("Skicka gärna
//              modellnamnet."), addressed to the customer ("Har du en bild kan du skicka den."), or "jag/vi behöver
//              veta/få ...";
//   statement: everything else, including the firm's own promises ("Jag kan kolla det", "Vi kontrollerar och
//              återkommer"): these are never requests and never count as asked questions.
export type SentenceKind = 'question' | 'request' | 'statement';
const sentencesOf = (text: string) => text.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);
const GREETING = /^(?:hej|hejsan|hallå|tjena)(?:\s+[^\s,!.]+)?[,!]\s*/iu;
const IMPERATIVE = /^(?:(?:då|så|annars|gärna|och)\s+)?(?:skicka|berätta|meddela|ange|uppge|bifoga|fota|ta (?:en )?bild|kontrollera|kolla|mät|titta|hör av dig med)(?![\p{L}])/iu;
const ASKS_CUSTOMER = /(?:^|[^\p{L}])(?:kan|vill|skulle|får|har|vet|hinner) (?:du|ni)(?![\p{L}])/iu;
const NEEDS_INFO = /(?:^|[^\p{L}])(?:jag|vi) behöver (?:veta|få)(?![\p{L}])/iu;
const FIRM_SPEAKS = /^(?:(?:då|så|och|men)\s+)?(?:jag|vi)(?![\p{L}])/iu;
export function classifySentence(sentence: string): SentenceKind {
  const s = sentence.trim().replace(GREETING, '');
  if (!s) return 'statement';
  if (s.endsWith('?')) return 'question';
  if (NEEDS_INFO.test(s) || IMPERATIVE.test(s)) return 'request';
  if (ASKS_CUSTOMER.test(s) && !FIRM_SPEAKS.test(s)) return 'request';
  return 'statement';
}
export function requestSentences(text: string): string[] {
  return sentencesOf(text).filter(s => classifySentence(s) !== 'statement');
}

// Whether the customer answered a question. Conservative: only clear evidence counts, and anything unclear stays
// unanswered (a reminder is then the most that is allowed, never more).
//   quantity question ("hur många/stor/lång ...", "antal", "mått"): a later customer number next to a unit or to the
//     question's own subject ("4 uttag", "ca 12 meter"), or a first reply that is only a number with at most a unit
//     ("Fyra stycken"). Times, dates, phone numbers and other numbers do not count.
//   yes/no question (starts with a verb: "Gäller det ...", "Har du ..."): the first customer reply starts with ja/nej.
//   request for a model, picture or link: a later customer message with a link or a model-like code.
//   any question: a later customer message that shares at least two of its content words. One shared word is not enough.
const NUMBER_WORD = /^(?:två|tre|fyra|fem|sex|sju|åtta|nio|tio|elva|tolv|tretton|fjorton|femton|sexton|sjutton|arton|nitton|tjugo|trettio|fyrtio|femtio|hundra)$/;
// Measurement units only: words such as "rum" or "år" are things in their own right ("Vi har 3 rum", "12 år gammalt"),
// not the unit of the question.
const UNIT = /^(?:st|styck|stycken|stk|meter|m|m2|kvm|kvadrat|kvadratmeter|cm|mm|centimeter|millimeter)$/;
const APPROX = /^(?:ca|cirka|ungefär|typ|runt|kring|omkring|exakt|bara|nog|tror|jag|det|är|blir|har|vi)$/;
const QUANTITY = /(?:hur (?:många|mycket|stor|stort|stora|lång|långt|långa|bred|brett|hög|högt|djup)|antal|mått|storlek|kvadrat)/i;
const YES_NO = /^(?:gäller|är|har|ska|vill|finns|kan|behöver|blir|går|passar|stämmer|menar|önskar|bor|äger|hyr)(?![\p{L}])/iu;
const YES_NO_ANSWER = /^(?:ja|japp|jo|jajamän|nej|nä|näe|nope|absolut|precis|stämmer|exakt|korrekt|det gör|det är|det stämmer)(?![\p{L}])/iu;
const ARTIFACT = /(?:skick|bifog|foto|fota|bild|länk|modell|märke|artikelnummer|typnummer)/i;
const tokens = (text: string) => text.toLocaleLowerCase('sv').match(/[\p{L}\d][\p{L}\d:./-]*/gu) ?? [];
const isNumber = (t: string) => (/^\d{1,4}(?:[.,]\d+)?$/.test(t) && !/^\d{1,2}[:.]\d{2}$/.test(t)) || NUMBER_WORD.test(t);

// A quantity is a number followed by a unit or by the question's own subject ("4 uttag", "fyra stycken", "12 meter"):
// a number after the subject ("Köket är 12 år gammalt") or next to something else is not an answer.
function quantityAnswer(reply: string, subject: Set<string>, shortcut: boolean): boolean {
  const t = tokens(reply).map(x => x.replace(/[.,!?]+$/, ''));
  if (t.some(x => /^\+?\d{6,}$/.test(x.replace(/[\s-]/g, '')))) return false; // a phone number is never a quantity
  const nums = t.map((x, i) => isNumber(x) ? i : -1).filter(i => i >= 0);
  const counted = nums.some(i => t.slice(i + 1, i + 3).some(x => UNIT.test(x) || [...subject].some(s => stemMatch(s, stem(x)))));
  if (counted) return true;
  return shortcut && nums.length === 1 && t.length <= 5 && t.every((x, i) => i === nums[0] || UNIT.test(x) || APPROX.test(x));
}

// Only the customer's reply turn counts as an answer: the customer messages after the question and before the firm's
// next message. A bare "ja"/"nej" or a bare number is used only when the firm asked a single question in that message,
// so it cannot answer several questions at once.
function answered(request: string, index: number, messages: ReplyMessage[], single: boolean): boolean {
  const reply: string[] = [];
  for (const m of messages.slice(index + 1)) { if (m.from !== 'kund') break; reply.push(m.text); }
  const first = reply[0];
  if (first === undefined) return false;
  const subject = stems(request);
  const plain = request.trim().replace(GREETING, '');
  if (QUANTITY.test(plain) && reply.some((text, i) => quantityAnswer(text, subject, single && i === 0))) return true;
  if (single && YES_NO.test(plain) && YES_NO_ANSWER.test(first.trim())) return true;
  if (ARTIFACT.test(plain) && reply.some(text => /https?:\/\/\S+/.test(text) || /(?<![\p{L}\d])(?=[\p{L}\d-]*\p{L})(?=[\p{L}\d-]*\d)[\p{L}\d-]{5,}(?![\p{L}\d])/u.test(text))) return true;
  return reply.some(text => overlap(subject, stems(text)) >= 2);
}

export type FirmRequest = { text: string; answered: boolean; reminder: boolean };
export function firmRequests(messages: ReplyMessage[]): FirmRequest[] {
  return messages.flatMap((m, i) => {
    if (m.from === 'kund') return [];
    const asked = requestSentences(m.text);
    return asked.map(text => ({ text, answered: answered(text, i, messages, asked.length === 1), reminder: REMINDER.test(text) }));
  });
}

export function whatsappReplyFocus(messages: ReplyMessage[]) {
  const latest = messages.filter(message => message.from === 'kund').at(-1)?.text.trim() ?? '';
  const requests = firmRequests(messages);
  return {
    latest,
    previousQuestions: [...new Set(requests.map(r => r.text))],
    answeredQuestions: [...new Set(requests.filter(r => r.answered).map(r => r.text))],
    openQuestions: [...new Set(requests.filter(r => !r.answered).map(r => r.text))],
  };
}

export function whatsappPriceRelevant(latest: string): boolean {
  if (/(?:pris|kost(?:ar|nad)|hur mycket|vad blir|ROT|avdrag|offert|installera|byta|montera|lägga till|extra uttag)/i.test(latest)) return true;
  // An unrelated information question must not revive an old estimate, even if its totals changed.
  return !(/\?/.test(latest) || /^(?:har ni|är ni|kan jag|vilken|vilket|vilka|vem|var|när|hur|finns|skicka|visa)\b/i.test(latest));
}

// Content words, reduced to a 5-letter stem so inflections match ("uttag"/"uttagen", "badrum"/"badrummet").
const FILLER = new Set(['kan', 'det', 'den', 'ska', 'som', 'och', 'att', 'har', 'hur', 'vilka', 'vilken', 'vilket', 'vill', 'alla', 'ett', 'med',
  'för', 'gäller', 'finns', 'många', 'mycket', 'vad', 'var', 'när', 'också', 'gärna', 'skulle', 'behöver', 'veta', 'får', 'era', 'ert', 'din',
  'ditt', 'dina', 'eller', 'nog', 'bara', 'här', 'där', 'sedan', 'efter', 'inte', 'redan', 'tidigare', 'frågade', 'påminner', 'påminnelse',
  'fortfarande', 'hann', 'hunnit', 'igen', 'jag', 'vi', 'ni', 'du', 'blir', 'bli', 'vara', 'totalt', 'ungefär', 'typ', 'sig', 'om']);
const stem = (word: string) => (word === 'byta' ? 'byte' : word).slice(0, 5);
// Two stems are the same word when equal, or when one (at least 4 letters) begins the other ("färg"/"färgen").
const stemMatch = (a: string, b: string) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));
function stems(text: string): Set<string> {
  return new Set((text.toLocaleLowerCase('sv').match(/[\p{L}\d]+/gu) ?? [])
    .filter(word => (word.length > 2 || /^\d+$/.test(word)) && !FILLER.has(word)).map(stem));
}
// How many of a's content words appear in b.
const overlap = (a: Set<string>, b: Set<string>) => [...a].filter(x => [...b].some(y => stemMatch(x, y))).length;

// The same question: identical text, the same content words, or at least two shared content words making up at least
// 75% of the LONGER question. A short old question is no longer "the same" as every longer one that contains it
// ("Hur stort är badrummet?" vs "Hur stort ska fönstret i badrummet vara?").
function sameQuestion(a: string, b: string): boolean {
  if (a.trim().toLowerCase() === b.trim().toLowerCase()) return true;
  const x = stems(a), y = stems(b);
  if (!x.size || !y.size) return false;
  if (overlap(x, y) === x.size && overlap(y, x) === y.size) return true;
  const common = overlap(x, y);
  return common >= 2 && common / Math.max(x.size, y.size) >= 0.75;
}
// Every content word of the earlier question appears in the new sentence.
function covers(sentence: string, earlier: string): boolean {
  const old = stems(earlier);
  return old.size > 0 && overlap(old, stems(sentence)) === old.size;
}

// A reminder says it is one, and is allowed only when the customer's latest message needs the answer to go on
// (price, offer, booking, getting started).
const REMINDER = /(?:som jag frågade|jag frågade tidigare|påminn|hann du|har du hunnit|för att kunna (?:ge|räkna|lämna|boka)|behöver (?:fortfarande|bara) veta)/i;
const NEEDS_ANSWER_TO_PROCEED = /(?:pris|kost(?:ar|nad)|offert|hur mycket|vad blir|boka|beställ|när kan ni|komma igång|gå vidare|sätta igång|vad behöver ni)/i;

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

export function whatsappCommitmentProblems(text: string, messages: ReplyMessage[], declared: unknown): string[] {
  const problems: string[] = [];
  const commitments = (Array.isArray(declared) ? declared : []).filter((c): c is Commitment =>
    !!c && typeof c === 'object' && typeof (c as Commitment).quote === 'string' && ['kundens_onskemal', 'forslag', 'bekraftat'].includes((c as Commitment).kind));
  const reply = norm(text);
  for (const c of commitments) {
    if (!c.quote.trim() || !reply.includes(norm(c.quote))) { problems.push('Åtagenderegel: varje angiven tid eller överenskommelse ska citera svaret ordagrant'); continue; }
    if (c.kind === 'kundens_onskemal' && CONFIRMED.test(c.quote)) problems.push('Åtagenderegel: bekräfta inte kundens önskade tid; säg att du återkommer');
    const ground = grounding(c, messages);
    if (ground) problems.push(ground);
  }
  for (const s of sentences(text)) {
    if (TIME_OR_COMMITMENT.test(s) && !commitments.some(c => c.quote.trim() && norm(s).includes(norm(c.quote))))
      problems.push('Åtagenderegel: ange underlaget för varje tid, datum eller åtagande i commitments');
  }
  return [...new Set(problems)];
}

export function whatsappContentProblems(text: string, messages: ReplyMessage[], materialProductReference: unknown): string[] {
  const problems: string[] = [];
  // Repeated questions: an answered question is never asked again; an unanswered one is left alone, except for one
  // explicit reminder per reply, once per question, when the customer's latest message needs the answer to go on.
  const previous = firmRequests(messages);
  const latest = messages.filter(message => message.from === 'kund').at(-1)?.text ?? '';
  let reminders = 0;
  for (const question of requestSentences(text)) {
    const isReminder = REMINDER.test(question);
    // A reminder is matched by containment as well: it may add words ("Hann du kolla hur många uttag det blir?") but
    // must still be about exactly one earlier question, so a reworded second reminder or a reminder that bundles two
    // questions is caught.
    const same = previous.filter(p => sameQuestion(question, p.text) || (isReminder && covers(question, p.text)));
    if (same.some(p => p.answered)) { problems.push('Samtalsregel: kunden har redan svarat på frågan; fråga inte igen'); continue; }
    if (!isReminder && !same.length) continue;
    const questions = new Set(same.filter(p => !p.reminder).map(p => p.text));
    const reminderAllowed = isReminder && questions.size === 1 && NEEDS_ANSWER_TO_PROCEED.test(latest) && !same.some(p => p.reminder) && reminders === 0;
    if (reminderAllowed) { reminders++; continue; }
    if (isReminder && !same.length && previous.length === 0) continue; // nothing was asked before: not a reminder of anything
    problems.push(isReminder
      ? 'Samtalsregel: påminn om högst en obesvarad fråga, en gång, och bara när svaret behövs för att gå vidare'
      : 'Samtalsregel: upprepa inte en fråga som firman redan ställt; låt den ligga');
  }
  const reference = typeof materialProductReference === 'string' ? materialProductReference.trim() : '';
  const exactProduct = reference.length >= 5 && /https?:\/\/\S+|(?=.*\p{L})(?=.*\d).{5,}/u.test(reference) &&
    messages.some(message => message.from === 'kund' && message.text.includes(reference));
  const claimsIncluded = /(?:\bmaterial(?:et)?\b[^.!?\n]{0,100}(?:ingår|inkluder|inkl\.|omfattas)|(?:ingår|inkluder|inkl\.|omfattar)[^.!?\n]{0,100}\bmaterial(?:et)?\b)/i.test(text);
  if (claimsIncluded && !exactProduct) problems.push('Materialregel: säg inte att material ingår utan exakt produkt angiven av kunden; priset bygger på standardmaterial från firmans prislista och dyrare produkter tillkommer');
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