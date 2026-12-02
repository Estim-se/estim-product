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
export type QuoteState = 'draft' | 'sent' | 'opened' | 'won';
type QuoteThread = Pick<Thread, 'status'> & { msgs: ReadonlyArray<Pick<Thread['msgs'][number], 'quote'>> };

export function quoteState(t: QuoteThread): QuoteState {
  if (t.status === 'vunnen') return 'won';
  if (!t.msgs.some((m) => m.quote)) return 'draft';
  if (t.status === 'oppnad') return 'opened';
  return 'sent';
}

const quoteStatuses: Record<QuoteState, UiStatus> = {
  draft: { label: 'Utkast', tone: 'wait' },
  sent: { label: 'Skickad', tone: 'neutral' },
  opened: { label: 'Öppnad', tone: 'neutral' },
  won: { label: 'Vunnen', tone: 'ok' },
};

const unknown: UiStatus = { label: 'Okänd status', tone: 'neutral' };

export function threadUiStatus(status: string | null | undefined): UiStatus {
  return (status && threadStatuses[status]) || unknown;
}

export function quoteUiStatus(t: QuoteThread): UiStatus {
  return quoteStatuses[quoteState(t)];
}
