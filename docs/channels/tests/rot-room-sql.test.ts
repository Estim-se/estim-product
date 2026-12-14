// Real PostgreSQL (PGlite) checks of docs/channels/rot-room.sql: quotes allow 1-20 owners and a room per person
// (rot_room), the four replaced functions are today's text with only the listed edits, old payloads give the same
// rows as today, invalid rooms are refused, and the rollback restores today's catalog exactly. The real bodies are read
// from the migrations and docs files they were last defined in. Synthetic data only: two companies, one member each.
// Needs docs/channels/portal-choice-version.sql (pull request #339), which this proposal builds on.
// Kept outside default discovery until the SQL is applied; it then moves to src/test and runs with `bun run test`.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Several tests build extra databases (today's state next to the proposal); each PGlite start takes a moment.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const root = resolve(__dirname, "../../..");
const file = (path: string) => readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n");
const PORTAL_CHOICE = "docs/channels/portal-choice-version.sql";
if (!existsSync(resolve(root, PORTAL_CHOICE))) {
  throw new Error(`${PORTAL_CHOICE} is missing: docs/channels/rot-room.sql builds on it (merge pull request #339 first)`);
}
const sql = file("docs/channels/rot-room.sql");
const undo = file("docs/channels/rot-room-rollback.sql");

/** The last definition in a file that starts with `start`, up to and including `end`. */
function between(text: string, start: string, end: string): string {
  const a = text.lastIndexOf(start);
  const b = text.indexOf(end, a);
  if (a < 0 || b < 0) throw new Error(`definition not found: ${start}`);
  return text.slice(a, b + end.length);
}

type Name = "QUOTE" | "JOB" | "DECIDE" | "V2";
const HEADS: Record<Name, [string, string]> = {
  QUOTE: ["CREATE OR REPLACE FUNCTION public.estim_quote(tid uuid, payload jsonb)", "$function$;"],
  JOB: ["CREATE OR REPLACE FUNCTION public.estim_job_quote(", "GRANT EXECUTE ON FUNCTION public.estim_job_quote(uuid, uuid, jsonb) TO service_role;"],
  DECIDE: ["CREATE OR REPLACE FUNCTION public.estim_quote_portal_decide(",
    "GRANT EXECUTE ON FUNCTION public.estim_quote_portal_decide(text, text, text, jsonb, text, text) TO service_role;"],
  V2: ["CREATE OR REPLACE FUNCTION public.estim_quote_portal_decide_v2(",
    "GRANT EXECUTE ON FUNCTION public.estim_quote_portal_decide_v2(text, text, text, jsonb, text, text) TO service_role;"],
};
const SOURCES: Record<Name, string> = {
  QUOTE: "supabase/migrations/20261119073634_e017b0e1-dee1-4fb4-a598-4188d621518d.sql",
  JOB: "docs/channels/quote-keep-settings.sql",
  DECIDE: "supabase/migrations/20261209224117_02d0cb68-2210-458e-8965-d31a7c1ded72.sql",
  V2: PORTAL_CHOICE,
};
const NAMES: Name[] = ["QUOTE", "JOB", "DECIDE", "V2"];
const PROC: Record<Name, string> = {
  QUOTE: "estim_quote(uuid,jsonb)",
  JOB: "estim_job_quote(uuid,uuid,jsonb)",
  DECIDE: "estim_quote_portal_decide(text,text,text,jsonb,text,text)",
  V2: "estim_quote_portal_decide_v2(text,text,text,jsonb,text,text)",
};
const TODAY = Object.fromEntries(NAMES.map(n => [n, between(file(SOURCES[n]), ...HEADS[n])])) as Record<Name, string>;
const PROPOSED = Object.fromEntries(NAMES.map(n => [n, between(sql, ...HEADS[n])])) as Record<Name, string>;

/** The whole change to each function, as exact replacements of today's text (each must match exactly once). */
const EDITS: Record<Name, [string, string][]> = {
  QUOTE: [
    ["END IF; END LOOP;\n", "END IF; END LOOP;\n"
      + "IF coalesce(jsonb_typeof(clean->'rotRoom'),'null')<>'null' AND public.estim_rot_room(clean->'rotRoom') IS NULL THEN RAISE EXCEPTION 'Invalid ROT room'; END IF;\n"],
    ["lines,status) VALUES(", "lines,status,rot_room) VALUES("],
    ["clean->'lines','utkast');", "clean->'lines','utkast',public.estim_rot_room(clean->'rotRoom'));"],
  ],
  JOB: [
    ["v_owners int; v_add_on boolean; v_prisform text;", "v_owners int; v_add_on boolean; v_prisform text; v_rot_room integer[];"],
    ["v_prisform := old.prisform;", "v_prisform := old.prisform; v_rot_room := old.rot_room;"],
    ["    v_prisform := coalesce(nullif(payload->>'prisform', ''), 'ungefar');\n",
      "    v_prisform := coalesce(nullif(payload->>'prisform', ''), 'ungefar');\n"
      + "    v_rot_room := public.estim_rot_room(payload->'rotRoom');\n"
      + "    IF v_rot_room IS NULL AND coalesce(jsonb_typeof(payload->'rotRoom'), 'null') <> 'null' THEN\n"
      + "      RAISE EXCEPTION 'Invalid quote settings';\n"
      + "    END IF;\n"],
    ["IF v_owners NOT IN (1, 2)", "IF v_owners NOT BETWEEN 1 AND 20"],
    ["owners, add_on, prisform, lines)\n", "owners, add_on, prisform, lines, rot_room)\n"],
    ["v_owners, v_add_on, v_prisform, payload->'lines');", "v_owners, v_add_on, v_prisform, payload->'lines', v_rot_room);"],
  ],
  DECIDE: [
    ["(p_choice->>'owners') NOT IN ('1', '2')", "(p_choice->>'owners') !~ '^([1-9]|1[0-9]|20)$'"],
    ["    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_choice');\n  END IF;\n",
      "    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_choice');\n  END IF;\n"
      + "  -- ROT room: one amount per person, as many as the chosen owners (else the sent ones). Owners are checked above.\n"
      + "  IF p_choice IS NOT NULL AND p_choice ? 'rotRoom' AND (\n"
      + "    public.estim_rot_room(p_choice->'rotRoom') IS NULL\n"
      + "    OR cardinality(public.estim_rot_room(p_choice->'rotRoom')) <> CASE\n"
      + "      WHEN p_choice ? 'owners' THEN (p_choice->>'owners')::int\n"
      + "      WHEN sq.snapshot->>'owners' ~ '^([1-9]|1[0-9]|20)$' THEN (sq.snapshot->>'owners')::int\n"
      + "      ELSE 1\n"
      + "    END\n"
      + "  ) THEN\n"
      + "    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_choice');\n"
      + "  END IF;\n"],
  ],
  V2: [
    ["  new_add_on boolean;\n", "  new_add_on boolean;\n  sent_rot_room integer[];\n  new_rot_room integer[];\n"],
    ["  sent_add_on := coalesce((sq.snapshot->>'add_on')::boolean, false);\n",
      "  sent_add_on := coalesce((sq.snapshot->>'add_on')::boolean, false);\n"
      + "  sent_rot_room := public.estim_rot_room(sq.snapshot->'rot_room');\n"],
    ["  IF new_owners = sent_owners AND new_add_on = sent_add_on THEN\n",
      "  -- The customer's room per person; without one, the sent room while the owners are the same, else 50 000 each.\n"
      + "  new_rot_room := CASE WHEN p_choice ? 'rotRoom' THEN public.estim_rot_room(p_choice->'rotRoom')\n"
      + "    WHEN new_owners = sent_owners THEN sent_rot_room END;\n"
      + "  IF new_owners = sent_owners AND new_add_on = sent_add_on AND new_rot_room IS NOT DISTINCT FROM sent_rot_room THEN\n"],
    ["owners, add_on, prisform, lines, status)\n", "owners, add_on, prisform, lines, status, rot_room)\n"],
    ["latest.prisform, latest.lines, latest.status);", "latest.prisform, latest.lines, latest.status, new_rot_room);"],
  ],
};

const bodyOf = (def: string) => {
  const open = def.includes("AS $function$") ? "AS $function$" : "AS $$";
  const close = open === "AS $$" ? "$$" : "$function$";
  const a = def.indexOf(open) + open.length;
  return def.slice(a, def.indexOf(close, a));
};
const md5 = (text: string) => createHash("md5").update(text).digest("hex");
/** Today's function with one extra space at the start of its body: a different checksum, the same behaviour. */
const tweak = (def: string) => def.replace(def.includes("AS $function$") ? "AS $function$" : "AS $$", m => `${m} `);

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
CREATE TABLE public.audit_log(seq bigserial PRIMARY KEY, company_id uuid, user_id uuid, event text, "before" jsonb, "after" jsonb);
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role, authenticated;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO service_role, authenticated;
`;

const A = "11111111-1111-4111-8111-111111111111";
const B = "99999999-9999-4999-8999-999999999999";
const MEMBER_A = "22222222-2222-4222-8222-222222222222";
const MEMBER_B = "44444444-4444-4444-8444-444444444444";
const T = "aaaaaaaa-0000-4000-8000-000000000001";  // saved by a member through estim_quote
const T2 = "aaaaaaaa-0000-4000-8000-000000000002"; // written by the AI job through estim_job_quote
const T3 = "aaaaaaaa-0000-4000-8000-000000000003"; // sent with 1 owner, no room in the snapshot
const T4 = "aaaaaaaa-0000-4000-8000-000000000004"; // sent with 2 owners and a room in the snapshot
const TB = "bbbbbbbb-0000-4000-8000-000000000001";
const S3 = "cccccccc-0000-4000-8000-000000000003";
const S4 = "cccccccc-0000-4000-8000-000000000004";
const TOKEN3 = "a".repeat(64);
const TOKEN4 = "b".repeat(64);
const LINES = `[{"t":"Byt uttag","q":2,"p":450}]`;

const SEED = `
INSERT INTO public.companies(id) VALUES ('${A}'), ('${B}');
INSERT INTO public.company_members VALUES ('${MEMBER_A}','${A}','owner'), ('${MEMBER_B}','${B}','owner');
INSERT INTO public.threads(id, company_id) VALUES ('${T}','${A}'), ('${T2}','${A}'), ('${T3}','${A}'), ('${T4}','${A}'), ('${TB}','${B}');
INSERT INTO public.quotes(company_id, thread_id, nr, version, owners, add_on, prisform, lines) VALUES
  ('${A}','${T3}','1003',1,1,false,'fast','${LINES}'), ('${A}','${T4}','1004',1,2,false,'fast','${LINES}');
INSERT INTO public.sent_quotes(id, company_id, thread_id, quote_nr, quote_version, prisform, snapshot, token_hash) VALUES
  ('${S3}','${A}','${T3}','1003',1,'fast','{"owners":1,"add_on":false}','${TOKEN3}'),
  ('${S4}','${A}','${T4}','1004',1,'fast','{"owners":2,"add_on":false,"rot_room":[50000,50000]}','${TOKEN4}');
`;

/** A database with today's functions, optionally without v2, with one function changed, or with the proposal. */
async function database(opts: { v2?: boolean; tweak?: Name; apply?: boolean } = {}): Promise<PGlite> {
  const d = new PGlite();
  await d.exec(SCHEMA);
  for (const n of NAMES) {
    if (n === "V2" && opts.v2 === false) continue;
    await d.exec(opts.tweak === n ? tweak(TODAY[n]) : TODAY[n]);
  }
  await d.exec(SEED);
  if (opts.apply) await d.exec(sql);
  return d;
}

/** Runs one query as a role; a failure answers with its message (and the open transaction is rolled back). */
async function as<R = Record<string, unknown>>(d: PGlite, who: string, query: string): Promise<R[] | string> {
  const role = who === "service" ? "SET ROLE service_role" : who === "anon" ? "SET ROLE anon"
    : `SET ROLE authenticated; SELECT set_config('t.uid','${who}',false)`;
  await d.exec(role);
  try { return (await d.query<R>(query)).rows; }
  catch (e) { await d.exec("ROLLBACK").catch(() => undefined); return (e as Error).message; }
  finally { await d.exec("RESET ROLE; SELECT set_config('t.uid','',false)"); }
}
/** The single value of a call as a role, or the error message. */
async function call<V = unknown>(d: PGlite, who: string, expr: string): Promise<V | string> {
  const rows = await as<{ v: V }>(d, who, `SELECT ${expr} AS v`);
  return typeof rows === "string" ? rows : rows[0]!.v;
}
const one = async <V>(d: PGlite, query: string) => (await d.query<{ v: V }>(query)).rows[0]!.v;

const quote = (d: PGlite, payload: object, tid = T, who = MEMBER_A) =>
  call<number>(d, who, `public.estim_quote('${tid}', '${JSON.stringify(payload)}'::jsonb)`);
const job = (d: PGlite, payload: object, tid = T2) =>
  call<number>(d, "service", `public.estim_job_quote('${A}', '${tid}', '${JSON.stringify(payload)}'::jsonb)`);
const decide = (d: PGlite, token: string, decision: string, choice: object | null) =>
  call<Record<string, unknown>>(d, "service",
    `public.estim_quote_portal_decide('${token}','${decision}','Anna',${choice === null ? "NULL" : `'${JSON.stringify(choice)}'::jsonb`})`);
const decideV2 = (d: PGlite, token: string, decision: string, choice: object | null) =>
  call<Record<string, unknown>>(d, "service",
    `public.estim_quote_portal_decide_v2('${token}','${decision}','Anna',${choice === null ? "NULL" : `'${JSON.stringify(choice)}'::jsonb`})`);
const latest = async (d: PGlite, tid: string) => (await d.query<{ version: number; owners: number; add_on: boolean; rot_room: number[] | null }>(
  `SELECT version, owners, add_on, rot_room FROM public.quotes WHERE thread_id='${tid}' ORDER BY version DESC LIMIT 1`)).rows[0]!;
const lines = JSON.parse(LINES) as unknown[];

const CATALOG = `
SELECT 'function' AS kind, p.oid::regprocedure::text AS name, concat_ws(' | ', md5(replace(p.prosrc, chr(13), '')), p.prosecdef::text,
  p.provolatile::text, coalesce(p.proconfig::text, ''), coalesce(p.proacl::text, ''), pg_get_function_result(p.oid)) AS detail
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
UNION ALL SELECT 'constraint', conrelid::regclass::text || '.' || conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace
UNION ALL SELECT 'column', a.attrelid::regclass::text || '.' || a.attname, format_type(a.atttypid, a.atttypmod) || coalesce(' ' || a.attacl::text, '')
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
UNION ALL SELECT 'relation', c.oid::regclass::text, c.relkind::text || coalesce(' ' || c.relacl::text, '') FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
UNION ALL SELECT 'trigger', tgrelid::regclass::text || '.' || tgname, '' FROM pg_trigger WHERE NOT tgisinternal
UNION ALL SELECT 'policy', polrelid::regclass::text || '.' || polname, '' FROM pg_policy
ORDER BY 1, 2`;
type Entry = { kind: string; name: string; detail: string };
const catalog = async (d: PGlite) => (await d.query<Entry>(CATALOG)).rows;
const sums = async (d: PGlite) => Object.fromEntries(await Promise.all(NAMES.map(async n =>
  [n, await one<string>(d, `SELECT md5(replace(prosrc, chr(13), '')) AS v FROM pg_proc WHERE oid = 'public.${PROC[n]}'::regprocedure`)]))) as Record<Name, string>;

let db: PGlite;
beforeEach(async () => { db = await database({ apply: true }); });
afterEach(async () => { await db?.close(); });

describe("the proposal text", () => {
  it("changes each function only by the listed edits, keeping signature, security, search_path and grants", () => {
    for (const n of NAMES) {
      let expected = TODAY[n];
      for (const [from, to] of EDITS[n]) {
        expect(expected.split(from).length - 1, `${n}: ${from}`).toBe(1);
        expected = expected.replace(from, () => to);
      }
      expect(PROPOSED[n], n).toBe(expected);
    }
  });

  it("names today's checksums, and the rollback holds today's text verbatim", () => {
    expect(sql).toContain("2abfafd3b369d7ad0d6940d2ecdf4d09");
    expect(sql).toContain("2a0c710d8cb6db0affe59732090a53e9");
    expect(sql).toContain("859bcd9e838f44508a30617df3da64de");
    for (const n of NAMES) {
      expect(sql, n).toContain(`'${md5(bodyOf(TODAY[n]))}'`);
      expect(undo, n).toContain(TODAY[n]);
    }
    expect(md5(bodyOf(TODAY.QUOTE))).toBe("2abfafd3b369d7ad0d6940d2ecdf4d09");
    expect(md5(bodyOf(TODAY.JOB))).toBe("2a0c710d8cb6db0affe59732090a53e9");
    expect(md5(bodyOf(TODAY.DECIDE))).toBe("859bcd9e838f44508a30617df3da64de");
  });

  it("has no statement outside the helper, the quotes table and the four functions", () => {
    const top = [...sql.matchAll(/^(CREATE|ALTER|DROP|GRANT|REVOKE|COMMENT|INSERT|UPDATE|DELETE|TRUNCATE)\b[^\n(]*/gm)].map(m => m[0].trim());
    expect(top.filter(s => !/^INSERT INTO public\.(quotes|audit_log)$/.test(s))).toEqual([
      "CREATE OR REPLACE FUNCTION public.estim_rot_room",
      "REVOKE ALL ON FUNCTION public.estim_rot_room",
      "GRANT EXECUTE ON FUNCTION public.estim_rot_room",
      "ALTER TABLE public.quotes",
      "CREATE OR REPLACE FUNCTION public.estim_quote",
      "CREATE OR REPLACE FUNCTION public.estim_job_quote",
      "REVOKE ALL ON FUNCTION public.estim_job_quote",
      "GRANT EXECUTE ON FUNCTION public.estim_job_quote",
      "CREATE OR REPLACE FUNCTION public.estim_quote_portal_decide",
      "REVOKE ALL ON FUNCTION public.estim_quote_portal_decide",
      "GRANT EXECUTE ON FUNCTION public.estim_quote_portal_decide",
      "CREATE OR REPLACE FUNCTION public.estim_quote_portal_decide_v2",
      "REVOKE ALL ON FUNCTION public.estim_quote_portal_decide_v2",
      "GRANT EXECUTE ON FUNCTION public.estim_quote_portal_decide_v2",
    ]);
    const alter = between(sql, "ALTER TABLE public.quotes", ";");
    expect(alter.split("\n").filter(l => /^ {2}[A-Z]/.test(l)).map(l => l.trim().split(" ").slice(0, 3).join(" "))).toEqual([
      "DROP CONSTRAINT quotes_owners_check,", "ADD CONSTRAINT quotes_owners_check", "ADD COLUMN rot_room", "ADD CONSTRAINT quotes_rot_room_check",
    ]);
  });
});

describe("applying", () => {
  it("changes exactly the intended catalog objects and keeps security, search_path and grants of the four functions", async () => {
    const today = await database();
    const before = await catalog(today);
    await today.close();
    const after = await catalog(db);
    const key = (e: Entry) => `${e.kind} ${e.name}`;
    const was = new Map(before.map(e => [key(e), e.detail]));
    const now = new Map(after.map(e => [key(e), e.detail]));
    expect([...was.keys()].filter(k => !now.has(k))).toEqual([]);
    expect([...now.keys()].filter(k => !was.has(k)).sort()).toEqual([
      "column quotes.rot_room", "constraint quotes.quotes_rot_room_check", "function estim_rot_room(jsonb)"]);
    expect([...now.keys()].filter(k => was.has(k) && was.get(k) !== now.get(k)).sort()).toEqual([
      "constraint quotes.quotes_owners_check", ...NAMES.map(n => `function ${PROC[n]}`).sort()]);
    for (const n of NAMES) {
      const k = `function ${PROC[n]}`;
      expect(now.get(k)!.split(" | ").slice(1), n).toEqual(was.get(k)!.split(" | ").slice(1));
    }
    const s = await sums(db);
    for (const n of NAMES) expect(sql, n).toContain(s[n]);
  });

  it("stops when a replaced function differs, v2 is missing, the owners check differs or it already ran", async () => {
    const msg: Record<Name, RegExp> = {
      QUOTE: /estim_quote differs/, JOB: /estim_job_quote differs/,
      DECIDE: /estim_quote_portal_decide differs/, V2: /estim_quote_portal_decide_v2 differs/,
    };
    const stops = async (d: PGlite, pattern: RegExp) => {
      await expect(d.exec(sql)).rejects.toThrow(pattern);
      await d.exec("ROLLBACK");
      expect(await one<number>(d, "SELECT count(*)::int AS v FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='rot_room'")).toBe(0);
      await d.close();
    };
    for (const n of NAMES) await stops(await database({ tweak: n }), msg[n]);
    await stops(await database({ v2: false }), /apply docs\/channels\/portal-choice-version\.sql first/);
    const changed = await database();
    await changed.exec("ALTER TABLE public.quotes DROP CONSTRAINT quotes_owners_check, ADD CONSTRAINT quotes_owners_check CHECK (owners BETWEEN 1 AND 3)");
    await stops(changed, /quotes_owners_check is not CHECK/);
    await expect(db.exec(sql)).rejects.toThrow(/estim_quote differs/);
    await db.exec("ROLLBACK");
  });
});

describe("old payloads", () => {
  it("give the same rows, audit entries and answers as today, with rot_room NULL", async () => {
    const run = async (d: PGlite) => {
      const answers = [
        await quote(d, { owners: 1, addOn: false, prisform: "fast", lines }),
        await quote(d, { owners: 2, addOn: true, prisform: "ungefar", lines, by: "ai" }),
        await job(d, { lines }),
        await job(d, { lines, keep_settings: true }),
        await job(d, { lines, owners: 2, addOn: true, prisform: "fast", by: "kund" }),
        await job(d, { lines, keep_settings: true }),
        await decideV2(d, TOKEN3, "accepted", { owners: 2, addOn: false }),
        await decide(d, TOKEN4, "declined", { owners: 1 }),
      ].map(a => typeof a === "object" && a !== null ? { ...a, message_id: undefined } : a);
      const quotes = (await d.query(`SELECT company_id, thread_id, nr, version, owners, add_on, prisform, lines, status FROM public.quotes ORDER BY thread_id, version`)).rows;
      const audit = (await d.query(`SELECT company_id, user_id, event, CASE WHEN jsonb_typeof("before") = 'object' THEN "before" - 'id' - 'rot_room' ELSE "before" END AS before, "after" - 'message_id' AS after FROM public.audit_log ORDER BY seq`)).rows;
      const sent = (await d.query(`SELECT id, decision, decided_name, decided_choice FROM public.sent_quotes ORDER BY id`)).rows;
      const rest = (await d.query(`SELECT (SELECT json_agg(status ORDER BY id) FROM public.threads) AS threads, (SELECT json_agg(text ORDER BY text) FROM public.messages) AS messages`)).rows;
      return { answers, quotes, audit, sent, rest };
    };
    const today = await database();
    const expected = await run(today);
    expect(await run(db)).toEqual(expected);
    expect(await one<number>(db, "SELECT count(*)::int AS v FROM public.quotes WHERE rot_room IS NOT NULL")).toBe(0);
    expect(await one<number>(db, `SELECT count(*)::int AS v FROM public.audit_log WHERE "before" ? 'rot_room' AND "before"->'rot_room' <> 'null'::jsonb`)).toBe(0);
    await today.close();
  });
});

describe("estim_rot_room", () => {
  it("returns the room for 1-20 whole numbers 0-50000 and NULL for anything else", async () => {
    const room = (j: string) => one<number[] | null>(db, `SELECT public.estim_rot_room(${j}) AS v`);
    expect(await room(`'[50000,50000,20000]'`)).toEqual([50000, 50000, 20000]);
    expect(await room(`'[0]'`)).toEqual([0]);
    expect(await room(`'[5e4]'`)).toEqual([50000]);
    expect(await room(`'${JSON.stringify(Array(20).fill(1))}'`)).toHaveLength(20);
    for (const bad of ["NULL", "'null'", "'[]'", `'${JSON.stringify(Array(21).fill(1))}'`, "'[50001]'", "'[-1]'", "'[1.5]'",
      `'["1"]'`, "'[null]'", "'[[1]]'", `'{"a":1}'`, "'1'", "'[100000]'"]) {
      expect(await room(`${bad}::jsonb`), bad).toBeNull();
    }
  });

  it("is executable by members and the server only", async () => {
    expect(await call(db, MEMBER_A, `public.estim_rot_room('[1]')`)).toEqual([1]);
    expect(await call(db, "service", `public.estim_rot_room('[1]')`)).toEqual([1]);
    expect(await call(db, "anon", `public.estim_rot_room('[1]')`)).toMatch(/permission denied/);
  });
});

describe("the quotes table", () => {
  it("allows 1-20 owners and one room of 0-50000 per owner", async () => {
    const set = (values: string) => as(db, "service", `UPDATE public.quotes SET ${values} WHERE thread_id='${T3}'`);
    expect(await set("owners = 3, rot_room = '{50000,50000,20000}'")).toEqual([]);
    expect(await set("owners = 20, rot_room = NULL")).toEqual([]);
    expect(await set("owners = 1, rot_room = '{0}'")).toEqual([]);
    expect(await set("owners = 21")).toMatch(/quotes_owners_check/);
    expect(await set("owners = 0")).toMatch(/quotes_owners_check/);
    for (const bad of ["owners = 3, rot_room = '{50000,50000}'", "owners = 2, rot_room = '{60000,1}'", "owners = 2, rot_room = '{-1,1}'",
      "owners = 2, rot_room = '{NULL,1}'", "owners = 1, rot_room = '{}'", "owners = 2, rot_room = '{{1},{2}}'"]) {
      expect(await set(bad), bad).toMatch(/quotes_rot_room_check/);
    }
  });
});

describe("estim_quote", () => {
  it("saves 3 owners with a room per person", async () => {
    expect(await quote(db, { owners: 3, addOn: false, prisform: "fast", lines, rotRoom: [50000, 50000, 20000] })).toBe(1);
    expect(await latest(db, T)).toMatchObject({ owners: 3, rot_room: [50000, 50000, 20000] });
    expect(await one<unknown>(db, `SELECT "after"->'quote'->'rotRoom' AS v FROM public.audit_log ORDER BY seq DESC LIMIT 1`)).toEqual([50000, 50000, 20000]);
  });

  it("refuses a room of the wrong length, over 50000 or not whole numbers, and treats null as no room", async () => {
    const base = { owners: 3, addOn: false, prisform: "fast", lines };
    expect(await quote(db, { ...base, rotRoom: [50000, 50000] })).toMatch(/quotes_rot_room_check/);
    expect(await quote(db, { ...base, rotRoom: [60000, 1, 1] })).toMatch(/Invalid ROT room/);
    expect(await quote(db, { ...base, rotRoom: [1.5, 1, 1] })).toMatch(/Invalid ROT room/);
    expect(await quote(db, { ...base, rotRoom: "50000" })).toMatch(/Invalid ROT room/);
    expect(await quote(db, { ...base, owners: 21 })).toMatch(/quotes_owners_check/);
    expect(await one<number>(db, `SELECT count(*)::int AS v FROM public.quotes WHERE thread_id='${T}'`)).toBe(0);
    expect(await quote(db, { ...base, rotRoom: null })).toBe(1);
    expect(await latest(db, T)).toMatchObject({ owners: 3, rot_room: null });
  });

  it("still keeps tenants apart", async () => {
    expect(await quote(db, { owners: 3, prisform: "fast", lines, rotRoom: [1, 2, 3] }, TB)).toMatch(/Not allowed/);
  });
});

describe("estim_job_quote", () => {
  it("takes owners 1-20 and the room from the payload, and keep_settings copies both", async () => {
    expect(await job(db, { lines, owners: 3, prisform: "fast", rotRoom: [50000, 50000, 20000] })).toBe(1);
    expect(await job(db, { lines, keep_settings: true, rotRoom: [1, 1, 1] })).toBe(2);
    expect(await latest(db, T2)).toMatchObject({ version: 2, owners: 3, rot_room: [50000, 50000, 20000] });
    expect(await job(db, { lines })).toBe(3);
    expect(await latest(db, T2)).toMatchObject({ owners: 1, rot_room: null });
  });

  it("refuses a room of the wrong length, an invalid room and more than 20 owners", async () => {
    expect(await job(db, { lines, owners: 3, rotRoom: [50000, 50000] })).toMatch(/quotes_rot_room_check/);
    expect(await job(db, { lines, owners: 2, rotRoom: [60000, 1] })).toMatch(/Invalid quote settings/);
    expect(await job(db, { lines, owners: 21 })).toMatch(/Invalid quote settings/);
    expect(await one<number>(db, `SELECT count(*)::int AS v FROM public.quotes WHERE thread_id='${T2}'`)).toBe(0);
  });
});

describe("estim_quote_portal_decide", () => {
  const pending = (token: string) => one<string>(db, `SELECT decision AS v FROM public.sent_quotes WHERE token_hash='${token}'`);

  it("accepts 3 owners with a room per person and stores the choice", async () => {
    const choice = { owners: 3, addOn: false, rotRoom: [50000, 50000, 20000] };
    expect(await decide(db, TOKEN3, "accepted", choice)).toMatchObject({ ok: true, decision: "accepted" });
    expect(await one<unknown>(db, `SELECT decided_choice AS v FROM public.sent_quotes WHERE id='${S3}'`)).toEqual(choice);
  });

  it("refuses more than 20 owners, a fraction, a wrong room length or a room over 50000, and writes nothing", async () => {
    for (const choice of [{ owners: 21 }, { owners: 0 }, { owners: 2.5 }, { owners: "3" }, { owners: 3, rotRoom: [1, 2] },
      { owners: 2, rotRoom: [60000, 1] }, { owners: 2, rotRoom: [1, null] }, { owners: 2, rotRoom: null }, { rotRoom: [1, 2] }]) {
      expect(await decide(db, TOKEN3, "accepted", choice), JSON.stringify(choice)).toMatchObject({ ok: false, reason: "invalid_choice" });
    }
    expect(await pending(TOKEN3)).toBe("pending");
    expect(await one<number>(db, "SELECT count(*)::int AS v FROM public.messages")).toBe(0);
  });

  it("without owners in the choice, the room must match the sent owners", async () => {
    expect(await decide(db, TOKEN4, "accepted", { rotRoom: [50000] })).toMatchObject({ ok: false, reason: "invalid_choice" });
    expect(await decide(db, TOKEN4, "accepted", { rotRoom: [50000, 10000] })).toMatchObject({ ok: true });
  });
});

describe("estim_quote_portal_decide_v2", () => {
  it("writes a version with 3 owners and the customer's room", async () => {
    const r = await decideV2(db, TOKEN3, "accepted", { owners: 3, addOn: false, rotRoom: [50000, 50000, 20000] });
    expect(r).toMatchObject({ ok: true, version_written: true, conflict: false, version: 2 });
    expect(await latest(db, T3)).toMatchObject({ version: 2, owners: 3, add_on: false, rot_room: [50000, 50000, 20000] });
  });

  it("a changed room alone writes a version; the same room writes none", async () => {
    await db.exec(`UPDATE public.quotes SET rot_room='{50000,50000}' WHERE thread_id='${T4}'`);
    expect(await decideV2(db, TOKEN4, "accepted", { owners: 2, rotRoom: [50000, 50000] })).toMatchObject({ ok: true, version_written: false });
    await db.exec(`UPDATE public.sent_quotes SET decision='pending', decided_at=NULL WHERE id='${S4}'`);
    expect(await decideV2(db, TOKEN4, "accepted", { owners: 2, rotRoom: [50000, 10000] })).toMatchObject({ ok: true, version_written: true, version: 2 });
    expect(await latest(db, T4)).toMatchObject({ version: 2, owners: 2, rot_room: [50000, 10000] });
  });

  it("keeps the sent room when only the add-on changes, and writes NULL when the owners change without a room", async () => {
    await db.exec(`UPDATE public.quotes SET rot_room='{50000,50000}' WHERE thread_id='${T4}'`);
    expect(await decideV2(db, TOKEN4, "accepted", { addOn: true })).toMatchObject({ ok: true, version_written: true });
    expect(await latest(db, T4)).toMatchObject({ owners: 2, add_on: true, rot_room: [50000, 50000] });
    expect(await decideV2(db, TOKEN3, "accepted", { owners: 2 })).toMatchObject({ ok: true, version_written: true });
    expect(await latest(db, T3)).toMatchObject({ owners: 2, rot_room: null });
  });

  it("refuses an invalid room before anything is written", async () => {
    expect(await decideV2(db, TOKEN3, "accepted", { owners: 3, rotRoom: [50000, 50000] })).toMatchObject({ ok: false, reason: "invalid_choice", version_written: false });
    expect(await latest(db, T3)).toMatchObject({ version: 1 });
  });
});

describe("the rollback", () => {
  it("restores today's catalog exactly, with today's checksums, when no quote has more than 2 owners", async () => {
    const today = await database();
    const expected = await catalog(today);
    await today.close();
    await quote(db, { owners: 2, prisform: "fast", lines, rotRoom: [50000, 20000] });
    await db.exec(undo);
    expect(await catalog(db)).toEqual(expected);
    expect(await sums(db)).toEqual(Object.fromEntries(NAMES.map(n => [n, md5(bodyOf(TODAY[n]))])));
    expect(await sums(db)).toMatchObject({ QUOTE: "2abfafd3b369d7ad0d6940d2ecdf4d09", JOB: "2a0c710d8cb6db0affe59732090a53e9", DECIDE: "859bcd9e838f44508a30617df3da64de" });
    await db.exec(undo);
    expect(await catalog(db)).toEqual(expected);
  });

  it("fails and changes nothing while a quote has more than 2 owners", async () => {
    await quote(db, { owners: 3, prisform: "fast", lines });
    const applied = await catalog(db);
    await expect(db.exec(undo)).rejects.toThrow(/quotes_owners_check/);
    await db.exec("ROLLBACK");
    expect(await catalog(db)).toEqual(applied);
  });
});
