// Real PostgreSQL (PGlite) checks of docs/access/support-admin-changes.sql (Admin Support Mode, phase 3): only the
// service role may call the functions, a write needs a platform admin with an open, recent support session on an
// active company, every change is checked against the value the admin saw, the settings switches and automatic replies cannot change, other
// companies' rows are never reached, every change is recorded without values, the record is internal and
// append-only, the file runs twice and the rollback removes every object.
// Synthetic data only. Kept outside default discovery until the SQL is applied (opt-in suite
// `bun run test:channel-proposals`, which runs proposed SQL tests in CI); it then moves to src/test.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../..');
const file = (path: string) => readFileSync(resolve(root, path), 'utf8').replace(/\r\n/g, '\n');
const access = file('docs/access/support-access-events.sql');
const proposal = file('docs/access/support-admin-changes.sql');
const rollback = file('docs/access/support-admin-changes-rollback.sql');

const SCHEMA = `
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
CREATE TABLE public.companies (
  id uuid PRIMARY KEY, name text NOT NULL, signature text NOT NULL DEFAULT '', reply_to_email text,
  hourly_rate_ex_vat numeric NOT NULL DEFAULT 650 CHECK (hourly_rate_ex_vat >= 0),
  travel_fee numeric NOT NULL DEFAULT 450 CHECK (travel_fee >= 0),
  settings jsonb NOT NULL DEFAULT '[true,true,false,true,true,true,true,false]',
  whatsapp_auto_reply boolean NOT NULL DEFAULT false, active boolean NOT NULL DEFAULT true
);
CREATE TABLE public.platform_admins (user_id uuid PRIMARY KEY);
CREATE TABLE public.moments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id), name text NOT NULL,
  unit text NOT NULL, hours_per_unit numeric NOT NULL CHECK (hours_per_unit >= 0),
  material_per_unit_ex_vat numeric NOT NULL CHECK (material_per_unit_ex_vat >= 0), role text NOT NULL DEFAULT 'elektriker',
  rot_eligible boolean NOT NULL DEFAULT true, active boolean NOT NULL DEFAULT true, source jsonb NOT NULL DEFAULT '[]'
);
CREATE TABLE public.company_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  doc_type text NOT NULL CHECK (doc_type IN ('forsakring','fskatt','certifikat','ovrigt')),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500), file_path text NOT NULL,
  file_name text NOT NULL DEFAULT '', uploaded_at timestamptz NOT NULL DEFAULT now(),
  CHECK (split_part(file_path,'/',1) = company_id::text)
);
-- audit_log and its display-name trigger as in the committed migrations (20261118181047, 20261119073634).
CREATE TABLE public.profiles (id uuid PRIMARY KEY, display_name text NOT NULL DEFAULT '');
CREATE TABLE public.audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, user_id uuid, event text NOT NULL,
  before jsonb, after jsonb, actor_name text NOT NULL DEFAULT '', approved_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION public.estim_audit_name() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$ BEGIN SELECT display_name INTO NEW.actor_name FROM public.profiles WHERE id=NEW.user_id; NEW.actor_name=coalesce(NEW.actor_name,''); NEW.approved_name=CASE WHEN NEW.event='Svar godkänt' THEN NEW.actor_name ELSE '' END; RETURN NEW; END $$;
CREATE TRIGGER estim_audit_display_name BEFORE INSERT ON public.audit_log FOR EACH ROW EXECUTE FUNCTION public.estim_audit_name();
GRANT SELECT ON public.audit_log TO authenticated; GRANT ALL ON public.audit_log TO service_role;
GRANT SELECT, UPDATE ON public.companies TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.moments, public.company_documents TO authenticated;
GRANT ALL ON public.companies, public.moments, public.company_documents TO service_role;
`;

const C1 = '00000000-0000-4000-8000-0000000000c1', C2 = '00000000-0000-4000-8000-0000000000c2', C3 = '00000000-0000-4000-8000-0000000000c3';
const ADMIN = '00000000-0000-4000-8000-000000000001', OTHER = '00000000-0000-4000-8000-000000000002';
const M2 = '00000000-0000-4000-8000-0000000000d2';
const UPLOAD = '01937a4e-0000-7000-8000-000000000001';
const PATH = `${C1}/support/${UPLOAD}-forsakring.pdf`;
type Role = 'anon' | 'authenticated' | 'service_role';

let db: PGlite;
async function as(role: Role, sql: string, params: unknown[] = []) {
  await db.exec(`RESET ROLE; SET ROLE ${role};`);
  try { return (await db.query<Record<string, unknown>>(sql, params)).rows; }
  finally { await db.exec('RESET ROLE'); }
}
const svc = (sql: string, params: unknown[] = []) => as('service_role', sql, params);
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0]!;
const session = (action = 'open', company = C1, actor = ADMIN, at = 'now()') =>
  db.exec(`INSERT INTO public.support_access_events(company_id, actor, action, created_at) VALUES ('${company}', '${actor}', '${action}', ${at})`);
const saveCompany = (changes: unknown, actor = ADMIN, company = C1, role: Role = 'service_role') =>
  as(role, 'SELECT public.estim_support_save_company($1, $2, $3::jsonb)', [actor, company, JSON.stringify(changes)]);
const saveMoment = (id: string | null, changes: unknown, company = C1) =>
  svc('SELECT public.estim_support_save_moment($1, $2, $3, $4::jsonb) AS id', [ADMIN, company, id, JSON.stringify(changes)]);
const events = () => db.query<{ company_id: string; actor: string; operation: string; target_id: string | null; fields: string[] }>(
  'SELECT company_id, actor, operation, target_id, fields FROM public.support_change_events ORDER BY id').then(r => r.rows);
const SETTINGS = [true, true, false, true, true, true, true, false];

beforeEach(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(`
    INSERT INTO public.companies(id, name, signature) VALUES ('${C1}', 'Ett AB', 'Hälsningar'), ('${C2}', 'Två AB', '');
    INSERT INTO public.companies(id, name, active) VALUES ('${C3}', 'Vilande AB', false);
    INSERT INTO public.platform_admins(user_id) VALUES ('${ADMIN}');
    INSERT INTO public.profiles(id, display_name) VALUES ('${ADMIN}', 'Sara Support');
    INSERT INTO public.moments(id, company_id, name, unit, hours_per_unit, material_per_unit_ex_vat)
      VALUES ('${M2}', '${C2}', 'Annat företags moment', 'st', 1, 100);
  `);
  await db.exec(access);
  await db.exec(proposal);
});
afterEach(async () => { await db.close(); });

describe('who may call', () => {
  it('refuses signed-in users and anon outright', async () => {
    await session();
    for (const role of ['authenticated', 'anon'] as const) {
      await expect(saveCompany({ name: { from: 'Ett AB', to: 'X' } }, ADMIN, C1, role)).rejects.toThrow(/permission denied/);
      await expect(as(role, 'SELECT * FROM public.support_change_events')).rejects.toThrow(/permission denied/);
      await expect(as(role, `SELECT public._estim_support_session('${ADMIN}', '${C1}')`)).rejects.toThrow(/permission denied/);
    }
    expect((await one<{ name: string }>(`SELECT name FROM public.companies WHERE id = '${C1}'`)).name).toBe('Ett AB');
  });

  it('refuses an actor who is not a platform admin', async () => {
    await session('open', C1, ADMIN);
    await expect(saveCompany({ name: { from: 'Ett AB', to: 'X' } }, OTHER)).rejects.toThrow(/support_admin:not_admin/);
  });

  it('needs an open, recent support session for that company and refuses after exit', async () => {
    await expect(saveCompany({ name: { from: 'Ett AB', to: 'X' } })).rejects.toThrow(/support_admin:no_session/);
    await session('open', C2);
    await expect(saveCompany({ name: { from: 'Ett AB', to: 'X' } })).rejects.toThrow(/support_admin:no_session/);
    await session('open', C1, ADMIN, "now() - interval '25 minutes'");
    await expect(saveCompany({ name: { from: 'Ett AB', to: 'X' } })).rejects.toThrow(/support_admin:no_session/);
    await session('refresh', C1, ADMIN, "now() - interval '5 minutes'");
    await saveCompany({ name: { from: 'Ett AB', to: 'Ett Nytt AB' } });
    await session('exit', C1, ADMIN, "now() - interval '1 minute'");
    await expect(saveCompany({ name: { from: 'Ett Nytt AB', to: 'Y' } })).rejects.toThrow(/support_admin:no_session/);
  });

  it('refuses a deactivated company', async () => {
    await db.exec(`UPDATE public.companies SET active = true WHERE id = '${C3}'`);
    await session('open', C3);
    await db.exec(`UPDATE public.companies SET active = false WHERE id = '${C3}'`);
    await expect(saveCompany({ name: { from: 'Vilande AB', to: 'X' } }, ADMIN, C3)).rejects.toThrow(/support_admin:inactive/);
  });
});

describe('estim_support_save_company', () => {
  beforeEach(async () => { await session(); });

  it('changes ordinary details and records which fields, without values', async () => {
    await saveCompany({
      name: { from: 'Ett AB', to: '  Ett Bygg AB ' },
      signature: { from: 'Hälsningar', to: 'Vänliga hälsningar' },
      reply_to_email: { from: null, to: 'offert@ett.test' },
      hourly_rate_ex_vat: { from: 650, to: 700.5 },
      travel_fee: { from: 450, to: 0 },
    });
    expect(await one(`SELECT name, signature, reply_to_email, hourly_rate_ex_vat::float AS rate, travel_fee::float AS fee FROM public.companies WHERE id = '${C1}'`))
      .toEqual({ name: 'Ett Bygg AB', signature: 'Vänliga hälsningar', reply_to_email: 'offert@ett.test', rate: 700.5, fee: 0 });
    const [event] = await events();
    expect(event).toMatchObject({ company_id: C1, actor: ADMIN, operation: 'company', target_id: null });
    expect([...event!.fields].sort()).toEqual(['hourly_rate_ex_vat', 'name', 'reply_to_email', 'signature', 'travel_fee']);
    expect(JSON.stringify(await events())).not.toContain('Ett Bygg AB');
    // The customer's "Händelser" shows the change under the admin's real name, with field names and no values.
    const audit = (await db.query<{ company_id: string; user_id: string; actor_name: string; event: string; before: unknown; after: { support: boolean; operation: string; fields: string[] } }>(
      'SELECT company_id, user_id, actor_name, event, before, after FROM public.audit_log')).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ company_id: C1, user_id: ADMIN, actor_name: 'Sara Support', event: 'Supportläge: företagsuppgifter ändrade', before: null });
    expect(audit[0]!.after.support).toBe(true);
    expect([...audit[0]!.after.fields].sort()).toEqual(['hourly_rate_ex_vat', 'name', 'reply_to_email', 'signature', 'travel_fee']);
    expect(JSON.stringify(audit)).not.toMatch(/Ett Bygg AB|offert@ett\.test|700/);
    // The other company is untouched.
    expect((await one<{ name: string }>(`SELECT name FROM public.companies WHERE id = '${C2}'`)).name).toBe('Två AB');
  });

  it('refuses a stale edit (the customer changed it since the admin loaded it)', async () => {
    await db.exec(`UPDATE public.companies SET hourly_rate_ex_vat = 720 WHERE id = '${C1}'`);
    await expect(saveCompany({ hourly_rate_ex_vat: { from: 650, to: 700 } })).rejects.toThrow(/support_admin:stale/);
    expect(await events()).toEqual([]);
  });

  it('keeps the owner-only switches and the older WhatsApp automatic reply out of reach', async () => {
    const toggled = [...SETTINGS]; toggled[3] = false;
    await expect(saveCompany({ settings: { from: SETTINGS, to: toggled } })).rejects.toThrow(/support_admin:invalid/);
    const ordinary = [...SETTINGS]; ordinary[0] = false;
    await expect(saveCompany({ settings: { from: SETTINGS, to: ordinary } })).rejects.toThrow(/support_admin:invalid/);
    await expect(saveCompany({ whatsapp_auto_reply: { from: false, to: true } })).rejects.toThrow(/support_admin:invalid/);
    expect(await one(`SELECT settings, whatsapp_auto_reply AS w FROM public.companies WHERE id = '${C1}'`)).toEqual({ settings: SETTINGS, w: false });
    expect(await events()).toEqual([]);
  });

  it('refuses bad values and unknown fields', async () => {
    for (const changes of [
      {},
      { name: { from: 'Ett AB', to: '' } },
      { name: { to: 'Utan from' } },
      { hourly_rate_ex_vat: { from: 650, to: -1 } },
      { hourly_rate_ex_vat: { from: 650, to: '700' } },
      { travel_fee: { from: 450, to: 1e9 } },
      { reply_to_email: { from: null, to: 'inte-en-adress' } },
      { inbound_address: { from: 'x', to: 'y' } },
      { active: { from: true, to: false } },
    ]) {
      await expect(saveCompany(changes), JSON.stringify(changes)).rejects.toThrow(/support_admin:(invalid|stale)/);
    }
    expect(await events()).toEqual([]);
  });
});

describe('estim_support_save_moment', () => {
  beforeEach(async () => { await session(); });

  it('adds an item to the target company and changes it with a stale check', async () => {
    const [{ id }] = await saveMoment(null, { name: { to: 'Byta uttag' }, unit: { to: 'st' }, hours_per_unit: { to: 0.5 }, material_per_unit_ex_vat: { to: 120 } }) as [{ id: string }];
    expect(await one(`SELECT company_id, name, role, rot_eligible, active FROM public.moments WHERE id = '${id}'`))
      .toEqual({ company_id: C1, name: 'Byta uttag', role: 'elektriker', rot_eligible: true, active: true });
    await saveMoment(id, { material_per_unit_ex_vat: { from: 120, to: 150 }, active: { from: true, to: false } });
    expect(await one(`SELECT material_per_unit_ex_vat::float AS m, active FROM public.moments WHERE id = '${id}'`)).toEqual({ m: 150, active: false });
    await expect(saveMoment(id, { material_per_unit_ex_vat: { from: 120, to: 200 } })).rejects.toThrow(/support_admin:stale/);
    expect((await events()).map(e => [e.operation, e.target_id])).toEqual([['moment_add', id], ['moment_update', id]]);
  });

  it('never reaches another company\'s item', async () => {
    await expect(saveMoment(M2, { name: { from: 'Annat företags moment', to: 'Kapat' } })).rejects.toThrow(/support_admin:not_found/);
    expect((await one<{ name: string }>(`SELECT name FROM public.moments WHERE id = '${M2}'`)).name).toBe('Annat företags moment');
  });

  it('refuses incomplete or bad items and unknown fields', async () => {
    await expect(saveMoment(null, { name: { to: 'Bara namn' } })).rejects.toThrow(/support_admin:invalid/);
    await expect(saveMoment(null, { name: { to: 'X' }, unit: { to: 'st' }, hours_per_unit: { to: -1 }, material_per_unit_ex_vat: { to: 0 } })).rejects.toThrow(/support_admin:invalid/);
    await expect(saveMoment(null, { name: { to: 'X' }, unit: { to: 'st' }, hours_per_unit: { to: 1 }, material_per_unit_ex_vat: { to: 0 }, company_id: { to: C2 } })).rejects.toThrow(/support_admin:invalid/);
    expect(await events()).toEqual([]);
  });
});

describe('documents', () => {
  beforeEach(async () => { await session(); });
  const add = (path = PATH, company = C1, type = 'forsakring') =>
    svc('SELECT public.estim_support_add_document($1, $2, $3, $4, $5, $6, $7) AS id', [ADMIN, company, ' Försäkringsbrev ', type, 'Gäller 2027', path, 'försäkring.pdf']);

  it('registers and changes a document of the target company only, and offers no removal', async () => {
    const [{ id }] = await add() as [{ id: string }];
    expect(await one(`SELECT company_id, name, doc_type, file_path FROM public.company_documents WHERE id = '${id}'`))
      .toEqual({ company_id: C1, name: 'Försäkringsbrev', doc_type: 'forsakring', file_path: PATH });
    await svc('SELECT public.estim_support_update_document($1, $2, $3, $4::jsonb)', [ADMIN, C1, id, JSON.stringify({ doc_type: { from: 'forsakring', to: 'certifikat' } })]);
    await expect(svc('SELECT public.estim_support_update_document($1, $2, $3, $4::jsonb)', [ADMIN, C1, id, JSON.stringify({ doc_type: { from: 'forsakring', to: 'ovrigt' } })])).rejects.toThrow(/support_admin:stale/);
    await expect(svc('SELECT public.estim_support_update_document($1, $2, $3, $4::jsonb)', [ADMIN, C1, id, JSON.stringify({ file_path: { from: PATH, to: `${C2}/x` } })])).rejects.toThrow(/support_admin:invalid/);
    // Deleting stays with the company's owner: there is no support function for it.
    expect((await one<{ n: number }>("SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'estim_support_remove_document'")).n).toBe(0);
    expect((await events()).map(e => e.operation)).toEqual(['document_add', 'document_update']);
    expect((await db.query<{ event: string }>('SELECT event FROM public.audit_log ORDER BY created_at, event')).rows.map(r => r.event).sort())
      .toEqual(['Supportläge: dokument tillagt', 'Supportläge: dokument ändrat']);
  });

  it('accepts only a support upload path inside the company folder, once', async () => {
    await expect(add(`${C2}/support/${UPLOAD}-x.pdf`)).rejects.toThrow(/support_admin:invalid/);
    await expect(add(`${C1}/${UPLOAD}-x.pdf`)).rejects.toThrow(/support_admin:invalid/);
    await expect(add(`${C1}/support/../${UPLOAD}-x.pdf`)).rejects.toThrow(/support_admin:invalid/);
    await expect(add(PATH, C1, 'hemligt')).rejects.toThrow(/support_admin:invalid/);
    await add();
    await expect(add()).rejects.toThrow(/support_admin:invalid/);
  });

});

describe('support_change_events', () => {
  it('is append-only for the service role and survives only as long as the company', async () => {
    await session();
    await saveCompany({ signature: { from: 'Hälsningar', to: 'Hej' } });
    await expect(svc('UPDATE public.support_change_events SET operation = \'x\'')).rejects.toThrow(/permission denied/);
    await expect(svc('DELETE FROM public.support_change_events')).rejects.toThrow(/permission denied/);
    await expect(svc(`INSERT INTO public.support_change_events(company_id, actor, operation) VALUES ('${C1}', '${ADMIN}', 'company')`)).rejects.toThrow(/permission denied/);
    expect(await events()).toHaveLength(1);
    await db.exec(`DELETE FROM public.support_access_events; DELETE FROM public.company_documents; DELETE FROM public.moments WHERE company_id = '${C1}'; DELETE FROM public.companies WHERE id = '${C1}'`);
    expect(await events()).toEqual([]);
  });
});

describe('the file', () => {
  it('runs twice and the rollback removes every object', async () => {
    await db.exec(proposal);
    await db.exec(rollback);
    const left = await db.query<{ n: number }>(`
      SELECT (SELECT count(*) FROM pg_proc WHERE proname LIKE '%estim_support_%' AND proname <> 'estim_support_access_actor')::int
           + (SELECT count(*) FROM pg_class WHERE relname = 'support_change_events')::int AS n`);
    expect(left.rows[0]!.n).toBe(0);
    await db.exec(rollback);
    await db.exec(proposal);
  });
});
