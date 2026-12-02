// Real PostgreSQL (PGlite) checks of the proposed WhatsApp request SQL on a minimal copy of the access schema.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';

const proposal = readFileSync(resolve(__dirname, '../../docs/access/whatsapp-requests.sql'), 'utf8');

const SCHEMA = `
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC;
CREATE TABLE public.companies (id uuid PRIMARY KEY, name text NOT NULL);
CREATE TABLE public.company_members (company_id uuid NOT NULL REFERENCES public.companies(id), user_id uuid NOT NULL UNIQUE, role text NOT NULL);
CREATE TABLE public.audit_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, user_id uuid, event text NOT NULL, "before" jsonb, "after" jsonb);
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$ SELECT company_id FROM public.company_members WHERE user_id = auth.uid() $$;
GRANT EXECUTE ON FUNCTION public.my_company() TO authenticated;
CREATE FUNCTION public.estim_touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;
`;

const C1 = '00000000-0000-4000-8000-0000000000c1', C2 = '00000000-0000-4000-8000-0000000000c2';
const OWNER = '00000000-0000-4000-8000-000000000001', MEMBER = '00000000-0000-4000-8000-000000000002', OTHER = '00000000-0000-4000-8000-000000000003';

let db: PGlite;

async function as<T>(uid: string, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.exec(`RESET ROLE; SELECT set_config('test.uid', '${uid}', false); SET ROLE authenticated;`);
  try {
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await db.exec('RESET ROLE');
  }
}

const request = (uid: string, phone = '+46701234567', name = 'Bygg AB') =>
  as<{ id: string; status: string }>(uid, 'SELECT id, status FROM public.estim_request_whatsapp($1, $2)', [phone, name]);

beforeEach(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(`
    INSERT INTO public.companies VALUES ('${C1}','Bygg AB'),('${C2}','Rör AB');
    INSERT INTO public.company_members VALUES ('${C1}','${OWNER}','ägare'),('${C1}','${MEMBER}','användare'),('${C2}','${OTHER}','ägare');
  `);
  await db.exec(proposal);
});

describe('whatsapp_requests', () => {
  it('lets an owner request a connection and logs it', async () => {
    const [row] = await request(OWNER);
    expect(row?.status).toBe('requested');
    const audit = await db.query<{ event: string }>('SELECT event FROM public.audit_log');
    expect(audit.rows.map(r => r.event)).toEqual(['WhatsApp begärd']);
  });

  it('refuses another role', async () => {
    await expect(request(MEMBER)).rejects.toThrow('not_owner');
  });

  it('refuses an invalid number or display name', async () => {
    await expect(request(OWNER, '0701234567')).rejects.toThrow('invalid_phone');
    await expect(request(OWNER, '+46701234567', 'x'.repeat(61))).rejects.toThrow('invalid_display_name');
  });

  it('hides rows from another company', async () => {
    await request(OWNER);
    expect(await as(OWNER, 'SELECT id FROM public.whatsapp_requests')).toHaveLength(1);
    expect(await as(OTHER, 'SELECT id FROM public.whatsapp_requests')).toHaveLength(0);
  });

  it('refuses a second open request', async () => {
    await request(OWNER);
    await expect(request(OWNER, '+46701234568')).rejects.toThrow('open_request_exists');
  });

  it('gives signed-in users no direct writes', async () => {
    await expect(as(OWNER, `INSERT INTO public.whatsapp_requests(company_id,phone_e164,display_name,requested_by) VALUES ('${C1}','+46701234567','A','${OWNER}')`)).rejects.toThrow(/permission denied/);
  });

  it('lets only the owner cancel an open request', async () => {
    const [row] = await request(OWNER);
    await expect(as(OTHER, 'SELECT public.estim_cancel_whatsapp_request($1)', [row?.id])).rejects.toThrow('not_owner');
    await expect(as(MEMBER, 'SELECT public.estim_cancel_whatsapp_request($1)', [row?.id])).rejects.toThrow('not_owner');
    await as(OWNER, 'SELECT public.estim_cancel_whatsapp_request($1)', [row?.id]);
    await expect(as(OWNER, 'SELECT public.estim_cancel_whatsapp_request($1)', [row?.id])).rejects.toThrow('not_open');
    expect((await request(OWNER))[0]?.status).toBe('requested');
  });
});
