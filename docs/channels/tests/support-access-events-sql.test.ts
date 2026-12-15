// Real PostgreSQL (PGlite) checks of docs/access/support-access-events.sql (Admin Support Mode, phase 1): the support
// access record is internal (signed-in users and anon neither read nor write it), only the service role appends,
// nobody changes or deletes a row, the actor must be a platform admin, a deleted company takes its rows along, the
// file runs twice, and the rollback removes every object.
// Synthetic data only. Kept outside default discovery until the SQL is applied (opt-in suite
// `bun run test:channel-proposals`, which already runs proposed SQL tests in CI); it then moves to src/test.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../..');
const file = (path: string) => readFileSync(resolve(root, path), 'utf8').replace(/\r\n/g, '\n');
const proposal = file('docs/access/support-access-events.sql');
const rollback = file('docs/access/support-access-events-rollback.sql');

const SCHEMA = `
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
CREATE TABLE public.companies (id uuid PRIMARY KEY, name text NOT NULL, active boolean NOT NULL DEFAULT true);
CREATE TABLE public.platform_admins (user_id uuid PRIMARY KEY);
GRANT SELECT ON public.companies TO authenticated;
`;

const C1 = '00000000-0000-4000-8000-0000000000c1', C2 = '00000000-0000-4000-8000-0000000000c2';
const ADMIN = '00000000-0000-4000-8000-000000000001', OTHER = '00000000-0000-4000-8000-000000000002';

let db: PGlite;
async function as(role: 'anon' | 'authenticated' | 'service_role', sql: string, params: unknown[] = []) {
  await db.exec(`RESET ROLE; SET ROLE ${role};`);
  try { return (await db.query<Record<string, unknown>>(sql, params)).rows; }
  finally { await db.exec('RESET ROLE'); }
}
const insert = (role: 'anon' | 'authenticated' | 'service_role', actor = ADMIN, company = C1, action = 'open') =>
  as(role, 'INSERT INTO public.support_access_events(company_id, actor, action) VALUES ($1, $2, $3)', [company, actor, action]);
const count = async () => Number((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.support_access_events')).rows[0]!.n);

beforeEach(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(`INSERT INTO public.companies(id, name) VALUES ('${C1}', 'Ett AB'), ('${C2}', 'Två AB');
    INSERT INTO public.platform_admins(user_id) VALUES ('${ADMIN}');`);
  await db.exec(proposal);
});
afterEach(async () => { await db.close(); });

describe('support_access_events', () => {
  it('lets the service role append a row for a platform admin', async () => {
    await insert('service_role');
    await insert('service_role', ADMIN, C1, 'refresh');
    await insert('service_role', ADMIN, C2, 'exit');
    expect(await as('service_role', 'SELECT company_id, actor, action FROM public.support_access_events ORDER BY id')).toEqual([
      { company_id: C1, actor: ADMIN, action: 'open' },
      { company_id: C1, actor: ADMIN, action: 'refresh' },
      { company_id: C2, actor: ADMIN, action: 'exit' },
    ]);
  });

  it('refuses an actor who is not a platform admin', async () => {
    await expect(insert('service_role', OTHER)).rejects.toThrow(/Not allowed/);
    expect(await count()).toBe(0);
  });

  it('refuses unknown actions and unknown companies', async () => {
    await expect(insert('service_role', ADMIN, C1, 'write')).rejects.toThrow();
    await expect(insert('service_role', ADMIN, '00000000-0000-4000-8000-0000000000ff')).rejects.toThrow();
    expect(await count()).toBe(0);
  });

  it('is invisible and closed to signed-in users and anon', async () => {
    await insert('service_role');
    for (const role of ['authenticated', 'anon'] as const) {
      await expect(as(role, 'SELECT * FROM public.support_access_events')).rejects.toThrow(/permission denied/);
      await expect(insert(role)).rejects.toThrow(/permission denied/);
    }
    expect(await count()).toBe(1);
  });

  it('is append-only: the service role cannot change or delete a row', async () => {
    await insert('service_role');
    await expect(as('service_role', "UPDATE public.support_access_events SET action = 'exit'")).rejects.toThrow(/permission denied/);
    await expect(as('service_role', 'DELETE FROM public.support_access_events')).rejects.toThrow(/permission denied/);
    expect(await count()).toBe(1);
  });

  it('stays append-only under Supabase\'s default privileges (all rights to anon, authenticated, service_role)', async () => {
    const fresh = new PGlite();
    try {
      await fresh.exec(SCHEMA);
      await fresh.exec('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role');
      await fresh.exec('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role');
      await fresh.exec(proposal);
      const rights = await fresh.query<Record<string, boolean>>(`SELECT
        has_table_privilege('service_role', 'public.support_access_events', 'SELECT') AS sr_select,
        has_table_privilege('service_role', 'public.support_access_events', 'INSERT') AS sr_insert,
        has_table_privilege('service_role', 'public.support_access_events', 'UPDATE') AS sr_update,
        has_table_privilege('service_role', 'public.support_access_events', 'DELETE') AS sr_delete,
        has_table_privilege('service_role', 'public.support_access_events', 'TRUNCATE') AS sr_truncate,
        has_table_privilege('authenticated', 'public.support_access_events', 'SELECT') AS auth_select,
        has_table_privilege('authenticated', 'public.support_access_events', 'INSERT') AS auth_insert,
        has_table_privilege('anon', 'public.support_access_events', 'SELECT') AS anon_select,
        has_function_privilege('authenticated', 'public.estim_support_access_actor()', 'EXECUTE') AS auth_exec,
        has_function_privilege('anon', 'public.estim_support_access_actor()', 'EXECUTE') AS anon_exec`);
      expect(rights.rows[0]).toEqual({
        sr_select: true, sr_insert: true, sr_update: false, sr_delete: false, sr_truncate: false,
        auth_select: false, auth_insert: false, anon_select: false, auth_exec: false, anon_exec: false,
      });
    } finally { await fresh.close(); }
  });

  it('keeps the trigger function out of reach of signed-in users', async () => {
    const grants = await db.query<{ ok: boolean }>("SELECT has_function_privilege('authenticated', 'public.estim_support_access_actor()', 'EXECUTE') AS ok");
    expect(grants.rows[0]!.ok).toBe(false);
  });

  it('removes a deleted company\'s rows with it', async () => {
    await insert('service_role', ADMIN, C1);
    await insert('service_role', ADMIN, C2);
    await db.exec(`DELETE FROM public.companies WHERE id = '${C1}'`);
    expect(await as('service_role', 'SELECT company_id FROM public.support_access_events')).toEqual([{ company_id: C2 }]);
  });

  it('runs twice without error and keeps its rows', async () => {
    await insert('service_role');
    await db.exec(proposal);
    expect(await count()).toBe(1);
    await expect(insert('service_role', OTHER)).rejects.toThrow(/Not allowed/);
  });

  it('rolls back completely, twice', async () => {
    await insert('service_role');
    await db.exec(rollback);
    await db.exec(rollback);
    const left = await db.query<{ n: number }>(`SELECT
      (SELECT count(*)::int FROM pg_class WHERE relname LIKE 'support_access_events%')
      + (SELECT count(*)::int FROM pg_proc WHERE proname = 'estim_support_access_actor') AS n`);
    expect(Number(left.rows[0]!.n)).toBe(0);
    expect((await db.query('SELECT count(*)::int AS n FROM public.companies')).rows).toEqual([{ n: 2 }]);
  });
});
