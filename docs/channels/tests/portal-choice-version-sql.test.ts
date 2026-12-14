// Real PostgreSQL (PGlite) checks of docs/channels/portal-choice-version.sql, run against the real bodies of
// estim_quote_portal_decide and estim_quote copied from the migrations they were last defined in. Synthetic data only:
// two companies with one member each. Kept outside default discovery until the SQL is applied.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const file = (path: string) => readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n");
const sql = file("docs/channels/portal-choice-version.sql");
const undo = file("docs/channels/portal-choice-version-rollback.sql");

/** The last CREATE statement of a function in a migration, from its header to the end marker. */
function definition(migration: string, header: string, end: string): string {
  const text = file(`supabase/migrations/${migration}`);
  const start = text.lastIndexOf(header);
  const stop = text.indexOf(end, start);
  if (start < 0 || stop < 0) throw new Error(`definition not found: ${header}`);
  return text.slice(start, stop + end.length);
}
const DECIDE = definition("20261209224117_02d0cb68-2210-458e-8965-d31a7c1ded72.sql",
  "CREATE OR REPLACE FUNCTION public.estim_quote_portal_decide(", "END $$;");
const QUOTE = definition("20261119073634_e017b0e1-dee1-4fb4-a598-4188d621518d.sql",
  "CREATE OR REPLACE FUNCTION public.estim_quote(tid uuid, payload jsonb)", "$function$;");

const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('t.uid', true),'')::uuid $$;
CREATE TABLE public.companies(id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true);
CREATE TABLE public.company_members(user_id uuid UNIQUE, company_id uuid, role text);
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT m.company_id FROM public.company_members m JOIN public.companies c ON c.id=m.company_id AND c.active WHERE m.user_id=auth.uid() $$;
CREATE TABLE public.threads(id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES public.companies(id), status text NOT NULL DEFAULT 'skickad',
  read boolean NOT NULL DEFAULT true, last_message_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,id));
CREATE TABLE public.messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, thread_id uuid NOT NULL, "from" text NOT NULL,
  text text NOT NULL, delivery_status text);
CREATE TABLE public.quotes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id), thread_id uuid NOT NULL,
  nr text NOT NULL, version integer NOT NULL DEFAULT 1, owners integer NOT NULL DEFAULT 1 CHECK(owners IN (1,2)), add_on boolean NOT NULL DEFAULT false,
  prisform text NOT NULL DEFAULT 'fast' CHECK(prisform IN ('fast','ungefar')), lines jsonb NOT NULL DEFAULT '[]', status text NOT NULL DEFAULT 'utkast',
  UNIQUE(thread_id,version), FOREIGN KEY(company_id,thread_id) REFERENCES public.threads(company_id,id));
CREATE TABLE public.sent_quotes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, thread_id uuid NOT NULL,
  quote_nr text NOT NULL, quote_version integer NOT NULL, prisform text NOT NULL, snapshot jsonb NOT NULL, token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 days', superseded_at timestamptz, opened_at timestamptz,
  decision text NOT NULL DEFAULT 'pending', decided_at timestamptz, decided_name text, decided_choice jsonb, decided_reason text, decided_ip_hash text,
  updated_at timestamptz NOT NULL DEFAULT now(), FOREIGN KEY(company_id,thread_id) REFERENCES public.threads(company_id,id));
CREATE TABLE public.audit_log(company_id uuid, user_id uuid, event text, "before" jsonb, "after" jsonb);
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role, authenticated;
`;

const A = "11111111-1111-4111-8111-111111111111";
const B = "99999999-9999-4999-8999-999999999999";
const MEMBER_A = "22222222-2222-4222-8222-222222222222";
const MEMBER_B = "44444444-4444-4444-8444-444444444444";
const T = "aaaaaaaa-0000-4000-8000-000000000001";
const TB = "bbbbbbbb-0000-4000-8000-000000000001";
const TOKEN = "a".repeat(64);
const TOKEN_B = "b".repeat(64);
const LINES = `'[{"t":"Byt uttag","q":2,"p":450}]'::jsonb`;

let db: PGlite;
async function as<R = Record<string, unknown>>(who: string, query: string): Promise<R[] | string> {
  const role = who === "service" ? "SET ROLE service_role" : who === "anon" ? "SET ROLE anon" : `SET ROLE authenticated; SELECT set_config('t.uid','${who}',false)`;
  await db.exec(role);
  try { return (await db.query<R>(query)).rows; }
  catch (e) { await db.exec("ROLLBACK").catch(() => undefined); return (e as Error).message; }
  finally { await db.exec("RESET ROLE; SELECT set_config('t.uid','',false)"); }
}
const one = async <V>(query: string) => (await db.query<{ v: V }>(query)).rows[0]!.v;
const decide = async (decision: string, choice: string | null, token = TOKEN) => {
  const rows = await as<{ r: Record<string, unknown> }>("service",
    `SELECT public.estim_quote_portal_decide_v2('${token}','${decision}','Anna',${choice === null ? "NULL" : `'${choice}'::jsonb`}) AS r`);
  if (typeof rows === "string") return rows;
  return rows[0]!.r;
};
const save = async (who: string, base: number, decidedAt: string | null) => {
  const rows = await as<{ r: Record<string, unknown> }>(who,
    `SELECT public.estim_quote_save_checked('${T}', jsonb_build_object('owners',1,'addOn',false,'prisform','fast','lines',${LINES}), ${base}, ${decidedAt === null ? "NULL" : `'${decidedAt}'`}) AS r`);
  return typeof rows === "string" ? rows : rows[0]!.r;
};
const versions = () => one<number>(`SELECT count(*)::int AS v FROM public.quotes WHERE thread_id='${T}'`);

beforeEach(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(DECIDE);
  await db.exec(QUOTE);
  await db.exec(`
    INSERT INTO public.companies(id) VALUES ('${A}'), ('${B}');
    INSERT INTO public.company_members VALUES ('${MEMBER_A}','${A}','owner'), ('${MEMBER_B}','${B}','owner');
    INSERT INTO public.threads(id, company_id) VALUES ('${T}','${A}'), ('${TB}','${B}');
    INSERT INTO public.quotes(company_id, thread_id, nr, version, owners, add_on, prisform, lines) VALUES
      ('${A}','${T}','1002',1,1,false,'fast',${LINES}), ('${B}','${TB}','2001',1,1,false,'fast',${LINES});
    INSERT INTO public.sent_quotes(company_id, thread_id, quote_nr, quote_version, prisform, snapshot, token_hash) VALUES
      ('${A}','${T}','1002',1,'fast','{"owners":1,"add_on":false}','${TOKEN}'),
      ('${B}','${TB}','2001',1,'fast','{"owners":1,"add_on":false}','${TOKEN_B}');
  `);
  await db.exec(sql);
});

describe("the proposal", () => {
  it("checks the bodies it calls, adds only new objects and its rollback removes them", async () => {
    const md5 = (s: string, open: string, close: string) => {
      const a = s.indexOf(open) + open.length;
      return createHash("md5").update(s.slice(a, s.indexOf(close, a))).digest("hex");
    };
    expect(sql).toContain(md5(DECIDE, "AS $$", "$$;"));
    expect(sql).toContain(md5(QUOTE, "AS $function$", "$function$"));
    expect(sql).not.toMatch(/CREATE OR REPLACE FUNCTION public\.(estim_quote|estim_quote_portal_decide|estim_job_quote)\(/);
    expect(sql).not.toMatch(/ALTER TABLE/);
    await db.exec(undo);
    expect(await one<number>(`SELECT count(*)::int AS v FROM pg_proc WHERE proname IN ('estim_quote_portal_decide_v2','estim_quote_save_checked')`)).toBe(0);
  });

  it("stops when a called function differs", async () => {
    const fresh = new PGlite();
    await fresh.exec(SCHEMA);
    await fresh.exec(DECIDE);
    await fresh.exec(QUOTE.replace("RETURN ver; END", "RETURN ver;  END"));
    await expect(fresh.exec(sql)).rejects.toThrow(/estim_quote differs/);
  });
});

describe("estim_quote_portal_decide_v2", () => {
  it("a changed choice adds exactly one version with the sent lines and the customer's choice", async () => {
    const r = await decide("accepted", '{"owners":2,"addOn":true}');
    expect(r).toMatchObject({ ok: true, version_written: true, conflict: false, version: 2 });
    const v = (await db.query<{ owners: number; add_on: boolean; prisform: string; lines: unknown; nr: string }>(
      `SELECT owners, add_on, prisform, lines, nr FROM public.quotes WHERE thread_id='${T}' AND version=2`)).rows[0]!;
    expect(v).toMatchObject({ owners: 2, add_on: true, prisform: "fast", nr: "1002" });
    expect(v.lines).toEqual([{ t: "Byt uttag", q: 2, p: 450 }]);
    expect(await one<string>(`SELECT "after"->>'by' AS v FROM public.audit_log WHERE event='Offert ändrad'`)).toBe("kund");
    expect(await one<string>(`SELECT status AS v FROM public.threads WHERE id='${T}'`)).toBe("vunnen");
  });

  it("an unchanged choice, no choice or a decline adds no version and keeps today's result", async () => {
    expect(await decide("accepted", '{"owners":1,"addOn":false}')).toMatchObject({ ok: true, version_written: false, conflict: false });
    expect(await versions()).toBe(1);
    await db.exec(`UPDATE public.sent_quotes SET decision='pending', decided_at=NULL WHERE thread_id='${T}'`);
    expect(await decide("declined", '{"owners":2}')).toMatchObject({ ok: true, version_written: false });
    expect(await versions()).toBe(1);
  });

  it("reports a conflict and writes no version when the craftsman saved after sending", async () => {
    await db.exec(`INSERT INTO public.quotes(company_id, thread_id, nr, version, lines) VALUES ('${A}','${T}','1002',2,${LINES})`);
    const r = await decide("accepted", '{"owners":2,"addOn":false}');
    expect(r).toMatchObject({ ok: true, version_written: false, conflict: true, latest_version: 2, choice: { owners: 2, addOn: false } });
    expect(await versions()).toBe(2);
    expect(await one<string>(`SELECT decision AS v FROM public.sent_quotes WHERE thread_id='${T}'`)).toBe("accepted");
  });

  it("a failed version insert undoes the decision too", async () => {
    await db.exec(`CREATE FUNCTION public.fail_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$;
      CREATE TRIGGER fail BEFORE INSERT ON public.quotes FOR EACH ROW EXECUTE FUNCTION public.fail_insert();`);
    expect(await decide("accepted", '{"owners":2}')).toMatch(/boom/);
    expect(await one<string>(`SELECT decision AS v FROM public.sent_quotes WHERE thread_id='${T}'`)).toBe("pending");
    expect(await one<string>(`SELECT status AS v FROM public.threads WHERE id='${T}'`)).toBe("skickad");
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.messages`)).toBe(0);
  });

  it("a repeated approval adds no second version", async () => {
    await decide("accepted", '{"owners":2}');
    expect(await decide("accepted", '{"owners":2}')).toMatchObject({ ok: false, reason: "already_decided", version_written: false });
    expect(await versions()).toBe(2);
  });

  it("refuses an invalid token and is not callable by members or anon", async () => {
    expect(await decide("accepted", '{"owners":2}', "c".repeat(64))).toMatchObject({ ok: false, reason: "invalid" });
    for (const who of [MEMBER_A, "anon"]) {
      expect(await as(who, `SELECT public.estim_quote_portal_decide_v2('${TOKEN}','accepted','Anna','{"owners":2}'::jsonb)`)).toMatch(/permission denied/);
    }
    expect(await versions()).toBe(1);
  });
});

describe("estim_quote_save_checked", () => {
  it("saves through estim_quote while nothing changed since the drawer opened", async () => {
    expect(await save(MEMBER_A, 1, null)).toMatchObject({ ok: true, version: 2 });
    expect(await versions()).toBe(2);
  });

  it("refuses when a newer version exists", async () => {
    await save(MEMBER_A, 1, null);
    expect(await save(MEMBER_A, 1, null)).toMatchObject({ ok: false, reason: "newer_version", latest_version: 2 });
    expect(await versions()).toBe(2);
  });

  it("refuses when the customer decided while the drawer was open, and saves when the drawer knew of it", async () => {
    await decide("accepted", '{"owners":2}');
    const r = await save(MEMBER_A, 2, null);
    expect(r).toMatchObject({ ok: false, reason: "customer_decided", decision: "accepted", quote_nr: "1002", quote_version: 1, choice: { owners: 2 } });
    const known = await one<string>(`SELECT decided_at::text AS v FROM public.sent_quotes WHERE thread_id='${T}'`);
    expect(await save(MEMBER_A, 2, known)).toMatchObject({ ok: true, version: 3 });
  });

  it("keeps tenants apart and refuses anon", async () => {
    expect(await save(MEMBER_B, 1, null)).toMatch(/Not allowed/);
    expect(await save("anon", 1, null)).toMatch(/permission denied/);
    expect(await versions()).toBe(1);
  });
});
