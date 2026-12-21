// IP-C (flag IP_NOTIFY_RULES, part email; plan C1.8 and the user's decision 8): reminders to the company's owners
// while the mailbox connection stays lost, after 1, 3, 6, 11, 21 and 41 days, then none. Pure rules and the mail;
// the daily worker (connection-reminders-worker.server.ts) reads and sends.
import type { CardMail } from './email-card';
import { partSecretStates, testCompaniesOn } from '../../supabase/functions/_shared/feature-flag';

/** Days after the first "connection lost" mail when each reminder is due; step N is REMINDER_DAYS[N - 1]. */
export const REMINDER_DAYS = [1, 3, 6, 11, 21, 41] as const;
export const DAY_MS = 24 * 60 * 60_000;
/**
 * A step counts as due this much before its exact time, so a daily run at a fixed hour sends it on the right day
 * instead of up to a day late.
 */
export const DUE_SLACK_MS = 12 * 60 * 60_000;
/** The first notice the mailbox webhook sends (notifyConnectionLost); it starts a series. */
export const LOST_EVENT = 'Koppla-om-notis skickad';
/** One audit entry per reminder, with its series and step, so a step is never sent twice. */
export const REMINDER_EVENT = 'Koppla-om-påminnelse skickad';
/** A person disconnected the mailbox on purpose: no reminders. */
export const DISCONNECT_EVENT = 'E-post frånkopplad';

/**
 * Whether the scheduled route runs at all, without a database read: IP_NOTIFY_RULES live for email, or left to the
 * page "Tester" while test companies are on (TEST_COMPANY). Otherwise the route answers {"enabled":false}.
 */
export function connectionRemindersEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const state = partSecretStates(env['IP_NOTIFY_RULES'], ['email', 'whatsapp'])['email'];
  return state === 'live' || (state === 'page' && testCompaniesOn(env['TEST_COMPANY']));
}

/**
 * The step to send now, or null. Only the latest step that is due (with DUE_SLACK_MS) and later than every step already
 * sent: a run that was missed never sends two reminders at once, and an earlier step is never sent after a later one.
 */
export function dueStep(lostAt: number, sentSteps: readonly number[], now: number): number | null {
  const last = sentSteps.reduce((max, s) => Math.max(max, s), 0);
  let step: number | null = null;
  REMINDER_DAYS.forEach((days, i) => {
    if (i + 1 > last && lostAt + days * DAY_MS - DUE_SLACK_MS <= now) step = i + 1;
  });
  return step;
}

/** Why no reminder goes out for a series (for the run's counts; never shown to the company). */
export type StopReason = 'reconnected' | 'disconnected' | 'inactive' | 'no_owner';

/**
 * The checks made at send time, in order: the mailbox works again (or was replaced by a working one, or removed), a
 * person disconnected it, the company is deactivated or deleted, or it has no owner.
 */
export function stopReason(input: {
  connection: { status: string } | null;
  disconnectedSince: boolean;
  company: { active?: boolean | null } | null;
  owners: number;
}): StopReason | null {
  if (!input.connection || input.connection.status === 'active') return 'reconnected';
  if (input.disconnectedSince) return 'disconnected';
  if (!input.company || input.company.active !== true) return 'inactive';
  if (input.owners === 0) return 'no_owner';
  return null;
}

const plain = (value: string | null | undefined, max: number) =>
  Array.from(value ?? '', ch => (ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f ? ' ' : ch)).join('').replace(/\s+/g, ' ').trim().slice(0, max);

/** The whole days the connection has been lost, as the mail states them (at least one). */
export function elapsedDays(lostAt: number, now: number): number {
  return Math.max(1, Math.round((now - lostAt) / DAY_MS));
}

/** The reminder mail for one owner. No customer data: the mailbox address and the company name only. */
export function reminderMail(input: { step: number; days: number; mailbox: string; companyName: string | null | undefined; reconnectUrl: string }): { subject: string; card: Omit<CardMail, 'appUrl'> } {
  const firm = plain(input.companyName, 120).replace(/\*/g, '') || 'ditt företag';
  const days = Math.max(1, Math.round(input.days));
  const last = input.step >= REMINDER_DAYS.length;
  const mailbox = plain(input.mailbox, 200);
  const since = `${days} ${days === 1 ? 'dag' : 'dagar'}`;
  return {
    subject: last ? 'Sista påminnelsen: E-postkopplingen i estim behöver förnyas' : 'Påminnelse: E-postkopplingen i estim behöver förnyas',
    card: {
      preheader: `Kopplingen till brevlådan har varit avbruten i ${since}. Nya kundmejl hämtas inte in.`,
      pill: { text: 'Åtgärd krävs', tone: 'red' },
      heading: 'E-postkopplingen behöver fortfarande förnyas',
      intro: [
        `Kopplingen till din brevlåda har varit avbruten i ${since}. Nya kundmejl hämtas inte in till estim förrän du har kopplat om brevlådan.`,
        ...(last ? ['Det här är den sista påminnelsen.'] : []),
      ],
      sections: [{ kind: 'rows', rows: [...(mailbox ? [['Brevlåda', mailbox] as [string, string]] : []), ['Företag', firm]] }],
      button: { label: 'Koppla om e-posten', url: input.reconnectUrl },
      fallbackLink: true,
      footer: [`Du får det här mejlet eftersom du är ägare i ${firm} i estim.`, 'estim · estim.se'],
    },
  };
}
