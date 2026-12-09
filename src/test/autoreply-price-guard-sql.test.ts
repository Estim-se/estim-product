// Real PostgreSQL (PGlite) checks of docs/channels/autoreply-price-guard.sql on a minimal copy of the affected schema,
// with the three functions it changes: the older WhatsApp auto-send, the module's snapshot and its reservation.
// The file runs twice to prove it is idempotent, and the rollback file restores the three functions exactly.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

const root = resolve(__dirname, "../..");
const file = (path: string) => readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n");
/** One CREATE OR REPLACE FUNCTION block of a SQL file, from its header to the line that grants it. */
function functionBlock(path: string, name: string): string {
  const all = file(path).split("\n");
  const from = all.findIndex((l) => l.startsWith(`CREATE OR REPLACE FUNCTION public.${name}(`));
  const to = all.findIndex(
    (l, i) => i > from && l.includes(`GRANT EXECUTE ON FUNCTION public.${name}(`),
  );
  if (from < 0 || to < from) throw new Error(`${name} not found in ${path}`);
  return all.slice(from, to + 1).join("\n");
}

const LEGACY = "supabase/migrations/20261119142130_6f677440-007e-44cf-8eea-859088329997.sql";
const RUNTIME = "docs/channels/channel-autoreply-runtime.sql";
const TIMING = "docs/channels/channel-autoreply-timing.sql";
const GUARD = "docs/channels/autoreply-price-guard.sql";
const UNDO = "docs/channels/autoreply-price-guard-rollback.sql";

/** The functions as they are applied today, before the price guard. */
const applied = [
  functionBlock(
    "supabase/migrations/20261119102557_fa34cfea-8f53-4a4a-9ad3-0849b60c566e.sql",
    "estim_prepare_send",
  ),
  functionBlock(LEGACY, "estim_prepare_auto_send"),
  functionBlock(TIMING, "_estim_channel_autoreply_build_snapshot"),
  functionBlock(RUNTIME, "estim_channel_autoreply_prepare_send"),
];
const sql = file(GUARD);
const undo = file(UNDO);
/** Checksums of the three applied bodies, as the guard file asks the person who applies it to compare. */
const expected = new Map(
  [...sql.matchAll(/^-- {3}(\S+)\s+([0-9a-f]{32})$/gm)].map((m) => [m[1]!, m[2]!]),
);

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

const C = "11111111-1111-4111-8111-111111111111";
const C2 = "99999999-9999-4999-8999-999999999999";
const OWNER = "22222222-2222-4222-8222-222222222222";
const STAFF = "22222222-2222-4222-8222-222222222223";
const OTHER = "22222222-2222-4222-8222-222222222224";
const PRICE = "Hej! Uträningen hamnar på ca 2 378–2 781 kr inkl. moms.";
const NO_PRICE =
  "Hej! Tack för din förfrågan. Vi kan komma på platsbesök på tisdag. Vad passar dig?";

let db: PGlite;
let seq = 0;
const uuidAt = (prefix: string) => `${prefix}-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
const err = async (query: string, params: unknown[] = []) => {
  try {
    await db.query(query, params);
    return "ok";
  } catch (e) {
    return (e as Error).message;
  }
};
/** The checksums of the three function bodies the database has now, without CR, as the file header checks. */
const bodyChecksums = async () =>
  new Map(
    (
      await db.query<{ proname: string; body: string }>(
        `SELECT p.proname, md5(replace(p.prosrc, chr(13), '')) body FROM pg_proc p WHERE p.oid IN (
     'public.estim_prepare_auto_send(uuid)'::regprocedure,
     'public._estim_channel_autoreply_build_snapshot(uuid,uuid,uuid,uuid)'::regprocedure,
     'public.estim_channel_autoreply_prepare_send(uuid,uuid,uuid)'::regprocedure)`,
      )
    ).rows.map((r) => [r.proname, r.body]),
  );
/** A WhatsApp or e-mail thread whose customer has written and whose AI draft is ready. */
async function scenario(o: {
  channel: "wa" | "email";
  confidence: string | null;
  text: string;
  attachments?: string[];
}) {
  const thread = uuidAt("40000000"),
    incoming = uuidAt("50000000"),
    job = uuidAt("60000000");
  await db.query(
    `INSERT INTO threads(id,company_id,channel,interpretation,last_customer_wa_at) VALUES ($1,$2,$3,$4::jsonb,CASE WHEN $3='wa' THEN now() END)`,
    [
      thread,
      C,
      o.channel,
      o.confidence === null ? null : JSON.stringify({ confidence: o.confidence }),
    ],
  );
  await db.query(
    `INSERT INTO messages(id,company_id,thread_id,"from",channel,text,provider_message_id,delivery_status) VALUES ($1,$2,$3,'kund',$4,'Jag vill ha en offert',$5,'sent')`,
    [incoming, C, thread, o.channel, `wamid.${seq}`],
  );
  await db.query(
    "INSERT INTO drafts(company_id,thread_id,channel,text,attachments) VALUES ($1,$2,$3,$4,$5::jsonb)",
    [C, thread, o.channel, o.text, JSON.stringify(o.attachments ?? [])],
  );
  return { thread, incoming, job };
}
const allowLight = (channel: "whatsapp" | "email", on: boolean) =>
  db.query(
    `INSERT INTO company_autoreply_price(company_id,channel,light_prices) VALUES ($1,$2,$3)
   ON CONFLICT (company_id,channel) DO UPDATE SET light_prices = EXCLUDED.light_prices`,
    [C, channel, on],
  );
const outgoing = async (thread: string) =>
  (
    await db.query<{ n: string }>(
      `SELECT count(*)::text n FROM messages WHERE thread_id=$1 AND "from"<>'kund'`,
      [thread],
    )
  ).rows[0]!.n;
/** The older WhatsApp auto-send, for a running AI job on the thread. */
async function legacySend(s: { thread: string; incoming: string; job: string }) {
  await db.query(`INSERT INTO ai_jobs VALUES ($1,$2,$3,$4,'running')`, [
    s.job,
    C,
    s.thread,
    s.incoming,
  ]);
  return (
    await db.query<{ mid: string | null }>("SELECT public.estim_prepare_auto_send($1) mid", [s.job])
  ).rows[0]!.mid;
}
/** The module: the snapshot the enqueue hook reads, then the reservation the worker makes. */
async function moduleSend(
  s: { thread: string; incoming: string; job: string },
  channel: "wa" | "email",
) {
  const lease = uuidAt("70000000");
  const snapshot = (
    await db.query<{ safe: boolean }>(
      "SELECT (public._estim_channel_autoreply_build_snapshot($1,$2,$3,$4)->>'draftSafe')::boolean safe",
      [s.job, C, s.thread, s.incoming],
    )
  ).rows[0]!.safe;
  if (channel === "email")
    await db.query(
      "INSERT INTO channel_autoreply_sender_proof(message_id,company_id,checked,status) VALUES ($1,$2,true,'verified')",
      [s.incoming, C],
    );
  await db.query(
    "INSERT INTO channel_autoreply_jobs(id,company_id,thread_id,trigger_message_id,status) VALUES ($1,$2,$3,$4,'sending')",
    [s.job, C, s.thread, s.incoming],
  );
  await db.query(
    "INSERT INTO channel_autoreply_leases(job_id,lease_token,lease_expires_at) VALUES ($1,$2,now()+interval '1 hour')",
    [s.job, lease],
  );
  const action = (
    await db.query<{ action: string }>(
      "SELECT public.estim_channel_autoreply_prepare_send($1,$2,$3)->>'action' action",
      [s.job, lease, s.incoming],
    )
  ).rows[0]!.action;
  return { snapshot, action };
}
const rule = async (
  confidence: string | null,
  text: string,
  attachments: string[] = [],
  light: boolean | null = null,
) =>
  (
    await db.query<{ reason: string | null }>(
      "SELECT public.estim_autoreply_block_reason($1::jsonb, $2, $3::jsonb, $4) reason",
      [
        confidence === null ? null : JSON.stringify({ confidence }),
        text,
        JSON.stringify(attachments),
        light,
      ],
    )
  ).rows[0]!.reason;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  for (const block of applied) await db.exec(block);
  await db.exec(`
    INSERT INTO companies VALUES ('${C}', true, true, '[]'), ('${C2}', true, false, '[]');
    INSERT INTO company_members VALUES ('${OWNER}','${C}','ägare'), ('${STAFF}','${C}','användare'), ('${OTHER}','${C2}','ägare');
  `);
}, 60_000);

describe("auto-reply price guard SQL", () => {
  it("is built from the functions the database has", async () => {
    expect(expected.size).toBe(3);
    expect(Object.fromEntries(await bodyChecksums())).toEqual(Object.fromEntries(expected));
  });

  it("ignores line endings, as production has the same functions with CRLF", async () => {
    const before = Object.fromEntries(await bodyChecksums());
    await db.exec(
      functionBlock(RUNTIME, "estim_channel_autoreply_prepare_send").replace(/\r?\n/g, "\r\n"),
    );
    const raw = await db.query<{ crlf: boolean }>(
      `SELECT position(chr(13) in prosrc) > 0 crlf FROM pg_proc WHERE oid = 'public.estim_channel_autoreply_prepare_send(uuid,uuid,uuid)'::regprocedure`,
    );
    expect(raw.rows[0]?.crlf).toBe(true);
    expect(Object.fromEntries(await bodyChecksums())).toEqual(before);
  });

  describe("once applied", () => {
    beforeAll(async () => {
      await db.exec(sql);
      await db.exec(sql);
    }, 60_000);

    it("changed exactly the three functions", async () => {
      const now = await bodyChecksums();
      expect([...now.keys()].sort()).toEqual([...expected.keys()].sort());
      for (const [name, body] of now) expect(body).not.toBe(expected.get(name));
    });

    it("the rule: an uncertain reply always stays, and a price stays unless light prices are on", async () => {
      expect(await rule(null, NO_PRICE, [], true)).toBe("confidence");
      expect(await rule(null, PRICE, [], true)).toBe("confidence");
      expect(await rule("låg", NO_PRICE, [], true)).toBe("confidence");
      expect(await rule("låg", PRICE, [], true)).toBe("confidence");
      expect(await rule("medel", NO_PRICE, [], false)).toBeNull();
      expect(await rule("medel", NO_PRICE, [], true)).toBeNull();
      expect(await rule("medel", PRICE, [], false)).toBe("price");
      expect(await rule("medel", PRICE, [], true)).toBe("price");
      expect(await rule("hög", NO_PRICE, [], false)).toBeNull();
      expect(await rule("hög", PRICE, [], false)).toBe("price");
      // No row means off.
      expect(await rule("hög", PRICE)).toBe("price");
      expect(await rule("hög", PRICE, [], true)).toBeNull();
    });

    it("the rule: an attached quote is a price, and a missing draft is uncertain", async () => {
      expect(await rule("hög", NO_PRICE, ["Offert #1011"], false)).toBe("price");
      expect(await rule("medel", NO_PRICE, ["Offert #1011"], true)).toBe("price");
      expect(await rule("hög", NO_PRICE, ["Offert #1011"], true)).toBeNull();
      expect(await rule("hög", NO_PRICE, ["prisuppskattning-1011.pdf"], false)).toBeNull();
      // A draft without text or attachments must not stop the callers that read a missing draft.
      await db.exec(
        `SELECT public.estim_autoreply_block_reason('{"confidence":"hög"}'::jsonb, NULL, NULL, NULL)`,
      );
    });

    it("the rule finds the amounts write-reply finds, and nothing else", async () => {
      const amounts = [
        "2 378 kr",
        "ca 2 378–2 781 kr inkl. moms",
        "1 200:-",
        "650 kronor",
        "2\u00a0378 kr",
        "2\u202f378 kr",
        "28900 kr",
        "1 200,50 kr",
        "500 KR",
        "ROT-avdraget är max 50 000 kr per person",
      ];
      const plain = [
        "11 kW laddbox",
        "momsen är 25 %",
        "Vi kan komma på tisdag kl 14",
        "2026-12-09",
        "Storgatan 14",
        "12 meter kabel",
        "Organisationsnummer 556677-8899",
        "Expeditionsavgiften är en kravgift",
      ];
      for (const text of amounts) expect(await rule("hög", text, [], false), text).toBe("price");
      for (const text of plain) expect(await rule("hög", text, [], false), text).toBeNull();
    });

    it("the older WhatsApp auto-send leaves a price for a person unless light prices are on", async () => {
      await allowLight("whatsapp", false);
      const off = await legacySend(
        await scenario({ channel: "wa", confidence: "hög", text: PRICE }),
      );
      expect(off).toBeNull();
      await allowLight("whatsapp", true);
      const on = await legacySend(
        await scenario({ channel: "wa", confidence: "hög", text: PRICE }),
      );
      expect(on).toMatch(/^[0-9a-f-]{36}$/);
      // Light prices never cover an uncertain interpretation.
      expect(
        await legacySend(await scenario({ channel: "wa", confidence: "medel", text: PRICE })),
      ).toBeNull();
      expect(
        await legacySend(await scenario({ channel: "wa", confidence: "låg", text: NO_PRICE })),
      ).toBeNull();
      expect(
        await legacySend(await scenario({ channel: "wa", confidence: null, text: NO_PRICE })),
      ).toBeNull();
      await allowLight("whatsapp", false);
      // Without a price, "medel" may still be sent.
      expect(
        await legacySend(await scenario({ channel: "wa", confidence: "medel", text: NO_PRICE })),
      ).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("the older WhatsApp auto-send treats an attached quote as a price", async () => {
      await allowLight("whatsapp", false);
      const off = await scenario({
        channel: "wa",
        confidence: "hög",
        text: NO_PRICE,
        attachments: ["Offert #1011"],
      });
      expect(await legacySend(off)).toBeNull();
      expect(await outgoing(off.thread)).toBe("0");
      await allowLight("whatsapp", true);
      const on = await scenario({
        channel: "wa",
        confidence: "hög",
        text: NO_PRICE,
        attachments: ["Offert #1011"],
      });
      expect(await legacySend(on)).toMatch(/^[0-9a-f-]{36}$/);
      expect(await outgoing(on.thread)).toBe("1");
    });

    it("the module: the snapshot and the reservation agree with the rule", async () => {
      await allowLight("email", false);
      const blocked = await scenario({ channel: "email", confidence: "hög", text: PRICE });
      expect(await moduleSend(blocked, "email")).toEqual({ snapshot: false, action: "draft" });
      expect(await outgoing(blocked.thread)).toBe("0");
      await allowLight("email", true);
      const sent = await scenario({ channel: "email", confidence: "hög", text: PRICE });
      expect(await moduleSend(sent, "email")).toEqual({ snapshot: true, action: "reserved" });
      expect(await outgoing(sent.thread)).toBe("1");
      const uncertain = await scenario({ channel: "email", confidence: "medel", text: PRICE });
      expect(await moduleSend(uncertain, "email")).toEqual({ snapshot: false, action: "draft" });
      const low = await scenario({ channel: "email", confidence: "låg", text: NO_PRICE });
      expect(await moduleSend(low, "email")).toEqual({ snapshot: false, action: "draft" });
      const easy = await scenario({ channel: "email", confidence: "medel", text: NO_PRICE });
      expect(await moduleSend(easy, "email")).toEqual({ snapshot: true, action: "reserved" });
    });

    it("the module: WhatsApp light prices are their own setting", async () => {
      await allowLight("whatsapp", false);
      await allowLight("email", true);
      const blocked = await scenario({ channel: "wa", confidence: "hög", text: PRICE });
      expect(await moduleSend(blocked, "wa")).toEqual({ snapshot: false, action: "draft" });
      await allowLight("whatsapp", true);
      const sent = await scenario({ channel: "wa", confidence: "hög", text: PRICE });
      expect(await moduleSend(sent, "wa")).toEqual({ snapshot: true, action: "reserved" });
    });

    it("a blocked draft stays an ordinary draft that a person can send as it is", async () => {
      await allowLight("email", false);
      const s = await scenario({ channel: "email", confidence: "låg", text: PRICE });
      await db.exec(`SET t.uid='${OWNER}';`);
      const mid = (
        await db.query<{ mid: string }>(`SELECT public.estim_prepare_send('${s.thread}') mid`)
      ).rows[0]!.mid;
      await db.exec("RESET t.uid;");
      expect(mid).toMatch(/^[0-9a-f-]{36}$/);
      expect(
        (
          await db.query<{ needs_review: boolean; warnings: string[] }>(
            "SELECT needs_review, warnings FROM drafts WHERE thread_id=$1",
            [s.thread],
          )
        ).rows[0],
      ).toEqual({ needs_review: false, warnings: [] });
    });

    it("company_autoreply_price is readable only inside the company and saved only by its owner", async () => {
      await allowLight("email", true);
      await db.exec(`SET t.uid='${OWNER}'; SET ROLE authenticated;`);
      const saved = (
        await db.query<{ light_prices: boolean }>(
          "SELECT light_prices FROM estim_save_channel_autoreply_price('whatsapp', true)",
        )
      ).rows[0];
      expect(saved).toEqual({ light_prices: true });
      expect(
        (
          await db.query<{ channel: string }>(
            "SELECT channel FROM company_autoreply_price ORDER BY channel",
          )
        ).rows,
      ).toEqual([{ channel: "email" }, { channel: "whatsapp" }]);
      await db.exec(`SET t.uid='${STAFF}';`);
      expect(
        (await db.query<{ n: string }>("SELECT count(*)::text n FROM company_autoreply_price"))
          .rows[0]!.n,
      ).toBe("2");
      expect(await err("SELECT estim_save_channel_autoreply_price('email', false)")).toContain(
        "not_owner",
      );
      expect(
        await err(
          `INSERT INTO company_autoreply_price(company_id,channel,light_prices) VALUES ('${C}','email',false)`,
        ),
      ).toContain("permission denied");
      await db.exec(`SET t.uid='${OTHER}';`);
      expect(
        (await db.query<{ n: string }>("SELECT count(*)::text n FROM company_autoreply_price"))
          .rows[0]!.n,
      ).toBe("0");
      await db.exec("SET ROLE anon;");
      expect(await err("SELECT * FROM company_autoreply_price")).toContain("permission denied");
      await db.exec("RESET ROLE; RESET t.uid;");
    });
  });

  describe("rolled back", () => {
    beforeAll(async () => {
      await db.exec(undo);
    }, 60_000);

    it("restores the three functions exactly and removes the new objects", async () => {
      expect(Object.fromEntries(await bodyChecksums())).toEqual(Object.fromEntries(expected));
      expect(
        (
          await db.query<{ n: string }>(
            "SELECT count(*)::text n FROM pg_proc WHERE proname IN ('estim_autoreply_block_reason','estim_save_channel_autoreply_price')",
          )
        ).rows[0]!.n,
      ).toBe("0");
      expect(
        (
          await db.query<{ n: string }>(
            "SELECT count(*)::text n FROM pg_class WHERE relname='company_autoreply_price'",
          )
        ).rows[0]!.n,
      ).toBe("0");
    });

    it("brings back the old behaviour: a price was sent automatically", async () => {
      const s = await scenario({ channel: "wa", confidence: "låg", text: PRICE });
      expect(await legacySend(s)).toMatch(/^[0-9a-f-]{36}$/);
      const e = await scenario({ channel: "email", confidence: "medel", text: PRICE });
      expect(await moduleSend(e, "email")).toEqual({ snapshot: true, action: "reserved" });
    });
  });
});
