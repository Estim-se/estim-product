// Real PostgreSQL (PGlite) checks of the applied onboarding migration on a minimal copy of the affected schema.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';

const migration = readFileSync(resolve(__dirname, '../../supabase/migrations/20261202094314_650a211f-0cdf-4f8f-afec-46c574ce8f1f.sql'), 'utf8');

const SCHEMA = `
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC;
CREATE TABLE public.companies (id uuid PRIMARY KEY, name text NOT NULL, signature text NOT NULL DEFAULT '', reply_to_email text,
  hourly_rate_ex_vat numeric NOT NULL DEFAULT 650, travel_fee numeric NOT NULL DEFAULT 450,
  settings jsonb NOT NULL DEFAULT '[true, true, false, true, true, true, true]', whatsapp_auto_reply boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.company_members (company_id uuid NOT NULL REFERENCES public.companies(id), user_id uuid NOT NULL UNIQUE, role text NOT NULL);
CREATE TABLE public.audit_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, user_id uuid, event text NOT NULL, "before" jsonb, "after" jsonb);
CREATE TABLE public.moments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, name text NOT NULL, unit text NOT NULL,
  hours_per_unit numeric NOT NULL, material_per_unit_ex_vat numeric NOT NULL, role text NOT NULL DEFAULT 'elektriker', rot_eligible boolean NOT NULL DEFAULT true);
CREATE TABLE public.tender_calculation_settings (company_id uuid PRIMARY KEY, hourly_rate numeric NOT NULL DEFAULT 0, material_markup numeric NOT NULL DEFAULT 0,
  list_discount numeric NOT NULL DEFAULT 0, establishment numeric NOT NULL DEFAULT 0, contingency numeric NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.company_documents (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, name text NOT NULL, doc_type text NOT NULL, file_path text NOT NULL, file_name text NOT NULL DEFAULT '');
CREATE TABLE public.company_branding (company_id uuid PRIMARY KEY, logo_path text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$ SELECT company_id FROM public.company_members WHERE user_id = auth.uid() $$;
GRANT EXECUTE ON FUNCTION public.my_company() TO authenticated;
`;

const C1 = '00000000-0000-4000-8000-0000000000c1', C2 = '00000000-0000-4000-8000-0000000000c2';
const OWNER = '00000000-0000-4000-8000-000000000001', MEMBER = '00000000-0000-4000-8000-000000000002', OTHER = '00000000-0000-4000-8000-000000000003';

let db: PGlite;
async function as<T>(uid: string, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.exec(`RESET ROLE; SELECT set_config('test.uid', '${uid}', false); SET ROLE authenticated;`);
  try { return (await db.query<T>(sql, params)).rows; } finally { await db.exec('RESET ROLE'); }
}

const DRAFT = {
  company: { signature: 'Hälsningar, Firma', reply_to_email: 'svar@firma.se' },
  prices: { hourly_rate_ex_vat: 720, travel_fee: 395 },
  moments: [{ name: 'Byta uttag', unit: 'st', hours_per_unit: 0.5, material_per_unit_ex_vat: 120 }],
  ai: { send_documents: false },
  tender: { hourly_rate: 610, material_markup: 12, list_discount: 30, establishment: 15000, contingency: 5 },
};

beforeEach(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(`
    INSERT INTO auth.users VALUES ('${OWNER}'),('${MEMBER}'),('${OTHER}');
    INSERT INTO public.companies (id, name) VALUES ('${C1}','Bygg AB'),('${C2}','Rör AB');
    INSERT INTO public.company_members VALUES ('${C1}','${OWNER}','ägare'),('${C1}','${MEMBER}','användare'),('${C2}','${OTHER}','ägare');
  `);
  await db.exec(migration);
  await db.query(`INSERT INTO public.company_onboarding (company_id, status, draft) VALUES ($1, 'ready_for_customer', $2), ($3, 'draft', '{}')`, [C1, JSON.stringify(DRAFT), C2]);
  await db.query(`INSERT INTO public.company_onboarding_admin (company_id, internal_notes) VALUES ($1, 'hemligt')`, [C1]);
  await db.query(`INSERT INTO public.company_onboarding_files (company_id, kind, storage_path, file_name, doc_type) VALUES
    ($1, 'document', $2, 'fskatt.pdf', 'fskatt'), ($1, 'logo', $3, 'logo.png', null)`, [C1, `${C1}/onboarding/doc.pdf`, `${C1}/onboarding/logo.png`]);
});

describe('company onboarding SQL', () => {
  it('lets the owner update a step and refuses a member', async () => {
    await as(OWNER, `SELECT public.estim_update_onboarding_step('ai', '{"send_documents": true}')`);
    const [row] = (await db.query<{ draft: typeof DRAFT; status: string; steps: Record<string, { status: string }> }>(`SELECT draft, status, steps FROM public.company_onboarding WHERE company_id = $1`, [C1])).rows;
    expect(row?.draft.ai).toEqual({ send_documents: true });
    expect(row?.status).toBe('in_progress');
    expect(row?.steps['ai']?.status).toBe('confirmed');
    await expect(as(MEMBER, `SELECT public.estim_update_onboarding_step('ai', '{"send_documents": false}')`)).rejects.toThrow('not_owner');
  });

  it('has no direct writes for signed-in users', async () => {
    await expect(as(OWNER, `UPDATE public.company_onboarding SET status = 'applied'`)).rejects.toThrow('permission denied');
    await expect(as(OWNER, `INSERT INTO public.company_onboarding_files (company_id, kind, storage_path) VALUES ('${C1}', 'logo', '${C1}/onboarding/x.png')`)).rejects.toThrow('permission denied');
  });

  it('other companies cannot read the onboarding or its files', async () => {
    expect(await as(OTHER, `SELECT company_id FROM public.company_onboarding WHERE company_id = '${C1}'`)).toEqual([]);
    expect(await as(OTHER, `SELECT id FROM public.company_onboarding_files WHERE company_id = '${C1}'`)).toEqual([]);
    expect(await as(MEMBER, `SELECT company_id FROM public.company_onboarding`)).toHaveLength(1);
  });

  it('the admin table is unreadable for signed-in users, owners included', async () => {
    await expect(as(OWNER, `SELECT * FROM public.company_onboarding_admin`)).rejects.toThrow('permission denied');
  });

  it('apply is service-role only', async () => {
    await expect(as(OWNER, `SELECT public.estim_apply_onboarding('${C1}', '${OWNER}', 'customer_approves', null)`)).rejects.toThrow('permission denied');
  });

  it('apply copies exactly the draft values and never enables auto-reply', async () => {
    await db.query(`UPDATE public.companies SET settings = '[true, true, false, true, true, true, true]' WHERE id = $1`, [C1]);
    await db.query(`SELECT public.estim_apply_onboarding($1, $2, 'customer_approves', null)`, [C1, OWNER]);
    const [company] = (await db.query<Record<string, unknown>>(`SELECT signature, reply_to_email, hourly_rate_ex_vat::float AS rate, travel_fee::float AS travel, settings, whatsapp_auto_reply FROM public.companies WHERE id = $1`, [C1])).rows;
    expect(company).toEqual({ signature: 'Hälsningar, Firma', reply_to_email: 'svar@firma.se', rate: 720, travel: 395, settings: [true, true, false, false, true, true, true], whatsapp_auto_reply: false });
    const moments = (await db.query(`SELECT name, unit, hours_per_unit::float AS h, material_per_unit_ex_vat::float AS m FROM public.moments WHERE company_id = $1`, [C1])).rows;
    expect(moments).toEqual([{ name: 'Byta uttag', unit: 'st', h: 0.5, m: 120 }]);
    const tender = (await db.query(`SELECT hourly_rate::float AS a, material_markup::float AS b, list_discount::float AS c, establishment::float AS d, contingency::float AS e FROM public.tender_calculation_settings WHERE company_id = $1`, [C1])).rows;
    expect(tender).toEqual([{ a: 610, b: 12, c: 30, d: 15000, e: 5 }]);
    expect((await db.query(`SELECT doc_type, file_path FROM public.company_documents`)).rows).toEqual([{ doc_type: 'fskatt', file_path: `${C1}/onboarding/doc.pdf` }]);
    expect((await db.query(`SELECT logo_path FROM public.company_branding`)).rows).toEqual([{ logo_path: `${C1}/onboarding/logo.png` }]);
    const [row] = (await db.query<{ status: string; finish_mode: string }>(`SELECT status, finish_mode FROM public.company_onboarding WHERE company_id = $1`, [C1])).rows;
    expect(row).toEqual({ status: 'applied', finish_mode: 'customer_approves' });
    // The other company is untouched.
    expect((await db.query(`SELECT hourly_rate_ex_vat::float AS r FROM public.companies WHERE id = $1`, [C2])).rows).toEqual([{ r: 650 }]);
    await expect(db.query(`SELECT public.estim_apply_onboarding($1, $2, 'customer_approves', null)`, [C1, OWNER])).rejects.toThrow('already_applied');
  });

  it('approved on phone requires a note', async () => {
    await expect(db.query(`SELECT public.estim_apply_onboarding($1, $2, 'approved_on_phone', ' ')`, [C1, OWNER])).rejects.toThrow('phone_note_required');
  });

  it('an employee cannot update a step or dismiss', async () => {
    await expect(as(MEMBER, `SELECT public.estim_update_onboarding_step('ai', '{"send_documents": false}')`)).rejects.toThrow('not_owner');
    await expect(as(MEMBER, `SELECT public.estim_dismiss_onboarding()`)).rejects.toThrow();
    const [row] = (await db.query<{ dismissed_at: string | null }>(`SELECT dismissed_at FROM public.company_onboarding WHERE company_id = $1`, [C1])).rows;
    expect(row?.dismissed_at).toBeNull();
  });

  it('another company sees no onboarding or file rows at all', async () => {
    expect(await as(OTHER, `SELECT company_id FROM public.company_onboarding WHERE company_id <> '${C2}'`)).toEqual([]);
    expect(await as(OTHER, `SELECT id FROM public.company_onboarding_files`)).toEqual([]);
  });

  it('signed-in users cannot select, insert or update the admin table', async () => {
    for (const uid of [OWNER, MEMBER, OTHER]) {
      await expect(as(uid, `SELECT * FROM public.company_onboarding_admin`)).rejects.toThrow('permission denied');
      await expect(as(uid, `INSERT INTO public.company_onboarding_admin (company_id) VALUES ('${C2}')`)).rejects.toThrow('permission denied');
      await expect(as(uid, `UPDATE public.company_onboarding_admin SET internal_notes = 'x'`)).rejects.toThrow('permission denied');
    }
    expect((await db.query(`SELECT internal_notes FROM public.company_onboarding_admin`)).rows).toEqual([{ internal_notes: 'hemligt' }]);
  });

  it('signed-in users cannot execute apply, in any mode', async () => {
    for (const uid of [OWNER, MEMBER, OTHER]) {
      await expect(as(uid, `SELECT public.estim_apply_onboarding('${C1}', '${uid}', 'approved_on_phone', 'Anna')`)).rejects.toThrow('permission denied');
    }
  });

  it('applying never changes whatsapp_auto_reply, whether it was on or off', async () => {
    await db.query(`UPDATE public.companies SET whatsapp_auto_reply = true WHERE id = $1`, [C1]);
    await db.query(`SELECT public.estim_apply_onboarding($1, $2, 'customer_approves', null)`, [C1, OWNER]);
    expect((await db.query(`SELECT whatsapp_auto_reply FROM public.companies ORDER BY name`)).rows).toEqual([{ whatsapp_auto_reply: true }, { whatsapp_auto_reply: false }]);
  });

  it('applying twice raises already_applied, also via the phone mode', async () => {
    await db.query(`SELECT public.estim_apply_onboarding($1, $2, 'approved_on_phone', 'Anna 2 dec')`, [C1, OWNER]);
    await expect(db.query(`SELECT public.estim_apply_onboarding($1, $2, 'approved_on_phone', 'Anna 2 dec')`, [C1, OWNER])).rejects.toThrow('already_applied');
    await expect(db.query(`SELECT public.estim_apply_onboarding($1, $2, 'customer_approves', null)`, [C1, OWNER])).rejects.toThrow('already_applied');
  });
});
