// THROWAWAY (never merged): #156's isolation suite with the #142 and #154 SQL proposals applied together.
// estim Samtal tenant isolation, end to end (audit F2–F4, 2026-11-30). Two companies, A and B, whose customers overlap
// in every combination of name, phone and address. Calls and voice notes go through the ACTUAL path: verified provider
// webhook (durable) or verified Ring identity → ingestion → worker → A9 matching → A10 handoff → Inkorg → quote, on a
// disposable local PostgreSQL with committed behaviour only. AI answers are synthetic fixtures; nothing is sent.
//
// The rule proven here: the verified company decides; customer matching only searches inside it. Company B's data
// never changes company A's outcome (no extra confirmation, no other customer), and nothing of A ever reaches B or the
// reverse: customers, assignments, Inkorg messages, quotes, tasks, reminders and audio.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/samtal/db-types';
import { a10Database } from '../../../src/test/helpers/a10-local-db';
import { localClient } from '../../../src/test/helpers/samtal-local-client';
import { docSql, scalar, LOCAL_A as A, LOCAL_B as B, LOCAL_STAFF as staff, LOCAL_OWNER as owner, LOCAL_OTHER as other, type LocalSession } from '../../../src/test/helpers/samtal-postgres-local';
import { receiveProviderWebhookDurable, processProviderCalls } from '../../../src/lib/samtal/provider/durable.server';
import { syntheticNormalize } from '../../../src/lib/samtal/provider/reference-provider';
import type { ProviderIntegration } from '../../../src/lib/samtal/provider/framework.server';
import { ingestCall } from '../../../src/lib/samtal/ingest.server';
import { ingestRingNote } from '../../../src/lib/samtal/ring/ingest.server';
import { runSamtalJobs } from '../../../src/lib/samtal/process.server';
import type { AssignmentAi } from '../../../src/lib/samtal/a9/orchestrate';
import { catalogSuggestions } from '../../../src/lib/samtal/a10/quote-source';

vi.mock('@/lib/channel.server', () => ({ dispatchAiJob: vi.fn(async () => {}) }));

const NUMBER = { [A]: '+46701111111', [B]: '+46702222222' } as Record<string, string>;
const ACCOUNT = { [A]: 'acct-a', [B]: 'acct-b' } as Record<string, string>;
const RING = { [A]: 'ring-a', [B]: 'ring-b' } as Record<string, string>;
const EMPLOYEE = { [A]: staff, [B]: other } as Record<string, string>;
const CUSTOMER_PHONE = '+46701234567';
// Company A's real customer and open assignment (fixed ids); every scenario starts from these.
const ANNA = 'a1000000-0000-4000-8000-0000000000a1', KITCHEN = 'a1000000-0000-4000-8000-0000000000a2';

let pg: Awaited<ReturnType<typeof a10Database>>, service: LocalSession, db: SupabaseClient<Database>;
const sessions: Record<string, LocalSession> = {};
const q = <T>(sql: string, p: unknown[] = []) => scalar<T>(pg.admin, sql, p);

// ---- Synthetic AI ---------------------------------------------------------------------------------------------------
const span = (text: string) => ({ start: 0, end: 30, text });
const blank = { value: null, source: null };
const val = (v: string | null) => v ? { value: v, source: { start: 0, end: 30 } } : blank;
const answers = new Map<string, unknown>();
const ai = { id: 'synthetic-fixture', interpret: vi.fn(async (t: { segments: { text: string }[] }) => answers.get(t.segments[0]!.text)) };
const ringAi = { id: 'synthetic-fixture', interpretVoiceNote: vi.fn(async (t: { segments: { text: string }[] }) => answers.get(t.segments[0]!.text)), reconcileScope: vi.fn(async () => undefined) };
const stt = { id: 'disabled', transcribe: vi.fn(async () => { throw new Error('stt_must_not_run'); }) };
// The assignment AI sees only what matching gives it; every company it is shown is recorded.
const shownCompanies: string[] = [];
const assignmentAi = vi.fn<AssignmentAi>(async ({ assignments, segments }) => {
  shownCompanies.push(...assignments.map(a => a.company_id));
  const text = (segments[0] as { text: string }).text;
  return assignments[0] ? { intent: 'additional_work', assignment_id: assignments[0].id, quote_id: null, source: span(text) } : { intent: 'new_assignment', assignment_id: null, quote_id: null, source: span(text) };
});
const call = (text: string, o: { name?: string | null; address?: string | null; phone?: string | null }) => {
  answers.set(text, { classification: 'jobb', fields: { customer_name: val(o.name ?? null), customer_phone: val(o.phone ?? null), address: val(o.address ?? null), place: blank,
    job_type: val('uttag'), description: val('Två extra uttag i köket'), desired_time: blank, urgent: blank }, uncertain: [],
    next_steps: [{ kind: 'offert', title: 'Skicka offert på uttagen', date: '2026-12-04', time: null, address: null, source: { start: 0, end: 30 } }] });
  return text;
};
const note = (text: string, o: { name: string; address: string; marker: string }) => {
  const s = { start: 0, end: 30 }, f = (v: string | null) => ({ value: v, source: v ? s : null });
  answers.set(text, { classification: 'jobb', private_spans: [], project: f(null), customer: { name: f(o.name), address: f(o.address), place: f(null), phone: f(null) },
    work: [], agreements: [], measurements: [], materials: [], appointments: [], tasks: [], customer_notes: [], follow_ups: [], uncertain: [],
    work_items: [{ text: `Uttag i ${o.marker}`, quantity: 2, unit: 'st', quantity_kind: 'angiven', change: 'ny', source: s }],
    reminders: [{ title: `Beställ material till ${o.marker}`, when: null, source: s }], quote: { needed: true, deadline: 'den 4 december', source: s } });
  return text;
};

// ---- Verified sources -------------------------------------------------------------------------------------------------
const integration: ProviderIntegration = { id: 'synthetic', maxBodyBytes: 100000, recordingPolicy: { enabled: false, allowedHosts: [] }, normalize: syntheticNormalize('synthetic'),
  verifier: { id: 'synthetic-fixture', verify: async () => ({ ok: true as const, timestamp: null, replayKey: createHash('sha256').update(randomUUID()).digest('hex') }) } };
const integrations = new Map([['synthetic', integration]]);
// One provider call to or from a company's verified business number; the customer is the remote party.
async function deliver(company: string, text: string, o: { direction?: 'in' | 'out'; remote?: string | null } = {}) {
  const id = randomUUID(), now = new Date().toISOString();
  const base = { call: id, direction: o.direction ?? 'in', at: now, business: { number: NUMBER[company], account: ACCOUNT[company] }, ...(o.remote === null ? {} : { remote: { number: o.remote ?? CUSTOMER_PHONE } }) };
  const transcript = { segments: [{ start: 0, end: 30, speaker: 'kund', text }], language: 'sv', provider: 'synthetic', provider_call_id: id, complete: true };
  const events = [{ ...base, id: `${id}-start`, type: 'call.started', started_at: now }, { ...base, id: `${id}-end`, type: 'call.ended', started_at: now, ended_at: now, duration: 30 }, { ...base, id: `${id}-tr`, type: 'transcript.available', transcript }];
  expect((await receiveProviderWebhookDurable(new Request('http://127.0.0.1/synthetic', { method: 'POST', body: JSON.stringify({ events }) }), 'synthetic', { db, integrations })).status).toBe(200);
  return id;
}
async function ingestDelivered() {
  const r = await processProviderCalls(db, { integrations, ingest: (a, c) => ingestCall(db, a, c), fetch: async () => { throw new Error('network_forbidden'); } });
  for (const x of r.results) expect(x).toBe('done:registered');
}
async function ring(company: string, text: string) {
  const id = randomUUID(), now = new Date().toISOString();
  const r = await ingestRingNote(db, { provider: 'referens', provider_call_id: id, account_ref: RING[company]!, account_verified: true, started_at: now, ended_at: now, duration_seconds: 30,
    transcript: { segments: [{ start: 0, end: 30, speaker: 'medarbetare', text }], language: 'sv', provider: 'referens', provider_call_id: id, complete: true } });
  expect(r).toMatchObject({ status: 'registered', companyId: company });
  return id;
}
const work = () => runSamtalJobs(db, { ai, stt, ringAi, assignmentAi });
const callId = (provider_call_id: string) => q<string>('SELECT id::text AS v FROM samtal_calls WHERE provider_call_id=$1', [provider_call_id]);

// ---- Data -------------------------------------------------------------------------------------------------------------
type Person = { name: string; phone: string | null; address: string | null };
async function reset() {
  await pg.admin.exec('TRUNCATE samtal_calls,samtal_jobs,samtal_tasks,samtal_a9_matches,samtal_a10_handoffs,samtal_ring_drafts,samtal_audio_ledger,threads,customers,quotes,audit_log,drafts,ai_jobs,messages,samtal_webhook_events,samtal_webhook_replays,samtal_webhook_call_leases,samtal_call_bindings CASCADE;');
  answers.clear(); shownCompanies.length = 0;
}
async function seed(company: string, people: Person[], fixed = false) {
  for (const [i, p] of people.entries()) {
    const customer = fixed && i === 0 ? ANNA : randomUUID(), thread = fixed && i === 0 ? KITCHEN : randomUUID();
    await pg.admin.query('INSERT INTO customers(id,company_id,name,phone,address) VALUES($1,$2,$3,$4,$5)', [customer, company, p.name, p.phone, p.address]);
    await pg.admin.query("INSERT INTO threads(id,company_id,customer_id,job,place,channel) VALUES($1,$2,$3,'Köksrenovering',$4,'email')", [thread, company, customer, p.address]);
    await pg.admin.query("INSERT INTO drafts(company_id,thread_id,text,edited) VALUES($1,$2,'Befintligt svar',true)", [company, thread]);
  }
}
const ANNA_A: Person = { name: 'Anna Andersson', phone: '0701234567', address: 'Storgatan 12' };
const TABLES = ['customers', 'threads', 'messages', 'drafts', 'quotes', 'ai_jobs', 'samtal_calls', 'samtal_tasks', 'samtal_a9_matches', 'samtal_a10_handoffs', 'samtal_ring_drafts'];
// Everything a company owns, as one fingerprint: any change to another company's rows shows here.
const fingerprint = async (company: string) => {
  const parts: string[] = [];
  for (const t of TABLES) parts.push(await q<string>(`SELECT md5(coalesce(string_agg(to_jsonb(x)::text,'|' ORDER BY to_jsonb(x)::text),'')) AS v FROM ${t} x WHERE company_id=$1`, [company]));
  return parts.join(':');
};
// Matching never looks outside the verified company: every candidate and choice belongs to the call's company.
async function expectScoped() {
  expect(await q<number>(`SELECT count(*)::int AS v FROM samtal_a9_matches m JOIN samtal_calls c ON c.id=m.call_id WHERE m.company_id<>c.company_id
    OR EXISTS(SELECT 1 FROM unnest(m.customer_candidates || CASE WHEN m.customer_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[m.customer_id] END) x JOIN customers k ON k.id=x WHERE k.company_id<>m.company_id)
    OR EXISTS(SELECT 1 FROM unnest(coalesce(m.assignment_candidates,'{}') || CASE WHEN m.assignment_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[m.assignment_id] END) x JOIN threads t ON t.id=x WHERE t.company_id<>m.company_id)`)).toBe(0);
  for (const t of ['messages', 'drafts', 'ai_jobs'])
    expect(await q<number>(`SELECT count(*)::int AS v FROM ${t} r JOIN threads h ON h.id=r.thread_id WHERE h.company_id<>r.company_id`)).toBe(0);
  expect(await q<number>(`SELECT count(*)::int AS v FROM samtal_calls c LEFT JOIN customers k ON k.id=c.customer_id LEFT JOIN threads t ON t.id=c.thread_id
    WHERE k.company_id<>c.company_id OR t.company_id<>c.company_id OR t.customer_id<>c.customer_id`)).toBe(0);
  expect(await q<number>('SELECT count(*)::int AS v FROM samtal_tasks s JOIN samtal_calls c ON c.id=s.call_id WHERE s.company_id<>c.company_id')).toBe(0);
  expect(await q<number>('SELECT count(*)::int AS v FROM quotes x JOIN threads t ON t.id=x.thread_id WHERE x.company_id<>t.company_id')).toBe(0);
}
// What company A gets out of one call: the result, and whether the known customer and assignment were used.
async function outcomeOf(id: string, results: string[]) {
  const r = (await pg.admin.query<{ customer: string | null; thread: string | null; state: string | null }>(
    'SELECT c.customer_id::text AS customer, c.thread_id::text AS thread, m.state FROM samtal_calls c LEFT JOIN samtal_a9_matches m ON m.call_id=c.id WHERE c.provider_call_id=$1', [id])).rows[0]!;
  const kind = (v: string | null, known: string) => v === null ? null : v === known ? 'known' : 'new';
  return { results, customer: kind(r.customer, ANNA), assignment: kind(r.thread, KITCHEN), match: r.state,
    messages: await q<number>('SELECT count(*)::int AS v FROM messages WHERE company_id=$1', [A]), tasks: await q<number>('SELECT count(*)::int AS v FROM samtal_tasks WHERE company_id=$1', [A]),
    customers: await q<number>('SELECT count(*)::int AS v FROM customers WHERE company_id=$1', [A]), jobs: await q<number>('SELECT count(*)::int AS v FROM ai_jobs WHERE company_id=$1', [A]) };
}

// ---- Scenarios ----------------------------------------------------------------------------------------------------------
// What the call to (or from) company A says and which number it has. The customer is A's Anna in most variants.
const VARIANTS: Record<string, { text: string; name?: string; address?: string; remote: string | null; direction?: 'in' | 'out'; automatic?: true }> = {
  'name, address and the caller number': { text: 'Anna Andersson på Storgatan 12 vill ha två extra uttag i köket och en offert.', name: 'Anna Andersson', address: 'Storgatan 12', remote: CUSTOMER_PHONE, automatic: true },
  'an outgoing call to the customer': { text: 'Jag ringer Anna Andersson på Storgatan 12 om två extra uttag i köket och en offert.', name: 'Anna Andersson', address: 'Storgatan 12', remote: CUSTOMER_PHONE, direction: 'out', automatic: true },
  'name and address, number withheld': { text: 'Det är Anna Andersson på Storgatan 12, jag vill ha två extra uttag i köket.', name: 'Anna Andersson', address: 'Storgatan 12', remote: null },
  'the caller number only': { text: 'Hej, jag vill ha två extra uttag i köket och en offert.', remote: CUSTOMER_PHONE },
  'the name only (missing identifiers)': { text: 'Anna Andersson här, jag vill ha två extra uttag i köket.', name: 'Anna Andersson', remote: null },
  'conflicting identifiers (another address)': { text: 'Anna Andersson på Kvarngatan 2 vill ha två extra uttag i köket.', name: 'Anna Andersson', address: 'Kvarngatan 2', remote: CUSTOMER_PHONE },
};
// Company B's customers, overlapping A's Anna (Anna Andersson, 070-123 45 67, Storgatan 12) in every combination.
const OVERLAPS: Record<string, Person[]> = {
  'nothing (B has no customers)': [],
  'the same name only': [{ name: 'Anna Andersson', phone: '0705550001', address: 'Kvarngatan 2' }],
  'the same phone only': [{ name: 'Erik Berg', phone: '0701234567', address: 'Kvarngatan 2' }],
  'the same address only': [{ name: 'Erik Berg', phone: '0705550001', address: 'Storgatan 12' }],
  'the same name and phone': [{ name: 'Anna Andersson', phone: '0701234567', address: 'Kvarngatan 2' }],
  'the same name and address': [{ name: 'Anna Andersson', phone: '0705550001', address: 'Storgatan 12' }],
  'the same phone and address': [{ name: 'Erik Berg', phone: '0701234567', address: 'Storgatan 12' }],
  'all three the same': [{ ...ANNA_A }],
  'the same name with missing phone and address': [{ name: 'Anna Andersson', phone: null, address: null }, { name: 'Erik Berg', phone: null, address: 'Storgatan 12' }],
  'conflicting identifiers (name and address one customer, phone another)': [{ name: 'Anna Andersson', phone: '0705550001', address: 'Storgatan 12' }, { name: 'Erik Berg', phone: '0701234567', address: 'Kvarngatan 2' }],
  'different customers sharing the phone and the address': [{ name: 'Erik Berg', phone: '0701234567', address: 'Storgatan 12' }, { name: 'Lisa Berg', phone: '0701234567', address: 'Storgatan 12' }],
};

describe('Samtal tenant isolation through the whole chain', () => {
  beforeAll(async () => {
    pg = await a10Database();
    // The Ring estim migration (applied in production) and the real company policies of the core tables, taken from
    // the committed migrations: the fixture has these tables without production's read grant and policy.
    await pg.admin.exec(docSql('ring-estim-demo.sql'));
    // Throwaway compatibility run: both prepared migrations (#142, #154) on top of main.
    await pg.admin.exec(docSql('samtal-matching.sql'));
    await pg.admin.exec(docSql('samtal-tenant-binding.sql'));
    const migrations = readdirSync('supabase/migrations').sort().map(f => readFileSync(path.resolve('supabase/migrations', f), 'utf8')).join('\n');
    for (const t of ['customers', 'threads', 'messages', 'drafts', 'quotes']) {
      const policy = migrations.match(new RegExp(`CREATE POLICY ${t}_company ON public\\.${t} [^;]*;`))?.[0];
      if (!policy || !new RegExp(`ALTER TABLE public\\.${t} ENABLE ROW LEVEL SECURITY`).test(migrations)) throw new Error(`${t}_rls_missing`);
      await pg.admin.exec(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY; DROP POLICY IF EXISTS ${t}_company ON public.${t}; ${policy} GRANT SELECT ON public.${t} TO authenticated;`);
    }
    service = await pg.connect('service_role');
    db = localClient(service);
    for (const [name, user] of [['staffA', staff], ['ownerA', owner], ['ownerB', other]] as const) {
      sessions[name] = await pg.connect();
      await sessions[name]!.exec(`SET ROLE authenticated;SET request.jwt.claim.sub='${user}'`);
    }
    await pg.admin.exec("INSERT INTO samtal_webhook_providers(provider,per_minute,max_pending) VALUES('synthetic',100000,100000) ON CONFLICT DO NOTHING;");
    for (const company of [A, B]) {
      await pg.admin.query("INSERT INTO samtal_provider_accounts(company_id,user_id,provider,account_ref,number_id,verified_at) SELECT $1,$2,'synthetic',$3,id,now() FROM samtal_numbers WHERE company_id=$1 AND user_id=$2",
        [company, EMPLOYEE[company], ACCOUNT[company]]);
      await pg.admin.query("INSERT INTO samtal_ring_identities(company_id,user_id,provider,account_ref,verified_at,verified_by,evidence_kind) VALUES($1,$2,'referens',$3,now(),$4,'referens')",
        [company, EMPLOYEE[company], RING[company], company === A ? owner : other]);
    }
  }, 180000);
  afterAll(async () => { vi.unstubAllEnvs(); await pg?.close(); });
  beforeEach(() => { vi.stubEnv('SAMTAL', '1'); vi.stubEnv('SAMTAL_A9', '1'); vi.stubEnv('SAMTAL_A10', '1'); vi.stubEnv('SAMTAL_DISPATCH', undefined); });

  // One call to company A while B holds the given overlapping customers. The baseline is the same call with B empty.
  const baselines = new Map<string, Awaited<ReturnType<typeof outcomeOf>>>();
  async function scenario(variant: string, overlap: string) {
    const v = VARIANTS[variant]!;
    await reset();
    await seed(A, [ANNA_A], true);
    await seed(B, OVERLAPS[overlap]!);
    const before = await fingerprint(B);
    const id = await deliver(A, call(v.text, { name: v.name ?? null, address: v.address ?? null }), { direction: v.direction ?? 'in', remote: v.remote });
    await ingestDelivered();
    const run = await work();
    expect(await q<string>('SELECT company_id::text AS v FROM samtal_calls WHERE provider_call_id=$1', [id])).toBe(A);
    expect(await fingerprint(B)).toBe(before);
    expect(new Set(shownCompanies)).toEqual(new Set(shownCompanies.length ? [A] : []));
    await expectScoped();
    return outcomeOf(id, run.results);
  }

  describe.each(Object.keys(VARIANTS))('a call to company A with %s', variant => {
    it.each(Object.keys(OVERLAPS))('while company B has %s: A gets the same outcome as without B, and B is untouched', async overlap => {
      if (!baselines.has(variant)) baselines.set(variant, await scenario(variant, 'nothing (B has no customers)'));
      const outcome = await scenario(variant, overlap);
      expect(outcome).toEqual(baselines.get(variant));
      // Enough evidence inside A stays automatic: the known customer and assignment, no confirmation.
      if (VARIANTS[variant]!.automatic) {
        expect(outcome).toMatchObject({ results: ['done'], customer: 'known', assignment: 'known', messages: 1, jobs: 1 });
        expect(outcome.tasks).toBeGreaterThan(0);
      }
    }, 120000);
  });

  it('simultaneous calls: A receives the customer while B calls the same customer out; each stays in its own company, quotes included', async () => {
    await reset();
    await seed(A, [ANNA_A], true);
    await seed(B, [{ ...ANNA_A }]);
    const [inA, outB] = await Promise.all([
      deliver(A, call('Anna Andersson på Storgatan 12 ringer om två extra uttag i köket och en offert.', { name: 'Anna Andersson', address: 'Storgatan 12' })),
      deliver(B, call('Vi ringer Anna Andersson på Storgatan 12 om två extra uttag i köket och en offert.', { name: 'Anna Andersson', address: 'Storgatan 12' }), { direction: 'out' }),
    ]);
    await ingestDelivered();
    expect((await work()).results).toEqual(['done', 'done']);
    const callA = await callId(inA), callB = await callId(outB);
    const annaB = await q<string>("SELECT id::text AS v FROM customers WHERE company_id=$1 AND name='Anna Andersson'", [B]);
    expect(await q<string>('SELECT customer_id::text AS v FROM samtal_calls WHERE id=$1', [callA])).toBe(ANNA);
    expect(await q<string>('SELECT customer_id::text AS v FROM samtal_calls WHERE id=$1', [callB])).toBe(annaB);
    for (const company of [A, B]) expect(await q<number>('SELECT count(*)::int AS v FROM messages WHERE company_id=$1', [company])).toBe(1);
    await expectScoped();
    // Quotes: each company's own employee makes its own quote; the other company's call is "not found".
    const lines = catalogSuggestions([{ description: 'Extra uttag', quantity: 2, unit: 'st', moment_id: 'moment', evidence: 'två uttag' }],
      [{ id: 'moment', name: 'Extra uttag', unit: 'st', hours_per_unit: 0.8, material_per_unit_ex_vat: 150, rot_eligible: true }], { hourly_rate_ex_vat: 650, travel_fee: 0 }).lines;
    const commit = (s: LocalSession, c: string, company: string) => q<number>('SELECT version AS v FROM samtal_a9_matches WHERE call_id=$1', [c])
      .then(version => scalar<{ status: string; quote_id?: string }>(s, "SELECT samtal_a10_commit_quote($1,$2,$3,$4,NULL,'append') AS v", [c, company, version, lines]))
      .catch(() => ({ status: 'refused' }));
    expect(await commit(sessions['staffA']!, callB, B)).not.toMatchObject({ status: 'ok' });
    expect(await commit(sessions['ownerB']!, callA, A)).not.toMatchObject({ status: 'ok' });
    expect(await q<number>('SELECT count(*)::int AS v FROM quotes')).toBe(0);
    expect(await commit(sessions['staffA']!, callA, A)).toMatchObject({ status: 'ok' });
    expect(await commit(sessions['ownerB']!, callB, B)).toMatchObject({ status: 'ok' });
    for (const company of [A, B]) expect(await q<string>('SELECT nr AS v FROM quotes WHERE company_id=$1', [company])).toBe('1001');
    // A follow-up call to B about the same customer stays on B's assignment and never touches A's.
    const beforeA = await fingerprint(A);
    const follow = await deliver(B, call('Anna Andersson på Storgatan 12 igen, uttagen i köket ska vara vita.', { name: 'Anna Andersson', address: 'Storgatan 12' }));
    await ingestDelivered();
    expect((await work()).results).toEqual(['done']);
    expect(await q<string>('SELECT thread_id::text AS v FROM samtal_calls WHERE provider_call_id=$1', [follow])).toBe(await q<string>('SELECT thread_id::text AS v FROM samtal_calls WHERE id=$1', [callB]));
    expect(await fingerprint(A)).toBe(beforeA);
    await expectScoped();
    await expectOwnRows();
  }, 180000);

  it('Ring estim: simultaneous notes about the same customer in A and B, and follow-ups, keep tasks, reminders and scope in their company', async () => {
    await reset();
    await seed(A, [ANNA_A], true);
    await seed(B, [{ ...ANNA_A }]);
    await Promise.all([ring(A, note('Var hos Anna Andersson på Storgatan 12, två uttag i garaget.', { name: 'Anna Andersson', address: 'Storgatan 12', marker: 'garaget' })),
      ring(B, note('Var hos Anna Andersson på Storgatan 12, två uttag i tvättstugan.', { name: 'Anna Andersson', address: 'Storgatan 12', marker: 'tvättstugan' }))]);
    expect((await work()).results).toEqual(['done', 'done']);
    const beforeA = await fingerprint(A);
    shownCompanies.length = 0;
    const followB = await ring(B, note('Anna Andersson på Storgatan 12 igen, uttagen i tvättstugan blir tre.', { name: 'Anna Andersson', address: 'Storgatan 12', marker: 'tvättstugan' }));
    expect((await work()).results).toEqual(['done']);
    expect(await q<string>('SELECT company_id::text AS v FROM threads WHERE id=(SELECT thread_id FROM samtal_calls WHERE provider_call_id=$1)', [followB])).toBe(B);
    expect(await fingerprint(A)).toBe(beforeA);
    // Reminders and quote tasks exist in both companies, each only for its own notes; A's words never reach B's AI.
    for (const [company, marker] of [[A, 'garaget'], [B, 'tvättstugan']] as const) {
      expect(await q<number>("SELECT count(*)::int AS v FROM samtal_tasks WHERE company_id=$1 AND kind='paminnelse'", [company])).toBeGreaterThan(0);
      expect(await q<number>('SELECT count(*)::int AS v FROM samtal_tasks WHERE company_id=$1 AND title LIKE $2', [company === A ? B : A, `%${marker}%`])).toBe(0);
    }
    expect(JSON.stringify(ringAi.reconcileScope.mock.calls)).not.toContain('garaget');
    expect(new Set(shownCompanies)).toEqual(new Set([B]));
    await expectScoped();
    await expectOwnRows();
  }, 180000);

  it('audio: a company only ever gets its own recording, whoever asks and whatever company they name', async () => {
    const calls = (await pg.admin.query<{ id: string; company_id: string }>('SELECT id::text, company_id::text FROM samtal_calls ORDER BY company_id LIMIT 50')).rows;
    const byCompany = new Map(calls.map(c => [c.company_id, c.id]));
    for (const [company, id] of byCompany) {
      const a = await scalar<{ id: string; upload_token: string; audio_path: string }>(pg.admin, "SELECT to_jsonb(samtal_reserve_audio($1,$2,$3,'mp3')) AS v", [id, company, randomUUID()]);
      expect(a.audio_path.startsWith(`${company}/`)).toBe(true);
      expect(await q<boolean>('SELECT samtal_finish_audio($1,$2,$3,$4,true) AS v', [id, company, a.id, a.upload_token])).toBe(true);
    }
    const access = (call: string, company: string, actor: string) => scalar<string | null>(service, 'SELECT samtal_audio_access_guarded($1,$2,$3) AS v', [call, company, actor]);
    const [callA, callB] = [byCompany.get(A)!, byCompany.get(B)!];
    expect(await access(callA, A, owner)).toMatch(new RegExp(`^${A}/`));
    expect(await access(callB, B, other)).toMatch(new RegExp(`^${B}/`));
    for (const [c, company, actor] of [[callA, A, other], [callA, B, other], [callB, B, owner], [callB, A, owner], [callB, A, staff]] as const) expect(await access(c, company, actor)).toBeNull();
    expect(await scalar<number>(sessions['ownerB']!, 'SELECT count(*)::int AS v FROM samtal_calls WHERE audio_path LIKE $1', [`${A}/%`])).toBe(0);
    expect(await scalar<number>(sessions['ownerA']!, 'SELECT count(*)::int AS v FROM samtal_calls WHERE audio_path LIKE $1', [`${B}/%`])).toBe(0);
  }, 120000);

  // From each signed-in person's own view (RLS): only their company's rows, and the owner sees their company's.
  async function expectOwnRows() {
    for (const [name, company] of [['staffA', A], ['ownerA', A], ['ownerB', B]] as const) {
      const s = sessions[name]!, readable: string[] = [];
      for (const t of TABLES) {
        let r: { mine: number; foreign: number };
        // A table the role may not read at all is isolated too; the core tables must be readable and checked.
        try { r = await scalar(s, `SELECT jsonb_build_object('mine',count(*) FILTER (WHERE company_id=$1),'foreign',count(*) FILTER (WHERE company_id<>$1)) AS v FROM ${t}`, [company]); }
        catch (e) { if (/permission denied/.test(String(e))) continue; throw e; }
        readable.push(t);
        expect({ table: t, viewer: name, foreign: r.foreign }).toEqual({ table: t, viewer: name, foreign: 0 });
      }
      expect(readable).toEqual(expect.arrayContaining(['customers', 'threads', 'messages', 'drafts', 'quotes', 'samtal_calls', 'samtal_tasks']));
      if (name !== 'staffA') expect(await scalar<number>(s, 'SELECT count(*)::int AS v FROM samtal_calls', [])).toBe(await q<number>('SELECT count(*)::int AS v FROM samtal_calls WHERE company_id=$1', [company]));
    }
  }

  it('F2: the audio bucket stays private with no storage policy, in the database and in every SQL file', async () => {
    expect(await q<{ public: boolean; file_size_limit: number }>("SELECT to_jsonb(b) AS v FROM storage.buckets b WHERE id='samtal-audio'")).toMatchObject({ public: false, file_size_limit: 52428800 });
    expect(await q<number>("SELECT count(*)::int AS v FROM pg_policies WHERE schemaname='storage'")).toBe(0);
    const files = [...readdirSync('supabase/migrations').map(f => `supabase/migrations/${f}`), ...readdirSync('docs/samtal').filter(f => f.endsWith('.sql')).map(f => `docs/samtal/${f}`)];
    for (const f of files) {
      const text = readFileSync(path.resolve(f), 'utf8');
      if (!text.includes('samtal-audio')) continue;
      const code = text.replace(/--[^\n]*/g, '');
      // Every statement that creates or changes the bucket keeps it private.
      const bucket = (code.match(/(INSERT INTO|UPDATE)\s+storage\.buckets[^;]*/gi) ?? []).filter(x => x.includes('samtal-audio'));
      const madePublic = bucket.some(x => /public\s*=\s*true|'samtal-audio'\s*,\s*'samtal-audio'\s*,\s*true/i.test(x));
      expect({ f, madePublic, policy: /CREATE POLICY[^;]*samtal-audio/i.test(code) }).toEqual({ f, madePublic: false, policy: false });
    }
  });

  it('F4: one company per user; the Samtal scope (my_company) depends on it, so a second membership is refused', async () => {
    await expect(pg.admin.query("INSERT INTO company_members(company_id,user_id,role) VALUES($1,$2,'användare')", [B, staff])).rejects.toThrow(/duplicate key|unique/i);
    expect(await q<number>("SELECT count(*)::int AS v FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=i.indkey[0] WHERE t.relname='company_members' AND i.indisunique AND i.indnatts=1 AND a.attname='user_id'")).toBeGreaterThan(0);
    // The guarantee is the column constraint from the first migration (user_id ... UNIQUE); the later redundant index
    // company_members_single_company was dropped on purpose. No migration may drop or weaken the constraint.
    const files = readdirSync('supabase/migrations').sort();
    expect(files.map(f => readFileSync(path.resolve('supabase/migrations', f), 'utf8')).some(t => /CREATE TABLE public\.company_members \([^;]*user_id uuid NOT NULL UNIQUE/.test(t))).toBe(true);
    for (const f of files) {
      const text = readFileSync(path.resolve('supabase/migrations', f), 'utf8');
      expect({ f, weakened: /company_members[^;]*DROP CONSTRAINT|DROP CONSTRAINT[^;]*company_members_user_id_key|ALTER TABLE[^;]*company_members[^;]*ALTER COLUMN user_id/i.test(text) }).toEqual({ f, weakened: false });
    }
    for (const user of [staff, owner, other]) expect(await q<number>('SELECT count(*)::int AS v FROM company_members WHERE user_id=$1', [user])).toBe(1);
  });
});
