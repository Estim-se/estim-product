// estim Samtal: how the tasks of a new call or voice note combine with the open tasks already on the same assignment.
// Browser-safe and pure, so the rules are tested without a database.
//   - an open quote task gets the new deadline instead of a second quote task;
//   - an open appointment of the same kind (site visit, work start, call back) is moved (new day, time and
//     booked/preliminary state) instead of a second one being added; a work start never moves a site visit;
//   - an open call-back without a new day is kept once;
//   - a task or reminder with the same title as an open one is not added again.
import { shortTitle } from './titles';

export type PlannedTask = { kind: string; title: string; due_at: string | null; due_date: string | null; due_hint: string | null; address: string | null; booking: 'bokad' | 'preliminar' | null };
export type OpenTask = { id: string; kind: string; title: string | null; due_date: string | null; due_at: string | null; due_hint: string | null };
export type TaskUpdate = { id: string; values: Partial<Pick<PlannedTask, 'title' | 'due_at' | 'due_date' | 'due_hint' | 'booking'>> };

// The same instant whatever its text form ("…Z" from code, "…+00:00" from the database).
const sameInstant = (a: string | null, b: string | null) => a === b || a !== null && b !== null && Date.parse(a) === Date.parse(b);
const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toLocaleLowerCase('sv') === (b ?? '').trim().toLocaleLowerCase('sv');

export function mergeFollowUpTasks(planned: PlannedTask[], open: OpenTask[]): { inserts: PlannedTask[]; updates: TaskUpdate[] } {
  const inserts: PlannedTask[] = [], updates: TaskUpdate[] = [], used = new Set<string>();
  for (const t of planned) {
    const existing = open.filter(o => o.kind === t.kind && !used.has(o.id));
    const scheduled = !!(t.due_date || t.due_at);
    if (t.kind === 'offert' && existing[0]) {
      used.add(existing[0].id);
      const sameDayNoTime = !t.due_at && !!t.due_date && t.due_date === existing[0].due_date;
      if (scheduled && !sameDayNoTime) updates.push({ id: existing[0].id, values: { due_date: t.due_date, due_at: t.due_at, due_hint: t.due_hint } });
      continue;
    }
    if ((t.kind === 'platsbesok' || t.kind === 'arbetsstart' || t.kind === 'ring_tillbaka' && scheduled) && existing[0]) {
      // A changed appointment moves the open one of the same kind; one without a new time keeps the existing one.
      const visit = existing[0]; used.add(visit.id);
      const values: TaskUpdate['values'] = {};
      // The same day said again without a time keeps the time already saved; a new day or a new time moves it.
      const sameDayNoTime = !t.due_at && !!t.due_date && t.due_date === visit.due_date;
      if (scheduled && !sameDayNoTime && (visit.due_date !== t.due_date || !sameInstant(visit.due_at, t.due_at))) Object.assign(values, { due_date: t.due_date, due_at: t.due_at, due_hint: t.due_hint });
      if (t.booking) values.booking = t.booking;
      if (t.title && !(visit.title ?? '').toLocaleLowerCase('sv').includes(t.title.toLocaleLowerCase('sv'))) values.title = shortTitle(visit.title ? `${visit.title} · ${t.title}` : t.title, 200);
      if (Object.keys(values).length) updates.push({ id: visit.id, values });
      continue;
    }
    if (t.kind === 'ring_tillbaka' && existing.length && !scheduled) continue;
    if ((t.kind === 'uppgift' || t.kind === 'paminnelse') && existing.some(o => same(o.title, t.title))) continue;
    inserts.push(t);
  }
  return { inserts, updates };
}
