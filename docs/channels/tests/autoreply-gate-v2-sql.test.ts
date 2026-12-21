// Real PostgreSQL (PGlite) checks of docs/channels/autoreply-gate-v2.sql (IP-A1) on a minimal copy of the affected
// schema with production's auto-reply functions, applied in production's order: channel-autoreply.sql,
// channel-autoreply-runtime.sql, channel-autoreply-timing.sql, autoreply-price-guard.sql, autoreply-reply-safety.sql,
// autoreply-price-kinds.sql, and estim_finish_send from its migration. Every write is made as the role production
// uses: service_role for webhooks, AI jobs and the worker, authenticated for a signed-in member. Synthetic data only.
// WhatsApp is proven unchanged by running the same WhatsApp conversations on a database without the file and on one
// with it, and comparing every result.
// Kept outside default discovery until the SQL is applied (bun run test:channel-proposals).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const file = (path: string) => readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n");
function functionBlock(text: string, name: string): string {
  const all = text.split("\n");
  const from = all.findIndex((l) => l.startsWith(`CREATE OR REPLACE FUNCTION public.${name}(`));
  const to = all.findIndex(
    (l, i) => i > from && l.includes(`GRANT EXECUTE ON FUNCTION public.${name}(`),
  );
  if (from < 0 || to < from) throw new Error(`${name} not found`);
  return all.slice(from, to + 1).join("\n");
}

const base = file("docs/channels/channel-autoreply.sql");
const runtime = file("docs/channels/channel-autoreply-runtime.sql");
const timing = file("docs/channels/channel-autoreply-timing.sql");
const guard = file("docs/channels/autoreply-price-guard.sql");
const safety = file("docs/channels/autoreply-reply-safety.sql");
const kinds = file("docs/channels/autoreply-price-kinds.sql");
const finishSend = functionBlock(
  file("supabase/migrations/20261119141007_3f1d7f2b-4698-4be4-bfec-66073012d624.sql"),
  "estim_finish_send",
);
const sql = file("docs/channels/autoreply-gate-v2.sql");
const undo = file("docs/channels/autoreply-gate-v2-rollback.sql");
/** The checksums the file header asks the person who applies it to compare. */
const expected = new Map(
  [...sql.matchAll(/^-- {3}(\S+)\s+([0-9a-f]{32})$/gm)].map((m) => [m[1]!, m[2]!]),
);
/** The enforced guard's list: function, today's body checksum, this file's body checksum. */
const guarded = (text: string) =>
  new Map(
    [
      ...text.matchAll(
        /^ {4}\('public\.([a-z_]+)\([^']*\)', '([0-9a-f]{32})', '([0-9a-f]{32})'\),?$/gm,
      ),
    ].map((m) => [m[1]!, { today: m[2]!, gate: m[3]! }]),
  );
const REPLACED = [
  "estim_record_reply_safety",
  "_estim_channel_autoreply_build_snapshot",
  "estim_channel_autoreply_prepare_send",
  "estim_channel_autoreply_enqueue",
  "estim_channel_autoreply_due",
  "estim_channel_autoreply_claim",
  "estim_channel_autoreply_hold",
  "estim_channel_autoreply_finish",
  "estim_channel_autoreply_record_delivery",
  "estim_channel_autoreply_verify_email_send",
  "estim_channel_autoreply_abort_send",
  "estim_channel_autoreply_require_approval",
  "estim_finish_send",
] as const;
/** Where today's text of each replaced function lives. */
const TODAY: Record<(typeof REPLACED)[number], string> = {
  estim_record_reply_safety: safety,
  _estim_channel_autoreply_build_snapshot: kinds,
  estim_channel_autoreply_prepare_send: kinds,
  estim_channel_autoreply_enqueue: runtime,
  estim_channel_autoreply_due: runtime,
  estim_channel_autoreply_claim: runtime,
  estim_channel_autoreply_hold: runtime,
  estim_channel_autoreply_finish: runtime,
  estim_channel_autoreply_record_delivery: runtime,
  estim_channel_autoreply_verify_email_send: runtime,
  estim_channel_autoreply_abort_send: runtime,
  estim_channel_autoreply_require_approval: runtime,
  estim_finish_send: finishSend,
};
const G = "Gate v2 (docs/channels/autoreply-gate-v2.sql)";
const DECL = `  -- ${G}.\n  v_gate text;\n`;
/** The whole change to each function, as [new text, today's text]; each new text must occur exactly once. */
const EDITS: Record<(typeof REPLACED)[number], [string, string][]> = {
  estim_record_reply_safety: [
    [
      `  -- ${G}: mark this draft as the one the customer's AI job wrote.\n  PERFORM public._estim_draft_origin_seal(j.id, d.id, p_text);\n`,
      "",
    ],
  ],
  _estim_channel_autoreply_build_snapshot: [
    [DECL, ""],
    [
      `  -- ${G}: e-mail only. The whole conversation counts, a reply still being
  -- sent is waited for instead of counting as an answer, and the e-mail gate decides as prepare_send does.
  IF v_channel = 'email' THEN
    SELECT * INTO latest_in FROM public.messages
      WHERE id = public.estim_autoreply_latest_customer(p_company_id, p_thread_id);
    v_replied := public.estim_autoreply_replied_since(p_company_id, p_thread_id, p_trigger_message_id);
    v_gate := public.estim_autoreply_email_gate(t, d, trig_in);
    v_draft_safe := v_draft_safe AND v_gate IS NULL;
    PERFORM public._estim_autoreply_hold_at_source(p_job_id, p_company_id, p_thread_id, p_trigger_message_id, v_gate);
  END IF;

`,
      "",
    ],
    [
      `  -- ${G}: why an e-mail draft is not safe, for the worker and the inbox.
  ) || CASE WHEN v_channel = 'email' THEN jsonb_build_object('gateReason', v_gate) ELSE '{}'::jsonb END;`,
      "  );",
    ],
  ],
  estim_channel_autoreply_prepare_send: [
    [
      `    -- ${G}: each early end of an e-mail job keeps its reason (nothing is recorded for WhatsApp).
    PERFORM public._estim_autoreply_outcome(j.id, 'cancelled', 'trigger');
`,
      "",
    ],
    [
      `    PERFORM public._estim_autoreply_outcome(j.id, 'cancelled', 'company_inactive'); -- ${G}\n`,
      "",
    ],
    [`    PERFORM public._estim_autoreply_outcome(j.id, 'cancelled', 'trigger'); -- ${G}\n`, ""],
    [
      `    PERFORM public._estim_autoreply_outcome(j.id, 'cancelled', 'newer_message'); -- ${G}\n`,
      "",
    ],
    [
      `    PERFORM public._estim_autoreply_outcome(j.id, 'cancelled', 'answered_or_sending'); -- ${G}\n`,
      "",
    ],
    [DECL, ""],
    [
      `        OR (in_reply_to = incoming.provider_message_id AND ("from" = 'ai' OR delivery_status = 'sent')
            -- ${G}: an e-mail reply released before dispatch answered nobody.
            AND NOT (t.channel = 'email' AND public._estim_autoreply_released(delivery_status, delivery_error)))`,
      `        OR (in_reply_to = incoming.provider_message_id AND ("from" = 'ai' OR delivery_status = 'sent'))`,
    ],
    [
      `  -- ${G}: e-mail only, so WhatsApp is decided exactly as before.
  IF t.channel = 'email' THEN
    v_gate := public._estim_autoreply_email_prepare(j, t, incoming);
    IF v_gate IS NOT NULL THEN
      RETURN jsonb_build_object('action', v_gate);
    END IF;
  END IF;

`,
      "",
    ],
    [
      `  -- ${G}: remember the job and the reply kind of this e-mail reply.
  IF t.channel = 'email' THEN
    PERFORM public._estim_autoreply_email_reserved(j, v_mid, d);
  END IF;

`,
      "",
    ],
  ],
  estim_channel_autoreply_enqueue: [
    [`  -- ${G}.\n  v_email boolean;\n`, ""],
    [
      `  -- ${G}: e-mail counts the whole conversation, and a reply still being sent
  -- does not stop the queueing (the worker waits for it).
  v_email := public._estim_autoreply_is_email(j.company_id, j.thread_id);
  IF v_email AND (public.estim_autoreply_latest_customer(j.company_id, j.thread_id) IS DISTINCT FROM p_trigger_message_id
                  OR public.estim_autoreply_replied_since(j.company_id, j.thread_id, p_trigger_message_id)) THEN
    RETURN false;
  END IF;

`,
      "",
    ],
    [
      "((delivery_status = 'sending' AND NOT v_email) OR (delivery_status = 'sent' AND created_at >= trig_at))",
      "(delivery_status = 'sending' OR (delivery_status = 'sent' AND created_at >= trig_at))",
    ],
    [
      `  -- ${G}: an e-mail job's end is recorded.
  IF v_email THEN
    PERFORM public._estim_autoreply_outcome(x.id, 'cancelled', 'superseded') FROM public.channel_autoreply_jobs x
      WHERE x.thread_id = j.thread_id AND x.company_id = j.company_id
        AND x.trigger_message_id <> p_trigger_message_id AND x.status = 'pending';
  END IF;
`,
      "",
    ],
    [
      `  -- ${G}: an e-mail job expires 12 hours after it is due.
  VALUES (j.company_id, j.thread_id, p_trigger_message_id, p_due_at,
          CASE WHEN v_email THEN COALESCE(p_expires_at, p_due_at + interval '12 hours') ELSE p_expires_at END, 'pending')`,
      "  VALUES (j.company_id, j.thread_id, p_trigger_message_id, p_due_at, p_expires_at, 'pending')",
    ],
  ],
  estim_channel_autoreply_due: [
    [
      `  -- ${G}: e-mail jobs that expired or ran out of attempts end first.\n  SELECT public._estim_channel_autoreply_sweep_email();\n`,
      "",
    ],
    [
      `      -- ${G}: an e-mail job waits while another reply is being sent.
      AND NOT (j.status = 'pending' AND public._estim_autoreply_email_waits(j.company_id, j.thread_id))\n`,
      "",
    ],
  ],
  estim_channel_autoreply_claim: [
    [
      `    -- ${G}: an e-mail job waits while another reply is being sent.
    IF public._estim_autoreply_email_waits(j.company_id, j.thread_id) THEN RETURN NULL; END IF;\n`,
      "",
    ],
  ],
  estim_channel_autoreply_hold: [
    [
      `    SET status = 'pending', due_at = p_due_at,
        -- ${G}: an e-mail job held for quiet hours keeps 12 hours from its new time.
        expires_at = CASE WHEN expires_at IS NOT NULL AND public._estim_autoreply_is_email(company_id, thread_id)
                          THEN GREATEST(expires_at, p_due_at + interval '12 hours') ELSE expires_at END\n`,
      "    SET status = 'pending', due_at = p_due_at\n",
    ],
  ],
  estim_channel_autoreply_finish: [
    [
      `  -- ${G}: e-mail only. A reserved, never dispatched reply is marked not sent,
  -- as estim_channel_autoreply_abort_send does, and the end is recorded.
  PERFORM public._estim_autoreply_email_finish(p_job_id, p_lease, p_status, p_reason);

`,
      "",
    ],
  ],
  estim_channel_autoreply_record_delivery: [
    [
      `  -- ${G}: e-mail only, the end is recorded.\n  PERFORM public._estim_autoreply_email_delivered(p_job_id, p_delivered, p_error);\n\n`,
      "",
    ],
  ],
  estim_channel_autoreply_verify_email_send: [
    [
      `    -- ${G}: the conversation's customer is the address that wrote.
    JOIN public.threads t ON t.id = j.thread_id AND t.company_id = j.company_id
    JOIN public.customers c ON c.id = t.customer_id AND c.company_id = t.company_id\n`,
      "",
    ],
    [
      `
      -- ${G}: recipient binding and intake.
      AND p.from_address IS NOT NULL AND p.from_address = lower(btrim(c.email))
      AND p.intake IN ('forfragan', 'header_join')`,
      "",
    ],
  ],
  estim_channel_autoreply_abort_send: [
    [
      `  -- ${G}: an e-mail job's end is recorded (the worker aborts only when auto-reply was switched off mid-run).\n  PERFORM public._estim_autoreply_outcome(p_job_id, 'cancelled', 'switched_off');\n\n`,
      "",
    ],
  ],
  estim_channel_autoreply_require_approval: [
    [
      `  -- ${G}: an e-mail job's end is recorded.
  PERFORM public._estim_autoreply_outcome(x.id, 'draft', COALESCE(p_reason, 'required')) FROM public.channel_autoreply_jobs x
    WHERE x.thread_id = j.thread_id AND x.trigger_message_id = p_trigger_message_id AND x.status = 'pending';

`,
      "",
    ],
  ],
  estim_finish_send: [
    [
      `-- ${G}: an automatic e-mail reply leaves the conversation unread, and an acknowledgement keeps its status.
UPDATE public.threads SET status=CASE WHEN m."from"='ai' AND m.channel='email' AND public.estim_autoreply_keeps_status(m.id) THEN status ELSE 'skickad' END,read=(m."from"<>'ai' OR m.channel IS DISTINCT FROM 'email'),last_message_at=now()`,
      "UPDATE public.threads SET status='skickad',read=true,last_message_at=now()",
    ],
  ],
};

// The minimal schema the auto-reply files need, with production's roles and row rules for drafts and threads.
const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('t.uid', true),'')::uuid $$;
CREATE FUNCTION public.estim_touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;
CREATE TABLE public.companies(id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true, whatsapp_auto_reply boolean NOT NULL DEFAULT false, settings jsonb DEFAULT '[]');
CREATE TABLE public.company_members(user_id uuid, company_id uuid, role text);
CREATE FUNCTION public.my_company() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT company_id FROM public.company_members WHERE user_id=auth.uid() $$;
CREATE TABLE public.customers(id uuid PRIMARY KEY, company_id uuid NOT NULL, name text NOT NULL DEFAULT 'Kund', email text);
CREATE TABLE public.threads(id uuid PRIMARY KEY, company_id uuid NOT NULL, customer_id uuid, channel text NOT NULL, facts jsonb NOT NULL DEFAULT '[]', status text NOT NULL DEFAULT 'svar', read boolean NOT NULL DEFAULT false, autopilot boolean NOT NULL DEFAULT false, last_message_at timestamptz NOT NULL DEFAULT now(), interpretation jsonb, whatsapp_auto_override boolean, last_customer_wa_at timestamptz, pending_sender jsonb, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, thread_id uuid, "from" text, channel text, text text, attachments jsonb DEFAULT '[]', document_ids jsonb DEFAULT '[]', approved_by uuid, in_reply_to text, provider_message_id text, delivery_status text, delivery_error text, created_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE public.ai_jobs(id uuid PRIMARY KEY, company_id uuid, thread_id uuid, incoming_message_id uuid, state text);
CREATE TABLE public.drafts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, thread_id uuid UNIQUE, channel text, text text, attachments jsonb NOT NULL DEFAULT '[]', document_ids jsonb NOT NULL DEFAULT '[]', edited boolean NOT NULL DEFAULT false, needs_review boolean NOT NULL DEFAULT false, warnings jsonb DEFAULT '[]');
CREATE TABLE public.audit_log(id uuid DEFAULT gen_random_uuid(), company_id uuid, user_id uuid, event text, "after" jsonb);
CREATE TABLE public.quotes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, thread_id uuid NOT NULL, nr text NOT NULL, version integer NOT NULL DEFAULT 1, prisform text NOT NULL DEFAULT 'fast');
CREATE TABLE public.sent_quotes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, thread_id uuid NOT NULL, prisform text NOT NULL, decision text NOT NULL DEFAULT 'pending', superseded_at timestamptz, snapshot jsonb NOT NULL);
CREATE TABLE public.company_documents(id uuid, company_id uuid, name text, doc_type text, description text, file_path text, file_name text);
CREATE TABLE public.company_document_deliveries(id uuid DEFAULT gen_random_uuid(), company_id uuid, thread_id uuid, message_id uuid, document_id uuid, name text, file_path text, file_name text, source_message_id uuid, state text NOT NULL DEFAULT 'reserved', provider_message_id text, created_at timestamptz DEFAULT now());
CREATE FUNCTION public.estim_document_requested(text, text, text, boolean) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE TABLE public.case_conversations(thread_id uuid PRIMARY KEY, company_id uuid NOT NULL, conversation_id uuid NOT NULL);
CREATE TABLE public.case_message_links(message_id uuid NOT NULL, thread_id uuid NOT NULL, company_id uuid NOT NULL, evidence text[] NOT NULL DEFAULT '{}', linked_by text NOT NULL, PRIMARY KEY (message_id, thread_id));
CREATE TABLE public.case_choices(thread_id uuid PRIMARY KEY, company_id uuid NOT NULL, parent_thread_id uuid NOT NULL, state text NOT NULL DEFAULT 'vantar');
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT SELECT ON public.company_members, public.case_conversations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.drafts, public.threads TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.messages TO authenticated;
GRANT SELECT, INSERT ON public.audit_log TO authenticated;
ALTER TABLE public.drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY drafts_company ON public.drafts USING (company_id = public.my_company()) WITH CHECK (company_id = public.my_company());
CREATE POLICY threads_company ON public.threads USING (company_id = public.my_company()) WITH CHECK (company_id = public.my_company());
CREATE POLICY messages_company ON public.messages USING (company_id = public.my_company()) WITH CHECK (company_id = public.my_company());
`;

const A = "11111111-1111-4111-8111-111111111111";
const B = "99999999-9999-4999-8999-999999999999";
const OWNER = "22222222-2222-4222-8222-222222222222";
const EMPLOYEE = "33333333-3333-4333-8333-333333333333";
const OUTSIDER = "44444444-4444-4444-8444-444444444444";
const ANNA = "anna@example.se";
const REPLY = "Hej Anna! Vi kan komma på torsdag. Passar det?";
const ACK = "Tack för ditt mejl! Jag går igenom underlaget och återkommer.";
/** A company signature as write-reply ends every e-mail with (_shared/prompts.ts). */
const SIGNATURE =
  "Vänliga hälsningar\nPer Persson\nPerssons El AB\nOrg.nr 556677-8899\nTel 0701-234567 · 08-123 456 78\nBankgiro 5050-1055\nÖppet vardagar 0800-1600\nStorgatan 1, 123 45 Stockholm";
const HIGH = {
  confidence: "hög",
  auto_send_allowed: true,
  items: [],
  warnings: [],
  unclear: [],
  facts: [],
  customer_questions: [],
};

/** Production's functions as they are today. */
async function today(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(SCHEMA);
  for (const step of [base, runtime, timing, guard, safety, kinds, finishSend]) await db.exec(step);
  // GRANT ALL above ran before the module's own tables existed; the files grant those themselves.
  await db.exec(`INSERT INTO companies VALUES ('${A}', true, true, '[]'), ('${B}', true, true, '[]');
    INSERT INTO company_members VALUES ('${OWNER}','${A}','ägare'), ('${EMPLOYEE}','${A}','användare'), ('${OUTSIDER}','${B}','ägare');`);
  return db;
}
async function withGate(): Promise<PGlite> {
  const db = await today();
  await db.exec(sql);
  return db;
}

type Role = "service_role" | "authenticated" | "anon";
function on(db: PGlite) {
  let seq = 0;
  const id = (prefix: string) => `${prefix}-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
  async function as<T>(
    role: Role,
    uid: string | null,
    query: string,
    params: unknown[] = [],
  ): Promise<T | undefined> {
    await db.exec(`SET t.uid='${uid ?? ""}'; SET ROLE ${role};`);
    try {
      return (await db.query<{ v: T }>(query, params)).rows[0]?.v;
    } finally {
      await db.exec("RESET ROLE; RESET t.uid;");
    }
  }
  const server = <T>(q: string, p: unknown[] = []) => as<T>("service_role", null, q, p);
  const member = <T>(uid: string, q: string, p: unknown[] = []) =>
    as<T>("authenticated", uid, q, p);
  const admin = async <T>(q: string, p: unknown[] = []) =>
    (await db.query<{ v: T }>(q, p)).rows[0]?.v;
  return { db, id, as, server, member, admin };
}
type Ctx = ReturnType<typeof on>;
type Case = {
  company: string;
  channel: "wa" | "email";
  customer: string;
  thread: string;
  incoming: string;
  job: string;
  draft: string;
};
type Draft = {
  text?: string;
  warnings?: string[];
  review?: boolean;
  attachments?: string[];
  kind?: string | null;
  interpretation?: Record<string, unknown>;
  /** threads.facts as interpret-request saves them: [kind, text] pairs, code warnings included. */
  facts?: string[][];
};
type Proof = {
  from?: string | null;
  intake?: string;
  status?: string;
  v1?: boolean;
  auto?: boolean;
} | null;

/** A customer message stored by the webhook (service role), its draft row, its AI job and, for e-mail, its proof. */
async function received(
  c: Ctx,
  o: {
    channel: Case["channel"];
    company?: string;
    thread?: string;
    email?: string;
    proof?: Proof;
    text?: string;
  },
): Promise<Case> {
  const company = o.company ?? A,
    customer = c.id("30000000");
  const thread = o.thread ?? c.id("40000000"),
    incoming = c.id("50000000");
  if (!o.thread) {
    await c.server("INSERT INTO customers(id,company_id,email) VALUES ($1,$2,$3)", [
      customer,
      company,
      o.email ?? (o.channel === "email" ? "Anna@Example.se" : null),
    ]);
    await c.server(
      `INSERT INTO threads(id,company_id,customer_id,channel,last_customer_wa_at) VALUES ($1,$2,$3,$4,CASE WHEN $4='wa' THEN now() END)`,
      [thread, company, customer, o.channel],
    );
    await c.server(
      "INSERT INTO drafts(company_id,thread_id,channel,text,needs_review) VALUES ($1,$2,$3,'',true)",
      [company, thread, o.channel],
    );
  } else {
    await c.server("UPDATE drafts SET text='', needs_review=true WHERE thread_id=$1", [thread]);
  }
  await c.server(
    `INSERT INTO messages(id,company_id,thread_id,"from",channel,text,provider_message_id,delivery_status) VALUES ($1,$2,$3,'kund',$4,$5,$6,'sent')`,
    [
      incoming,
      company,
      thread,
      o.channel,
      o.text ?? "Vi vill byta elcentralen",
      `provider.${incoming}`,
    ],
  );
  if (o.channel === "email" && o.proof !== null) {
    const p = o.proof ?? {};
    if (p.v1)
      await c.server("SELECT public.estim_record_email_sender_proof($1,$2,true,$3)", [
        company,
        incoming,
        p.status ?? "verified",
      ]);
    else
      await c.server("SELECT public.estim_record_email_sender_proof_v2($1,$2,true,$3,$4,$5,$6)", [
        company,
        incoming,
        p.status ?? "verified",
        p.from === undefined ? ANNA : p.from,
        p.intake ?? "forfragan",
        p.auto ?? false,
      ]);
  }
  const job = c.id("60000000");
  await c.server("INSERT INTO ai_jobs VALUES ($1,$2,$3,$4,'running')", [
    job,
    company,
    thread,
    incoming,
  ]);
  const draft = (await c.admin<string>("SELECT id v FROM drafts WHERE thread_id=$1", [thread]))!;
  return { company, channel: o.channel, customer, thread, incoming, job, draft };
}
/** interpret-request and write-reply in job mode (service role), then the reply-safety record. */
async function aiWrites(c: Ctx, s: Case, o: Draft = {}) {
  await c.server("UPDATE threads SET interpretation=$2::jsonb, facts=$3::jsonb WHERE id=$1", [
    s.thread,
    JSON.stringify(o.interpretation ?? HIGH),
    JSON.stringify(o.facts ?? []),
  ]);
  await c.server(
    "UPDATE drafts SET text=$2, channel=$3, edited=false, warnings=$4::jsonb, needs_review=$5, attachments=$6::jsonb WHERE id=$1",
    [
      s.draft,
      o.text ?? REPLY,
      s.channel,
      JSON.stringify(o.warnings ?? []),
      o.review ?? false,
      JSON.stringify(o.attachments ?? []),
    ],
  );
  await c.server("SELECT public.estim_record_reply_safety($1,$2,$3,1)", [
    s.job,
    o.text ?? REPLY,
    o.kind ?? null,
  ]);
}
async function scenario(c: Ctx, o: Parameters<typeof received>[1] & Draft): Promise<Case> {
  const s = await received(c, o);
  await aiWrites(c, s, o);
  return s;
}
const snapshot = (c: Ctx, s: Case) =>
  c.server<Record<string, unknown>>(
    "SELECT public._estim_channel_autoreply_build_snapshot($1,$2,$3,$4) v",
    [s.job, s.company, s.thread, s.incoming],
  );
/** A job the worker has claimed (status sending with a lease), then prepare_send. */
async function reserve(
  c: Ctx,
  s: Case,
): Promise<{ action: string; job: string; lease: string; result: Record<string, unknown> }> {
  const lease = c.id("70000000");
  // A job an earlier step queued for this message is taken over, as the worker's claim does.
  const job = (await c.server<string>(
    `INSERT INTO channel_autoreply_jobs(id,company_id,thread_id,trigger_message_id,due_at,status,attempts)
    VALUES ($1,$2,$3,$4,now(),'sending',1) ON CONFLICT (thread_id,trigger_message_id) DO UPDATE SET status='sending', attempts=1, last_error=NULL
    RETURNING id::text v`,
    [c.id("80000000"), s.company, s.thread, s.incoming],
  ))!;
  await c.admin("DELETE FROM channel_autoreply_leases WHERE job_id=$1", [job]);
  if (await c.admin<string>("SELECT to_regclass('public.channel_autoreply_outcomes')::text v"))
    await c.admin("DELETE FROM channel_autoreply_outcomes WHERE job_id=$1", [job]);
  await c.server(
    "INSERT INTO channel_autoreply_leases(job_id,lease_token,lease_expires_at) VALUES ($1,$2,now()+interval '1 hour')",
    [job, lease],
  );
  const result = (await c.server<Record<string, unknown>>(
    "SELECT public.estim_channel_autoreply_prepare_send($1,$2,$3) v",
    [job, lease, s.incoming],
  ))!;
  return { action: String(result["action"]), job, lease, result };
}
const outcome = (c: Ctx, job: string) =>
  c.admin<string>(
    "SELECT outcome || ':' || reason v FROM channel_autoreply_outcomes WHERE job_id=$1",
    [job],
  );
const pending = async (c: Ctx, s: Case) => {
  return (await c.server<string>(
    `INSERT INTO channel_autoreply_jobs(id,company_id,thread_id,trigger_message_id,due_at,status)
    VALUES ($1,$2,$3,$4,now()+interval '1 hour','pending') ON CONFLICT (thread_id,trigger_message_id) DO UPDATE SET status='pending', last_error=NULL
    RETURNING id::text v`,
    [c.id("81000000"), s.company, s.thread, s.incoming],
  ))!;
};
const notice = (c: Ctx, job: string) =>
  c.admin<boolean>(
    "SELECT needs_notice AND noticed_at IS NULL v FROM channel_autoreply_outcomes WHERE job_id=$1",
    [job],
  );
const jobStatus = (c: Ctx, job: string) =>
  c.admin<string>(
    "SELECT status || ':' || COALESCE(last_error,'') v FROM channel_autoreply_jobs WHERE id=$1",
    [job],
  );

let gate: Ctx;
beforeAll(async () => {
  gate = on(await withGate());
}, 120_000);

describe("autoreply gate v2: the proposal itself", () => {
  it("starts from the functions production has, and changes each only by the edits marked Gate v2", async () => {
    const now = on(await today());
    expect([...expected.keys()].sort()).toEqual([...REPLACED].sort());
    for (const name of REPLACED) {
      expect(
        await now.admin<string>(
          `SELECT md5(replace(prosrc, chr(13), '')) v FROM pg_proc WHERE proname=$1`,
          [name],
        ),
        name,
      ).toBe(expected.get(name));
      let back = functionBlock(sql, name);
      for (const [from, to] of EDITS[name]) {
        expect(back.split(from).length - 1, `${name}: ${from.slice(0, 60)}`).toBe(1);
        back = back.replace(from, () => to);
      }
      expect(back, name).toBe(functionBlock(TODAY[name], name));
    }
    // Every line that mentions the gate is one of the listed edits.
    const marked = REPLACED.reduce(
      (n, name) => n + (functionBlock(sql, name).match(/Gate v2/g) ?? []).length,
      0,
    );
    const listed = REPLACED.reduce(
      (n, name) =>
        n + EDITS[name].reduce((m, [from]) => m + (from.match(/Gate v2/g) ?? []).length, 0),
      0,
    );
    expect(marked).toBe(listed);
  }, 60_000);

  it("enforces its guard: today's or this file's body, nothing else, and the rollback guards the same way", async () => {
    const list = guarded(sql);
    expect([...list.keys()].sort()).toEqual([...REPLACED].sort());
    expect(guarded(undo)).toEqual(list);
    for (const name of REPLACED) {
      expect(list.get(name)!.today, name).toBe(expected.get(name));
      expect(
        await gate.admin<string>(
          `SELECT md5(replace(prosrc, chr(13), '')) v FROM pg_proc WHERE proname=$1`,
          [name],
        ),
        name,
      ).toBe(list.get(name)!.gate);
    }
    const drift = (db: PGlite) =>
      db.exec(
        functionBlock(runtime, "estim_channel_autoreply_claim").replace(
          "BEGIN\n",
          "BEGIN\n  -- changed outside the repository\n",
        ),
      );
    const fails = async (run: () => Promise<unknown>) => {
      try {
        await run();
        return "ok";
      } catch (e) {
        return (e as Error).message;
      }
    };
    const before = await today();
    await drift(before);
    expect(await fails(() => before.exec(sql))).toMatch(
      /estim_channel_autoreply_claim\(uuid\) differs from the expected version/,
    );
    await before.exec("ROLLBACK");
    expect(
      await before
        .query("SELECT to_regclass('public.channel_autoreply_outcomes') v")
        .then((r) => (r.rows[0] as { v: unknown }).v),
    ).toBeNull();
    const after = await withGate();
    await drift(after);
    expect(await fails(() => after.exec(undo))).toMatch(
      /estim_channel_autoreply_claim\(uuid\) differs from docs/,
    );
    await after.exec("ROLLBACK");
    expect(
      await after
        .query("SELECT to_regclass('public.channel_autoreply_outcomes')::text v")
        .then((r) => (r.rows[0] as { v: unknown }).v),
    ).toBe("channel_autoreply_outcomes");
    const twice = await withGate();
    await twice.exec(undo);
    await twice.exec(undo);
  }, 120_000);

  it("leaves the older WhatsApp auto-send, the shared price rule and manual sending untouched", async () => {
    const now = on(await today());
    for (const name of [
      "estim_prepare_auto_send",
      "estim_autoreply_block_reason",
      "estim_autoreply_price_allowed",
      "estim_reply_safety_kind",
      "estim_channel_autoreply_begin_dispatch",
      "estim_record_email_sender_proof",
    ]) {
      const q = `SELECT string_agg(md5(prosrc), ',' ORDER BY oid) v FROM pg_proc WHERE proname=$1`;
      expect(await gate.admin<string>(q, [name]), name).toBe(await now.admin<string>(q, [name]));
    }
  }, 60_000);

  it("can be applied twice, and the rollback restores every function and removes what it added", async () => {
    const c = on(await withGate());
    await c.db.exec(sql);
    await c.db.exec(undo);
    for (const name of REPLACED) {
      expect(
        await c.admin<string>(
          `SELECT md5(replace(prosrc, chr(13), '')) v FROM pg_proc WHERE proname=$1`,
          [name],
        ),
        name,
      ).toBe(expected.get(name));
    }
    expect(
      await c.admin<string>(
        `SELECT string_agg(proname, ',') v FROM pg_proc WHERE proname ~ '(autoreply_(gate|cancel|outcome|conversation|keeps|has_amount|latest|replied)|draft_origin|person_started|sender_proof_v2|sweep_email)'`,
      ),
    ).toBeNull();
    expect(
      await c.admin<string>(
        `SELECT count(*)::text v FROM pg_class WHERE relname IN ('channel_autoreply_outcomes','channel_autoreply_messages','ai_job_person_started','draft_notices','draft_ai_origin','ai_job_origin','thread_ai_interpretation')`,
      ),
    ).toBe("0");
    expect(
      await c.admin<string>(
        `SELECT count(*)::text v FROM information_schema.columns WHERE table_name='channel_autoreply_sender_proof' AND column_name IN ('from_address','intake','auto_submitted')`,
      ),
    ).toBe("0");
    expect(
      await c.admin<string>(
        `SELECT count(*)::text v FROM pg_trigger WHERE tgname ~ '(autoreply_(person_)?cancel|origin|interpretation)'`,
      ),
    ).toBe("0");
    expect(
      await c.admin<string>(`SELECT count(*)::text v FROM pg_trigger WHERE tgname ~ '_touch$'`),
    ).toBe("4"); // the module's own stay
    await c.db.exec(sql); // and back again
  }, 60_000);

  it("keeps the new records server-only: members read only their own outcomes and call only the cancel", async () => {
    const s = await scenario(gate, { channel: "email" });
    const r = await reserve(gate, s);
    expect(r.action).toBe("reserved");
    await gate.server(
      "SELECT public.estim_channel_autoreply_finish($1,$2,'cancelled','approval:required')",
      [r.job, r.lease],
    );
    const fails = async (run: () => Promise<unknown>) => {
      try {
        await run();
        return "ok";
      } catch (e) {
        return (e as Error).message;
      }
    };
    for (const q of [
      "SELECT count(*) FROM draft_ai_origin",
      "SELECT count(*) FROM channel_autoreply_messages",
      "SELECT count(*) FROM ai_job_person_started",
      "INSERT INTO channel_autoreply_outcomes(job_id,company_id,thread_id,trigger_message_id,outcome,reason) VALUES (gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'sent','x')",
      `SELECT public.estim_autoreply_email_gate(t,d,m) FROM threads t, drafts d, messages m LIMIT 1`,
      `SELECT public.estim_record_email_sender_proof_v2('${A}', gen_random_uuid(), true, 'verified', 'a@b.se', 'forfragan')`,
      `SELECT public.estim_ai_job_mark_person_started(gen_random_uuid())`,
    ]) {
      expect(await fails(() => gate.member(OWNER, q)), q).toMatch(/permission denied/);
    }
    for (const q of [
      "SELECT public._estim_autoreply_cancel(gen_random_uuid(), gen_random_uuid(), 'x', true)",
      "INSERT INTO draft_ai_origin(draft_id,company_id,thread_id) VALUES (gen_random_uuid(),gen_random_uuid(),gen_random_uuid())",
    ]) {
      expect(await fails(() => gate.server(q)), q).toMatch(/permission denied/);
    }
    expect(
      await gate.server<string>(
        "SELECT count(*)::text v FROM channel_autoreply_outcomes WHERE job_id=$1",
        [r.job],
      ),
    ).toBe("1"); // the service role reads
    expect(
      await gate.member<string>(
        OWNER,
        "SELECT count(*)::text v FROM channel_autoreply_outcomes WHERE job_id=$1",
        [r.job],
      ),
    ).toBe("1");
    expect(
      await gate.member<string>(
        OUTSIDER,
        "SELECT count(*)::text v FROM channel_autoreply_outcomes WHERE job_id=$1",
        [r.job],
      ),
    ).toBe("0");
  });
});

describe("1. recipient binding", () => {
  it("sends only to the address that wrote", async () => {
    const ok = await scenario(gate, { channel: "email" });
    expect((await snapshot(gate, ok))!["draftSafe"]).toBe(true);
    expect((await snapshot(gate, ok))!["gateReason"]).toBeNull();
    expect((await reserve(gate, ok)).action).toBe("reserved");

    // The board of the housing association answers the forwarded offer: verified, but not the customer.
    const third = await scenario(gate, { channel: "email", proof: { from: "styrelsen@brf.se" } });
    expect(await snapshot(gate, third)).toMatchObject({
      draftSafe: false,
      gateReason: "recipient",
    });
    const r = await reserve(gate, third);
    expect(r.action).toBe("draft");
    expect(await outcome(gate, r.job)).toBe("draft:recipient");

    // A form mail: the address came from the body, so intake stores no From address.
    expect(
      (await snapshot(gate, await scenario(gate, { channel: "email", proof: { from: null } })))![
        "gateReason"
      ],
    ).toBe("recipient");
    // Today's recorder (no from_address, no intake) never passes.
    expect(
      (await snapshot(gate, await scenario(gate, { channel: "email", proof: { v1: true } })))![
        "gateReason"
      ],
    ).toBe("recipient");
    // A customer without an address.
    expect(
      (await snapshot(gate, await scenario(gate, { channel: "email", email: "" })))!["gateReason"],
    ).toBe("recipient");
    // An unverified sender stays as before.
    expect(
      (await snapshot(
        gate,
        await scenario(gate, { channel: "email", proof: { status: "unknown" } }),
      ))!["gateReason"],
    ).toBe("sender");
  });

  it("email-send's last check asks the same, at the moment of sending", async () => {
    const s = await scenario(gate, { channel: "email" });
    const r = await reserve(gate, s);
    expect(r.action).toBe("reserved");
    expect(
      await gate.server<boolean>(
        "SELECT public.estim_channel_autoreply_begin_dispatch($1,$2,$3) v",
        [r.job, r.lease, r.result["reservation"]],
      ),
    ).toBe(true);
    const verify = () =>
      gate.server<boolean>("SELECT public.estim_channel_autoreply_verify_email_send($1) v", [
        r.result["messageId"],
      ]);
    const recipient = () =>
      gate.server<string | null>("SELECT public.estim_channel_autoreply_verified_recipient($1) v", [
        r.result["messageId"],
      ]);
    expect(await verify()).toBe(true);
    // email-send sends to the address the proof is bound to, not to a second read of the card.
    expect(await recipient()).toBe(ANNA);
    // A merge put another customer on the conversation after the reservation.
    await gate.admin("UPDATE customers SET email='bertil@example.se' WHERE id=$1", [s.customer]);
    expect(await verify()).toBe(false);
    expect(await recipient()).toBeNull();
    await gate.admin("UPDATE customers SET email=' ANNA@example.se ' WHERE id=$1", [s.customer]);
    expect(await verify()).toBe(true);
    expect(await recipient()).toBe(ANNA);
    await gate.admin(
      "UPDATE channel_autoreply_sender_proof SET intake='triage_failed' WHERE message_id=$1",
      [s.incoming],
    );
    expect(await verify()).toBe(false);
  });

  it("records a proof once, with a plain lower-case From address or none", async () => {
    const s = await received(gate, { channel: "email", proof: null });
    const rec = (from: string | null, intake = "forfragan", status = "verified") =>
      gate.server<boolean>(
        "SELECT public.estim_record_email_sender_proof_v2($1,$2,true,$3,$4,$5) v",
        [s.company, s.incoming, status, from, intake],
      );
    const fails = async (run: () => Promise<unknown>) => {
      try {
        await run();
        return "ok";
      } catch (e) {
        return (e as Error).message;
      }
    };
    expect(await fails(() => rec(ANNA, "bogus"))).toMatch(/invalid_intake/);
    expect(await fails(() => rec(ANNA, "forfragan", "great"))).toMatch(/invalid_status/);
    expect(await rec("Anna Svensson <anna@example.se>", "header_join", "unknown")).toBe(true);
    expect(await rec(ANNA)).toBe(true); // the first proof stays
    expect(
      await gate.admin<string>(
        "SELECT COALESCE(from_address,'-') || ' ' || intake || ' ' || status v FROM channel_autoreply_sender_proof WHERE message_id=$1",
        [s.incoming],
      ),
    ).toBe("- header_join unknown");
    const t = await received(gate, { channel: "email", proof: null });
    await gate.server(
      "SELECT public.estim_record_email_sender_proof_v2($1,$2,true,'verified',' Anna@Example.SE ','forfragan')",
      [t.company, t.incoming],
    );
    expect(
      await gate.admin<string>(
        "SELECT from_address v FROM channel_autoreply_sender_proof WHERE message_id=$1",
        [t.incoming],
      ),
    ).toBe(ANNA);
    const wa = await received(gate, { channel: "wa" });
    expect(
      await gate.server<boolean>(
        "SELECT public.estim_record_email_sender_proof_v2($1,$2,true,'verified',$3,'forfragan') v",
        [wa.company, wa.incoming, ANNA],
      ),
    ).toBe(false);
  });
});

describe("2. intake verdict", () => {
  it("lets only a request triage read, or a reply joined through our headers, reply automatically", async () => {
    for (const intake of ["forfragan", "header_join"]) {
      expect(
        (await snapshot(gate, await scenario(gate, { channel: "email", proof: { intake } })))![
          "gateReason"
        ],
        intake,
      ).toBeNull();
    }
    for (const intake of [
      "svar_utan_join",
      "triage_skipped",
      "triage_failed",
      "merge_suggested",
      "form",
      "no_reply",
    ]) {
      const s = await scenario(gate, { channel: "email", proof: { intake } });
      expect((await snapshot(gate, s))!["gateReason"], intake).toBe("intake");
      expect((await reserve(gate, s)).action, intake).toBe("draft");
    }
  });
});

describe("3. draft origin and cancelling on a person's action", () => {
  it("holds a draft a member changed, and stops the conversation's waiting reply", async () => {
    const s = await scenario(gate, { channel: "email" });
    const job = await pending(gate, s);
    await gate.member(EMPLOYEE, "UPDATE drafts SET text=$2 WHERE id=$1", [
      s.draft,
      "Hej! Det blir 900 kr.",
    ]);
    expect(await jobStatus(gate, job)).toBe("cancelled:person:edit");
    expect(await outcome(gate, job)).toBe("cancelled:person:edit");
    expect((await snapshot(gate, s))!["gateReason"]).toBe("origin");
    expect((await reserve(gate, s)).action).toBe("draft");
  });

  it("holds a draft of a job a person's action queued", async () => {
    const s = await received(gate, { channel: "email" });
    expect(
      await gate.server<boolean>("SELECT public.estim_ai_job_mark_person_started($1) v", [s.job]),
    ).toBe(true);
    await aiWrites(gate, s);
    expect((await snapshot(gate, s))!["gateReason"]).toBe("origin");
  });

  it("lets any member stop a waiting reply, also one reserved but not yet handed to the provider", async () => {
    const s = await scenario(gate, { channel: "email" });
    const r = await reserve(gate, s);
    expect(r.action).toBe("reserved");
    const fails = async (run: () => Promise<unknown>) => {
      try {
        await run();
        return "ok";
      } catch (e) {
        return (e as Error).message;
      }
    };
    expect(
      await fails(() =>
        gate.member(OUTSIDER, "SELECT public.estim_channel_autoreply_cancel_thread($1,'manual')", [
          s.thread,
        ]),
      ),
    ).toMatch(/invalid_thread/);
    expect(
      await fails(() =>
        gate.member(
          EMPLOYEE,
          "SELECT public.estim_channel_autoreply_cancel_thread($1,'whatever')",
          [s.thread],
        ),
      ),
    ).toMatch(/invalid_reason/);
    expect(
      await fails(() =>
        gate.as("anon", null, "SELECT public.estim_channel_autoreply_cancel_thread($1,'manual')", [
          s.thread,
        ]),
      ),
    ).toMatch(/permission denied/);
    expect(
      await gate.member<Record<string, unknown>>(
        EMPLOYEE,
        "SELECT public.estim_channel_autoreply_cancel_thread($1,'ai') v",
        [s.thread],
      ),
    ).toEqual({ cancelled: 1, busy: false });
    expect(await jobStatus(gate, r.job)).toBe("cancelled:person:ai");
    expect(
      await gate.admin<string>("SELECT delivery_status v FROM messages WHERE id=$1", [
        r.result["messageId"],
      ]),
    ).toBe("not_sent");
    // The worker carries on: dispatch is refused and its finish leaves the person's reason.
    expect(
      await gate.server<boolean>(
        "SELECT public.estim_channel_autoreply_begin_dispatch($1,$2,$3) v",
        [r.job, r.lease, r.result["reservation"]],
      ),
    ).toBe(false);
    await gate.server("SELECT public.estim_channel_autoreply_finish($1,$2,'cancelled',NULL)", [
      r.job,
      r.lease,
    ]);
    expect(await outcome(gate, r.job)).toBe("cancelled:person:ai");
    // The server variant, for code acting for a person with the service role.
    const t = await scenario(gate, { channel: "email" });
    const job = await pending(gate, t);
    expect(
      await gate.server<Record<string, unknown>>(
        "SELECT public.estim_channel_autoreply_cancel_thread_server($1,$2,'split') v",
        [t.company, t.thread],
      ),
    ).toEqual({ cancelled: 1, busy: false });
    expect(await jobStatus(gate, job)).toBe("cancelled:person:split");
    // A reply already handed to the provider may have gone out: a cancel leaves it alone.
    const u = await scenario(gate, { channel: "email" });
    const d = await reserve(gate, u);
    await gate.server("SELECT public.estim_channel_autoreply_begin_dispatch($1,$2,$3)", [
      d.job,
      d.lease,
      d.result["reservation"],
    ]);
    expect(
      await gate.member<Record<string, unknown>>(
        EMPLOYEE,
        "SELECT public.estim_channel_autoreply_cancel_thread($1,'manual') v",
        [u.thread],
      ),
    ).toEqual({ cancelled: 0, busy: false });
    expect(await jobStatus(gate, d.job)).toBe("sending:");
    expect(
      await gate.admin<string>("SELECT delivery_status v FROM messages WHERE id=$1", [
        d.result["messageId"],
      ]),
    ).toBe("sending");
  });

  it("holds the draft and stops the reply when a member changes the interpretation after the seal", async () => {
    const s = await scenario(gate, { channel: "email" });
    const job = await pending(gate, s);
    expect((await snapshot(gate, s))!["gateReason"]).toBeNull();
    // The question list's edit writes the interpretation as the member; the confidence stays.
    await gate.member(
      EMPLOYEE,
      'UPDATE threads SET interpretation = interpretation || \'{"unclear":[]}\'::jsonb || \'{"question_list":{"edited":true}}\'::jsonb WHERE id=$1',
      [s.thread],
    );
    expect(await jobStatus(gate, job)).toBe("cancelled:person:interpretation");
    expect((await snapshot(gate, s))!["gateReason"]).toBe("origin");
  });
});

describe("4. content", () => {
  const allowPrices = async (s: Case, list = true, estimates = true) => {
    await gate.admin(
      "INSERT INTO company_autoreply_price(company_id,channel,light_prices) VALUES ($1,'email',true) ON CONFLICT (company_id,channel) DO UPDATE SET light_prices=true",
      [s.company],
    );
    await gate.admin(
      "INSERT INTO company_autoreply_price_kinds(company_id,channel,list_prices,estimates) VALUES ($1,'email',$2,$3) ON CONFLICT (company_id,channel) DO UPDATE SET list_prices=$2, estimates=$3",
      [s.company, list, estimates],
    );
  };
  const reason = async (o: Parameters<typeof scenario>[1], before?: (s: Case) => Promise<void>) => {
    await gate.admin(
      "DELETE FROM company_autoreply_price WHERE company_id=$1 AND channel='email'",
      [A],
    );
    await gate.admin(
      "DELETE FROM company_autoreply_price_kinds WHERE company_id=$1 AND channel='email'",
      [A],
    );
    const s = await received(gate, o);
    if (before) await before(s);
    await aiWrites(gate, s, o);
    return (await snapshot(gate, s))!["gateReason"];
  };

  it("holds any warning, with or without the review mark", async () => {
    expect(
      await reason({ channel: "email", warnings: ["Inget platsbesök för det här jobbet"] }),
    ).toBe("warnings");
    expect(await reason({ channel: "email", warnings: ["För långt"], review: true })).toBe(
      "warnings",
    );
  });

  it("holds an attached quote even where estimates may go out, and a fixed price's total", async () => {
    expect(
      await reason(
        {
          channel: "email",
          text: "Hej! Här är prisuppskattningen.",
          attachments: ["Offert #1007"],
        },
        async (s) => {
          await allowPrices(s);
          await gate.admin(
            "INSERT INTO quotes(company_id,thread_id,nr,prisform) VALUES ($1,$2,'1007','ungefar')",
            [s.company, s.thread],
          );
        },
      ),
    ).toBe("quote_attachment");
    const fixed = async (s: Case) => {
      await allowPrices(s);
      await gate.admin(
        `INSERT INTO sent_quotes(company_id,thread_id,prisform,snapshot) VALUES ($1,$2,'fast','{"totals":{"betala":48500,"inkl":60625,"exkl":48500}}')`,
        [s.company, s.thread],
      );
    };
    expect(
      await reason({ channel: "email", text: "Hej! Fast pris 48 500 kr enligt offerten." }, fixed),
    ).toBe("fixed_price");
    expect(
      await reason({ channel: "email", text: "Hej! Totalt 60 625 kr inkl. moms." }, fixed),
    ).toBe("fixed_price");
    expect(
      await reason({ channel: "email", text: "Hej! Ett extra uttag kostar 650 kr." }, fixed),
    ).toBeNull();
    expect(await reason({ channel: "email", text: "Hej! Det blir 148 500 kr." }, fixed)).toBeNull();
  });

  it("finds amounts the price guard misses, and holds them unless list prices are allowed at hög", async () => {
    for (const text of [
      "Hej! Det kostar 5 000 SEK.",
      "Hej! Räkna med 5 tkr.",
      "Hej! Priset är kr 5000.",
      "Hej! Ca €50 per timme.",
      "Hej! Runt 12 000–15 000 totalt.",
      "Hej! Räkna med 12 000 till 15 000.",
      "Hej! Priset blir 15000-20000.",
      "Hej! Det hamnar mellan 10 000 och 15 000.",
      "Hej! Det kostar ca 4500 för hela jobbet.",
      "Hej! Det blir ca. 15 000.",
      "Pris ca. 15000",
      "Det landar på c:a 15000.",
      "Totalpris: 18000",
      "Totalkostnad 25 000",
      "Materialkostnaden blir 8000",
      "Prisförslag: 15000",
      "Det blir 15 000 inkl moms",
      "Det blir 12 000 exkl. moms",
      "Summa: 12 500",
      "Totalt 15000",
      "ROT-avdraget blir 4500",
      "Pris\n15000",
      "Det kostar för 2 rum 15000",
    ]) {
      expect(
        await gate.admin<boolean>("SELECT public.estim_autoreply_has_amount($1) v", [text]),
        text,
      ).toBe(true);
      expect(
        await gate.admin<string | null>(
          "SELECT public.estim_autoreply_block_reason('{\"confidence\":\"hög\"}', $1, '[]', false, NULL) v",
          [text],
        ),
        text,
      ).toBeNull();
      expect(await reason({ channel: "email", text }), text).toBe("price");
    }
    for (const text of [
      "Hej! Vi kommer på torsdag kl 14.00.",
      "Ring mig på 070-123 45 67.",
      "Vi ses 2026-12-21.",
      "Vi behöver 2-3 dagar.",
      "Postnummer 123 45.",
      "Vi kommer runt kl 0800.",
      "Det tar ca 2 veckor.",
      "Vi har 15000-20000 i lager.",
      "Mellan 2 och 3 dagar.",
      "Det tar ca 30 min.",
      "Vi jobbar mellan 08 och 16.",
      "Det behövs runt 5 st.",
      "Det kostar 3 dagar att få hem.",
      "Hej Anna! Vi kan komma på torsdag. Passar det?\n\nMvh\nKalle\nKalles Bygg AB, org.nr 559012-3456, tel 070-123 45 67, bg 123-4567",
      "Org.nr 556677-8899",
      "Tel 0701-234567",
      "Bankgiro 5050-1055",
      "Öppet kl 0800-1600",
      "Vi kan komma 2026-2027.",
      SIGNATURE,
    ]) {
      expect(
        await gate.admin<boolean>("SELECT public.estim_autoreply_has_amount($1) v", [text]),
        text,
      ).toBe(false);
    }
    expect(
      await reason({ channel: "email", text: "Hej! Det kostar 5 000 SEK." }, (s) => allowPrices(s)),
    ).toBeNull();
    // A real range is an amount for both rules.
    expect(
      await gate.admin<boolean>("SELECT public.estim_autoreply_has_amount($1) v", [
        "Hej! Det blir mellan 10 000 och 15 000 kr.",
      ]),
    ).toBe(true);
    expect(
      await reason({ channel: "email", text: "Hej! Det blir mellan 10 000 och 15 000 kr." }),
    ).toBe("price");
    // Every e-mail ends with the company's signature: it never holds a reply.
    expect(await reason({ channel: "email", text: `${REPLY}\n\n${SIGNATURE}` })).toBeNull();
    expect(
      await reason(
        {
          channel: "email",
          text: "Hej! Det kostar 5 000 SEK.",
          interpretation: { ...HIGH, confidence: "medel" },
        },
        (s) => allowPrices(s),
      ),
    ).toBe("price");
  });

  it("honours the interpretation's own signals for a substantive reply, not for a verified question or acknowledgement", async () => {
    // auto_send_allowed is "hög" by another name: a medel reply goes as today.
    expect(
      await reason({
        channel: "email",
        interpretation: { ...HIGH, confidence: "medel", auto_send_allowed: false },
      }),
    ).toBeNull();
    const signals: Record<string, unknown>[] = [
      { ...HIGH, warnings: ["Okänt moment-id x"] },
      { ...HIGH, unclear: ["Vilken våning?"] },
      { ...HIGH, facts: [{ kind: "warn", text: "Adressen skiljer sig från förra gången" }] },
      {
        ...HIGH,
        customer_questions: [{ question: "Kan ni börja nästa vecka?", answerable_now: false }],
      },
    ];
    for (const interpretation of signals) {
      expect(
        await reason({ channel: "email", interpretation }),
        JSON.stringify(interpretation),
      ).toBe("interpretation");
      expect(
        await reason({ channel: "email", interpretation, text: ACK, kind: "kvittens" }),
        JSON.stringify(interpretation),
      ).toBeNull();
    }
    expect(
      await reason({
        channel: "email",
        interpretation: {
          ...HIGH,
          facts: [{ kind: "info", text: "Villa" }],
          customer_questions: [{ question: "Hur lång tid?", answerable_now: true }],
        },
      }),
    ).toBeNull();
  });

  it("holds a substantive reply on the warnings code adds to threads.facts", async () => {
    for (const warn of [
      "Kunden angav adressen Storgatan 2, men kortet har Storgatan 1. Kontrollera innan något ändras.",
      "Utelämnat, hör till ett annat ärende i konversationen: Laddbox",
      "Ej i prislista: Golvvärme",
      "Kundens adress kunde inte sparas",
    ]) {
      const facts = [
        ["info", "Villa"],
        ["warn", warn],
      ];
      expect(await reason({ channel: "email", facts }), warn).toBe("interpretation");
      expect(
        await reason({ channel: "email", facts, text: ACK, kind: "kvittens" }),
        warn,
      ).toBeNull();
    }
    expect(
      await reason({
        channel: "email",
        facts: [
          ["info", "Villa"],
          ["spark", "Snabb kund"],
        ],
      }),
    ).toBeNull();
  });

  it("answers a mail marked as an automatic reply once, until a person replies; header-joined replies keep question rounds going", async () => {
    const first = await scenario(gate, { channel: "email" });
    await gate.server(
      `INSERT INTO messages(company_id,thread_id,"from",channel,text,delivery_status) VALUES ($1,$2,'ai','email','Hej!','sent')`,
      [first.company, first.thread],
    );
    const echo = await received(gate, {
      channel: "email",
      thread: first.thread,
      proof: { intake: "header_join", auto: true },
    });
    await aiWrites(gate, echo);
    expect((await snapshot(gate, echo))!["gateReason"]).toBe("limit");
    const answer = await received(gate, {
      channel: "email",
      thread: first.thread,
      proof: { intake: "header_join" },
    });
    await aiWrites(gate, answer);
    expect((await snapshot(gate, answer))!["gateReason"]).toBeNull();
    const request = await received(gate, {
      channel: "email",
      thread: first.thread,
      proof: { intake: "forfragan" },
    });
    await aiWrites(gate, request);
    expect((await snapshot(gate, request))!["gateReason"]).toBeNull();
    // No marker at all (a ticket system acknowledging from the customer's own address): two automatic replies in a
    // row, then the third waits for a person.
    await gate.server(
      `INSERT INTO messages(company_id,thread_id,"from",channel,text,delivery_status) VALUES ($1,$2,'ai','email','Hej igen!','sent')`,
      [first.company, first.thread],
    );
    const third = await received(gate, {
      channel: "email",
      thread: first.thread,
      proof: { intake: "header_join" },
    });
    await aiWrites(gate, third);
    expect((await snapshot(gate, third))!["gateReason"]).toBe("limit");
    const thirdRequest = await received(gate, {
      channel: "email",
      thread: first.thread,
      proof: { intake: "forfragan" },
    });
    await aiWrites(gate, thirdRequest);
    expect((await snapshot(gate, thirdRequest))!["gateReason"]).toBe("limit");
    await gate.server(
      `INSERT INTO messages(company_id,thread_id,"from",channel,text,delivery_status) VALUES ($1,$2,'vv','email','Hej, Per här.','sent')`,
      [first.company, first.thread],
    );
    const after = await received(gate, {
      channel: "email",
      thread: first.thread,
      proof: { intake: "header_join", auto: true },
    });
    await aiWrites(gate, after);
    expect((await snapshot(gate, after))!["gateReason"]).toBeNull();
  });
});

describe("5. CASES: the whole conversation counts", () => {
  async function conversation() {
    const a = await scenario(gate, { channel: "email" });
    const b = await scenario(gate, { channel: "email" });
    await gate.admin("UPDATE threads SET customer_id=$2 WHERE id=$1", [b.thread, a.customer]);
    await gate.admin("INSERT INTO case_conversations VALUES ($1,$3,$1), ($2,$3,$1)", [
      a.thread,
      b.thread,
      a.company,
    ]);
    return { a, b };
  }

  it("cancels a case's reply when the customer wrote later in another case, or someone answered there", async () => {
    // y's message is newer than x's.
    const { a: x, b: y } = await conversation();
    expect((await snapshot(gate, x))!["latestCustomerMessageId"]).toBe(y.incoming);
    const r = await reserve(gate, x);
    expect(r.action).toBe("cancelled");
    expect(await outcome(gate, r.job)).toBe("cancelled:conversation");
    // y is the newest; once a person answered in x, y's reply is cancelled too.
    expect((await snapshot(gate, y))!["repliedSinceCustomer"]).toBe(false);
    await gate.server(
      `INSERT INTO messages(company_id,thread_id,"from",channel,text,delivery_status) VALUES ($1,$2,'vv','email','Svar','sent')`,
      [x.company, x.thread],
    );
    expect((await snapshot(gate, y))!["repliedSinceCustomer"]).toBe(true);
    expect((await reserve(gate, y)).action).toBe("cancelled");
  });

  it("stops the conversation's waiting replies when a customer message is stored, linked or moved, or a choice opens", async () => {
    const { a, b } = await conversation();
    let job = await pending(gate, a);
    await received(gate, { channel: "email", thread: b.thread });
    expect(await jobStatus(gate, job)).toBe("cancelled:new_message");

    job = await pending(gate, a);
    await gate.server(
      "INSERT INTO case_message_links(message_id,thread_id,company_id,evidence,linked_by) VALUES ($1,$2,$3,'{elcentralen}','ai')",
      [b.incoming, a.thread, a.company],
    );
    expect(await jobStatus(gate, job)).toBe("cancelled:link");

    job = await pending(gate, a);
    await gate.member(EMPLOYEE, "UPDATE messages SET thread_id=$2 WHERE id=$1", [
      b.incoming,
      a.thread,
    ]);
    expect(await jobStatus(gate, job)).toBe("cancelled:case");

    job = await pending(gate, b);
    await gate.server(
      "INSERT INTO case_choices(thread_id,company_id,parent_thread_id) VALUES ($1,$2,$3)",
      [b.thread, a.company, a.thread],
    );
    expect(await jobStatus(gate, job)).toBe("cancelled:choice");
  });
});

describe("6. queue lifecycle", () => {
  const enqueue = (c: Ctx, s: Case, expires: string | null = null) =>
    c.server<boolean>("SELECT public.estim_channel_autoreply_enqueue($1,$2,now(),$3) v", [
      s.job,
      s.incoming,
      expires,
    ]);
  const due = async (c: Ctx) =>
    (
      (await c.server<{ id: string }[]>("SELECT public.estim_channel_autoreply_due(5) v")) ?? []
    ).map((j) => j.id);
  const jobOf = (c: Ctx, s: Case) =>
    c.admin<string>("SELECT id::text v FROM channel_autoreply_jobs WHERE trigger_message_id=$1", [
      s.incoming,
    ]);

  it("gives an e-mail job 12 hours after it is due, moved along by a hold, then ends it as a draft", async () => {
    const s = await scenario(gate, { channel: "email" });
    expect(await enqueue(gate, s)).toBe(true);
    const job = (await jobOf(gate, s))!;
    expect(
      await gate.admin<string>(
        "SELECT (expires_at - due_at)::text v FROM channel_autoreply_jobs WHERE id=$1",
        [job],
      ),
    ).toBe("12:00:00");
    const lease = (await gate.server<{ lease: string }>(
      "SELECT public.estim_channel_autoreply_claim($1) v",
      [job],
    ))!.lease;
    await gate.server(
      "SELECT public.estim_channel_autoreply_hold($1,$2,now()+interval '10 hours')",
      [job, lease],
    );
    expect(
      await gate.admin<string>(
        "SELECT (expires_at - due_at)::text v FROM channel_autoreply_jobs WHERE id=$1",
        [job],
      ),
    ).toBe("12:00:00");
    await gate.admin(
      "UPDATE channel_autoreply_jobs SET due_at=now()-interval '13 hours', expires_at=now()-interval '1 hour' WHERE id=$1",
      [job],
    );
    expect(await due(gate)).not.toContain(job);
    expect(await jobStatus(gate, job)).toBe("cancelled:expired");
    expect(await outcome(gate, job)).toBe("draft:expired");
    expect(await notice(gate, job)).toBe(true);
    expect(
      await gate.admin<string>(
        "SELECT needs_review::text || ' ' || (warnings->>-1) v FROM drafts WHERE id=$1",
        [s.draft],
      ),
    ).toMatch(/^true Autosvaret skickades inte i tid/);
    const marked = (await gate.admin<string>(
      "SELECT id::text v FROM channel_autoreply_outcomes WHERE job_id=$1",
      [job],
    ))!;
    expect(
      await gate.server<boolean>("SELECT public.estim_channel_autoreply_outcome_noticed($1) v", [
        marked,
      ]),
    ).toBe(true);
    expect(await notice(gate, job)).toBe(false);
  });

  it("ends a waiting job quietly when the conversation was answered by hand meanwhile", async () => {
    const s = await scenario(gate, { channel: "email" });
    expect(await enqueue(gate, s)).toBe(true);
    const job = (await jobOf(gate, s))!;
    // A person sent a reply by hand: estim_finish_send deleted the draft, no trigger saw it.
    await gate.server(
      `INSERT INTO messages(company_id,thread_id,"from",channel,text,delivery_status) VALUES ($1,$2,'vv','email','Svar för hand','sent')`,
      [s.company, s.thread],
    );
    await gate.admin(
      "UPDATE channel_autoreply_jobs SET due_at=now()-interval '13 hours', expires_at=now()-interval '1 hour' WHERE id=$1",
      [job],
    );
    await due(gate);
    expect(await jobStatus(gate, job)).toBe("cancelled:answered");
    expect(await outcome(gate, job)).toBe("cancelled:answered");
    expect(await notice(gate, job)).toBe(false);
    expect(
      await gate.admin<string>("SELECT warnings::text v FROM drafts WHERE id=$1", [s.draft]),
    ).toBe("[]");
  });

  it("keeps the real reason of an early end in prepare_send and of a refused dispatch", async () => {
    const a = await scenario(gate, { channel: "email" });
    await received(gate, { channel: "email", thread: a.thread, proof: null });
    expect((await reserve(gate, a)).action).toBe("cancelled");
    expect(
      await gate.admin<string>(
        "SELECT outcome || ':' || reason v FROM channel_autoreply_outcomes o JOIN channel_autoreply_jobs j ON j.id=o.job_id WHERE j.trigger_message_id=$1",
        [a.incoming],
      ),
    ).toBe("cancelled:newer_message");
    const b = await scenario(gate, { channel: "email" });
    await gate.admin("UPDATE companies SET active=false WHERE id=$1", [A]);
    const rb = await reserve(gate, b);
    await gate.admin("UPDATE companies SET active=true WHERE id=$1", [A]);
    expect(rb.action).toBe("cancelled");
    expect(await outcome(gate, rb.job)).toBe("cancelled:company_inactive");
    const c1 = await scenario(gate, { channel: "email" });
    const rc = await reserve(gate, c1);
    expect(rc.action).toBe("reserved");
    await gate.admin(
      "UPDATE channel_autoreply_leases SET lease_expires_at=now()-interval '1 second' WHERE job_id=$1",
      [rc.job],
    );
    expect(
      await gate.server<boolean>(
        "SELECT public.estim_channel_autoreply_begin_dispatch($1,$2,$3) v",
        [rc.job, rc.lease, rc.result["reservation"]],
      ),
    ).toBe(false);
    await gate.server("SELECT public.estim_channel_autoreply_finish($1,$2,'cancelled',NULL)", [
      rc.job,
      rc.lease,
    ]);
    expect(await outcome(gate, rc.job)).toBe("cancelled:dispatch_refused");
  });

  it("ends a job stuck behind a reply that never finished sending, with its own reason and a notice", async () => {
    const s = await scenario(gate, { channel: "email" });
    await gate.server(
      `INSERT INTO messages(company_id,thread_id,"from",channel,text,delivery_status,created_at) VALUES ($1,$2,'vv','email','Fastnat','sending',now()-interval '20 minutes')`,
      [s.company, s.thread],
    );
    expect(await enqueue(gate, s)).toBe(true);
    const job = (await jobOf(gate, s))!;
    await gate.admin(
      "UPDATE channel_autoreply_jobs SET due_at=now()-interval '16 minutes' WHERE id=$1",
      [job],
    );
    expect(await due(gate)).not.toContain(job);
    expect(await jobStatus(gate, job)).toBe("cancelled:stuck_sending");
    expect(await outcome(gate, job)).toBe("draft:stuck_sending");
    expect(await notice(gate, job)).toBe(true);
  });

  it("records every other end too: abort, approval, a superseded job, a hold before queueing, the real hold reason", async () => {
    const a = await scenario(gate, { channel: "email" });
    const r = await reserve(gate, a);
    await gate.server("SELECT public.estim_channel_autoreply_abort_send($1,$2,$3)", [
      r.job,
      r.lease,
      r.result["reservation"],
    ]);
    expect(await outcome(gate, r.job)).toBe("cancelled:switched_off");

    const b = await scenario(gate, { channel: "email" });
    const waiting = await pending(gate, b);
    await gate.server(
      "SELECT public.estim_channel_autoreply_require_approval($1,$2,'unverified-sender')",
      [b.job, b.incoming],
    );
    expect(await outcome(gate, waiting)).toBe("draft:unverified-sender");

    const c1 = await scenario(gate, { channel: "email" });
    expect(await enqueue(gate, c1)).toBe(true);
    const old = (await jobOf(gate, c1))!;
    await gate.admin("UPDATE channel_autoreply_jobs SET status='pending' WHERE id=$1", [old]);
    const c2 = await received(gate, { channel: "email", thread: c1.thread });
    await gate.admin("UPDATE channel_autoreply_jobs SET status='pending' WHERE id=$1", [old]); // the new message's trigger cancelled it first
    await gate.admin("DELETE FROM channel_autoreply_outcomes WHERE job_id=$1", [old]);
    await aiWrites(gate, c2);
    expect(await enqueue(gate, c2)).toBe(true);
    expect(await outcome(gate, old)).toBe("cancelled:superseded");

    const held = await scenario(gate, { channel: "email", proof: { intake: "triage_failed" } });
    expect(
      (await gate.server<Record<string, unknown>>(
        "SELECT public.estim_channel_autoreply_source($1) v",
        [held.job],
      ))!["draftSafe"],
    ).toBe(false);
    expect(
      await gate.admin<string>(
        "SELECT outcome || ':' || reason v FROM channel_autoreply_outcomes WHERE ai_job_id=$1",
        [held.job],
      ),
    ).toBe("draft:intake");

    const late = await scenario(gate, { channel: "email" });
    const lr = await reserve(gate, late);
    await gate.server("SELECT public.estim_channel_autoreply_abort_send($1,$2,$3)", [
      lr.job,
      lr.lease,
      lr.result["reservation"],
    ]);
    await gate.admin("DELETE FROM channel_autoreply_outcomes WHERE job_id=$1", [lr.job]);
    const lease2 = gate.id("70000000");
    await gate.admin("UPDATE channel_autoreply_jobs SET status='sending' WHERE id=$1", [lr.job]);
    await gate.admin(
      "INSERT INTO channel_autoreply_leases(job_id,lease_token,lease_expires_at) VALUES ($1,$2,now()+interval '1 hour')",
      [lr.job, lease2],
    );
    await gate.admin('UPDATE threads SET pending_sender=\'{"email":"x@y.se"}\' WHERE id=$1', [
      late.thread,
    ]);
    await gate.server(
      "SELECT public.estim_channel_autoreply_finish($1,$2,'cancelled','approval:approval-required')",
      [lr.job, lease2],
    );
    expect(await outcome(gate, lr.job)).toBe("draft:sender");
  });

  it("does not count a reply released before dispatch as an answer, so the job can try again", async () => {
    const s = await scenario(gate, { channel: "email" });
    const first = await reserve(gate, s);
    expect(first.action).toBe("reserved");
    await gate.server("SELECT public.estim_channel_autoreply_finish($1,$2,'cancelled',NULL)", [
      first.job,
      first.lease,
    ]);
    expect(
      await gate.admin<string>(
        "SELECT delivery_status || ' ' || delivery_error v FROM messages WHERE id=$1",
        [first.result["messageId"]],
      ),
    ).toBe("not_sent Avbrutet innan utskick");
    expect((await snapshot(gate, s))!["repliedSinceCustomer"]).toBe(false);
    expect((await reserve(gate, s)).action).toBe("reserved");
  });

  it("queues while another reply is being sent, and the worker waits for that send", async () => {
    const s = await scenario(gate, { channel: "email" });
    const sending = gate.id("90000000");
    await gate.server(
      `INSERT INTO messages(id,company_id,thread_id,"from",channel,text,delivery_status,created_at) VALUES ($1,$2,$3,'vv','email','Tidigare svar','sending',now()-interval '1 minute')`,
      [sending, s.company, s.thread],
    );
    expect(await enqueue(gate, s)).toBe(true);
    const job = (await jobOf(gate, s))!;
    expect(await due(gate)).not.toContain(job);
    expect(
      await gate.server("SELECT public.estim_channel_autoreply_claim($1) v", [job]),
    ).toBeNull();
    await gate.server("SELECT public.estim_finish_send($1,true,NULL,'p-1')", [sending]);
    expect(await due(gate)).toContain(job);
  });

  it("marks a reserved, never dispatched reply as not sent when the job finishes, and records how jobs end", async () => {
    const s = await scenario(gate, { channel: "email" });
    const r = await reserve(gate, s);
    await gate.server(
      "INSERT INTO company_document_deliveries(company_id,thread_id,message_id,state) VALUES ($1,$2,$3,'reserved')",
      [s.company, s.thread, r.result["messageId"]],
    );
    await gate.server(
      "SELECT public.estim_channel_autoreply_finish($1,$2,'cancelled','approval:required')",
      [r.job, r.lease],
    );
    expect(
      await gate.admin<string>("SELECT delivery_status v FROM messages WHERE id=$1", [
        r.result["messageId"],
      ]),
    ).toBe("not_sent");
    expect(
      await gate.admin<string>(
        "SELECT count(*)::text v FROM company_document_deliveries WHERE message_id=$1",
        [r.result["messageId"]],
      ),
    ).toBe("0");
    expect(await outcome(gate, r.job)).toBe("draft:required");

    const t = await scenario(gate, { channel: "email" });
    const sent = await reserve(gate, t);
    await gate.server("SELECT public.estim_channel_autoreply_begin_dispatch($1,$2,$3)", [
      sent.job,
      sent.lease,
      sent.result["reservation"],
    ]);
    await gate.server(
      "SELECT public.estim_channel_autoreply_record_delivery($1,$2,$3,true,'p-2',NULL)",
      [sent.job, sent.lease, sent.result["reservation"]],
    );
    expect(await outcome(gate, sent.job)).toBe("sent:sent");
  });

  it("ends a job out of attempts before dispatch as failed, with a warning on the draft", async () => {
    const s = await scenario(gate, { channel: "email" });
    const r = await reserve(gate, s);
    await gate.admin("UPDATE channel_autoreply_jobs SET attempts=5 WHERE id=$1", [r.job]);
    await gate.admin(
      "UPDATE channel_autoreply_leases SET lease_expires_at=now()-interval '1 minute' WHERE job_id=$1",
      [r.job],
    );
    await due(gate);
    expect(await jobStatus(gate, r.job)).toBe("failed:attempts");
    expect(await outcome(gate, r.job)).toBe("failed:attempts");
    expect(
      await gate.admin<string>("SELECT delivery_status v FROM messages WHERE id=$1", [
        r.result["messageId"],
      ]),
    ).toBe("not_sent");
    expect(
      await gate.admin<string>("SELECT warnings->>0 v FROM drafts WHERE id=$1", [s.draft]),
    ).toMatch(/fem försök/);
    // One that was handed to the provider is left alone: it may have gone out.
    const t = await scenario(gate, { channel: "email" });
    const d = await reserve(gate, t);
    await gate.server("SELECT public.estim_channel_autoreply_begin_dispatch($1,$2,$3)", [
      d.job,
      d.lease,
      d.result["reservation"],
    ]);
    await gate.admin("UPDATE channel_autoreply_jobs SET attempts=5 WHERE id=$1", [d.job]);
    await gate.admin(
      "UPDATE channel_autoreply_leases SET lease_expires_at=now()-interval '1 minute' WHERE job_id=$1",
      [d.job],
    );
    await due(gate);
    expect(await jobStatus(gate, d.job)).toBe("sending:");
  });
});

describe("7. estim_finish_send for automatic e-mail replies", () => {
  const send = async (s: Case) => {
    const r = await reserve(gate, s);
    await gate.server("SELECT public.estim_channel_autoreply_begin_dispatch($1,$2,$3)", [
      r.job,
      r.lease,
      r.result["reservation"],
    ]);
    await gate.server(
      "SELECT public.estim_channel_autoreply_record_delivery($1,$2,$3,true,'p',NULL)",
      [r.job, r.lease, r.result["reservation"]],
    );
    return gate.admin<string>("SELECT status || ' ' || read::text v FROM threads WHERE id=$1", [
      s.thread,
    ]);
  };
  it("leaves the conversation unread, and keeps its status after an acknowledgement", async () => {
    expect(await send(await scenario(gate, { channel: "email" }))).toBe("skickad false");
    expect(
      await send(await scenario(gate, { channel: "email", text: ACK, kind: "kvittens" })),
    ).toBe("svar false");
  });
  it("leaves a person's e-mail reply as before", async () => {
    const s = await scenario(gate, { channel: "email" });
    const mid = gate.id("91000000");
    await gate.server(
      `INSERT INTO messages(id,company_id,thread_id,"from",channel,text,delivery_status) VALUES ($1,$2,$3,'vv','email','Hej','sending')`,
      [mid, s.company, s.thread],
    );
    await gate.server("SELECT public.estim_finish_send($1,true,NULL,'p')", [mid]);
    expect(
      await gate.admin<string>("SELECT status || ' ' || read::text v FROM threads WHERE id=$1", [
        s.thread,
      ]),
    ).toBe("skickad true");
  });
});

describe("WhatsApp is decided exactly as before", () => {
  /** The same WhatsApp conversations, run on one database; every observable result, timestamps left out. */
  async function whatsapp(c: Ctx): Promise<unknown[]> {
    const out: unknown[] = [];
    // Leaves out what differs between two runs by nature: times, and ids the database draws (gen_random_uuid).
    const strip = (v: Record<string, unknown> | undefined) =>
      v &&
      Object.fromEntries(
        Object.entries(v)
          .filter(([k]) => !["lastCustomerAt", "messageId", "reservation"].includes(k))
          .map(([k, x]) => [
            k,
            k === "job" ? { ...(x as Record<string, unknown>), id: "drawn" } : x,
          ]),
      );
    const state = async (s: Case) =>
      (
        await c.db.query(
          `SELECT (SELECT jsonb_agg(jsonb_build_array("from", delivery_status, delivery_error, text) ORDER BY created_at, "from") FROM messages WHERE thread_id=$1) m,
              (SELECT jsonb_agg(jsonb_build_array(status, attempts, last_error, expires_at IS NULL) ORDER BY created_at) FROM channel_autoreply_jobs WHERE thread_id=$1) j,
              (SELECT jsonb_build_array(text, needs_review, warnings, edited) FROM drafts WHERE thread_id=$1) d,
              (SELECT jsonb_build_array(status, read) FROM threads WHERE id=$1) t`,
          [s.thread],
        )
      ).rows[0];
    await c.admin(
      "INSERT INTO company_channel_autoreply(company_id,channel,mode) VALUES ($1,'whatsapp','always') ON CONFLICT DO NOTHING",
      [A],
    );

    // A clean draft through the whole module: source, enqueue, due, claim, snapshot, prepare, dispatch, delivery.
    const s1 = await scenario(c, { channel: "wa" });
    out.push(strip(await c.server("SELECT public.estim_channel_autoreply_source($1) v", [s1.job])));
    out.push(
      await c.server("SELECT public.estim_channel_autoreply_enqueue($1,$2,now(),NULL) v", [
        s1.job,
        s1.incoming,
      ]),
    );
    const j1 = (await c.admin<string>(
      "SELECT id::text v FROM channel_autoreply_jobs WHERE thread_id=$1",
      [s1.thread],
    ))!;
    out.push(
      (
        (await c.server<{ id: string }[]>("SELECT public.estim_channel_autoreply_due(5) v")) ?? []
      ).some((j) => j.id === j1),
    );
    const lease = (await c.server<{ lease: string }>(
      "SELECT public.estim_channel_autoreply_claim($1) v",
      [j1],
    ))!.lease;
    out.push(
      strip(await c.server("SELECT public.estim_channel_autoreply_snapshot($1,$2) v", [j1, lease])),
    );
    const prep = (await c.server<Record<string, string>>(
      "SELECT public.estim_channel_autoreply_prepare_send($1,$2,$3) v",
      [j1, lease, s1.incoming],
    ))!;
    out.push(strip(prep));
    out.push(
      await c.server("SELECT public.estim_channel_autoreply_begin_dispatch($1,$2,$3) v", [
        j1,
        lease,
        prep["reservation"],
      ]),
    );
    await c.server(
      "SELECT public.estim_channel_autoreply_record_delivery($1,$2,$3,true,'wamid.1',NULL)",
      [j1, lease, prep["reservation"]],
    );
    out.push(await state(s1));

    // Drafts the e-mail gate would hold: warnings without review, a member's change, an attached estimate, an amount
    // the price guard does not see, uncertain signals, a second automatic reply. WhatsApp decides them as today.
    await c.admin(
      "INSERT INTO company_autoreply_price(company_id,channel,light_prices) VALUES ($1,'whatsapp',true) ON CONFLICT DO NOTHING",
      [A],
    );
    await c.admin(
      "INSERT INTO company_autoreply_price_kinds(company_id,channel,list_prices,estimates) VALUES ($1,'whatsapp',true,true) ON CONFLICT DO NOTHING",
      [A],
    );
    const variants: Draft[] = [
      { warnings: ["Inget platsbesök för det här jobbet"] },
      { text: "Hej! Det kostar 5 000 SEK." },
      { text: "Hej! Här är prisuppskattningen.", attachments: ["Offert #2001"] },
      { interpretation: { ...HIGH, unclear: ["Vilken våning?"] } },
      { interpretation: { confidence: "medel" } },
    ];
    for (const v of variants) {
      const s = await scenario(c, { channel: "wa", ...v });
      if (v.attachments)
        await c.admin(
          "INSERT INTO quotes(company_id,thread_id,nr,prisform) VALUES ($1,$2,'2001','ungefar')",
          [s.company, s.thread],
        );
      out.push(strip(await snapshot(c, s)));
      out.push((await reserve(c, s)).action);
      out.push(await state(s));
    }
    const edited = await scenario(c, { channel: "wa" });
    const waiting = await pending(c, edited);
    await c.member(EMPLOYEE, "UPDATE drafts SET text='Hej! Ändrat av Per.' WHERE id=$1", [
      edited.draft,
    ]);
    out.push(await jobStatus(c, waiting));
    await c.admin("UPDATE channel_autoreply_jobs SET status='cancelled' WHERE id=$1", [waiting]);
    out.push(strip(await snapshot(c, edited)));
    out.push((await reserve(c, edited)).action);
    // The older WhatsApp auto-send.
    const legacy = await scenario(c, { channel: "wa" });
    out.push(
      (await c.server<string | null>("SELECT public.estim_prepare_auto_send($1) v", [
        legacy.job,
      ])) !== null,
    );
    out.push(await state(legacy));

    // The queue: a reply being sent stops the queueing; a new customer message does not cancel a waiting job; an
    // expired job and one out of attempts are listed and left as before; finish leaves a reserved reply as it is.
    const busy = await scenario(c, { channel: "wa" });
    await c.server(
      `INSERT INTO messages(company_id,thread_id,"from",channel,text,delivery_status,created_at) VALUES ($1,$2,'vv','wa','Svar','sending',now()-interval '1 minute')`,
      [busy.company, busy.thread],
    );
    out.push(
      await c.server("SELECT public.estim_channel_autoreply_enqueue($1,$2,now(),NULL) v", [
        busy.job,
        busy.incoming,
      ]),
    );
    const later = await scenario(c, { channel: "wa" });
    const kept = await pending(c, later);
    await received(c, { channel: "wa", thread: later.thread });
    out.push(await jobStatus(c, kept));
    await c.admin(
      "UPDATE channel_autoreply_jobs SET due_at=now()-interval '2 days', expires_at=now()-interval '1 day' WHERE id=$1",
      [kept],
    );
    out.push(
      (
        (await c.server<{ id: string }[]>("SELECT public.estim_channel_autoreply_due(5) v")) ?? []
      ).some((j) => j.id === kept),
    );
    out.push(await jobStatus(c, kept));
    const tired = await scenario(c, { channel: "wa" });
    const worn = await pending(c, tired);
    await c.admin(
      "UPDATE channel_autoreply_jobs SET attempts=5, due_at=now()-interval '1 hour' WHERE id=$1",
      [worn],
    );
    out.push(
      (
        (await c.server<{ id: string }[]>("SELECT public.estim_channel_autoreply_due(5) v")) ?? []
      ).some((j) => j.id === worn),
    );
    out.push(await jobStatus(c, worn));
    const held = await scenario(c, { channel: "wa" });
    const r = await reserve(c, held);
    await c.server(
      "SELECT public.estim_channel_autoreply_finish($1,$2,'cancelled','approval:required')",
      [r.job, r.lease],
    );
    out.push(await state(held));
    // Abort after a reservation, and an approval request on a waiting job; then a retry after a released reply.
    const aborted = await scenario(c, { channel: "wa" });
    const ra = await reserve(c, aborted);
    await c.server("SELECT public.estim_channel_autoreply_abort_send($1,$2,$3)", [
      ra.job,
      ra.lease,
      ra.result["reservation"],
    ]);
    out.push(await state(aborted));
    out.push((await reserve(c, aborted)).action);
    const approval = await scenario(c, { channel: "wa" });
    const asked = await pending(c, approval);
    await c.server(
      "SELECT public.estim_channel_autoreply_require_approval($1,$2,'unverified-sender')",
      [approval.job, approval.incoming],
    );
    out.push(await jobStatus(c, asked));
    out.push(await state(approval));
    const hold = await scenario(c, { channel: "wa" });
    const r2 = await reserve(c, hold);
    await c.admin(
      "UPDATE channel_autoreply_jobs SET expires_at=now()+interval '1 hour' WHERE id=$1",
      [r2.job],
    );
    await c.admin(
      "UPDATE channel_autoreply_leases SET reservation_token=NULL, message_id=NULL WHERE job_id=$1",
      [r2.job],
    );
    await c.server("SELECT public.estim_channel_autoreply_hold($1,$2,now()+interval '10 hours')", [
      r2.job,
      r2.lease,
    ]);
    out.push(
      await c.admin<string>(
        "SELECT (expires_at > now() + interval '2 hours')::text v FROM channel_autoreply_jobs WHERE id=$1",
        [r2.job],
      ),
    );
    out.push(
      (await c.admin<string>(
        "SELECT count(*)::text v FROM pg_class WHERE relname='channel_autoreply_outcomes'",
      )) === "1"
        ? await c.admin<string>(
            "SELECT count(*)::text v FROM channel_autoreply_outcomes o JOIN threads t ON t.id=o.thread_id WHERE t.channel='wa'",
          )
        : "0",
    );
    return out;
  }

  it("gives every WhatsApp conversation the same result with the file as without it", async () => {
    const before = await whatsapp(on(await today()));
    const after = await whatsapp(on(await withGate()));
    expect(after).toEqual(before);
    // The run did exercise sending and holding.
    expect(JSON.stringify(before)).toContain("reserved");
    expect(JSON.stringify(before)).toContain("skickad");
  }, 120_000);
});
