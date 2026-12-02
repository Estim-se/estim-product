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

// Quotes are only saved as drafts ('utkast') today.
const quoteStatuses: Record<string, UiStatus> = {
  utkast: { label: 'Utkast', tone: 'wait' },
};

const unknown: UiStatus = { label: 'Okänd status', tone: 'neutral' };

export function threadUiStatus(status: string | null | undefined): UiStatus {
  return (status && threadStatuses[status]) || unknown;
}

export function quoteUiStatus(status: string | null | undefined): UiStatus {
  return (status && quoteStatuses[status]) || unknown;
}
