// estim Samtal, Ring estim end to end through the ACTUAL entry point: ingestRingNote (app session, as Testsamtal and
// later a provider adapter) → the real worker (runSamtalJobs → processRingJob → A9 matching → A10 handoff →
// continueAfterHandoff) on a disposable local PostgreSQL with the checked-in migrations and the PREPARED Ring estim
// migration (docs/samtal/ring-estim-demo.sql) applied to that disposable database only. The AI answers are synthetic
// fixtures (they test what the application does with an answer); the existing quote job start is a recorded stub.
// Entirely fictional customers. No network, no shared database.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/samtal/db-types';
import { a10Database } from './helpers/a10-local-db';
import { docSql, scalar, LOCAL_A as A, LOCAL_STAFF as staff, LOCAL_OTHER as outsider, type LocalSession } from './helpers/samtal-postgres-local';
import { ingestRingNote } from '../lib/samtal/ring/ingest.server';
import { runSamtalJobs } from '../lib/samtal/process.server';
import { transcriptSegments } from '../lib/samtal/test-mode';
import { buildQuoteLines } from '../../supabase/functions/_shared/build-quote';
import { assertRingQuoteApprovable } from '../lib/samtal/ring/quote-approval.server';

const dispatched: string[] = [];
vi.mock('@/lib/channel.server', () => ({ dispatchAiJob: vi.fn(async (id: string) => { dispatched.push(id); }) }));

// A local stand-in for the Supabase client over the disposable database (service role), with the builder calls the
// worker uses: select/eq/neq/in/limit/order/insert/update/single/maybeSingle and head counts.
function localClient(db: LocalSession): SupabaseClient<Database> {
  const identifier = (s: string) => { if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error('invalid_local_identifier'); return s; };
  const api = {
    async rpc(name: string, args: Record<string, unknown> = {}) {
      identifier(name); const keys = Object.keys(args); keys.forEach(identifier);
      try {
        const set = await scalar<boolean>(db, 'SELECT proretset AS v FROM pg_proc WHERE proname=$1 LIMIT 1', [name]);
        const call = `public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(',')})`, params = keys.map(k => args[k]);
        if (set) return { data: (await db.query(`SELECT * FROM ${call}`, params)).rows, error: null };
        return { data: await scalar<unknown>(db, `SELECT ${call} AS v`, params), error: null };
      } catch (error) { return { data: null, error }; }
    },
    from(table: string) {
      identifier(table);
      let columns = '*', orderBy = '', limit: number | undefined, count = false, inserted: Record<string, unknown>[] | undefined, updated: Record<string, unknown> | undefined;
      const filters: { sql: string; values: unknown[] }[] = [];
      const run = async (single = false) => {
        try {
          const values: unknown[] = [];
          const where = filters.map(f => { let i = 0; return f.sql.replace(/\?/g, () => { values.push(f.values[i++]); return `$${values.length}`; }); }).join(' AND ');
          if (inserted) {
            const rows: unknown[] = [];
            for (const row of inserted) { const keys = Object.keys(row); keys.forEach(identifier); const r = await db.query(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')}) RETURNING ${columns}`, keys.map(k => row[k])); rows.push(r.rows[0]); }
            return { data: single ? rows[0] ?? null : rows, error: null };
          }
          if (updated) {
            const keys = Object.keys(updated); keys.forEach(identifier);
            const set = keys.map((k, i) => `${k}=$${values.length + i + 1}`).join(',');
            const r = await db.query(`UPDATE ${table} SET ${set}${where ? ' WHERE ' + where : ''} RETURNING ${columns}`, [...values, ...keys.map(k => updated![k])]);
            return { data: single ? r.rows[0] ?? null : r.rows, error: null };
          }
          const r = await db.query(`SELECT ${columns} FROM ${table}${where ? ' WHERE ' + where : ''}${orderBy}${limit === undefined ? '' : ` LIMIT ${limit}`}`, values);
          return { data: single ? r.rows[0] ?? null : r.rows, error: null, ...(count ? { count: r.rows.length } : {}) };
        } catch (error) { return { data: null, error }; }
      };
      const q = {
        select(c: string, options?: { count?: string; head?: boolean }) { c.split(',').forEach(x => identifier(x.trim())); columns = c; count = !!options?.count; return q; },
        eq(c: string, v: unknown) { filters.push({ sql: `${identifier(c)}=?`, values: [v] }); return q; },
        neq(c: string, v: unknown) { filters.push({ sql: `${identifier(c)}<>?`, values: [v] }); return q; },
        // One placeholder per value: the local session sends objects (and arrays) as JSON.
        in(c: string, v: unknown[]) { filters.push(v.length ? { sql: `${identifier(c)} IN (${v.map(() => '?').join(',')})`, values: v } : { sql: 'false', values: [] }); return q; },
        order(c: string, o?: { ascending?: boolean }) { orderBy = ` ORDER BY ${identifier(c)}${o?.ascending === false ? ' DESC' : ''}`; return q; },
        limit(n: number) { limit = n; return q; },
        insert(rows: Record<string, unknown> | Record<string, unknown>[]) { inserted = Array.isArray(rows) ? rows : [rows]; return q; },
        update(values: Record<string, unknown>) { updated = values; return q; },
        single() { return run(true); }, maybeSingle() { return run(true); },
        then(a: unknown, b: unknown) { return run().then(a as Parameters<Promise<unknown>['then']>[0], b as Parameters<Promise<unknown>['then']>[1]); },
      };
      return q;
    },
    storage: { from() { throw new Error('real_storage_not_available'); } },
  };
  return api as unknown as SupabaseClient<Database>;
}

// Synthetic voice notes: the transcript as Testsamtal builds it, and the matching (fictional) AI answer.
const STARTED = '2026-11-29T09:00:00Z';
const f = (value: string | null, i = 0) => ({ value, source: value ? { start: i * 6, end: i * 6 + 6 } : null });
const at = (i: number) => ({ start: i * 6, end: i * 6 + 6 });
const voice = (o: Record<string, unknown>) => ({ classification: 'jobb', private_spans: [], project: f(null), work: [], agreements: [], measurements: [], materials: [], work_items: [], appointments: [], tasks: [], reminders: [],
  quote: { needed: false, deadline: null, source: null }, customer_notes: [], follow_ups: [], uncertain: [], ...o });
const NOTE_1 = ['Var hos Karin Lund på Björkvägen 3 i Bromma idag.', 'Hon vill ha tre dubbla uttag i köket och en ny taklampa i hallen.', 'Det går åt femton meter kabel.',
  'Vi bokade arbetsstart den 7 december klockan 8.', 'Påminn mig att beställa dimmer. Offert senast den 4 december.'];
const ANSWER_1 = voice({ customer: { name: f('Karin Lund'), address: f('Björkvägen 3'), place: f('Bromma'), phone: f(null) },
  work_items: [{ text: 'Dubbla uttag i köket', quantity: 3, unit: 'st', quantity_kind: 'angiven', change: 'ny', source: at(1) }, { text: 'Ny taklampa i hallen', quantity: 1, unit: 'st', quantity_kind: 'angiven', change: 'ny', source: at(1) }],
  materials: [{ item: 'kabel', quantity: 15, unit: 'm', source: at(2) }], appointments: [{ title: 'Arbetet börjar', type: 'arbetsstart', when: 'den 7 december klockan 8', status: 'bokad', source: at(3) }],
  reminders: [{ title: 'Beställ dimmer', when: null, source: at(4) }], quote: { needed: true, deadline: 'den 4 december', source: at(4) } });
const NOTE_2 = ['Ringde Karin Lund på Björkvägen 3 igen.', 'Hon vill ha fyra dubbla uttag i köket i stället för tre, och taklampan i hallen stryker vi.', 'Arbetsstarten flyttas preliminärt till den 9 december klockan 13.'];
const ANSWER_2 = voice({ customer: { name: f('Karin Lund'), address: f('Björkvägen 3'), place: f(null), phone: f(null) },
  work_items: [{ text: 'Dubbla uttag i köket', quantity: 4, unit: 'st', quantity_kind: 'angiven', change: 'andrad', source: at(1) }, { text: 'Taklampan i hallen', quantity: null, unit: null, quantity_kind: null, change: 'borttagen', source: at(1) }],
  appointments: [{ title: 'Arbetet börjar', type: 'arbetsstart', when: 'den 9 december klockan 13', status: 'preliminar', source: at(2) }] });
const NOTE_3 = ['Karin Lund på Björkvägen 3 vill också ha en laddbox i garaget, det blir ett nytt uppdrag.'];
const ANSWER_3 = voice({ customer: { name: f('Karin Lund'), address: f('Björkvägen 3'), place: f(null), phone: f(null) },
  work_items: [{ text: 'Laddbox i garaget', quantity: null, unit: null, quantity_kind: null, change: 'ny', source: at(0) }], quote: { needed: true, deadline: null, source: at(0) } });
const NOTE_4 = ['Nytt besök hos Ola Berg på Kvarngatan 2 i Kista, hans nummer är 070-174 06 44.', 'Han vill byta elcentralen.'];
const ANSWER_4 = voice({ customer: { name: f('Ola Berg'), address: f('Kvarngatan 2'), place: f('Kista'), phone: f('070-174 06 44') },
  work_items: [{ text: 'Byta elcentralen', quantity: null, unit: null, quantity_kind: null, change: 'ny', source: at(1) }] });
const NOTE_PRIVATE = ['Glöm inte att hämta barnen på fotbollen klockan fem.'];
// Name only (no address): corroborated by the customer's own open assignment, or not.
const NOTE_5 = ['Karin Lund ringde om uttagen i köket, hon vill ha dem vita.'];
const ANSWER_5 = voice({ customer: { name: f('Karin Lund'), address: f(null), place: f(null), phone: f(null) },
  work_items: [{ text: 'Vita uttag i köket', quantity: null, unit: null, quantity_kind: null, change: 'andrad', source: at(0) }] });
const NOTE_6 = ['Var hos Karin Lund idag, hon vill ha ny utebelysning.'];
const ANSWER_6 = voice({ customer: { name: f('Karin Lund'), address: f(null), place: f(null), phone: f(null) },
  work_items: [{ text: 'Ny utebelysning', quantity: null, unit: null, quantity_kind: null, change: 'ny', source: at(0) }] });

let pg: Awaited<ReturnType<typeof a10Database>>, service: LocalSession, db: SupabaseClient<Database>;
const ringAi = { id: 'synthetic-fixture', interpretVoiceNote: vi.fn() };
const assignmentAi = vi.fn();
const stt = { id: 'disabled', transcribe: vi.fn(async () => { throw new Error('stt_must_not_run'); }) };
const ai = { id: 'disabled', interpret: vi.fn(async () => { throw new Error('call_ai_must_not_run'); }) };
const count = (sqlText: string, params: unknown[] = []) => scalar<number>(pg.admin, `SELECT count(*)::int AS v FROM ${sqlText}`, params);

async function send(lines: string[], answer: unknown, user = staff, id = `app-${randomUUID()}`) {
  const segments = transcriptSegments(lines.join('\n'));
  const r = await ingestRingNote(db, { provider: 'estim_app', provider_call_id: id, account_ref: '', account_verified: false, identity: { kind: 'app_session', user_id: user, company_id: A },
    started_at: STARTED, ended_at: STARTED, duration_seconds: segments.length * 6, transcript: { provider: 'estim_app', provider_call_id: id, complete: true, language: 'sv', model: 'manuell', segments } });
  // The answer is queued only for a note that was registered, so a refused or duplicate delivery never shifts answers.
  if (r.status === 'registered') ringAi.interpretVoiceNote.mockResolvedValueOnce(answer);
  const run = r.status === 'registered' ? await runSamtalJobs(db, { ai, stt, ringAi, assignmentAi }) : null;
  return { r, run, id };
}
const threadOf = async (call: string) => scalar<string>(pg.admin, 'SELECT thread_id::text AS v FROM samtal_calls WHERE provider_call_id=$1', [call]);

describe('Ring estim through ingestRingNote, the worker and Inkorg', () => {
  beforeAll(async () => {
    pg = await a10Database();
    await pg.admin.exec(docSql('ring-estim-demo.sql'));
    service = await pg.connect('service_role');
    db = localClient(service);
  }, 180000);
  afterAll(async () => { vi.unstubAllEnvs(); await pg?.close(); });
  // SAMTAL_DISPATCH stays unset: the handoff starts the existing quote job for the handed-off thread only.
  beforeEach(() => { vi.stubEnv('SAMTAL', '1'); vi.stubEnv('SAMTAL_A9', '1'); vi.stubEnv('SAMTAL_A10', '1'); vi.stubEnv('SAMTAL_DISPATCH', undefined); });

  it('a new fictional customer: one customer, one assignment, the complete message, tasks and one quote job; nothing sent', async () => {
    const { r, run, id } = await send(NOTE_1, ANSWER_1);
    expect(r.status).toBe('registered');
    expect(run?.results).toEqual(['done']);
    expect(await count("customers WHERE company_id=$1 AND name='Karin Lund'", [A])).toBe(1);
    expect(await scalar<{ address: string; place: string | null; phone: string | null }>(pg.admin, "SELECT to_jsonb(c) - 'id' - 'company_id' - 'created_at' - 'updated_at' - 'email' - 'name' AS v FROM customers c WHERE name='Karin Lund'"))
      .toMatchObject({ address: 'Björkvägen 3, Bromma', place: 'Bromma', phone: null });
    const thread = await threadOf(id);
    expect(await scalar<string>(pg.admin, 'SELECT channel AS v FROM threads WHERE id=$1', [thread])).toBe('samtal');
    const text = await scalar<string>(pg.admin, "SELECT text AS v FROM messages WHERE thread_id=$1 AND channel='samtal'", [thread]);
    for (const part of ['- Dubbla uttag i köket (3 st, angivet)', '- Ny taklampa i hallen (1 st, angivet)', '- kabel (15 m, angivet)', '- Arbetsstart: Arbetet börjar, måndag 7 december kl. 08:00 (bokad)', 'Offert ska tas fram, senast fredag 4 december.'])
      expect(text).toContain(part);
    const tasks = (await pg.admin.query<{ kind: string; due_date: string | null; booking: string | null }>("SELECT kind, due_date::text, booking FROM samtal_tasks WHERE call_id=(SELECT id FROM samtal_calls WHERE provider_call_id=$1) ORDER BY kind", [id])).rows;
    expect(tasks).toEqual([{ kind: 'arbetsstart', due_date: '2026-12-07', booking: 'bokad' }, { kind: 'offert', due_date: '2026-12-04', booking: null }, { kind: 'paminnelse', due_date: null, booking: null }]);
    expect(await count('ai_jobs WHERE thread_id=$1', [thread])).toBe(1);
    // The existing AI quote job for exactly this thread was started, although SAMTAL_DISPATCH is unset.
    expect(process.env['SAMTAL_DISPATCH']).toBeUndefined();
    expect(dispatched).toEqual([await scalar<string>(pg.admin, 'SELECT id::text AS v FROM ai_jobs WHERE thread_id=$1', [thread])]);
    // The employee is the caller: no caller number is stored on the call or the customer.
    expect(await scalar<string | null>(pg.admin, 'SELECT caller_phone AS v FROM samtal_calls WHERE provider_call_id=$1', [id])).toBeNull();
  });

  it('a follow-up note: same customer and assignment, marked as an addition, changed quantity and removal in the message, the work start moved not duplicated', async () => {
    const first = await scalar<string>(pg.admin, "SELECT provider_call_id AS v FROM samtal_calls WHERE kind='rostanteckning' ORDER BY created_at LIMIT 1");
    const thread = await threadOf(first);
    assignmentAi.mockImplementationOnce(async () => ({ intent: 'follow_up', assignment_id: thread, quote_id: null, source: { start: 6, end: 12, text: NOTE_2[1] } }));
    const { run, id } = await send(NOTE_2, ANSWER_2);
    expect(run?.results).toEqual(['done']);
    expect(await threadOf(id)).toBe(thread);
    expect(await count("customers WHERE company_id=$1 AND name='Karin Lund'", [A])).toBe(1);
    expect(await count('threads WHERE company_id=$1', [A])).toBe(1);
    const latest = await scalar<string>(pg.admin, "SELECT text AS v FROM messages WHERE thread_id=$1 AND provider_message_id LIKE 'samtal-a10:%' ORDER BY sent_at DESC, created_at DESC LIMIT 1", [thread]);
    expect(latest).toContain('Ändringar av tidigare arbeten (ersätter tidigare antal):\n- Dubbla uttag i köket (4 st, angivet)');
    expect(latest).toContain('Tas bort ur offerten:\n- Taklampan i hallen');
    expect(latest.startsWith('Tillägg till pågående uppdrag: tidigare arbeten, antal och tider i tråden gäller om de inte ändras eller tas bort nedan.')).toBe(true);
    const starts = (await pg.admin.query<{ due_date: string; booking: string }>("SELECT t.due_date::text, t.booking FROM samtal_tasks t JOIN samtal_calls c ON c.id=t.call_id WHERE c.thread_id=$1 AND t.kind='arbetsstart'", [thread])).rows;
    expect(starts).toEqual([{ due_date: '2026-12-09', booking: 'preliminar' }]);
    expect(await count("samtal_tasks t JOIN samtal_calls c ON c.id=t.call_id WHERE c.thread_id=$1 AND t.kind='platsbesok'", [thread])).toBe(0);
    expect(await count('ai_jobs WHERE thread_id=$1', [thread])).toBe(2);
  });

  it('the existing quote engine: a new version for the follow-up, the earlier version untouched, an unpriced line visible', async () => {
    // The deterministic part of interpret-request (buildQuoteLines from the company catalogue, then estim_quote as the
    // signed-in employee). Which items the AI reads from the thread is verified separately with the real model.
    const thread = await scalar<string>(pg.admin, 'SELECT id::text AS v FROM threads WHERE company_id=$1 ORDER BY created_at LIMIT 1', [A]);
    const catalog = [{ id: 'm-uttag', name: 'Dubbelt vägguttag', unit: 'st', hours_per_unit: 0.8, material_per_unit_ex_vat: 180, rot_eligible: true },
      { id: 'm-lampa', name: 'Montering taklampa', unit: 'st', hours_per_unit: 0.7, material_per_unit_ex_vat: 0, rot_eligible: true }];
    const company = { hourly_rate_ex_vat: 650, travel_fee: 450 };
    const v1 = buildQuoteLines([{ moment_id: 'm-uttag', moment_name: 'Dubbelt vägguttag', quantity: 3, unit: 'st' }, { moment_id: 'm-lampa', moment_name: 'Montering taklampa', quantity: 1, unit: 'st' },
      { moment_id: null, moment_name: 'Dimmer', quantity: 1, unit: 'st' }], catalog, company);
    const v2 = buildQuoteLines([{ moment_id: 'm-uttag', moment_name: 'Dubbelt vägguttag', quantity: 4, unit: 'st' }, { moment_id: null, moment_name: 'Dimmer', quantity: 1, unit: 'st' }], catalog, company);
    // As the employee (auth.uid() from the claim), like the other estim_quote tests: the disposable fixture has no
    // Supabase default table grants for the authenticated role.
    const auth = await pg.connect();
    await auth.exec(`SET request.jwt.claim.sub='${staff}'`);
    for (const lines of [v1.lines, v2.lines]) await auth.query('SELECT public.estim_quote($1, $2)', [thread, { by: 'ai', nr: 'auto', owners: 1, addOn: false, prisform: 'ungefar', lines }]);
    const quotes = (await pg.admin.query<{ version: number; status: string; lines: { t: string; q: number; p: number }[] }>('SELECT version, status, lines FROM quotes WHERE thread_id=$1 ORDER BY version', [thread])).rows;
    expect(quotes.map(q => [q.version, q.status])).toEqual([[1, 'utkast'], [2, 'utkast']]);
    expect(quotes[0]!.lines).toEqual(v1.lines);
    expect(quotes[1]!.lines.find(l => l.t === 'Dubbelt vägguttag · material')?.q).toBe(4);
    expect(quotes[1]!.lines.some(l => l.t.startsWith('Montering taklampa'))).toBe(false);
    expect(quotes[1]!.lines.find(l => l.t === 'Dimmer (Ej i prislista)')).toMatchObject({ p: 0 });
    expect(v2.unpriced).toEqual(['Dimmer']);
  });

  it('final approval of the Ring estim quote is blocked while a line lacks a catalogue price; pricing it and saving unblocks it', async () => {
    const thread = await scalar<string>(pg.admin, 'SELECT id::text AS v FROM threads WHERE company_id=$1 ORDER BY created_at LIMIT 1', [A]);
    const client = db as never;
    await expect(assertRingQuoteApprovable(client, client, A, thread)).rejects.toThrow('Offerten har rader utan pris från prislistan: Dimmer.');
    // The draft can still be edited and saved: the employee prices the dimmer, which saves a new version.
    const latest = await scalar<{ t: string; p: number }[]>(pg.admin, 'SELECT lines AS v FROM quotes WHERE thread_id=$1 ORDER BY version DESC LIMIT 1', [thread]);
    const priced = latest.map(l => l.t === 'Dimmer (Ej i prislista)' ? { ...l, p: 450 } : l);
    const auth = await pg.connect();
    await auth.exec(`SET request.jwt.claim.sub='${staff}'`);
    await auth.query('SELECT public.estim_quote($1, $2)', [thread, { nr: 'auto', owners: 1, addOn: false, prisform: 'ungefar', lines: priced }]);
    expect(await count('quotes WHERE thread_id=$1', [thread])).toBe(3);
    await expect(assertRingQuoteApprovable(client, client, A, thread)).resolves.toBeUndefined();
    // A thread without a Ring estim voice note is never checked.
    await expect(assertRingQuoteApprovable(client, client, A, randomUUID())).resolves.toBeUndefined();
  });

  it('the same delivery twice creates nothing new', async () => {
    const id = `app-${randomUUID()}`;
    const before = await Promise.all(['customers', 'threads', 'messages', 'samtal_tasks', 'ai_jobs', 'samtal_calls'].map(t => count(t)));
    assignmentAi.mockImplementationOnce(async () => ({ intent: 'follow_up', assignment_id: await scalar<string>(pg.admin, 'SELECT id::text AS v FROM threads LIMIT 1'), quote_id: null, source: { start: 6, end: 12, text: NOTE_2[1] } }));
    expect((await send(NOTE_2, ANSWER_2, staff, id)).r.status).toBe('registered');
    const once = await Promise.all(['customers', 'threads', 'messages', 'samtal_tasks', 'ai_jobs', 'samtal_calls'].map(t => count(t)));
    expect((await send(NOTE_2, ANSWER_2, staff, id)).r.status).toBe('duplicate');
    expect(await Promise.all(['customers', 'threads', 'messages', 'samtal_tasks', 'ai_jobs', 'samtal_calls'].map(t => count(t)))).toEqual(once);
    expect(once[0]).toBe(before[0]);
  });

  it('a new assignment for the same customer becomes a second assignment, not a duplicate customer', async () => {
    assignmentAi.mockImplementationOnce(async () => ({ intent: 'new_assignment', assignment_id: null, quote_id: null, source: { start: 0, end: 6, text: NOTE_3[0] } }));
    const { run } = await send(NOTE_3, ANSWER_3);
    expect(run?.results).toEqual(['done']);
    expect(await count("customers WHERE company_id=$1 AND name='Karin Lund'", [A])).toBe(1);
    expect(await count('threads WHERE company_id=$1', [A])).toBe(2);
  });

  it('a different new customer is created with the phone said in the note', async () => {
    const { run } = await send(NOTE_4, ANSWER_4);
    expect(run?.results).toEqual(['done']);
    expect(await scalar<string>(pg.admin, "SELECT phone AS v FROM customers WHERE name='Ola Berg'")).toBe('+46701740644');
    expect(await count('customers WHERE company_id=$1', [A])).toBe(2);
  });

  it('a name-only follow-up is matched when the customer\'s open assignment corroborates it, and goes to that assignment', async () => {
    const uttag = await scalar<string>(pg.admin, "SELECT id::text AS v FROM threads WHERE company_id=$1 AND job LIKE 'Dubbla uttag%'", [A]);
    assignmentAi.mockImplementationOnce(async () => ({ intent: 'follow_up', assignment_id: uttag, quote_id: null, source: { start: 0, end: 6, text: NOTE_5[0] } }));
    const before = await count('customers');
    const { run, id } = await send(NOTE_5, ANSWER_5);
    expect(run?.results).toEqual(['done']);
    expect(await threadOf(id)).toBe(uttag);
    expect(await count('customers')).toBe(before);
  });

  it('a name-only note that nothing corroborates waits for confirmation: no customer, assignment or task is created', async () => {
    const before = await Promise.all(['customers', 'threads', 'samtal_tasks'].map(t => count(t)));
    const { run, id } = await send(NOTE_6, ANSWER_6);
    expect(run?.results).toEqual(['matching_needs_review']);
    expect(await scalar<string>(pg.admin, 'SELECT m.state AS v FROM samtal_a9_matches m JOIN samtal_calls c ON c.id=m.call_id WHERE c.provider_call_id=$1', [id])).toBe('pending');
    expect(await Promise.all(['customers', 'threads', 'samtal_tasks'].map(t => count(t)))).toEqual(before);
  });

  it('a signed-in user of another company cannot submit a note for this company', async () => {
    const before = await count('samtal_calls');
    expect((await send(NOTE_4, ANSWER_4, outsider)).r).toEqual({ status: 'rejected', reason: 'not_member' });
    expect(await count('samtal_calls')).toBe(before);
  });

  it('a private note creates no customer, assignment or task', async () => {
    const before = await Promise.all(['customers', 'threads', 'samtal_tasks'].map(t => count(t)));
    const { run } = await send(NOTE_PRIVATE, voice({ classification: 'privat', customer: { name: f(null), address: f(null), place: f(null), phone: f(null) } }));
    expect(run?.results).toEqual(['privat']);
    expect(await Promise.all(['customers', 'threads', 'samtal_tasks'].map(t => count(t)))).toEqual(before);
  });
});
