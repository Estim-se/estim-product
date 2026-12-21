// Real PostgreSQL (PGlite) checks of docs/inbox/inbox-notify-rules.sql (IP-C, flag IP_NOTIFY_RULES): the candidate
// read is filtered in SQL, newest first and fair across companies; the per-conversation lock is taken once, expires by
// itself and is released only with its token; only the server may use either; the rollback removes everything.
// Synthetic data only. Kept outside default discovery until the SQL is applied.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const file = (path: string) => readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n");
const sql = file("docs/inbox/inbox-notify-rules.sql");
const undo = file("docs/inbox/inbox-notify-rules-rollback.sql");

const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
CREATE TABLE public.messages(id uuid PRIMARY KEY, company_id uuid NOT NULL, thread_id uuid NOT NULL, channel text, "from" text NOT NULL,
  created_at timestamptz NOT NULL, provider_message_id text, text text NOT NULL DEFAULT '');
CREATE TABLE public.inbox_notices(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, thread_id uuid NOT NULL,
  message_id uuid NOT NULL UNIQUE, kind text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
`;

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const T = "33333333-3333-4333-8333-333333333333";
const msg = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;

let db: PGlite;
async function as(role: "service_role" | "authenticated" | "anon", query: string): Promise<unknown[] | string> {
  await db.exec(`SET ROLE ${role}`);
  try { return (await db.query(query)).rows; }
  catch (e) { return (e as Error).message; }
  finally { await db.exec("RESET ROLE"); }
}
const ids = (rows: unknown[] | string) => (rows as { id: string }[]).map((r) => r.id);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  // Company A: five customer messages, one already handled, one from the company, one in SMS, one too old.
  // Company B: one customer message, the oldest of all.
  await db.exec(`INSERT INTO messages(id, company_id, thread_id, channel, "from", created_at, text) VALUES
    ('${msg(1)}','${A}','${T}','email','kund', now() - interval '10 minutes','a1'),
    ('${msg(2)}','${A}','${T}','email','kund', now() - interval '9 minutes','a2'),
    ('${msg(3)}','${A}','${T}','wa','kund', now() - interval '8 minutes','a3'),
    ('${msg(4)}','${A}','${T}','email','kund', now() - interval '7 minutes','a4'),
    ('${msg(5)}','${A}','${T}','form','kund', now() - interval '6 minutes','a5'),
    ('${msg(6)}','${A}','${T}','email','vv', now() - interval '5 minutes','svar'),
    ('${msg(7)}','${A}','${T}','sms','kund', now() - interval '5 minutes','sms'),
    ('${msg(8)}','${A}','${T}','email','kund', now() - interval '2 hours','gammal'),
    ('${msg(9)}','${B}','${T}','email','kund', now() - interval '30 minutes','b1');
    INSERT INTO inbox_notices(company_id, thread_id, message_id, kind) VALUES ('${A}','${T}','${msg(4)}','draft');`);
  await db.exec(sql);
}, 60_000);

const read = (perCompany: number, limit: number) => as("service_role",
  `SELECT * FROM public.estim_inbox_notify_candidates(now() - interval '1 hour', ARRAY['email','wa','form'], ${perCompany}, ${limit})`);

describe("inbox notify rules SQL", () => {
  it("returns unhandled customer messages of the window and channels, newest first, every company's newest first", async () => {
    expect(ids(await read(100, 500))).toEqual([msg(5), msg(9), msg(3), msg(2), msg(1)]);
  });

  it("is fair: a small limit still gives every company its newest message", async () => {
    expect(ids(await read(100, 2))).toEqual([msg(5), msg(9)]);
    expect(ids(await read(1, 500))).toEqual([msg(5), msg(9)]);
  });

  it("returns the columns the worker reads", async () => {
    const [row] = (await read(1, 1)) as Record<string, unknown>[];
    expect(Object.keys(row!).sort()).toEqual(["channel", "company_id", "created_at", "id", "provider_message_id", "text", "thread_id"]);
    expect(row!["text"]).toBe("a5");
  });

  it("takes a conversation lock once, until it expires or its own token releases it", async () => {
    const lock = (keys: string[], token: string, seconds = 120) => as("service_role",
      `SELECT * FROM public.estim_inbox_notify_lock(ARRAY[${keys.map((k) => `'${k}'`).join(",")}]::text[], ${seconds}, '${token}')`);
    const keys = (rows: unknown[] | string) => (rows as Record<string, string>[]).map((r) => Object.values(r)[0]).sort();
    const one = "44444444-4444-4444-8444-444444444444", two = "55555555-5555-4555-8555-555555555555";
    expect(keys(await lock(["c1:t1", "c1:t2"], one))).toEqual(["c1:t1", "c1:t2"]);
    expect(keys(await lock(["c1:t1", "c1:t3"], two))).toEqual(["c1:t3"]);
    // Another token cannot release it; its own token can.
    await as("service_role", `SELECT public.estim_inbox_notify_unlock(ARRAY['c1:t1'], '${two}')`);
    expect(keys(await lock(["c1:t1"], two))).toEqual([]);
    await as("service_role", `SELECT public.estim_inbox_notify_unlock(ARRAY['c1:t1'], '${one}')`);
    expect(keys(await lock(["c1:t1"], two))).toEqual(["c1:t1"]);
    // An expired lock is free again.
    await db.exec("UPDATE inbox_notify_locks SET locked_until = now() - interval '1 second' WHERE key = 'c1:t2'");
    expect(keys(await lock(["c1:t2"], two))).toEqual(["c1:t2"]);
  });

  it("is for the server only", async () => {
    for (const role of ["authenticated", "anon"] as const) {
      expect(await as(role, `SELECT * FROM public.estim_inbox_notify_candidates(now() - interval '1 hour', ARRAY['email'], 1, 1)`)).toMatch(/permission denied/);
      expect(await as(role, `SELECT * FROM public.estim_inbox_notify_lock(ARRAY['x'], 60, gen_random_uuid())`)).toMatch(/permission denied/);
      expect(await as(role, `SELECT public.estim_inbox_notify_unlock(ARRAY['x'], gen_random_uuid())`)).toMatch(/permission denied/);
      expect(await as(role, `SELECT * FROM public.inbox_notify_locks`)).toMatch(/permission denied/);
    }
  });

  it("can run again, and the rollback removes every object", async () => {
    await db.exec(sql);
    await db.exec(undo);
    const left = await db.query<{ n: number }>(`SELECT count(*)::int n FROM pg_proc WHERE proname LIKE 'estim_inbox_notify_%'`);
    expect(left.rows[0]!.n).toBe(0);
    const table = await db.query<{ t: string | null }>(`SELECT to_regclass('public.inbox_notify_locks')::text t`);
    expect(table.rows[0]!.t).toBeNull();
    // The existing tables are untouched.
    expect((await db.query<{ n: number }>("SELECT count(*)::int n FROM inbox_notices")).rows[0]!.n).toBe(1);
  });
});
