// estim Samtal (Ring estim): what a validated voice note hands to the existing Inkorg. Browser-safe and pure.
//
// ringRequestText is the Inkorg message of the request. The existing quote engine (interpret-request) reads it as the
// conversation, so it carries EVERY work item with its quantity (said or estimated), changes and removals from a
// follow-up note, measurements, materials, agreements, appointments and what is uncertain, never only the first item.
// Prices are never written here: the quote engine prices from the company's catalogue and marks what it cannot price.
import type { Due, VoiceNote } from './voice-note';
import { shortTitle } from '../a10/titles';
import { WORK_TYPE_LABEL, type ScopeItem, type ScopeResult, type WorkType } from './scope';

const day = (d: Due) => {
  if (!d) return null;
  const date = new Date(`${d.date}T12:00:00Z`).toLocaleDateString('sv-SE', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Stockholm' });
  const time = d.due_at ? new Date(d.due_at).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Stockholm' }) : null;
  return time ? `${date} kl. ${time}` : date;
};
const APPOINTMENT_LABEL: Record<string, string> = { platsbesok: 'Platsbesök', arbetsstart: 'Arbetsstart', aterkoppling: 'Återkoppling', annat: 'Tid' };
const amount = (q: number | null, unit: string | null) => q === null ? null : `${String(q).replace('.', ',')} ${unit?.trim() || 'st'}`;

// Work items: from the structured list when present, else the plain work texts of older notes.
export function ringWorkItems(note: VoiceNote) {
  const items = note.work_items ?? [];
  return items.length ? items : note.work.map(text => ({ text, quantity: null, unit: null, quantity_kind: null, change: 'ny' as const, work_type: 'annat' as const }));
}

// Said exactly, estimated (to be checked) or missing.
const certaintyOf = (q: string | null, kind: 'angiven' | 'uppskattad' | null | undefined) => q ? (kind === 'uppskattad' ? `${q}, uppskattat – kontrollera` : `${q}, angivet`) : 'antal saknas – kontrollera';
const typed = (text: string, type: WorkType | undefined) => `${WORK_TYPE_LABEL[type ?? 'annat']}: ${text}`;
// Read by the existing quote engine together with the list: the type of work is part of the work, so a catalogue item
// for another type of work does not cover the line, and a line without a matching item stays visible as unpriced.
const CATALOGUE_NOTE = 'Arbetstypen (nyinstallation, byte, reparation, demontering) hör till arbetet: ett katalogmoment för en annan arbetstyp motsvarar inte raden. Finns inget moment för arbetstypen ska raden stå utan moment (Ej i prislista) så att den kontrolleras.';

/**
 * The Inkorg message of a voice note.
 * @param reconciled the assignment's complete current scope after this note (a follow-up on an existing assignment);
 *   without it the note's own work items are listed (a new assignment, or a note handed off after review)
 */
export function ringRequestText(note: VoiceNote, startedAt: string, reconciled?: ScopeResult | null) {
  const at = new Date(startedAt).toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm', dateStyle: 'short', timeStyle: 'short' });
  const c = note.customer, lines: string[] = [];
  const add = (label: string, value: string | null | undefined) => { if (value) lines.push(`${label}: ${value}`); };
  lines.push(`Röstanteckning från hantverkaren ${at}. Sammanfattning ur anteckningen; inget har skickats till kunden.`);
  add('Kund', c.name); add('Adress', [c.address, c.place].filter(Boolean).join(', ')); add('Kundens telefon', c.phone ?? null); add('Projekt', note.project);
  const work = ringWorkItems(note);
  const describe = (w: ReturnType<typeof ringWorkItems>[number]) => `- ${typed(w.text, w.work_type)} (${certaintyOf(amount(w.quantity, w.unit), w.quantity_kind)})`;
  if (reconciled) {
    // One complete list: every requirement that applies after this note, with what this note did to it.
    const changedFrom = new Map(reconciled.changed.map(c => [c.item.id, c.before])), added = new Set(reconciled.added.map(a => a.id));
    const status = (i: ScopeItem) => added.has(i.id) ? 'nytt i denna anteckning' : changedFrom.has(i.id) ? `ändrat från ${amount(changedFrom.get(i.id)!.quantity, changedFrom.get(i.id)!.unit) ?? 'antal saknas'}` : 'oförändrat';
    if (reconciled.scope.items.length) lines.push('Gällande arbeten för uppdraget efter denna anteckning (hela listan, ersätter tidigare listor):',
      ...reconciled.scope.items.map(i => `- ${typed(i.text, i.work_type)} (${certaintyOf(amount(i.quantity, i.unit), i.quantity_kind)}; ${status(i)})`));
    if (reconciled.removed.length) lines.push('Tas bort ur offerten:', ...reconciled.removed.map(i => `- ${typed(i.text, i.work_type)}`));
    if (reconciled.scope.items.length) lines.push(CATALOGUE_NOTE);
  } else {
    const added = work.filter(w => w.change === 'ny'), changed = work.filter(w => w.change === 'andrad'), removed = work.filter(w => w.change === 'borttagen');
    if (added.length) lines.push('Arbeten att offerera:', ...added.map(describe));
    if (changed.length) lines.push('Ändringar av tidigare arbeten (ersätter tidigare antal):', ...changed.map(describe));
    if (removed.length) lines.push('Tas bort ur offerten:', ...removed.map(w => `- ${typed(w.text, w.work_type)}`));
    if (added.length || changed.length) lines.push(CATALOGUE_NOTE);
  }
  if (note.measurements.length) lines.push('Mått:', ...note.measurements.map(m => `- ${m.text}${m.quantity === null ? '' : ` (${amount(m.quantity, m.unit)})`}`));
  if (note.materials.length) lines.push('Materialbehov (beställs inte automatiskt):',
    ...note.materials.map(m => `- ${m.item} (${m.quantity === null ? 'antal saknas – kontrollera' : `${amount(m.quantity, m.unit)}, ${m.certainty === 'angiven' ? 'angivet' : m.certainty === 'uppskattad' ? 'uppskattat – kontrollera' : 'osäkert'}`})`));
  if (note.agreements.length) lines.push('Överenskommet:', ...note.agreements.map(a => `- ${a}`));
  const appointments = note.appointments ?? [];
  if (appointments.length) lines.push('Tider:', ...appointments.map(a => `- ${APPOINTMENT_LABEL[a.type ?? 'annat']}: ${a.title}, ${day(a.due) ?? 'tid ej bestämd'} (${a.status === 'bokad' ? 'bokad' : 'preliminär'})`));
  if (note.quote.needed) lines.push(`Offert ska tas fram${note.quote.due ? `, senast ${day(note.quote.due)}` : ''}.`);
  if (note.customer_notes.length) lines.push('Om kunden:', ...note.customer_notes.map(n => `- ${n}`));
  if (note.follow_ups.length) lines.push('Uppföljning:', ...note.follow_ups.map(n => `- ${n}`));
  const unclear = [...note.uncertain, ...(reconciled?.uncertain ?? [])];
  if (unclear.length) lines.push('Oklart – kontrollera:', ...unclear.map(u => `- ${u}`));
  return lines.join('\n').slice(0, 30000);
}

// The assignment title: the project as said, else the work items, short.
export function ringTitle(note: VoiceNote) {
  const work = ringWorkItems(note).filter(w => w.change !== 'borttagen').map(w => w.text);
  return shortTitle(note.project || work.slice(0, 2).join(', ')) || 'Arbete';
}

export type RingTask = { kind: 'platsbesok' | 'arbetsstart' | 'ring_tillbaka' | 'uppgift' | 'paminnelse' | 'offert'; title: string; due_at: string | null; due_date: string | null; due_hint: null; address: string | null; booking: 'bokad' | 'preliminar' | null };
const due = (d: Due) => ({ due_at: d?.due_at ?? null, due_date: d?.date ?? null, due_hint: null });

// Each appointment type is its own task kind, so a work start never becomes a site visit and a follow-up moves the right
// one: a site visit, the start of the work, a call back (ring_tillbaka) or another dated task.
const KIND_OF: Record<string, RingTask['kind']> = { platsbesok: 'platsbesok', arbetsstart: 'arbetsstart', aterkoppling: 'ring_tillbaka', annat: 'uppgift' };
// Tasks and reminders for the employee: appointments (booked or preliminary), tasks, reminders and the quote deadline.
export function ringTasks(note: VoiceNote): RingTask[] {
  const address = [note.customer.address, note.customer.place].filter(Boolean).join(', ') || null;
  return [
    ...(note.appointments ?? []).map(a => { const kind = KIND_OF[a.type ?? 'annat']!; return { kind, title: shortTitle(a.title, 200), ...due(a.due), address: kind === 'platsbesok' || kind === 'arbetsstart' ? address : null, booking: a.status }; }),
    ...note.tasks.map(t => ({ kind: 'uppgift' as const, title: shortTitle(t.title, 200), ...due(t.due), address: null, booking: null })),
    ...note.reminders.map(t => ({ kind: 'paminnelse' as const, title: shortTitle(t.title, 200), ...due(t.due), address: null, booking: null })),
    ...(note.quote.needed ? [{ kind: 'offert' as const, title: 'Skapa offert', ...due(note.quote.due), address: null, booking: null }] : []),
  ].slice(0, 20);
}
