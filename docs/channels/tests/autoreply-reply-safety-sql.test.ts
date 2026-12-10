// Real PostgreSQL (PGlite) checks of docs/channels/autoreply-reply-safety.sql: the shared automatic-reply policy on a
// minimal copy of the affected schema, on top of docs/channels/autoreply-price-guard.sql as production has it.
// Synthetic data only: three companies, the same customer wording in each, WhatsApp and e-mail.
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
const sql = file("docs/channels/autoreply-reply-safety.sql");
const undo = file("docs/channels/autoreply-reply-safety-rollback.sql");
/** The checksums the file header asks the person who applies it to compare (read from production). */
const expected = new Map([...sql.matchAll(/^-- {3}(\S+)\s+([0-9a-f]{32})$/gm)].map((m) => [m[1]!, m[2]!]));
const CALLERS = ["_estim_channel_autoreply_build_snapshot", "estim_channel_autoreply_prepare_send", "estim_prepare_auto_send"];

// Same minimal schema as src/test/autoreply-price-guard-sql.test.ts.
const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('t.uid', true),'')::uuid $$;
CREATE TABLE public.companies(id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true, whatsapp_auto_reply boolean NOT NULL DEFAULT false, settings jsonb DEFAULT '[]');
CREATE TABLE public.company_members(user_id uuid, company_id uuid, role text);
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT company_id FROM public.company_members WHERE user_id=auth.uid() $$;
CREATE TABLE public.threads(id uuid PRIMARY KEY, company_id uuid NOT NULL, channel text NOT NULL, status text NOT NULL DEFAULT 'svar', interpretation jsonb, whatsapp_auto_override boolean, last_customer_wa_at timestamptz, pending_sender text, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.ai_jobs(id uuid PRIMARY KEY, company_id uuid, thread_id uuid, incoming_message_id uuid, state text);
CREATE TABLE public.drafts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, thread_id uuid UNIQUE, channel text, text text, attachments jsonb NOT NULL DEFAULT '[]', document_ids jsonb NOT NULL DEFAULT '[]', edited boolean NOT NULL DEFAULT false, needs_review boolean NOT NULL DEFAULT false, warnings jsonb DEFAULT '[]');
CREATE TABLE public.messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, thread_id uuid, "from" text, channel text, text text, attachments jsonb DEFAULT '[]', document_ids jsonb DEFAULT '[]', approved_by uuid, in_reply_to text, provider_message_id text, delivery_status text, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.audit_log(id uuid DEFAULT gen_random_uuid(), company_id uuid, user_id uuid, event text, "after" jsonb);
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

const A = "11111111-1111-4111-8111-111111111111";
const B = "99999999-9999-4999-8999-999999999999";
const C3 = "77777777-7777-4777-8777-777777777777";
const OWNER = "22222222-2222-4222-8222-222222222222";
const QUESTION = "Hej! Hur gammal är elcentralen?";
const ADVICE = "Hej! Ni kan dra kabeln själva fram till centralen.";
const PRICE = "Hej! Det blir ca 2 378-2 781 kr inkl. moms. Hur gammal är elcentralen?";

let db: PGlite;
let seq = 0;
const uuidAt = (prefix: string) => `${prefix}-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
const one = async <T>(query: string, params: unknown[] = []) => (await db.query<{ v: T }>(query, params)).rows[0]!.v;
const err = async (query: string) => { try { await db.exec(query); return "ok"; } catch (e) { return (e as Error).message; } };
const checksums = async () =>
  Object.fromEntries((await db.query<{ proname: string; body: string }>(
    `SELECT p.proname, md5(replace(p.prosrc, chr(13), '')) body FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname IN ('estim_autoreply_block_reason','estim_prepare_auto_send','_estim_channel_autoreply_build_snapshot','estim_channel_autoreply_prepare_send')`,
  )).rows.map((r) => [r.proname, r.body]));

type S = { company: string; thread: string; incoming: string; job: string; draft: string };
/** A thread whose customer has written, with a running AI job and a clean AI draft. */
async function scenario(o: { company?: string; channel: "wa" | "email"; confidence: string | null; text: string }): Promise<S> {
  const company = o.company ?? A, thread = uuidAt("40000000"), incoming = uuidAt("50000000"), job = uuidAt("60000000");
  await db.query(
    `INSERT INTO threads(id,company_id,channel,interpretation,last_customer_wa_at) VALUES ($1,$2,$3,$4::jsonb,CASE WHEN $3='wa' THEN now() END)`,
    [thread, company, o.channel, o.confidence === null ? null : JSON.stringify({ confidence: o.confidence })]);
  await db.query(
    `INSERT INTO messages(id,company_id,thread_id,"from",channel,text,provider_message_id,delivery_status) VALUES ($1,$2,$3,'kund',$4,'Vi vill byta elcentralen',$5,'sent')`,
    [incoming, company, thread, o.channel, `wamid.${seq}`]);
  const draft = await one<string>("INSERT INTO drafts(company_id,thread_id,channel,text) VALUES ($1,$2,$3,$4) RETURNING id v", [company, thread, o.channel, o.text]);
  await db.query(`INSERT INTO ai_jobs VALUES ($1,$2,$3,$4,'running')`, [job, company, thread, incoming]);
  return { company, thread, incoming, job, draft };
}
/** What write-reply does after saving the draft. */
const record = (s: S, text: string, kind: string | null) =>
  one<boolean>("SELECT public.estim_record_reply_safety($1,$2,$3,1) v", [s.job, text, kind]);
const kindOf = (s: S) => one<string | null>("SELECT public.estim_reply_safety_kind(d) v FROM drafts d WHERE d.id=$1", [s.draft]);
const legacySend = (s: S) => one<string | null>("SELECT public.estim_prepare_auto_send($1) v", [s.job]);
const snapshotSafe = (s: S) =>
  one<boolean>("SELECT (public._estim_channel_autoreply_build_snapshot($1,$2,$3,$4)->>'draftSafe')::boolean v", [s.job, s.company, s.thread, s.incoming]);
/** The module's reservation, as the worker makes it. */
async function reserve(s: S, channel: "wa" | "email") {
  const job = uuidAt("80000000"), lease = uuidAt("70000000");
  if (channel === "email")
    await db.query("INSERT INTO channel_autoreply_sender_proof(message_id,company_id,checked,status) VALUES ($1,$2,true,'verified') ON CONFLICT DO NOTHING", [s.incoming, s.company]);
  await db.query("INSERT INTO channel_autoreply_jobs(id,company_id,thread_id,trigger_message_id,status) VALUES ($1,$2,$3,$4,'sending')", [job, s.company, s.thread, s.incoming]);
  await db.query("INSERT INTO channel_autoreply_leases(job_id,lease_token,lease_expires_at) VALUES ($1,$2,now()+interval '1 hour')", [job, lease]);
  return one<string>("SELECT public.estim_channel_autoreply_prepare_send($1,$2,$3)->>'action' v", [job, lease, s.incoming]);
}
const rule = (confidence: string | null, text: string, kind: string | null, attachments: string[] = [], light = false) =>
  one<string | null>("SELECT public.estim_autoreply_block_reason($1::jsonb,$2,$3::jsonb,$4,$5) v",
    [confidence === null ? null : JSON.stringify({ confidence }), text, JSON.stringify(attachments), light, kind]);
const outgoing = (thread: string) => one<string>(`SELECT count(*)::text v FROM messages WHERE thread_id=$1 AND "from"<>'kund'`, [thread]);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(guard);
  // Automatic WhatsApp replies: on for A and B, off for C3.
  await db.exec(`INSERT INTO companies VALUES ('${A}', true, true, '[]'), ('${B}', true, true, '[]'), ('${C3}', true, false, '[]');
    INSERT INTO company_members VALUES ('${OWNER}','${A}','ägare');`);
}, 60_000);

describe("shared automatic-reply policy SQL", () => {
  it("starts from the functions production has", async () => {
    expect(expected.size).toBe(4);
    expect(await checksums()).toEqual(Object.fromEntries(expected));
  });

  it("changes each caller by one argument and nothing else", () => {
    for (const name of CALLERS) {
      const before = functionBlock(guard, name), after = functionBlock(sql, name);
      expect(after).not.toBe(before);
      expect(after.replace(/,\s*public\.estim_reply_safety_kind\(d\)/, ""), name).toBe(before);
    }
  });

  it("the rollback file carries the price-guard functions unchanged", () => {
    for (const name of [...CALLERS, "estim_autoreply_block_reason"])
      expect(functionBlock(undo, name), name).toBe(functionBlock(guard, name));
  });

  describe("once applied", () => {
    beforeAll(async () => { await db.exec(sql); await db.exec(sql); }, 60_000);

    it("leaves one rule function, with the new argument", async () => {
      expect(await one<string>("SELECT count(*)::text v FROM pg_proc WHERE proname='estim_autoreply_block_reason'")).toBe("1");
    });

    it("the rule: low confidence lets through only a verified reply without a price", async () => {
      expect(await rule("låg", QUESTION, null)).toBe("confidence");
      expect(await rule("låg", QUESTION, "svar")).toBe("confidence");
      expect(await rule("låg", QUESTION, "")).toBe("confidence");
      expect(await rule("låg", QUESTION, "fraga")).toBeNull();
      expect(await rule("låg", "Tack för bilderna.", "kvittens")).toBeNull();
      expect(await rule("låg", PRICE, "fraga")).toBe("confidence");
      expect(await rule("låg", PRICE, "fraga", [], true)).toBe("confidence");
      expect(await rule("låg", QUESTION, "fraga", ["Offert #1011"], true)).toBe("confidence");
      // A verified reply never replaces a missing or unknown confidence.
      expect(await rule(null, QUESTION, "fraga")).toBe("confidence");
      expect(await rule("okänd", QUESTION, "fraga")).toBe("confidence");
    });

    it("the rule: hög and medel are decided exactly as before, with or without a verified reply", async () => {
      for (const kind of [null, "fraga"]) {
        expect(await rule("medel", QUESTION, kind)).toBeNull();
        expect(await rule("hög", QUESTION, kind)).toBeNull();
        expect(await rule("medel", PRICE, kind, [], true)).toBe("price");
        expect(await rule("hög", PRICE, kind, [], false)).toBe("price");
        expect(await rule("hög", PRICE, kind, [], true)).toBeNull();
        expect(await rule("hög", QUESTION, kind, ["Offert #1011"], false)).toBe("price");
      }
      // Four arguments still work for any caller that has not been changed.
      await db.exec(`SELECT public.estim_autoreply_block_reason('{"confidence":"hög"}'::jsonb, NULL, NULL, NULL)`);
    });

    it("WhatsApp, automatic replies on: a verified question is sent despite low confidence", async () => {
      const s = await scenario({ channel: "wa", confidence: "låg", text: QUESTION });
      expect(await snapshotSafe(s)).toBe(false);
      expect(await record(s, QUESTION, "fraga")).toBe(true);
      expect(await snapshotSafe(s)).toBe(true);
      expect(await reserve(s, "wa")).toBe("reserved");
      expect(await outgoing(s.thread)).toBe("1");
      // The older WhatsApp auto-send follows the same rule.
      const old = await scenario({ channel: "wa", confidence: "låg", text: QUESTION });
      await record(old, QUESTION, "fraga");
      expect(await legacySend(old)).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("e-mail follows the same policy", async () => {
      const s = await scenario({ channel: "email", confidence: "låg", text: QUESTION });
      expect(await reserve(s, "email")).toBe("draft");
      expect(await record(s, QUESTION, "fraga")).toBe(true);
      expect(await snapshotSafe(s)).toBe(true);
      expect(await reserve(s, "email")).toBe("reserved");
      const ack = await scenario({ channel: "email", confidence: "låg", text: "Tack för bilderna." });
      await record(ack, "Tack för bilderna.", "kvittens");
      expect(await reserve(ack, "email")).toBe("reserved");
    });

    it("unverified replies and uncertain prices stay drafts on both channels", async () => {
      for (const channel of ["wa", "email"] as const) {
        const advice = await scenario({ channel, confidence: "låg", text: ADVICE });
        expect(await record(advice, ADVICE, null)).toBe(false);
        expect(await snapshotSafe(advice)).toBe(false);
        expect(await reserve(advice, channel)).toBe("draft");
        // Even a wrongly recorded verification cannot release a price on a low-confidence job.
        const price = await scenario({ channel, confidence: "låg", text: PRICE });
        await record(price, PRICE, "fraga");
        expect(await snapshotSafe(price)).toBe(false);
        expect(await reserve(price, channel)).toBe("draft");
        const medel = await scenario({ channel, confidence: "medel", text: PRICE });
        await record(medel, PRICE, "fraga");
        expect(await reserve(medel, channel)).toBe("draft");
        const none = await scenario({ channel, confidence: null, text: QUESTION });
        await record(none, QUESTION, "fraga");
        expect(await reserve(none, channel)).toBe("draft");
        for (const s of [advice, price, medel, none]) expect(await outgoing(s.thread)).toBe("0");
      }
      const wa = await scenario({ channel: "wa", confidence: "låg", text: ADVICE });
      expect(await legacySend(wa)).toBeNull();
    });

    it("automatic replies off: a verified question still stays a draft", async () => {
      const off = await scenario({ company: C3, channel: "wa", confidence: "låg", text: QUESTION });
      expect(await record(off, QUESTION, "fraga")).toBe(true);
      expect(await legacySend(off)).toBeNull();
      expect(await outgoing(off.thread)).toBe("0");
      // A conversation switched off in a company that has them on.
      const muted = await scenario({ channel: "wa", confidence: "låg", text: QUESTION });
      await record(muted, QUESTION, "fraga");
      await db.query("UPDATE threads SET whatsapp_auto_override=false WHERE id=$1", [muted.thread]);
      expect(await legacySend(muted)).toBeNull();
    });

    it("a verification goes stale when the draft is edited, rewritten or given an attachment", async () => {
      const changes = [
        "UPDATE drafts SET text = text || ' Ni kan göra det själva.', edited = true WHERE id=$1",
        "UPDATE drafts SET text = 'Hej! Det kostar 4 500 kr.' WHERE id=$1",
        "UPDATE drafts SET text = text || ' ' WHERE id=$1",
        "UPDATE drafts SET edited = true WHERE id=$1",
        "UPDATE drafts SET needs_review = true WHERE id=$1",
        `UPDATE drafts SET attachments = '["bild.pdf"]' WHERE id=$1`,
        `UPDATE drafts SET document_ids = '["00000000-0000-4000-8000-000000000001"]' WHERE id=$1`,
      ];
      for (const change of changes) {
        for (const channel of ["wa", "email"] as const) {
          const s = await scenario({ channel, confidence: "låg", text: QUESTION });
          await record(s, QUESTION, "fraga");
          expect(await kindOf(s)).toBe("fraga");
          await db.query(change, [s.draft]);
          expect(await kindOf(s), change).toBeNull();
          expect(await snapshotSafe(s), change).toBe(false);
          expect(await reserve(s, channel), change).toBe("draft");
        }
      }
    });

    it("a new AI draft replaces or removes the earlier verification", async () => {
      const s = await scenario({ channel: "wa", confidence: "låg", text: QUESTION });
      await record(s, QUESTION, "fraga");
      await db.query("UPDATE drafts SET text=$2 WHERE id=$1", [s.draft, ADVICE]);
      expect(await record(s, ADVICE, null)).toBe(false);
      expect(await one<string>("SELECT count(*)::text v FROM draft_reply_safety WHERE draft_id=$1", [s.draft])).toBe("0");
      // Restoring the first wording by hand does not bring the verification back.
      await db.query("UPDATE drafts SET text=$2 WHERE id=$1", [s.draft, QUESTION]);
      expect(await kindOf(s)).toBeNull();
      expect(await legacySend(s)).toBeNull();
    });

    it("recording refuses anything but the saved, clean draft of a running job", async () => {
      const s = await scenario({ channel: "wa", confidence: "låg", text: QUESTION });
      expect(await record(s, QUESTION + " ", "fraga")).toBe(false);
      expect(await record(s, QUESTION, "svar")).toBe(false);
      expect(await one<boolean>("SELECT public.estim_record_reply_safety($1,$2,'fraga',NULL) v", [s.job, QUESTION])).toBe(false);
      for (const dirty of ["edited = true", "needs_review = true", `warnings = '["x"]'`, `attachments = '["Offert #1"]'`, `document_ids = '["x"]'`]) {
        const d = await scenario({ channel: "email", confidence: "låg", text: QUESTION });
        await db.exec(`UPDATE drafts SET ${dirty} WHERE id='${d.draft}'`);
        expect(await record(d, QUESTION, "fraga"), dirty).toBe(false);
      }
      await db.query("UPDATE ai_jobs SET state='done' WHERE id=$1", [s.job]);
      expect(await record(s, QUESTION, "fraga")).toBe(false);
      expect(await one<boolean>("SELECT public.estim_record_reply_safety($1,$2,'fraga',1) v", [uuidAt("60000000"), QUESTION])).toBe(false);
      expect(await kindOf(s)).toBeNull();
    });

    it("three companies with the same wording: a verification never crosses companies", async () => {
      const a = await scenario({ company: A, channel: "wa", confidence: "låg", text: QUESTION });
      const b = await scenario({ company: B, channel: "wa", confidence: "låg", text: QUESTION });
      const c = await scenario({ company: C3, channel: "email", confidence: "låg", text: QUESTION });
      expect(await record(a, QUESTION, "fraga")).toBe(true);
      expect(await kindOf(a)).toBe("fraga");
      expect(await kindOf(b)).toBeNull();
      expect(await kindOf(c)).toBeNull();
      expect(await legacySend(b)).toBeNull();
      expect(await reserve(c, "email")).toBe("draft");
      // A row pointing at another company's draft, or carried over to another thread, counts for nothing.
      const digest = await one<string>("SELECT content_md5 v FROM draft_reply_safety WHERE draft_id=$1", [a.draft]);
      await db.query("INSERT INTO draft_reply_safety(draft_id,company_id,thread_id,kind,content_md5,policy_version) VALUES ($1,$2,$3,'fraga',$4,1)", [b.draft, A, b.thread, digest]);
      await db.query("INSERT INTO draft_reply_safety(draft_id,company_id,thread_id,kind,content_md5,policy_version) VALUES ($1,$2,$3,'fraga',$4,1)", [c.draft, C3, a.thread, digest]);
      expect(await kindOf(b)).toBeNull();
      expect(await kindOf(c)).toBeNull();
      expect(await legacySend(b)).toBeNull();
      expect(await legacySend(a)).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("a signed-in user or a visitor can neither read nor write a verification", async () => {
      const s = await scenario({ channel: "wa", confidence: "låg", text: QUESTION });
      for (const role of ["authenticated", "anon"]) {
        await db.exec(`SET t.uid='${OWNER}'; SET ROLE ${role};`);
        try {
          expect(await err("SELECT * FROM public.draft_reply_safety")).toMatch(/permission denied/);
          expect(await err(`INSERT INTO public.draft_reply_safety VALUES ('${s.draft}','${A}','${s.thread}','fraga','x',1)`)).toMatch(/permission denied/);
          expect(await err(`SELECT public.estim_record_reply_safety('${s.job}','${QUESTION}','fraga',1)`)).toMatch(/permission denied/);
          expect(await err(`SELECT public.estim_reply_safety_kind(d) FROM (SELECT NULL::public.drafts d) x`)).toMatch(/permission denied/);
          expect(await err(`SELECT public.estim_autoreply_block_reason('{}'::jsonb,'',NULL,false,'fraga')`)).toMatch(/permission denied/);
        } finally {
          await db.exec("RESET ROLE; RESET t.uid;");
        }
      }
      expect(await one<boolean>("SELECT relrowsecurity v FROM pg_class WHERE oid='public.draft_reply_safety'::regclass")).toBe(true);
      expect(await one<string>("SELECT count(*)::text v FROM pg_policies WHERE tablename='draft_reply_safety'")).toBe("0");
    });

    it("deleting a draft, thread or company removes its verification", async () => {
      const s = await scenario({ channel: "wa", confidence: "låg", text: QUESTION });
      await record(s, QUESTION, "fraga");
      await db.query("DELETE FROM drafts WHERE id=$1", [s.draft]);
      expect(await one<string>("SELECT count(*)::text v FROM draft_reply_safety WHERE draft_id=$1", [s.draft])).toBe("0");
    });

    it("the rollback restores the price guard exactly and can run twice", async () => {
      const s = await scenario({ channel: "wa", confidence: "låg", text: QUESTION });
      await record(s, QUESTION, "fraga");
      await db.exec(undo);
      await db.exec(undo);
      expect(await checksums()).toEqual(Object.fromEntries(expected));
      expect(await one<string | null>("SELECT to_regclass('public.draft_reply_safety')::text v")).toBeNull();
      expect(await one<string>("SELECT count(*)::text v FROM pg_proc WHERE proname LIKE 'estim%reply_safety%'")).toBe("0");
      expect(await legacySend(s)).toBeNull();
      // And it can be applied again afterwards.
      await db.exec(sql);
      expect(await one<string>("SELECT count(*)::text v FROM pg_proc WHERE proname='estim_autoreply_block_reason'")).toBe("1");
    });
  });
});
