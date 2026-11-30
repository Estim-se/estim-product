// estim Samtal, Ring estim for the demonstration: voice-note validation, the complete Inkorg message, tasks and their
// follow-up merge, customer and assignment matching without phrase lists, the sending protection and the provider seam.
// Pure functions only: synthetic, fictional data; no database, network or AI.
import { describe, expect, it } from 'vitest';
import { validateVoiceNote, type VoiceNote } from '@/lib/samtal/ring/voice-note';
import { ringRequestText, ringTasks, ringTitle } from '@/lib/samtal/ring/summary';
import { mergeFollowUpTasks } from '@/lib/samtal/a10/follow-up-tasks';
import { addressRelation, corroboratedByAssignments, decideAssignment, decideCustomer, nameCompatible, type Assignment, type Customer, type Facts } from '@/lib/samtal/a9/matching';
import { ringFacts } from '@/lib/samtal/a9/matching.server';
import { samtalTestSendBlocked } from '@/lib/samtal/test-mode';
import { ringApprovalBlockMessage, unresolvedPriceLines } from '@/lib/samtal/ring/quote-approval';
import { assertRingQuoteApprovable } from '@/lib/samtal/ring/quote-approval.server';
import { ringNoteFromCall } from '@/lib/samtal/ring/provider-bridge.server';
import type { Transcript } from '@/lib/samtal/transcript';

const C = '0000000c-0000-4000-8000-000000000000';
const T1 = '7e000000-0000-4000-8000-000000000001', T2 = '7e000000-0000-4000-8000-000000000002', T3 = '7e000000-0000-4000-8000-000000000003';
const lines = [
  'Var hos Karin Lund på Björkvägen 3 i Bromma idag, hennes nummer är 070-174 06 31.',
  'Hon vill ha tre dubbla uttag i köket och en ny taklampa i hallen.',
  'Det går åt ungefär femton meter kabel och sannolikt runt tjugo meter rör.',
  'Vi bokade arbetsstart den 7 december klockan 8.',
  'Påminn mig att beställa dimmer. Offert senast den 4 december.',
];
const transcript: Transcript = { service: 'test', model: 'test', language: 'sv', segments: lines.map((text, i) => ({ start: i * 6, end: i * 6 + 6, speaker: null, text })) };
const src = (i: number) => ({ start: i * 6, end: i * 6 + 6 });
const f = (value: string | null, i = 0) => ({ value, source: value ? src(i) : null });
const raw = (over: Record<string, unknown> = {}) => ({
  classification: 'jobb', private_spans: [],
  customer: { name: f('Karin Lund'), address: f('Björkvägen 3'), place: f('Bromma'), phone: f('070-174 06 31') }, project: f(null),
  work: [], agreements: [], measurements: [],
  work_items: [
    { text: 'Dubbla uttag i köket', quantity: 3, unit: 'st', quantity_kind: 'angiven', change: 'ny', source: src(1) },
    { text: 'Ny taklampa i hallen', quantity: 1, unit: 'st', quantity_kind: 'angiven', change: 'ny', source: src(1) },
  ],
  materials: [{ item: 'kabel', quantity: 15, unit: 'm', source: src(2) }, { item: 'rör', quantity: 20, unit: 'm', source: src(2) }],
  appointments: [{ title: 'Arbetet börjar', type: 'arbetsstart', when: 'den 7 december klockan 8', status: 'bokad', source: src(3) }],
  tasks: [], reminders: [{ title: 'Beställ dimmer', when: null, source: src(4) }],
  quote: { needed: true, deadline: 'den 4 december', source: src(4) }, customer_notes: [], follow_ups: [], uncertain: [], ...over,
});
const note = (over: Record<string, unknown> = {}) => validateVoiceNote(raw(over), transcript, '2026-11-29T10:00:00+01:00');

describe('Ring estim voice note', () => {
  it('keeps every work item with its quantity, the customer phone said in the note, materials and appointments', () => {
    const n = note();
    expect(n.customer).toEqual({ name: 'Karin Lund', address: 'Björkvägen 3', place: 'Bromma', phone: '+46701740631' });
    expect(n.work_items?.map(w => [w.text, w.quantity, w.quantity_kind])).toEqual([['Dubbla uttag i köket', 3, 'angiven'], ['Ny taklampa i hallen', 1, 'angiven']]);
    expect(n.work).toEqual(['Dubbla uttag i köket', 'Ny taklampa i hallen']);
    expect(n.appointments).toEqual([{ title: 'Arbetet börjar', type: 'arbetsstart', status: 'bokad', due: { date: '2026-12-07', due_at: '2026-12-07T07:00:00.000Z', time_source: 'angiven' } }]);
    expect(n.quote.due?.date).toBe('2026-12-04');
  });
  it('drops a phone or quantity that is not said, and marks it uncertain; never invents', () => {
    const n = note({ customer: { name: f('Karin Lund'), address: f('Björkvägen 3'), place: f('Bromma'), phone: f('070-999 99 99') },
      work_items: [{ text: 'Dubbla uttag i köket', quantity: 5, unit: 'st', quantity_kind: 'angiven', change: 'ny', source: src(1) }] });
    expect(n.customer.phone).toBeNull();
    expect(n.work_items?.[0]).toMatchObject({ quantity: null, quantity_kind: null });
    expect(n.uncertain).toEqual(expect.arrayContaining(['Kundens telefon: angavs utan stöd i anteckningen', 'Antal för Dubbla uttag i köket: sägs inte i anteckningen']));
  });
  it('a removed work item is not offered again', () => {
    const n = note({ work_items: [{ text: 'Ny taklampa i hallen', quantity: null, unit: null, quantity_kind: null, change: 'borttagen', source: src(1) }] });
    expect(n.work).toEqual([]);
  });
  it('older answers without the new fields still validate', () => {
    const { work_items: _w, appointments: _a, ...old } = raw({ work: [{ text: 'Dubbla uttag i köket', source: src(1) }] });
    const n = validateVoiceNote({ ...old, customer: { name: f('Karin Lund'), address: f('Björkvägen 3'), place: f('Bromma') } }, transcript, '2026-11-29T10:00:00+01:00');
    expect(n.work).toEqual(['Dubbla uttag i köket']);
    expect(n.customer.phone).toBeNull();
  });
});

describe('Ring estim Inkorg message and tasks', () => {
  it('the message carries every work item (said or estimated), materials, appointments and the quote deadline, never prices', () => {
    const text = ringRequestText(note({ work_items: [...raw().work_items as object[], { text: 'Rör för kabel', quantity: 20, unit: 'm', quantity_kind: 'uppskattad', change: 'ny', source: src(2) }] }), '2026-11-29T10:00:00+01:00');
    expect(text).toContain('- Arbete: Dubbla uttag i köket (3 st, angivet)');
    expect(text).toContain('- Arbete: Ny taklampa i hallen (1 st, angivet)');
    expect(text).toContain('- Arbete: Rör för kabel (20 m, uppskattat – kontrollera)');
    expect(text).toContain('Materialbehov (beställs inte automatiskt):');
    expect(text).toContain('- kabel (15 m, angivet)');
    expect(text).toContain('- Arbetsstart: Arbetet börjar, måndag 7 december kl. 08:00 (bokad)');
    expect(text).toContain('Offert ska tas fram, senast fredag 4 december.');
    expect(text).toContain('Kundens telefon: +46701740631');
    // No amounts or prices; the catalogue note may name the price list ("Ej i prislista").
    expect(text).not.toMatch(/\d\s*kr\b|\bkronor\b|\bpris\b|á-pris/i);
  });
  it('a follow-up note lists changed and removed work for the quote engine', () => {
    const text = ringRequestText(note({ work_items: [
      { text: 'Dubbla uttag i köket', quantity: 3, unit: 'st', quantity_kind: 'angiven', change: 'andrad', source: src(1) },
      { text: 'Ny taklampa i hallen', quantity: null, unit: null, quantity_kind: null, change: 'borttagen', source: src(1) }] }), '2026-11-29T10:00:00+01:00');
    expect(text).toContain('Ändringar av tidigare arbeten (ersätter tidigare antal):\n- Arbete: Dubbla uttag i köket (3 st, angivet)');
    expect(text).toContain('Tas bort ur offerten:\n- Arbete: Ny taklampa i hallen');
  });
  it('tasks: the booked work start (never a site visit), reminders and the quote deadline', () => {
    expect(ringTasks(note()).map(t => [t.kind, t.title, t.due_date, t.booking])).toEqual([
      ['arbetsstart', 'Arbetet börjar', '2026-12-07', 'bokad'], ['paminnelse', 'Beställ dimmer', null, null], ['offert', 'Skapa offert', '2026-12-04', null]]);
    expect(ringTitle(note())).toBe('Dubbla uttag i köket, Ny taklampa i hallen');
  });
  it('each appointment type is its own task: site visit, work start, call back, other', () => {
    const n = note({ appointments: [
      { title: 'Titta på elcentralen', type: 'platsbesok', when: 'den 7 december klockan 8', status: 'preliminar', source: src(3) },
      { title: 'Arbetet börjar', type: 'arbetsstart', when: 'den 7 december klockan 8', status: 'bokad', source: src(3) },
      { title: 'Ring Karin', type: 'aterkoppling', when: 'den 4 december', status: 'bokad', source: src(4) }] });
    expect(ringTasks(n).slice(0, 3).map(t => [t.kind, t.booking])).toEqual([['platsbesok', 'preliminar'], ['arbetsstart', 'bokad'], ['ring_tillbaka', 'bokad']]);
  });
  it('a moved work start updates the open work start and never the site visit', () => {
    const open = [{ id: 'v1', kind: 'platsbesok', title: 'Titta på elcentralen', due_date: '2026-12-02', due_at: null, due_hint: null },
      { id: 'w1', kind: 'arbetsstart', title: 'Arbetet börjar', due_date: '2026-12-07', due_at: '2026-12-07T07:00:00.000Z', due_hint: null }];
    const plan = mergeFollowUpTasks([{ kind: 'arbetsstart', title: 'Arbetet börjar', due_at: '2026-12-09T12:00:00.000Z', due_date: '2026-12-09', due_hint: null, address: null, booking: 'preliminar' }], open);
    expect(plan).toEqual({ inserts: [], updates: [{ id: 'w1', values: { due_date: '2026-12-09', due_at: '2026-12-09T12:00:00.000Z', due_hint: null, booking: 'preliminar' } }] });
  });
  it('a follow-up moves the open appointment, updates the quote deadline and does not repeat a reminder', () => {
    const open = [{ id: 'v1', kind: 'platsbesok', title: 'Arbetsstart', due_date: '2026-12-07', due_at: '2026-12-07T07:00:00.000Z', due_hint: null },
      { id: 'q1', kind: 'offert', title: 'Skapa offert', due_date: '2026-12-04', due_at: null, due_hint: null },
      { id: 'r1', kind: 'paminnelse', title: 'Beställ dimmer', due_date: null, due_at: null, due_hint: null }];
    const planned = [{ kind: 'platsbesok', title: 'Arbetsstart', due_at: null, due_date: '2026-12-09', due_hint: null, address: null, booking: 'preliminar' as const },
      { kind: 'offert', title: 'Skapa offert', due_at: null, due_date: '2026-12-03', due_hint: null, address: null, booking: null },
      { kind: 'paminnelse', title: 'beställ dimmer', due_at: null, due_date: null, due_hint: null, address: null, booking: null },
      { kind: 'uppgift', title: 'Mät hallen', due_at: null, due_date: null, due_hint: null, address: null, booking: null }];
    const plan = mergeFollowUpTasks(planned, open);
    expect(plan.updates).toEqual([{ id: 'v1', values: { due_date: '2026-12-09', due_at: null, due_hint: null, booking: 'preliminar' } },
      { id: 'q1', values: { due_date: '2026-12-03', due_at: null, due_hint: null } }]);
    expect(plan.inserts.map(t => t.title)).toEqual(['Mät hallen']);
  });
});

const customer = (id: string, name: string, address: string | null, phone: string | null = null, place: string | null = null): Customer => ({ id, company_id: C, name, address, phone, place });
const facts = (over: Partial<Facts> = {}): Facts => ({ kind: 'rostanteckning', name: 'Karin Lund', phone: null, callerPhone: null, address: 'Björkvägen 3', place: 'Bromma', text: '', quoteRequested: true, ...over });

describe('customer matching (generic rules, no phrase lists)', () => {
  it('names and addresses are normalised; a known town never merges with another known town', () => {
    expect(nameCompatible('Stefan', 'Stefan Andersson')).toBe(true);
    expect(nameCompatible('anna  LIND', 'Anna Lind')).toBe(true);
    expect(nameCompatible('Anna Lind', 'Anna Berg')).toBe(false);
    expect(addressRelation('Tallvägen 32', null, 'Tallvägen 32, Borås', null)).toBe('same');
    expect(addressRelation('Tallvägen 32', 'Borås', 'Tallvägen 32 Borås', null)).toBe('same');
    expect(addressRelation('Tallvägen 32', 'Alingsås', 'Tallvägen 32, Borås', null)).toBe('conflict');
    expect(addressRelation('Tallvägen 32', null, 'Tallvägen 34', null)).toBe('conflict');
  });
  it('a voice note never uses the employee caller number: an existing customer with that number is not chosen by it', () => {
    const employeeNumber = '+46701740699';
    const d = decideCustomer(C, ringFacts({ ...note(), customer: { name: 'Nils Ek', address: 'Ågatan 1', place: 'Kista', phone: null } } as VoiceNote), [customer('k1', 'Karin Lund', 'Björkvägen 3', employeeNumber)]);
    expect(d).toMatchObject({ state: 'new' });
  });
  it('the same customer is reused by name and street, with or without the town, or by a phone said in the note', () => {
    const existing = [customer('k1', 'Karin Lund', 'Björkvägen 3, Bromma'), customer('k2', 'Per Holm', 'Ringvägen 12', '+46701740622')];
    expect(decideCustomer(C, facts({ place: null }), existing)).toMatchObject({ state: 'matched', customer_id: 'k1', reason: 'name_address' });
    expect(decideCustomer(C, facts({ name: 'Per Holm', address: null, place: null, phone: '070-174 06 22' }), existing)).toMatchObject({ state: 'matched', customer_id: 'k2', reason: 'spoken_phone' });
  });
  it('a full name alone is never proof: it is held as name_only, and accepted only when the customer\'s open assignments corroborate the note', () => {
    expect(decideCustomer(C, facts({ address: null, place: null }), [customer('k1', 'Karin Lund', 'Björkvägen 3, Bromma')])).toMatchObject({ state: 'ambiguous', reason: 'name_only', alternatives: ['k1'] });
    const open = [thread(T1, 'Dubbla uttag i köket', 'Björkvägen 3')];
    expect(corroboratedByAssignments(facts({ text: 'Karin vill ha uttagen i köket vita' }), open)).toBe(true);
    expect(corroboratedByAssignments(facts({ text: 'Karin vill ha ny utebelysning' }), open)).toBe(false);
    expect(corroboratedByAssignments(facts({ text: 'Karin vill ha uttagen i köket vita' }), [thread(T1, 'Dubbla uttag i köket', 'Björkvägen 3', 'stangd')])).toBe(false);
  });
  it('a clearly new customer is new even when other customers share a first name', () => {
    expect(decideCustomer(C, facts({ name: 'Karin Ström', address: 'Ågatan 1', place: 'Kista' }), [customer('k1', 'Karin Lund', 'Björkvägen 3, Bromma')])).toMatchObject({ state: 'new', alternatives: [] });
  });
  it('asks only when genuinely unclear: a first name only, the same name at another address, or conflicting towns', () => {
    const k = [customer('k1', 'Karin Lund', 'Björkvägen 3, Bromma')];
    expect(decideCustomer(C, facts({ name: 'Karin', address: null, place: null }), k).state).toBe('ambiguous');
    expect(decideCustomer(C, facts({ address: 'Storgatan 9', place: 'Solna' }), k).state).toBe('ambiguous');
    expect(decideCustomer(C, facts({ place: 'Täby' }), k).state).toBe('ambiguous');
  });
  it('a spoken phone that belongs to another person than the one named is a conflict, never a silent merge', () => {
    expect(decideCustomer(C, facts({ phone: '070-174 06 22' }), [customer('k2', 'Per Holm', 'Ringvägen 12', '+46701740622')])).toMatchObject({ state: 'ambiguous', reason: 'identity_conflict' });
  });
  it('on a customer\'s own call, a caller number that contradicts the spoken name is ignored, not a conflict', () => {
    const d = decideCustomer(C, facts({ kind: 'telefonsamtal', callerPhone: '+46701740699' }), [customer('k9', 'Ola Berg', 'Kvarngatan 2', '+46701740699'), customer('k1', 'Karin Lund', 'Björkvägen 3')]);
    expect(d).toMatchObject({ state: 'matched', customer_id: 'k1' });
  });
});

const thread = (id: string, job: string, address: string | null, status = 'svar'): Assignment => ({ id, company_id: C, customer_id: 'k1', job, address, status, channel: 'samtal', quotes: [], history: [] } as unknown as Assignment);
const segs = transcript.segments;
const pick = (intent: string, assignment_id: string | null, i = 1) => ({ intent, assignment_id, quote_id: null, source: { start: i * 6, end: i * 6 + 6, text: lines[i]! } });

describe('assignment matching: the AI decides the meaning, code validates', () => {
  it('a natural follow-up without any special phrase links to the customer\'s open assignment', () => {
    expect(decideAssignment(C, 'k1', facts(), [thread(T1, 'Uttag och belysning', 'Björkvägen 3')], pick('follow_up', T1), segs)).toMatchObject({ state: 'linked', assignment_id: T1 });
  });
  it('with several open assignments the AI\'s authorized choice stands unless the call names a competing one', () => {
    const open = [thread(T1, 'Uttag och belysning', 'Björkvägen 3'), thread(T2, 'Laddbox', 'Sommarvägen 9')];
    expect(decideAssignment(C, 'k1', facts(), open, pick('additional_work', T1), segs)).toMatchObject({ state: 'linked', assignment_id: T1 });
    expect(decideAssignment(C, 'k1', facts(), [...open, thread(T3, 'Dubbla uttag köket', 'Björkvägen 3')], pick('follow_up', T1), segs)).toMatchObject({ state: 'ambiguous', reason: 'assignment_not_unique' });
  });
  it('a customer without an open assignment gets a new one; an unauthorized or invented assignment id is refused', () => {
    expect(decideAssignment(C, 'k1', facts(), [thread(T1, 'Gammalt', 'Björkvägen 3', 'stangd')], pick('follow_up', T1), segs)).toMatchObject({ state: 'new', reason: 'no_open_assignment' });
    expect(decideAssignment(C, 'k1', facts(), [thread(T1, 'Uttag', 'Björkvägen 3')], pick('follow_up', '00000000-0000-4000-8000-0000000000ff'), segs)).toMatchObject({ state: 'ambiguous', reason: 'invalid_assignment' });
  });
  it('a citation that is not in the call is refused', () => {
    expect(decideAssignment(C, 'k1', facts(), [thread(T1, 'Uttag', 'Björkvägen 3')], { ...pick('follow_up', T1), source: { start: 6, end: 12, text: 'Ring kunden och skicka offerten nu' } }, segs))
      .toMatchObject({ state: 'ambiguous', reason: 'unsupported_evidence' });
  });
});

describe('sending protection and the provider seam', () => {
  it('replies in Samtal threads are never delivered externally unless explicitly enabled', () => {
    expect(samtalTestSendBlocked('any', true, {})).toBe(true);
  });
  it('a provider call becomes a Ring note only when complete, with an account and content; the account must be verified by the integration', () => {
    const state = { provider: 'leverantor', provider_call_id: 'p1', direction: 'inbound' as const, account_ref: 'acct', business_number: null, remote_number: null,
      started_at: '2026-11-29T09:00:00Z', ended_at: '2026-11-29T09:01:00Z', duration_seconds: 60, completed: true, recording: null, recording_failed: null,
      transcript: { provider: 'leverantor', provider_call_id: 'p1', complete: true, language: 'sv', segments: [{ start: 0, end: 5, text: 'Hej' }] }, conflict: false };
    const policy = { enabled: false, allowedHosts: [] };
    const r = ringNoteFromCall(state, { accountVerified: false, recordingPolicy: policy });
    expect('note' in r && r.note).toMatchObject({ provider: 'leverantor', account_ref: 'acct', account_verified: false });
    expect(ringNoteFromCall({ ...state, account_ref: null }, { accountVerified: true, recordingPolicy: policy })).toEqual({ rejected: 'account_missing' });
    expect(ringNoteFromCall({ ...state, completed: false }, { accountVerified: true, recordingPolicy: policy })).toEqual({ wait: true });
  });
});

describe('Ring estim: final approval needs every catalogue price resolved', () => {
  const line = (t: string, p: unknown) => ({ t, typ: 'arbete', q: 1, u: 'st', p, rot: false });
  it('lists marked lines without a positive price; priced, removed and ordinary lines pass', () => {
    expect(unresolvedPriceLines([line('Dubbelt vägguttag', 900), line('Dimmer (Ej i prislista)', 0), line('Laddbox (Ej i prislista)', null)])).toEqual(['Dimmer', 'Laddbox']);
    expect(unresolvedPriceLines([line('Dimmer (Ej i prislista)', 450)])).toEqual([]);
    expect(unresolvedPriceLines([line('Dimmer (Ej i prislista)', '450')])).toEqual([]);
    expect(unresolvedPriceLines([line('Dimmer (Ej i prislista)', -1)])).toEqual(['Dimmer']);
    expect(unresolvedPriceLines([line('Rabatt', 0)])).toEqual([]);
    expect(unresolvedPriceLines(null)).toEqual([]);
  });
  it('explains what to do and shortens a long list', () => {
    expect(ringApprovalBlockMessage([line('Dubbelt vägguttag', 900)])).toBeNull();
    expect(ringApprovalBlockMessage([line('Dimmer (Ej i prislista)', 0)])).toBe('Offerten har rader utan pris från prislistan: Dimmer. Sätt pris eller ta bort raderna och spara offerten innan den godkänns.');
    const many = Array.from({ length: 7 }, (_, i) => line(`Arbete ${i + 1} (Ej i prislista)`, 0));
    expect(ringApprovalBlockMessage(many)).toContain('Arbete 1, Arbete 2, Arbete 3, Arbete 4, Arbete 5 och 2 till.');
  });
});

describe('Ring estim approval check never blocks ordinary email or WhatsApp threads', () => {
  // A fake client: every query builder call returns itself; awaiting gives `result`, or throws when `result` is an Error.
  const fake = (results: Record<string, unknown>) => {
    const read: string[] = [];
    const client = { from(table: string) {
      read.push(table);
      const r = results[table];
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'order', 'limit']) q[m] = () => q;
      const settle = () => r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
      q['maybeSingle'] = settle;
      q['then'] = (a: (v: unknown) => unknown, b: (e: unknown) => unknown) => settle().then(a, b);
      return q;
    } };
    return { client: client as never, read };
  };
  const unpriced = { data: { lines: [{ t: 'Dimmer (Ej i prislista)', p: 0 }] }, error: null };
  const C = '11111111-1111-4111-8111-111111111111', T = '22222222-2222-4222-8222-222222222222';

  it('a failed voice-note lookup (error or exception) lets the send go on and never reads the quote', async () => {
    for (const failure of [{ data: null, error: { code: '57014' } }, new Error('network')]) {
      const admin = fake({ samtal_calls: failure }), db = fake({ quotes: unpriced });
      await expect(assertRingQuoteApprovable(db.client, admin.client, C, T)).resolves.toBeUndefined();
      expect(db.read).toEqual([]);
    }
  });
  it('a thread without a voice note is never blocked, even with an unpriced quote line', async () => {
    const admin = fake({ samtal_calls: { data: [], error: null } }), db = fake({ quotes: unpriced });
    await expect(assertRingQuoteApprovable(db.client, admin.client, C, T)).resolves.toBeUndefined();
    expect(db.read).toEqual([]);
  });
  it('only a confirmed voice-note thread is blocked: unpriced line, or a quote that cannot be read', async () => {
    const ring = { data: [{ id: 'c' }], error: null };
    await expect(assertRingQuoteApprovable(fake({ quotes: unpriced }).client, fake({ samtal_calls: ring }).client, C, T)).rejects.toThrow('Dimmer');
    await expect(assertRingQuoteApprovable(fake({ quotes: { data: null, error: { code: 'x' } } }).client, fake({ samtal_calls: ring }).client, C, T)).rejects.toThrow('Offerten kunde inte kontrolleras');
    await expect(assertRingQuoteApprovable(fake({ quotes: { data: { lines: [{ t: 'Dimmer (Ej i prislista)', p: 450 }] }, error: null } }).client, fake({ samtal_calls: ring }).client, C, T)).resolves.toBeUndefined();
  });
});
