// Feature flags with a test mode (main switch TEST_COMPANY, off by default). Zero dependencies, so the app server,
// the browser and the Edge Functions run the same rules (the same pattern as channel-autoreply-flag.ts).
// How to add one: docs/feature-flags.md.
//
// A new implementation that wants a test mode is listed in FEATURE_FLAGS below. Its secret then decides:
//
//   "live" (also "1", "true", "on")  -> on for every company. Set in Lovable → Secrets; the admin page never does it.
//   "off"  (also "0", "false")       -> off for every company, whatever the admin page says (an emergency stop).
//   "test", or not set / ""          -> the admin page "Tester" decides: on in the companies chosen there (the
//                                       admin's own test company, pilot companies), off everywhere else.
//                                       Off for everyone while TEST_COMPANY is off.
//   anything else                    -> off, so a typo never turns something on.
//
// A flag with `parts` is split into parts that are switched one by one, e.g. channels (PRICE_GAP_BOX: email and
// WhatsApp) or anything else an implementation needs. Its secret names the live parts, so every combination works,
// and the page "Tester" gets one box per part for each chosen company:
//
//   "email,whatsapp"  -> both live for every company          "email"     -> email live, WhatsApp off
//   "email,test"      -> email live, WhatsApp on the page      "whatsapp"  -> WhatsApp live, email off
//   "whatsapp,test"   -> WhatsApp live, email on the page      "off", "0"  -> every part off
//   "test", not set   -> every part on the page                "live"      -> every part live
//
// Unknown words are ignored, so a typo turns nothing on, and the values a channel list had before ("", "off",
// "email", "email,whatsapp") mean what they always meant for companies that are not chosen on the page.
//
// An implementation that does not want a test mode keeps a plain on/off secret and is not listed here.

/** One implementation the admin page lists. `added` is the day it was listed (YYYY-MM-DD) and sorts the page;
 * `group` puts several flags of one implementation under one heading; `parts` splits it into parts switched one by
 * one (lower-case names such as 'email' or 'offert'). */
export interface FeatureInfo {
  label: string;
  added: string;
  group?: string;
  parts?: readonly string[];
}

// Add new implementations here, e.g.
//   KUNDNOTERING: { label: 'Anteckningar på kundkortet', added: '2026-12-14' },
//   PAMINNELSE: { label: 'Automatiska påminnelser', added: '2026-12-14', parts: ['offert', 'faktura'] },
// The name is also the secret's name, so it must be upper case letters, digits and underscores.
export const FEATURE_FLAGS = {
  // The price box and the price choice (docs: supabase/functions/_shared/AGENTS.md). Read by interpret-request,
  // write-reply, _shared/notify.ts, loadWorkspace and the inbox notice worker.
  PRICE_GAP_BOX: { label: 'Prisrutan: inget AI-utkast när ett pris saknas', group: 'Priser i AI-utkast', added: '2026-12-11', parts: ['email', 'whatsapp'] },
  QUOTE_KEEP_EDITS: { label: 'Prisval: handpriser i offerten behålls', group: 'Priser i AI-utkast', added: '2026-12-11', parts: ['email', 'whatsapp'] },
  // Display only (src/components/estim/composer.tsx, price-gap-box.tsx, message.tsx) and the notice heading
  // (src/lib/inbox-notify.ts): no channel, sending or AI behaviour changes.
  PRICE_BOX_COMPACT: { label: 'Kompakt prisruta: en rad per moment', group: 'Priser i AI-utkast', added: '2026-12-14' },
  PRICE_NOTICE_SHORT: { label: 'Kort rubrik i notisen om pris', group: 'Priser i AI-utkast', added: '2026-12-14' },
  INBOX_READABLE: { label: 'Läsbar inkorg: stycken i meddelanden och smalare utkast', group: 'Inkorgen', added: '2026-12-14' },
  // interpret-request (email threads): the name the customer signs with replaces the mail header's sender name while
  // the customer is untouched (_shared/signature-name.ts).
  CUSTOMER_NAME_SIGNATURE: { label: 'Kundnamn från signaturen i mejlet', group: 'Inkorgen', added: '2026-12-14', parts: ['email'] },
  // write-reply: while price-deciding questions are open the reply only asks them (no amount, no quote), so it can go
  // out automatically during the day; the price comes when the questions are answered (_shared/questions-first.ts).
  QUESTIONS_FIRST: { label: 'Fråga först: AI:n frågar det som avgör priset innan den ger pris', group: 'Priser i AI-utkast', added: '2026-12-14', parts: ['email', 'whatsapp'] },
  // The customer's portal choice becomes a quote version (estim_quote_portal_decide_v2) and a quote save from the
  // drawer is refused instead of landing on top of a customer decision (estim_quote_save_checked); the part is the
  // thread's channel. SQL in docs/channels/portal-choice-version.sql; without it both fall back to today's functions.
  // Read by src/lib/quote-portal.server.ts, loadWorkspace, the quote mutation and the box above the draft.
  PORTAL_CHOICE_VERSION: { label: 'Kundens val i portalen sparas i offerten', group: 'Priser i AI-utkast', added: '2026-12-14', parts: ['email', 'whatsapp'] },
  // The price box offers "Vi gör inte detta" per item and "Tacka nej till hela förfrågan"; interpret-request and
  // write-reply keep the choice in the interpretation (_shared/price-decline.ts).
  PRICE_GAP_DECLINE: { label: 'Avböj i prisrutan: per moment eller hela förfrågan', group: 'Priser i AI-utkast', added: '2026-12-14', parts: ['email', 'whatsapp'] },
  // interpret-request: email uses WhatsApp's job rules (new request / change / follow-up in the same conversation,
  // active job only, kept catalog choices, address). WhatsApp always has them (_shared/job-scope.ts).
  JOB_SCOPE: { label: 'Jobb hålls isär i samma konversation (WhatsApps regler)', group: 'Inkorgen', added: '2026-12-14', parts: ['email'] },
  // write-reply → reply safety (_shared/reply-safety.ts): "we will come back" without a time, day, booking or amount counts
  // as an acknowledgement, so it may go out automatically; the option is passed in, never a channel argument.
  REPLY_DEFER_OK: { label: 'Återkommer räknas som kvittens (utan tid eller belopp)', group: 'Priser i AI-utkast', added: '2026-12-14', parts: ['email', 'whatsapp'] },
  CUSTOMER_TIME_ACK: { label: 'Kundens önskade tid får återges utan bekräftelse', group: 'Priser i AI-utkast', added: '2026-12-17', parts: ['email', 'whatsapp'] },
  VISIT_PERSON_CHOICE: { label: 'Hantverkaren väljer eller nekar platsbesök', group: 'Inkorgen', added: '2026-12-17', parts: ['email', 'whatsapp'] },
  QUOTE_BASIS_TEXT: { label: 'Naturlig förklaring av offertens underlag', group: 'Priser i AI-utkast', added: '2026-12-17', parts: ['email', 'whatsapp'] },
  // write-reply (_shared/other-job-question.ts): a customer's question about another job of the conversation is answered
  // or met with "vi återkommer", never turned away or sent to a separate thread; earlier jobs' prices still stay out.
  OTHER_JOB_QUESTION: { label: 'Frågor om ett annat jobb avvisas inte: AI:n svarar eller återkommer', group: 'Inkorgen', added: '2026-12-17', parts: ['email', 'whatsapp'] },
  // Display only (src/lib/ongoing.ts): the conversation card's "Öppna frågor" becomes "Pågående": promises to come back
  // and proposed site visits from sent replies, derived in code; a person's tick needs docs/channels/ongoing-closed.sql.
  ONGOING_LIST: { label: 'Pågående: löften om att återkomma och föreslagna platsbesök i konversationens kort', group: 'Inkorgen', added: '2026-12-17', parts: ['email', 'whatsapp'] },
  // interpret-request and write-reply: a saved list of price-deciding questions (open, asked, answered, does not know,
  // unanswered); asks what is open, reminds once, never asks again, tells the craftsman (_shared/question-list.ts).
  QUESTION_LIST: { label: 'Frågelista: AI:n håller reda på ställda och besvarade frågor', group: 'Priser i AI-utkast', added: '2026-12-14', parts: ['email', 'whatsapp'] },
  // The box "Frågor till kunden" lets the craftsman close a question (answered, removed, or with an answer of their own)
  // and choose "Fråga kunden igen" or "Skicka offerten ändå" (src/lib/question-control*.ts, write-reply's question_mode).
  // Needs QUESTION_LIST for the channel and docs/channels/question-control.sql; without the SQL the buttons do nothing.
  QUESTION_CONTROL: { label: 'Frågelistan: hantverkaren styr frågorna själv', group: 'Priser i AI-utkast', added: '2026-12-16', parts: ['email', 'whatsapp'] },
  // Job bank (_shared/job-bank.ts, SQL docs/channels/job-bank.sql): work without a price that the bank does not know is
  // asked of the craftsman ("Gör ni detta?") before the customer gets detail questions, a no in the bank declines the
  // work, and every answer is saved. Read by interpret-request, write-reply, the box above the draft and Inställningar.
  JOB_BANK: { label: 'Jobbank: AI:n frågar hantverkaren "Gör ni detta?" innan kunden får detaljfrågor', group: 'Priser i AI-utkast', added: '2026-12-16', parts: ['email', 'whatsapp'] },
  // Cases (docs/channels/thread-cases-display.md, #362): an incoming message is routed to the right cases of its
  // conversation before it is stored (_shared/case-routing.ts and case-store.ts; the email adapter in
  // _shared/inbound-pipeline.ts, the WhatsApp adapter in src/lib/case-whatsapp.server.ts), and interpret-request,
  // write-reply and the job runner leave a won case 'vunnen'. Needs docs/channels/thread-cases.sql and
  // case-conversations.sql; without them the message takes today's path. The part is the thread's channel.
  CASES: { label: 'Ärenden: ett meddelande sorteras till rätt ärenden i konversationen', group: 'Inkorgen', added: '2026-12-14', parts: ['email', 'whatsapp'] },
  // write-reply (job mode, _shared/person-draft.ts), loadWorkspace and the composer's box: a person's draft stays when
  // the customer writes again and the AI's new text becomes a suggestion (docs/channels/person-draft-keep.sql).
  PERSON_DRAFT_KEEP: { label: 'Hantverkarens utkast skrivs inte över: AI:ns nya text blir ett förslag', group: 'Inkorgen', added: '2026-12-14', parts: ['email', 'whatsapp'] },
  // interpret-request asks whether a reply is needed and write-reply keeps the waiting draft without a model call when
  // the customer only thanks or confirms (_shared/thanks-only.ts, _shared/person-draft.ts).
  THANKS_NO_REPLY: { label: 'Inget nytt AI-svar när kunden bara tackar eller bekräftar', group: 'Inkorgen', added: '2026-12-14', parts: ['email', 'whatsapp'] },
  // A draft that waits for review (needs_review with warnings) no longer locks Skicka for a person, who approves the
  // reply by sending it (src/lib/can-send-draft.ts, src/lib/send-with-warnings.ts, src/lib/send-with-warnings.server.ts;
  // SQL in docs/channels/send-with-warnings.sql, and without it today's lock). The AI still never sends such a reply
  // itself: the functions that reserve an automatic send are unchanged. The part is the thread's channel.
  SEND_WITH_WARNINGS: { label: 'Varningar låser inte Skicka: en person får skicka, AI:n skickar aldrig själv', group: 'Inkorgen', added: '2026-12-15', parts: ['email', 'whatsapp'] },
  // The inbox notice worker (src/lib/inbox-notify*.ts): while a draft only asks the price-deciding questions (QUESTIONS_FIRST
  // or QUESTION_LIST covers the channel) the notice mail says "Frågor till kunden" instead of "Offertutkast klart"; when the
  // reply is queued to go out automatically only the first message of a new request gets a mail. The part is the channel.
  QUESTION_NOTICE: { label: 'Notismejl under frågerundan: "Frågor till kunden" i stället för "Offertutkast klart"', group: 'Notismejl', added: '2026-12-16', parts: ['email', 'whatsapp'] },
  // Display only (src/lib/inbox-notify.ts): in the notice mail "Pris saknas" the missing prices and the button
  // "Lägg till pris" come before the customer's message, in the HTML and the text version alike.
  PRICE_NOTICE_FIRST: { label: 'Notismejlet "Pris saknas": priserna och knappen före kundens meddelande', group: 'Notismejl', added: '2026-12-16' },
  // Display only (src/lib/own-draft.ts, composer.tsx, v2/inbox-v2.tsx): a draft a person writes from an empty box
  // shows no "Väntar på dig", neither as the label in the draft's heading nor in the folded "Svarsutkast" row.
  OWN_DRAFT_NO_LABEL: { label: 'Inget "Väntar på dig" på ett utkast man skriver själv', group: 'Inkorgen', added: '2026-12-16' },
  // write-reply (_shared/price-decline.ts): work the company declined is told to the customer once; later replies leave
  // it out unless the customer asks about it, and never mention it when the customer writes it is solved elsewhere.
  DECLINE_ONCE: { label: 'Ett nej sägs en gång: avböjt arbete upprepas inte i senare svar', group: 'Priser i AI-utkast', added: '2026-12-16', parts: ['email', 'whatsapp'] },
  // interpret-request (_shared/quote-merge.ts; needs QUOTE_KEEP_EDITS for the channel): a quote line whose hours,
  // quantity or price a person changed counts as a hand price, so the next AI version asks "Välj pris" for it too.
  QUOTE_EDIT_CHOICE: { label: 'Prisval även när bara timmar eller antal ändrats på en rad', group: 'Priser i AI-utkast', added: '2026-12-16', parts: ['email', 'whatsapp'] },
  // The composer (src/lib/prisform-redraft.ts): when the quote is final ("Slutgiltig offert") and a draft a person
  // changed still speaks of an estimate, a row offers "Skriv om" through the same path as the draft's own rewrite.
  PRISFORM_REDRAFT: { label: 'Slutgiltig offert: erbjud att skriva om ett ändrat utkast som nämner prisuppskattning', group: 'Priser i AI-utkast', added: '2026-12-16' },
  // write-reply (needs PRICE_GAP_BOX for the channel): work without a price shows the price box already in the question
  // round (QUESTIONS_FIRST / QUESTION_LIST), so the craftsman can add a price or decline before the customer is asked.
  // write-reply, the draft's button row and the price boxes (needs CASES and PRICE_GAP_BOX or JOB_BANK for the channel):
  // a missing price or "Gör ni detta?" is asked before the new-job choice; a declined job closes the choice.
  PRICE_BEFORE_NEW_JOB: { label: 'Pris först: prisrutan besvaras före "Nytt jobb" och svarets övriga knappar, och ett avböjt jobb behöver inget val', group: 'Priser i AI-utkast', added: '2026-12-17', parts: ['email', 'whatsapp'] },
  PRICE_GAP_FIRST: { label: 'Prisrutan före frågorna: pris saknas visas innan kunden får detaljfrågor', group: 'Priser i AI-utkast', added: '2026-12-16', parts: ['email', 'whatsapp'] },
  // The customer's quote page (src/components/estim/quote-portal-page.tsx, read in lookupPortalQuote for the quote's
  // company): after a decision the thanks is shown where the buttons were, with the first name only.
  // src/lib/quote-delivery.server.ts: a sent quote's "Uppdrag" (mail card, portal, PDF) is the interpretation's job title
  // instead of the conversation's first subject; read when the quote is sent, so earlier quotes keep theirs.
  QUOTE_JOB_NAME: { label: 'Offertens uppdrag heter som jobbet, inte som mejlets ämne', group: 'Kundportalen', added: '2026-12-17', parts: ['email', 'whatsapp'] },
  PORTAL_THANKS: { label: 'Kundportalen: tacket visas där kunden tryckte, med förnamnet', group: 'Kundportalen', added: '2026-12-16' },
  // Display only, one part per change from the test (text and look in the inbox): the suggestion box's buttons, the
  // price box's texts, the opened label, the message menu and the loading in the draft box.
  LOOK_FIXES: { label: 'Text och utseende i inkorgen', group: 'Inkorgen', added: '2026-12-16', parts: ['suggestion_buttons', 'price_box_text', 'opened_label', 'move_menu', 'draft_loading', 'top_cards', 'quote_card_width', 'price_box_switch', 'price_box_look', 'merge_hint_off', 'draft_height', 'settings_indent', 'replying_in_box', 'estimate_label', 'review_checks'] },
  // The channel auto-reply enqueue hook (_shared/channel-autoreply-enqueue.ts, timing in channel-autoreply-timing.ts):
  // with "AI svarar på alla" the reply goes out 2-5 minutes after the customer's message (a time fixed per message)
  // instead of at once. The wait for a manual reply, quiet hours, the WhatsApp window and every send check are unchanged.
  AUTOREPLY_NATURAL_DELAY: { label: 'Autosvar efter 2–5 minuter i stället för direkt', group: 'Automatiska svar', added: '2026-12-16', parts: ['email', 'whatsapp'] },
  // Display and drafts only (src/lib/proceed-card.ts, src/components/estim/proceed-card.tsx): the event "X vill gå vidare
  // med prisuppskattning #N" is a card, and the latest one offers Platsbesök (times into a reply draft), Slutgiltig
  // offert (opens the quote as a final quote) and Följdfrågor (a question draft). Nothing is sent from the card.
  PROCEED_CARD: { label: '"Kunden vill gå vidare" som kort med nästa steg', group: 'Inkorgen', added: '2026-12-16', parts: ['email', 'whatsapp'] },
  // The mail pipeline (_shared/inbound-pipeline.ts; only where CASES covers email): a failed case read is tried once
  // more and a case estim_case_receive refuses is routed once more, then the mail takes the plain path instead of
  // asking the provider to retry. Read only when such a failure happens. WhatsApp does not use this pipeline.
  CASE_RECEIVE_RETRY: { label: 'Mejl tappas inte när ärendesorteringen misslyckas (ett omförsök, sedan vanlig väg)', group: 'Inkorgen', added: '2026-12-16' },
  // IP-B1 (rules in _shared/mail-intake.ts; read by nylas-webhook, email-send and mail-provider.ts): AI mails carry
  // Auto-Submitted/X-Estim-Auto, EMAIL_HOURLY_CAP counts AI replies, incoming auto-replies, bounces and estim AI mail
  // are skipped, and a mail fetched without headers records no automatic-send proof. Email only.
  IP_EMAIL_LOOP_GUARD: { label: 'Slingskydd: autosvar märks och andras autosvar tas inte in', group: 'Automatiska svar', added: '2026-12-21', parts: ['email'] },
  // IP-B2 (rules in _shared/mail-intake.ts; read by nylas-webhook and inbound-pipeline.ts): no mail is lost silently.
  // Empty mails, no-reply leads, list mail that is a request and mislabelled or inline attachments are kept, every
  // skipped mail is audited, and mail sorting has its own AI cap. Email only.
  IP_EMAIL_INTAKE: { label: 'Intag: inga mejl försvinner i tysthet', group: 'Inkorgen', added: '2026-12-21', parts: ['email'] },
  // Admin Support Mode (src/lib/support/): a platform admin opens a company's customer view read-only. Checked per
  // target company with featureForCompany by the support gateway; every access is recorded in support_access_events
  // (docs/access/support-access-events.sql), and without that table the view does not open.
  SUPPORT_MODE: { label: 'Supportläge: öppna kundvy (läsläge)', group: 'Administration', added: '2026-12-15' },
  // Admin Support Mode, phase 3 (docs/access/support-mode.md): in an open customer view (needs SUPPORT_MODE too) a
  // platform admin edits company details, the price list and the document library through the explicitly authorized
  // functions in docs/access/support-admin-changes.sql; owner-only settings stay out of reach.
  SUPPORT_ADMIN: { label: 'Supportläge: ändra företagsuppgifter, prislista och dokument', group: 'Administration', added: '2026-12-15' },
  // Admin Support Mode phase 4 (off by default; needs SUPPORT_MODE for the same company): the "Kanaler" tab in the
  // support view. WhatsApp steps through the existing platform-admin mechanism (WHATSAPP_ONBOARDING) for that
  // company only; email and onboarding are read-only there (email OAuth stays the owner's own sign-in).
  SUPPORT_INTEGRATIONS: { label: 'Supportläge: hjälp med WhatsApp, e-post och onboarding', group: 'Administration', added: '2026-12-15' },
} as const satisfies Record<string, FeatureInfo>;

/** Names shown on the page for parts; a part without one is shown with a capital first letter. */
const PART_LABELS: Record<string, string> = {
  review_checks: 'Kontrollera: bocka av punkter i inkorgen, Hem och telefonvyn',
  email: 'E-post', whatsapp: 'WhatsApp', sms: 'SMS',
  suggestion_buttons: 'Lika knappar i förslagsrutan', price_box_text: 'Prisrutans texter', opened_label: 'Beslut i stället för "Öppnad"',
  move_menu: 'Meny med tre prickar på meddelandet', draft_loading: 'Laddning i utkastrutan',
  top_cards: 'Korten överst i konversationen: höjd efter innehållet', quote_card_width: 'Offertkortet i meddelandet över hela bredden',
  price_box_switch: 'Prisrutan: omkopplaren "AI skriver svaret" och korta knappar', price_box_look: 'Prisrutan: större text och lugnare gruppering',
  merge_hint_off: 'Rutan "Möjlig fortsättning" visas inte',
  draft_height: 'Svarsrutan är så hög som texten (högst som idag)',
  settings_indent: 'Inställningar: underval får indrag under sin omkopplare',
  replying_in_box: 'Flera jobb: "Svarar på" visas i svarsrutan, under AI:ns sammanfattning',
  estimate_label: 'Bifogad prisuppskattning heter "Prisuppskattning #…" i utkastet (inkorgen och Hem)',
};

type Registry = typeof FEATURE_FLAGS;
/** A listed flag with parts: read with requireFeaturePart / featurePartVisible / featurePartsForCompany. */
export type PartFlag = { [K in keyof Registry]: Registry[K] extends { parts: readonly unknown[] } ? K : never }[keyof Registry] & string;
/** The parts a listed flag names, so a misspelt part does not compile. */
export type PartOf<F extends PartFlag> = Registry[F] extends { parts: readonly (infer P)[] } ? P & string : never;
/** A listed on/off flag: read with requireFeature / featureVisible / featureForCompany. */
export type FeatureFlag = Exclude<keyof Registry & string, PartFlag>;
export type SecretState = 'live' | 'off' | 'page';

export const FEATURE_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const PART_NAME = /^[a-z][a-z0-9_]{0,23}$/;
// Names the module itself uses; never a listed implementation or a part.
const RESERVED = new Set(['TEST_COMPANY']);
const WORDS = new Set(['test', 'live', 'off', 'on', 'true', 'false']);

export function secretState(value: string | undefined | null): SecretState {
  const raw = (value ?? '').trim().toLowerCase();
  if (raw === '' || raw === 'test') return 'page';
  if (raw === 'live' || raw === '1' || raw === 'true' || raw === 'on') return 'live';
  return 'off';
}

/** The main switch: test companies, the admin page and every tick work only while TEST_COMPANY is on. */
export function testCompaniesOn(value: string | undefined | null): boolean {
  return secretState(value) === 'live';
}

/** The one rule: live is on for all, off for none, and otherwise on only where it is chosen on the page. */
export function flagOn(secret: SecretState, place: { testCompaniesOn: boolean; ticked: boolean }): boolean {
  if (secret !== 'page') return secret === 'live';
  return place.testCompaniesOn && place.ticked;
}

/** The name a part's choice is saved under on the page, e.g. PRICE_GAP_BOX_EMAIL. */
export function partTickName(name: string, part: string): string {
  return `${name}_${part.toUpperCase()}`;
}

export function partLabel(part: string): string {
  return PART_LABELS[part] ?? part.charAt(0).toUpperCase() + part.slice(1).replaceAll('_', ' ');
}

/** A flag-with-parts secret, read per part (see the table at the top of the file). */
export function partSecretStates(value: string | undefined | null, parts: readonly string[]): Record<string, SecretState> {
  const words = (value ?? '').toLowerCase().split(',').map(word => word.trim()).filter(Boolean);
  const off = words.some(word => word === 'off' || word === '0' || word === 'false');
  const states: Record<string, SecretState> = {};
  for (const part of parts) {
    states[part] = off ? 'off'
      : words.includes(part) || words.includes('live') ? 'live'
      : words.length === 0 || words.includes('test') ? 'page'
      : 'off';
  }
  return states;
}

/** The parts a flag is on for in one place: the live ones, and those chosen there. */
export function partsOn(name: string, states: Record<string, SecretState>, place: { testCompaniesOn: boolean; ticked: (tick: string) => boolean }): string[] {
  return Object.keys(states).filter(part => flagOn(states[part]!, { testCompaniesOn: place.testCompaniesOn, ticked: place.ticked(partTickName(name, part)) }));
}

/** The parts a listed flag names (empty for a plain on/off flag). */
export function flagParts(name: string, registry: Record<string, FeatureInfo> = FEATURE_FLAGS): readonly string[] {
  return Object.hasOwn(registry, name) ? registry[name]!.parts ?? [] : [];
}

/** Problems with a registry entry (empty when it is fine); a test checks every listed flag. */
export function featureInfoProblems(name: string, info: FeatureInfo): string[] {
  const problems: string[] = [];
  if (!FEATURE_NAME.test(name) || RESERVED.has(name)) problems.push(`${name}: the name must be A-Z, 0-9 and _ and not TEST_COMPANY`);
  if (!info.label.trim()) problems.push(`${name}: label is empty`);
  if (info.group !== undefined && !info.group.trim()) problems.push(`${name}: group is empty`);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(info.added) ? new Date(`${info.added}T00:00:00Z`) : null;
  if (!day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== info.added) problems.push(`${name}: added must be a real date YYYY-MM-DD`);
  if (info.parts !== undefined) {
    const valid = info.parts.every(part => PART_NAME.test(part) && !WORDS.has(part));
    if (!info.parts.length || !valid || new Set(info.parts).size !== info.parts.length) problems.push(`${name}: parts must be distinct lower-case names (a-z, 0-9, _), not test/live/off/on/true/false`);
    for (const part of info.parts) if (!FEATURE_NAME.test(partTickName(name, part))) problems.push(`${name}: ${partTickName(name, part)} is too long`);
  }
  return problems;
}

/** Problems across the whole registry: a part's saved name may not be another flag's name. */
export function registryProblems(registry: Record<string, FeatureInfo>): string[] {
  const problems = Object.entries(registry).flatMap(([name, info]) => featureInfoProblems(name, info));
  for (const [name, info] of Object.entries(registry)) {
    for (const part of info.parts ?? []) {
      const tick = partTickName(name, part);
      if (Object.hasOwn(registry, tick)) problems.push(`${tick} is both a flag and ${name}'s ${part} choice`);
    }
  }
  return problems;
}

type Result = { data: unknown; error: { code?: string } | null };
interface Query extends PromiseLike<Result> { eq(column: string, value: string): Query; in(column: string, values: string[]): Query; maybeSingle(): PromiseLike<Result> }
/** The part of a Supabase client the check needs (the caller's RLS client or the service role). */
export interface TableReader { from(table: string): { select(columns: string): Query } }
export type EnvRead = (name: string) => string | undefined;

/**
 * Whether an on/off flag is on for one company, for the Edge Functions, jobs and workers:
 * `featureForCompany(name => Deno.env.get(name), db, companyId, 'X')`. Live and off answer without a read, and so does
 * everything while TEST_COMPANY is off; otherwise one read of this company's choice. A failed read or missing SQL
 * counts as off.
 */
export async function featureForCompany(env: EnvRead, db: TableReader, companyId: string, name: string): Promise<boolean> {
  const secret = secretState(env(name));
  if (secret !== 'page') return secret === 'live';
  if (!testCompaniesOn(env('TEST_COMPANY')) || !FEATURE_NAME.test(name)) return false;
  try {
    const tick = await db.from('feature_tests').select('flag').eq('company_id', companyId).eq('flag', name).maybeSingle();
    return !tick.error && flagOn(secret, { testCompaniesOn: true, ticked: Boolean(tick.data) });
  } catch {
    return false;
  }
}

/** featureForCompany for several companies with one read (workers that handle many companies at once). */
export async function featureByCompany(env: EnvRead, db: unknown, companyIds: readonly string[], name: string): Promise<Map<string, boolean>> {
  const secret = secretState(env(name));
  const result = new Map(companyIds.map(id => [id, secret === 'live']));
  if (secret !== 'page' || !testCompaniesOn(env('TEST_COMPANY')) || !companyIds.length || !FEATURE_NAME.test(name)) return result;
  try {
    const rows = await (db as TableReader).from('feature_tests').select('company_id,flag').in('company_id', [...companyIds]);
    if (rows.error) return result;
    const on = new Set(((rows.data ?? []) as { company_id: string; flag: string }[]).filter(row => row.flag === name).map(row => row.company_id));
    for (const id of companyIds) result.set(id, on.has(id));
  } catch {
    // Off for every company.
  }
  return result;
}

/**
 * The parts a flag with parts is on for in one company, for the Edge Functions, jobs and workers:
 * `await featurePartsForCompany(name => Deno.env.get(name), db, companyId, 'PAMINNELSE')`. The live parts answer
 * without a read, and so does everything while TEST_COMPANY is off or no part is left to the page; otherwise one read
 * of this company's choices. A failed read or missing SQL leaves only the live parts.
 */
export async function featurePartsForCompany(env: EnvRead, db: unknown, companyId: string, name: string, parts: readonly string[] = flagParts(name)): Promise<string[]> {
  return (await featurePartsByCompany(env, db, [companyId], name, parts)).get(companyId) ?? [];
}

/** The same for several companies with one read (the inbox notice worker). */
export async function featurePartsByCompany(env: EnvRead, db: unknown, companyIds: readonly string[], name: string, parts: readonly string[] = flagParts(name)): Promise<Map<string, string[]>> {
  const states = partSecretStates(env(name), parts);
  const main = testCompaniesOn(env('TEST_COMPANY'));
  const live = partsOn(name, states, { testCompaniesOn: false, ticked: () => false });
  const result = new Map(companyIds.map(id => [id, live]));
  if (!main || !companyIds.length || !Object.values(states).includes('page')) return result;
  try {
    const rows = await (db as TableReader).from('feature_tests').select('company_id,flag').in('company_id', [...companyIds]);
    if (rows.error) return result;
    const ticks = new Set(((rows.data ?? []) as { company_id: string; flag: string }[]).map(row => `${row.company_id}:${row.flag}`));
    for (const id of companyIds) result.set(id, partsOn(name, states, { testCompaniesOn: true, ticked: tick => ticks.has(`${id}:${tick}`) }));
  } catch {
    // Only the live parts.
  }
  return result;
}

// Channels: parts named after a conversation channel, for features that act per thread.

/** The conversation channels a flag's parts can name. Add 'sms' here once a feature handles SMS threads. */
export const CHANNELS = ['email', 'whatsapp'] as const;
export type FeatureChannel = typeof CHANNELS[number];

/** A thread's stored channel as a channel part: "wa" is WhatsApp; a channel no feature handles gives null. */
export function threadChannel(stored: unknown): FeatureChannel | null {
  const value = stored === 'wa' ? 'whatsapp' : stored;
  return (CHANNELS as readonly unknown[]).includes(value) ? value as FeatureChannel : null;
}

/** Whether a channel list covers a thread's (or draft's) stored channel ("wa" is WhatsApp). */
export function channelOn(channels: readonly string[], stored: unknown): boolean {
  const channel = threadChannel(stored);
  return channel !== null && channels.includes(channel);
}

const onlyChannels = (parts: readonly string[]): FeatureChannel[] => parts.filter((part): part is FeatureChannel => (CHANNELS as readonly string[]).includes(part));

/** featurePartsForCompany for a flag whose parts are channels, typed as channels:
 * `new Set(await featureChannelsForCompany(name => Deno.env.get(name), db, companyId, 'PRICE_GAP_BOX'))`. */
export async function featureChannelsForCompany(env: EnvRead, db: unknown, companyId: string, name: string): Promise<FeatureChannel[]> {
  return onlyChannels(await featurePartsForCompany(env, db, companyId, name));
}

/** The same for several companies with one read. */
export async function featureChannelsByCompany(env: EnvRead, db: unknown, companyIds: readonly string[], name: string): Promise<Map<string, FeatureChannel[]>> {
  const byCompany = await featurePartsByCompany(env, db, companyIds, name);
  return new Map([...byCompany].map(([id, parts]) => [id, onlyChannels(parts)]));
}
