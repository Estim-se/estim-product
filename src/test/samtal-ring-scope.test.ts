// estim Samtal, Ring estim reliability: spoken times, follow-up task merges, approximate material quantities, the type
// of work, scope reconciliation across consecutive notes, the Inkorg message, task display and the restart of stalled
// quote jobs. Pure functions and fakes only: synthetic, fictional data; no database, network or AI.
import { describe, expect, it, vi } from 'vitest';
import { resolveSwedishDeadline, spokenTime } from '@/lib/samtal/ring/deadline';
import { mergeFollowUpTasks, type OpenTask, type PlannedTask } from '@/lib/samtal/a10/follow-up-tasks';
import { validateVoiceNote, type VoiceNote } from '@/lib/samtal/ring/voice-note';
import { applyScopeAnswer, initialScope, mentions, readScope, scopeForAi } from '@/lib/samtal/ring/scope';
import { ringRequestText } from '@/lib/samtal/ring/summary';
import { openTasksOf, taskBooking, taskDue, type DisplayTask } from '@/lib/samtal/task-display';
import { restartStalledHandoffJobs } from '@/lib/samtal/a10/stalled-jobs.server';
import type { Transcript } from '@/lib/samtal/transcript';

const CALLED = '2026-11-30T09:00:00Z'; // a Monday, 10:00 in Stockholm
const segs = (lines: string[]): Transcript => ({ service: 'test', model: 'test', language: 'sv', segments: lines.map((text, i) => ({ start: i * 6, end: i * 6 + 6, speaker: null, text })) });
const at = (i: number) => ({ start: i * 6, end: i * 6 + 6 });
const f = (value: string | null, i = 0) => ({ value, source: value ? at(i) : null });

describe('spoken times and dates', () => {
  it('reads clock times as digits, Swedish number words, half and quarter hours, and the colon form', () => {
    expect(['klockan nio', 'kl 9', 'kl. 14:30', 'klockan 7.15', '09:00', 'halv tio', 'kvart över åtta', 'kvart i nio', 'klockan tjugotre', 'klockan ett'].map(spokenTime))
      .toEqual(['09:00', '09:00', '14:30', '07:15', '09:00', '09:30', '08:15', '08:45', '23:00', '01:00']);
  });
  it('never reads a time that is not one: impossible hours, dates written with a dot, counts of things', () => {
    expect(['kl 25', 'klockan 27', 'den 8.12', 'sex uttag', 'tio meter kabel', 'åtta dagar'].map(spokenTime)).toEqual([null, null, null, null, null, null]);
  });
  it('a date with a spoken time becomes an instant in Swedish time; a date alone stays date-only', () => {
    expect(resolveSwedishDeadline('måndag den 7 december klockan nio', CALLED)).toMatchObject({ date: '2026-12-07', due_at: '2026-12-07T08:00:00.000Z', time_source: 'angiven' });
    expect(resolveSwedishDeadline('den sjunde december kl 13', CALLED)).toMatchObject({ date: '2026-12-07', due_at: '2026-12-07T12:00:00.000Z' });
    expect(resolveSwedishDeadline('torsdag halv åtta', CALLED)).toMatchObject({ date: '2026-12-03', due_at: '2026-12-03T06:30:00.000Z' });
    expect(resolveSwedishDeadline('den 7 december', CALLED)).toMatchObject({ date: '2026-12-07', due_at: null, time_source: null });
  });
});

describe('follow-up tasks keep what was said', () => {
  const open: OpenTask[] = [{ id: 'w', kind: 'arbetsstart', title: 'Arbetsstart', due_date: '2026-12-07', due_at: '2026-12-07T08:00:00.000Z', due_hint: null },
    { id: 'q', kind: 'offert', title: 'Skapa offert', due_date: '2026-12-04', due_at: '2026-12-04T15:00:00.000Z', due_hint: null }];
  const plan = (kind: string, due_date: string | null, due_at: string | null, booking: PlannedTask['booking'] = null): PlannedTask => ({ kind, title: kind === 'offert' ? 'Skapa offert' : 'Arbetsstart', due_date, due_at, due_hint: null, address: null, booking });
  it('the same day said again without a time keeps the saved time (work start and quote deadline)', () => {
    const r = mergeFollowUpTasks([plan('arbetsstart', '2026-12-07', null, 'bokad'), plan('offert', '2026-12-04', null)], open);
    expect(r.inserts).toEqual([]);
    expect(r.updates).toEqual([{ id: 'w', values: { booking: 'bokad' } }]);
  });
  it('a new time or a new day moves the appointment; a new day without a time has no time', () => {
    expect(mergeFollowUpTasks([plan('arbetsstart', '2026-12-07', '2026-12-07T12:00:00.000Z')], open).updates[0]!.values).toMatchObject({ due_at: '2026-12-07T12:00:00.000Z' });
    expect(mergeFollowUpTasks([plan('arbetsstart', '2026-12-09', null, 'preliminar')], open).updates[0]!.values).toMatchObject({ due_date: '2026-12-09', due_at: null, booking: 'preliminar' });
  });
});

const NOTE_LINES = ['Var hos Lena Nordin på Sjövägen 12 i Tyresö idag.', 'Fyra befintliga uttag i köket byts till jordade dubbeluttag och vi sätter upp en ny taklampa i hallen.',
  'Vi drar ungefär tjugo meter kabel och behöver exakt fyra dosor.', 'Arbetsstart måndag den 7 december klockan nio, det är bokat.', 'Påminn mig att kontrollera elcentralen.'];
const rawNote = (over: Record<string, unknown> = {}) => ({ classification: 'jobb', private_spans: [], customer: { name: f('Lena Nordin'), address: f('Sjövägen 12'), place: f('Tyresö'), phone: f(null) },
  project: f(null), work: [], agreements: [], measurements: [], tasks: [], customer_notes: [], follow_ups: [], uncertain: [], quote: { needed: true, deadline: null, source: at(1) },
  work_items: [{ text: 'Byte av befintliga uttag i köket till jordade dubbeluttag', quantity: 4, unit: 'st', quantity_kind: 'angiven', change: 'ny', work_type: 'byte', source: at(1) },
    { text: 'Ny taklampa i hallen', quantity: 1, unit: 'st', quantity_kind: 'angiven', change: 'ny', work_type: 'nyinstallation', source: at(1) }],
  materials: [{ item: 'kabel', quantity: 20, unit: 'm', quantity_kind: 'uppskattad', source: at(2) }, { item: 'dosor', quantity: 4, unit: 'st', quantity_kind: 'angiven', source: at(2) }],
  appointments: [{ title: 'Arbetsstart', type: 'arbetsstart', when: 'måndag den 7 december klockan nio', status: 'bokad', source: at(3) }],
  reminders: [{ title: 'Kontrollera elcentralen', when: null, source: at(4) }], ...over });
const firstNote = (): VoiceNote => validateVoiceNote(rawNote(), segs(NOTE_LINES), CALLED);

describe('the voice note keeps the type of work and approximate quantities', () => {
  it('an approximate material quantity is estimated, an exact one stated; a work item keeps its type of work', () => {
    const n = firstNote();
    expect(n.materials.map(m => [m.item, m.quantity, m.certainty])).toEqual([['kabel', 20, 'uppskattad'], ['dosor', 4, 'angiven']]);
    expect(n.work_items!.map(w => [w.work_type, w.quantity])).toEqual([['byte', 4], ['nyinstallation', 1]]);
    expect(n.appointments![0]!.due).toMatchObject({ date: '2026-12-07', due_at: '2026-12-07T08:00:00.000Z' });
  });
  it('older answers without a type of work or quantity kind still validate (work counts as other, materials as stated)', () => {
    const n = validateVoiceNote(rawNote({ work_items: [{ text: 'Ny taklampa i hallen', quantity: 1, unit: 'st', quantity_kind: 'angiven', change: 'ny', source: at(1) }],
      materials: [{ item: 'kabel', quantity: 20, unit: 'm', source: at(2) }] }), segs(NOTE_LINES), CALLED);
    expect(n.work_items![0]!.work_type).toBe('annat');
    expect(n.materials[0]!.certainty).toBe('angiven');
  });
  it('the Inkorg message labels the type of work and asks to check estimated quantities', () => {
    const text = ringRequestText(firstNote(), CALLED);
    expect(text).toContain('- Byte: Byte av befintliga uttag i köket till jordade dubbeluttag (4 st, angivet)');
    expect(text).toContain('- Nyinstallation: Ny taklampa i hallen (1 st, angivet)');
    expect(text).toContain('- kabel (20 m, uppskattat – kontrollera)');
    expect(text).toContain('- dosor (4 st, angivet)');
    expect(text).toContain('ett katalogmoment för en annan arbetstyp motsvarar inte raden');
  });
});

describe('scope reconciliation across consecutive notes', () => {
  const scope1 = () => initialScope(firstNote());
  const answer = (previous: unknown[], added: unknown[] = [], uncertain: unknown[] = []) => ({ previous, added, uncertain });
  const prev = (id: string, status: string, quantity: number | null = null, source: { start: number; end: number } | null = null) => ({ id, status, quantity, unit: quantity === null ? null : 'st', quantity_kind: quantity === null ? null : 'angiven', source });

  it('the first note sets the scope with ids and types; a stored scope is read back, an invalid one is not', () => {
    expect(scope1().items.map(i => [i.id, i.work_type, i.quantity])).toEqual([['S1', 'byte', 4], ['S2', 'nyinstallation', 1]]);
    expect(readScope(JSON.parse(JSON.stringify(scope1())))).toEqual(scope1());
    expect(readScope({ items: [{ id: 'x', text: '' }] })).toBeNull();
    expect(scopeForAi(scope1())).toContain('S1 | Byte | Byte av befintliga uttag i köket till jordade dubbeluttag | 4 st');
  });
  it('an addition keeps the earlier requirement unchanged: "keep the four, add two new" gives 4 replacements and 2 new installations', () => {
    const t = segs(['Ringde Lena Nordin på Sjövägen 12 igen.', 'De fyra bytena i köket står kvar.', 'Hon vill också ha två nya jordade dubbeluttag i sovrummet.']);
    const r = applyScopeAnswer(scope1(), answer([prev('S1', 'oforandrad'), prev('S2', 'oforandrad')],
      [{ text: 'Nya jordade dubbeluttag i sovrummet', work_type: 'nyinstallation', quantity: 2, unit: 'st', quantity_kind: 'angiven', source: at(2) }]), t);
    expect(r.scope.items.map(i => [i.id, i.work_type, i.quantity])).toEqual([['S1', 'byte', 4], ['S2', 'nyinstallation', 1], ['S3', 'nyinstallation', 2]]);
    expect([r.changed, r.removed, r.uncertain]).toEqual([[], [], []]);
  });
  it('an earlier item the AI leaves out stays unchanged; an unknown id is ignored and reported', () => {
    const r = applyScopeAnswer(scope1(), answer([prev('S9', 'borttagen', null, at(0))]), segs(['Inget nytt om lampan.']));
    expect(r.scope.items.map(i => i.id)).toEqual(['S1', 'S2']);
    expect(r.uncertain).toEqual(['Ett okänt tidigare arbete angavs – ignorerat']);
  });
  it('a reduction needs the new quantity said; a removal needs the item named; both are applied with evidence', () => {
    const t = segs(['Det blir bara tre av uttagen i köket i stället för fyra.', 'Taklampan i hallen stryker vi.']);
    const r = applyScopeAnswer(scope1(), answer([prev('S1', 'andrad', 3, at(0)), prev('S2', 'borttagen', null, at(1))]), t);
    expect(r.scope.items.map(i => [i.id, i.quantity])).toEqual([['S1', 3]]);
    expect(r.changed.map(c => [c.before.quantity, c.item.quantity])).toEqual([[4, 3]]);
    expect(r.removed.map(i => i.id)).toEqual(['S2']);
  });
  it('a change or removal without evidence keeps the requirement and is flagged; an addition merged into a total is rejected', () => {
    const t = segs(['Hon vill också ha två nya jordade dubbeluttag i sovrummet.', 'Målningen tar vi en annan gång.']);
    const r = applyScopeAnswer(scope1(), answer([prev('S1', 'andrad', 6, at(0)), prev('S2', 'borttagen', null, at(1))]), t);
    expect(r.scope.items.map(i => [i.id, i.quantity])).toEqual([['S1', 4], ['S2', 1]]);
    expect(r.uncertain).toEqual(['Nytt antal för "Byte av befintliga uttag i köket till jordade dubbeluttag" sägs inte i anteckningen – gäller oförändrat, kontrollera',
      'Borttagning av "Ny taklampa i hallen" saknar stöd i anteckningen – gäller oförändrat, kontrollera']);
  });
  it('an added item without evidence is dropped; an unsaid quantity is not kept; the answer must have the expected shape', () => {
    const t = segs(['Vi tittar också på ytterbelysningen.']);
    const r = applyScopeAnswer(scope1(), answer([], [{ text: 'Laddbox i garaget', work_type: 'nyinstallation', quantity: 1, unit: 'st', quantity_kind: 'angiven', source: at(0) },
      { text: 'Ytterbelysning', work_type: 'reparation', quantity: 3, unit: 'st', quantity_kind: 'angiven', source: at(0) }]), t);
    expect(r.added.map(a => [a.text, a.work_type, a.quantity])).toEqual([['Ytterbelysning', 'reparation', null]]);
    expect(r.uncertain).toContain('Ett tillagt arbete saknar stöd i anteckningen');
    expect(() => applyScopeAnswer(scope1(), { previous: 'x' }, t)).toThrow('ai_invalid_output');
  });
  it('evidence understands Swedish compounds but never counts short function words', () => {
    expect(mentions('Fyra av uttagen blir kvar', 'Byte till jordade dubbeluttag')).toBe(true);
    expect(mentions('Taklampan stryker vi', 'Ny taklampa i hallen')).toBe(true);
    expect(mentions('Vi tar till en ny lampa', 'Byte till jordade dubbeluttag')).toBe(false);
  });
  it('the Inkorg message of a follow-up carries the complete current list with each item\'s status, removals and flags', () => {
    const t = segs(['Det blir bara tre av uttagen i köket i stället för fyra.', 'Lägg till reparation av en trasig strömbrytare i hallen.']);
    const r = applyScopeAnswer(scope1(), answer([prev('S1', 'andrad', 3, at(0))], [{ text: 'Reparation av trasig strömbrytare i hallen', work_type: 'reparation', quantity: null, unit: null, quantity_kind: null, source: at(1) }]), t);
    const note = validateVoiceNote(rawNote({ work_items: [], materials: [], appointments: [], reminders: [], quote: { needed: false, deadline: null, source: null } }), segs(NOTE_LINES), CALLED);
    const text = ringRequestText(note, CALLED, r);
    expect(text).toContain('Gällande arbeten för uppdraget efter denna anteckning (hela listan, ersätter tidigare listor):\n'
      + '- Byte: Byte av befintliga uttag i köket till jordade dubbeluttag (3 st, angivet; ändrat från 4 st)\n'
      + '- Nyinstallation: Ny taklampa i hallen (1 st, angivet; oförändrat)\n'
      + '- Reparation: Reparation av trasig strömbrytare i hallen (antal saknas – kontrollera; nytt i denna anteckning)');
    expect(text).not.toContain('Arbeten att offerera');
  });
});

describe('tasks shown for an assignment', () => {
  const task = (id: string, kind: string, state: string, due: Partial<DisplayTask> = {}): DisplayTask => ({ id, kind, state, due_at: null, due_date: null, due_hint: null, booking: null, ...due });
  it('every open task of every call once, soonest first, undated last; done and rejected tasks are left out', () => {
    const call1 = [task('a', 'arbetsstart', 'forslag', { due_at: '2026-12-07T08:00:00.000Z' }), task('r', 'paminnelse', 'forslag'), task('x', 'uppgift', 'klar')];
    const call2 = [task('p', 'platsbesok', 'bekraftad', { due_date: '2026-12-02' }), task('a', 'arbetsstart', 'forslag', { due_at: '2026-12-07T08:00:00.000Z' }), task('z', 'offert', 'avvisad')];
    expect(openTasksOf([call1, call2, undefined]).map(t => t.id)).toEqual(['p', 'a', 'r']);
  });
  it('a stated time is shown with its day, a date alone without a time; appointments say whether they are booked', () => {
    expect(taskDue({ due_at: '2026-12-07T08:00:00.000Z', due_date: '2026-12-07' })).toMatch(/7 dec.*09:00/);
    expect(taskDue({ due_at: null, due_date: '2026-12-07' })).toMatch(/7 dec/);
    expect(taskDue({ due_at: null, due_date: '2026-12-07' })).not.toMatch(/\d\d:\d\d/);
    expect([taskBooking(task('a', 'arbetsstart', 'forslag', { booking: 'bokad' })), taskBooking(task('p', 'platsbesok', 'forslag', { due_date: '2026-12-02' })),
      taskBooking(task('p', 'platsbesok', 'forslag')), taskBooking(task('r', 'paminnelse', 'forslag'))]).toEqual(['Bokat', 'Preliminärt', 'Kräver besök, ej bokat', null]);
  });
});

describe('stalled quote jobs of Samtal handoffs are started again', () => {
  // A fake service client: each query records its filters and resolves to the table's prepared result.
  const fake = (results: Record<string, unknown>) => {
    const log: { table: string; ops: unknown[][] }[] = [];
    return { log, client: { from(table: string) {
      const ops: unknown[][] = []; log.push({ table, ops });
      const q: Record<string, unknown> = new Proxy({}, { get: (_t, k: string) => k === 'then'
        ? (a: (v: unknown) => unknown, b: (e: unknown) => unknown) => Promise.resolve(results[table]).then(a, b)
        : (...args: unknown[]) => { ops.push([k, ...args]); return q; } });
      return q;
    } } as never };
  };
  const NOW = new Date('2026-11-30T10:00:00Z');
  it('only queued jobs of Samtal handoff messages older than two minutes, a few per run; a failed start is counted, never thrown', async () => {
    const db = fake({ samtal_a10_handoffs: { data: [{ message_id: 'm1' }, { message_id: 'm2' }, { message_id: 'm1' }], error: null }, ai_jobs: { data: [{ id: 'j1' }, { id: 'j2' }], error: null } });
    const dispatch = vi.fn(async (id: string) => { if (id === 'j2') throw new Error('down'); });
    expect(await restartStalledHandoffJobs(db.client, dispatch, NOW)).toEqual({ restarted: 1, failed: 1 });
    const jobs = db.log.find(l => l.table === 'ai_jobs')!.ops;
    expect(jobs).toContainEqual(['eq', 'state', 'queued']);
    expect(jobs).toContainEqual(['in', 'incoming_message_id', ['m1', 'm2']]);
    expect(jobs).toContainEqual(['lt', 'created_at', '2026-11-30T09:58:00.000Z']);
    expect(jobs).toContainEqual(['limit', 10]);
  });
  it('without recent handoffs nothing is read or started; a read error starts nothing', async () => {
    const none = fake({ samtal_a10_handoffs: { data: [], error: null } }), dispatch = vi.fn();
    expect(await restartStalledHandoffJobs(none.client, dispatch, NOW)).toEqual({ restarted: 0, failed: 0 });
    expect(none.log.map(l => l.table)).toEqual(['samtal_a10_handoffs']);
    expect(await restartStalledHandoffJobs(fake({ samtal_a10_handoffs: { data: null, error: { code: 'x' } } }).client, dispatch, NOW)).toMatchObject({ restarted: 0, error: 'handoffs_read_failed' });
    expect(dispatch).not.toHaveBeenCalled();
  });
});

