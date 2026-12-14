// Real PostgreSQL (PGlite) checks of docs/channels/quote-keep-settings.sql: estim_job_quote keeps owners, add_on and
// prisform with keep_settings, takes them from the payload otherwise, marks the audit entry with `by`, and without any
// of the new fields behaves exactly as today (the WhatsApp job path). Synthetic data only.
// Kept outside default discovery until the SQL is applied; it then moves to src/test and runs with `bun run test`.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../..');
const file = (path: string) => readFileSync(resolve(root, path), 'utf8');
const sql = file('docs/channels/quote-keep-settings.sql');
const undo = file('docs/channels/quote-keep-settings-rollback.sql');
const migration = file('supabase/migrations/20261119102557_fa34cfea-8f53-4a4a-9ad3-0849b60c566e.sql');
/** Today's function, exactly as the migration defines it (with its CRLF line endings, as in production). */
const today = migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION public.estim_job_quote'), migration.indexOf('TO service_role;', migration.indexOf('CREATE OR REPLACE FUNCTION public.estim_job_quote')) + 'TO service_role;'.length);
const sums = [...sql.matchAll(/^-- {3}estim_job_quote \([^)]*\)\s+([0-9a-f]{32})$/gm)].map(m => m[1]!);

const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE TABLE public.companies(id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true);
CREATE TABLE public.threads(id uuid PRIMARY KEY, company_id uuid NOT NULL);
CREATE TABLE public.quotes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, thread_id uuid NOT NULL, nr text NOT NULL,
  version int NOT NULL, owners int NOT NULL DEFAULT 1, add_on boolean NOT NULL DEFAULT false, prisform text NOT NULL DEFAULT 'ungefar', lines jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(thread_id, version));
CREATE TABLE public.audit_log(id bigserial PRIMARY KEY, company_id uuid NOT NULL, user_id uuid, event text NOT NULL, "after" jsonb);
`;
const C = '00000000-0000-4000-8000-0000000000c1', T = '00000000-0000-4000-8000-0000000000a1', T2 = '00000000-0000-4000-8000-0000000000a2';
const LINES = [{ t: 'Byte av vägguttag', typ: 'arbete', q: 4, u: 'st', p: 520 }];

let db: PGlite;
const call = async (payload: Record<string, unknown>, tid = T) =>
  (await db.query<{ v: number }>('SELECT public.estim_job_quote($1, $2, $3) AS v', [C, tid, JSON.stringify(payload)])).rows[0]!.v;
const latest = async (tid = T) => (await db.query<{ nr: string; version: number; owners: number; add_on: boolean; prisform: string }>(
  'SELECT nr, version, owners, add_on, prisform FROM public.quotes WHERE thread_id = $1 ORDER BY version DESC LIMIT 1', [tid])).rows[0];
const audits = async () => (await db.query<{ event: string; after: { by: string; version: number } }>('SELECT event, "after" FROM public.audit_log ORDER BY id')).rows;
const bodySum = async () => (await db.query<{ s: string }>("SELECT md5(replace(prosrc, chr(13), '')) AS s FROM pg_proc WHERE proname = 'estim_job_quote'")).rows[0]!.s;

beforeEach(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(today);
  await db.exec(`INSERT INTO public.companies VALUES ('${C}'); INSERT INTO public.threads VALUES ('${T}', '${C}'), ('${T2}', '${C}');`);
});
afterEach(() => db?.close());

describe('the checksums in the file header', () => {
  it('match today\'s function and the function this file creates', async () => {
    expect(createHash('md5').update(today.slice(today.indexOf('$$') + 2, today.lastIndexOf('$$')).replace(/\r/g, '')).digest('hex')).toBe(sums[0]);
    await db.exec(sql);
    expect(await bodySum()).toBe(sums[1]);
  });

  it('refuses to replace a function that differs, and runs again on its own version', async () => {
    await db.exec(`CREATE OR REPLACE FUNCTION public.estim_job_quote(cid uuid, tid uuid, payload jsonb) RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN 0; END $$;`);
    await expect(db.exec(sql)).rejects.toThrow(/differs from the expected version/);
    await db.exec('ROLLBACK');
    expect(await call({ lines: LINES })).toBe(0);
    await db.exec(today);
    await db.exec(sql);
    await expect(db.exec(sql)).resolves.toBeDefined();
  });
});

describe('estim_job_quote after the change', () => {
  beforeEach(async () => { await db.exec(sql); });

  it('behaves as today without the new fields: owners 1, no add-on, approximate, by ai, numbers from 1001', async () => {
    await db.query(`INSERT INTO public.quotes(company_id, thread_id, nr, version, owners, add_on, prisform) VALUES ('${C}', '${T}', '1001', 1, 2, true, 'fast')`);
    expect(await call({ lines: LINES })).toBe(2);
    expect(await latest()).toEqual({ nr: '1001', version: 2, owners: 1, add_on: false, prisform: 'ungefar' });
    expect(await call({ lines: LINES }, T2)).toBe(1);
    expect((await latest(T2))?.nr).toBe('1002');
    expect((await audits()).map(a => [a.event, a.after.by])).toEqual([['Offert ändrad', 'ai'], ['Offert skapad', 'ai']]);
  });

  it('keeps the previous version\'s owners, add-on and price form with keep_settings', async () => {
    await db.query(`INSERT INTO public.quotes(company_id, thread_id, nr, version, owners, add_on, prisform) VALUES ('${C}', '${T}', '1001', 1, 2, true, 'fast')`);
    await call({ lines: LINES, keep_settings: true });
    expect(await latest()).toMatchObject({ version: 2, owners: 2, add_on: true, prisform: 'fast' });
  });

  it('falls back to the payload or the defaults when there is no earlier version', async () => {
    await call({ lines: LINES, keep_settings: true });
    expect(await latest()).toMatchObject({ version: 1, owners: 1, add_on: false, prisform: 'ungefar' });
    await call({ lines: LINES, owners: 2, addOn: true, prisform: 'fast', by: 'kund' }, T2);
    expect(await latest(T2)).toMatchObject({ owners: 2, add_on: true, prisform: 'fast' });
    expect((await audits()).at(-1)?.after.by).toBe('kund');
  });

  it('refuses invalid settings and changes nothing', async () => {
    for (const bad of [{ owners: 3 }, { prisform: 'exakt' }, { by: 'admin' }]) await expect(call({ lines: LINES, ...bad })).rejects.toThrow('Invalid quote settings');
    expect(await latest()).toBeUndefined();
    expect(await audits()).toEqual([]);
  });

  it('keeps the grants: only the service role may run it', async () => {
    const granted = (await db.query<{ r: string; ok: boolean }>(`SELECT r, has_function_privilege(r, 'public.estim_job_quote(uuid,uuid,jsonb)', 'EXECUTE') AS ok FROM unnest(ARRAY['anon','authenticated','service_role']) r`)).rows;
    expect(Object.fromEntries(granted.map(g => [g.r, g.ok]))).toEqual({ anon: false, authenticated: false, service_role: true });
  });
});

describe('the rollback', () => {
  it('puts back exactly today\'s function, and can run twice', async () => {
    await db.exec(sql);
    await db.exec(undo);
    await db.exec(undo);
    expect(await bodySum()).toBe(sums[0]);
    await db.query(`INSERT INTO public.quotes(company_id, thread_id, nr, version, owners, add_on, prisform) VALUES ('${C}', '${T}', '1001', 1, 2, true, 'fast')`);
    await call({ lines: LINES, keep_settings: true });
    expect(await latest()).toMatchObject({ owners: 1, add_on: false, prisform: 'ungefar' });
  });
});
