// Real PostgreSQL (PGlite) checks of docs/channels/merge-guards.sql (plan IP-D1), applied on top of the applied
// definitions it replaces: estim_merge_email_thread (migration 20261126154532) and estim_case_merge
// (docs/channels/case-conversations.sql), with thread-cases.sql and person-draft-keep(-warnings).sql beneath.
// Proves: the replaced bodies are the applied text plus only the listed edits, pinned by checksum; the preflight stops
// on anything else; a second run and the rollback leave the catalog as expected; an e-mail merge refuses two customers,
// a case merge refuses a won e-mail target and keeps a person's text as a hold; both leave a draft row on the kept
// thread; a WhatsApp case merge does exactly what the applied function does; the store-only receive never touches
// the draft or queues an AI job; and estim_case_choose_target checks conversation, completion, won and version.
// Synthetic data only. Kept outside default discovery until applied (bun run test:channel-proposals).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readHold } from "../../../supabase/functions/_shared/person-draft";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const root = resolve(__dirname, "../../..");
const file = (path: string) => readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n");
const sql = file("docs/channels/merge-guards.sql");
const undo = file("docs/channels/merge-guards-rollback.sql");
const threadCases = file("docs/channels/thread-cases.sql");
const caseConversations = file("docs/channels/case-conversations.sql");
const personDraftKeep = file("docs/channels/person-draft-keep.sql");
const personDraftWarnings = file("docs/channels/person-draft-keep-warnings.sql");
const emailMergeMigration = file("supabase/migrations/20261126154532_1fef78a4-4ae9-4686-a5b4-25742c82624b.sql");

/** The last definition in a file that starts with `start`, up to and including `end`. */
function between(text: string, start: string, end: string): string {
  const a = text.lastIndexOf(start);
  const b = text.indexOf(end, a);
  if (a < 0 || b < 0) throw new Error(`definition not found: ${start}`);
  return text.slice(a, b + end.length);
}
const EMAIL_HEAD = "CREATE OR REPLACE FUNCTION public.estim_merge_email_thread(source_tid uuid, target_tid uuid)";
const CASE_HEAD = "CREATE OR REPLACE FUNCTION public.estim_case_merge(cid uuid, actor uuid, src uuid, target uuid)";
const END = "END $function$;";
const APPLIED = { email: between(emailMergeMigration, EMAIL_HEAD, END), case: between(caseConversations, CASE_HEAD, END) };
const PROPOSED = { email: between(sql, EMAIL_HEAD, END), case: between(sql, CASE_HEAD, END) };
const PROC = { email: "estim_merge_email_thread(uuid,uuid)", case: "estim_case_merge(uuid,uuid,uuid,uuid)" };

/** The freshness rule of a person's hold on thread `tid` (write-reply's holdApplies, the app's holdIsFresh). */
const FRESH = (tid: string) =>
  `        AND h.held_at >= (SELECT max(m.created_at) FROM public.messages m WHERE m.company_id = cid AND m.thread_id = ${tid} AND m."from" = 'kund')\n`
  + `        AND h.held_at > coalesce((SELECT max(m.created_at) FROM public.messages m\n`
  + `                                  WHERE m.company_id = cid AND m.thread_id = ${tid} AND m."from" IN ('vv', 'ai')), '-infinity');\n`;

/** The whole change to each replaced function, as exact replacements of the applied text. */
const EDITS: Record<"email" | "case", [string, string][]> = {
  email: [
    [
      "  cid uuid := public.my_company(); actor uuid := auth.uid(); n int;\n",
      "  cid uuid := public.my_company(); actor uuid := auth.uid(); n int;\n  customers int; addresses int; known int;\n",
    ],
    [
      "  IF n<>2 THEN RAISE EXCEPTION 'Not allowed'; END IF;\n",
      "  IF n<>2 THEN RAISE EXCEPTION 'Not allowed'; END IF;\n"
        + "  -- One customer: the same customer row, or two known and equal addresses (a waiting sender's address counts).\n"
        + "  SELECT count(DISTINCT t.customer_id),\n"
        + "    count(DISTINCT lower(coalesce(nullif(btrim(c.email),''), nullif(btrim(t.pending_sender->>'email'),'')))),\n"
        + "    count(coalesce(nullif(btrim(c.email),''), nullif(btrim(t.pending_sender->>'email'),'')))\n"
        + "  INTO customers, addresses, known\n"
        + "  FROM public.threads t LEFT JOIN public.customers c ON c.id=t.customer_id AND c.company_id=cid\n"
        + "  WHERE t.id IN (source_tid,target_tid) AND t.company_id=cid;\n"
        + "  IF customers<>1 AND (known<>2 OR addresses<>1) THEN RAISE EXCEPTION 'Different customer'; END IF;\n",
    ],
    [
      "  DELETE FROM public.drafts WHERE company_id=cid AND thread_id=source_tid;\n",
      "  DELETE FROM public.drafts WHERE company_id=cid AND thread_id=source_tid;\n"
        + "  -- The kept thread always has a draft row for the next reply; an existing draft is left as it is.\n"
        + "  INSERT INTO public.drafts(company_id,thread_id,channel,text,needs_review) VALUES(cid,target_tid,'email','',true)\n"
        + "  ON CONFLICT(thread_id) DO NOTHING;\n",
    ],
  ],
  case: [
    [
      "AS $function$\nBEGIN\n",
      "AS $function$\nDECLARE email_case boolean := false; held text; held_warnings jsonb; ai_kept text; ai_kept_warnings jsonb;\n"
        + "  last_kund timestamptz; last_ours timestamptz; warned jsonb := '{}'::jsonb;\nBEGIN\n",
    ],
    [
      "THEN RAISE EXCEPTION 'Case completed'; END IF;\n",
      "THEN RAISE EXCEPTION 'Case completed'; END IF;\n"
        + "  -- E-mail only (WhatsApp merges as before): never into a won case.\n"
        + "  email_case := EXISTS (SELECT 1 FROM public.threads WHERE id = target AND company_id = cid AND channel = 'email');\n"
        + "  IF email_case AND EXISTS (SELECT 1 FROM public.threads WHERE id = target AND company_id = cid AND status = 'vunnen') THEN RAISE EXCEPTION 'Case won'; END IF;\n",
    ],
    [
      "THEN RAISE EXCEPTION 'Has quotes'; END IF;\n",
      "THEN RAISE EXCEPTION 'Has quotes'; END IF;\n"
        + "  -- E-mail only: a person's text in src (an edited draft, else a fresh held person text) becomes the target's draft.\n"
        + "  -- A hold is fresh as write-reply's holdApplies and the app's holdIsFresh read it: held at or after the thread's\n"
        + "  -- newest customer message and after its newest company message. Person saves write drafts without locking the\n"
        + "  -- thread, so the rows read here are locked first.\n"
        + "  IF email_case THEN\n"
        + "    PERFORM 1 FROM public.drafts WHERE company_id = cid AND thread_id IN (src, target) ORDER BY thread_id FOR UPDATE;\n"
        + "    PERFORM 1 FROM public.draft_person_holds WHERE company_id = cid AND thread_id IN (src, target) ORDER BY thread_id FOR UPDATE;\n"
        + "    SELECT d.text, d.warnings INTO held, held_warnings FROM public.drafts d\n"
        + "    WHERE d.company_id = cid AND d.thread_id = src AND d.edited AND btrim(d.text) <> '';\n"
        + "    IF held IS NULL THEN\n"
        + "      SELECT h.person_text, h.warnings INTO held, held_warnings FROM public.draft_person_holds h\n"
        + "      WHERE h.company_id = cid AND h.thread_id = src AND h.by_person\n"
        + FRESH("src")
        + "    END IF;\n"
        + "    IF held IS NOT NULL AND (\n"
        + "         EXISTS (SELECT 1 FROM public.drafts d WHERE d.company_id = cid AND d.thread_id = target AND d.edited AND btrim(d.text) <> '')\n"
        + "      OR EXISTS (SELECT 1 FROM public.draft_person_holds h WHERE h.company_id = cid AND h.thread_id = target AND h.by_person\n"
        + FRESH("target").replace(/;\n$/, ")) THEN\n")
        + "      RAISE EXCEPTION 'Person draft conflict';\n"
        + "    END IF;\n"
        + "    -- The target's own AI text (not a person's: checked above) stays offered as the suggestion beside the person's text.\n"
        + "    IF held IS NOT NULL THEN\n"
        + "      SELECT d.text, d.warnings INTO ai_kept, ai_kept_warnings FROM public.drafts d\n"
        + "      WHERE d.company_id = cid AND d.thread_id = target AND btrim(d.text) <> '';\n"
        + "    END IF;\n"
        + "  END IF;\n",
    ],
    [
      "  DELETE FROM public.drafts WHERE company_id = cid AND thread_id = src;\n",
      "  DELETE FROM public.drafts WHERE company_id = cid AND thread_id = src;\n"
        + "  IF email_case THEN\n"
        + "    INSERT INTO public.drafts(company_id, thread_id, channel, text, needs_review) VALUES (cid, target, 'email', '', true)\n"
        + "    ON CONFLICT (thread_id) DO NOTHING;\n"
        + "    IF held IS NOT NULL THEN\n"
        + "      held_warnings := CASE WHEN jsonb_typeof(held_warnings) = 'array' THEN held_warnings ELSE '[]'::jsonb END;\n"
        + "      -- The person's text is the target's draft (edited, so no automatic send takes it and the next customer message\n"
        + "      -- keeps it through keep_person_draft as a person's hold).\n"
        + "      UPDATE public.drafts SET text = held, edited = true, needs_review = true, warnings = held_warnings\n"
        + "      WHERE company_id = cid AND thread_id = target;\n"
        + "      -- The same text is held, so the app can offer it back if an AI run replaces the draft, with the target's AI text\n"
        + "      -- as the suggestion. Held at the newest customer message when it came after the company's last message (then\n"
        + "      -- write-reply's holdApplies takes it for that message's job), else now.\n"
        + "      SELECT max(m.created_at) FILTER (WHERE m.\"from\" = 'kund'), max(m.created_at) FILTER (WHERE m.\"from\" IN ('vv', 'ai'))\n"
        + "      INTO last_kund, last_ours FROM public.messages m WHERE m.company_id = cid AND m.thread_id = target;\n"
        + "      INSERT INTO public.draft_person_holds(thread_id, company_id, person_text, by_person, held_at, warnings, ai_text, ai_warnings, ai_at)\n"
        + "        VALUES (target, cid, left(held, 20000), true,\n"
        + "                CASE WHEN last_kund > coalesce(last_ours, '-infinity') THEN last_kund ELSE now() END, held_warnings,\n"
        + "                left(ai_kept, 20000), CASE WHEN jsonb_typeof(ai_kept_warnings) = 'array' THEN ai_kept_warnings ELSE '[]'::jsonb END,\n"
        + "                CASE WHEN ai_kept IS NULL THEN NULL ELSE now() END)\n"
        + "      ON CONFLICT (thread_id) DO UPDATE\n"
        + "        SET person_text = EXCLUDED.person_text, by_person = true, held_at = EXCLUDED.held_at, warnings = EXCLUDED.warnings,\n"
        + "            ai_text = EXCLUDED.ai_text, ai_warnings = EXCLUDED.ai_warnings, ai_at = EXCLUDED.ai_at;\n"
        + "      warned := jsonb_build_object('warnings', jsonb_build_array('person_draft_moved'));\n"
        + "    END IF;\n"
        + "  END IF;\n",
    ],
    [
      "RETURN jsonb_build_object('id', target, 'merged_from', src);",
      "RETURN jsonb_build_object('id', target, 'merged_from', src) || warned;",
    ],
  ],
};

const bodyOf = (def: string) => {
  const a = def.indexOf("AS $function$") + "AS $function$".length;
  return def.slice(a, def.indexOf("$function$", a));
};
const md5 = (text: string) => createHash("md5").update(text).digest("hex");
// A function replacement: in a replacement string "$$" would mean a single "$".
const tweak = (def: string) => def.replace("AS $function$", () => "AS $function$ ");

// A minimal copy of the tables the functions touch, with production's columns and constraints that matter here.
const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('t.uid', true),'')::uuid $$;
CREATE TABLE public.companies(id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true);
CREATE TABLE public.company_members(user_id uuid UNIQUE, company_id uuid, role text);
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT m.company_id FROM public.company_members m JOIN public.companies c ON c.id=m.company_id AND c.active WHERE m.user_id=auth.uid() $$;
CREATE TABLE public.customers(id uuid PRIMARY KEY, company_id uuid NOT NULL, name text NOT NULL DEFAULT 'Kund', email text, UNIQUE(company_id,id));
CREATE TABLE public.threads(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id),
  customer_id uuid NOT NULL, job text NOT NULL DEFAULT 'Jobb', place text, channel text NOT NULL,
  status text NOT NULL DEFAULT 'svar' CHECK(status IN ('analys','svar','ai','skickad','oppnad','bokat','vunnen')),
  read boolean NOT NULL DEFAULT true, autopilot boolean NOT NULL DEFAULT false, whatsapp_auto_override boolean, pending_sender jsonb,
  last_message_at timestamptz NOT NULL DEFAULT '2026-12-01T00:00:00Z', last_customer_wa_at timestamptz,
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
CREATE TABLE public.quotes(company_id uuid, thread_id uuid, status text NOT NULL DEFAULT 'utkast', version integer NOT NULL DEFAULT 1);
CREATE TABLE public.samtal_calls(thread_id uuid);
CREATE TABLE public.sent_quotes(thread_id uuid NOT NULL);
CREATE TABLE public.channel_autoreply_jobs(thread_id uuid NOT NULL REFERENCES public.threads(id) ON DELETE CASCADE, status text NOT NULL DEFAULT 'pending');
CREATE TABLE public.audit_log(company_id uuid, user_id uuid, event text, "after" jsonb);
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
`;
// Production's grants on the e-mail merge (migration 20261126125238; the later body kept them).
const EMAIL_GRANTS = `
REVOKE ALL ON FUNCTION public.estim_merge_email_thread(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_merge_email_thread(uuid,uuid) TO authenticated, service_role;`;

const A = "11111111-1111-4111-8111-111111111111";
const B = "99999999-9999-4999-8999-999999999999";
const MA = "22222222-2222-4222-8222-222222222222";
const MB = "44444444-4444-4444-8444-444444444444";
const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Opts = { apply?: boolean; cases?: boolean; warnings?: boolean };
async function database(opts: Opts = {}): Promise<PGlite> {
  const d = new PGlite();
  await d.exec(SCHEMA);
  await d.exec(`INSERT INTO public.companies(id) VALUES ('${A}'), ('${B}');
    INSERT INTO public.company_members VALUES ('${MA}','${A}','ägare'), ('${MB}','${B}','ägare');`);
  await d.exec(emailMergeMigration);
  await d.exec(EMAIL_GRANTS);
  await d.exec(threadCases);
  if (opts.cases !== false) await d.exec(caseConversations);
  await d.exec(personDraftKeep);
  if (opts.warnings !== false) await d.exec(personDraftWarnings);
  if (opts.apply !== false) await d.exec(sql);
  return d;
}

let db: PGlite;
/** Runs one statement as a role (a signed-in member, the server or anon); returns the rows or the refusal. */
async function as<R = Record<string, unknown>>(who: string, query: string): Promise<R[] | string> {
  const role = who === "service" ? "SET ROLE service_role" : who === "anon" ? "SET ROLE anon"
    : `SET ROLE authenticated; SELECT set_config('t.uid','${who}',false)`;
  await db.exec(role);
  try { return (await db.query<R>(query)).rows; }
  catch (e) { return (e as Error).message; }
  finally { await db.exec("RESET ROLE; SELECT set_config('t.uid','',false)"); }
}
const one = async <V>(query: string, d: PGlite = db) => (await d.query<{ v: V }>(query)).rows[0]!.v;
const r = async (who: string, query: string) => {
  const out = await as<{ r: unknown }>(who, query);
  return typeof out === "string" ? out : out[0]!.r;
};

// Seed helpers (as postgres, like the receive functions and the routing would leave the rows).
const customer = (cust: string, email: string | null, company = A) =>
  db.query(`INSERT INTO public.customers(id, company_id, email) VALUES ($1, $2, $3)`, [cust, company, email]);
const thread = (tid: string, cust: string, o: { channel?: string; status?: string; company?: string; pending?: object } = {}) =>
  db.query(`INSERT INTO public.threads(id, company_id, customer_id, channel, status, pending_sender) VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [tid, o.company ?? A, cust, o.channel ?? "email", o.status ?? "svar", o.pending ? JSON.stringify(o.pending) : null]);
const message = (mid: string, tid: string, sentAt: string, o: { channel?: string; company?: string; from?: string } = {}) =>
  db.query(`INSERT INTO public.messages(id, company_id, thread_id, "from", channel, text, sent_at, created_at) VALUES ($1, $2, $3, $4, $5, 'Hej', $6, $6)`,
    [mid, o.company ?? A, tid, o.from ?? "kund", o.channel ?? "email", sentAt]);
const draftRow = (tid: string, text: string, edited: boolean, warnings: unknown[] = [], channel = "email") =>
  db.query(`INSERT INTO public.drafts(company_id, thread_id, channel, text, edited, warnings, needs_review) VALUES ($1, $2, $3, $4, $5, $6::jsonb, false)`,
    [A, tid, channel, text, edited, JSON.stringify(warnings)]);
/** A hold; held now (fresh after the seeded messages) unless heldAt says otherwise. */
const holdRow = (tid: string, text: string, byPerson: boolean, warnings: unknown[] = [], heldAt: string | null = null) =>
  db.query(`INSERT INTO public.draft_person_holds(thread_id, company_id, person_text, by_person, warnings, ai_text, held_at)
    VALUES ($1, $2, $3, $4, $5::jsonb, 'AI-förslag', coalesce($6::timestamptz, now()))`,
    [tid, A, text, byPerson, JSON.stringify(warnings), heldAt]);
const conversation = (anchor: string, ...tids: string[]) =>
  db.exec(tids.map(t => `INSERT INTO public.case_conversations(thread_id, company_id, conversation_id) VALUES ('${t}','${A}','${anchor}');`).join("\n"));
const choice = (tid: string, parent: string, state = "vantar") =>
  db.exec(`INSERT INTO public.case_choices(thread_id, company_id, parent_thread_id, state, chosen_by, chosen_at)
    VALUES ('${tid}','${A}','${parent}','${state}', ${state === "vantar" ? "NULL, NULL" : `'${MA}', now()`})`);
const draftOf = (tid: string) => db.query<{ text: string; edited: boolean; warnings: unknown; needs_review: boolean; channel: string }>(
  `SELECT text, edited, warnings, needs_review, channel FROM public.drafts WHERE thread_id = '${tid}'`).then(x => x.rows[0]);
const holdOf = (tid: string) => db.query<{ person_text: string; by_person: boolean; warnings: unknown; ai_text: string | null }>(
  `SELECT person_text, by_person, warnings, ai_text FROM public.draft_person_holds WHERE thread_id = '${tid}'`).then(x => x.rows[0]);
const exists = (tid: string) => one<boolean>(`SELECT EXISTS (SELECT 1 FROM public.threads WHERE id = '${tid}') AS v`);
const count = (table: string, where = "true") => one<number>(`SELECT count(*)::int AS v FROM public.${table} WHERE ${where}`);

/** Everything a merge can change, without timestamps that depend on the clock. */
async function snapshot() {
  const q = async (query: string) => (await db.query(query)).rows;
  return {
    threads: await q(`SELECT id, status, read, last_message_at, suggested_merge_thread_id FROM public.threads ORDER BY id`),
    messages: await q(`SELECT id, thread_id FROM public.messages ORDER BY id`),
    drafts: await q(`SELECT thread_id, channel, text, edited, needs_review, warnings FROM public.drafts ORDER BY thread_id`),
    holds: await q(`SELECT thread_id, person_text, by_person, warnings, ai_text FROM public.draft_person_holds ORDER BY thread_id`),
    jobs: await q(`SELECT thread_id, state FROM public.ai_jobs ORDER BY id`),
    quotes: await q(`SELECT thread_id, status, version FROM public.quotes ORDER BY thread_id, version`),
    conversations: await q(`SELECT thread_id, conversation_id FROM public.case_conversations ORDER BY thread_id`),
    choices: await q(`SELECT thread_id, parent_thread_id, state FROM public.case_choices ORDER BY thread_id`),
    audit: await q(`SELECT company_id, user_id, event, "after" FROM public.audit_log ORDER BY event, "after"::text`),
  };
}

const CATALOG = `
SELECT 'function' AS kind, p.oid::regprocedure::text AS name, concat_ws(' | ', md5(replace(p.prosrc, chr(13), '')), p.prosecdef::text,
  p.provolatile::text, coalesce(p.proconfig::text, ''), coalesce(p.proacl::text, ''), pg_get_function_result(p.oid)) AS detail
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
UNION ALL SELECT 'constraint', conrelid::regclass::text || '.' || conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype <> 'n'
UNION ALL SELECT 'column', a.attrelid::regclass::text || '.' || a.attname, format_type(a.atttypid, a.atttypmod) || coalesce(' ' || a.attacl::text, '')
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
UNION ALL SELECT 'relation', c.oid::regclass::text, c.relkind::text || coalesce(' ' || c.relacl::text, '') FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
UNION ALL SELECT 'trigger', tgrelid::regclass::text || '.' || tgname, '' FROM pg_trigger WHERE NOT tgisinternal
UNION ALL SELECT 'policy', polrelid::regclass::text || '.' || polname, '' FROM pg_policy
ORDER BY 1, 2`;
type Entry = { kind: string; name: string; detail: string };
const catalog = async (d: PGlite = db) => (await d.query<Entry>(CATALOG)).rows;
const liveSum = (proc: string, d: PGlite = db) =>
  one<string | null>(`SELECT (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure('public.${proc}')) AS v`, d);

beforeEach(async () => { db = await database(); });
afterEach(async () => { await db?.close(); });

describe("the proposal text", () => {
  it("is the applied bodies with only the listed edits, pinned by checksum in the file and its rollback", () => {
    for (const n of ["email", "case"] as const) {
      let expected = APPLIED[n];
      for (const [from, to] of EDITS[n]) {
        expect(expected.split(from).length - 1, `${n}: ${from}`).toBe(1);
        expected = expected.replace(from, () => to);
      }
      expect(PROPOSED[n], n).toBe(expected);
      for (const text of [sql, undo]) {
        expect(text, `${n} applied checksum`).toContain(`'${md5(bodyOf(APPLIED[n]))}'`);
        expect(text, `${n} new checksum`).toContain(`'${md5(bodyOf(PROPOSED[n]))}'`);
      }
      // The rollback puts back the applied text itself.
      expect(undo).toContain(APPLIED[n]);
    }
    // Only the two merges are replaced; nothing else existing is redefined or altered.
    const replaced = [...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g)].map(m => m[1]).sort();
    expect(replaced).toEqual(["estim_case_choose_target", "estim_case_merge", "estim_merge_email_thread", "estim_receive_email_store_only"]);
    // The only new table is message_store_only; no existing table is altered or dropped.
    expect(sql.match(/^(CREATE TABLE|ALTER TABLE|DROP)[^\n]*/gm)).toEqual([
      "CREATE TABLE IF NOT EXISTS public.message_store_only (",
      "ALTER TABLE public.message_store_only ENABLE ROW LEVEL SECURITY;",
      "DROP POLICY IF EXISTS message_store_only_company_read ON public.message_store_only;",
    ]);
    // The new e-mail rules never name WhatsApp; the case merge's new rules are gated on an e-mail target.
    expect(sql).not.toMatch(/'wa'|'whatsapp'/);
  });
});

describe("applying, idempotency, preflight and rollback", () => {
  it("replaces the two merges with the same security, search_path and grants, adds two functions, and runs twice", async () => {
    const base = await database({ apply: false });
    const before = await catalog(base);
    await base.close();
    const after = await catalog();
    const key = (e: Entry) => `${e.kind} ${e.name}`;
    const was = new Map(before.map(e => [key(e), e.detail]));
    const now = new Map(after.map(e => [key(e), e.detail]));
    expect([...was.keys()].filter(k => !now.has(k))).toEqual([]);
    expect([...now.keys()].filter(k => !was.has(k)).sort()).toEqual([
      "column message_store_only.company_id",
      "column message_store_only.created_at",
      "column message_store_only.message_id",
      "constraint message_store_only.message_store_only_company_id_fkey",
      "constraint message_store_only.message_store_only_message_id_fkey",
      "constraint message_store_only.message_store_only_pkey",
      "function estim_case_choose_target(uuid,uuid,integer)",
      "function estim_receive_email_store_only(uuid,jsonb,uuid)",
      "policy message_store_only.message_store_only_company_read",
      "relation message_store_only",
      "relation message_store_only_company_idx",
      "relation message_store_only_pkey",
    ]);
    // Members may only read the marks; anon has no grant; the server writes them.
    expect(now.get("relation message_store_only")).toMatch(/^r \{postgres=\w+\/postgres,authenticated=r\/postgres,service_role=\w+\/postgres\}$/);
    expect([...now.keys()].filter(k => was.has(k) && was.get(k) !== now.get(k)).sort()).toEqual(
      [`function ${PROC.case}`, `function ${PROC.email}`],
    );
    for (const n of ["email", "case"] as const) {
      const k = `function ${PROC[n]}`;
      expect(now.get(k)!.split(" | ").slice(1), n).toEqual(was.get(k)!.split(" | ").slice(1));
      expect(await liveSum(PROC[n]), n).toBe(md5(bodyOf(PROPOSED[n])));
    }
    // New functions: the store-only receive is server only and not SECURITY DEFINER; the choice is for members.
    expect(now.get("function estim_receive_email_store_only(uuid,jsonb,uuid)")).toMatch(/ \| false \| v \| \{search_path=public\} \| \{postgres=X\/postgres,service_role=X\/postgres\} \| jsonb$/);
    expect(now.get("function estim_case_choose_target(uuid,uuid,integer)")).toMatch(/ \| true \| v \| \{search_path=public\} \| \{postgres=X\/postgres,authenticated=X\/postgres\} \| jsonb$/);
    // No overload: the existing two-argument estim_case_choose is the only one of that name.
    expect(await one<number>(`SELECT count(*)::int AS v FROM pg_proc WHERE proname = 'estim_case_choose'`)).toBe(1);

    await db.exec(sql);
    expect(await catalog()).toEqual(after);
  });

  it("stops with nothing changed when a needed object is missing or a replaced body differs", async () => {
    const stops = async (d: PGlite, pattern: RegExp) => {
      const before = await catalog(d);
      try {
        await expect(d.exec(sql)).rejects.toThrow(pattern);
        await d.exec("ROLLBACK");
        expect(await catalog(d)).toEqual(before);
      } finally {
        await d.close();
      }
    };
    await stops(await database({ apply: false, cases: false }), /case_conversations is missing/);
    await stops(await database({ apply: false, warnings: false }), /draft_person_holds\.warnings is missing/);
    const noThreadCases = await database({ apply: false });
    await noThreadCases.exec("ALTER TABLE public.thread_cases RENAME TO thread_cases_gone");
    await stops(noThreadCases, /thread_cases is missing/);
    const noEmail = await database({ apply: false });
    await noEmail.exec("DROP FUNCTION public.estim_merge_email_thread(uuid,uuid)");
    await stops(noEmail, /estim_merge_email_thread is missing/);
    for (const [n, pattern] of [["email", /estim_merge_email_thread differs/], ["case", /estim_case_merge differs/]] as const) {
      const d = await database({ apply: false });
      await d.exec(tweak(APPLIED[n]));
      await stops(d, pattern);
    }
  });

  it("rollback restores the applied bodies and grants, drops the new functions, runs twice, and refuses a foreign body", async () => {
    const base = await database({ apply: false });
    const before = await catalog(base);
    await base.close();
    await db.exec(undo);
    expect(await catalog()).toEqual(before);
    await db.exec(undo);
    expect(await catalog()).toEqual(before);
    await db.exec(sql);
    expect(await liveSum(PROC.case)).toBe(md5(bodyOf(PROPOSED.case)));

    await db.exec(tweak(PROPOSED.email));
    await expect(db.exec(undo)).rejects.toThrow(/estim_merge_email_thread is not the merge-guards or applied version/);
    await db.exec("ROLLBACK");
    expect(await one<number>(`SELECT count(*)::int AS v FROM pg_proc WHERE proname = 'estim_case_choose_target'`)).toBe(1);
  });
});

describe("estim_merge_email_thread", () => {
  const SRC = id(1), TGT = id(2);
  const merge = (who = MA) => r(who, `SELECT public.estim_merge_email_thread('${SRC}','${TGT}') AS r`);
  const seed = async (srcCust: string, tgtCust: string, o: { srcPending?: object; tgtPending?: object } = {}) => {
    await thread(SRC, srcCust, { pending: o.srcPending });
    await thread(TGT, tgtCust, { pending: o.tgtPending });
    await message(id(11), SRC, "2026-12-10T10:00:00Z");
    await message(id(12), TGT, "2026-12-09T10:00:00Z");
  };
  const refusedUnchanged = async (pattern: RegExp) => {
    const before = await snapshot();
    expect(await merge()).toMatch(pattern);
    expect(await snapshot()).toEqual(before);
  };

  it("refuses two customers with different addresses and changes nothing (the reply would go to the wrong one)", async () => {
    await customer(id(101), "anna@exempel.se");
    await customer(id(102), "per@exempel.se");
    await seed(id(101), id(102));
    await refusedUnchanged(/Different customer/);
  });

  it("refuses when one side's address is unknown, or a waiting sender's address is another one", async () => {
    await customer(id(101), "anna@exempel.se");
    await customer(id(102), null);
    await seed(id(102), id(101));
    await refusedUnchanged(/Different customer/);
    await db.exec(`DELETE FROM public.messages; DELETE FROM public.threads;`);
    await seed(id(102), id(101), { srcPending: { name: "Per", email: "per@exempel.se" } });
    await refusedUnchanged(/Different customer/);
  });

  it("merges two customer rows with the same address (case and spaces ignored) and a waiting sender with that address", async () => {
    await customer(id(101), "anna@exempel.se");
    await customer(id(102), " Anna@Exempel.SE ");
    await seed(id(102), id(101));
    expect(await merge()).toEqual({ id: TGT, merged_from: SRC });
    expect(await count("messages", `thread_id = '${TGT}'`)).toBe(2);

    await customer(id(103), null);
    await thread(id(3), id(103), { pending: { name: "Anna", email: "ANNA@exempel.se" } });
    expect(await r(MA, `SELECT public.estim_merge_email_thread('${id(3)}','${TGT}') AS r`)).toEqual({ id: TGT, merged_from: id(3) });
  });

  it("merges two threads of the same customer row even without an address", async () => {
    await customer(id(101), null);
    await seed(id(101), id(101));
    expect(await merge()).toEqual({ id: TGT, merged_from: SRC });
  });

  it("leaves the kept thread with an empty draft row when it had none, and never changes an existing draft", async () => {
    await customer(id(101), "anna@exempel.se");
    await seed(id(101), id(101));
    await draftRow(SRC, "Källans utkast", false);
    expect(await merge()).toEqual({ id: TGT, merged_from: SRC });
    expect(await draftOf(TGT)).toEqual({ text: "", edited: false, warnings: [], needs_review: true, channel: "email" });
    expect(await draftOf(SRC)).toBeUndefined();

    await thread(id(4), id(101));
    await db.exec(`UPDATE public.drafts SET text = 'Min text', edited = true, warnings = '["Kontrollera"]', needs_review = false WHERE thread_id = '${TGT}'`);
    expect(await r(MA, `SELECT public.estim_merge_email_thread('${id(4)}','${TGT}') AS r`)).toEqual({ id: TGT, merged_from: id(4) });
    expect(await draftOf(TGT)).toEqual({ text: "Min text", edited: true, warnings: ["Kontrollera"], needs_review: false, channel: "email" });
  });

  it("keeps today's other refusals: another company, anon, a WhatsApp thread, quotes, AI busy", async () => {
    await customer(id(101), "anna@exempel.se");
    await seed(id(101), id(101));
    expect(await merge(MB)).toMatch(/Not allowed/);
    expect(await as("anon", `SELECT public.estim_merge_email_thread('${SRC}','${TGT}')`)).toMatch(/permission denied/);
    await thread(id(5), id(101), { channel: "wa" });
    expect(await r(MA, `SELECT public.estim_merge_email_thread('${id(5)}','${TGT}') AS r`)).toMatch(/Not allowed/);
    await db.exec(`INSERT INTO public.quotes(company_id, thread_id, status) VALUES ('${A}','${SRC}','skickad')`);
    expect(await merge()).toMatch(/Has quotes/);
    await db.exec(`DELETE FROM public.quotes; INSERT INTO public.ai_jobs(company_id, thread_id, state) VALUES ('${A}','${TGT}','running')`);
    expect(await merge()).toMatch(/AI busy/);
  });
});

describe("estim_case_merge through estim_case_choose (e-mail)", () => {
  const PARENT = id(1), YOUNG = id(2), CUST = id(101);
  const seed = async (o: { channel?: string; parentStatus?: string } = {}) => {
    const channel = o.channel ?? "email";
    await customer(CUST, "anna@exempel.se");
    await thread(PARENT, CUST, { channel, status: o.parentStatus ?? "skickad" });
    await thread(YOUNG, CUST, { channel, status: "svar" });
    await message(id(11), PARENT, "2026-12-09T10:00:00Z", { channel });
    await message(id(12), YOUNG, "2026-12-10T10:00:00Z", { channel });
    await conversation(PARENT, PARENT, YOUNG);
    await choice(YOUNG, PARENT);
  };
  const samma = () => r(MA, `SELECT public.estim_case_choose('${YOUNG}','samma') AS r`);
  const ISO = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"+00:00"')`;
  const heldAt = (tid: string) => one<string>(`SELECT ${ISO("held_at")} AS v FROM public.draft_person_holds WHERE thread_id = '${tid}'`);
  /** What write-reply's readHold (supabase/functions/_shared/person-draft.ts) returns for the thread now. */
  const writeReplyHold = async (tid: string) => {
    const row = (await db.query(`SELECT person_text, by_person, ${ISO("held_at")} AS held_at, ai_text, warnings
      FROM public.draft_person_holds WHERE thread_id = '${tid}'`)).rows[0] ?? null;
    const messages = (await db.query<{ from: string; text: string; created_at: string }>(`SELECT "from", text, ${ISO("created_at")} AS created_at
      FROM public.messages WHERE thread_id = '${tid}' ORDER BY created_at`)).rows;
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: row, error: null }) };
    return readHold({ from: () => query }, A, tid, messages);
  };
  /** A customer message as estim_receive_email stores it: the message and the draft reset in one transaction. */
  const receive = (tid: string) => db.exec(`BEGIN;
    INSERT INTO public.messages(company_id, thread_id, "from", channel, text) VALUES ('${A}','${tid}','kund','email','Hallå?');
    INSERT INTO public.drafts(company_id,thread_id,channel,text,needs_review) VALUES('${A}','${tid}','email','',true)
    ON CONFLICT(thread_id) DO UPDATE SET text='',needs_review=true,edited=false;
    COMMIT;`);

  it("refuses a won target and changes nothing", async () => {
    await seed({ parentStatus: "vunnen" });
    await draftRow(PARENT, "", false);
    const before = await snapshot();
    expect(await samma()).toMatch(/Case won/);
    expect(await snapshot()).toEqual(before);
  });

  it("puts a person's edited draft into the target's draft, holds it with the target's AI text as the suggestion, and warns", async () => {
    await seed();
    await draftRow(YOUNG, "Hej Anna! Vi tar altanbelysningen också.", true, ["Kontrollera antal"]);
    await draftRow(PARENT, "AI:s utkast för laddboxen", false, ["AI-varning"]);
    expect(await samma()).toEqual({ id: PARENT, merged_from: YOUNG, choice: "samma", warnings: ["person_draft_moved"] });
    expect(await draftOf(PARENT)).toEqual({
      text: "Hej Anna! Vi tar altanbelysningen också.", edited: true, warnings: ["Kontrollera antal"], needs_review: true, channel: "email",
    });
    expect(await holdOf(PARENT)).toEqual({
      person_text: "Hej Anna! Vi tar altanbelysningen också.", by_person: true, warnings: ["Kontrollera antal"], ai_text: "AI:s utkast för laddboxen",
    });
    expect(await one<unknown>(`SELECT ai_warnings AS v FROM public.draft_person_holds WHERE thread_id = '${PARENT}'`)).toEqual(["AI-varning"]);
    // Held at the newest customer message (now in the target), so write-reply's job for it takes the person's text.
    expect(await heldAt(PARENT)).toBe("2026-12-10T10:00:00.000000+00:00");
    expect(await writeReplyHold(PARENT)).toMatchObject({ person_text: "Hej Anna! Vi tar altanbelysningen också.", by_person: true });
    expect(await exists(YOUNG)).toBe(false);
  });

  it("creates the target's draft row with the person's text when the target had none", async () => {
    await seed();
    await draftRow(YOUNG, "Min text", true);
    await samma();
    expect(await draftOf(PARENT)).toEqual({ text: "Min text", edited: true, warnings: [], needs_review: true, channel: "email" });
    expect(await holdOf(PARENT)).toEqual({ person_text: "Min text", by_person: true, warnings: [], ai_text: null });
  });

  it("keeps the person's text through the customer's next message (the applied trigger holds it as a person's text)", async () => {
    await seed();
    await draftRow(YOUNG, "Min text", true, ["Kontrollera"]);
    await draftRow(PARENT, "AI-text i målet", false);
    await samma();
    await receive(PARENT);
    expect(await draftOf(PARENT)).toMatchObject({ text: "", edited: false });
    expect(await holdOf(PARENT)).toEqual({ person_text: "Min text", by_person: true, warnings: ["Kontrollera"], ai_text: null });
    expect(await writeReplyHold(PARENT)).toMatchObject({ person_text: "Min text", by_person: true, warnings: ["Kontrollera"] });
  });

  it("holds the text now when the company wrote last in the target, so the app still offers it", async () => {
    await seed();
    await message(id(13), PARENT, "2026-12-11T10:00:00Z", { from: "vv" });
    await draftRow(YOUNG, "Min text", true);
    await samma();
    expect(await one<boolean>(`SELECT held_at > '2026-12-11T10:00:00Z' AS v FROM public.draft_person_holds WHERE thread_id = '${PARENT}'`)).toBe(true);
    expect(await draftOf(PARENT)).toMatchObject({ text: "Min text", edited: true });
  });

  it("moves a fresh held person text of the merged case when its draft is the AI's", async () => {
    await seed();
    await draftRow(YOUNG, "AI-utkast", false);
    await holdRow(YOUNG, "Personens text", true, ["Varning"]);
    await draftRow(PARENT, "AI-text i målet", false);
    expect(await samma()).toEqual({ id: PARENT, merged_from: YOUNG, choice: "samma", warnings: ["person_draft_moved"] });
    expect(await draftOf(PARENT)).toMatchObject({ text: "Personens text", edited: true, warnings: ["Varning"] });
    expect(await holdOf(PARENT)).toEqual({ person_text: "Personens text", by_person: true, warnings: ["Varning"], ai_text: "AI-text i målet" });
  });

  it("ignores a stale held text of the merged case: older than its newest customer message, or answered since", async () => {
    await seed();
    await draftRow(YOUNG, "AI-utkast", false);
    await holdRow(YOUNG, "Gammal text", true, [], "2026-12-10T09:00:00Z");
    expect(await samma()).toEqual({ id: PARENT, merged_from: YOUNG, choice: "samma" });
    expect(await count("draft_person_holds")).toBe(0);
    expect(await draftOf(PARENT)).toMatchObject({ text: "", edited: false });

    await db.close();
    db = await database();
    await seed();
    await message(id(14), YOUNG, "2026-12-10T11:00:00Z", { from: "vv" });
    await holdRow(YOUNG, "Besvarad text", true, [], "2026-12-10T10:30:00Z");
    expect(await samma()).toEqual({ id: PARENT, merged_from: YOUNG, choice: "samma" });
    expect(await count("draft_person_holds")).toBe(0);
  });

  it("refuses when both cases have a person's text: a fresh target hold or the target's edited draft", async () => {
    await seed();
    await draftRow(YOUNG, "Min text i det nya ärendet", true);
    await holdRow(PARENT, "Min färska text i målet", true);
    let before = await snapshot();
    expect(await samma()).toMatch(/Person draft conflict/);
    expect(await snapshot()).toEqual(before);

    await db.exec(`DELETE FROM public.draft_person_holds`);
    await draftRow(PARENT, "Min text i målet", true);
    before = await snapshot();
    expect(await samma()).toMatch(/Person draft conflict/);
    expect(await snapshot()).toEqual(before);
  });

  it("replaces a stale person hold on the target instead of refusing (nobody can see it)", async () => {
    await seed();
    await draftRow(YOUNG, "Min text", true);
    await holdRow(PARENT, "Veckogammal text", true, [], "2026-12-01T00:00:00Z");
    expect(await samma()).toEqual({ id: PARENT, merged_from: YOUNG, choice: "samma", warnings: ["person_draft_moved"] });
    expect(await holdOf(PARENT)).toMatchObject({ person_text: "Min text", by_person: true });
  });

  it("deletes an AI-only draft as today, with no hold and no warning", async () => {
    await seed();
    await draftRow(YOUNG, "AI-utkast", false);
    await draftRow(PARENT, "", false);
    expect(await samma()).toEqual({ id: PARENT, merged_from: YOUNG, choice: "samma" });
    expect(await count("draft_person_holds")).toBe(0);
    expect(await draftOf(YOUNG)).toBeUndefined();
  });
});

describe("WhatsApp case merges are unchanged", () => {
  const PARENT = id(1), YOUNG = id(2), CUST = id(101);
  /** Runs the same seed and call on the applied functions and on this file's; returns both outcomes. */
  async function both(seed: () => Promise<void>, act: () => Promise<unknown>) {
    const out: { result: unknown; after: Awaited<ReturnType<typeof snapshot>> }[] = [];
    for (const apply of [false, true]) {
      await db.close();
      db = await database({ apply });
      expect(await liveSum(PROC.case)).toBe(md5(bodyOf(apply ? PROPOSED.case : APPLIED.case)));
      await seed();
      const result = await act();
      out.push({ result, after: await snapshot() });
    }
    return out;
  }
  const base = async (channel: string, parentStatus: string) => {
    await customer(CUST, "anna@exempel.se");
    await thread(PARENT, CUST, { channel, status: parentStatus });
    await thread(YOUNG, CUST, { channel });
    await message(id(11), PARENT, "2026-12-09T10:00:00Z", { channel });
    await message(id(12), YOUNG, "2026-12-10T10:00:00Z", { channel });
    await conversation(PARENT, PARENT, YOUNG);
    await choice(YOUNG, PARENT);
  };
  const samma = () => r(MA, `SELECT public.estim_case_choose('${YOUNG}','samma') AS r`);
  const scenarios: [string, (channel: string) => Promise<void>][] = [
    ["won target, person's draft, target without a draft row", async ch => {
      await base(ch, "vunnen");
      await draftRow(YOUNG, "Personens text", true, ["Varning"], ch);
    }],
    ["person texts on both sides and a person hold on the target", async ch => {
      await base(ch, "skickad");
      await draftRow(YOUNG, "Personens text", true, [], ch);
      await draftRow(PARENT, "Målets text", true, [], ch);
      await holdRow(PARENT, "Hållen text", true);
    }],
    ["a held person text in the merged case", async ch => {
      await base(ch, "skickad");
      await holdRow(YOUNG, "Hållen text", true);
    }],
    ["AI busy", async ch => {
      await base(ch, "skickad");
      await db.exec(`INSERT INTO public.ai_jobs(company_id, thread_id, state) VALUES ('${A}','${PARENT}','running')`);
    }],
  ];

  for (const [name, seed] of scenarios) {
    it(`gives the applied result and rows: ${name}`, async () => {
      const [applied, proposed] = await both(() => seed("wa"), samma);
      expect(proposed).toEqual(applied);
    });
  }

  it("the same comparison sees the e-mail change, so it would catch a WhatsApp one", async () => {
    const [applied, proposed] = await both(() => scenarios[0]![1]("email"), samma);
    expect(applied!.result).toEqual({ id: PARENT, merged_from: YOUNG, choice: "samma" });
    expect(proposed!.result).toMatch(/Case won/);
  });
});

describe("estim_receive_email_store_only", () => {
  const T = id(1), CUST = id(101);
  const payload = (o: Record<string, unknown> = {}) => JSON.stringify({
    text: "Nyhetsbrev från leverantören", provider_message_id: "p-1", rfc_message_id: "<r-1@x>", in_reply_to: "<ours@estim>",
    email_subject: "Re: Offert", sent_at: "2026-12-20T08:00:00Z", ...o,
  }).replace(/'/g, "''");
  const store = (o: Record<string, unknown> = {}, tid = T, company = A, who = "service") =>
    r(who, `SELECT public.estim_receive_email_store_only('${company}','${payload(o)}'::jsonb,'${tid}') AS r`);

  beforeEach(async () => {
    await customer(CUST, "anna@exempel.se");
    await thread(T, CUST, { status: "skickad" });
    await message(id(11), T, "2026-12-19T08:00:00Z");
  });

  it("stores the message without touching the draft, without an AI job and without a hold, and audits it", async () => {
    await draftRow(T, "Min text till kunden", true, ["Kontrollera pris"]);
    const before = await draftOf(T);
    const out = await store() as Record<string, unknown>;
    expect(out).toMatchObject({ id: T, job_id: null, duplicate: false, stored_only: true });
    const mid = out["message_id"] as string;
    expect(await draftOf(T)).toEqual(before);
    expect(await count("ai_jobs")).toBe(0);
    expect(await count("draft_person_holds")).toBe(0);
    // Marked, so readers of "the latest customer message" can skip it; members read their own company's marks only.
    expect(await count("message_store_only", `message_id = '${mid}' AND company_id = '${A}'`)).toBe(1);
    expect(await as(MA, `SELECT message_id FROM public.message_store_only`)).toEqual([{ message_id: mid }]);
    expect(await as(MB, `SELECT message_id FROM public.message_store_only`)).toEqual([]);
    expect(await as(MA, `DELETE FROM public.message_store_only`)).toMatch(/permission denied/);
    expect((await db.query(`SELECT thread_id, "from", channel, text, provider_message_id, rfc_message_id, in_reply_to, email_subject, sent_at
      FROM public.messages WHERE id = '${mid}'`)).rows[0]).toEqual({
      thread_id: T, from: "kund", channel: "email", text: "Nyhetsbrev från leverantören", provider_message_id: "p-1",
      rfc_message_id: "<r-1@x>", in_reply_to: "<ours@estim>", email_subject: "Re: Offert", sent_at: new Date("2026-12-20T08:00:00Z"),
    });
    expect((await db.query(`SELECT status, read, last_message_at FROM public.threads WHERE id = '${T}'`)).rows[0]).toEqual({
      status: "skickad", read: false, last_message_at: new Date("2026-12-20T08:00:00Z"),
    });
    expect((await db.query(`SELECT user_id, event, "after" FROM public.audit_log`)).rows).toEqual([
      { user_id: null, event: "Mejl sparat utan AI", after: { thread_id: T, message_id: mid } },
    ]);
  });

  it("creates an empty draft row only when the thread has none", async () => {
    await store();
    expect(await draftOf(T)).toEqual({ text: "", edited: false, warnings: [], needs_review: true, channel: "email" });
  });

  it("keeps a won thread won, and answers a duplicate without storing it again", async () => {
    await db.exec(`UPDATE public.threads SET status = 'vunnen' WHERE id = '${T}'`);
    await store();
    expect(await one<string>(`SELECT status AS v FROM public.threads WHERE id = '${T}'`)).toBe("vunnen");
    expect(await store()).toEqual({ duplicate: true });
    // A provider retry after the thread was merged away is still a duplicate, not a refusal.
    expect(await store({}, id(99))).toEqual({ duplicate: true });
    expect(await count("messages")).toBe(2);
    expect(await count("message_store_only")).toBe(1);
  });

  it("refuses a WhatsApp thread, another company's thread, a completed case, empty text, an inactive company and callers other than the server", async () => {
    await thread(id(2), CUST, { channel: "wa" });
    expect(await store({}, id(2))).toMatch(/Not allowed/);
    expect(await store({}, T, B)).toMatch(/Not allowed/);
    expect(await store({ text: "  " })).toMatch(/Invalid message/);
    expect(await store({}, T, A, MA)).toMatch(/permission denied/);
    expect(await store({}, T, A, "anon")).toMatch(/permission denied/);
    await db.exec(`INSERT INTO public.thread_cases(thread_id, company_id, completed_at, completed_by) VALUES ('${T}','${A}', now(), '${MA}')`);
    expect(await store()).toMatch(/Case completed/);
    await db.exec(`UPDATE public.companies SET active = false WHERE id = '${A}'`);
    expect(await store()).toMatch(/Inactive company/);
    expect(await count("messages")).toBe(1);
  });
});

describe("estim_case_choose_target", () => {
  const PARENT = id(1), OTHER = id(2), YOUNG = id(3), ELSEWHERE = id(4), CUST = id(101);
  const choose = (target: string, version: number | null, who = MA, tid = YOUNG) =>
    r(who, `SELECT public.estim_case_choose_target('${tid}','${target}',${version === null ? "NULL" : version}) AS r`);

  beforeEach(async () => {
    await customer(CUST, "anna@exempel.se");
    await thread(PARENT, CUST, { status: "skickad" });
    await thread(OTHER, CUST, { status: "svar" });
    await thread(YOUNG, CUST, { status: "svar" });
    await thread(ELSEWHERE, CUST, { status: "svar" });
    await message(id(11), PARENT, "2026-12-08T10:00:00Z");
    await message(id(12), OTHER, "2026-12-09T10:00:00Z");
    await message(id(13), YOUNG, "2026-12-10T10:00:00Z");
    await conversation(PARENT, PARENT, OTHER, YOUNG);
    await choice(YOUNG, PARENT);
    await db.exec(`INSERT INTO public.quotes(company_id, thread_id, status, version) VALUES
      ('${A}','${OTHER}','utkast',1), ('${A}','${OTHER}','utkast',2), ('${A}','${PARENT}','skickad',1)`);
  });

  it("merges into the chosen case at the expected version and audits the stored parent and the target", async () => {
    expect(await choose(OTHER, 2)).toEqual({
      id: OTHER, merged_from: YOUNG, choice: "samma", parent_thread_id: PARENT, target_thread_id: OTHER,
    });
    expect(await exists(YOUNG)).toBe(false);
    expect(await count("messages", `thread_id = '${OTHER}'`)).toBe(2);
    expect(await count("case_choices")).toBe(0);
    expect((await db.query(`SELECT user_id, event, "after" FROM public.audit_log ORDER BY event`)).rows).toEqual([
      { user_id: MA, event: "Tråd sammanslagen", after: { thread_id: OTHER, from_thread_id: YOUNG } },
      { user_id: MA, event: "Val för nytt jobb", after: {
        thread_id: YOUNG, parent_thread_id: PARENT, target_thread_id: OTHER, target_version: 2, choice: "samma",
      } },
    ]);
    expect(await draftOf(OTHER)).toMatchObject({ text: "", channel: "email" });
  });

  it("accepts the stored parent and a target without a quote when the expected version is NULL", async () => {
    await db.exec(`DELETE FROM public.quotes WHERE thread_id = '${OTHER}'`);
    expect(await choose(OTHER, null)).toMatchObject({ id: OTHER, target_thread_id: OTHER });
  });

  it("refuses a stale picker, and every refusal changes nothing", async () => {
    const before = await snapshot();
    expect(await choose(OTHER, 1)).toMatch(/Stale target/);
    expect(await choose(OTHER, null)).toMatch(/Stale target/);
    expect(await choose(PARENT, null)).toMatch(/Stale target/);
    expect(await choose(YOUNG, 1)).toMatch(/Invalid target/);
    expect(await choose(ELSEWHERE, null)).toMatch(/Not same conversation/);
    expect(await choose(OTHER, 2, MB)).toMatch(/Not allowed/);
    expect(await as("anon", `SELECT public.estim_case_choose_target('${YOUNG}','${OTHER}',2)`)).toMatch(/permission denied/);
    expect(await choose(OTHER, 2, MA, PARENT)).toMatch(/Not allowed/);
    expect(await snapshot()).toEqual(before);
  });

  it("refuses a won or completed case and a choice already made 'eget'", async () => {
    await db.exec(`UPDATE public.threads SET status = 'vunnen' WHERE id = '${OTHER}'`);
    expect(await choose(OTHER, 2)).toMatch(/Case won/);
    await db.exec(`UPDATE public.threads SET status = 'svar' WHERE id = '${OTHER}';
      INSERT INTO public.thread_cases(thread_id, company_id, completed_at, completed_by) VALUES ('${OTHER}','${A}', now(), '${MA}')`);
    expect(await choose(OTHER, 2)).toMatch(/Case completed/);
    await db.exec(`UPDATE public.case_choices SET state = 'eget', chosen_by = '${MA}', chosen_at = now()`);
    expect(await choose(PARENT, 1)).toMatch(/Already chosen/);
  });

  it("refuses a won target on WhatsApp too (a new function, so no existing behaviour changes)", async () => {
    await db.exec(`DELETE FROM public.case_choices; DELETE FROM public.case_conversations;`);
    await thread(id(5), CUST, { channel: "wa", status: "vunnen" });
    await thread(id(6), CUST, { channel: "wa" });
    await conversation(id(5), id(5), id(6));
    await choice(id(6), id(5));
    expect(await choose(id(5), null, MA, id(6))).toMatch(/Case won/);
    expect(await exists(id(6))).toBe(true);
  });

  it("leaves the existing two-argument estim_case_choose working", async () => {
    expect(await r(MA, `SELECT public.estim_case_choose('${YOUNG}','fraga') AS r`)).toEqual({ thread_id: YOUNG, choice: "fraga" });
  });
});
