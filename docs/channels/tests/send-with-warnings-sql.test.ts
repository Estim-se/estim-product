// Real PostgreSQL (PGlite) checks of docs/channels/send-with-warnings.sql, run against the real body of
// estim_prepare_send from the migration that defined it. Synthetic data only: two companies with one member each.
// Kept outside default discovery until the SQL is applied.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const file = (path: string) => readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n");
const sql = file("docs/channels/send-with-warnings.sql");
const undo = file("docs/channels/send-with-warnings-rollback.sql");

/** The last CREATE statement of a function in a migration, from its header to the end marker. */
function definition(migration: string, header: string, end: string): string {
  const text = file(`supabase/migrations/${migration}`);
  const start = text.lastIndexOf(header);
  const stop = text.indexOf(end, start);
  if (start < 0 || stop < 0) throw new Error(`definition not found: ${header}`);
  return text.slice(start, stop + end.length);
}
const PREPARE = definition("20261119102557_fa34cfea-8f53-4a4a-9ad3-0849b60c566e.sql",
  "CREATE OR REPLACE FUNCTION public.estim_prepare_send(", "TO authenticated,service_role;");

const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('t.uid', true),'')::uuid $$;
CREATE TABLE public.companies(id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true);
CREATE TABLE public.company_members(user_id uuid UNIQUE, company_id uuid, role text);
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT m.company_id FROM public.company_members m JOIN public.companies c ON c.id=m.company_id AND c.active WHERE m.user_id=auth.uid() $$;
CREATE TABLE public.threads(id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES public.companies(id));
CREATE TABLE public.messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, thread_id uuid NOT NULL,
  "from" text NOT NULL, channel text, text text NOT NULL, attachments jsonb, approved_by uuid, delivery_status text);
CREATE TABLE public.drafts(company_id uuid NOT NULL REFERENCES public.companies(id), thread_id uuid UNIQUE NOT NULL, channel text,
  text text NOT NULL DEFAULT '', attachments jsonb NOT NULL DEFAULT '[]'::jsonb, edited boolean NOT NULL DEFAULT false,
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb, needs_review boolean NOT NULL DEFAULT false);
CREATE TABLE public.audit_log(company_id uuid, user_id uuid, event text, "before" jsonb, "after" jsonb);
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role, authenticated;
`;

const A = "11111111-1111-4111-8111-111111111111";
const B = "99999999-9999-4999-8999-999999999999";
const MEMBER_A = "22222222-2222-4222-8222-222222222222";
const MEMBER_B = "44444444-4444-4444-8444-444444444444";
const STRANGER = "55555555-5555-4555-8555-555555555555";
const T = "aaaaaaaa-0000-4000-8000-000000000001";
const TB = "bbbbbbbb-0000-4000-8000-000000000001";
const WARNING = JSON.stringify(["Belopp som inte finns i kalkylen: 6000 kr"]).replaceAll("'", "''");

let db: PGlite;
async function as<R = Record<string, unknown>>(who: string, query: string): Promise<R[] | string> {
  const role = who === "service" ? "SET ROLE service_role" : who === "anon" ? "SET ROLE anon" : `SET ROLE authenticated; SELECT set_config('t.uid','${who}',false)`;
  await db.exec(role);
  try { return (await db.query<R>(query)).rows; }
  catch (e) { await db.exec("ROLLBACK").catch(() => undefined); return (e as Error).message; }
  finally { await db.exec("RESET ROLE; SELECT set_config('t.uid','',false)"); }
}
/** A draft that waits for review: the AI's text, unedited, with a warning. */
const waitingDraft = (thread = T, text = "Hej, det blir 6000 kr.") =>
  db.exec(`INSERT INTO public.drafts(company_id,thread_id,channel,text,edited,warnings,needs_review) VALUES ('${A}','${thread}','email','${text}',false,'${WARNING}'::jsonb,true)`);
const clear = () => db.exec("DELETE FROM public.drafts; DELETE FROM public.messages; DELETE FROM public.audit_log;");
/** What the send returned: the new message's id, or the database's error text. */
const send = async (who: string, fn: "estim_prepare_send" | "estim_prepare_send_reviewed", thread = T): Promise<string | null> => {
  const rows = await as<{ send: string | null }>(who, `SELECT public.${fn}('${thread}') AS send`);
  return Array.isArray(rows) ? rows[0]?.send ?? null : rows;
};
const UUID = /^[0-9a-f-]{36}$/;

describe("send with warnings (docs/channels/send-with-warnings.sql)", () => {
  beforeEach(async () => {
    db = new PGlite();
    await db.exec(SCHEMA);
    await db.exec(PREPARE);
    await db.exec(`INSERT INTO public.companies(id) VALUES ('${A}'),('${B}');
      INSERT INTO public.company_members(user_id,company_id,role) VALUES ('${MEMBER_A}','${A}','ägare'),('${MEMBER_B}','${B}','ägare');
      INSERT INTO public.threads(id,company_id) VALUES ('${T}','${A}'),('${TB}','${B}');`);
    await db.exec(sql);
  });

  it("leaves estim_prepare_send as it is: a draft that waits for review is refused until a person edits it", async () => {
    await waitingDraft();
    expect(await send(MEMBER_A, "estim_prepare_send")).toBe("Draft required");
    await db.exec("UPDATE public.drafts SET edited = true");
    expect(await send(MEMBER_A, "estim_prepare_send")).toMatch(UUID);
    await clear();
    await db.exec(`INSERT INTO public.drafts(company_id,thread_id,channel,text,needs_review) VALUES ('${A}','${T}','email','',false)`);
    expect(await send(MEMBER_A, "estim_prepare_send")).toBe("Draft required");
  });

  it("lets a signed-in person send the waiting draft, recorded as an approval with warnings", async () => {
    await waitingDraft();
    const mid = await send(MEMBER_A, "estim_prepare_send_reviewed");
    expect(mid).toMatch(UUID);
    expect(await db.query('SELECT "from", channel, text, approved_by, delivery_status FROM public.messages WHERE id = $1', [mid])).toMatchObject({
      rows: [{ from: "vv", channel: "email", text: "Hej, det blir 6000 kr.", approved_by: MEMBER_A, delivery_status: "sending" }],
    });
    expect(await db.query('SELECT company_id, user_id, event, "after" FROM public.audit_log')).toMatchObject({
      rows: [{ company_id: A, user_id: MEMBER_A, event: "Svar godkänt", after: { thread_id: T, message_id: mid, delivered: false, with_warnings: true } }],
    });
  });

  it("records an approval without warnings for a draft that has none", async () => {
    await db.exec(`INSERT INTO public.drafts(company_id,thread_id,channel,text,needs_review) VALUES ('${A}','${T}','email','Hej!',false)`);
    await send(MEMBER_A, "estim_prepare_send_reviewed");
    expect((await db.query<{ w: boolean }>('SELECT "after"->>\'with_warnings\' AS w FROM public.audit_log')).rows).toEqual([{ w: "false" }]);
  });

  it("is for a signed-in person only: the service role and anon cannot call it", async () => {
    await waitingDraft();
    for (const who of ["service", "anon"]) {
      expect(await send(who, "estim_prepare_send_reviewed")).toContain("permission denied for function estim_prepare_send_reviewed");
    }
    // The service role keeps today's function, which refuses it too: it is nobody's signed-in member, so it has no company.
    expect(await send("service", "estim_prepare_send")).toBe("Not allowed");
  });

  it("is for the company's own conversations only", async () => {
    await waitingDraft();
    expect(await send(MEMBER_B, "estim_prepare_send_reviewed")).toBe("Not allowed");
    expect(await send(STRANGER, "estim_prepare_send_reviewed")).toBe("Not allowed");
    expect(await send(STRANGER, "estim_prepare_send")).toBe("Not allowed");
    expect((await db.query("SELECT count(*)::int AS n FROM public.messages")).rows).toEqual([{ n: 0 }]);
  });

  it("keeps the other refusals of the ordinary send", async () => {
    await waitingDraft(T, "  ");
    expect(await send(MEMBER_A, "estim_prepare_send_reviewed")).toBe("Draft required");
    await clear();
    await waitingDraft();
    await db.exec(`INSERT INTO public.messages(company_id,thread_id,"from",text,delivery_status) VALUES ('${A}','${T}','vv','ett gammalt svar','sending')`);
    expect(await send(MEMBER_A, "estim_prepare_send_reviewed")).toBe("Already sending");
  });

  it("adds one function and changes no existing one; it can be applied again and rolled back", async () => {
    expect(sql.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(1);
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.estim_prepare_send_reviewed(");
    for (const name of ["estim_prepare_auto_send", "estim_channel_autoreply_prepare_send", "CREATE POLICY", "CREATE TABLE", "ALTER TABLE"]) expect(sql).not.toContain(name);
    await db.exec(sql);
    expect((await db.query("SELECT to_regproc('public.estim_prepare_send_reviewed') IS NOT NULL AS v")).rows).toEqual([{ v: true }]);
    await db.exec(undo);
    await db.exec(undo);
    expect((await db.query("SELECT to_regproc('public.estim_prepare_send_reviewed') IS NULL AS v")).rows).toEqual([{ v: true }]);
    await waitingDraft();
    expect(await send(MEMBER_A, "estim_prepare_send")).toBe("Draft required");
  });
});
