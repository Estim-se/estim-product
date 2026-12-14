// Real PostgreSQL (PGlite) checks of docs/channels/case-conversations.sql: cases of one mail thread form one
// conversation, a customer message can concern several cases of it (with the customer's own words), a member can
// move, relink or split off one message at a time, and a new job after a sent quote waits for the craftsman's choice.
// Nothing names a channel: the same rules hold for a WhatsApp conversation. Everything stays within its company and
// the rollback removes it all.
// Synthetic data only. Kept outside default discovery until the SQL is applied (`bun run test:channel-proposals`).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const file = (path: string) => readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n");
const sql = file("docs/channels/case-conversations.sql");
const undo = file("docs/channels/case-conversations-rollback.sql");
const threadCases = file("docs/channels/thread-cases.sql");

// A minimal copy of the tables the functions touch, with production's columns and constraints that matter here.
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
  last_message_at timestamptz NOT NULL DEFAULT now(), last_customer_wa_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now() - interval '1 hour',
  suggested_merge_thread_id uuid REFERENCES public.threads(id) ON DELETE SET NULL, UNIQUE(company_id,id));
CREATE TABLE public.messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, thread_id uuid NOT NULL, "from" text NOT NULL, channel text,
  text text NOT NULL, provider_message_id text, rfc_message_id text, in_reply_to text, email_subject text, delivery_status text,
  sent_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(company_id,thread_id) REFERENCES public.threads(company_id,id));
CREATE TABLE public.drafts(company_id uuid NOT NULL, thread_id uuid NOT NULL UNIQUE, channel text NOT NULL, text text NOT NULL DEFAULT '',
  edited boolean NOT NULL DEFAULT false, needs_review boolean NOT NULL DEFAULT true, warnings jsonb NOT NULL DEFAULT '[]');
CREATE TABLE public.ai_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, thread_id uuid NOT NULL REFERENCES public.threads(id),
  interpret boolean NOT NULL DEFAULT true, state text NOT NULL DEFAULT 'queued', incoming_message_id uuid);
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
const MEMBER_B = "44444444-4444-4444-8444-444444444444";
const ANNA = "cccccccc-0000-4000-8000-000000000001";
const PER = "cccccccc-0000-4000-8000-000000000002";
const BO = "cccccccc-0000-4000-8000-000000000003";
// Company A, Anna's mail thread: the laddbox job (won) and the bathroom lighting job, written in the same mail thread.
const LADDBOX = "aaaaaaaa-0000-4000-8000-000000000001";
const BELYSNING = "aaaaaaaa-0000-4000-8000-000000000002";
const NYTT = "aaaaaaaa-0000-4000-8000-000000000003";
const ANNA_WA = "aaaaaaaa-0000-4000-8000-000000000004";
const PER_MAIL = "aaaaaaaa-0000-4000-8000-000000000005";
const B_MAIL = "bbbbbbbb-0000-4000-8000-000000000001";
const SVAR = "dddddddd-0000-4000-8000-000000000001";
const FRAGA = "dddddddd-0000-4000-8000-000000000002";
const FIRMA = "dddddddd-0000-4000-8000-000000000003";
const B_MSG = "dddddddd-0000-4000-8000-000000000004";
const SVAR_TEXT = "Kan du ge info om vad ni använder för märke på laddbox? Jag tänker mig 5 spotlights.";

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
const join = (tid: string, anchor: string, company = A) => as("service", `SELECT public.estim_case_conversation_join('${company}','${tid}','${anchor}') AS v`);
const link = (mid: string, tid: string, evidence: string[], company = A) =>
  as("service", `SELECT public.estim_case_link_message('${company}','${mid}','${tid}',ARRAY[${evidence.map(e => `'${e.replace(/'/g, "''")}'`).join(",")}]::text[]) AS v`);

beforeEach(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(`
    INSERT INTO public.companies(id) VALUES ('${A}'), ('${B}');
    INSERT INTO public.company_members VALUES ('${MEMBER_A}','${A}','ägare'), ('${MEMBER_B}','${B}','ägare');
    INSERT INTO public.threads(id, company_id, customer_id, channel, status, job) VALUES
      ('${LADDBOX}','${A}','${ANNA}','email','vunnen','Uttag och laddbox'), ('${BELYSNING}','${A}','${ANNA}','email','svar','Belysning i badrummet'),
      ('${NYTT}','${A}','${ANNA}','email','analys','Altanbelysning'), ('${ANNA_WA}','${A}','${ANNA}','wa','svar','Uttag'),
      ('${PER_MAIL}','${A}','${PER}','email','svar','Spotlights'), ('${B_MAIL}','${B}','${BO}','email','svar','Laddbox');
    INSERT INTO public.messages(id, company_id, thread_id, "from", channel, text, sent_at) VALUES
      ('${FRAGA}','${A}','${BELYSNING}','kund','email','Vi vill också ha ny belysning i badrummet, men det är ett separat jobb.','2026-12-14T23:09:00Z'),
      ('${FIRMA}','${A}','${BELYSNING}','firma','email','Hur många spotlights?','2026-12-14T23:16:00Z'),
      ('${SVAR}','${A}','${BELYSNING}','kund','email','${SVAR_TEXT}','2026-12-14T23:44:00Z'),
      ('${B_MSG}','${B}','${B_MAIL}','kund','email','Hej','2026-12-14T10:00:00Z');
    INSERT INTO public.ai_jobs(company_id, thread_id, state, incoming_message_id) VALUES ('${A}','${BELYSNING}','done','${SVAR}');
    INSERT INTO public.drafts(company_id, thread_id, channel) VALUES ('${A}','${LADDBOX}','email'), ('${A}','${BELYSNING}','email'), ('${A}','${NYTT}','email');
  `);
  await db.exec(threadCases);
  await db.exec(sql);
});

describe("the proposal", () => {
  it("adds only new objects and its rollback removes them all", async () => {
    expect(sql).not.toMatch(/ALTER TABLE public\.(threads|messages|quotes|drafts|ai_jobs|companies|thread_cases)\b/);
    expect(sql).not.toMatch(/CREATE OR REPLACE FUNCTION public\.(estim_split_thread|estim_merge_email_thread|estim_receive|estim_receive_email|estim_case_receive|estim_case_route|estim_case_complete)\(/);
    // No existing function is called and no channel is named, so the rules are the same for every channel.
    expect(sql).not.toMatch(/estim_split_thread\(|estim_merge_email_thread|'email'|'wa'|'whatsapp'/);
    const ours = `SELECT count(*)::int AS v FROM pg_proc WHERE proname IN ('estim_case_conversation_of','estim_case_conversation_put',
      'estim_case_conversation_join','estim_case_link_check','estim_case_link_message','estim_case_person_link','estim_case_move_message',
      'estim_case_new_from_message','estim_case_merge','estim_case_choice_open','estim_case_choose')`;
    expect(await one<number>(ours)).toBe(11);
    await db.exec(undo);
    expect(await one<number>(ours)).toBe(0);
    for (const table of ["case_conversations", "case_message_links", "case_choices"]) {
      expect(await one<string | null>(`SELECT to_regclass('public.${table}')::text AS v`)).toBeNull();
    }
    // thread_cases is untouched.
    expect(await one<number>(`SELECT count(*)::int AS v FROM pg_proc WHERE proname IN ('estim_case_receive','estim_case_route','estim_case_complete')`)).toBe(3);
    await db.exec(sql);
    await db.exec(sql);
    expect(await one<number>(ours)).toBe(11);
  });
});

describe("tenant isolation", () => {
  it("a member reads only the company's rows and cannot write them directly", async () => {
    await join(BELYSNING, LADDBOX);
    await link(SVAR, LADDBOX, ["Kan du ge info om vad ni använder för märke på laddbox?"]);
    expect(await as<{ thread_id: string }>(MEMBER_A, `SELECT thread_id FROM public.case_conversations ORDER BY thread_id`)).toEqual([{ thread_id: LADDBOX }, { thread_id: BELYSNING }]);
    expect(await as(MEMBER_B, `SELECT thread_id FROM public.case_conversations`)).toEqual([]);
    expect(await as(MEMBER_B, `SELECT thread_id FROM public.case_message_links`)).toEqual([]);
    for (const table of ["case_conversations", "case_message_links", "case_choices"]) {
      expect(await as(MEMBER_A, `DELETE FROM public.${table}`)).toMatch(/permission denied/);
      expect(await as("anon", `SELECT * FROM public.${table}`)).toMatch(/permission denied/);
    }
  });

  it("the server functions refuse members, and nothing crosses companies", async () => {
    expect(await as(MEMBER_A, `SELECT public.estim_case_conversation_join('${A}','${BELYSNING}','${LADDBOX}')`)).toMatch(/permission denied/);
    expect(await as(MEMBER_A, `SELECT public.estim_case_link_message('${A}','${SVAR}','${LADDBOX}',ARRAY['laddbox'])`)).toMatch(/permission denied/);
    expect(await as(MEMBER_A, `SELECT public.estim_case_choice_open('${A}','${NYTT}','${BELYSNING}')`)).toMatch(/permission denied/);
    expect(await join(B_MAIL, LADDBOX)).toMatch(/Not allowed/);
    expect(await join(BELYSNING, LADDBOX, B)).toMatch(/Not allowed/);
    await join(BELYSNING, LADDBOX);
    expect(await link(SVAR, LADDBOX, ["laddbox"], B)).toMatch(/Not allowed/);
    expect(await as(MEMBER_B, `SELECT public.estim_case_person_link('${SVAR}','${LADDBOX}',true)`)).toMatch(/Not allowed/);
    expect(await as(MEMBER_B, `SELECT public.estim_case_move_message('${SVAR}','${LADDBOX}')`)).toMatch(/Not allowed/);
    expect(await as(MEMBER_B, `SELECT public.estim_case_new_from_message('${SVAR}')`)).toMatch(/Not allowed/);
  });
});

describe("a conversation", () => {
  it("groups the cases of one mail thread under the first case's key", async () => {
    expect(await join(BELYSNING, LADDBOX)).toEqual([{ v: { thread_id: BELYSNING, conversation_id: LADDBOX } }]);
    expect(await join(NYTT, BELYSNING)).toEqual([{ v: { thread_id: NYTT, conversation_id: LADDBOX } }]);
    expect(await one<number>(`SELECT count(DISTINCT conversation_id)::int AS v FROM public.case_conversations`)).toBe(1);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.case_conversations`)).toBe(3);
  });

  it("only joins the same customer on the same channel", async () => {
    expect(await join(PER_MAIL, LADDBOX)).toMatch(/Different conversation/);
    expect(await join(ANNA_WA, LADDBOX)).toMatch(/Different conversation/);
    expect(await join(LADDBOX, LADDBOX)).toMatch(/Invalid case/);
  });

  it("keeps its key when the first case is merged away", async () => {
    await join(BELYSNING, LADDBOX);
    await join(NYTT, LADDBOX);
    await db.exec(`DELETE FROM public.drafts WHERE thread_id = '${LADDBOX}'; DELETE FROM public.threads WHERE id = '${LADDBOX}'`);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.case_conversations WHERE conversation_id = '${LADDBOX}'`)).toBe(2);
  });

  it("works the same for a WhatsApp conversation", async () => {
    await db.exec(`INSERT INTO public.threads(id, company_id, customer_id, channel) VALUES ('aaaaaaaa-0000-4000-8000-000000000009','${A}','${ANNA}','wa')`);
    expect(await join("aaaaaaaa-0000-4000-8000-000000000009", ANNA_WA)).toEqual([{ v: { thread_id: "aaaaaaaa-0000-4000-8000-000000000009", conversation_id: ANNA_WA } }]);
  });
});

describe("a new case from one message", () => {
  beforeEach(async () => { await join(BELYSNING, LADDBOX); });

  it("moves only that message (not the ones after it) into a new case of the same conversation", async () => {
    await db.exec(`INSERT INTO public.messages(company_id, thread_id, "from", channel, text, sent_at) VALUES ('${A}','${BELYSNING}','kund','email','Och en sak till om badrummet','2026-12-14T23:50:00Z')`);
    await link(FRAGA, LADDBOX, ["separat jobb"]);
    const r = await as<{ v: { id: string; from_thread_id: string } }>(MEMBER_A, `SELECT public.estim_case_new_from_message('${FRAGA}') AS v`);
    const id = (r as { v: { id: string; from_thread_id: string } }[])[0]!.v.id;
    expect(await one<string>(`SELECT thread_id::text AS v FROM public.messages WHERE id = '${FRAGA}'`)).toBe(id);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.messages WHERE thread_id = '${BELYSNING}'`)).toBe(3);
    expect(await one<string>(`SELECT conversation_id::text AS v FROM public.case_conversations WHERE thread_id = '${id}'`)).toBe(LADDBOX);
    expect(await db.query(`SELECT status, job FROM public.threads WHERE id = '${id}'`)).toMatchObject({ rows: [{ status: "analys", job: "Nytt ärende" }] });
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.ai_jobs WHERE thread_id = '${id}' AND interpret AND incoming_message_id = '${FRAGA}'`)).toBe(1);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.drafts WHERE thread_id = '${id}'`)).toBe(1);
    // Its link to the other case stays.
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.case_message_links WHERE message_id = '${FRAGA}' AND thread_id = '${LADDBOX}'`)).toBe(1);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.audit_log WHERE event = 'Nytt ärende av meddelande'`)).toBe(1);
  });

  it("refuses the firm's messages, the last customer message, a busy case and anon", async () => {
    expect(await as(MEMBER_A, `SELECT public.estim_case_new_from_message('${FIRMA}')`)).toMatch(/Not allowed/);
    await as(MEMBER_A, `SELECT public.estim_case_new_from_message('${SVAR}')`);
    await db.exec(`UPDATE public.ai_jobs SET state = 'done'`);
    expect(await as(MEMBER_A, `SELECT public.estim_case_new_from_message('${FRAGA}')`)).toMatch(/Nothing to split/);
    await db.exec(`INSERT INTO public.messages(company_id, thread_id, "from", channel, text) VALUES ('${A}','${BELYSNING}','kund','email','Hej igen')`);
    await db.exec(`INSERT INTO public.ai_jobs(company_id, thread_id, state) VALUES ('${A}','${BELYSNING}','running')`);
    expect(await as(MEMBER_A, `SELECT public.estim_case_new_from_message('${FRAGA}')`)).toMatch(/AI busy/);
    expect(await as("anon", `SELECT public.estim_case_new_from_message('${FRAGA}')`)).toMatch(/permission denied/);
  });
});

describe("a message about two cases", () => {
  beforeEach(async () => { await join(BELYSNING, LADDBOX); });

  it("links to the other case with the customer's own words", async () => {
    expect(await link(SVAR, LADDBOX, ["Kan du ge info om vad ni använder för märke på laddbox?"])).toEqual([{ v: { message_id: SVAR, thread_id: LADDBOX } }]);
    expect(await db.query(`SELECT evidence, linked_by FROM public.case_message_links`)).toMatchObject({
      rows: [{ evidence: ["Kan du ge info om vad ni använder för märke på laddbox?"], linked_by: "ai" }],
    });
    // Linking again replaces the words instead of adding a row.
    await link(SVAR, LADDBOX, ["märke på laddbox"]);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.case_message_links`)).toBe(1);
  });

  it("refuses words the customer did not write, and every link outside the rules", async () => {
    expect(await link(SVAR, LADDBOX, ["22 kW laddbox"])).toMatch(/Invalid evidence/);
    expect(await link(SVAR, LADDBOX, ["  "])).toMatch(/Invalid evidence/);
    expect(await link(SVAR, LADDBOX, [])).toMatch(/Invalid evidence/);
    expect(await link(SVAR, LADDBOX, Array(11).fill("laddbox"))).toMatch(/Invalid evidence/);
    expect(await link(SVAR, BELYSNING, ["spotlights"])).toMatch(/Invalid link/);
    expect(await link(SVAR, PER_MAIL, ["spotlights"])).toMatch(/Not same conversation/);
    expect(await link(SVAR, NYTT, ["spotlights"])).toMatch(/Not same conversation/);
    expect(await link(FIRMA, LADDBOX, ["spotlights"])).toMatch(/Not allowed/);
    expect(await as("service", `SELECT public.estim_case_link_message('${A}','${SVAR}','${LADDBOX}',ARRAY['laddbox'],'person')`)).toMatch(/Invalid evidence/);
  });

  it("never links to a completed case", async () => {
    await as(MEMBER_A, `SELECT public.estim_case_complete('${LADDBOX}')`);
    expect(await link(SVAR, LADDBOX, ["laddbox"])).toMatch(/Case completed/);
    expect(await as(MEMBER_A, `SELECT public.estim_case_person_link('${SVAR}','${LADDBOX}',true)`)).toMatch(/Case completed/);
  });

  it("a member links and unlinks by hand, with an audit line each", async () => {
    expect(await as(MEMBER_A, `SELECT public.estim_case_person_link('${SVAR}','${LADDBOX}',true) AS v`)).toEqual([{ v: { message_id: SVAR, thread_id: LADDBOX, linked: true } }]);
    expect(await db.query(`SELECT evidence, linked_by FROM public.case_message_links`)).toMatchObject({ rows: [{ evidence: [], linked_by: "person" }] });
    await as(MEMBER_A, `SELECT public.estim_case_person_link('${SVAR}','${LADDBOX}',false)`);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.case_message_links`)).toBe(0);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.audit_log WHERE event LIKE 'Meddelande %ärende'`)).toBe(2);
  });

  it("goes with its message", async () => {
    await link(SVAR, LADDBOX, ["laddbox"]);
    await db.exec(`DELETE FROM public.ai_jobs; DELETE FROM public.messages WHERE id = '${SVAR}'`);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.case_message_links`)).toBe(0);
  });
});

describe("moving a message to another case", () => {
  beforeEach(async () => { await join(BELYSNING, LADDBOX); });

  it("moves the message and its job, drops a link that is now its own case, and keeps 'vunnen'", async () => {
    await link(SVAR, LADDBOX, ["laddbox"]);
    expect(await as(MEMBER_A, `SELECT public.estim_case_move_message('${SVAR}','${LADDBOX}') AS v`))
      .toEqual([{ v: { message_id: SVAR, thread_id: LADDBOX, from_thread_id: BELYSNING } }]);
    expect(await one<string>(`SELECT thread_id::text AS v FROM public.messages WHERE id = '${SVAR}'`)).toBe(LADDBOX);
    expect(await one<string>(`SELECT thread_id::text AS v FROM public.ai_jobs WHERE incoming_message_id = '${SVAR}'`)).toBe(LADDBOX);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.case_message_links`)).toBe(0);
    expect(await db.query(`SELECT status, read FROM public.threads WHERE id = '${LADDBOX}'`)).toMatchObject({ rows: [{ status: "vunnen", read: false }] });
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.audit_log WHERE event = 'Meddelande flyttat till annat ärende'`)).toBe(1);
  });

  it("refuses while the AI works, outside the conversation and for the firm's own messages", async () => {
    await db.exec(`INSERT INTO public.ai_jobs(company_id, thread_id, state) VALUES ('${A}','${LADDBOX}','running')`);
    expect(await as(MEMBER_A, `SELECT public.estim_case_move_message('${SVAR}','${LADDBOX}')`)).toMatch(/AI busy/);
    await db.exec(`DELETE FROM public.ai_jobs WHERE state = 'running'`);
    expect(await as(MEMBER_A, `SELECT public.estim_case_move_message('${SVAR}','${PER_MAIL}')`)).toMatch(/Not same conversation/);
    expect(await as(MEMBER_A, `SELECT public.estim_case_move_message('${FIRMA}','${LADDBOX}')`)).toMatch(/Not allowed/);
  });
});

describe("a new job after a sent, unanswered quote", () => {
  beforeEach(async () => {
    await join(BELYSNING, LADDBOX);
    await join(NYTT, BELYSNING);
  });

  it("waits for the craftsman's choice, once per case", async () => {
    expect(await as("service", `SELECT public.estim_case_choice_open('${A}','${NYTT}','${BELYSNING}') AS v`)).toEqual([{ v: { thread_id: NYTT, state: "vantar" } }]);
    expect(await as("service", `SELECT public.estim_case_choice_open('${A}','${NYTT}','${BELYSNING}') AS v`)).toEqual([{ v: { thread_id: NYTT, state: "vantar" } }]);
    expect(await as("service", `SELECT public.estim_case_choice_open('${A}','${NYTT}','${PER_MAIL}')`)).toMatch(/Not same conversation/);
    expect(await as("service", `SELECT public.estim_case_choice_open('${B}','${NYTT}','${BELYSNING}')`)).toMatch(/Not allowed/);
  });

  it("'fraga' can still become 'eget'; 'eget' is final", async () => {
    await as("service", `SELECT public.estim_case_choice_open('${A}','${NYTT}','${BELYSNING}')`);
    expect(await as(MEMBER_A, `SELECT public.estim_case_choose('${NYTT}','fraga') AS v`)).toEqual([{ v: { thread_id: NYTT, choice: "fraga" } }]);
    expect(await as(MEMBER_A, `SELECT public.estim_case_choose('${NYTT}','eget') AS v`)).toEqual([{ v: { thread_id: NYTT, choice: "eget" } }]);
    expect(await as(MEMBER_A, `SELECT public.estim_case_choose('${NYTT}','samma')`)).toMatch(/Already chosen/);
    expect(await as(MEMBER_A, `SELECT public.estim_case_choose('${NYTT}','kanske')`)).toMatch(/Invalid choice/);
    expect(await db.query(`SELECT state, chosen_by FROM public.case_choices`)).toMatchObject({ rows: [{ state: "eget", chosen_by: MEMBER_A }] });
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.audit_log WHERE event = 'Val för nytt jobb'`)).toBe(2);
  });

  it("'samma' merges the case into the parent's quote", async () => {
    await db.exec(`INSERT INTO public.messages(id, company_id, thread_id, "from", channel, text) VALUES ('dddddddd-0000-4000-8000-000000000009','${A}','${NYTT}','kund','email','Och altanen')`);
    await db.exec(`INSERT INTO public.quotes VALUES ('${A}','${NYTT}','utkast')`);
    // The new case's message is linked to the parent; once it lives in the parent the link is dropped.
    await link("dddddddd-0000-4000-8000-000000000009", BELYSNING, ["altanen"]);
    await as("service", `SELECT public.estim_case_choice_open('${A}','${NYTT}','${BELYSNING}')`);
    expect(await as(MEMBER_A, `SELECT public.estim_case_choose('${NYTT}','samma') AS v`))
      .toEqual([{ v: { id: BELYSNING, merged_from: NYTT, choice: "samma" } }]);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.threads WHERE id = '${NYTT}'`)).toBe(0);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.messages WHERE thread_id = '${BELYSNING}' AND text = 'Och altanen'`)).toBe(1);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.case_choices`)).toBe(0);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.case_message_links`)).toBe(0);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.quotes WHERE thread_id = '${NYTT}'`)).toBe(0);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.case_conversations WHERE thread_id = '${NYTT}'`)).toBe(0);
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.audit_log WHERE event IN ('Val för nytt jobb','Tråd sammanslagen')`)).toBe(2);
  });

  it("'samma' is refused, with nothing changed, when the new case has a sent quote or something is being sent", async () => {
    await as("service", `SELECT public.estim_case_choice_open('${A}','${NYTT}','${BELYSNING}')`);
    await db.exec(`INSERT INTO public.channel_autoreply_jobs(thread_id) VALUES ('${NYTT}')`);
    expect(await as(MEMBER_A, `SELECT public.estim_case_choose('${NYTT}','samma')`)).toMatch(/Busy/);
    await db.exec(`DELETE FROM public.channel_autoreply_jobs; INSERT INTO public.sent_quotes VALUES ('${NYTT}')`);
    expect(await as(MEMBER_A, `SELECT public.estim_case_choose('${NYTT}','samma')`)).toMatch(/Has quotes/);
    await db.exec(`DELETE FROM public.sent_quotes; INSERT INTO public.quotes VALUES ('${A}','${NYTT}','skickad')`);
    expect(await as(MEMBER_A, `SELECT public.estim_case_choose('${NYTT}','samma')`)).toMatch(/Has quotes/);
    expect(await db.query(`SELECT state FROM public.case_choices`)).toMatchObject({ rows: [{ state: "vantar" }] });
    expect(await one<number>(`SELECT count(*)::int AS v FROM public.audit_log`)).toBe(0);
  });

  it("only a member of the company chooses", async () => {
    await as("service", `SELECT public.estim_case_choice_open('${A}','${NYTT}','${BELYSNING}')`);
    expect(await as(MEMBER_B, `SELECT public.estim_case_choose('${NYTT}','eget')`)).toMatch(/Not allowed/);
    expect(await as("anon", `SELECT public.estim_case_choose('${NYTT}','eget')`)).toMatch(/permission denied/);
  });
});
