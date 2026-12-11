// Real PostgreSQL (PGlite) checks of docs/channels/owner-only-ai-settings.sql: only an owner changes the document
// switches, the older WhatsApp automatic reply and a conversation's automatic reply, while every other field,
// the server and the trusted functions work as before.
// Synthetic data only: two companies, an owner and an employee in the first, an owner in the second.
// Kept outside default discovery until the SQL is applied; it then moves to src/test and runs with `bun run test`.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const file = (path: string) => readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n");
function functionBlock(text: string, name: string): string {
  const all = text.split("\n");
  const from = all.findIndex((l) => l.startsWith(`CREATE OR REPLACE FUNCTION public.${name}(`));
  const to = all.findIndex((l, i) => i > from && l.includes(`GRANT EXECUTE ON FUNCTION public.${name}(`));
  if (from < 0 || to < from) throw new Error(`${name} not found`);
  return all.slice(from, to + 1).join("\n");
}

const runtime = file("docs/channels/channel-autoreply-runtime.sql");
const sql = file("docs/channels/owner-only-ai-settings.sql");
const undo = file("docs/channels/owner-only-ai-settings-rollback.sql");
/** The checksum the file header asks the person who applies it to compare (read from production). */
const expected = new Map([...sql.matchAll(/^-- {3}(\S+)\s+([0-9a-f]{32})$/gm)].map((m) => [m[1]!, m[2]!]));

// A minimal copy of the affected schema with production's grants and policies on companies and threads.
const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('t.uid', true),'')::uuid $$;
CREATE TABLE public.companies(id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true, name text NOT NULL DEFAULT '', signature text NOT NULL DEFAULT '',
  reply_to_email text, hourly_rate_ex_vat numeric NOT NULL DEFAULT 650, travel_fee numeric NOT NULL DEFAULT 450,
  settings jsonb NOT NULL DEFAULT '[true,true,false,true,true,true,true]', whatsapp_auto_reply boolean NOT NULL DEFAULT false);
CREATE TABLE public.company_members(user_id uuid UNIQUE, company_id uuid, role text);
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT m.company_id FROM public.company_members m JOIN public.companies c ON c.id=m.company_id AND c.active WHERE m.user_id=auth.uid() $$;
CREATE TABLE public.threads(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, channel text NOT NULL, status text NOT NULL DEFAULT 'svar',
  read boolean NOT NULL DEFAULT false, autopilot boolean NOT NULL DEFAULT false, whatsapp_auto_override boolean);
CREATE TABLE public.company_channel_autoreply(company_id uuid NOT NULL, channel text NOT NULL, mode text NOT NULL DEFAULT 'off', PRIMARY KEY (company_id, channel));
CREATE TABLE public.channel_autoreply_thread_overrides(thread_id uuid PRIMARY KEY REFERENCES public.threads(id) ON DELETE CASCADE, company_id uuid NOT NULL, enabled boolean NOT NULL, updated_by uuid);
ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.threads ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_read ON public.companies FOR SELECT TO authenticated USING (id = public.my_company());
CREATE POLICY company_update ON public.companies FOR UPDATE TO authenticated USING (id = public.my_company()) WITH CHECK (id = public.my_company());
CREATE POLICY threads_company ON public.threads TO authenticated USING (company_id = public.my_company()) WITH CHECK (company_id = public.my_company());
GRANT USAGE ON SCHEMA public, auth TO authenticated, service_role;
GRANT SELECT ON public.companies, public.company_members TO authenticated;
GRANT UPDATE (name, signature, reply_to_email, hourly_rate_ex_vat, travel_fee, settings, whatsapp_auto_reply) ON public.companies TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.threads TO authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
-- A trusted function, as estim_split_thread: it copies the automatic-reply choice of the source conversation.
CREATE FUNCTION public.test_split(tid uuid) RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.threads(company_id, channel, autopilot, whatsapp_auto_override)
  SELECT company_id, channel, autopilot, whatsapp_auto_override FROM public.threads WHERE id = tid AND company_id = public.my_company() RETURNING id $$;
GRANT EXECUTE ON FUNCTION public.test_split(uuid) TO authenticated;
`;

const A = "11111111-1111-4111-8111-111111111111";
const B = "99999999-9999-4999-8999-999999999999";
const OWNER = "22222222-2222-4222-8222-222222222222";
const EMPLOYEE = "33333333-3333-4333-8333-333333333333";
const OTHER_OWNER = "44444444-4444-4444-8444-444444444444";
const STRANGER = "55555555-5555-4555-8555-555555555555";
const WA = "aaaaaaaa-0000-4000-8000-000000000001";
const MAIL = "aaaaaaaa-0000-4000-8000-000000000002";
const FORM = "aaaaaaaa-0000-4000-8000-000000000003";
const B_WA = "bbbbbbbb-0000-4000-8000-000000000001";

let db: PGlite;
/** Runs one statement as a signed-in person (or as the server); returns the rows changed or the refusal. */
async function run(who: string | "service", query: string): Promise<number | string> {
  await db.exec(who === "service" ? "SET ROLE service_role" : `SET ROLE authenticated; SELECT set_config('t.uid','${who}',false)`);
  try { return (await db.query(query)).affectedRows ?? 0; }
  catch (e) { return (e as Error).message; }
  finally { await db.exec("RESET ROLE; SELECT set_config('t.uid','',false)"); }
}
const one = async <T>(query: string) => (await db.query<{ v: T }>(query)).rows[0]!.v;
const call = async (who: string, thread: string, enabled: boolean | null) => {
  await db.exec(`SET ROLE authenticated; SELECT set_config('t.uid','${who}',false)`);
  try { return (await db.query<{ v: boolean }>(`SELECT public.estim_set_thread_autoreply('${thread}', ${enabled}) v`)).rows[0]!.v; }
  catch (e) { return (e as Error).message; }
  finally { await db.exec("RESET ROLE; SELECT set_config('t.uid','',false)"); }
};
const checksum = () => one<string>(
  "SELECT md5(replace(p.prosrc, chr(13), '')) v FROM pg_proc p WHERE p.oid = 'public.estim_set_thread_autoreply(uuid,boolean)'::regprocedure");
const company = (id: string) => one<{ s: boolean[]; w: boolean; n: string; h: number }>(
  `SELECT json_build_object('s', settings, 'w', whatsapp_auto_reply, 'n', name, 'h', hourly_rate_ex_vat) v FROM companies WHERE id='${id}'`);
const thread = (id: string) => one<{ a: boolean; o: boolean | null; r: boolean; s: string }>(
  `SELECT json_build_object('a', autopilot, 'o', whatsapp_auto_override, 'r', read, 's', status) v FROM threads WHERE id='${id}'`);
const override = (id: string) => one<boolean | null>(
  `SELECT (SELECT enabled FROM channel_autoreply_thread_overrides WHERE thread_id='${id}') v`);
async function reset() {
  await db.exec(`
    UPDATE companies SET name='Bolaget', hourly_rate_ex_vat=650, travel_fee=450, signature='', settings='[true,true,false,true,true,true,true]', whatsapp_auto_reply=false;
    DELETE FROM channel_autoreply_thread_overrides;
    DELETE FROM threads WHERE id NOT IN ('${WA}','${MAIL}','${FORM}','${B_WA}');
    UPDATE threads SET autopilot=false, whatsapp_auto_override=NULL, read=false, status='svar';
    DELETE FROM company_channel_autoreply;`);
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(functionBlock(runtime, "estim_set_thread_autoreply"));
  await db.exec(`INSERT INTO companies(id) VALUES ('${A}'), ('${B}');
    INSERT INTO company_members VALUES ('${OWNER}','${A}','ägare'), ('${EMPLOYEE}','${A}','användare'), ('${OTHER_OWNER}','${B}','ägare');
    INSERT INTO threads(id,company_id,channel) VALUES ('${WA}','${A}','wa'), ('${MAIL}','${A}','email'), ('${FORM}','${A}','form'), ('${B_WA}','${B}','wa');`);
  await reset();
}, 60_000);

describe("owner-only AI settings SQL", () => {
  it("starts from the function production has", async () => {
    expect(expected.size).toBe(1);
    expect(await checksum()).toBe(expected.get("estim_set_thread_autoreply"));
  });

  it("before: an employee can change all of it (the gap)", async () => {
    expect(await run(EMPLOYEE, `UPDATE companies SET whatsapp_auto_reply=true WHERE id='${A}'`)).toBe(1);
    expect(await run(EMPLOYEE, `UPDATE companies SET settings='[true,true,false,false,true,true,true,true]' WHERE id='${A}'`)).toBe(1);
    expect(await run(EMPLOYEE, `UPDATE threads SET autopilot=true, whatsapp_auto_override=true WHERE id='${WA}'`)).toBe(1);
    expect(await call(EMPLOYEE, WA, false)).toBe(false);
    await reset();
  });

  it("changes one rule in estim_set_thread_autoreply and nothing else", () => {
    const before = functionBlock(runtime, "estim_set_thread_autoreply").split("\n");
    const after = functionBlock(sql, "estim_set_thread_autoreply").split("\n");
    const removed = before.filter((l) => !after.includes(l)), added = after.filter((l) => !before.includes(l));
    expect(removed).toEqual([
      "  -- Anyone in the company may switch AI off; switching on when company mode is off requires an owner.",
      "  IF p_enabled IS TRUE AND v_mode = 'off' AND v_role <> 'ägare' THEN",
    ]);
    expect(added).toEqual([
      "  -- Only an owner chooses automatic replies for a conversation: on, off or back to the company setting.",
      "  IF v_role <> 'ägare' THEN",
    ]);
  });

  it("leaves the functions that decide and send automatic replies alone", () => {
    const created = [...sql.matchAll(/^CREATE OR REPLACE FUNCTION public\.(\w+)\(/gm)].map((m) => m[1]);
    expect(created).toEqual(["estim_is_company_owner", "estim_guard_company_ai_settings", "estim_guard_thread_autoreply", "estim_set_thread_autoreply"]);
    expect(sql).not.toMatch(/^\s*(REVOKE|GRANT)\b(?!.*ON FUNCTION)/m);
    expect(sql).not.toMatch(/^\s*(CREATE|ALTER|DROP)\s+(TABLE|POLICY)/m);
  });

  it("the rollback file carries the earlier function unchanged", () => {
    expect(functionBlock(undo, "estim_set_thread_autoreply")).toBe(functionBlock(runtime, "estim_set_thread_autoreply"));
  });

  describe("once applied", () => {
    beforeAll(async () => { await db.exec(sql); await db.exec(sql); await reset(); }, 60_000);

    describe("company details and prices (every member)", () => {
      it("an employee still saves name, signature, hourly rate and travel fee", async () => {
        expect(await run(EMPLOYEE, `UPDATE companies SET name='Nytt namn', signature='Hälsningar', hourly_rate_ex_vat=700, travel_fee=500 WHERE id='${A}'`)).toBe(1);
        expect(await company(A)).toMatchObject({ n: "Nytt namn", h: 700 });
      });
      it("an employee's save may carry the settings list when the two document switches are unchanged", async () => {
        // The company form always sends the whole list.
        expect(await run(EMPLOYEE, `UPDATE companies SET name='Igen', settings='[true,true,false,true,true,true,true]' WHERE id='${A}'`)).toBe(1);
        // The entries no switch uses stay writable.
        expect(await run(EMPLOYEE, `UPDATE companies SET settings='[false,true,true,true,false,true,false]' WHERE id='${A}'`)).toBe(1);
        expect((await company(A)).s).toEqual([false, true, true, true, false, true, false]);
        await reset();
      });
    });

    describe("document switches (owner only)", () => {
      it("an employee cannot change the WhatsApp switch", async () => {
        expect(await run(EMPLOYEE, `UPDATE companies SET settings='[true,true,false,false,true,true,true]' WHERE id='${A}'`)).toMatch(/not_owner/);
        expect((await company(A)).s[3]).toBe(true);
      });
      it("an employee cannot choose, change or clear the e-mail switch", async () => {
        expect(await run(EMPLOYEE, `UPDATE companies SET settings='[true,true,false,true,true,true,true,false]' WHERE id='${A}'`)).toMatch(/not_owner/);
        expect(await run("service", `UPDATE companies SET settings='[true,true,false,true,true,true,true,false]' WHERE id='${A}'`)).toBe(1);
        expect(await run(EMPLOYEE, `UPDATE companies SET settings='[true,true,false,true,true,true,true,true]' WHERE id='${A}'`)).toMatch(/not_owner/);
        expect(await run(EMPLOYEE, `UPDATE companies SET settings='[true,true,false,true,true,true,true]' WHERE id='${A}'`)).toMatch(/not_owner/);
        expect((await company(A)).s).toEqual([true, true, false, true, true, true, true, false]);
        await reset();
      });
      it("a refused switch saves nothing else from the same statement", async () => {
        expect(await run(EMPLOYEE, `UPDATE companies SET name='Smyg', settings='[true,true,false,false,true,true,true]' WHERE id='${A}'`)).toMatch(/not_owner/);
        expect((await company(A)).n).toBe("Bolaget");
      });
      it("an owner changes both", async () => {
        expect(await run(OWNER, `UPDATE companies SET settings='[true,true,false,false,true,true,true,true]' WHERE id='${A}'`)).toBe(1);
        expect((await company(A)).s).toEqual([true, true, false, false, true, true, true, true]);
        await reset();
      });
    });

    describe("older WhatsApp automatic reply (owner only)", () => {
      it("an employee can neither switch it on nor off", async () => {
        expect(await run(EMPLOYEE, `UPDATE companies SET whatsapp_auto_reply=true WHERE id='${A}'`)).toMatch(/not_owner/);
        expect(await run(OWNER, `UPDATE companies SET whatsapp_auto_reply=true WHERE id='${A}'`)).toBe(1);
        expect(await run(EMPLOYEE, `UPDATE companies SET whatsapp_auto_reply=false WHERE id='${A}'`)).toMatch(/not_owner/);
        expect((await company(A)).w).toBe(true);
        // Writing the value it already has is not a change.
        expect(await run(EMPLOYEE, `UPDATE companies SET whatsapp_auto_reply=true WHERE id='${A}'`)).toBe(1);
        await reset();
      });
      it("an owner of another company changes nothing here", async () => {
        expect(await run(OTHER_OWNER, `UPDATE companies SET whatsapp_auto_reply=true WHERE id='${A}'`)).toBe(0);
        expect(await run(OTHER_OWNER, `UPDATE companies SET settings='[true,true,false,false,true,true,true]' WHERE id='${A}'`)).toBe(0);
        expect(await run(STRANGER, `UPDATE companies SET whatsapp_auto_reply=true WHERE id='${A}'`)).toBe(0);
        expect(await company(A)).toMatchObject({ w: false, s: [true, true, false, true, true, true, true] });
        expect(await run(OTHER_OWNER, `UPDATE companies SET whatsapp_auto_reply=true WHERE id='${B}'`)).toBe(1);
        await reset();
      });
    });

    describe("a conversation's older automatic-reply fields (owner only)", () => {
      it("an employee still marks a conversation read and changes its status", async () => {
        expect(await run(EMPLOYEE, `UPDATE threads SET read=true, status='skickad' WHERE id='${WA}'`)).toBe(1);
        expect(await thread(WA)).toMatchObject({ r: true, s: "skickad" });
      });
      it("an employee cannot switch it on, off or back", async () => {
        expect(await run(EMPLOYEE, `UPDATE threads SET autopilot=true, whatsapp_auto_override=true WHERE id='${WA}'`)).toMatch(/not_owner/);
        expect(await run(EMPLOYEE, `UPDATE threads SET whatsapp_auto_override=true WHERE id='${WA}'`)).toMatch(/not_owner/);
        expect(await run(EMPLOYEE, `UPDATE threads SET autopilot=true WHERE id='${MAIL}'`)).toMatch(/not_owner/);
        expect(await run(OWNER, `UPDATE threads SET autopilot=true, whatsapp_auto_override=true WHERE id='${WA}'`)).toBe(1);
        expect(await run(EMPLOYEE, `UPDATE threads SET autopilot=false, whatsapp_auto_override=false WHERE id='${WA}'`)).toMatch(/not_owner/);
        expect(await run(EMPLOYEE, `UPDATE threads SET whatsapp_auto_override=NULL WHERE id='${WA}'`)).toMatch(/not_owner/);
        expect(await thread(WA)).toMatchObject({ a: true, o: true });
        // A combined save is refused whole, and one that repeats the stored choice goes through.
        expect(await run(EMPLOYEE, `UPDATE threads SET read=false, autopilot=false WHERE id='${WA}'`)).toMatch(/not_owner/);
        expect(await run(EMPLOYEE, `UPDATE threads SET read=false, autopilot=true, whatsapp_auto_override=true WHERE id='${WA}'`)).toBe(1);
        await reset();
      });
      it("an employee cannot create a conversation that already replies automatically", async () => {
        expect(await run(EMPLOYEE, `INSERT INTO threads(company_id,channel,whatsapp_auto_override) VALUES ('${A}','wa',true)`)).toMatch(/not_owner/);
        expect(await run(EMPLOYEE, `INSERT INTO threads(company_id,channel,whatsapp_auto_override) VALUES ('${A}','wa',false)`)).toMatch(/not_owner/);
        expect(await run(EMPLOYEE, `INSERT INTO threads(company_id,channel,autopilot) VALUES ('${A}','wa',true)`)).toMatch(/not_owner/);
        expect(await run(EMPLOYEE, `INSERT INTO threads(company_id,channel) VALUES ('${A}','wa')`)).toBe(1);
        expect(await run(EMPLOYEE, `INSERT INTO threads(company_id,channel,autopilot) VALUES ('${A}','email',false)`)).toBe(1);
        await reset();
      });
      it("an owner of another company changes nothing here", async () => {
        expect(await run(OTHER_OWNER, `UPDATE threads SET whatsapp_auto_override=true WHERE id='${WA}'`)).toBe(0);
        expect(await run(OTHER_OWNER, `INSERT INTO threads(company_id,channel,whatsapp_auto_override) VALUES ('${A}','wa',true)`)).toMatch(/not_owner|row-level security/);
        expect((await thread(WA)).o).toBeNull();
      });
    });

    describe("the server and trusted functions (unchanged)", () => {
      it("the server writes every field, as onboarding does", async () => {
        expect(await run("service", `UPDATE companies SET whatsapp_auto_reply=true, settings=jsonb_set(settings,'{3}','false') WHERE id='${A}'`)).toBe(1);
        expect(await run("service", `UPDATE threads SET autopilot=true, whatsapp_auto_override=true WHERE id='${WA}'`)).toBe(1);
        expect(await company(A)).toMatchObject({ w: true });
        expect(await thread(WA)).toMatchObject({ a: true, o: true });
      });
      it("splitting a conversation as an employee keeps the source's choice", async () => {
        await db.exec(`SET ROLE authenticated; SELECT set_config('t.uid','${EMPLOYEE}',false)`);
        const id = (await db.query<{ v: string }>(`SELECT public.test_split('${WA}') v`)).rows[0]!.v;
        await db.exec("RESET ROLE; SELECT set_config('t.uid','',false)");
        expect(await thread(id)).toMatchObject({ a: true, o: true });
        await reset();
      });
    });

    describe("the module's conversation override (owner only)", () => {
      it("an employee can no longer switch a conversation on, off or back", async () => {
        await db.exec(`INSERT INTO company_channel_autoreply VALUES ('${A}','whatsapp','always'), ('${A}','email','always')`);
        for (const tid of [WA, MAIL])
          for (const value of [true, false, null]) expect(await call(EMPLOYEE, tid, value), `${tid} ${value}`).toMatch(/not_owner/);
        expect(await override(WA)).toBeNull();
        expect(await override(MAIL)).toBeNull();
      });
      it("an owner switches a conversation off, on and back to the company setting", async () => {
        expect(await call(OWNER, WA, false)).toBe(false);
        expect(await override(WA)).toBe(false);
        expect(await call(OWNER, MAIL, true)).toBe(true);
        expect(await override(MAIL)).toBe(true);
        expect(await call(OWNER, WA, null)).toBe(true);
        expect(await override(WA)).toBeNull();
        await db.exec("DELETE FROM company_channel_autoreply");
        expect(await call(OWNER, MAIL, null)).toBe(false);
        expect(await call(OWNER, WA, true)).toBe(true);
      });
      it("keeps the earlier refusals", async () => {
        expect(await call(OWNER, FORM, true)).toMatch(/invalid_thread/);
        expect(await call(OWNER, B_WA, true)).toMatch(/invalid_thread/);
        expect(await call(STRANGER, WA, true)).toMatch(/not_allowed/);
        expect(await override(B_WA)).toBeNull();
        await reset();
      });
    });

    it("visitors cannot ask who is an owner, and a member only about their own company", async () => {
      expect(await one<boolean>("SELECT has_function_privilege('anon','public.estim_is_company_owner(uuid)','EXECUTE') v")).toBe(false);
      const ask = async (who: string, cid: string) => {
        await db.exec(`SET ROLE authenticated; SELECT set_config('t.uid','${who}',false)`);
        const v = (await db.query<{ v: boolean }>(`SELECT public.estim_is_company_owner('${cid}') v`)).rows[0]!.v;
        await db.exec("RESET ROLE; SELECT set_config('t.uid','',false)");
        return v;
      };
      expect(await ask(OWNER, A)).toBe(true);
      expect(await ask(EMPLOYEE, A)).toBe(false);
      expect(await ask(OWNER, B)).toBe(false);
      expect(await ask(STRANGER, A)).toBe(false);
    });

    it("an owner of a deactivated company is refused", async () => {
      await db.exec(`UPDATE companies SET active=false WHERE id='${B}'`);
      expect(await run(OTHER_OWNER, `UPDATE companies SET whatsapp_auto_reply=true WHERE id='${B}'`)).toBe(0);
      expect(await call(OTHER_OWNER, B_WA, true)).toMatch(/not_allowed/);
      await db.exec(`UPDATE companies SET active=true WHERE id='${B}'`);
    });
  });

  describe("after the rollback", () => {
    beforeAll(async () => { await db.exec(undo); await db.exec(undo); await reset(); }, 60_000);

    it("restores the earlier function and removes the new objects", async () => {
      expect(await checksum()).toBe(expected.get("estim_set_thread_autoreply"));
      expect(await one<string>("SELECT count(*)::text v FROM pg_trigger WHERE tgname LIKE 'estim_guard_%'")).toBe("0");
      expect(await one<string>("SELECT count(*)::text v FROM pg_proc WHERE proname IN ('estim_is_company_owner','estim_guard_company_ai_settings','estim_guard_thread_autoreply')")).toBe("0");
    });
    it("behaves as before", async () => {
      expect(await run(EMPLOYEE, `UPDATE companies SET whatsapp_auto_reply=true WHERE id='${A}'`)).toBe(1);
      expect(await run(EMPLOYEE, `UPDATE threads SET autopilot=true, whatsapp_auto_override=true WHERE id='${WA}'`)).toBe(1);
      expect(await call(EMPLOYEE, WA, false)).toBe(false);
    });
    it("can be applied again", async () => {
      await db.exec(sql);
      await reset();
      expect(await run(EMPLOYEE, `UPDATE companies SET whatsapp_auto_reply=true WHERE id='${A}'`)).toMatch(/not_owner/);
    });
  });
});
