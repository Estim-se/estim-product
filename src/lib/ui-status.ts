import type { Thread } from '@/data/inbox';

export type StatusTone = 'wait' | 'neutral' | 'ok' | 'warn' | 'risk';
export type UiStatus = { label: string; tone: StatusTone };

// Thread states allowed by the threads table today.
const threadStatuses: Record<string, UiStatus> = {
  analys: { label: 'Analyseras', tone: 'neutral' },
  svar: { label: 'Väntar på dig', tone: 'wait' },
  ai: { label: 'AI svarar', tone: 'neutral' },
  skickad: { label: 'Skickat', tone: 'ok' },
  oppnad: { label: 'Öppnad', tone: 'ok' },
  bokat: { label: 'Bokat', tone: 'ok' },
  vunnen: { label: 'Vunnen', tone: 'ok' },
};

// quotes.status is always 'utkast', so the quote state is derived from the
// thread with the same rules as qStatus in context-panel.tsx.
// The optional decision is the customer's answer on the latest sent version (sent_quotes, flag QUOTE_PORTAL):
// declined, withdrawn (by the company, "Dra in offert") and proceeded get their own state; accepted changes nothing
// (Vunnen comes from the thread status).
export type QuoteState = 'draft' | 'sent' | 'opened' | 'won' | 'declined' | 'withdrawn' | 'proceeded';
type QuoteThread = Pick<Thread, 'status'> & { msgs: ReadonlyArray<Pick<Thread['msgs'][number], 'quote'>> };

export function quoteState(t: QuoteThread, decision?: string | null): QuoteState {
  if (t.status === 'vunnen') return 'won';
  if (!t.msgs.some((m) => m.quote)) return 'draft';
  if (decision === 'declined') return 'declined';
  if (decision === 'withdrawn') return 'withdrawn';
  if (decision === 'proceeded') return 'proceeded';
  if (t.status === 'oppnad') return 'opened';
  return 'sent';
}

const quoteStatuses: Record<QuoteState, UiStatus> = {
  draft: { label: 'Utkast', tone: 'wait' },
  sent: { label: 'Skickad', tone: 'neutral' },
  opened: { label: 'Öppnad', tone: 'neutral' },
  won: { label: 'Vunnen', tone: 'ok' },
  declined: { label: 'Avböjd', tone: 'risk' },
  withdrawn: { label: 'Återkallad', tone: 'neutral' },
  proceeded: { label: 'Går vidare', tone: 'ok' },
};

const unknown: UiStatus = { label: 'Okänd status', tone: 'neutral' };

export function threadUiStatus(status: string | null | undefined): UiStatus {
  return (status && threadStatuses[status]) || unknown;
}

export function quoteUiStatus(t: QuoteThread, decision?: string | null): UiStatus {
  return quoteStatuses[quoteState(t, decision)];
}
