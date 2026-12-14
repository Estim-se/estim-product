// Real PostgreSQL (PGlite) checks of docs/channels/person-draft-keep.sql: a waiting draft (a person's or the AI's) is
// copied before a new customer message empties it, marked by_person when a person wrote it, nothing else is copied, the
// update itself is unchanged, members choose between their text and the AI's within their own company, and a member can
// hold their text before asking the AI again. The receive and send steps below repeat the exact draft statements of
// estim_receive_email and estim_prepare_send. Synthetic data only. Kept outside default discovery until applied.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const file = (path: string) => readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n");
const sql = file("docs/channels/person-draft-keep.sql");
const undo = file("docs/channels/person-draft-keep-rollback.sql");

const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('t.uid', true),'')::uuid $$;
CREATE TABLE public.companies(id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true);
CREATE TABLE public.company_members(user_id uuid UNIQUE, company_id uuid, role text);
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT m.company_id FROM public.company_members m JOIN public.companies c ON c.id=m.company_id AND c.active WHERE m.user_id=auth.uid() $$;
CREATE TABLE public.threads(id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES public.companies(id), UNIQUE(company_id,id));
CREATE TABLE public.messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, thread_id uuid NOT NULL, "from" text NOT NULL,
  text text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.drafts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, thread_id uuid NOT NULL UNIQUE, text text NOT NULL DEFAULT '',
  channel text NOT NULL DEFAULT 'email', edited boolean NOT NULL DEFAULT false, warnings jsonb NOT NULL DEFAULT '[]', needs_review boolean NOT NULL DEFAULT true);
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT SELECT, UPDATE ON public.drafts TO authenticated;
`;

const A = "11111111-1111-4111-8111-111111111111";
const B = "99999999-9999-4999-8999-999999999999";
const MEMBER_A = "22222222-2222-4222-8222-222222222222";
const MEMBER_B = "44444444-4444-4444-8444-444444444444";
const T = "aaaaaaaa-0000-4000-8000-000000000001";

let db: PGlite;
async function as<R = Record<string, unknown>>(who: string, query: string): Promise<R[] | string> {
  const role = who === "service" ? "SET ROLE service_role" : who === "anon" ? "SET ROLE anon" : `SET ROLE authenticated; SELECT set_config('t.uid','${who}',false)`;
  await db.exec(role);
  try { return (await db.query<R>(query)).rows; }
  catch (e) { return (e as Error).message; }
  finally { await db.exec("RESET ROLE; SELECT set_config('t.uid','',false)"); }
}
const one = async <V>(query: string) => (await db.query<{ v: V }>(query)).rows[0]!.v;
const draft = () => db.query<{ text: string; edited: boolean }>(`SELECT text, edited FROM public.drafts WHERE thread_id='${T}'`).then(r => r.rows[0]!);
const holds = () => one<number>(`SELECT count(*)::int AS v FROM public.draft_person_holds`);
const hold = () => db.query<{ person_text: string; by_person: boolean; ai_text: string | null }>(
  `SELECT person_text, by_person, ai_text FROM public.draft_person_holds WHERE thread_id='${T}'`).then(r => r.rows[0]);

/** A customer message arrives: the message and the draft reset of estim_receive_email, in one transaction. */
const receive = (text: string) => db.exec(`BEGIN;
  INSERT INTO public.messages(company_id, thread_id, "from", text) VALUES ('${A}','${T}','kund','${text}');
  INSERT INTO public.drafts(company_id,thread_id,channel,text,needs_review) VALUES('${A}','${T}','email','',true)
  ON CONFLICT(thread_id) DO UPDATE SET text='',needs_review=true,edited=false;
  COMMIT;`);
/** The person's draft is sent: a company message and the draft reset of estim_prepare_send. */
const send = () => db.exec(`BEGIN;
  INSERT INTO public.messages(company_id, thread_id, "from", text) SELECT company_id, thread_id, 'vv', text FROM public.drafts WHERE thread_id='${T}';
  UPDATE public.drafts SET text = '', edited = false, warnings = '[]'::jsonb, needs_review = true WHERE thread_id='${T}';
  COMMIT;`);
const personWrites = (text: string) => db.exec(`UPDATE public.drafts SET text='${text}', edited=true WHERE thread_id='${T}'`);

beforeEach(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(`
    INSERT INTO public.companies(id) VALUES ('${A}'), ('${B}');
    INSERT INTO public.company_members VALUES ('${MEMBER_A}','${A}','owner'), ('${MEMBER_B}','${B}','owner');
    INSERT INTO public.threads(id, company_id) VALUES ('${T}','${A}');
    INSERT INTO public.drafts(company_id, thread_id, text) VALUES ('${A}','${T}','AI-utkast');
  `);
  await db.exec(sql);
});

describe("the proposal", () => {
  it("adds only new objects and its rollback removes them", async () => {
    expect(sql).not.toMatch(/ALTER TABLE public\.(drafts|messages|threads)\b/);
    expect(sql).not.toMatch(/CREATE OR REPLACE FUNCTION public\.(estim_receive|estim_receive_email|estim_prepare_send)\(/);
    await db.exec(undo);
    expect(await one<number>(`SELECT count(*)::int AS v FROM pg_proc WHERE proname IN ('estim_draft_hold_keep','estim_draft_hold_choose','estim_keep_person_draft')`)).toBe(0);
    expect(await one<string | null>(`SELECT to_regclass('public.draft_person_holds')::text AS v`)).toBeNull();
    expect(await one<number>(`SELECT count(*)::int AS v FROM pg_trigger WHERE tgname='keep_person_draft'`)).toBe(0);
  });
});

describe("the copy", () => {
  it("keeps a person's text when a customer message empties the draft, and leaves the reset as today", async () => {
    await personWrites("Hej! Vi kan komma på tisdag.");
    await receive("En sak till");
    expect(await draft()).toEqual({ text: "", edited: false });
    expect(await hold()).toEqual({ person_text: "Hej! Vi kan komma på tisdag.", by_person: true, ai_text: null });
  });

  it("keeps the AI's waiting draft too, marked as not a person's, held at the customer message's time", async () => {
    await receive("Tack!");
    expect(await draft()).toEqual({ text: "", edited: false });
    expect(await hold()).toEqual({ person_text: "AI-utkast", by_person: false, ai_text: null });
    expect(await one<boolean>(`SELECT (h.held_at = m.created_at) AS v FROM public.draft_person_holds h
      JOIN public.messages m ON m.thread_id = h.thread_id AND m."from" = 'kund'`)).toBe(true);
  });

  it("copies nothing for an empty draft, a send or an AI rewrite", async () => {
    await db.exec(`UPDATE public.drafts SET text='' WHERE thread_id='${T}'`);
    await receive("Första");
    expect(await holds()).toBe(0);
    await personWrites("   ");
    await receive("Andra");
    expect(await holds()).toBe(0);
    await personWrites("Mitt svar");
    await send();
    expect(await holds()).toBe(0);
    await personWrites("Mitt svar igen");
    await db.exec(`UPDATE public.drafts SET text='Ny AI-text', edited=false WHERE thread_id='${T}'`);
    expect(await holds()).toBe(0);
  });

  it("a later copy replaces the earlier one and clears its old suggestion", async () => {
    await personWrites("Version ett");
    await receive("Meddelande 1");
    await db.exec(`UPDATE public.draft_person_holds SET ai_text='Förslag', ai_at=now()`);
    await personWrites("Version två");
    await receive("Meddelande 2");
    const h = (await db.query<{ person_text: string; ai_text: string | null }>(`SELECT person_text, ai_text FROM public.draft_person_holds`)).rows;
    expect(h).toEqual([{ person_text: "Version två", ai_text: null }]);
  });

  it("a later AI draft replaces a person's hold and is marked as the AI's", async () => {
    await personWrites("Min text");
    await receive("Meddelande 1");
    await db.exec(`UPDATE public.drafts SET text='AI-svar', edited=false WHERE thread_id='${T}'`);
    await receive("Meddelande 2");
    expect(await hold()).toEqual({ person_text: "AI-svar", by_person: false, ai_text: null });
  });
});

describe("estim_draft_hold_choose", () => {
  beforeEach(async () => {
    await personWrites("Min text");
    await receive("Nytt");
    await db.exec(`UPDATE public.drafts SET text='AI-text', edited=false WHERE thread_id='${T}';
      UPDATE public.draft_person_holds SET ai_text='AI-text', ai_warnings='["Kontrollera"]', ai_at=now();`);
  });

  it("puts the person's text back", async () => {
    expect(await as(MEMBER_A, `SELECT public.estim_draft_hold_choose('${T}','person') AS r`)).toEqual([{ r: { ok: true, kept: "person" } }]);
    expect(await draft()).toEqual({ text: "Min text", edited: true });
    expect(await holds()).toBe(0);
  });

  it("takes the AI's suggestion as the person's choice", async () => {
    await as(MEMBER_A, `SELECT public.estim_draft_hold_choose('${T}','ai')`);
    expect(await draft()).toEqual({ text: "AI-text", edited: true });
    expect(await holds()).toBe(0);
  });

  it("refuses another company, anon and unknown choices; members read only their own holds", async () => {
    expect(await as(MEMBER_B, `SELECT public.estim_draft_hold_choose('${T}','person') AS r`)).toEqual([{ r: { ok: false, reason: "invalid" } }]);
    expect(await as(MEMBER_A, `SELECT public.estim_draft_hold_choose('${T}','x') AS r`)).toEqual([{ r: { ok: false, reason: "invalid" } }]);
    expect(await as("anon", `SELECT public.estim_draft_hold_choose('${T}','person')`)).toMatch(/permission denied/);
    expect(await as(MEMBER_B, `SELECT count(*)::int AS n FROM public.draft_person_holds`)).toEqual([{ n: 0 }]);
    expect(await as(MEMBER_A, `SELECT count(*)::int AS n FROM public.draft_person_holds`)).toEqual([{ n: 1 }]);
    expect(await as(MEMBER_A, `DELETE FROM public.draft_person_holds`)).toMatch(/permission denied/);
    expect(await draft()).toEqual({ text: "AI-text", edited: false });
  });
});

describe("estim_draft_hold_keep", () => {
  it("holds the person's current text before a new AI text, so it can be put back", async () => {
    await personWrites("Min egen text");
    expect(await as(MEMBER_A, `SELECT public.estim_draft_hold_keep('${T}') AS r`)).toEqual([{ r: { ok: true } }]);
    expect(await hold()).toEqual({ person_text: "Min egen text", by_person: true, ai_text: null });
    await db.exec(`UPDATE public.drafts SET text='Ny AI-text', edited=false WHERE thread_id='${T}'`);
    expect(await holds()).toBe(1);
    await as(MEMBER_A, `SELECT public.estim_draft_hold_choose('${T}','person')`);
    expect(await draft()).toEqual({ text: "Min egen text", edited: true });
    expect(await holds()).toBe(0);
  });

  it("replaces an earlier hold and its suggestion", async () => {
    await personWrites("Gammal");
    await receive("Nytt");
    await db.exec(`UPDATE public.draft_person_holds SET ai_text='Förslag';
      UPDATE public.drafts SET text='Ny', edited=true WHERE thread_id='${T}'`);
    await as(MEMBER_A, `SELECT public.estim_draft_hold_keep('${T}')`);
    expect(await hold()).toEqual({ person_text: "Ny", by_person: true, ai_text: null });
  });

  it("refuses an empty draft, another company and anon", async () => {
    await db.exec(`UPDATE public.drafts SET text='  ' WHERE thread_id='${T}'`);
    expect(await as(MEMBER_A, `SELECT public.estim_draft_hold_keep('${T}') AS r`)).toEqual([{ r: { ok: false, reason: "empty" } }]);
    await personWrites("Text");
    expect(await as(MEMBER_B, `SELECT public.estim_draft_hold_keep('${T}') AS r`)).toEqual([{ r: { ok: false, reason: "invalid" } }]);
    expect(await as("anon", `SELECT public.estim_draft_hold_keep('${T}')`)).toMatch(/permission denied/);
    expect(await holds()).toBe(0);
  });
});
