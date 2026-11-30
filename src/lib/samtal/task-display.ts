// estim Samtal: how a task's due time and booking state are shown, in Inkorg and on the Samtal page. Browser-safe and
// pure. A date-only task shows its day (never an invented time); a stated time is shown with the day.
export type DisplayTask = { id: string; kind: string; due_at: string | null; due_date?: string | null; due_hint?: string | null; booking?: 'bokad' | 'preliminar' | null; state: string };

export function taskDue(t: Pick<DisplayTask, 'due_at' | 'due_date' | 'due_hint'>): string {
  if (t.due_at) return new Date(t.due_at).toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm', weekday: 'long', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  if (!t.due_date) return '';
  const day = new Date(`${t.due_date}T12:00:00Z`).toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm', weekday: 'long', day: 'numeric', month: 'short' });
  return t.due_hint ? `${day} ${t.due_hint}` : day;
}

// Appointments (site visit, work start) say whether they are booked; a stated booking state wins, otherwise a day with a
// clock time counts as booked and a day alone as preliminary.
export function taskBooking(t: Pick<DisplayTask, 'kind' | 'booking' | 'due_at' | 'due_date'>): string | null {
  if (t.kind !== 'platsbesok' && t.kind !== 'arbetsstart') return null;
  return t.booking === 'bokad' ? 'Bokat' : t.booking === 'preliminar' ? 'Preliminärt' : t.due_at ? 'Bokat' : t.due_date ? 'Preliminärt' : t.kind === 'platsbesok' ? 'Kräver besök, ej bokat' : 'Ej bokat';
}

const OPEN = new Set(['forslag', 'bekraftad']);
const dueKey = (t: DisplayTask) => t.due_at ?? (t.due_date ? `${t.due_date}T23:59:59Z` : '9999');

// Every open task of the given calls, once each, soonest first (undated last).
export function openTasksOf<T extends DisplayTask>(lists: (readonly T[] | undefined)[]): T[] {
  const byId = new Map<string, T>();
  for (const list of lists) for (const t of list ?? []) if (OPEN.has(t.state) && !byId.has(t.id)) byId.set(t.id, t);
  return [...byId.values()].sort((a, b) => dueKey(a) < dueKey(b) ? -1 : dueKey(a) > dueKey(b) ? 1 : 0);
}
