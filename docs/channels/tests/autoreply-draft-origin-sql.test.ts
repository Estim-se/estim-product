// Real PostgreSQL (PGlite) checks of docs/channels/autoreply-draft-origin.sql: an automatic reply needs a record that
// only the server writes, on a minimal copy of the affected schema with production's functions
// (docs/channels/autoreply-price-guard.sql, then docs/channels/autoreply-reply-safety.sql).
// Every write is made as the role production uses: service_role for the webhooks and AI jobs, authenticated for a
// signed-in company member. Synthetic data only.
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
const sql = file("docs/channels/autoreply-draft-origin.sql");
const undo = file("docs/channels/autoreply-draft-origin-rollback.sql");
/** Manual sending as production has it (body checksum d2cb71f5…, read on 11 Dec 2026); this proposal does not touch it. */
const manualSend = functionBlock(file("supabase/migrations/20261119102557_fa34cfea-8f53-4a4a-9ad3-0849b60c566e.sql"), "estim_prepare_send");
/** The checksums the file header asks the person who applies it to compare (read from production). */
const expected = new Map([...sql.matchAll(/^-- {3}(\S+)\s+([0-9a-f]{32})$/gm)].map((m) => [m[1]!, m[2]!]));
const CHANGED = ["estim_record_reply_safety", "_estim_channel_autoreply_build_snapshot", "estim_channel_autoreply_prepare_send", "estim_prepare_auto_send"];
const ADDED = [
  /  -- Draft origin \(docs\/channels\/autoreply-draft-origin\.sql\): mark this draft as the one the customer's AI job wrote\.\n  PERFORM public\._estim_draft_origin_seal\(j\.id, d\.id, p_text\);\n/,
  /    -- Draft origin \(docs\/channels\/autoreply-draft-origin\.sql\): the customer's AI job wrote this exact draft\.\n    AND public\.estim_draft_origin_ok\(d, t\.interpretation, p_trigger_message_id\)\n/,
  /  -- Draft origin \(docs\/channels\/autoreply-draft-origin\.sql\): the customer's AI job wrote this exact draft\.\n  IF NOT public\.estim_draft_origin_ok\(d, t\.interpretation, p_trigger_message_id\) THEN\n    RETURN jsonb_build_object\('action', 'draft'\);\n  END IF;\n\n/,
  /-- Draft origin \(docs\/channels\/autoreply-draft-origin\.sql\): the customer's AI job wrote this exact draft\.\nIF NOT public\.estim_draft_origin_ok\(d,t\.interpretation,j\.incoming_message_id\) THEN RETURN NULL; END IF;\n/,
];

// The minimal schema of docs/channels/tests/autoreply-reply-safety-sql.test.ts, plus the roles and row rules that
// decide who may write a draft in production (drafts_company, threads_company; service_role bypasses them).
const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('t.uid', true),'')::uuid $$;
CREATE TABLE public.companies(id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true, whatsapp_auto_reply boolean NOT NULL DEFAULT false, settings jsonb DEFAULT '[]');
CREATE TABLE public.company_members(user_id uuid, company_id uuid, role text);
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT company_id FROM public.company_members WHERE user_id=auth.uid() $$;
CREATE TABLE public.threads(id uuid PRIMARY KEY, company_id uuid NOT NULL, channel text NOT NULL, status text NOT NULL DEFAULT 'svar', interpretation jsonb, whatsapp_auto_override boolean, last_customer_wa_at timestamptz, pending_sender text, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, thread_id uuid, "from" text, channel text, text text, attachments jsonb DEFAULT '[]', document_ids jsonb DEFAULT '[]', approved_by uuid, in_reply_to text, provider_message_id text, delivery_status text, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.ai_jobs(id uuid PRIMARY KEY, company_id uuid, thread_id uuid, incoming_message_id uuid, state text);
CREATE TABLE public.drafts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, thread_id uuid UNIQUE, channel text, text text, attachments jsonb NOT NULL DEFAULT '[]', document_ids jsonb NOT NULL DEFAULT '[]', edited boolean NOT NULL DEFAULT false, needs_review boolean NOT NULL DEFAULT false, warnings jsonb DEFAULT '[]');
CREATE TABLE public.audit_log(id uuid DEFAULT gen_random_uuid(), company_id uuid, user_id uuid, event text, "after" jsonb);
CREATE TABLE public.company_channel_autoreply(company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE, channel text NOT NULL CHECK (channel IN ('whatsapp','email')), mode text NOT NULL DEFAULT 'off', lead_minutes integer, wait_minutes integer, quiet_from smallint, quiet_to smallint, updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.channel_autoreply_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE, thread_id uuid NOT NULL REFERENCES public.threads(id) ON DELETE CASCADE, trigger_message_id uuid NOT NULL, status text NOT NULL DEFAULT 'pending');
CREATE TABLE public.channel_autoreply_leases(job_id uuid PRIMARY KEY REFERENCES public.channel_autoreply_jobs(id) ON DELETE CASCADE, lease_token uuid NOT NULL UNIQUE, lease_expires_at timestamptz NOT NULL, reservation_token uuid UNIQUE, message_id uuid REFERENCES public.messages(id) ON DELETE SET NULL, dispatch_attempted_at timestamptz);
CREATE TABLE public.channel_autoreply_sender_proof(message_id uuid PRIMARY KEY REFERENCES public.messages(id) ON DELETE CASCADE, company_id uuid NOT NULL, checked boolean NOT NULL DEFAULT false, status text NOT NULL, checked_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.channel_autoreply_thread_overrides(thread_id uuid PRIMARY KEY REFERENCES public.threads(id) ON DELETE CASCADE, company_id uuid NOT NULL, enabled boolean NOT NULL, updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.company_autoreply_price(company_id uuid, channel text, light_prices boolean);
CREATE TABLE public.company_document_deliveries(company_id uuid, thread_id uuid, message_id uuid, document_id uuid, id uuid DEFAULT gen_random_uuid(), created_at timestamptz DEFAULT now());
CREATE TABLE public.company_documents(id uuid, company_id uuid, name text, doc_type text, description text, file_path text, file_name text);
CREATE FUNCTION public.estim_document_requested(text, text, text, boolean) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT SELECT ON public.company_members TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.drafts, public.threads TO authenticated;
GRANT SELECT, INSERT ON public.messages, public.audit_log TO authenticated;
ALTER TABLE public.drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY drafts_company ON public.drafts USING (company_id = public.my_company()) WITH CHECK (company_id = public.my_company());
CREATE POLICY threads_company ON public.threads USING (company_id = public.my_company()) WITH CHECK (company_id = public.my_company());
CREATE POLICY messages_company ON public.messages USING (company_id = public.my_company()) WITH CHECK (company_id = public.my_company());
`;

const A = "11111111-1111-4111-8111-111111111111";
const B = "99999999-9999-4999-8999-999999999999";
const OFF = "77777777-7777-4777-8777-777777777777";
const OWNER = "22222222-2222-4222-8222-222222222222";
const EMPLOYEE = "33333333-3333-4333-8333-333333333333";
const OUTSIDER = "44444444-4444-4444-8444-444444444444";
const REPLY = "Hej! Vi kan komma på torsdag. Passar det?";
const QUESTION = "Hej! Hur gammal är elcentralen?";
const PRICE = "Hej! Det blir ca 2 378-2 781 kr inkl. moms.";
const FLAG = ["Belopp saknas i offerten"];
const SENT = /^[0-9a-f-]{36}$/;

let db: PGlite;
let seq = 0;
const uuidAt = (prefix: string) => `${prefix}-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
type Role = "service_role" | "authenticated" | "anon";
/** Runs one statement as a role, the way PostgREST does (SET ROLE from the key or the user's sign-in). */
async function as<T>(role: Role, uid: string | null, query: string, params: unknown[] = []): Promise<T | undefined> {
  await db.exec(`SET t.uid='${uid ?? ""}'; SET ROLE ${role};`);
  try {
    return (await db.query<{ v: T }>(query, params)).rows[0]?.v;
  } finally {
    await db.exec("RESET ROLE; RESET t.uid;");
  }
}
const server = <T>(query: string, params: unknown[] = []) => as<T>("service_role", null, query, params);
const member = <T>(uid: string, query: string, params: unknown[] = []) => as<T>("authenticated", uid, query, params);
const admin = async <T>(query: string, params: unknown[] = []) => (await db.query<{ v: T }>(query, params)).rows[0]?.v;
const fails = async (run: () => Promise<unknown>) => { try { await run(); return "ok"; } catch (e) { return (e as Error).message; } };
const checksums = async () =>
  Object.fromEntries((await db.query<{ proname: string; body: string }>(
    `SELECT p.proname, md5(replace(p.prosrc, chr(13), '')) body FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = ANY($1)`, [CHANGED],
  )).rows.map((r) => [r.proname, r.body]));

type S = { company: string; channel: "wa" | "email" | "sms"; thread: string; incoming: string; job: string; draft: string };
type Ai = { confidence?: string | null; text?: string; warnings?: string[]; review?: boolean; attachments?: string[]; documents?: string[]; kind?: string | null };

/** A customer message that arrived through the channel: estim_receive, as the service role, empties the draft. */
async function received(o: { company?: string; channel: S["channel"] }): Promise<S> {
  const company = o.company ?? A, thread = uuidAt("40000000"), incoming = uuidAt("50000000");
  await server(`INSERT INTO threads(id,company_id,channel,last_customer_wa_at) VALUES ($1,$2,$3,CASE WHEN $3='wa' THEN now() END)`, [thread, company, o.channel]);
  await server(`INSERT INTO messages(id,company_id,thread_id,"from",channel,text,provider_message_id,delivery_status) VALUES ($1,$2,$3,'kund',$4,'Vi vill byta elcentralen',$5,'sent')`,
    [incoming, company, thread, o.channel, `provider.${seq}`]);
  const draft = (await server<string>("INSERT INTO drafts(company_id,thread_id,channel,text,needs_review) VALUES ($1,$2,$3,'',true) RETURNING id v", [company, thread, o.channel]))!;
  return { company, channel: o.channel, thread, incoming, job: "", draft };
}
/** The job estim_receive queues for that message, claimed by the worker. */
async function startJob(s: S, role: Role | "admin" = "service_role"): Promise<S> {
  const job = uuidAt("60000000");
  const insert = `INSERT INTO ai_jobs VALUES ($1,$2,$3,$4,'running')`;
  if (role === "admin") await admin(insert, [job, s.company, s.thread, s.incoming]);
  else await as(role, null, insert, [job, s.company, s.thread, s.incoming]);
  s.job = job;
  return s;
}
/** interpret-request in job mode saves the interpretation with the service role. */
const interpret = (s: S, confidence: string | null) =>
  server("UPDATE threads SET interpretation=$2::jsonb WHERE id=$1", [s.thread, confidence === null ? null : JSON.stringify({ confidence, items: [] })]);
/** write-reply in job mode saves the draft with the service role (the fields it always writes). */
const write = (s: S, o: Ai = {}) =>
  server(
    `UPDATE drafts SET text=$2, channel=$3, edited=false, warnings=$4::jsonb, needs_review=$5
       ${o.attachments ? ", attachments=$6::jsonb" : ""} ${o.documents ? `, document_ids=$${o.attachments ? 7 : 6}::jsonb` : ""} WHERE id=$1`,
    [s.draft, o.text ?? REPLY, s.channel, JSON.stringify(o.warnings ?? []), o.review ?? false,
      ...(o.attachments ? [JSON.stringify(o.attachments)] : []), ...(o.documents ? [JSON.stringify(o.documents)] : [])]);
/** … and then records the result for the draft it saved. */
const confirm = (s: S, o: Ai = {}) =>
  server<boolean>("SELECT public.estim_record_reply_safety($1,$2,$3,1) v", [s.job, o.text ?? REPLY, o.kind ?? null]);
/** The whole AI job of a customer message, untouched by anyone. */
async function aiDraft(o: Ai & { company?: string; channel: S["channel"] }): Promise<S> {
  const s = await startJob(await received(o));
  await interpret(s, o.confidence === undefined ? "hög" : o.confidence);
  await write(s, o);
  await confirm(s, o);
  return s;
}
const sealed = (s: S) => admin<boolean>("SELECT sealed_at IS NOT NULL v FROM draft_ai_origin WHERE draft_id=$1", [s.draft]);
const ok = (s: S) => admin<boolean>("SELECT public.estim_draft_origin_ok(d, t.interpretation, $2) v FROM drafts d JOIN threads t ON t.id=d.thread_id WHERE d.id=$1", [s.draft, s.incoming]);
const legacySend = (s: S) => server<string | null>("SELECT public.estim_prepare_auto_send($1) v", [s.job]);
const snapshotSafe = (s: S) =>
  server<boolean>("SELECT (public._estim_channel_autoreply_build_snapshot($1,$2,$3,$4)->>'draftSafe')::boolean v", [s.job, s.company, s.thread, s.incoming]);
/** The module's reservation, as the worker makes it. */
async function reserve(s: S) {
  const job = uuidAt("80000000"), lease = uuidAt("70000000");
  if (s.channel === "email")
    await server("INSERT INTO channel_autoreply_sender_proof(message_id,company_id,checked,status) VALUES ($1,$2,true,'verified') ON CONFLICT DO NOTHING", [s.incoming, s.company]);
  await server("INSERT INTO channel_autoreply_jobs(id,company_id,thread_id,trigger_message_id,status) VALUES ($1,$2,$3,$4,'sending')", [job, s.company, s.thread, s.incoming]);
  await server("INSERT INTO channel_autoreply_leases(job_id,lease_token,lease_expires_at) VALUES ($1,$2,now()+interval '1 hour')", [job, lease]);
  return server<string>("SELECT public.estim_channel_autoreply_prepare_send($1,$2,$3)->>'action' v", [job, lease, s.incoming]);
}
/** Held on both automatic paths: the module (snapshot and reservation) and, for WhatsApp, the older automatic send. */
async function expectHeld(s: S, why: string) {
  expect(await ok(s), why).toBe(false);
  expect(await snapshotSafe(s), why).toBe(false);
  expect(await reserve(s), why).toBe("draft");
  if (s.channel === "wa") expect(await legacySend(s), why).toBeNull();
  expect(await outgoing(s.thread), why).toBe("0");
}
const outgoing = (thread: string) => admin<string>(`SELECT count(*)::text v FROM messages WHERE thread_id=$1 AND "from"<>'kund'`, [thread]);
const manual = (uid: string, s: S) => member<string>(uid, "SELECT public.estim_prepare_send($1) v", [s.thread]);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(guard);
  await db.exec(safety);
  await db.exec(manualSend);
  // Older WhatsApp automatic reply: on for A and B, off for OFF.
  await db.exec(`INSERT INTO companies VALUES ('${A}', true, true, '[]'), ('${B}', true, true, '[]'), ('${OFF}', true, false, '[]');
    INSERT INTO company_members VALUES ('${OWNER}','${A}','ägare'), ('${EMPLOYEE}','${A}','användare'), ('${OUTSIDER}','${B}','ägare');`);
}, 60_000);

describe("draft origin SQL", () => {
  it("starts from the functions production has", async () => {
    expect(expected.size).toBe(4);
    expect(await checksums()).toEqual(Object.fromEntries(expected));
    expect(await admin<string>("SELECT md5(replace(prosrc, chr(13), '')) v FROM pg_proc WHERE proname='estim_prepare_send'")).toBe("d2cb71f5671b555843f7691067e158a8");
  });

  it("before the file, a member who clears the review mark releases a held draft (the finding)", async () => {
    for (const channel of ["wa", "email"] as const) {
      const s = await startJob(await received({ channel }));
      await interpret(s, "hög");
      await write(s, { warnings: FLAG, review: true });
      expect(await snapshotSafe(s)).toBe(false);
      await member(EMPLOYEE, "UPDATE drafts SET needs_review=false WHERE id=$1", [s.draft]);
      expect(await snapshotSafe(s)).toBe(true);
    }
  });

  it("changes each function by the marked lines and nothing else", () => {
    CHANGED.forEach((name, i) => {
      const before = functionBlock(safety, name), after = functionBlock(sql, name);
      expect(after).not.toBe(before);
      expect(after.replace(ADDED[i]!, ""), name).toBe(before);
    });
    expect(sql).not.toMatch(/FUNCTION public\.estim_prepare_send\(|FUNCTION public\.estim_autoreply_block_reason\(|FUNCTION public\.estim_reply_safety_kind\(/);
  });

  it("the rollback file carries the reply-safety functions unchanged", () => {
    for (const name of CHANGED) expect(functionBlock(undo, name), name).toBe(functionBlock(safety, name));
  });

  describe("once applied", () => {
    let before: S;
    beforeAll(async () => {
      // A clean AI draft written before the file is applied.
      before = await startJob(await received({ channel: "wa" }));
      await interpret(before, "hög");
      await write(before);
      await confirm(before);
      await db.exec(sql);
      await db.exec(sql);
    }, 60_000);

    it("a draft that existed before gets an empty record and waits for a person", async () => {
      expect(await admin<string>("SELECT count(*)::text v FROM draft_ai_origin WHERE draft_id=$1", [before.draft])).toBe("1");
      expect(await sealed(before)).toBe(false);
      await expectHeld(before, "draft from before the file");
      expect(await manual(OWNER, before)).toMatch(SENT);
    });

    it("an untouched AI draft of a customer message is sent, on the module and on the older WhatsApp path", async () => {
      for (const confidence of ["hög", "medel"]) {
        const wa = await aiDraft({ channel: "wa", confidence });
        expect(await sealed(wa)).toBe(true);
        expect(await snapshotSafe(wa)).toBe(true);
        expect(await reserve(wa)).toBe("reserved");
        const mail = await aiDraft({ channel: "email", confidence });
        expect(await snapshotSafe(mail)).toBe(true);
        expect(await reserve(mail)).toBe("reserved");
        const old = await aiDraft({ channel: "wa", confidence });
        expect(await legacySend(old)).toMatch(SENT);
        for (const s of [wa, mail, old]) expect(await outgoing(s.thread)).toBe("1");
      }
    });

    it("reply safety is as before: a verified question on a low-confidence job is sent, an unverified reply is not", async () => {
      for (const channel of ["wa", "email"] as const) {
        const verified = await aiDraft({ channel, confidence: "låg", text: QUESTION, kind: "fraga" });
        expect(await reserve(verified)).toBe("reserved");
        const unverified = await aiDraft({ channel, confidence: "låg", text: QUESTION });
        expect(await sealed(unverified)).toBe(true);
        expect(await reserve(unverified)).toBe("draft");
      }
      const old = await aiDraft({ channel: "wa", confidence: "låg", text: QUESTION, kind: "fraga" });
      expect(await legacySend(old)).toMatch(SENT);
    });

    it("the price guard is as before: a price needs light prices and high confidence", async () => {
      for (const channel of ["wa", "email"] as const) {
        const price = await aiDraft({ channel, confidence: "hög", text: PRICE });
        expect(await sealed(price)).toBe(true);
        expect(await reserve(price)).toBe("draft");
        const quote = await aiDraft({ channel, confidence: "hög", attachments: ["Offert #1011"] });
        expect(await reserve(quote)).toBe("draft");
      }
      await server("INSERT INTO company_autoreply_price VALUES ($1,'whatsapp',true)", [B]);
      const light = await aiDraft({ company: B, channel: "wa", confidence: "hög", text: PRICE });
      expect(await reserve(light)).toBe("reserved");
      const medel = await aiDraft({ company: B, channel: "wa", confidence: "medel", text: PRICE });
      expect(await legacySend(medel)).toBeNull();
    });

    it("settings, the sender check, the 24-hour window and a flagged draft hold a confirmed draft as before", async () => {
      const off = await aiDraft({ company: OFF, channel: "wa" });
      expect(await sealed(off)).toBe(true);
      expect(await legacySend(off)).toBeNull();
      const muted = await aiDraft({ channel: "wa" });
      await server("UPDATE threads SET whatsapp_auto_override=false WHERE id=$1", [muted.thread]);
      expect(await legacySend(muted)).toBeNull();
      // E-mail without a verified sender.
      const mail = await aiDraft({ channel: "email" });
      const job = uuidAt("80000000"), lease = uuidAt("70000000");
      await server("INSERT INTO channel_autoreply_jobs(id,company_id,thread_id,trigger_message_id,status) VALUES ($1,$2,$3,$4,'sending')", [job, A, mail.thread, mail.incoming]);
      await server("INSERT INTO channel_autoreply_leases(job_id,lease_token,lease_expires_at) VALUES ($1,$2,now()+interval '1 hour')", [job, lease]);
      expect(await server("SELECT public.estim_channel_autoreply_prepare_send($1,$2,$3)->>'action' v", [job, lease, mail.incoming])).toBe("draft");
      // WhatsApp outside the 24-hour window.
      const late = await aiDraft({ channel: "wa" });
      await server("UPDATE threads SET last_customer_wa_at=now()-interval '25 hours' WHERE id=$1", [late.thread]);
      expect(await reserve(late)).toBe("cancelled");
      // A draft the AI itself flagged.
      const flagged = await aiDraft({ channel: "wa", warnings: FLAG, review: true });
      expect(await sealed(flagged)).toBe(true);
      expect(await snapshotSafe(flagged)).toBe(false);
      expect(await reserve(flagged)).toBe("draft");
      expect(await legacySend(flagged)).toBeNull();
      expect(await outgoing(flagged.thread)).toBe("0");
    });

    it("a member who changes a safety field or the content holds the draft, on both channels and both paths", async () => {
      const flaggedChanges = [
        "UPDATE drafts SET needs_review=false WHERE id=$1",
        "UPDATE drafts SET warnings='[]' WHERE id=$1",
        "UPDATE drafts SET needs_review=false, warnings='[]', edited=false WHERE id=$1",
      ];
      for (const change of flaggedChanges) {
        for (const channel of ["wa", "email"] as const) {
          const s = await aiDraft({ channel, warnings: FLAG, review: true });
          await member(EMPLOYEE, change, [s.draft]);
          expect(await sealed(s), change).toBe(false);
          await expectHeld(s, change);
        }
      }
      const cleanChanges = [
        "UPDATE drafts SET text='Hej! Ni kan dra kabeln själva.' WHERE id=$1",
        "UPDATE drafts SET text=text || ' ' WHERE id=$1",
        "UPDATE drafts SET text='Hej! Ring mig.', edited=false, needs_review=false, warnings='[]' WHERE id=$1",
        "UPDATE drafts SET edited=true WHERE id=$1",
        "UPDATE drafts SET needs_review=true WHERE id=$1",
        `UPDATE drafts SET warnings='["x"]' WHERE id=$1`,
        `UPDATE drafts SET attachments='["bild.pdf"]' WHERE id=$1`,
        `UPDATE drafts SET document_ids='["00000000-0000-4000-8000-000000000001"]' WHERE id=$1`,
      ];
      for (const change of cleanChanges) {
        for (const channel of ["wa", "email"] as const) {
          for (const who of [OWNER, EMPLOYEE]) {
            const s = await aiDraft({ channel });
            expect(await ok(s)).toBe(true);
            await member(who, change, [s.draft]);
            await expectHeld(s, change);
          }
        }
      }
    });

    it("putting the content back, deleting and re-creating the draft, or a save without changes", async () => {
      const s = await aiDraft({ channel: "wa", warnings: FLAG, review: true });
      await member(EMPLOYEE, "UPDATE drafts SET needs_review=false WHERE id=$1", [s.draft]);
      await member(EMPLOYEE, "UPDATE drafts SET needs_review=true WHERE id=$1", [s.draft]);
      expect(await sealed(s)).toBe(false);
      // Deleted and inserted again with the AI's wording and clean flags.
      const again = await aiDraft({ channel: "wa" });
      await member(EMPLOYEE, "DELETE FROM drafts WHERE id=$1", [again.draft]);
      again.draft = (await member<string>(EMPLOYEE, "INSERT INTO drafts(company_id,thread_id,channel,text) VALUES ($1,$2,'wa',$3) RETURNING id v", [A, again.thread, REPLY]))!;
      await expectHeld(again, "re-created by a member");
      // The editor saves the whole draft; a save that changes nothing keeps the record.
      const same = await aiDraft({ channel: "email" });
      await member(EMPLOYEE, "UPDATE drafts SET text=$2, channel='email', attachments='[]', edited=false WHERE id=$1", [same.draft, REPLY]);
      expect(await ok(same)).toBe(true);
      expect(await reserve(same)).toBe("reserved");
    });

    it("a server update that is not a new AI draft never brings a record back", async () => {
      const updates = [
        `UPDATE drafts SET warnings='["Avsändaren kunde inte verifieras"]', needs_review=true WHERE id=$1`,
        "UPDATE drafts SET warnings='[]', needs_review=false WHERE id=$1",
        "UPDATE drafts SET needs_review=false WHERE id=$1",
        "UPDATE drafts SET text=$2, edited=false, warnings='[]', needs_review=false WHERE id=$1",
      ];
      for (const channel of ["wa", "email"] as const) {
        const s = await aiDraft({ channel, warnings: FLAG, review: true });
        await member(EMPLOYEE, "UPDATE drafts SET needs_review=false, warnings='[]' WHERE id=$1", [s.draft]);
        for (const update of updates) {
          await server(update, update.includes("$2") ? [s.draft, REPLY] : [s.draft]);
          // The job reporting the same text again does not confirm it either.
          expect(await confirm(s)).toBe(false);
          expect(await sealed(s), update).toBe(false);
        }
        await expectHeld(s, "server updates after a member's change");
      }
      // A server update of a confirmed draft (a warning added after write-reply) holds it too.
      const warned = await aiDraft({ channel: "email" });
      await server(`UPDATE drafts SET warnings='["Avsändaren kunde inte verifieras"]', needs_review=true WHERE id=$1`, [warned.draft]);
      await server("UPDATE drafts SET warnings='[]', needs_review=false WHERE id=$1", [warned.draft]);
      await expectHeld(warned, "server update after confirmation");
    });

    it("a change between the AI's save and its confirmation leaves the draft unconfirmed", async () => {
      for (const change of ["UPDATE drafts SET needs_review=false WHERE id=$1", "UPDATE drafts SET warnings='[]' WHERE id=$1", `UPDATE drafts SET attachments='["bild.pdf"]' WHERE id=$1`]) {
        const s = await startJob(await received({ channel: "wa" }));
        await interpret(s, "hög");
        await write(s, { warnings: FLAG, review: true });
        await member(EMPLOYEE, change, [s.draft]);
        await confirm(s);
        expect(await sealed(s), change).toBe(false);
        await expectHeld(s, change);
      }
    });

    it("a draft a person asks the AI to rewrite waits for a person", async () => {
      for (const channel of ["wa", "email"] as const) {
        // write-reply under the member's own sign-in writes the same fields as the job does.
        const s = await aiDraft({ channel });
        await member(EMPLOYEE, "UPDATE drafts SET text='Hej! Vi hör av oss i morgon.', edited=false, warnings='[]', needs_review=false WHERE id=$1", [s.draft]);
        expect(await fails(() => member(EMPLOYEE, "SELECT public.estim_record_reply_safety($1,$2,NULL,1) v", [s.job, "Hej! Vi hör av oss i morgon."]))).toMatch(/permission denied/);
        await expectHeld(s, "rewritten on a member's request");
        expect(await manual(EMPLOYEE, s)).toMatch(SENT);
      }
    });

    it("a job a member causes, or a message that did not arrive through a channel, confirms nothing", async () => {
      // Created inside a function a signed-in user calls (estim_split_thread runs as its owner, not as the service role).
      const split = await startJob(await received({ channel: "wa" }), "admin");
      await interpret(split, "hög");
      await write(split);
      expect(await confirm(split)).toBe(false);
      await expectHeld(split, "job not created by the service role");
      // A request a person typed in: the service role creates the job, but the message has no provider id.
      const typed = await received({ channel: "wa" });
      await server("UPDATE messages SET provider_message_id=NULL WHERE id=$1", [typed.incoming]);
      await startJob(typed);
      await interpret(typed, "hög");
      await write(typed);
      await confirm(typed);
      expect(await sealed(typed)).toBe(false);
      // A job moved to another customer message after it was created.
      const moved = await startJob(await received({ channel: "wa" }));
      const other = uuidAt("50000000");
      await server(`INSERT INTO messages(id,company_id,thread_id,"from",channel,text,provider_message_id,delivery_status) VALUES ($1,$2,$3,'kund','wa','Hej igen','provider.x${seq}','sent')`, [other, A, moved.thread]);
      await admin("UPDATE ai_jobs SET incoming_message_id=$2 WHERE id=$1", [moved.job, other]);
      await interpret(moved, "hög");
      await write(moved);
      await confirm(moved);
      expect(await sealed(moved)).toBe(false);
      // A member cannot create a job record or a job.
      expect(await fails(() => member(EMPLOYEE, "INSERT INTO ai_job_origin(job_id,company_id,thread_id,incoming_message_id) VALUES ($1,$2,$3,$4)", [split.job, A, split.thread, split.incoming]))).toMatch(/permission denied/);
      expect(await fails(() => member(EMPLOYEE, "INSERT INTO ai_jobs VALUES ($1,$2,$3,$4,'running')", [uuidAt("60000000"), A, split.thread, split.incoming]))).toMatch(/permission denied/);
    });

    it("confidence: a member cannot forge it before the draft is confirmed", async () => {
      for (const channel of ["wa", "email"] as const) {
        // Raised between the interpretation and the reply.
        const s = await startJob(await received({ channel }));
        await interpret(s, "låg");
        await member(EMPLOYEE, `UPDATE threads SET interpretation='{"confidence":"hög","items":[]}' WHERE id=$1`, [s.thread]);
        await write(s);
        await confirm(s);
        expect(await sealed(s)).toBe(false);
        await expectHeld(s, "confidence raised before the draft");
        // Changed and put back exactly: the saved interpretation is still not the server's.
        const back = await startJob(await received({ channel }));
        await interpret(back, "hög");
        await member(EMPLOYEE, `UPDATE threads SET interpretation='{"confidence":"medel"}' WHERE id=$1`, [back.thread]);
        await member(EMPLOYEE, `UPDATE threads SET interpretation='{"confidence":"hög","items":[]}' WHERE id=$1`, [back.thread]);
        await write(back);
        await confirm(back);
        expect(await sealed(back)).toBe(false);
        // An interpretation only a member wrote.
        const own = await startJob(await received({ channel }));
        await member(EMPLOYEE, `UPDATE threads SET interpretation='{"confidence":"hög"}' WHERE id=$1`, [own.thread]);
        await write(own);
        await confirm(own);
        expect(await sealed(own)).toBe(false);
        // No confidence at all.
        const none = await aiDraft({ channel, confidence: null });
        expect(await sealed(none)).toBe(false);
      }
    });

    it("confidence: a change after the draft is confirmed holds it; the next customer message restores trust", async () => {
      for (const channel of ["wa", "email"] as const) {
        const s = await aiDraft({ channel, confidence: "låg", text: QUESTION });
        expect(await reserve(s)).toBe("draft");
        for (const forged of ["medel", "hög"]) {
          await member(EMPLOYEE, "UPDATE threads SET interpretation=jsonb_set(interpretation,'{confidence}',to_jsonb($2::text)) WHERE id=$1", [s.thread, forged]);
          await expectHeld(s, `confidence set to ${forged}`);
        }
        // Lowering holds too: the draft was confirmed with another confidence.
        const high = await aiDraft({ channel, confidence: "hög" });
        await member(EMPLOYEE, `UPDATE threads SET interpretation='{"confidence":"medel"}' WHERE id=$1`, [high.thread]);
        await expectHeld(high, "confidence changed after confirmation");
        // Other details of the interpretation are every member's to change.
        const edited = await aiDraft({ channel, confidence: "hög" });
        await member(EMPLOYEE, `UPDATE threads SET interpretation=interpretation || '{"note":"ring först"}' WHERE id=$1`, [edited.thread]);
        expect(await reserve(edited)).toBe("reserved");
        // The next customer message: a new job, a new interpretation, a new draft.
        const next = uuidAt("50000000");
        await server(`INSERT INTO messages(id,company_id,thread_id,"from",channel,text,provider_message_id,delivery_status,created_at) VALUES ($1,$2,$3,'kund',$4,'Okej, när?','provider.n${seq}','sent',now()+interval '1 second')`, [next, A, s.thread, channel]);
        await server("UPDATE drafts SET text='', needs_review=true, edited=false WHERE id=$1", [s.draft]);
        s.incoming = next;
        await startJob(s);
        await interpret(s, "medel");
        await write(s, { text: "Hej! På torsdag förmiddag." });
        await confirm(s, { text: "Hej! På torsdag förmiddag." });
        expect(await reserve(s)).toBe("reserved");
      }
    });

    it("attachments or documents a member set are not carried into an automatic reply", async () => {
      for (const planted of [`attachments='["bild.pdf"]'`, `document_ids='["00000000-0000-4000-8000-000000000001"]'`]) {
        const s = await startJob(await received({ channel: "email" }));
        await member(EMPLOYEE, `UPDATE drafts SET ${planted} WHERE id=$1`, [s.draft]);
        await interpret(s, "hög");
        await write(s);
        await confirm(s);
        expect(await sealed(s), planted).toBe(false);
        await expectHeld(s, planted);
      }
      // Once the AI itself sets them, or a member has emptied them, the next AI draft is confirmed again.
      const replaced = await startJob(await received({ channel: "email" }));
      await member(EMPLOYEE, `UPDATE drafts SET document_ids='["00000000-0000-4000-8000-000000000001"]' WHERE id=$1`, [replaced.draft]);
      await interpret(replaced, "hög");
      await write(replaced, { documents: ["00000000-0000-4000-8000-000000000002"] });
      expect(await confirm(replaced)).toBe(false);
      expect(await sealed(replaced)).toBe(true);
      const emptied = await startJob(await received({ channel: "wa" }));
      await member(EMPLOYEE, `UPDATE drafts SET attachments='["bild.pdf"]' WHERE id=$1`, [emptied.draft]);
      await member(EMPLOYEE, "UPDATE drafts SET attachments='[]' WHERE id=$1", [emptied.draft]);
      await interpret(emptied, "hög");
      await write(emptied);
      await confirm(emptied);
      expect(await legacySend(emptied)).toMatch(SENT);
    });

    it("every member still edits, approves and sends by hand, with the approver recorded", async () => {
      for (const who of [OWNER, EMPLOYEE]) {
        for (const channel of ["wa", "email", "sms"] as const) {
          // An edited draft.
          const s = await aiDraft({ channel });
          await member(who, "UPDATE drafts SET text='Hej! Jag ringer i eftermiddag.', edited=true WHERE id=$1", [s.draft]);
          const mid = await manual(who, s);
          expect(mid).toMatch(SENT);
          expect(await admin<string>("SELECT approved_by::text v FROM messages WHERE id=$1", [mid])).toBe(who);
          expect(await admin<string>(`SELECT "from" v FROM messages WHERE id=$1`, [mid])).toBe("vv");
          expect(await admin<string>(`SELECT user_id::text v FROM audit_log WHERE event='Svar godkänt' AND "after"->>'message_id'=$1`, [mid])).toBe(who);
          // An untouched AI draft approved as it is.
          const asIs = await aiDraft({ channel });
          expect(await manual(who, asIs)).toMatch(SENT);
          // A flagged draft is refused until the text is changed, as before.
          const flagged = await aiDraft({ channel, warnings: FLAG, review: true });
          expect(await fails(() => manual(who, flagged))).toMatch(/Draft required/);
          await member(who, "UPDATE drafts SET text=text || ' Rättat.', edited=true WHERE id=$1", [flagged.draft]);
          expect(await manual(who, flagged)).toMatch(SENT);
        }
      }
      // SMS has no automatic replies, with or without a record.
      const sms = await aiDraft({ channel: "sms" });
      expect(await sealed(sms)).toBe(true);
      expect(await server("SELECT public._estim_channel_autoreply_build_snapshot($1,$2,$3,$4)::text v", [sms.job, A, sms.thread, sms.incoming])).toBeNull();
    });

    it("another company's member cannot touch a draft, its conversation or its record", async () => {
      const s = await aiDraft({ channel: "wa", warnings: FLAG, review: true });
      await member(OUTSIDER, "UPDATE drafts SET needs_review=false, warnings='[]' WHERE id=$1", [s.draft]);
      await member(OUTSIDER, `UPDATE threads SET interpretation='{"confidence":"låg"}' WHERE id=$1`, [s.thread]);
      await member(OUTSIDER, "DELETE FROM drafts WHERE id=$1", [s.draft]);
      expect(await admin<boolean>("SELECT needs_review v FROM drafts WHERE id=$1", [s.draft])).toBe(true);
      expect(await sealed(s)).toBe(true);
      expect(await fails(() => manual(OUTSIDER, s))).toMatch(/Not allowed/);
      // A record never counts for another company, conversation or customer message.
      const a = await aiDraft({ company: A, channel: "wa" });
      const b = await startJob(await received({ company: B, channel: "wa" }));
      await interpret(b, "hög");
      await write(b);
      await admin(`UPDATE draft_ai_origin SET company_id=$2, sealed_at=now(), sealed_message_id=$3, confidence='hög' WHERE draft_id=$1`, [b.draft, A, b.incoming]);
      expect(await ok(b)).toBe(false);
      expect(await admin<boolean>("SELECT public.estim_draft_origin_ok(d, t.interpretation, $2) v FROM drafts d JOIN threads t ON t.id=d.thread_id WHERE d.id=$1", [a.draft, b.incoming])).toBe(false);
      expect(await legacySend(b)).toBeNull();
      expect(await legacySend(a)).toMatch(SENT);
    });

    it("a signed-in user or a visitor can neither read nor write the records, nor call the functions", async () => {
      const s = await aiDraft({ channel: "wa" });
      for (const role of ["authenticated", "anon"] as const) {
        for (const table of ["draft_ai_origin", "thread_ai_interpretation", "ai_job_origin"]) {
          expect(await fails(() => as(role, OWNER, `SELECT 1 v FROM public.${table}`))).toMatch(/permission denied/);
          expect(await fails(() => as(role, OWNER, `DELETE FROM public.${table}`))).toMatch(/permission denied/);
        }
        expect(await fails(() => as(role, OWNER, "UPDATE public.draft_ai_origin SET sealed_at=now(), carried=false"))).toMatch(/permission denied/);
        expect(await fails(() => as(role, OWNER, "SELECT public._estim_draft_origin_seal($1,$2,$3) v", [s.job, s.draft, REPLY]))).toMatch(/permission denied/);
        expect(await fails(() => as(role, OWNER, "SELECT public.estim_draft_origin_ok(NULL::public.drafts, '{}'::jsonb, $1) v", [s.incoming]))).toMatch(/permission denied/);
        expect(await fails(() => as(role, OWNER, "SELECT public.estim_draft_origin_digest('a','wa','[]','[]','[]',false) v"))).toMatch(/permission denied/);
        expect(await fails(() => as(role, OWNER, "SELECT public.estim_record_reply_safety($1,$2,NULL,1) v", [s.job, REPLY]))).toMatch(/permission denied/);
      }
      // The service role reads the records but cannot write them or confirm a draft outside a job's report.
      expect(await server<string>("SELECT count(*)::text v FROM public.draft_ai_origin WHERE draft_id=$1", [s.draft])).toBe("1");
      expect(await fails(() => server("UPDATE public.draft_ai_origin SET sealed_at=now()"))).toMatch(/permission denied/);
      expect(await fails(() => server("INSERT INTO public.thread_ai_interpretation VALUES ($1,$2,'x')", [s.thread, A]))).toMatch(/permission denied/);
      expect(await fails(() => server("SELECT public._estim_draft_origin_seal($1,$2,$3) v", [s.job, s.draft, REPLY]))).toMatch(/permission denied/);
      for (const table of ["draft_ai_origin", "thread_ai_interpretation", "ai_job_origin"]) {
        expect(await admin<boolean>(`SELECT relrowsecurity v FROM pg_class WHERE oid='public.${table}'::regclass`)).toBe(true);
        expect(await admin<string>("SELECT count(*)::text v FROM pg_policies WHERE tablename=$1", [table])).toBe("0");
      }
    });

    it("a finished or unknown job confirms nothing, and the wrong text removes a confirmation", async () => {
      const s = await aiDraft({ channel: "wa" });
      expect(await sealed(s)).toBe(true);
      await confirm(s, { text: REPLY + " " });
      expect(await sealed(s)).toBe(false);
      await confirm(s);
      expect(await sealed(s)).toBe(true);
      const done = await startJob(await received({ channel: "wa" }));
      await interpret(done, "hög");
      await write(done);
      await server("UPDATE ai_jobs SET state='done' WHERE id=$1", [done.job]);
      await confirm(done);
      expect(await sealed(done)).toBe(false);
    });

    it("deleting a draft, conversation or job removes its record", async () => {
      const s = await aiDraft({ channel: "wa" });
      await admin("DELETE FROM drafts WHERE id=$1", [s.draft]);
      expect(await admin<string>("SELECT count(*)::text v FROM draft_ai_origin WHERE draft_id=$1", [s.draft])).toBe("0");
      await admin("DELETE FROM ai_jobs WHERE id=$1", [s.job]);
      expect(await admin<string>("SELECT count(*)::text v FROM ai_job_origin WHERE job_id=$1", [s.job])).toBe("0");
      await admin("DELETE FROM threads WHERE id=$1", [s.thread]);
      expect(await admin<string>("SELECT count(*)::text v FROM thread_ai_interpretation WHERE thread_id=$1", [s.thread])).toBe("0");
    });

    it("the rollback restores the reply-safety functions exactly and can run twice", async () => {
      const s = await aiDraft({ channel: "wa", warnings: FLAG, review: true });
      await db.exec(undo);
      await db.exec(undo);
      expect(await checksums()).toEqual(Object.fromEntries(expected));
      for (const table of ["draft_ai_origin", "thread_ai_interpretation", "ai_job_origin"])
        expect(await admin<string | null>(`SELECT to_regclass('public.${table}')::text v`)).toBeNull();
      expect(await admin<string>("SELECT count(*)::text v FROM pg_proc WHERE proname LIKE '%draft_origin%' OR proname LIKE '%interpretation_track' OR proname LIKE '%job_origin%'")).toBe("0");
      expect(await admin<string>("SELECT count(*)::text v FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN ('public.drafts'::regclass,'public.threads'::regclass,'public.ai_jobs'::regclass)")).toBe("0");
      // Drafts, conversations and reply safety are untouched; the gates trust the draft's own fields again.
      expect(await admin<boolean>("SELECT needs_review v FROM drafts WHERE id=$1", [s.draft])).toBe(true);
      expect(await legacySend(s)).toBeNull();
      await member(EMPLOYEE, "UPDATE drafts SET needs_review=false WHERE id=$1", [s.draft]);
      expect(await legacySend(s)).toMatch(SENT);
      // And it can be applied again afterwards.
      await db.exec(sql);
      const again = await aiDraft({ channel: "wa" });
      expect(await legacySend(again)).toMatch(SENT);
    });
  });
});
