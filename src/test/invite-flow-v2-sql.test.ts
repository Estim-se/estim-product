// Real PostgreSQL (PGlite) checks of the applied invitation migrations, on a minimal copy of the access schema:
// invitation lookup, safe resend, membership check, accept without renaming, sign-out on removal, and owners
// inviting owners.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const migration = (name: string) => readFileSync(resolve(root, 'supabase/migrations', name), 'utf8');
const inviteFlow = migration('20261128223617_f6b66d52-8002-453b-8ca2-367a2fc00096.sql');
// estim_save_invitation as it stands now: owners may invite owners.
const saveInvitation = migration('20261128231419_b86050fb-7135-482e-92b3-d56943576ced.sql');

const SCHEMA = `
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz, encrypted_password text);
CREATE TABLE auth.sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES auth.users(id));
CREATE TABLE public.companies (id uuid PRIMARY KEY, name text NOT NULL, active boolean NOT NULL DEFAULT true);
CREATE TABLE public.company_members (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id), user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id), role text NOT NULL);
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id), company_id uuid, display_name text NOT NULL DEFAULT '');
CREATE TABLE public.platform_admins (user_id uuid PRIMARY KEY REFERENCES auth.users(id));
CREATE TABLE public.company_invitations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),company_id uuid NOT NULL REFERENCES public.companies(id),email text NOT NULL,role text NOT NULL,token_hash text NOT NULL UNIQUE,invited_by uuid NOT NULL,expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days',accepted_at timestamptz,revoked_at timestamptz,user_id uuid,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.audit_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, user_id uuid, event text NOT NULL, "before" jsonb, "after" jsonb);
CREATE FUNCTION public.estim_company_active(cid uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=public AS $$ SELECT coalesce((SELECT active FROM public.companies WHERE id=cid),false) $$;
`;

const C1 = '00000000-0000-4000-8000-0000000000c1', C2 = '00000000-0000-4000-8000-0000000000c2', OFF = '00000000-0000-4000-8000-0000000000c3';
const OWNER = '00000000-0000-4000-8000-000000000001', MEMBER = '00000000-0000-4000-8000-000000000002', OTHER = '00000000-0000-4000-8000-000000000003';
const NOPASS = '00000000-0000-4000-8000-000000000004', UNCONF = '00000000-0000-4000-8000-000000000005', ADMIN = '00000000-0000-4000-8000-000000000006';

let db: PGlite;

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const result = await db.query<Record<string, T>>(sql, params);
  return Object.values(result.rows[0] ?? {})[0] as T;
}

/** Inserts an invitation directly; `set` optionally overrides one timestamp column with an SQL expression. */
async function invite(cid: string, email: string, hash: string, set?: { column: 'accepted_at' | 'revoked_at' | 'expires_at'; sql: string }): Promise<string> {
  const id = await one<string>("INSERT INTO public.company_invitations(company_id,email,role,token_hash,invited_by) VALUES($1,$2,'användare',$3,$4) RETURNING id", [cid, email, hash, OWNER]);
  if (set) await db.query(`UPDATE public.company_invitations SET ${set.column}=${set.sql} WHERE id=$1`, [id]);
  return id;
}

async function lookup(hash: string): Promise<Record<string, unknown>> {
  return one<Record<string, unknown>>('SELECT public.estim_invitation_lookup($1)', [hash]);
}

async function save(cid: string, email: string, hash: string, opts: { actor?: string; role?: string; previous?: string } = {}): Promise<string> {
  return one<string>(`SELECT public.estim_save_invitation($1,$2,$3,$4,$5,now()+interval '7 days',$6)`, [cid, opts.actor ?? OWNER, email, opts.role ?? 'användare', hash, opts.previous ?? null]);
}

async function open(email: string): Promise<string[]> {
  const result = await db.query<{ token_hash: string }>('SELECT token_hash FROM public.company_invitations WHERE email=$1 AND accepted_at IS NULL AND revoked_at IS NULL ORDER BY token_hash', [email]);
  return result.rows.map(r => r.token_hash);
}

beforeEach(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(`
    INSERT INTO auth.users VALUES
      ('${OWNER}','owner@example.com',now(),'hash'),('${MEMBER}','member@example.com',now(),'hash'),
      ('${OTHER}','other@example.com',now(),'hash'),('${NOPASS}','nopass@example.com',now(),''),
      ('${UNCONF}','unconf@example.com',NULL,NULL),('${ADMIN}','admin@example.com',now(),'hash');
    INSERT INTO public.profiles(id,display_name) SELECT id, split_part(email,'@',1) FROM auth.users;
    INSERT INTO public.companies VALUES ('${C1}','Bygg AB',true),('${C2}','Rör AB',true),('${OFF}','Vilande AB',false);
    INSERT INTO public.company_members(company_id,user_id,role) VALUES ('${C1}','${OWNER}','ägare'),('${C1}','${MEMBER}','användare'),('${C2}','${OTHER}','ägare'),('${C1}','${ADMIN}','användare');
    INSERT INTO public.platform_admins VALUES ('${ADMIN}');
  `);
  await db.exec(saveInvitation);
  await db.exec(inviteFlow);
});

describe('estim_invitation_lookup', () => {
  it('answers invalid for an unknown token and nothing else', async () => {
    expect(await lookup('missing')).toEqual({ status: 'invalid' });
  });

  it('reports every status', async () => {
    await invite(C1, 'new@example.com', 'pending');
    await invite(C1, 'new@example.com', 'accepted', { column: 'accepted_at', sql: 'now()' });
    await invite(C1, 'new@example.com', 'revoked', { column: 'revoked_at', sql: 'now()' });
    await invite(C1, 'new@example.com', 'expired', { column: 'expires_at', sql: "now()-interval '1 minute'" });
    await invite(OFF, 'new@example.com', 'inactive');
    for (const status of ['pending', 'accepted', 'revoked', 'expired', 'inactive']) expect((await lookup(status))['status'], status).toBe(status);
  });

  it('tells the four account states and the three membership states apart', async () => {
    const cases: [string, string, string][] = [
      ['new@example.com', 'none', 'none'], ['unconf@example.com', 'unconfirmed', 'none'], ['nopass@example.com', 'passwordless', 'none'],
      ['member@example.com', 'password', 'this'], ['other@example.com', 'password', 'other'],
    ];
    for (const [email, account, membership] of cases) {
      await invite(C1, email, `t-${email}`);
      expect(await lookup(`t-${email}`), email).toMatchObject({ account, membership, platform: false, company_name: 'Bygg AB', inviter_name: 'owner' });
    }
  });

  it('matches the address case-insensitively and flags a platform admin', async () => {
    await db.query("UPDATE auth.users SET email='Admin@Example.com' WHERE id=$1", [ADMIN]);
    await invite(C1, 'admin@example.com', 'admin');
    expect(await lookup('admin')).toMatchObject({ account: 'password', platform: true, user_id: ADMIN });
  });

  it('cannot be run by anon or authenticated', async () => {
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`SET ROLE ${role}`);
      await expect(db.query("SELECT public.estim_invitation_lookup('x')")).rejects.toThrow(/permission denied/);
      await db.exec('RESET ROLE');
    }
  });
});

describe('resend through estim_save_invitation and estim_finish_invitation_send', () => {
  it('keeps the old link valid until the new mail has gone out', async () => {
    await save(C1, 'new@example.com', 'a');
    await save(C1, 'new@example.com', 'b');
    expect(await open('new@example.com')).toEqual(['a', 'b']);
  });

  it('leaves only the newest link open, whichever order the sends finish in', async () => {
    const a = await save(C1, 'new@example.com', 'a');
    const b = await save(C1, 'new@example.com', 'b');
    expect(await one('SELECT public.estim_finish_invitation_send($1,$2)', [C1, a])).toBe(true);
    expect(await one('SELECT public.estim_finish_invitation_send($1,$2)', [C1, b])).toBe(true);
    expect(await open('new@example.com')).toEqual(['b']);
  });

  it('answers false and revokes nothing when a newer send already finished', async () => {
    const a = await save(C1, 'new@example.com', 'a');
    const b = await save(C1, 'new@example.com', 'b');
    expect(await one('SELECT public.estim_finish_invitation_send($1,$2)', [C1, b])).toBe(true);
    expect(await one('SELECT public.estim_finish_invitation_send($1,$2)', [C1, a])).toBe(false);
    expect(await open('new@example.com')).toEqual(['b']);
  });

  it("never touches another company's invitation or another address", async () => {
    await invite(C2, 'new@example.com', 'c2');
    await save(C1, 'else@example.com', 'else');
    const b = await save(C1, 'new@example.com', 'b');
    await one('SELECT public.estim_finish_invitation_send($1,$2)', [C1, b]);
    expect(await open('new@example.com')).toEqual(['b', 'c2']);
    expect(await open('else@example.com')).toEqual(['else']);
  });

  it('is limited to the server', async () => {
    await db.exec('SET ROLE authenticated');
    await expect(db.query(`SELECT public.estim_finish_invitation_send('${C1}','${C1}')`)).rejects.toThrow(/permission denied/);
    await db.exec('RESET ROLE');
  });
});

describe('estim_email_is_member', () => {
  it('finds a member by address in any case and nobody else', async () => {
    expect(await one('SELECT public.estim_email_is_member($1)', ['Member@Example.com'])).toBe(true);
    expect(await one('SELECT public.estim_email_is_member($1)', ['nopass@example.com'])).toBe(false);
    expect(await one('SELECT public.estim_email_is_member($1)', ['new@example.com'])).toBe(false);
  });
});

describe('estim_accept_invitation', () => {
  it('keeps the existing display name when the name is empty, and sets a given one', async () => {
    const keep = await invite(C1, 'nopass@example.com', 'keep');
    await one("SELECT public.estim_accept_invitation($1,$2,'keep','  ')", [keep, NOPASS]);
    expect(await one('SELECT display_name FROM public.profiles WHERE id=$1', [NOPASS])).toBe('nopass');
    await db.query('DELETE FROM public.company_members WHERE user_id=$1', [MEMBER]);
    const named = await invite(C2, 'member@example.com', 'named');
    await one("SELECT public.estim_accept_invitation($1,$2,'named','Maja')", [named, MEMBER]);
    expect(await one('SELECT display_name FROM public.profiles WHERE id=$1', [MEMBER])).toBe('Maja');
  });

  it('still refuses someone who already belongs to a company, with the same message', async () => {
    const iid = await invite(C2, 'member@example.com', 'twice');
    await expect(db.query("SELECT public.estim_accept_invitation($1,$2,'twice','')", [iid, MEMBER])).rejects.toThrow('Already a member');
  });
});

describe('estim_manage_member', () => {
  beforeEach(async () => {
    await db.exec(`INSERT INTO auth.sessions(user_id) VALUES ('${MEMBER}'),('${MEMBER}'),('${ADMIN}'),('${OWNER}');`);
  });
  const sessions = (uid: string) => one<number>('SELECT count(*)::int FROM auth.sessions WHERE user_id=$1', [uid]);

  it("ends a removed member's sessions and nobody else's", async () => {
    await db.query("SELECT public.estim_manage_member($1,$2,'',$3)", [C1, MEMBER, OWNER]);
    expect(await sessions(MEMBER)).toBe(0);
    expect(await sessions(OWNER)).toBe(1);
    expect(await one('SELECT count(*)::int FROM public.company_members WHERE user_id=$1', [MEMBER])).toBe(0);
  });

  it('keeps a removed platform admin signed in', async () => {
    await db.query("SELECT public.estim_manage_member($1,$2,'',$3)", [C1, ADMIN, OWNER]);
    expect(await sessions(ADMIN)).toBe(1);
  });

  it('keeps sessions on a role change and keeps the last-owner rule', async () => {
    await db.query("SELECT public.estim_manage_member($1,$2,'ägare',$3)", [C1, MEMBER, OWNER]);
    expect(await sessions(MEMBER)).toBe(2);
    await db.query("SELECT public.estim_manage_member($1,$2,'användare',$3)", [C1, MEMBER, OWNER]);
    await expect(db.query("SELECT public.estim_manage_member($1,$2,'',$3)", [C1, OWNER, OWNER])).rejects.toThrow('Last owner');
    expect(await sessions(OWNER)).toBe(1);
  });
});

describe('estim_save_invitation: who may invite', () => {
  it('lets an owner invite an owner and send that invitation again', async () => {
    const iid = await save(C1, 'new-owner@example.com', 'o1', { role: 'ägare' });
    expect(await save(C1, 'new-owner@example.com', 'o2', { role: 'ägare', previous: iid })).toBe(iid);
    expect(await open('new-owner@example.com')).toEqual(['o2']);
  });

  it('still lets a platform admin invite an owner', async () => {
    await save(C2, 'boss@example.com', 'p1', { actor: ADMIN, role: 'ägare' });
    expect(await open('boss@example.com')).toEqual(['p1']);
  });

  it('refuses a plain user, an unknown role and an existing member with the same messages as before', async () => {
    await expect(save(C1, 'x@example.com', 'u1', { actor: MEMBER })).rejects.toThrow('Not allowed');
    await expect(save(C1, 'x@example.com', 'u2', { role: 'admin' })).rejects.toThrow('Not allowed');
    await expect(save(C1, 'other@example.com', 'u3', { role: 'ägare' })).rejects.toThrow('Already a member');
  });
});
