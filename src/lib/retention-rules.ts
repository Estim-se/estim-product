// Deletion of accounts without a company and of deactivated companies (#132): browser-safe rules shared by the daily
// job, the admin panel and the no-company page. The database (docs/access/account-retention.sql and
// company-retention.sql) enforces the same limits and is the last check before anything is deleted.
import { z } from 'zod';

export const DAY_MS = 86_400_000;
export const DEFAULT_WARNING_DAYS = [14, 9, 4, 3, 2, 1] as const;

export interface RetentionSettings {
  accountDays: number;
  companyDays: number;
  accountWarningDays: number[];
  companyWarningDays: number[];
  accountDeletionEnabled: boolean;
  companyDeletionEnabled: boolean;
}

/** The same rule as the database: 1-10 warnings, each 1-365 days before the deletion, one at least 7 days ahead. */
export function warningDaysProblem(days: number[], deleteAfterDays: number): string | null {
  if (days.length < 1 || days.length > 10) return 'Ange mellan 1 och 10 varningsdagar.';
  if (days.some(d => !Number.isInteger(d) || d < 1 || d > 365)) return 'Varningsdagar ska vara hela dagar mellan 1 och 365.';
  if (days.some(d => d >= deleteAfterDays)) return 'Varje varning ska komma före raderingsdagen.';
  if (!days.some(d => d >= 7)) return 'Minst en varning ska komma 7 dagar eller mer innan radering.';
  return null;
}

/** "14, 9, 4" → [14, 9, 4], largest first and without duplicates; null for anything that is not a list of numbers. */
export function parseWarningDays(text: string): number[] | null {
  const parts = text.split(/[,\s]+/).map(p => p.trim()).filter(Boolean);
  if (!parts.length || parts.some(p => !/^\d{1,3}$/.test(p))) return null;
  return [...new Set(parts.map(Number))].sort((a, b) => b - a);
}

const settingsSchema = z.object({
  accountDays: z.number().int().min(30).max(3650),
  companyDays: z.number().int().min(30).max(3650),
  accountWarningDays: z.array(z.number().int()).max(10),
  companyWarningDays: z.array(z.number().int()).max(10),
  accountDeletionEnabled: z.boolean(),
  companyDeletionEnabled: z.boolean(),
}).strict();

export function parseRetentionSettings(input: unknown): RetentionSettings {
  const s = settingsSchema.parse(input);
  const problem = warningDaysProblem(s.accountWarningDays, s.accountDays) ?? warningDaysProblem(s.companyWarningDays, s.companyDays);
  if (problem) throw new Error(problem);
  return s;
}

// ---------- The admin panel form ----------

export const GDPR_WARNING = 'Radering är avstängd. Personuppgifter sparas då utan tidsgräns, vilket kan strida mot GDPR:s krav på att inte spara uppgifter längre än nödvändigt. Stäng bara av tillfälligt, till exempel under utveckling.';

export type RetentionForm = { accountDays: string; companyDays: string; accountWarnings: string; companyWarnings: string; accountOn: boolean; companyOn: boolean };

export const settingsForm = (s: RetentionSettings): RetentionForm => ({
  accountDays: String(s.accountDays), companyDays: String(s.companyDays),
  accountWarnings: s.accountWarningDays.join(', '), companyWarnings: s.companyWarningDays.join(', '),
  accountOn: s.accountDeletionEnabled, companyOn: s.companyDeletionEnabled,
});

/** Turns the form into settings, or a Swedish problem. */
export function formSettings(form: RetentionForm): RetentionSettings | string {
  const accountDays = Number(form.accountDays), companyDays = Number(form.companyDays);
  if (![accountDays, companyDays].every(d => Number.isInteger(d) && d >= 30 && d <= 3650)) return 'Antal dagar ska vara mellan 30 och 3650.';
  const accountWarningDays = parseWarningDays(form.accountWarnings), companyWarningDays = parseWarningDays(form.companyWarnings);
  if (!accountWarningDays || !companyWarningDays) return 'Skriv varningsdagarna som siffror med komma emellan, till exempel 14, 9, 4, 3, 2, 1.';
  const problem = warningDaysProblem(accountWarningDays, accountDays) ?? warningDaysProblem(companyWarningDays, companyDays);
  if (problem) return problem;
  return { accountDays, companyDays, accountWarningDays, companyWarningDays, accountDeletionEnabled: form.accountOn, companyDeletionEnabled: form.companyOn };
}

/** The earliest warning in days before the deletion: the guaranteed notice. */
export const notice = (warningDays: number[]) => Math.max(...warningDays);

/** Whole days since the countdown started. */
export const daysSince = (since: string, now: number) => Math.floor((now - Date.parse(since)) / DAY_MS);

/**
 * The warning to send today, as the day of the countdown it belongs to, or null. Only the latest due warning is sent,
 * so a missed run never sends a pile of mails. Never twice in 20 hours.
 */
export function dueWarningDay(input: { day: number; deleteAfterDays: number; warningDays: number[]; lastWarningDay: number | null; lastWarnedAt: string | null; now: number }): number | null {
  if (input.lastWarnedAt && input.now - Date.parse(input.lastWarnedAt) < 20 * 3_600_000) return null;
  const due = input.warningDays.map(w => input.deleteAfterDays - w).filter(d => d <= input.day && (input.lastWarningDay == null || d > input.lastWarningDay));
  return due.length ? Math.max(...due) : null;
}

/** The day the deletion may happen: the set number of days, but never before the full notice after the first warning. */
export function deletionDate(input: { since: string; deleteAfterDays: number; warningDays: number[]; firstWarnedAt: string | null; now: number }): Date {
  const bySettings = Date.parse(input.since) + input.deleteAfterDays * DAY_MS;
  const byNotice = (input.firstWarnedAt ? Date.parse(input.firstWarnedAt) : input.now) + notice(input.warningDays) * DAY_MS;
  return new Date(Math.max(bySettings, byNotice));
}

export function formatSwedishDate(date: Date): string {
  return new Intl.DateTimeFormat('sv-SE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Stockholm' }).format(date);
}

const FOOTER = 'Har du frågor? Kontakta estim på support@estim.se eller 08-525 146 19.';

/** The warning to an account without a company. Plain text; **x** is bold. */
export function accountWarningMail(deleteOn: Date) {
  const date = formatSwedishDate(deleteOn);
  return {
    subject: `Ditt estim-konto raderas den ${date}`,
    heading: 'Ditt konto raderas snart',
    preheader: `Ditt estim-konto raderas den ${date} om du inte blir inbjuden till ett företag.`,
    pill: { text: 'Raderas snart', tone: 'amber' as const },
    rows: [['Raderas', date]] as [string, string][],
    paragraphs: [
      `Ditt estim-konto är inte längre kopplat till något företag. Därför raderas det automatiskt den **${date}**.`,
      'Blir du inbjuden till ett företag innan dess finns kontot kvar som vanligt.',
      'Vill du att kontot raderas tidigare kan du mejla support@estim.se.',
    ],
    footer: FOOTER,
  };
}

/** The warning to every member of a deactivated company. Plain text; **x** is bold. */
export function companyWarningMail(companyName: string | null, deleteOn: Date) {
  const date = formatSwedishDate(deleteOn);
  const named = companyName?.trim().replaceAll('*', '') || null;
  const company = named ?? 'Företaget';
  return {
    subject: `${company} raderas från estim den ${date}`,
    heading: 'Företagets konto raderas snart',
    preheader: `${company} är avstängt i estim och raderas den ${date}.`,
    pill: { text: 'Raderas snart', tone: 'amber' as const },
    rows: [...(named ? [['Företag', named] as [string, string]] : []), ['Raderas', date]] as [string, string][],
    paragraphs: [
      `**${company}** är avstängt i estim och raderas den **${date}**, tillsammans med företagets meddelanden, offerter, kunder och filer.`,
      'Ditt konto raderas samtidigt, om du inte har blivit inbjuden till ett annat företag.',
      'Vill ni fortsätta använda estim, eller har du frågor? Hör av dig till support@estim.se eller ring 08-525 146 19.',
    ],
    footer: FOOTER,
  };
}

/** The text version of a mail: the paragraphs without bold markers. */
export const plainText = (paragraphs: string[]) => paragraphs.map(p => p.replaceAll('**', '')).join('\n\n');

// ---------- Mailbox disconnect after deactivation (DEACTIVATION_DISCONNECTS_EMAIL) ----------

export const AUTO_DISCONNECT_ATTEMPTS = 7;
export const DISCONNECT_FAILED_EVENT = 'E-post kunde inte kopplas från';
export const DISCONNECT_STOPPED_EVENT = 'E-post: automatiska försök stoppade';
export type DisconnectReason = 'config' | 'unreachable' | 'key' | 'provider' | 'database' | 'missing' | 'unknown';

/** Why nylas-connect's system disconnect did not succeed, from its HTTP status (null: no answer). */
export function disconnectReason(status: number | null, configured = true): DisconnectReason {
  if (!configured) return 'config';
  if (status === null) return 'unreachable';
  if (status === 401) return 'key';
  if (status === 502) return 'provider';
  if (status === 500) return 'database';
  if (status === 404) return 'missing';
  return 'unknown';
}

export const DISCONNECT_REASON_TEXT: Record<DisconnectReason, string> = {
  config: 'En inställning saknas hos estim (SUPABASE_URL eller INTERNAL_FUNCTION_KEY).',
  unreachable: 'Mejlfunktionen svarade inte.',
  key: 'Mejlfunktionen godkände inte nyckeln (INTERNAL_FUNCTION_KEY).',
  provider: 'Leverantören (Nylas eller Unipile) bekräftade inte frånkopplingen.',
  database: 'Mejlfunktionen kunde inte läsa eller spara anslutningen.',
  missing: 'Företaget hittades inte.',
  unknown: 'Okänt fel.',
};

/** What the admin panel says about a deactivated company's mailbox, from the failed automatic attempts. */
export function mailboxStatusText(input: { failures: number; lastReason: DisconnectReason | null; stopped: boolean }): string {
  const reason = input.lastReason ? ` Senaste orsak: ${DISCONNECT_REASON_TEXT[input.lastReason]}` : '';
  if (input.stopped) return `E-posten kunde inte kopplas från efter ${AUTO_DISCONNECT_ATTEMPTS} försök.${reason} Åtgärda felet och klicka på Koppla från e-post.`;
  if (input.failures > 0) return `E-posten är fortfarande ansluten. Ett nytt försök görs automatiskt varje dag (${input.failures} av ${AUTO_DISCONNECT_ATTEMPTS} misslyckade).${reason}`;
  return 'E-posten är fortfarande ansluten. Ett försök att koppla från den görs automatiskt.';
}

// ---------- Status in the admin panel ----------

export type CompanyBlocker = 'ok' | 'gone' | 'active' | 'paused' | 'not_due' | 'unwarned' | 'samtal' | 'email' | string;

/** One line for a deactivated company in the admin panel. */
export function companyDeletionText(blocker: CompanyBlocker, deleteOn: Date | null): string {
  if (blocker === 'paused') return 'Radering av företag är avstängd.';
  if (blocker === 'samtal') return 'Raderas inte: företaget har Samtal-data.';
  if (blocker === 'email') return 'Raderas inte förrän e-posten är frånkopplad.';
  return deleteOn ? `Raderas tidigast ${formatSwedishDate(deleteOn)}.` : 'Raderingen räknas från första dagliga körningen.';
}
