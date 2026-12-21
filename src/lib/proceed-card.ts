// PROCEED_CARD (plan item 15, parts email and whatsapp, off by default): the event "X vill gå vidare med
// prisuppskattning #N" is shown as a card with the next steps. The row itself is written by the database and is not
// changed; only how it is shown. Pure rules, shared by the card and its tests.
import { featurePartVisible, featureVisible } from './feature-flag';
import { threadChannel } from '../../supabase/functions/_shared/feature-flag';

type WorkspaceLike = Parameters<typeof featurePartVisible>[0];
type Msg = { from: string; text: string };

export function proceedCardOn(workspace: WorkspaceLike, channel: unknown): boolean {
  const part = threadChannel(channel);
  return Boolean(part) && featurePartVisible(workspace, 'PROCEED_CARD', part!);
}

/** The system row the customer's "Gå vidare" in the portal leaves in the conversation. */
export function isProceedEvent(m: Msg): boolean {
  return m.from === 'sys' && /\bvill gå vidare med prisuppskattning #\S+/u.test(m.text);
}

/** The next steps are offered on the latest such event only, and only until the company has written after it. */
export function nextStepsOpen(messages: readonly Msg[], event: Msg): boolean {
  const at = messages.lastIndexOf(event);
  if (at < 0) return false;
  return !messages.slice(at + 1).some(m => isProceedEvent(m) || m.from === 'vv' || m.from === 'ai');
}

const DAY = new Intl.DateTimeFormat('sv-SE', { weekday: 'long', day: 'numeric', month: 'long' });
const pad = (n: number) => String(n).padStart(2, '0');

/** "2026-12-17T09:00" (a datetime-local value) as "torsdag 17 december kl. 09:00"; null when it is not a time. */
export function visitSlotText(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value.trim());
  if (!m) return null;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  if (Number.isNaN(date.getTime()) || date.getDate() !== Number(m[3])) return null;
  return `${DAY.format(date)} kl. ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The reply draft that proposes the chosen times; null without a valid time. Nothing is sent: a person approves it. */
export function visitDraftText(firstName: string, slots: readonly string[], signature: string): string | null {
  const times = [...new Set(slots.map(visitSlotText).filter((t): t is string => Boolean(t)))];
  if (!times.length) return null;
  const hello = firstName.trim() ? `Hej ${firstName.trim()}!` : 'Hej!';
  const ask = times.length === 1
    ? `Passar det ${times[0]}?`
    : `Passar någon av de här tiderna?\n${times.map(t => `- ${t}`).join('\n')}`;
  return `${hello}\n\nTack för att du vill gå vidare. Innan vi ger en slutgiltig offert vill vi gärna titta på plats.\n\n${ask}\n\nSäg till om en annan tid passar bättre.${signature.trim() ? `\n\nMed vänlig hälsning\n${signature.trim()}` : ''}`;
}

/**
 * IP-H (IR 16): the event's parts. The database builds the text as name + " vill gå vidare med prisuppskattning #" +
 * number + (" — " + the customer's message), so the first " — " after the number separates the message; the name is
 * what the customer typed in the portal (decided_name). null when the text has another shape: show it as it is.
 */
export function parseProceed(text: string): { name: string; nr: string; message: string | null } | null {
  const m = /^(.+?) vill gå vidare med prisuppskattning #(\S+)(?: — ([\s\S]+))?$/u.exec(text.trim());
  if (!m) return null;
  const message = m[3]?.trim() ?? '';
  return { name: m[1]!.trim(), nr: m[2]!, message: message || null };
}

type HemMsg = Msg & { quote?: boolean | undefined; sentAt?: string | undefined };

/**
 * IP-H: the Hem card "Kunden vill gå vidare": its own flag IP_PROCEED_HEM (off by default, never turned on by
 * PROCEED_CARD=live), with PROCEED_CARD's part for the thread's channel.
 */
export function proceedHemOn(workspace: WorkspaceLike, channel: unknown): boolean {
  return proceedCardOn(workspace, channel) && featureVisible(workspace, 'IP_PROCEED_HEM');
}

export interface HemProceed { name: string; nr: string; message: string | null; cardName: string | null; at: string | null }

/**
 * The Hem card for a case, or null. The latest proceed event counts until a quote is sent after it (a new version
 * reached the customer), the case is completed, or the quote was accepted (the case is won); any other status (a
 * booked visit, a plain reply) keeps it. The portal name is shown; the customer card's name too when it differs.
 * Only the loaded messages are read: with LAZY_INBOX the workspace keeps per thread only the latest visible row among
 * the system rows, so a later system row (another event) can hide the proceed and the card leaves early. Hem never
 * reads history for this.
 */
export function hemProceed(thread: { name?: string | undefined; status?: string | undefined; msgs: readonly HemMsg[]; case?: { completedAt?: string | null | undefined } | null | undefined }): HemProceed | null {
  if (thread.status === 'vunnen' || thread.case?.completedAt) return null;
  let at = -1;
  thread.msgs.forEach((m, i) => { if (isProceedEvent(m)) at = i; });
  if (at < 0) return null;
  if (thread.msgs.slice(at + 1).some(m => (m.from === 'vv' || m.from === 'ai') && m.quote)) return null;
  const event = thread.msgs[at]!;
  const parsed = parseProceed(event.text);
  const name = parsed?.name ?? (thread.name ?? '').trim();
  const card = (thread.name ?? '').trim();
  return {
    name, nr: parsed?.nr ?? '', message: parsed?.message ?? null,
    cardName: card && card.toLocaleLowerCase('sv') !== name.toLocaleLowerCase('sv') ? card : null,
    at: event.sentAt ?? null,
  };
}

export const PROCEED_TEXT = {
  next: 'Förslag på nästa steg:',
  visit: 'Platsbesök', final: 'Slutgiltig offert', questions: 'Följdfrågor',
  visitIntro: 'Välj en eller flera tider att föreslå kunden.',
  addTime: 'Lägg till en tid', toDraft: 'Lägg tiderna i ett svarsutkast',
  replace: 'Det finns redan ett utkast. Ersätt texten med förslaget på tider?',
  // IP-H (IR 16)
  heading: (name: string, nr: string) => `${name} vill gå vidare med prisuppskattning #${nr}`,
  message: 'Meddelande:',
  hemTitle: 'Kunden vill gå vidare',
  hemCard: (name: string) => `Kund: ${name}`,
  hemOpen: 'Öppna konversationen',
  replyElsewhere: (name: string) => `Svarsrutan gäller ${name}. Öppna det ärendet för att skriva svaret.`,
} as const;
