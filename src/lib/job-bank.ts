// Browser side of the job bank (flag JOB_BANK, parts email and whatsapp; supabase/functions/_shared/job-bank.ts).
// The box "Gör ni detta?" takes the place of the empty draft write-reply saved with "Gör ni detta: X"; with the flag
// off for the thread's channel nothing here returns anything, so every screen is unchanged.
import { featurePartVisible } from './feature-flag';
import { threadChannel } from '../../supabase/functions/_shared/feature-flag';
import { jobAskNames, withoutJobAsk } from '../../supabase/functions/_shared/job-bank';

export { withoutJobAsk };

type WorkspaceLike = Parameters<typeof featurePartVisible>[0];

export function jobBankOn(workspace: WorkspaceLike, channel: unknown): boolean {
  const part = threadChannel(channel);
  return Boolean(part) && featurePartVisible(workspace, 'JOB_BANK', part!);
}

/** The work to ask about: only for a covered channel and the empty, untouched draft (as the price box). */
export function jobAskVisible(workspace: WorkspaceLike, channel: unknown, draft: { text: string; edited?: boolean; manual?: boolean; warn?: readonly string[] } | undefined | null): string[] {
  if (!draft || !jobBankOn(workspace, channel)) return [];
  if (draft.text.trim() || draft.edited || draft.manual) return [];
  return jobAskNames(draft.warn);
}

/** The craftsman's answer per item: yes, not now (a no for NOT_NOW_DAYS, then asked again) or never. */
export type JobChoice = 'ja' | 'inte_nu' | 'aldrig';

/** What an answer means: the rows to save in the bank and the items to decline in this conversation. */
export function jobAnswers(rows: readonly { item: string; name: string; choice: JobChoice }[]): { bank: JobBankAnswer[]; declined: string[] } {
  return {
    bank: rows.map(r => ({ name: r.name.trim(), does: r.choice === 'ja', ...(r.choice === 'inte_nu' ? { notNow: true } : {}) })),
    declined: rows.filter(r => r.choice !== 'ja').map(r => r.item),
  };
}

export interface JobBankRow { id: string; name: string; does: boolean; ask_again_at: string | null; source: string; updated_at: string }
/** notNow: a no that lasts NOT_NOW_DAYS; the server sets the time. */
export type JobBankAnswer = { name: string; does: boolean; notNow?: boolean | undefined };

export const JOB_BANK_TEXT = {
  heading: 'Gör ni det här jobbet?',
  intro: 'Kunden frågar om arbete som inte finns i er prislista. Svara innan AI:n ställer detaljfrågor till kunden. Svaret sparas i er jobbank, så att AI:n inte frågar i onödan.',
  yes: 'Ja, det gör vi', notNow: 'Inte just nu', never: 'Nej, aldrig',
  notNowHelp: 'Inte just nu: AI:n tackar nej till sådana jobb i 30 dagar utan att fråga er, i alla ärenden. Sedan får ni frågan igen.',
  neverHelp: 'Nej, aldrig: sparas i jobbanken. AI:n tackar nej utan att fråga er. Går att ändra under Inställningar.',
  saveAs: 'Sparas som', saveAsHelp: 'Korta gärna namnet så att svaret gäller fler förfrågningar, till exempel "Laddbox".',
  submit: 'Spara och fortsätt', working: 'Sparar…',
  failed: 'Kunde inte spara svaret. Försök igen.',
  missing: 'Jobbanken är inte aktiverad i databasen ännu.',
} as const;

/** The answer a saved row stands for. A row with an end time is "Inte just nu", also after the time has passed. */
export function jobBankStatus(row: Pick<JobBankRow, 'does' | 'ask_again_at'>): JobChoice {
  return row.does ? 'ja' : row.ask_again_at ? 'inte_nu' : 'aldrig';
}
