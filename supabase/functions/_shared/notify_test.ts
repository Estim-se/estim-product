// Run with:  deno test --allow-env supabase/functions/_shared/notify_test.ts
// notifyDraftReady and the bounded attachment downloads, against the fake database and a stubbed fetch.
function assert(v: unknown, msg = "assertion failed"): asserts v { if (!v) throw new Error(msg); }
function assertEquals(a: unknown, b: unknown, msg = "") { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${msg} expected ${y} but got ${x}`); }
async function assertRejects(fn: () => Promise<unknown>, includes: string) {
  try { await fn(); } catch (e) { assert(String((e as Error).message).includes(includes), `wrong error: ${(e as Error).message}`); return; }
  throw new Error("expected rejection");
}
import { asClient, FakeDb, type Row } from "./test-db.ts";
import { notifyDraftReady } from "./notify.ts";
import { CASE_CHOICE_WAIT } from "./case-reply.ts";
import { downloadAttachment as nylasDownload, MAX_ATTACHMENT_BYTES, readBounded } from "./nylas.ts";
import { downloadAttachment as unipileDownload } from "./unipile.ts";

const ENV = { APP_URL: "https://app.example", NYLAS_API_KEY: "DUMMY_nylas", UNIPILE_API_KEY: "DUMMY_unipile" };

async function withFetch(handler: (url: string, init?: RequestInit) => Response, fn: () => Promise<void>, vars: Record<string, string> = {}): Promise<void> {
  const all = { ...ENV, ...vars };
  const names = [...Object.keys(all), "NOTIFY_HOURLY_CAP", "NOTIFY_ENABLED"];
  const before = Object.fromEntries(names.map((n) => [n, Deno.env.get(n)]));
  const realFetch = globalThis.fetch;
  try {
    Deno.env.delete("NOTIFY_HOURLY_CAP"); Deno.env.delete("NOTIFY_ENABLED");
    for (const [k, v] of Object.entries(all)) Deno.env.set(k, v);
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => Promise.resolve(handler(String(input instanceof Request ? input.url : input), init))) as typeof fetch;
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    for (const n of names) { const v = before[n]; if (v === undefined) Deno.env.delete(n); else Deno.env.set(n, v); }
  }
}

/* ---------- 2b notifications ---------- */

function notifyDb(extra: Record<string, Row[]> = {}): FakeDb {
  const db = new FakeDb({
    tables: {
      email_connections: [{ company_id: "c1", grant_id: "g-1", email: "Info@Foretag.se", status: "active" }],
      drafts: [{ thread_id: "t1", company_id: "c1", text: "Utkast" }],
      companies: [{ id: "c1", name: "Firma" }],
      company_members: [{ company_id: "c1", user_id: "u1" }, { company_id: "c1", user_id: "u2" }],
      ...extra,
    },
  });
  db.users = { u1: "info@foretag.se", u2: "agare@foretag.se" }; // u1 signs in with the connected mailbox itself
  return db;
}
const sentTo = (bodies: string[]) => bodies.map((b) => (JSON.parse(b) as { to: { email: string }[] }).to[0]!.email);

Deno.test("notify: never to the company's own connected mailbox", async () => {
  const db = notifyDb();
  const bodies: string[] = [];
  await withFetch((url, init) => { bodies.push(String(init?.body)); assert(url.includes("/messages/send")); return Response.json({ data: { id: "s1" } }); },
    () => notifyDraftReady(asClient(db), "c1", "t1", "j1"));
  assertEquals(sentTo(bodies), ["agare@foretag.se"]);
});

Deno.test("notify: stops at NOTIFY_HOURLY_CAP notifications per company and hour", async () => {
  const now = new Date().toISOString(), old = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const sent = (n: number, at: string): Row[] => Array.from({ length: n }, (_, i) => ({ company_id: "c1", event: "Notis skickad", after: { key: `k${i}` }, created_at: at }));
  const cases: [Row[], Record<string, string>, number][] = [
    [sent(19, now), {}, 1], [sent(20, now), {}, 0], [sent(50, old), {}, 1], [sent(3, now), { NOTIFY_HOURLY_CAP: "3" }, 0], [sent(3, now), { NOTIFY_HOURLY_CAP: "" }, 1],
  ];
  for (const [rows, vars, expect] of cases) {
    const db = notifyDb({ audit_log: rows });
    let sends = 0;
    await withFetch(() => { sends++; return Response.json({ data: { id: "s1" } }); }, () => notifyDraftReady(asClient(db), "c1", "t1", "j1"), vars);
    assertEquals(sends, expect, `${rows.length} ${JSON.stringify(vars)}`);
  }
  const failing = notifyDb();
  failing.fail(".gte(created_at");
  let sends = 0;
  await withFetch(() => { sends++; return Response.json({ data: { id: "s1" } }); }, () => notifyDraftReady(asClient(failing), "c1", "t1", "j1"));
  assertEquals(sends, 0);
});

/* ---------- 2a bounded downloads ---------- */

/** A body streamed in 1 MB chunks that counts how much was actually pulled. */
function streamed(totalBytes: number, headers: Record<string, string> = {}) {
  let pulled = 0;
  const chunk = new Uint8Array(1024 * 1024);
  const body = new ReadableStream<Uint8Array>({
    pull(c) { if (pulled >= totalBytes) { c.close(); return; } const n = Math.min(chunk.length, totalBytes - pulled); pulled += n; c.enqueue(chunk.slice(0, n)); },
  });
  return { response: new Response(body, { headers }), pulled: () => pulled };
}

Deno.test("readBounded: responses too; a stream larger than the limit and a lying content-length are cut", async () => {
  assertEquals((await readBounded(new Response("abc"), 3))?.length, 3);
  assertEquals(await readBounded(new Response("abcd"), 3), null);
  assertEquals(await readBounded(new Response("abc", { headers: { "content-length": "99" } }), 10), null);
  const big = streamed(50 * 1024 * 1024);
  assertEquals(await readBounded(big.response, MAX_ATTACHMENT_BYTES), null);
  assert(big.pulled() <= MAX_ATTACHMENT_BYTES + 2 * 1024 * 1024, `read ${big.pulled()} bytes`);
  const liar = streamed(30 * 1024 * 1024, { "content-length": "100" });
  assertEquals(await readBounded(liar.response, MAX_ATTACHMENT_BYTES), null);
  assert(liar.pulled() <= MAX_ATTACHMENT_BYTES + 2 * 1024 * 1024, `read ${liar.pulled()} bytes`);
});

Deno.test("attachments: both providers keep at most 10 MB, raw or as base64 JSON", async () => {
  const ok = new Uint8Array(1000).fill(7);
  await withFetch(() => new Response(ok), async () => {
    assertEquals((await nylasDownload("g", "m", "a")).length, 1000);
    assertEquals((await unipileDownload("acc_1", "m", "a")).length, 1000);
  });
  await withFetch(() => streamed(MAX_ATTACHMENT_BYTES + 1).response, async () => {
    await assertRejects(() => nylasDownload("g", "m", "a"), "attachment_too_large");
    await assertRejects(() => unipileDownload("acc_1", "m", "a"), "attachment_too_large");
  });
  await withFetch(() => streamed(40 * 1024 * 1024, { "content-length": "10" }).response, async () => {
    await assertRejects(() => nylasDownload("g", "m", "a"), "attachment_too_large");
  });
  // base64 JSON: small is decoded; a decoded size above 10 MB, or a JSON above 14 MB, is refused
  const b64 = (bytes: number) => "A".repeat(Math.ceil(bytes / 3) * 4); // "AAAA" decodes to 3 zero bytes
  await withFetch(() => Response.json({ content: btoa("hej") }), async () => assertEquals((await unipileDownload("acc_1", "m", "a")).length, 3));
  await withFetch(() => Response.json({ content: b64(MAX_ATTACHMENT_BYTES + 3) }), () => assertRejects(() => unipileDownload("acc_1", "m", "a"), "attachment_too_large"));
  await withFetch(() => Response.json({ content: b64(12 * 1024 * 1024) }), () => assertRejects(() => unipileDownload("acc_1", "m", "a"), "attachment_too_large"));
  await withFetch(() => Response.json({ nope: 1 }), () => assertRejects(() => unipileDownload("acc_1", "m", "a"), "unipile_attachment_format"));
  await withFetch(() => new Response("x", { status: 404 }), () => assertRejects(() => unipileDownload("acc_1", "m", "a"), "unipile_attachment_404"));
});

/* ---------- INBOX_NOTIFY: the inbox worker sends the one notice ---------- */

Deno.test("notify: silent while INBOX_NOTIFY=true and the inbox worker's heartbeat is fresh", async () => {
  const fresh = new Date(Date.now() - 60_000).toISOString(), stale = new Date(Date.now() - 6 * 60_000).toISOString();
  const cases: [Record<string, string>, Row[], number][] = [
    [{ INBOX_NOTIFY: "true" }, [{ id: true, last_run_at: fresh }], 0], // worker running: it sends the notice
    [{ INBOX_NOTIFY: "true" }, [{ id: true, last_run_at: stale }], 1], // schedule stopped: today's notice comes back
    [{ INBOX_NOTIFY: "true" }, [], 1], // SQL applied, never ran
    [{ INBOX_NOTIFY: "false" }, [{ id: true, last_run_at: fresh }], 1], // flag off: unchanged
  ];
  for (const [vars, beat, expected] of cases) {
    const db = notifyDb({ inbox_notify_heartbeat: beat });
    const bodies: string[] = [];
    await withFetch((_url, init) => { bodies.push(String(init?.body)); return Response.json({ data: { id: "s1" } }); },
      () => notifyDraftReady(asClient(db), "c1", "t1", "j1"), vars);
    assertEquals(bodies.length, expected, `${JSON.stringify(vars)} ${JSON.stringify(beat)}`);
  }
});

/* ---------- price gap (PRICE_GAP_BOX) ---------- */

Deno.test("notify: price gap notice only when PRICE_GAP_BOX covers email and the empty draft is the price box", async () => {
  const gapDraft = (over: Row = {}): Row[] => [{ thread_id: "t1", company_id: "c1", text: "", warnings: ["Pris saknas: Installation av vägguttag"], edited: false, ...over }];
  const run = async (drafts: Row[], vars: Record<string, string>, opts?: { kind?: "form_quarantine" }) => {
    const db = notifyDb({ drafts });
    const bodies: string[] = [];
    const names = ["PRICE_GAP_BOX"];
    const before = Deno.env.get("PRICE_GAP_BOX");
    Deno.env.delete("PRICE_GAP_BOX");
    try {
      await withFetch((_url, init) => { bodies.push(String(init?.body)); return Response.json({ data: { id: "s1" } }); },
        () => notifyDraftReady(asClient(db), "c1", "t1", "j1", opts), vars);
    } finally { for (const n of names) { if (before === undefined) Deno.env.delete(n); else Deno.env.set(n, before); } }
    return { db, mails: bodies.map((b) => JSON.parse(b) as { subject: string; body: string }) };
  };
  const SUBJECT = "estim efterfrågar ett pris för att kunna svara på en förfrågan";

  // Flag unset, off or WhatsApp only: an empty draft sends nothing and the draft read is the old one.
  for (const vars of [{}, { PRICE_GAP_BOX: "off" }, { PRICE_GAP_BOX: "whatsapp" }] as Record<string, string>[]) {
    const r = await run(gapDraft(), vars);
    assertEquals(r.mails.length, 0, JSON.stringify(vars));
    assert(r.db.calls.some((c) => c.startsWith("drafts.select(text)")), "old draft read");
  }
  // A real draft keeps today's notice with the flag on.
  const ready = await run([{ thread_id: "t1", company_id: "c1", text: "Utkast", warnings: [], edited: false }], { PRICE_GAP_BOX: "email" });
  assertEquals(ready.mails.map((m) => m.subject), ["Nytt svarsutkast väntar på dig"]);

  for (const flag of ["email", "email,whatsapp"]) {
    const r = await run(gapDraft(), { PRICE_GAP_BOX: flag });
    assertEquals(r.mails.map((m) => m.subject), [SUBJECT], flag);
    const html = r.mails[0]!.body;
    assert(html.includes('href="https://app.example/inkorg?konversation=t1&amp;pris=1"'), "button opens the conversation");
    assert(html.includes(">Lägg till pris<"), "button label");
    assert(!html.includes("vägguttag"), "no item names or customer text in the legacy notice");
    const event = r.db.tables["audit_log"]!.find((a) => a["event"] === "Notis skickad")!;
    assertEquals((event["after"] as Row)["kind"], "price_gap");
  }
  // Not the price box: touched by a person, no saved name, or a sender held for approval.
  assertEquals((await run(gapDraft({ edited: true }), { PRICE_GAP_BOX: "email" })).mails.length, 0);
  assertEquals((await run(gapDraft({ warnings: ["Kontrollera adressen"] }), { PRICE_GAP_BOX: "email" })).mails.length, 0);
  assertEquals((await run(gapDraft(), { PRICE_GAP_BOX: "email" }, { kind: "form_quarantine" })).mails.length, 0);
});

/* ---------- price choice (QUOTE_KEEP_EDITS) ---------- */

Deno.test("notify: price choice notice only when QUOTE_KEEP_EDITS covers email and the empty draft is the choice box", async () => {
  const conflict = { name: "Golvvärme", hand: { t: "Golvvärme (Ej i prislista)", typ: "arbete", q: 1, u: "st", p: 900, rot: false },
    list: [{ t: "Golvvärme", typ: "arbete", q: 2, u: "h", p: 500, rot: true }, { t: "Golvvärme · material", typ: "material", q: 1, u: "st", p: 250, rot: false }] };
  const choiceDraft = (over: Row = {}): Row[] => [{ thread_id: "t1", company_id: "c1", text: "", warnings: ["Välj pris: Golvvärme"], edited: false, ...over }];
  const run = async (drafts: Row[], vars: Record<string, string>, threads: Row[] = [{ id: "t1", company_id: "c1", interpretation: { price_conflicts: [conflict] } }]) => {
    const db = notifyDb({ drafts, threads });
    const bodies: string[] = [];
    const before = { QUOTE_KEEP_EDITS: Deno.env.get("QUOTE_KEEP_EDITS"), PRICE_GAP_BOX: Deno.env.get("PRICE_GAP_BOX") };
    Deno.env.delete("QUOTE_KEEP_EDITS"); Deno.env.delete("PRICE_GAP_BOX");
    try {
      await withFetch((_url, init) => { bodies.push(String(init?.body)); return Response.json({ data: { id: "s1" } }); },
        () => notifyDraftReady(asClient(db), "c1", "t1", "j1"), vars);
    } finally { for (const [n, v] of Object.entries(before)) { if (v === undefined) Deno.env.delete(n); else Deno.env.set(n, v); } }
    return { db, mails: bodies.map((b) => JSON.parse(b) as { subject: string; body: string }) };
  };
  const SUBJECT = "estim behöver veta vilket pris som gäller för att kunna svara på en förfrågan";

  // Flag unset, off or WhatsApp only: an empty draft sends nothing and the draft read is the old one.
  for (const vars of [{}, { QUOTE_KEEP_EDITS: "off" }, { QUOTE_KEEP_EDITS: "whatsapp" }] as Record<string, string>[]) {
    const r = await run(choiceDraft(), vars);
    assertEquals(r.mails.length, 0, JSON.stringify(vars));
    assert(r.db.calls.some((c) => c.startsWith("drafts.select(text)")), "old draft read");
  }
  // A real draft keeps today's notice with the flag on.
  const ready = await run([{ thread_id: "t1", company_id: "c1", text: "Utkast", warnings: [], edited: false }], { QUOTE_KEEP_EDITS: "email" });
  assertEquals(ready.mails.map((m) => m.subject), ["Nytt svarsutkast väntar på dig"]);

  const r = await run(choiceDraft(), { QUOTE_KEEP_EDITS: "email" });
  assertEquals(r.mails.map((m) => m.subject), [SUBJECT]);
  const html = r.mails[0]!.body;
  assert(html.includes('href="https://app.example/inkorg?konversation=t1"'), "link opens the conversation");
  assert(html.includes("Golvvärme"), "names the item");
  assert(html.includes("Ditt pris (1 st x 900 kr): 900 kr"), "the person's price");
  assert(html.includes("Prislistan (2 tim x 500 kr + material 250 kr): 1 250 kr"), "the price list's price");
  const event = r.db.tables["audit_log"]!.find((a) => a["event"] === "Notis skickad")!;
  assertEquals((event["after"] as Row)["kind"], "price_choice");

  // The interpretation cannot be read: the notice still goes out, without prices.
  const bare = await run(choiceDraft(), { QUOTE_KEEP_EDITS: "email" }, []);
  assertEquals(bare.mails.map((m) => m.subject), [SUBJECT]);
  assert(!bare.mails[0]!.body.includes("Ditt pris ("), "no prices without the interpretation");
  // Not the choice box: touched by a person or no saved name. A missing price comes first when both flags are on.
  assertEquals((await run(choiceDraft({ edited: true }), { QUOTE_KEEP_EDITS: "email" })).mails.length, 0);
  assertEquals((await run(choiceDraft({ warnings: ["Kontrollera adressen"] }), { QUOTE_KEEP_EDITS: "email" })).mails.length, 0);
  const both = await run(choiceDraft({ warnings: ["Pris saknas: Dimmer", "Välj pris: Golvvärme"] }), { QUOTE_KEEP_EDITS: "email", PRICE_GAP_BOX: "email" });
  assertEquals(both.mails.map((m) => m.subject), ["estim efterfrågar ett pris för att kunna svara på en förfrågan"]);
});

/* ---------- case choice (CASES) ---------- */

Deno.test("notify: case choice notice only when CASES covers email and the empty draft is the choice box", async () => {
  const choiceDraft = (over: Row = {}): Row[] => [{ thread_id: "t1", company_id: "c1", text: "", warnings: [CASE_CHOICE_WAIT], edited: false, ...over }];
  const run = async (drafts: Row[], vars: Record<string, string>, opts?: { kind?: "form_quarantine" }) => {
    const db = notifyDb({ drafts });
    const bodies: string[] = [];
    const before = { CASES: Deno.env.get("CASES"), PRICE_GAP_BOX: Deno.env.get("PRICE_GAP_BOX") };
    Deno.env.delete("CASES"); Deno.env.delete("PRICE_GAP_BOX");
    try {
      await withFetch((_url, init) => { bodies.push(String(init?.body)); return Response.json({ data: { id: "s1" } }); },
        () => notifyDraftReady(asClient(db), "c1", "t1", "j1", opts), vars);
    } finally { for (const [n, v] of Object.entries(before)) { if (v === undefined) Deno.env.delete(n); else Deno.env.set(n, v); } }
    return { db, mails: bodies.map((b) => JSON.parse(b) as { subject: string; body: string }) };
  };
  const SUBJECT = "Välj hur ett nytt jobb ska hanteras i estim";

  // Flag unset, off or WhatsApp only: an empty draft sends nothing and the draft read is the old one.
  for (const vars of [{}, { CASES: "off" }, { CASES: "whatsapp" }] as Record<string, string>[]) {
    const r = await run(choiceDraft(), vars);
    assertEquals(r.mails.length, 0, JSON.stringify(vars));
    assert(r.db.calls.some((c) => c.startsWith("drafts.select(text)")), "old draft read");
  }
  // A real draft keeps today's notice with the flag on.
  const ready = await run([{ thread_id: "t1", company_id: "c1", text: "Utkast", warnings: [], edited: false }], { CASES: "email" });
  assertEquals(ready.mails.map((m) => m.subject), ["Nytt svarsutkast väntar på dig"]);

  for (const flag of ["email", "email,whatsapp"]) {
    const r = await run(choiceDraft(), { CASES: flag });
    assertEquals(r.mails.map((m) => m.subject), [SUBJECT], flag);
    const html = r.mails[0]!.body;
    assert(html.includes('href="https://app.example/inkorg?konversation=t1"'), "link opens the conversation");
    assert(html.includes(">Öppna och välj<"), "button label");
    assert(html.includes("Lägg i samma offert, Eget ärende eller Fråga kunden."), "names the three choices");
    const event = r.db.tables["audit_log"]!.find((a) => a["event"] === "Notis skickad")!;
    assertEquals((event["after"] as Row)["kind"], "case_choice");
  }
  // Not the choice box: touched by a person, another warning, or form quarantine. Case choice comes ahead of price gap.
  assertEquals((await run(choiceDraft({ edited: true }), { CASES: "email" })).mails.length, 0);
  assertEquals((await run(choiceDraft({ warnings: ["Kontrollera adressen"] }), { CASES: "email" })).mails.length, 0);
  assertEquals((await run(choiceDraft(), { CASES: "email" }, { kind: "form_quarantine" })).mails.length, 0);
  const both = await run(choiceDraft({ warnings: [CASE_CHOICE_WAIT, "Pris saknas: Dimmer"] }), { CASES: "email", PRICE_GAP_BOX: "email" });
  assertEquals(both.mails.map((m) => m.subject), [SUBJECT]);
});

Deno.test("notify: IP_NOTIFY_RULES covering email follows the inbox worker's rules", async () => {
  const run = async (drafts: Row[], vars: Record<string, string>, extra: Record<string, Row[]> = {}) => {
    const db = notifyDb({ drafts, ...extra });
    const bodies: string[] = [];
    const before = Deno.env.get("IP_NOTIFY_RULES");
    Deno.env.delete("IP_NOTIFY_RULES");
    try {
      await withFetch((_url, init) => { bodies.push(String(init?.body)); return Response.json({ data: { id: "s1" } }); },
        () => notifyDraftReady(asClient(db), "c1", "t1", "j1"), vars);
    } finally { if (before === undefined) Deno.env.delete("IP_NOTIFY_RULES"); else Deno.env.set("IP_NOTIFY_RULES", before); }
    return { db, mails: bodies.map((b) => JSON.parse(b) as { subject: string; body: string }) };
  };
  const draft = (over: Row = {}): Row[] => [{ thread_id: "t1", company_id: "c1", text: "Utkast", warnings: [], edited: false, ...over }];
  const queued = (mode: string): Record<string, Row[]> => ({
    channel_autoreply_jobs: [{ company_id: "c1", thread_id: "t1", status: "pending", due_at: "2026-12-08T13:30:00.000Z" }],
    company_channel_autoreply: [{ company_id: "c1", channel: "email", mode }],
  });

  // Unset, off or WhatsApp only: exactly today's calls and notice, also with a person's draft or a queued reply.
  const today = await run(draft({ edited: true }), {}, queued("always"));
  for (const vars of [{ IP_NOTIFY_RULES: "off" }, { IP_NOTIFY_RULES: "whatsapp" }] as Record<string, string>[]) {
    const r = await run(draft({ edited: true }), vars, queued("always"));
    const calls = (c: string[]) => c.map((x) => x.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "T"));
    assertEquals(calls(r.db.calls), calls(today.db.calls), JSON.stringify(vars));
    assertEquals(r.mails, today.mails, JSON.stringify(vars));
  }
  assertEquals(today.mails.map((m) => m.subject), ["Nytt svarsutkast väntar på dig"]);

  const on = { IP_NOTIFY_RULES: "email" };
  // Sent once, right after the AI: never skipped for a person's kept draft or a queued reply (both may need a person).
  assertEquals((await run(draft({ edited: true }), on)).mails.length, 1, "a person's kept draft is still announced");
  for (const mode of ["always", "deadline"]) {
    const r = await run(draft(), on, queued(mode));
    assertEquals(r.mails.length, 1, mode);
    assert(r.mails[0]!.body.includes("estim svarar automatiskt den 8 dec kl 14:30 om ingen har svarat."), `${mode} note with its date`);
  }
  const deadline = await run(draft(), on, queued("deadline"));
  assert(!deadline.mails[0]!.body.includes("Inget har skickats"), "no 'Inget har skickats' when a reply is queued");
  assert(deadline.mails[0]!.body.includes('href="https://app.example/inkorg?konversation=t1"'), "button opens the conversation");
  const ask = await run(draft({ text: "", warnings: ["Gör ni detta: Solceller"] }), on);
  assertEquals(ask.mails.map((m) => m.subject), ["Gör ni detta? Svara i estim så att AI:n kan fortsätta"]);
  assert(!ask.mails[0]!.body.includes("Solceller"), "no work names or customer text");
  assertEquals(((ask.db.tables["audit_log"]!.find((a) => a["event"] === "Notis skickad")!)["after"] as Row)["kind"], "job_ask");
});
