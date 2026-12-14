// Real PostgreSQL (PGlite) checks of docs/channels/person-draft-keep-warnings.sql, applied on top of
// docs/channels/person-draft-keep.sql: draft_person_holds stores and restores warnings alongside person_text,
// estim_draft_hold_keep copies current warnings, running twice leaves the catalog unchanged, the preflight stops
// when the first file is missing or any function body differs from the reviewed file, the pinned checksums equal the
// bodies in docs/channels/person-draft-keep.sql, tenant/role guards hold, and the rollback removes everything.
// Synthetic data only. Kept outside default discovery until applied.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const root = resolve(__dirname, "../../..");
const file = (path: string) => readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n");
const firstSql = file("docs/channels/person-draft-keep.sql");
const sql = file("docs/channels/person-draft-keep-warnings.sql");
const undo = file("docs/channels/person-draft-keep-rollback.sql");

/** The last definition in a file that starts with `start`, up to and including `end`. */
function between(text: string, start: string, end: string): string {
  const a = text.lastIndexOf(start);
  const b = text.indexOf(end, a);
  if (a < 0 || b < 0) throw new Error(`definition not found: ${start}`);
  return text.slice(a, b + end.length);
}

type FnName = "KEEP" | "CHOOSE" | "HOLD_KEEP";
const NAMES: FnName[] = ["KEEP", "CHOOSE", "HOLD_KEEP"];
const HEADS: Record<FnName, [string, string]> = {
  KEEP: [
    "CREATE OR REPLACE FUNCTION public.estim_keep_person_draft()",
    "REVOKE ALL ON FUNCTION public.estim_keep_person_draft() FROM PUBLIC, anon, authenticated;",
  ],
  CHOOSE: [
    "CREATE OR REPLACE FUNCTION public.estim_draft_hold_choose(tid uuid, keep text)",
    "GRANT EXECUTE ON FUNCTION public.estim_draft_hold_choose(uuid, text) TO authenticated;",
  ],
  HOLD_KEEP: [
    "CREATE OR REPLACE FUNCTION public.estim_draft_hold_keep(tid uuid)",
    "GRANT EXECUTE ON FUNCTION public.estim_draft_hold_keep(uuid) TO authenticated;",
  ],
};
const PROC: Record<FnName, string> = {
  KEEP: "estim_keep_person_draft()",
  CHOOSE: "estim_draft_hold_choose(uuid,text)",
  HOLD_KEEP: "estim_draft_hold_keep(uuid)",
};
const FIRST = Object.fromEntries(NAMES.map(n => [n, between(firstSql, ...HEADS[n])])) as Record<FnName, string>;
const PROPOSED = Object.fromEntries(NAMES.map(n => [n, between(sql, ...HEADS[n])])) as Record<FnName, string>;

/** The whole change to each function, as exact replacements of person-draft-keep.sql's text. */
const EDITS: Record<FnName, [string, string][]> = {
  KEEP: [
    [
      "INSERT INTO public.draft_person_holds(thread_id, company_id, person_text, by_person, held_at)\n"
        + "      VALUES (OLD.thread_id, OLD.company_id, left(OLD.text, 20000), OLD.edited, now())\n",
      "INSERT INTO public.draft_person_holds(thread_id, company_id, person_text, by_person, held_at, warnings)\n"
        + "      VALUES (OLD.thread_id, OLD.company_id, left(OLD.text, 20000), OLD.edited, now(),\n"
        + "              CASE WHEN jsonb_typeof(OLD.warnings) = 'array' THEN OLD.warnings ELSE '[]'::jsonb END)\n",
    ],
    [
      "SET person_text = EXCLUDED.person_text, by_person = EXCLUDED.by_person, held_at = EXCLUDED.held_at,\n"
        + "          ai_text = NULL,",
      "SET person_text = EXCLUDED.person_text, by_person = EXCLUDED.by_person, held_at = EXCLUDED.held_at,\n"
        + "          warnings = EXCLUDED.warnings, ai_text = NULL,",
    ],
  ],
  CHOOSE: [
    [
      "warnings = CASE WHEN keep = 'ai' THEN h.ai_warnings ELSE warnings END",
      "warnings = CASE WHEN keep = 'person' THEN h.warnings ELSE h.ai_warnings END",
    ],
  ],
  HOLD_KEEP: [
    [
      "  current_text text;\n",
      "  current_text text;\n  current_warnings jsonb;\n",
    ],
    [
      "  SELECT text INTO current_text FROM public.drafts",
      "  SELECT text, warnings INTO current_text, current_warnings FROM public.drafts",
    ],
    [
      "INSERT INTO public.draft_person_holds(thread_id, company_id, person_text, by_person, held_at)\n"
        + "    VALUES (tid, cid, left(current_text, 20000), true, now())\n",
      "INSERT INTO public.draft_person_holds(thread_id, company_id, person_text, by_person, held_at, warnings)\n"
        + "    VALUES (tid, cid, left(current_text, 20000), true, now(),\n"
        + "            CASE WHEN jsonb_typeof(current_warnings) = 'array' THEN current_warnings ELSE '[]'::jsonb END)\n",
    ],
    [
      "SET person_text = EXCLUDED.person_text, by_person = true, held_at = EXCLUDED.held_at,\n"
        + "        ai_text = NULL,",
      "SET person_text = EXCLUDED.person_text, by_person = true, held_at = EXCLUDED.held_at,\n"
        + "        warnings = EXCLUDED.warnings, ai_text = NULL,",
    ],
  ],
};

const bodyOf = (def: string) => {
  const a = def.indexOf("AS $$") + "AS $$".length;
  return def.slice(a, def.indexOf("$$", a));
};
const md5 = (text: string) => createHash("md5").update(text).digest("hex");
/** A function definition with one extra space at the start of its body: a different checksum, the same behaviour. */
// A function replacement: in a replacement string "$$" would mean a single "$".
const tweak = (def: string) => def.replace("AS $$", () => "AS $$ ");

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

const SEED = `
INSERT INTO public.companies(id) VALUES ('${A}'), ('${B}');
INSERT INTO public.company_members VALUES ('${MEMBER_A}','${A}','owner'), ('${MEMBER_B}','${B}','owner');
INSERT INTO public.threads(id, company_id) VALUES ('${T}','${A}');
INSERT INTO public.drafts(company_id, thread_id, text) VALUES ('${A}','${T}','AI-utkast');
`;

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
const catalog = async (d: PGlite) => (await d.query<Entry>(CATALOG)).rows;

async function database(opts: { first?: boolean; apply?: boolean } = {}): Promise<PGlite> {
  const d = new PGlite();
  await d.exec(SCHEMA);
  await d.exec(SEED);
  if (opts.first !== false) await d.exec(firstSql);
  if (opts.apply) await d.exec(sql);
  return d;
}

let db: PGlite;
async function as<R = Record<string, unknown>>(who: string, query: string): Promise<R[] | string> {
  const role = who === "service" ? "SET ROLE service_role" : who === "anon" ? "SET ROLE anon"
    : `SET ROLE authenticated; SELECT set_config('t.uid','${who}',false)`;
  await db.exec(role);
  try { return (await db.query<R>(query)).rows; }
  catch (e) { await db.exec("ROLLBACK").catch(() => undefined); return (e as Error).message; }
  finally { await db.exec("RESET ROLE; SELECT set_config('t.uid','',false)"); }
}
const one = async <V>(query: string, d: PGlite = db) => (await d.query<{ v: V }>(query)).rows[0]!.v;
const draft = () => db.query<{ text: string; edited: boolean; warnings: unknown }>(
  `SELECT text, edited, warnings FROM public.drafts WHERE thread_id='${T}'`).then(r => r.rows[0]!);
const holds = () => one<number>(`SELECT count(*)::int AS v FROM public.draft_person_holds`);
const hold = () => db.query<{ person_text: string; warnings: unknown; by_person: boolean; ai_text: string | null; ai_warnings: unknown }>(
  `SELECT person_text, warnings, by_person, ai_text, ai_warnings FROM public.draft_person_holds WHERE thread_id='${T}'`).then(r => r.rows[0]);

/** A customer message arrives: the message and the draft reset of estim_receive_email, in one transaction. */
const receive = (text: string, d: PGlite = db) => d.exec(`BEGIN;
  INSERT INTO public.messages(company_id, thread_id, "from", text) VALUES ('${A}','${T}','kund','${text}');
  INSERT INTO public.drafts(company_id,thread_id,channel,text,needs_review) VALUES('${A}','${T}','email','',true)
  ON CONFLICT(thread_id) DO UPDATE SET text='',needs_review=true,edited=false;
  COMMIT;`);
const personWrites = (text: string, warnings: unknown = [], d: PGlite = db) =>
  d.query(`UPDATE public.drafts SET text=$1, edited=true, warnings=$2::jsonb WHERE thread_id='${T}'`, [text, JSON.stringify(warnings)]);

beforeEach(async () => { db = await database({ apply: true }); });
afterEach(async () => { await db?.close(); });

describe("the proposal text", () => {
  it("pins the exact checksums of person-draft-keep.sql and its own bodies, and changes only the listed edits", () => {
    for (const n of NAMES) {
      let expected = FIRST[n];
      for (const [from, to] of EDITS[n]) {
        expect(expected.split(from).length - 1, `${n}: ${from}`).toBe(1);
        expected = expected.replace(from, () => to);
      }
      expect(PROPOSED[n], n).toBe(expected);
      expect(sql, `${n} reviewed checksum`).toContain(`'${md5(bodyOf(FIRST[n]))}'`);
      expect(sql, `${n} new checksum`).toContain(`'${md5(bodyOf(PROPOSED[n]))}'`);
    }
    expect(sql).not.toMatch(/ALTER TABLE public\.(drafts|messages|threads)\b/);
    expect(sql).not.toMatch(/CREATE OR REPLACE FUNCTION public\.(estim_receive|estim_receive_email|estim_prepare_send)\(/);
  });
});

describe("applying, idempotency, preflight and rollback", () => {
  it("changes only person-draft-keep objects, preserves security/search_path/grants, and is idempotent", async () => {
    const base = await database({ apply: false });
    const before = await catalog(base);
    await base.close();
    const after1 = await catalog(db);
    const key = (e: Entry) => `${e.kind} ${e.name}`;
    const was = new Map(before.map(e => [key(e), e.detail]));
    const now = new Map(after1.map(e => [key(e), e.detail]));

    expect([...was.keys()].filter(k => !now.has(k))).toEqual([]);
    expect([...now.keys()].filter(k => !was.has(k)).sort()).toEqual([
      "column draft_person_holds.warnings",
      "constraint draft_person_holds.draft_person_holds_warnings_check",
    ]);
    expect([...now.keys()].filter(k => was.has(k) && was.get(k) !== now.get(k)).sort()).toEqual(
      NAMES.map(n => `function ${PROC[n]}`).sort(),
    );
    for (const n of NAMES) {
      const k = `function ${PROC[n]}`;
      expect(now.get(k)!.split(" | ").slice(1), n).toEqual(was.get(k)!.split(" | ").slice(1));
      const liveSum = await one<string>(`SELECT md5(replace(prosrc, chr(13), '')) AS v FROM pg_proc WHERE oid = 'public.${PROC[n]}'::regprocedure`);
      expect(liveSum, n).toBe(md5(bodyOf(PROPOSED[n])));
    }

    await db.exec(sql);
    expect(await catalog(db)).toEqual(after1);
  });

  it("gives an existing hold created before the migration default warnings []", async () => {
    const pre = await database({ apply: false });
    try {
      await personWrites("Före migrering", ["Pris saknas: X"], pre);
      await receive("Nytt meddelande", pre);
      await pre.exec(sql);
      expect(await one<unknown>(`SELECT warnings AS v FROM public.draft_person_holds WHERE thread_id='${T}'`, pre)).toEqual([]);
    } finally {
      await pre.close();
    }
  });

  it("stops with nothing changed when person-draft-keep.sql is missing, a function is missing, or a body differs", async () => {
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

    await stops(await database({ first: false }), /draft_person_holds is missing: apply docs\/channels\/person-draft-keep\.sql first/);

    const missingCases: [string, RegExp][] = [
      ["DROP TRIGGER keep_person_draft ON public.drafts; DROP FUNCTION public.estim_keep_person_draft();", /estim_keep_person_draft is missing/],
      ["DROP FUNCTION public.estim_draft_hold_choose(uuid, text);", /estim_draft_hold_choose is missing/],
      ["DROP FUNCTION public.estim_draft_hold_keep(uuid);", /estim_draft_hold_keep is missing/],
    ];
    for (const [dropSql, pattern] of missingCases) {
      const d = await database({ apply: false });
      await d.exec(dropSql);
      await stops(d, pattern);
    }

    const diffPattern: Record<FnName, RegExp> = {
      KEEP: /estim_keep_person_draft differs from the expected version/,
      CHOOSE: /estim_draft_hold_choose differs from the expected version/,
      HOLD_KEEP: /estim_draft_hold_keep differs from the expected version/,
    };
    for (const n of NAMES) {
      const d = await database({ apply: false });
      await d.exec(tweak(FIRST[n]));
      await stops(d, diffPattern[n]);
    }
  });

  it("enforces draft_person_holds_warnings_check on non-array values", async () => {
    await personWrites("Text", ["Varning"]);
    await receive("Hej");
    expect(await as("service", `UPDATE public.draft_person_holds SET warnings = '{"bad":1}'::jsonb WHERE thread_id='${T}'`))
      .toMatch(/draft_person_holds_warnings_check/);
  });

  it("rollback removes everything and check-applied predicate tracks the column safely", async () => {
    const checkApplied = `SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.draft_person_holds') AND attname = 'warnings' AND NOT attisdropped) AS v`;
    expect(await one<boolean>(checkApplied)).toBe(true);
    await db.exec(undo);
    expect(await one<number>(`SELECT count(*)::int AS v FROM pg_proc WHERE proname IN ('estim_draft_hold_keep','estim_draft_hold_choose','estim_keep_person_draft')`)).toBe(0);
    expect(await one<string | null>(`SELECT to_regclass('public.draft_person_holds')::text AS v`)).toBeNull();
    expect(await one<number>(`SELECT count(*)::int AS v FROM pg_trigger WHERE tgname='keep_person_draft'`)).toBe(0);
    expect(await one<boolean>(checkApplied)).toBe(false);
  });
});

describe("warnings on trigger copy", () => {
  it("copies text and warnings when a customer message empties a draft, leaving the reset as today", async () => {
    await personWrites("Hej! Vi kan komma på tisdag.", ["Pris saknas: Dimmer", "Kontrollera tid"]);
    await receive("En sak till");
    expect(await draft()).toMatchObject({ text: "", edited: false });
    expect(await hold()).toEqual({
      person_text: "Hej! Vi kan komma på tisdag.",
      warnings: ["Pris saknas: Dimmer", "Kontrollera tid"],
      by_person: true,
      ai_text: null,
      ai_warnings: [],
    });
  });

  it("clears earlier held warnings when a later copy replaces the hold, and coalesces non-array warnings to []", async () => {
    await personWrites("Version ett", ["Gammal varning"]);
    await receive("Meddelande 1");
    await db.exec(`UPDATE public.draft_person_holds SET ai_text='Förslag', ai_warnings='["AI-varning"]', ai_at=now()`);
    await personWrites("Version två", []);
    await receive("Meddelande 2");
    expect(await hold()).toEqual({
      person_text: "Version två",
      warnings: [],
      by_person: true,
      ai_text: null,
      ai_warnings: [],
    });
    await db.exec(`UPDATE public.drafts SET text='Version tre', edited=false, warnings='{"unexpected":true}'::jsonb WHERE thread_id='${T}'`);
    await receive("Meddelande 3");
    expect(await hold()).toEqual({
      person_text: "Version tre",
      warnings: [],
      by_person: false,
      ai_text: null,
      ai_warnings: [],
    });
  });
});

describe("estim_draft_hold_choose", () => {
  beforeEach(async () => {
    await personWrites("Min text", ["Pris saknas: Dimmer"]);
    await receive("Nytt");
    await db.exec(`UPDATE public.drafts SET text='AI-text', edited=false, warnings='["AI-varning"]' WHERE thread_id='${T}';
      UPDATE public.draft_person_holds SET ai_text='AI-text', ai_warnings='["AI-varning"]', ai_at=now();`);
  });

  it("restores held text and warnings for 'person' and removes the hold", async () => {
    expect(await as(MEMBER_A, `SELECT public.estim_draft_hold_choose('${T}','person') AS r`)).toEqual([{ r: { ok: true, kept: "person" } }]);
    expect(await draft()).toEqual({ text: "Min text", edited: true, warnings: ["Pris saknas: Dimmer"] });
    expect(await holds()).toBe(0);
  });

  it("restores suggestion text and ai_warnings for 'ai' and removes the hold", async () => {
    expect(await as(MEMBER_A, `SELECT public.estim_draft_hold_choose('${T}','ai') AS r`)).toEqual([{ r: { ok: true, kept: "ai" } }]);
    expect(await draft()).toEqual({ text: "AI-text", edited: true, warnings: ["AI-varning"] });
    expect(await holds()).toBe(0);
  });

  it("leaves draft text and warnings untouched for 'discard' and removes the hold", async () => {
    expect(await as(MEMBER_A, `SELECT public.estim_draft_hold_choose('${T}','discard') AS r`)).toEqual([{ r: { ok: true, kept: "discard" } }]);
    expect(await draft()).toEqual({ text: "AI-text", edited: false, warnings: ["AI-varning"] });
    expect(await holds()).toBe(0);
  });

  it("refuses another company, anon and direct writes; members read only their own holds", async () => {
    expect(await as(MEMBER_B, `SELECT public.estim_draft_hold_choose('${T}','person') AS r`)).toEqual([{ r: { ok: false, reason: "invalid" } }]);
    expect(await as("anon", `SELECT public.estim_draft_hold_choose('${T}','person')`)).toMatch(/permission denied/);
    expect(await as(MEMBER_B, `SELECT count(*)::int AS n FROM public.draft_person_holds`)).toEqual([{ n: 0 }]);
    expect(await as(MEMBER_A, `SELECT warnings FROM public.draft_person_holds WHERE thread_id='${T}'`)).toEqual([{ warnings: ["Pris saknas: Dimmer"] }]);
    expect(await as(MEMBER_A, `UPDATE public.draft_person_holds SET warnings='[]'::jsonb`)).toMatch(/permission denied/);
    expect(await as(MEMBER_A, `DELETE FROM public.draft_person_holds`)).toMatch(/permission denied/);
    expect(await draft()).toEqual({ text: "AI-text", edited: false, warnings: ["AI-varning"] });
  });
});

describe("estim_draft_hold_keep", () => {
  it("copies current text and warnings, replaces earlier warnings on conflict, and 'person' puts both back", async () => {
    await personWrites("Min egen text", ["Kontrollera ROT"]);
    expect(await as(MEMBER_A, `SELECT public.estim_draft_hold_keep('${T}') AS r`)).toEqual([{ r: { ok: true } }]);
    expect(await hold()).toEqual({
      person_text: "Min egen text",
      warnings: ["Kontrollera ROT"],
      by_person: true,
      ai_text: null,
      ai_warnings: [],
    });
    await db.exec(`UPDATE public.drafts SET text='Ny AI-text', edited=false, warnings='["Ny AI-varning"]' WHERE thread_id='${T}'`);
    await as(MEMBER_A, `SELECT public.estim_draft_hold_choose('${T}','person')`);
    expect(await draft()).toEqual({ text: "Min egen text", edited: true, warnings: ["Kontrollera ROT"] });
    expect(await holds()).toBe(0);

    await personWrites("Med varning", ["Gammal varning"]);
    await as(MEMBER_A, `SELECT public.estim_draft_hold_keep('${T}')`);
    await db.exec(`UPDATE public.draft_person_holds SET ai_text='Förslag', ai_warnings='["AI"]', ai_at=now()`);
    await personWrites("Utan varning", []);
    await as(MEMBER_A, `SELECT public.estim_draft_hold_keep('${T}')`);
    expect(await hold()).toEqual({
      person_text: "Utan varning",
      warnings: [],
      by_person: true,
      ai_text: null,
      ai_warnings: [],
    });
  });

  it("refuses an empty draft, another company and anon", async () => {
    await db.exec(`UPDATE public.drafts SET text='  ', warnings='["Varning"]' WHERE thread_id='${T}'`);
    expect(await as(MEMBER_A, `SELECT public.estim_draft_hold_keep('${T}') AS r`)).toEqual([{ r: { ok: false, reason: "empty" } }]);
    await personWrites("Text", ["Varning"]);
    expect(await as(MEMBER_B, `SELECT public.estim_draft_hold_keep('${T}') AS r`)).toEqual([{ r: { ok: false, reason: "invalid" } }]);
    expect(await as("anon", `SELECT public.estim_draft_hold_keep('${T}')`)).toMatch(/permission denied/);
    expect(await holds()).toBe(0);
  });
});
