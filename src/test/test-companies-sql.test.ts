// Real PostgreSQL (PGlite) checks of the proposed test company SQL on a minimal copy of the access schema: a member
// reads only their own company's row, only the service role writes and runs the function, and the function creates
// the company, its mark and the admin's membership together or not at all; the admin page's ticks (feature_tests)
// belong to one company each (a test company or an invisible pilot), are set only by a platform admin, are read only
// by that company's members, and their history only by the service role.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const sql = (file: string) => readFileSync(resolve(__dirname, '../../docs/access', file), 'utf8');
const proposal = sql('test-companies.sql');
const rollback = sql('test-companies-rollback.sql');

// companies as in the migrations (the columns the function relies on), my_company() as in production: the active
// company of the signed-in user.
const SCHEMA = `
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth; CREATE SCHEMA estim_private;
GRANT USAGE ON SCHEMA public, auth, estim_private TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
CREATE TABLE public.companies (id uuid PRIMARY KEY, company_id uuid GENERATED ALWAYS AS (id) STORED UNIQUE, name text NOT NULL,
  signature text NOT NULL DEFAULT '', reply_to_email text, inbound_address text NOT NULL UNIQUE,
  hourly_rate_ex_vat numeric NOT NULL DEFAULT 650 CHECK(hourly_rate_ex_vat >= 0), travel_fee numeric NOT NULL DEFAULT 450 CHECK(travel_fee >= 0),
  settings jsonb NOT NULL DEFAULT '[true,true,false,true,true,true,true]', active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.company_members (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE, role text NOT NULL CHECK(role IN ('ägare','användare')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,user_id));
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, company_id uuid REFERENCES public.companies(id), display_name text NOT NULL DEFAULT '');
CREATE TABLE public.platform_admins (user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE);
CREATE TABLE public.audit_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id),
  user_id uuid NOT NULL, event text NOT NULL, "before" jsonb, "after" jsonb, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE FUNCTION public.estim_member_profile() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
  BEGIN UPDATE public.profiles SET company_id=NEW.company_id WHERE id=NEW.user_id; RETURN NEW; END $$;
CREATE TRIGGER estim_membership_profile AFTER INSERT ON public.company_members FOR EACH ROW EXECUTE FUNCTION public.estim_member_profile();
CREATE FUNCTION estim_private.active_company() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT m.company_id FROM public.company_members m JOIN public.companies c ON c.id = m.company_id AND c.active WHERE m.user_id = auth.uid() $$;
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE SET search_path = public AS $$ SELECT estim_private.active_company() $$;
GRANT EXECUTE ON FUNCTION public.my_company() TO authenticated;
`;

const C1 = '00000000-0000-4000-8000-0000000000c1', C2 = '00000000-0000-4000-8000-0000000000c2', C3 = '00000000-0000-4000-8000-0000000000c3';
const ADMIN = '00000000-0000-4000-8000-000000000001', OWNER = '00000000-0000-4000-8000-000000000002', MEMBER = '00000000-0000-4000-8000-000000000003';
const OTHER = '00000000-0000-4000-8000-000000000004', ADMIN_OWNER = '00000000-0000-4000-8000-000000000005', PLAIN = '00000000-0000-4000-8000-000000000006';

let db: PGlite;

/** Runs sql as a signed-in user (role authenticated). */
async function as<T>(uid: string | null, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.exec(`RESET ROLE; SELECT set_config('test.uid', '${uid ?? ''}', false); SET ROLE authenticated;`);
  try {
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await db.exec('RESET ROLE');
  }
}
const one = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, unknown>>(sql, params)).rows[0];
const count = (table: string) => one(`SELECT count(*)::int AS n FROM ${table}`).then(r => r?.['n']);

// A new database per test; closing it afterwards frees its memory for the rest of the suite.
beforeEach(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(`
    INSERT INTO auth.users VALUES ('${ADMIN}'),('${OWNER}'),('${MEMBER}'),('${OTHER}'),('${ADMIN_OWNER}'),('${PLAIN}');
    INSERT INTO public.profiles (id) VALUES ('${ADMIN}'),('${OWNER}'),('${MEMBER}'),('${OTHER}'),('${ADMIN_OWNER}'),('${PLAIN}');
    INSERT INTO public.companies (id, name, inbound_address, created_by) VALUES
      ('${C1}','Bygg AB','bygg@in.estim.se','${ADMIN}'),('${C2}','Rör AB','ror@in.estim.se','${ADMIN}'),('${C3}','Ägare AB','agare@in.estim.se','${ADMIN}');
    INSERT INTO public.company_members (company_id, user_id, role) VALUES
      ('${C1}','${OWNER}','ägare'),('${C1}','${MEMBER}','användare'),('${C2}','${OTHER}','ägare'),('${C3}','${ADMIN_OWNER}','ägare');
    INSERT INTO public.platform_admins VALUES ('${ADMIN}'),('${ADMIN_OWNER}');
  `);
  await db.exec(proposal);
});
afterEach(() => db?.close());

describe('test_companies', () => {
  it('can be applied again', async () => {
    await db.exec(proposal);
    await db.query(`INSERT INTO public.test_companies (company_id, created_by) VALUES ('${C1}','${ADMIN}')`);
    await db.exec(proposal);
    expect(await count('public.test_companies')).toBe(1);
    expect(await as(OWNER, 'SELECT company_id FROM public.test_companies')).toEqual([{ company_id: C1 }]);
  });

  it('lets a member read only the row of their own company', async () => {
    await db.query(`INSERT INTO public.test_companies (company_id, created_by) VALUES ('${C1}','${ADMIN}'),('${C2}','${ADMIN}')`);
    expect(await as(OWNER, 'SELECT company_id, created_by FROM public.test_companies')).toEqual([{ company_id: C1, created_by: ADMIN }]);
    expect(await as(MEMBER, 'SELECT company_id FROM public.test_companies')).toEqual([{ company_id: C1 }]);
    expect(await as(OTHER, 'SELECT company_id FROM public.test_companies')).toEqual([{ company_id: C2 }]);
    expect(await as(ADMIN_OWNER, 'SELECT company_id FROM public.test_companies')).toEqual([]);
    expect(await as(PLAIN, 'SELECT company_id FROM public.test_companies')).toEqual([]);
    expect(await as(null, 'SELECT company_id FROM public.test_companies')).toEqual([]);
  });

  it('no longer answers for a deactivated company', async () => {
    await db.query(`INSERT INTO public.test_companies (company_id, created_by) VALUES ('${C1}','${ADMIN}')`);
    await db.query(`UPDATE public.companies SET active = false WHERE id = '${C1}'`);
    expect(await as(OWNER, 'SELECT company_id FROM public.test_companies')).toEqual([]);
    expect(await as(OWNER, 'SELECT public.my_company() AS cid')).toEqual([{ cid: null }]);
  });

  it('gives anon no read and signed-in users no write', async () => {
    await db.query(`INSERT INTO public.test_companies (company_id, created_by) VALUES ('${C1}','${ADMIN}')`);
    await expect(db.exec(`SET ROLE anon; SELECT * FROM public.test_companies`)).rejects.toThrow(/permission denied/);
    await expect(as(OWNER, `INSERT INTO public.test_companies (company_id, created_by) VALUES ('${C2}','${OWNER}')`)).rejects.toThrow(/permission denied/);
    await expect(as(OWNER, `UPDATE public.test_companies SET created_by = '${OWNER}'`)).rejects.toThrow(/permission denied/);
    await expect(as(OWNER, 'DELETE FROM public.test_companies')).rejects.toThrow(/permission denied/);
  });

  it('lets the service role read every row and write', async () => {
    await db.query(`INSERT INTO public.test_companies (company_id, created_by) VALUES ('${C1}','${ADMIN}'),('${C2}','${ADMIN}')`);
    await db.exec('SET ROLE service_role');
    try {
      expect(await count('public.test_companies')).toBe(2);
      await db.query(`DELETE FROM public.test_companies WHERE company_id = '${C2}'`);
      expect(await count('public.test_companies')).toBe(1);
    } finally {
      await db.exec('RESET ROLE');
    }
    expect(await as(OWNER, 'SELECT company_id FROM public.test_companies')).toEqual([{ company_id: C1 }]);
  });
});

describe('estim_create_test_company', () => {
  const create = (actor = ADMIN, name = '  Testföretag AB  ') => one('SELECT public.estim_create_test_company($1, $2) AS id', [actor, name]);

  it('cannot be run by anon or authenticated', async () => {
    await expect(db.exec(`SET ROLE anon; SELECT public.estim_create_test_company('${ADMIN}','A')`)).rejects.toThrow(/permission denied/);
    await expect(as(ADMIN, `SELECT public.estim_create_test_company('${ADMIN}','A')`)).rejects.toThrow(/permission denied/);
  });

  it('refuses someone who is not a platform admin and creates nothing', async () => {
    for (const actor of [OWNER, PLAIN]) await expect(create(actor)).rejects.toThrow('Not allowed');
    expect(await count('public.companies')).toBe(3);
    expect(await count('public.company_members')).toBe(4);
    expect(await count('public.test_companies')).toBe(0);
    expect(await count('public.audit_log')).toBe(0);
  });

  it('refuses a platform admin who already has a company and changes nothing', async () => {
    await expect(create(ADMIN_OWNER)).rejects.toThrow('Already a member');
    expect((await one(`SELECT company_id, role FROM public.company_members WHERE user_id = '${ADMIN_OWNER}'`))).toEqual({ company_id: C3, role: 'ägare' });
    expect(await count('public.companies')).toBe(3);
    expect(await count('public.test_companies')).toBe(0);
    expect(await count('public.audit_log')).toBe(0);
  });

  it('refuses a blank name', async () => {
    for (const name of ['', '   ']) await expect(create(ADMIN, name)).rejects.toThrow('Invalid name');
    expect(await count('public.companies')).toBe(3);
  });

  it('creates the company, its mark and the admin as owner together', async () => {
    const id = (await create())?.['id'] as string;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await count('public.companies')).toBe(4);
    expect(await one('SELECT id, name, inbound_address, created_by, active, settings FROM public.companies WHERE id = $1', [id])).toEqual({
      id, name: 'Testföretag AB', inbound_address: `${id}@in.estim.se`, created_by: ADMIN, active: true, settings: [true, true, false, true, true, true, true],
    });
    expect((await db.query('SELECT company_id, created_by FROM public.test_companies')).rows).toEqual([{ company_id: id, created_by: ADMIN }]);
    expect((await db.query('SELECT company_id, user_id, role FROM public.company_members WHERE company_id = $1', [id])).rows)
      .toEqual([{ company_id: id, user_id: ADMIN, role: 'ägare' }]);
    expect(await one(`SELECT company_id FROM public.profiles WHERE id = '${ADMIN}'`)).toEqual({ company_id: id });
    // Both events come from one statement and share created_at, so they are compared in name order.
    expect((await db.query('SELECT company_id, event FROM public.audit_log ORDER BY event')).rows)
      .toEqual([{ company_id: id, event: 'Företag skapat' }, { company_id: id, event: 'Testföretag skapat' }]);
  });

  it('makes the new company the admin own active, marked company', async () => {
    const id = (await create())?.['id'] as string;
    expect(await as(ADMIN, 'SELECT public.my_company() AS cid')).toEqual([{ cid: id }]);
    expect(await as(ADMIN, 'SELECT company_id FROM public.test_companies')).toEqual([{ company_id: id }]);
  });

  it('refuses a second company for the same admin', async () => {
    await create();
    await expect(create()).rejects.toThrow('Already a member');
    expect(await count('public.companies')).toBe(4);
    expect(await count('public.test_companies')).toBe(1);
  });
});

describe('feature_tests (the ticks on the admin page: test companies and pilot companies)', () => {
  const set = (actor: string, target: string | null, feature: string | null, enabled: boolean | null) =>
    one('SELECT public.estim_set_feature_test($1, $2, $3, $4) AS changed', [actor, target, feature, enabled]).then(r => r?.['changed']);
  const mark = (cid: string) => db.query(`INSERT INTO public.test_companies (company_id, created_by) VALUES ('${cid}','${ADMIN}')`);
  const ticks = async () => (await db.query<{ company_id: string; flag: string }>('SELECT company_id, flag FROM public.feature_tests ORDER BY flag, company_id')).rows;
  const events = async () => (await db.query<{ company_id: string; flag: string; enabled: boolean; actor: string }>('SELECT company_id, flag, enabled, actor FROM public.feature_test_events ORDER BY id')).rows;

  it('turns a name on and off for one company at a time, for a platform admin, and records each change', async () => {
    await mark(C3);
    expect(await set(ADMIN_OWNER, C3, 'NY_GREJ', true)).toBe(true);
    expect(await set(ADMIN, C1, 'NY_GREJ', true)).toBe(true);
    expect(await set(ADMIN, C1, 'NY_GREJ', true)).toBe(false);
    expect((await ticks()).map(t => t.company_id).sort()).toEqual([C1, C3].sort());
    expect(await set(ADMIN, C1, 'NY_GREJ', false)).toBe(true);
    expect(await set(ADMIN, C1, 'NY_GREJ', false)).toBe(false);
    expect(await ticks()).toEqual([{ company_id: C3, flag: 'NY_GREJ' }]);
    expect(await events()).toEqual([
      { company_id: C3, flag: 'NY_GREJ', enabled: true, actor: ADMIN_OWNER },
      { company_id: C1, flag: 'NY_GREJ', enabled: true, actor: ADMIN },
      { company_id: C1, flag: 'NY_GREJ', enabled: false, actor: ADMIN },
    ]);
  });

  it('turns on only for an active company, and off for any company', async () => {
    await expect(set(ADMIN, '00000000-0000-4000-8000-0000000000ff', 'NY_GREJ', true)).rejects.toThrow('No company');
    await set(ADMIN, C2, 'NY_GREJ', true);
    await db.query(`UPDATE public.companies SET active = false WHERE id = '${C2}'`);
    await expect(set(ADMIN, C2, 'ANNAN', true)).rejects.toThrow('No company');
    expect(await set(ADMIN, C2, 'NY_GREJ', false)).toBe(true);
    expect(await count('public.feature_tests')).toBe(0);
  });

  it('refuses someone who is not a platform admin, names that are not flag names and a missing company', async () => {
    for (const actor of [OWNER, MEMBER, PLAIN]) await expect(set(actor, C1, 'NY_GREJ', true)).rejects.toThrow('Not allowed');
    for (const name of ['', 'ny_grej', '1X', 'X-Y', `X${'A'.repeat(64)}`, null]) await expect(set(ADMIN, C1, name, true)).rejects.toThrow('Invalid feature');
    await expect(set(ADMIN, C1, 'NY_GREJ', null)).rejects.toThrow('Invalid feature');
    await expect(set(ADMIN, null, 'NY_GREJ', true)).rejects.toThrow('Invalid feature');
    expect(await count('public.feature_tests')).toBe(0);
    expect(await count('public.feature_test_events')).toBe(0);
  });

  it('is read only by members of that active company, and the history by nobody but the service role', async () => {
    await set(ADMIN, C1, 'NY_GREJ', true);
    await set(ADMIN, C1, 'ANNAN', true);
    for (const uid of [OWNER, MEMBER]) expect(await as(uid, 'SELECT flag FROM public.feature_tests ORDER BY flag')).toEqual([{ flag: 'ANNAN' }, { flag: 'NY_GREJ' }]);
    for (const uid of [OTHER, ADMIN_OWNER, ADMIN, PLAIN, null]) expect(await as(uid, 'SELECT flag FROM public.feature_tests')).toEqual([]);
    // The pilot company learns nothing else: no history, and nothing in its own audit log.
    for (const uid of [OWNER, ADMIN]) await expect(as(uid, 'SELECT * FROM public.feature_test_events')).rejects.toThrow(/permission denied/);
    expect(await count('public.audit_log')).toBe(0);
    await db.exec('SET ROLE service_role');
    try { expect(await count('public.feature_test_events')).toBe(2); } finally { await db.exec('RESET ROLE'); }
    await db.query(`UPDATE public.companies SET active = false WHERE id = '${C1}'`);
    expect(await as(OWNER, 'SELECT flag FROM public.feature_tests')).toEqual([]);
  });

  it('cannot be written by anon or signed-in users, or run by them', async () => {
    await expect(db.exec(`SET ROLE anon; SELECT * FROM public.feature_tests`)).rejects.toThrow(/permission denied/);
    await db.exec('RESET ROLE');
    await expect(as(ADMIN, `INSERT INTO public.feature_tests (company_id, flag, enabled_by) VALUES ('${C1}','NY_GREJ','${ADMIN}')`)).rejects.toThrow(/permission denied/);
    await expect(as(ADMIN, `INSERT INTO public.feature_test_events (company_id, flag, enabled, actor) VALUES ('${C1}','NY_GREJ',true,'${ADMIN}')`)).rejects.toThrow(/permission denied/);
    await expect(as(ADMIN, `SELECT public.estim_set_feature_test('${ADMIN}','${C1}','NY_GREJ',true)`)).rejects.toThrow(/permission denied/);
    await set(ADMIN, C1, 'NY_GREJ', true);
    await expect(as(OWNER, 'DELETE FROM public.feature_tests')).rejects.toThrow(/permission denied/);
    await expect(as(OWNER, `UPDATE public.feature_tests SET enabled_by = '${OWNER}'`)).rejects.toThrow(/permission denied/);
  });

  it('removes a test company\'s ticks with its mark, and leaves pilot companies alone', async () => {
    await mark(C3);
    await set(ADMIN_OWNER, C3, 'NY_GREJ', true);
    await set(ADMIN, C1, 'NY_GREJ', true);
    await db.query(`DELETE FROM public.test_companies WHERE company_id = '${C3}'`);
    expect(await ticks()).toEqual([{ company_id: C1, flag: 'NY_GREJ' }]);
  });

  it('goes with the company, history included', async () => {
    await set(ADMIN, C1, 'NY_GREJ', true);
    await db.query(`DELETE FROM public.company_members WHERE company_id = '${C1}'`);
    await db.query(`UPDATE public.profiles SET company_id = NULL WHERE company_id = '${C1}'`);
    await db.query(`DELETE FROM public.companies WHERE id = '${C1}'`);
    expect(await count('public.feature_tests')).toBe(0);
    expect(await count('public.feature_test_events')).toBe(0);
  });
});

describe('the mark follows its company', () => {
  it('is removed with the company', async () => {
    await db.query(`INSERT INTO public.test_companies (company_id, created_by) VALUES ('${C1}','${ADMIN}')`);
    // estim_admin_delete_company clears the tables with a company_id first; here: members and profiles.
    await db.query(`DELETE FROM public.company_members WHERE company_id = '${C1}'`);
    await db.query(`UPDATE public.profiles SET company_id = NULL WHERE company_id = '${C1}'`);
    await db.query(`DELETE FROM public.companies WHERE id = '${C1}'`);
    expect(await count('public.test_companies')).toBe(0);
  });

  it('survives the rollback as an ordinary company, and the SQL can be applied again', async () => {
    const id = (await one(`SELECT public.estim_create_test_company('${ADMIN}','Testföretag AB') AS id`))?.['id'] as string;
    await one(`SELECT public.estim_set_feature_test('${ADMIN}','${id}','NY_GREJ',true)`);
    await one(`SELECT public.estim_set_feature_test('${ADMIN}','${C1}','PILOT',true)`);
    await db.exec(rollback);
    await db.exec(rollback);
    expect(await one(`SELECT to_regclass('public.test_companies') AS table, to_regprocedure('public.estim_create_test_company(uuid,text)') AS fn,
      to_regclass('public.feature_tests') AS ticks, to_regprocedure('public.estim_set_feature_test(uuid,uuid,text,boolean)') AS tick,
      to_regclass('public.feature_test_events') AS events, to_regprocedure('public.estim_test_company_unmarked()') AS unmarked`))
      .toEqual({ table: null, fn: null, ticks: null, tick: null, events: null, unmarked: null });
    expect(await one('SELECT count(*)::int AS n FROM public.companies')).toEqual({ n: 4 });
    expect(await one(`SELECT company_id, role FROM public.company_members WHERE user_id = '${ADMIN}'`)).toEqual({ company_id: id, role: 'ägare' });
    expect(await count('public.audit_log')).toBe(2);
    await db.exec(proposal);
    expect(await count('public.test_companies')).toBe(0);
    expect(await count('public.feature_tests')).toBe(0);
  });
});
