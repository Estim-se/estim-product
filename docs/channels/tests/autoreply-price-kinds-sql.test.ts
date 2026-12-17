// Real PostgreSQL (PGlite) checks of docs/channels/autoreply-price-kinds.sql on the minimal schema of
// docs/channels/tests/autoreply-reply-safety-sql.test.ts, with production's functions (price guard, then reply
// safety). Synthetic data only.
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

const guard = file("docs/channels/autoreply-price-guard.sql");
const safety = file("docs/channels/autoreply-reply-safety.sql");
const sql = file("docs/channels/autoreply-price-kinds.sql");
const undo = file("docs/channels/autoreply-price-kinds-rollback.sql");
const expected = new Map([...sql.matchAll(/^-- {3}(\S+)\s+([0-9a-f]{32})$/gm)].map((m) => [m[1]!, m[2]!]));
const CALLERS = ["_estim_channel_autoreply_build_snapshot", "estim_channel_autoreply_prepare_send", "estim_prepare_auto_send"];
const ALLOWED = /public\.estim_autoreply_price_allowed\((?:p_company_id, v_channel, p_thread_id|j\.company_id, v_channel, t\.id|t\.company_id,'whatsapp',t\.id), ?d\.text, ?d\.attachments\)/;

const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('t.uid', true),'')::uuid $$;
CREATE TABLE public.companies(id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true, whatsapp_auto_reply boolean NOT NULL DEFAULT false, settings jsonb DEFAULT '[]');
CREATE TABLE public.company_members(user_id uuid, company_id uuid, role text);
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT company_id FROM public.company_members WHERE user_id=auth.uid() $$;
CREATE TABLE public.threads(id uuid PRIMARY KEY, company_id uuid NOT NULL, channel text NOT NULL, status text NOT NULL DEFAULT 'svar', interpretation jsonb, whatsapp_auto_override boolean, last_customer_wa_at timestamptz, pending_sender text, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.ai_jobs(id uuid PRIMARY KEY, company_id uuid, thread_id uuid, incoming_message_id uuid, state text);
CREATE TABLE public.drafts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, thread_id uuid UNIQUE, channel text, text text, attachments jsonb NOT NULL DEFAULT '[]', document_ids jsonb NOT NULL DEFAULT '[]', edited boolean NOT NULL DEFAULT false, needs_review boolean NOT NULL DEFAULT false, warnings jsonb DEFAULT '[]');
CREATE TABLE public.messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, thread_id uuid, "from" text, channel text, text text, attachments jsonb DEFAULT '[]', document_ids jsonb DEFAULT '[]', approved_by uuid, in_reply_to text, provider_message_id text, delivery_status text, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.audit_log(id uuid DEFAULT gen_random_uuid(), company_id uuid, user_id uuid, event text, "after" jsonb);
CREATE TABLE public.quotes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, thread_id uuid NOT NULL, nr text NOT NULL, version integer NOT NULL DEFAULT 1, prisform text NOT NULL DEFAULT 'fast', UNIQUE(thread_id, version));
CREATE TABLE public.company_channel_autoreply(company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE, channel text NOT NULL CHECK (channel IN ('whatsapp','email')), mode text NOT NULL DEFAULT 'off', lead_minutes integer, wait_minutes integer, quiet_from smallint, quiet_to smallint, updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.channel_autoreply_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE, thread_id uuid NOT NULL REFERENCES public.threads(id) ON DELETE CASCADE, trigger_message_id uuid NOT NULL, status text NOT NULL DEFAULT 'pending');
CREATE TABLE public.channel_autoreply_leases(job_id uuid PRIMARY KEY REFERENCES public.channel_autoreply_jobs(id) ON DELETE CASCADE, lease_token uuid NOT NULL UNIQUE, lease_expires_at timestamptz NOT NULL, reservation_token uuid UNIQUE, message_id uuid REFERENCES public.messages(id) ON DELETE SET NULL, dispatch_attempted_at timestamptz);
CREATE TABLE public.channel_autoreply_sender_proof(message_id uuid PRIMARY KEY REFERENCES public.messages(id) ON DELETE CASCADE, company_id uuid NOT NULL, checked boolean NOT NULL DEFAULT false, status text NOT NULL, checked_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.channel_autoreply_thread_overrides(thread_id uuid PRIMARY KEY REFERENCES public.threads(id) ON DELETE CASCADE, company_id uuid NOT NULL, enabled boolean NOT NULL, updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.company_document_deliveries(company_id uuid, thread_id uuid, message_id uuid, document_id uuid, id uuid DEFAULT gen_random_uuid(), created_at timestamptz DEFAULT now());
CREATE TABLE public.company_documents(id uuid, company_id uuid, name text, doc_type text, description text, file_path text, file_name text);
CREATE FUNCTION public.estim_document_requested(text, text, text, boolean) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
GRANT USAGE ON SCHEMA public, auth TO authenticated;
GRANT SELECT ON public.company_members TO authenticated;
`;

const A = "11111111-1111-4111-8111-111111111111"; // WhatsApp company, older auto-send on
const OLD = "99999999-9999-4999-8999-999999999999"; // had the heading switch on before the file
const OWNER = "22222222-2222-4222-8222-222222222222";
const MEMBER = "33333333-3333-4333-8333-333333333333";
const PLAIN = "Hej! Hur gammal är elcentralen?";
const PRICE = "Hej! Ett uttag kostar 650 kr.";

let db: PGlite;
let seq = 0;
const uuidAt = (prefix: string) => `${prefix}-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
const one = async <T>(query: string, params: unknown[] = []) => (await db.query<{ v: T }>(query, params)).rows[0]!.v;
const checksums = async () =>
  Object.fromEntries((await db.query<{ proname: string; body: string }>(
    `SELECT p.proname, md5(replace(p.prosrc, chr(13), '')) body FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname IN ('estim_prepare_auto_send','_estim_channel_autoreply_build_snapshot','estim_channel_autoreply_prepare_send')`,
  )).rows.map((r) => [r.proname, r.body]));

type S = { company: string; thread: string; job: string };
/** A WhatsApp thread at "hög" whose customer has written, with a running AI job and a clean AI draft. */
async function scenario(o: { company?: string; text: string; attachments?: string[]; quote?: { nr: string; prisform: "fast" | "ungefar" } }): Promise<S> {
  const company = o.company ?? A, thread = uuidAt("40000000"), incoming = uuidAt("50000000"), job = uuidAt("60000000");
  await db.query(`INSERT INTO threads(id,company_id,channel,interpretation,last_customer_wa_at) VALUES ($1,$2,'wa','{"confidence":"hög"}',now())`, [thread, company]);
  await db.query(`INSERT INTO messages(id,company_id,thread_id,"from",channel,text,provider_message_id,delivery_status) VALUES ($1,$2,$3,'kund','wa','Hej',$4,'sent')`, [incoming, company, thread, `wamid.${seq}`]);
  await db.query("INSERT INTO drafts(company_id,thread_id,channel,text,attachments) VALUES ($1,$2,'wa',$3,$4::jsonb)", [company, thread, o.text, JSON.stringify(o.attachments ?? [])]);
  await db.query(`INSERT INTO ai_jobs VALUES ($1,$2,$3,$4,'running')`, [job, company, thread, incoming]);
  if (o.quote) await db.query("INSERT INTO quotes(company_id,thread_id,nr,prisform) VALUES ($1,$2,$3,$4)", [company, thread, o.quote.nr, o.quote.prisform]);
  return { company, thread, job };
}
/** The older WhatsApp auto-send: a message id when the reply is reserved, null when the draft stays. */
const sent = async (s: S) => (await one<string | null>("SELECT public.estim_prepare_auto_send($1) v", [s.job])) !== null;
const settings = (company: string, light: boolean, list: boolean, estimates: boolean) => db.exec(`
  INSERT INTO company_autoreply_price(company_id,channel,light_prices) VALUES ('${company}','whatsapp',${light})
    ON CONFLICT (company_id,channel) DO UPDATE SET light_prices=EXCLUDED.light_prices;
  INSERT INTO company_autoreply_price_kinds(company_id,channel,list_prices,estimates) VALUES ('${company}','whatsapp',${list},${estimates})
    ON CONFLICT (company_id,channel) DO UPDATE SET list_prices=EXCLUDED.list_prices, estimates=EXCLUDED.estimates;`);
const asUser = async (uid: string, query: string) => {
  await db.exec(`SET t.uid='${uid}'; SET ROLE authenticated;`);
  try { await db.exec(query); return "ok"; } catch (e) { return (e as Error).message; } finally { await db.exec("RESET ROLE; SET t.uid='';"); }
};

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(guard);
  await db.exec(safety);
  await db.exec(`INSERT INTO companies VALUES ('${A}', true, true, '[]'), ('${OLD}', true, true, '[]');
    INSERT INTO company_members VALUES ('${OWNER}','${A}','ägare'), ('${MEMBER}','${A}','användare');
    INSERT INTO company_autoreply_price(company_id,channel,light_prices) VALUES ('${OLD}','whatsapp',true);`);
}, 60_000);

describe("price kinds SQL", () => {
  it("starts from the functions production has", async () => {
    expect(expected.size).toBe(3);
    expect(await checksums()).toEqual(Object.fromEntries(expected));
  });

  it("changes each caller only in the light-price argument", () => {
    for (const name of CALLERS) {
      const before = functionBlock(safety, name), after = functionBlock(sql, name);
      expect(after, name).toMatch(ALLOWED);
      const strip = (t: string) => t.replace(/\s+/g, "");
      const restored = strip(after)
        .replace(/--Pricekinds\(docs\/channels\/autoreply-price-kinds\.sql\)\./, "")
        .replace(strip(after.match(ALLOWED)![0]), name === "_estim_channel_autoreply_build_snapshot" ? "v_light_prices"
          : name === "estim_prepare_auto_send" ? strip("COALESCE((SELECT light_prices FROM public.company_autoreply_price WHERE company_id=t.company_id AND channel='whatsapp'),false)")
          : strip("COALESCE((SELECT light_prices FROM public.company_autoreply_price WHERE company_id = j.company_id AND channel = v_channel), false)"));
      expect(restored, name).toBe(strip(before));
    }
    expect(sql).not.toContain("FUNCTION public.estim_autoreply_block_reason(");
  });

  it("the rollback file carries the reply-safety functions unchanged", () => {
    for (const name of CALLERS) expect(functionBlock(undo, name), name).toBe(functionBlock(safety, name));
  });

  describe("once applied", () => {
    beforeAll(async () => { await db.exec(sql); await db.exec(sql); }, 60_000);

    it("WhatsApp without any price setting is decided as before: no price goes out, a plain reply does", async () => {
      expect(await sent(await scenario({ text: PLAIN }))).toBe(true);
      expect(await sent(await scenario({ text: PRICE }))).toBe(false);
    });

    it("a company that had the switch on keeps sending prices, but never a final quote", async () => {
      expect(await sent(await scenario({ company: OLD, text: PRICE }))).toBe(true);
      expect(await sent(await scenario({ company: OLD, text: PRICE, attachments: ["Offert #1001"], quote: { nr: "1001", prisform: "ungefar" } }))).toBe(true);
      expect(await sent(await scenario({ company: OLD, text: PRICE, attachments: ["Offert #1002"], quote: { nr: "1002", prisform: "fast" } }))).toBe(false);
    });

    it("the switch on with neither choice sends no price", async () => {
      await settings(A, true, false, false);
      expect(await sent(await scenario({ text: PRICE }))).toBe(false);
      expect(await sent(await scenario({ text: PLAIN }))).toBe(true);
    });

    it("price-list prices allow an amount in the text, not an attached estimate", async () => {
      await settings(A, true, true, false);
      expect(await sent(await scenario({ text: PRICE }))).toBe(true);
      expect(await sent(await scenario({ text: PRICE, attachments: ["Offert #1003"], quote: { nr: "1003", prisform: "ungefar" } }))).toBe(false);
    });

    it("estimates allow the conversation's own estimate, not an amount alone, another quote or a final one", async () => {
      await settings(A, true, false, true);
      expect(await sent(await scenario({ text: PRICE, attachments: ["Villkor.pdf", "Offert #1004"], quote: { nr: "1004", prisform: "ungefar" } }))).toBe(true);
      expect(await sent(await scenario({ text: PRICE }))).toBe(false);
      expect(await sent(await scenario({ text: PRICE, attachments: ["Offert #1005"], quote: { nr: "1006", prisform: "ungefar" } }))).toBe(false);
      expect(await sent(await scenario({ text: PRICE, attachments: ["Offert #1007"] }))).toBe(false);
      expect(await sent(await scenario({ text: PRICE, attachments: ["Offert #1008"], quote: { nr: "1008", prisform: "fast" } }))).toBe(false);
    });

    it("both choices on with the switch off sends no price", async () => {
      await settings(A, false, true, true);
      expect(await sent(await scenario({ text: PRICE }))).toBe(false);
    });

    it("only an owner may save the choices", async () => {
      const save = "SELECT public.estim_save_channel_autoreply_price_kinds('email', true, false)";
      expect(await asUser(MEMBER, save)).toContain("not_owner");
      expect(await asUser(MEMBER, `INSERT INTO public.company_autoreply_price_kinds(company_id,channel,list_prices) VALUES ('${A}','email',true)`)).toContain("permission denied");
      expect(await asUser(OWNER, save)).toBe("ok");
      expect(await one<boolean>(`SELECT list_prices v FROM company_autoreply_price_kinds WHERE company_id='${A}' AND channel='email'`)).toBe(true);
    });

    it("the rollback restores the three functions exactly", async () => {
      await db.exec(undo); await db.exec(undo);
      expect(await checksums()).toEqual(Object.fromEntries(expected));
      expect(await one<string>("SELECT count(*)::text v FROM pg_proc WHERE proname IN ('estim_autoreply_price_allowed','estim_save_channel_autoreply_price_kinds')")).toBe("0");
    });
  });
});
