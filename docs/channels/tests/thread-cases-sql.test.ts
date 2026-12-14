// Real PostgreSQL (PGlite) checks of docs/channels/thread-cases.sql: cases stay within their company, a completed
// case never receives, a follow-up on a won case keeps 'vunnen', add-ons need an open won parent, and the rollback
// removes everything. Synthetic data only: two companies with one member each.
// Kept outside default discovery until the SQL is applied; it then moves to src/test and runs with `bun run test`.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const file = (path: string) => readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n");
const sql = file("docs/channels/thread-cases.sql");
const undo = file("docs/channels/thread-cases-rollback.sql");

// A minimal copy of the tables the functions touch, with production's columns and constraints that matter here.
const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('t.uid', true),'')::uuid $$;
CREATE TABLE public.companies(id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true);
CREATE TABLE public.company_members(user_id uuid UNIQUE, company_id uuid, role text);
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT m.company_id FROM public.company_members m JOIN public.companies c ON c.id=m.company_id AND c.active WHERE m.user_id=auth.uid() $$;
CREATE TABLE public.threads(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id), channel text NOT NULL,
  status text NOT NULL DEFAULT 'svar' CHECK(status IN ('analys','svar','ai','skickad','oppnad','bokat','vunnen')), read boolean NOT NULL DEFAULT true,
  last_message_at timestamptz NOT NULL DEFAULT now(), last_customer_wa_at timestamptz, UNIQUE(company_id,id));
CREATE TABLE public.messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, thread_id uuid NOT NULL, "from" text NOT NULL, channel text,
  text text NOT NULL, provider_message_id text, rfc_message_id text, in_reply_to text, email_subject text, sent_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(company_id,thread_id) REFERENCES public.threads(company_id,id));
CREATE TABLE public.drafts(company_id uuid NOT NULL, thread_id uuid NOT NULL UNIQUE, channel text NOT NULL, text text NOT NULL DEFAULT '',
  edited boolean NOT NULL DEFAULT false, needs_review boolean NOT NULL DEFAULT true);
CREATE TABLE public.ai_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, thread_id uuid NOT NULL REFERENCES public.threads(id),
  interpret boolean NOT NULL DEFAULT true);
CREATE TABLE public.audit_log(company_id uuid, user_id uuid, event text, "after" jsonb);
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
`;

const A = "11111111-1111-4111-8111-111111111111";
const B = "99999999-9999-4999-8999-999999999999";
const MEMBER_A = "22222222-2222-4222-8222-222222222222";
const MEMBER_B = "44444444-4444-4444-8444-444444444444";
const WON = "aaaaaaaa-0000-4000-8000-000000000001";
const OPEN = "aaaaaaaa-0000-4000-8000-000000000002";
const ADDON = "aaaaaaaa-0000-4000-8000-000000000003";
const WA_WON = "aaaaaaaa-0000-4000-8000-000000000004";
const B_WON = "bbbbbbbb-0000-4000-8000-000000000001";

let db: PGlite;
/** Runs one statement as a role (a signed-in member, the server or anon); returns the rows or the refusal. */
async function as<T = Record<string, unknown>>(who: string, query: string): Promise<T[] | string> {
  const role = who === "service" ? "SET ROLE service_role" : who === "anon" ? "SET ROLE anon" : `SET ROLE authenticated; SELECT set_config('t.uid','${who}',false)`;
  await db.exec(role);
  try { return (await db.query<T>(query)).rows; }
  catch (e) { return (e as Error).message; }
  finally { await db.exec("RESET ROLE; SELECT set_config('t.uid','',false)"); }
}
const one = async <T>(query: string) => (await db.query<{ v: T }>(query)).rows[0]!.v;
const msg = (text: string, extra = "") => `jsonb_build_object('text','${text}'${extra})`;

beforeEach(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(`
    INSERT INTO public.companies(id) VALUES ('${A}'), ('${B}');
    INSERT INTO public.company_members VALUES ('${MEMBER_A}','${A}','owner'), ('${MEMBER_B}','${B}','owner');
    INSERT INTO public.threads(id, company_id, channel, status) VALUES
      ('${WON}','${A}','email','vunnen'), ('${OPEN}','${A}','email','svar'), ('${ADDON}','${A}','email','analys'),
      ('${WA_WON}','${A}','wa','vunnen'), ('${B_WON}','${B}','email','vunnen');
    INSERT INTO public.drafts(company_id, thread_id, channel, text, edited, needs_review) VALUES ('${A}','${WON}','email','Gammalt utkast',true,false);
  `);
  await db.exec(sql);
});

describe("the proposal", () => {
  it("adds only new objects and its rollback removes them all", async () => {
    expect(sql).not.toMatch(/ALTER TABLE public\.(threads|messages|quotes|drafts|ai_jobs|companies)\b/);
    expect(sql).not.toMatch(/CREATE OR REPLACE FUNCTION public\.(estim_receive|estim_receive_email|estim_quote|estim_job_quote)\(/);
    await db.exec(undo);
    expect(await one<number>(`SELECT count(*)::int AS v FROM pg_proc WHERE proname LIKE 'estim_case_%'`)).toBe(0);
    expect(await one<string | null>(`SELECT to_regclass('public.thread_cases')::text AS v`)).toBeNull();
    await db.exec(sql);
    expect(await one<number>(`SELECT count(*)::int AS v FROM pg_proc WHERE proname LIKE 'estim_case_%'`)).toBe(3);
  });

  it("keeps add-ons on ordinary numbers: a '1002-T1' number would break max(nr::bigint) for the whole company", async () => {
    expect(await as("service", `SELECT max(nr::bigint) FROM (VALUES ('1002'), ('1002-T1')) q(nr)`)).toMatch(/invalid input syntax/);
  });
});

describe("tenant isolation", () => {
  it("a member reads only the company's cases and cannot write them directly", async () => {
    await as("service", `SELECT public.estim_case_route('${A}','${ADDON}','${WON}','tillagg','rule',0.9)`);
    await as(MEMBER_B, `SELECT public.estim_case_complete('${B_WON}')`);
    expect(await as<{ thread_id: string }>(MEMBER_A, `SELECT thread_id FROM public.thread_cases`)).toEqual([{ thread_id: ADDON }]);
    expect(await as<{ thread_id: string }>(MEMBER_B, `SELECT thread_id FROM public.thread_cases`)).toEqual([{ thread_id: B_WON }]);
    expect(await as(MEMBER_A, `INSERT INTO public.thread_cases(thread_id, company_id) VALUES ('${OPEN}','${A}')`)).toMatch(/permission denied/);
    expect(await as(MEMBER_A, `UPDATE public.thread_cases SET kind = 'huvud'`)).toMatch(/permission denied/);
    expect(await as("anon", `SELECT * FROM public.thread_cases`)).toMatch(/permission denied/);
  });

  it("routing and receiving are server-only and never cross companies", async () => {
    expect(await as(MEMBER_A, `SELECT public.estim_case_route('${A}','${ADDON}','${WON}','tillagg','rule',0.9)`)).toMatch(/permission denied/);
    expect(await as(MEMBER_A, `SELECT public.estim_case_receive('${A}',${msg("Hej")},'${OPEN}','join')`)).toMatch(/permission denied/);
    expect(await as("service", `SELECT public.estim_case_route('${B}','${ADDON}','${WON}','tillagg','rule',0.9)`)).toMatch(/Not allowed/);
    expect(await as("service", `SELECT public.estim_case_route('${A}','${ADDON}','${B_WON}','tillagg','rule',0.9)`)).toMatch(/Not allowed/);
    expect(await as("service", `SELECT public.estim_case_receive('${A}',${msg("Hej")},'${B_WON}','keep_status')`)).toMatch(/Not allowed/);
    // The table itself refuses a link to another company's thread, whoever writes it.
    expect(await as("service", `INSERT INTO public.thread_cases(thread_id, company_id, kind, parent_thread_id) VALUES ('${ADDON}','${A}','tillagg','${B_WON}')`)).toMatch(/foreign key/);
  });

  it("a member completes only the company's won cases", async () => {
    expect(await as(MEMBER_B, `SELECT public.estim_case_complete('${WON}')`)).toMatch(/Not allowed/);
    expect(await as("anon", `SELECT public.estim_case_complete('${WON}')`)).toMatch(/permission denied/);
    expect(await as(MEMBER_A, `SELECT public.estim_case_complete('${OPEN}')`)).toMatch(/Not won/);
  });
});

describe("a won case", () => {
  it("keeps 'vunnen' when a follow-up arrives, shows as unread and gets a fresh draft and AI job", async () => {
    const r = await as<{ v: { duplicate: boolean } }>("service", `SELECT public.estim_case_receive('${A}',${msg("När kommer ni?", ",'provider_message_id','m1'")},'${WON}','keep_status') AS v`);
    expect(r).toEqual([{ v: expect.objectContaining({ id: WON, duplicate: false }) }]);
    expect(await db.query(`SELECT status, read FROM public.threads WHERE id = '${WON}'`)).toMatchObject({ rows: [{ status: "vunnen", read: false }] });
    expect(await db.query(`SELECT text, edited, needs_review FROM public.drafts WHERE thread_id = '${WON}'`)).toMatchObject({ rows: [{ text: "", edited: false, needs_review: true }] });
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.ai_jobs WHERE thread_id = '${WON}' AND NOT interpret`)).toBe(1);
    expect(await as("service", `SELECT public.estim_case_receive('${A}',${msg("När kommer ni?", ",'provider_message_id','m1'")},'${WON}','keep_status') AS v`))
      .toEqual([{ v: { duplicate: true } }]);
  });

  it("refuses the wrong mode, so a won case is never joined as open and an open one never kept", async () => {
    expect(await as("service", `SELECT public.estim_case_receive('${A}',${msg("Hej")},'${WON}','join')`)).toMatch(/Wrong mode/);
    expect(await as("service", `SELECT public.estim_case_receive('${A}',${msg("Hej")},'${OPEN}','keep_status')`)).toMatch(/Wrong mode/);
    expect(await as("service", `SELECT public.estim_case_receive('${A}',${msg("Hej", ",'channel','wa'")},'${WON}','keep_status')`)).toMatch(/Invalid message/);
    expect(await as("service", `SELECT public.estim_case_receive('${A}',${msg("")},'${OPEN}','join')`)).toMatch(/Invalid message/);
  });

  it("works for any channel: a WhatsApp follow-up updates the WhatsApp time", async () => {
    await as("service", `SELECT public.estim_case_receive('${A}',${msg("Tack!", ",'sent_at','2026-12-14T10:00:00Z'")},'${WA_WON}','keep_status')`);
    expect(await db.query(`SELECT status, last_customer_wa_at FROM public.threads WHERE id = '${WA_WON}'`))
      .toMatchObject({ rows: [{ status: "vunnen", last_customer_wa_at: new Date("2026-12-14T10:00:00Z") }] });
  });

  it("joins an open case as the receive functions do", async () => {
    await as("service", `SELECT public.estim_case_receive('${A}',${msg("Fyra uttag till")},'${OPEN}','join')`);
    expect(await db.query(`SELECT status, read FROM public.threads WHERE id = '${OPEN}'`)).toMatchObject({ rows: [{ status: "analys", read: false }] });
  });
});

describe("a completed case", () => {
  it("is completed once, by a member, with an audit line", async () => {
    expect(await as<{ v: { already: boolean } }>(MEMBER_A, `SELECT public.estim_case_complete('${WON}') AS v`)).toEqual([{ v: expect.objectContaining({ already: false }) }]);
    expect(await as<{ v: { already: boolean } }>(MEMBER_A, `SELECT public.estim_case_complete('${WON}') AS v`)).toEqual([{ v: expect.objectContaining({ already: true }) }]);
    expect(await db.query(`SELECT completed_by, routed_by FROM public.thread_cases WHERE thread_id = '${WON}'`)).toMatchObject({ rows: [{ completed_by: MEMBER_A, routed_by: "person" }] });
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.audit_log WHERE event = 'Ärende avslutat'`)).toBe(1);
  });

  it("never receives, is never re-routed and takes no add-on", async () => {
    await as(MEMBER_A, `SELECT public.estim_case_complete('${WON}')`);
    expect(await as("service", `SELECT public.estim_case_receive('${A}',${msg("En sak till")},'${WON}','keep_status')`)).toMatch(/Case completed/);
    expect(await as("service", `SELECT public.estim_case_route('${A}','${WON}','${OPEN}','uppfoljning','rule',1)`)).toMatch(/Case completed/);
    expect(await as("service", `SELECT public.estim_case_route('${A}','${ADDON}','${WON}','tillagg','rule',1)`)).toMatch(/Parent not open and won/);
    // A new job about it is linked instead.
    expect(await as("service", `SELECT public.estim_case_route('${A}','${ADDON}','${WON}','uppfoljning','ai',0.8) AS v`)).toEqual([{ v: { thread_id: ADDON, kind: "uppfoljning" } }]);
    expect(await db.query(`SELECT related_thread_id, parent_thread_id FROM public.thread_cases WHERE thread_id = '${ADDON}'`)).toMatchObject({ rows: [{ related_thread_id: WON, parent_thread_id: null }] });
  });
});

describe("routing", () => {
  it("links an add-on to an open won parent and validates its input", async () => {
    expect(await as("service", `SELECT public.estim_case_route('${A}','${ADDON}','${OPEN}','tillagg','rule',0.9)`)).toMatch(/Parent not open and won/);
    expect(await as("service", `SELECT public.estim_case_route('${A}','${ADDON}','${WON}','tillagg','rule',0.9)`)).toEqual([{ estim_case_route: { thread_id: ADDON, kind: "tillagg" } }]);
    for (const bad of [`'${WON}','huvud','rule',0.5`, `NULL,'tillagg','rule',0.5`, `'${WON}','tillagg','gissning',0.5`, `'${WON}','tillagg','rule',2`, `'${ADDON}','uppfoljning','rule',0.5`]) {
      expect(await as("service", `SELECT public.estim_case_route('${A}','${ADDON}',${bad})`)).toMatch(/Invalid case/);
    }
  });

  it("drops a link when the linked thread is deleted, and the row with its own thread", async () => {
    await as("service", `SELECT public.estim_case_route('${A}','${ADDON}','${WON}','tillagg','rule',0.9)`);
    await db.exec(`DELETE FROM public.drafts WHERE thread_id = '${WON}'; DELETE FROM public.threads WHERE id = '${WON}'`);
    expect(await db.query(`SELECT parent_thread_id FROM public.thread_cases WHERE thread_id = '${ADDON}'`)).toMatchObject({ rows: [{ parent_thread_id: null }] });
    await db.exec(`DELETE FROM public.threads WHERE id = '${ADDON}'`);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.thread_cases`)).toBe(0);
  });
});
