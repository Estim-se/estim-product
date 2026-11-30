// estim Samtal, opt-in proposal suite (bun run test:samtal-proposals): the prepared matching migration
// (docs/samtal/samtal-matching.sql) applied to a disposable local PostgreSQL only, then Ring estim voice notes through
// the ACTUAL path: ingestRingNote (app session) → the worker → A9 matching → A10 handoff → Inkorg. AI answers are
// synthetic fixtures; fictional customers. No network, no shared database.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/samtal/db-types';
import { a10Database } from '../../../src/test/helpers/a10-local-db';
import { localClient } from '../../../src/test/helpers/samtal-local-client';
import { docSql, scalar, LOCAL_A as A, LOCAL_STAFF as staff } from '../../../src/test/helpers/samtal-postgres-local';
import { ingestRingNote } from '../../../src/lib/samtal/ring/ingest.server';
import { runSamtalJobs } from '../../../src/lib/samtal/process.server';
import { transcriptSegments } from '../../../src/lib/samtal/test-mode';

vi.mock('@/lib/channel.server', () => ({ dispatchAiJob: vi.fn(async () => {}) }));

const STARTED = '2026-11-29T09:00:00Z';
const f = (value: string | null, i = 0) => ({ value, source: value ? { start: i * 6, end: i * 6 + 6 } : null });
const at = (i: number) => ({ start: i * 6, end: i * 6 + 6 });
const voice = (o: Record<string, unknown>) => ({ classification: 'jobb', private_spans: [], project: f(null), work: [], agreements: [], measurements: [], materials: [], work_items: [], appointments: [], tasks: [], reminders: [],
  quote: { needed: false, deadline: null, source: null }, customer_notes: [], follow_ups: [], uncertain: [], ...o });

let pg: Awaited<ReturnType<typeof a10Database>>, db: SupabaseClient<Database>;
const ringAi = { id: 'synthetic-fixture', interpretVoiceNote: vi.fn(), reconcileScope: vi.fn() };
const assignmentAi = vi.fn();
const stt = { id: 'disabled', transcribe: vi.fn(async () => { throw new Error('stt_must_not_run'); }) };
const ai = { id: 'disabled', interpret: vi.fn(async () => { throw new Error('call_ai_must_not_run'); }) };
const count = (sqlText: string, params: unknown[] = []) => scalar<number>(pg.admin, `SELECT count(*)::int AS v FROM ${sqlText}`, params);
const threadOf = (call: string) => scalar<string>(pg.admin, 'SELECT thread_id::text AS v FROM samtal_calls WHERE provider_call_id=$1', [call]);

async function send(lines: string[], answer: unknown) {
  const id = `app-${randomUUID()}`, segments = transcriptSegments(lines.join('\n'));
  const r = await ingestRingNote(db, { provider: 'estim_app', provider_call_id: id, account_ref: '', account_verified: false, identity: { kind: 'app_session', user_id: staff, company_id: A },
    started_at: STARTED, ended_at: STARTED, duration_seconds: segments.length * 6, transcript: { provider: 'estim_app', provider_call_id: id, complete: true, language: 'sv', model: 'manuell', segments } });
  expect(r.status).toBe('registered');
  ringAi.interpretVoiceNote.mockResolvedValueOnce(answer);
  return { run: await runSamtalJobs(db, { ai, stt, ringAi, assignmentAi }), id };
}

describe('Ring estim matching with the prepared migration (samtal-matching.sql)', () => {
  beforeAll(async () => {
    pg = await a10Database();
    await pg.admin.exec(docSql('ring-estim-demo.sql'));
    await pg.admin.exec(docSql('samtal-matching.sql'));
    db = localClient(await pg.connect('service_role'));
  }, 180000);
  afterAll(async () => { vi.unstubAllEnvs(); await pg?.close(); });
  beforeEach(() => { vi.stubEnv('SAMTAL', '1'); vi.stubEnv('SAMTAL_A9', '1'); vi.stubEnv('SAMTAL_A10', '1'); vi.stubEnv('SAMTAL_DISPATCH', undefined); });

  it('the customer said with an abbreviated street address is the same customer, on the same assignment', async () => {
    const customer = randomUUID(), thread = randomUUID();
    await pg.admin.query("INSERT INTO customers(id,company_id,name,address) VALUES($1,$2,'Lena Nordin','Sjövägen 12')", [customer, A]);
    await pg.admin.query("INSERT INTO threads(id,company_id,customer_id,job,place,channel) VALUES($1,$2,$3,'Elcentral','Sjövägen 12','samtal')", [thread, A, customer]);
    const S = ['Lena Nordin på Sjöv. 12 ringde.', 'Hon undrar om arbetsstarten står kvar.'];
    assignmentAi.mockImplementationOnce(async () => ({ intent: 'follow_up', assignment_id: thread, quote_id: null, source: { start: 6, end: 12, text: S[1] } }));
    const customers = await count('customers WHERE company_id=$1', [A]);
    const { run, id } = await send(S, voice({ customer: { name: f('Lena Nordin'), address: f('Sjöv. 12'), place: f(null), phone: f(null) } }));
    expect(run.results).toEqual(['done']);
    expect(await threadOf(id)).toBe(thread);
    expect(await count('customers WHERE company_id=$1', [A])).toBe(customers);
  });

  it('a new customer with a name and a phone said in the note, but no address, is created without asking anyone', async () => {
    const T = ['Nytt jobb åt Tove Ek, hennes nummer är 070-555 12 34.', 'Hon vill ha ny utebelysning vid entrén.'];
    const { run, id } = await send(T, voice({ customer: { name: f('Tove Ek'), address: f(null), place: f(null), phone: f('070-555 12 34') },
      work_items: [{ text: 'Ny utebelysning vid entrén', quantity: null, unit: null, quantity_kind: null, change: 'ny', work_type: 'nyinstallation', source: at(1) }] }));
    expect(run.results).toEqual(['done']);
    expect(await scalar<{ address: string | null; phone: string }>(pg.admin, "SELECT jsonb_build_object('address',address,'phone',phone) AS v FROM customers WHERE company_id=$1 AND name='Tove Ek'", [A]))
      .toEqual({ address: null, phone: '+46705551234' });
    expect(await scalar<string>(pg.admin, 'SELECT channel AS v FROM threads WHERE id=$1', [await threadOf(id)])).toBe('samtal');
    // The employee's own number is never stored on the customer or the call.
    expect(await scalar<string | null>(pg.admin, 'SELECT caller_phone AS v FROM samtal_calls WHERE provider_call_id=$1', [id])).toBeNull();
  });
});
