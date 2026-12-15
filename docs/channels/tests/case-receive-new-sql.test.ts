// Real PostgreSQL (PGlite) checks of docs/channels/case-receive-new.sql on top of thread-cases.sql and
// case-conversations.sql: a message becomes a new case in an existing case's conversation (any channel, here a
// WhatsApp chat), and a linked case's AI job is bound to the linked message in the same transaction. Synthetic data
// only. Kept outside default discovery until the SQL is applied (`bun run test:channel-proposals`).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const file = (path: string) => readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n");
const sql = file("docs/channels/case-receive-new.sql");
const undo = file("docs/channels/case-receive-new-rollback.sql");

const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('t.uid', true),'')::uuid $$;
CREATE TABLE public.companies(id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true);
CREATE TABLE public.company_members(user_id uuid UNIQUE, company_id uuid, role text);
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT m.company_id FROM public.company_members m JOIN public.companies c ON c.id=m.company_id AND c.active WHERE m.user_id=auth.uid() $$;
CREATE TABLE public.threads(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id),
  customer_id uuid NOT NULL, job text NOT NULL DEFAULT 'Jobb', place text, channel text NOT NULL,
  status text NOT NULL DEFAULT 'svar' CHECK(status IN ('analys','svar','ai','skickad','oppnad','bokat','vunnen')),
  read boolean NOT NULL DEFAULT true, autopilot boolean NOT NULL DEFAULT false, whatsapp_auto_override boolean,
  last_message_at timestamptz NOT NULL DEFAULT now(), last_customer_wa_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now(),
  suggested_merge_thread_id uuid REFERENCES public.threads(id) ON DELETE SET NULL, UNIQUE(company_id,id));
CREATE TABLE public.messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, thread_id uuid NOT NULL, "from" text NOT NULL, channel text,
  text text NOT NULL, provider_message_id text, rfc_message_id text, in_reply_to text, email_subject text, delivery_status text,
  sent_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(company_id,thread_id) REFERENCES public.threads(company_id,id));
CREATE TABLE public.drafts(company_id uuid NOT NULL, thread_id uuid NOT NULL UNIQUE, channel text NOT NULL, text text NOT NULL DEFAULT '',
  edited boolean NOT NULL DEFAULT false, needs_review boolean NOT NULL DEFAULT true, warnings jsonb NOT NULL DEFAULT '[]');
CREATE TABLE public.ai_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, thread_id uuid NOT NULL REFERENCES public.threads(id),
  interpret boolean NOT NULL DEFAULT true, state text NOT NULL DEFAULT 'queued', incoming_message_id uuid);
-- Like production's insert trigger: a new job points at its thread's latest customer message.
CREATE FUNCTION public.latest_incoming() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  NEW.incoming_message_id := (SELECT id FROM public.messages WHERE thread_id = NEW.thread_id AND "from" = 'kund' ORDER BY created_at DESC LIMIT 1);
  RETURN NEW; END $$;
CREATE TRIGGER latest_incoming BEFORE INSERT ON public.ai_jobs FOR EACH ROW EXECUTE FUNCTION public.latest_incoming();
CREATE TABLE public.company_document_deliveries(company_id uuid, thread_id uuid, message_id uuid);
CREATE TABLE public.quotes(company_id uuid, thread_id uuid, status text);
CREATE TABLE public.samtal_calls(thread_id uuid);
CREATE TABLE public.sent_quotes(thread_id uuid NOT NULL);
CREATE TABLE public.channel_autoreply_jobs(thread_id uuid NOT NULL REFERENCES public.threads(id) ON DELETE CASCADE, status text NOT NULL DEFAULT 'pending');
CREATE TABLE public.audit_log(company_id uuid, user_id uuid, event text, "after" jsonb);
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
`;

const A = "11111111-1111-4111-8111-111111111111";
const B = "99999999-9999-4999-8999-999999999999";
const MEMBER_A = "22222222-2222-4222-8222-222222222222";
const ANNA = "cccccccc-0000-4000-8000-000000000001";
const CHAT = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER = "aaaaaaaa-0000-4000-8000-000000000002";
const OLD_MSG = "dddddddd-0000-4000-8000-000000000001";

let db: PGlite;
async function as<T = Record<string, unknown>>(who: string, query: string): Promise<T[] | string> {
  const role = who === "service" ? "SET ROLE service_role" : who === "anon" ? "SET ROLE anon" : `SET ROLE authenticated; SELECT set_config('t.uid','${who}',false)`;
  await db.exec(role);
  try { return (await db.query<T>(query)).rows; }
  catch (e) { return (e as Error).message; }
  finally { await db.exec("RESET ROLE; SELECT set_config('t.uid','',false)"); }
}
const one = async <T>(query: string) => (await db.query<{ v: T }>(query)).rows[0]!.v;
const receiveNew = (text: string, extra = "", company = A, anchor = CHAT) =>
  as<{ v: { id: string; job_id: string; duplicate: boolean } }>("service",
    `SELECT public.estim_case_receive_new('${company}', jsonb_build_object('text','${text}'${extra}), '${anchor}') AS v`);

beforeEach(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(`
    INSERT INTO public.companies(id) VALUES ('${A}'), ('${B}');
    INSERT INTO public.company_members VALUES ('${MEMBER_A}','${A}','ägare');
    INSERT INTO public.threads(id, company_id, customer_id, channel, status, job) VALUES
      ('${CHAT}','${A}','${ANNA}','wa','skickad','Uttag i köket'), ('${OTHER}','${A}','${ANNA}','wa','svar','Garaget');
    INSERT INTO public.messages(id, company_id, thread_id, "from", channel, text, created_at) VALUES
      ('${OLD_MSG}','${A}','${CHAT}','kund','wa','Hur blir det med uttagen?', now() - interval '1 day');
    INSERT INTO public.drafts(company_id, thread_id, channel, text) VALUES ('${A}','${CHAT}','wa','Gammalt AI-utkast');
  `);
  await db.exec(file("docs/channels/thread-cases.sql"));
  await db.exec(file("docs/channels/case-conversations.sql"));
  await db.exec(sql);
});

describe("the proposal", () => {
  it("adds only two new functions and its rollback removes them", async () => {
    expect(sql).not.toMatch(/ALTER TABLE|CREATE TABLE|CREATE TRIGGER|CREATE POLICY/);
    const ours = `SELECT count(*)::int AS v FROM pg_proc WHERE proname IN ('estim_case_receive_new','estim_case_queue_job')`;
    expect(await one<number>(ours)).toBe(2);
    await db.exec(undo);
    expect(await one<number>(ours)).toBe(0);
    await db.exec(sql);
    await db.exec(sql);
    expect(await one<number>(ours)).toBe(2);
  });

  it("is server-only and never crosses companies", async () => {
    expect(await as(MEMBER_A, `SELECT public.estim_case_receive_new('${A}', jsonb_build_object('text','Hej'), '${CHAT}')`)).toMatch(/permission denied/);
    expect(await as(MEMBER_A, `SELECT public.estim_case_queue_job('${A}','${CHAT}','${OLD_MSG}')`)).toMatch(/permission denied/);
    expect(await receiveNew("Hej", "", B)).toMatch(/Not allowed/);
  });
});

describe("a new case in a WhatsApp chat", () => {
  it("stores the message as a new case of the same customer and channel, in the anchor's conversation", async () => {
    const r = await receiveNew("Vi vill också ha laddbox i garaget", ",'provider_message_id','wamid.1','sent_at','2026-12-15T09:00:00Z'");
    const v = (r as { v: { id: string; job_id: string; duplicate: boolean } }[])[0]!.v;
    expect(v.duplicate).toBe(false);
    expect(await db.query(`SELECT customer_id, channel, status, read, job, last_customer_wa_at FROM public.threads WHERE id = '${v.id}'`)).toMatchObject({
      rows: [{ customer_id: ANNA, channel: "wa", status: "analys", read: false, job: "Ny förfrågan", last_customer_wa_at: new Date("2026-12-15T09:00:00Z") }],
    });
    expect(await one<string>(`SELECT conversation_id::text AS v FROM public.case_conversations WHERE thread_id = '${v.id}'`)).toBe(CHAT);
    expect(await one<string>(`SELECT channel AS v FROM public.drafts WHERE thread_id = '${v.id}'`)).toBe("wa");
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.ai_jobs WHERE id = '${v.job_id}' AND thread_id = '${v.id}' AND interpret`)).toBe(1);
    // The anchor case is untouched: status, draft and messages.
    expect(await db.query(`SELECT status FROM public.threads WHERE id = '${CHAT}'`)).toMatchObject({ rows: [{ status: "skickad" }] });
    expect(await one<string>(`SELECT text AS v FROM public.drafts WHERE thread_id = '${CHAT}'`)).toBe("Gammalt AI-utkast");
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.messages WHERE thread_id = '${CHAT}'`)).toBe(1);
  });

  it("refuses a duplicate, another channel and an empty message", async () => {
    await receiveNew("Laddbox", ",'provider_message_id','wamid.1'");
    expect(await receiveNew("Laddbox", ",'provider_message_id','wamid.1'")).toEqual([{ v: { duplicate: true } }]);
    expect(await receiveNew("Laddbox", ",'channel','email'")).toMatch(/Invalid message/);
    expect(await receiveNew("  ")).toMatch(/Invalid message/);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.threads`)).toBe(3);
  });
});

describe("a linked case's AI job", () => {
  it("is bound to the linked message itself, never to the case's own older message", async () => {
    await as("service", `SELECT public.estim_case_conversation_join('${A}','${OTHER}','${CHAT}')`);
    const r = await receiveNew("Laddbox i garaget, och hur blir det med uttagen?");
    const newId = (r as { v: { id: string } }[])[0]!.v.id;
    const mid = await one<string>(`SELECT id::text AS v FROM public.messages WHERE thread_id = '${newId}'`);
    await as("service", `SELECT public.estim_case_link_message('${A}','${mid}','${CHAT}',ARRAY['hur blir det med uttagen?'])`);
    const q = await as<{ v: { job_id: string } }>("service", `SELECT public.estim_case_queue_job('${A}','${CHAT}','${mid}') AS v`);
    const jid = (q as { v: { job_id: string } }[])[0]!.v.job_id;
    expect(await db.query(`SELECT thread_id, incoming_message_id, interpret, state FROM public.ai_jobs WHERE id = '${jid}'`)).toMatchObject({
      rows: [{ thread_id: CHAT, incoming_message_id: mid, interpret: true, state: "queued" }],
    });
    expect(await db.query(`SELECT read FROM public.threads WHERE id = '${CHAT}'`)).toMatchObject({ rows: [{ read: false }] });
  });

  it("is refused without a link, for a completed case and across companies", async () => {
    expect(await as("service", `SELECT public.estim_case_queue_job('${A}','${CHAT}','${OLD_MSG}')`)).toMatch(/Not linked/);
    expect(await as("service", `SELECT public.estim_case_queue_job('${B}','${CHAT}','${OLD_MSG}')`)).toMatch(/Not allowed/);
    const r = await receiveNew("Och uttagen?");
    const newId = (r as { v: { id: string } }[])[0]!.v.id;
    const mid = await one<string>(`SELECT id::text AS v FROM public.messages WHERE thread_id = '${newId}'`);
    await as("service", `SELECT public.estim_case_link_message('${A}','${mid}','${CHAT}',ARRAY['uttagen'])`);
    await db.exec(`UPDATE public.threads SET status = 'vunnen' WHERE id = '${CHAT}'`);
    await as(MEMBER_A, `SELECT public.estim_case_complete('${CHAT}')`);
    expect(await as("service", `SELECT public.estim_case_queue_job('${A}','${CHAT}','${mid}')`)).toMatch(/Case completed/);
  });
});
