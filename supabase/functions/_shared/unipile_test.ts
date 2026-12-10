// Run with:  deno test --allow-env supabase/functions/_shared/unipile_test.ts
// No network: only the pure parts of the Unipile client are tested.
function assert(v: unknown, msg = "assertion failed"): asserts v { if (!v) throw new Error(msg); }
function assertFalse(v: unknown) { assert(!v, "expected false"); }
function assertEquals(a: unknown, b: unknown) { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`expected ${y} but got ${x}`); }
function assertThrows(fn: () => unknown, includes: string) {
  try { fn(); } catch (e) { assert(String((e as Error).message).includes(includes), `wrong error: ${(e as Error).message}`); return; }
  throw new Error("expected an error");
}
import {
  accountEventOf, authLinkBody, bounceEventOf, emailEventOf, isNonInboxFolder, isUnipileAccount, mapProvider, normalizeMessageId, parseAccount, parseEmail,
  parseEvent, parseUnipileErrorType, sendEmail, shouldHandleEmailEvent, UnipileSendError, verifyUnipileSignature, inboxFolderId, parseFolders, resolveOutlookInbox, type MailFolder,
} from "./unipile.ts";
import { sendFailureReason } from "./email-send-error.ts";
import { activeProvider, providerOf } from "./mail-provider.ts";
import { shouldSkip } from "./nylas.ts";

const secret = "DUMMY_unipile_secret";
const enc = new TextEncoder();
const STATE = "a".repeat(64);

async function sign(t: number, body: Uint8Array, key = secret): Promise<string> {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signed = new Uint8Array([...enc.encode(`${t}.`), ...body]);
  const hex = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", k, signed as BufferSource))).map((b) => b.toString(16).padStart(2, "0")).join("");
  return `t=${t},v0=${hex}`;
}

Deno.test("signature: accepts the signed timestamp and body, rejects tampering, wrong secret, old or missing timestamps", async () => {
  const now = 1_800_000_000, body = enc.encode('{"type":"email.new"}');
  const header = await sign(now, body);
  assert(await verifyUnipileSignature(body, header, secret, now));
  assert(await verifyUnipileSignature(body, header, secret, now + 299));
  assertFalse(await verifyUnipileSignature(body, header, secret, now + 301)); // replayed later
  assertFalse(await verifyUnipileSignature(enc.encode('{"type":"x"}'), header, secret, now));
  assertFalse(await verifyUnipileSignature(body, header, "other", now));
  assertFalse(await verifyUnipileSignature(body, header.replace(/^t=\d+/, `t=${now + 1}`), secret, now)); // timestamp is signed too
  assertFalse(await verifyUnipileSignature(body, "v0=abc", secret, now));
  assertFalse(await verifyUnipileSignature(body, null, secret, now));
  assertFalse(await verifyUnipileSignature(body, header, "", now));
  // several v0 values (secret rotation): one valid is enough
  assert(await verifyUnipileSignature(body, `${header},v0=${"0".repeat(64)}`, secret, now));
});

Deno.test("event envelope and pointers", () => {
  const e = parseEvent({ id: "evt_1", type: "email.new", account_id: "acc_123", account_provider: "google", payload: { folder_id: "INBOX", email: { id: "em_1", folders: ["INBOX"] } } });
  assertEquals(e.accountId, "acc_123");
  assertEquals(e.provider, "google");
  assertEquals(emailEventOf(e.payload), { emailId: "em_1", folders: ["INBOX"], folderId: "INBOX" });
  assertEquals(parseEvent({ type: "email.new", account_id: "not-an-account" }).accountId, null);
  assertThrows(() => parseEvent("nope"), "invalid_event");
  assertThrows(() => parseEvent({ account_id: "acc_1" }), "invalid_type");
  assertEquals(emailEventOf({}), null);
});

Deno.test("account events carry only our own well-formed state", () => {
  assertEquals(accountEventOf({ account: { id: "acc_9" }, state: STATE }), { accountId: "acc_9", state: STATE });
  assertEquals(accountEventOf({ account: { id: "acc_9" }, state: "short" }), { accountId: "acc_9", state: null });
  assertEquals(accountEventOf({ account: { id: "x" }, state: STATE }), null);
  assertEquals(accountEventOf({}), null);
});

Deno.test("auth links ask for mail permissions only, also when reconnecting", () => {
  const base = { state: STATE, redirectUri: "https://app.example/epost-klar", now: 0, minutes: 30 };
  const fresh = authLinkBody({ ...base, provider: "microsoft" });
  assertEquals(fresh.providers, "outlook");
  assertEquals(fresh.expires_on, "1970-01-01T00:30:00.000Z");
  assertEquals(authLinkBody(base).providers, ["google", "outlook"]); // never IMAP or other providers
  const again = authLinkBody({ ...base, provider: "google", reconnectAccountId: "acc_9" });
  assertEquals(again.account_id, "acc_9");
  assertEquals("providers" in again, false);
  for (const body of [fresh, again]) {
    const config = body.config as { google: { oauth_scope: string[] }; outlook: { oauth_scope: string[] } };
    const all = [...config.google.oauth_scope, ...config.outlook.oauth_scope].join(" ");
    assertFalse(/calendar|Calendars|gmail\.modify|contacts/i.test(all));
    assert(config.google.oauth_scope.includes("email"));
    assert(config.google.oauth_scope.includes("https://www.googleapis.com/auth/gmail.readonly"));
    assert(config.google.oauth_scope.includes("https://www.googleapis.com/auth/gmail.send"));
    // Microsoft: "Mail.Send alone is insufficient" (Unipile adds openid/offline_access itself and rejects them here)
    assert(["User.Read", "Mail.ReadWrite", "Mail.Send"].every((s) => config.outlook.oauth_scope.includes(s)));
  }
});

Deno.test("accounts: provider mapping and the mailbox address come from Unipile", () => {
  assertEquals(mapProvider("google"), "google");
  assertEquals(mapProvider("outlook"), "microsoft");
  assertEquals(mapProvider("imap"), "imap");
  assertEquals(mapProvider("whatsapp"), null);
  assertEquals(parseAccount({ provider: "outlook", name: "Info@Foretag.se", status: "running" }), { email: "info@foretag.se", provider: "microsoft", status: "running" });
  // shape of a real Gmail account (2026-11-25): the address is in user_id
  assertEquals(parseAccount({ object: "Account", user_id: "Anna@Example.com", id: "acc_1", status: "running", provider: "google" }), { email: "anna@example.com", provider: "google", status: "running" });
  assertEquals(parseAccount({ provider: "google", user_id: "not-an-email", name: "anna@example.com" }).email, "anna@example.com");
  assertThrows(() => parseAccount({ provider: "linkedin", name: "x@y.se" }), "unipile_unsupported_account");
  assertThrows(() => parseAccount({ provider: "google", name: "Anna Andersson" }), "unipile_no_email");
});

Deno.test("email parsing maps v2 fields to the shared message shape", () => {
  const m = parseEmail({
    id: "em_1", thread_id: "th_1", subject: "Offert", date: "2026-11-24T10:00:00Z",
    from: [{ email: " kund@example.com ", display_name: "Kund" }], to: [{ email: "info@foretag.se" }], cc: "oops",
    body: "<p>Hej</p>", body_plain: "Hej", headers: [{ name: "List-Id", value: "z" }, { value: "no name" }],
    attachments: [
      { type: "file", id: "at_1", filename: "ritning.pdf", mimetype: "application/pdf", file_size: 1200, is_inline: false },
      { type: "img", id: "at_2", mimetype: "image/jpeg", is_inline: true },
      { type: "audio", id: "at_3", mimetype: "audio/ogg" },
    ],
  });
  assertEquals(m.from, [{ name: "Kund", email: "kund@example.com" }]);
  assertEquals(m.cc, []);
  assertEquals(m.date, Date.parse("2026-11-24T10:00:00Z") / 1000);
  assertEquals(m.body, "<p>Hej</p>");
  assertEquals(m.headers.length, 1);
  assertEquals(m.attachments, [
    { id: "at_1", filename: "ritning.pdf", content_type: "application/pdf", size: 1200, is_inline: false },
    { id: "at_2", filename: "bild.jpeg", content_type: "image/jpeg", size: 0, is_inline: true },
  ]);
  assertEquals(parseEmail({ id: "em_2", body: "", body_plain: "Bara text" }).body, "Bara text");
  // real Gmail attachment ids are long tokens and must be kept whole
  const longId = "ANGjdJ8" + "x".repeat(397);
  assertEquals(parseEmail({ id: "em_4", attachments: [{ type: "file", id: longId, filename: "test.pdf", mimetype: "application/pdf", file_size: 13264 }] }).attachments[0]?.id, longId);
  assertThrows(() => parseEmail({ id: "" }), "invalid_id");
});

Deno.test("sent, draft and spam folders never become requests, and own mail is skipped", () => {
  assert(isNonInboxFolder(["SENT"])); assert(isNonInboxFolder(["INBOX", "SPAM"])); assertFalse(isNonInboxFolder(["INBOX", "Label_5"]));
  // Gmail sends one email.new per label for the same mail (seen 2026-11-25): only the INBOX one is handled
  const labels = ["IMPORTANT", "CATEGORY_PERSONAL", "INBOX"];
  assertEquals(["INBOX", "IMPORTANT", "CATEGORY_PERSONAL"].map((folderId) => shouldHandleEmailEvent("google", { folders: labels, folderId })), [true, false, false]);
  assertFalse(shouldHandleEmailEvent("google", { folders: ["SENT"], folderId: "SENT" }));
  // Outlook without a known Inbox id (lookup failed / no INBOX role): every event is handled, as before
  assert(shouldHandleEmailEvent("microsoft", { folders: ["AAMkAD"], folderId: "AAMkAD" }));
  assert(shouldHandleEmailEvent(null, { folders: [], folderId: null }));
  const own = parseEmail({ id: "em_3", from: [{ email: "info@foretag.se" }], to: [{ email: "kund@example.com" }] });
  assertEquals(shouldSkip(own, "info@foretag.se"), "own_message");
});

Deno.test("bounces point at the Message-ID of our reply, ordinary mail does not", () => {
  assertEquals(normalizeMessageId("<CA+HPZ=ab@mail.gmail.com>"), "CA+HPZ=ab@mail.gmail.com");
  assertEquals(normalizeMessageId(" CA+HPZ=ab@mail.gmail.com "), "CA+HPZ=ab@mail.gmail.com");
  assertEquals(normalizeMessageId("not an id"), null);
  assertEquals(normalizeMessageId(42), null);
  // the email.new.bounce event as Unipile really sends it (2026-11-25): no email object, email_id is our Message-ID
  const event = {
    reason: "The email account that you tried to reach does not exist.", addresses: "finns-inte@example.com", type: "action_not_taken",
    code: 550, error_persistence: "permanent", email_id: "<CA+HPZ=ab@mail.gmail.com>", date: "Tue, 24 Nov 2026 16:08:07 -0800 (PST)",
  };
  assertEquals(bounceEventOf(event), "CA+HPZ=ab@mail.gmail.com");
  assertEquals(bounceEventOf({ ...event, error_persistence: "transient" }), null);
  assertEquals(bounceEventOf({ code: 550 }), null);
  // the bounce MAIL (also a "delayed" report, which looks the same) never marks anything and never becomes a request:
  // headers as in a real Gmail report (2026-11-25)
  const report = parseEmail({
    id: "em_b", from: [{ email: "mailer-daemon@googlemail.com" }], to: [{ email: "info@foretag.se" }],
    headers: [
      { name: "Subject", value: "Delivery Status Notification (Delay)" },
      { name: "Content-Type", value: 'multipart/report; boundary="x"; report-type=delivery-status' },
      { name: "Auto-Submitted", value: "auto-replied" },
      { name: "In-Reply-To", value: "<CA+HPZ=ab@mail.gmail.com>" },
    ],
  });
  assertEquals(shouldSkip(report, "info@foretag.se"), "automated_sender");
});

Deno.test("provider routing: connections keep their provider, new ones follow EMAIL_PROVIDER", () => {
  assert(isUnipileAccount("acc_AbC-1")); assertFalse(isUnipileAccount("3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90")); assertFalse(isUnipileAccount(null));
  assertEquals(providerOf("acc_1"), "unipile");
  assertEquals(providerOf("3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90"), "nylas");
  const before = Deno.env.get("EMAIL_PROVIDER");
  try {
    Deno.env.delete("EMAIL_PROVIDER"); assertEquals(activeProvider(), "nylas");
    Deno.env.set("EMAIL_PROVIDER", " Unipile "); assertEquals(activeProvider(), "unipile");
  } finally { if (before === undefined) Deno.env.delete("EMAIL_PROVIDER"); else Deno.env.set("EMAIL_PROVIDER", before); }
});

/* ---------- Step 7: Outlook folders ---------- */

// Shape of the real Outlook trial account (2026-11-25, Swedish mailbox): ids shortened, roles as returned.
const OUTLOOK_FOLDERS = { object: "EmailFolderList", data: [
  { object: "EmailFolder", id: "AQMk-arkiv", name: "Arkiv", role: "ARCHIVE", parent_id: "AQMk-root", total_count: 0, unread_count: 0 },
  { object: "EmailFolder", id: "AQMk-inkorg", name: "Inkorg", role: "INBOX", parent_id: "AQMk-root", total_count: 3, unread_count: 1 },
  { object: "EmailFolder", id: "AQMk-skickat", name: "Skickat", role: "SENT", parent_id: "AQMk-root", total_count: 3, unread_count: 0 },
  { object: "EmailFolder", id: "AQMk-skrap", name: "Skräppost", role: "SPAM", parent_id: "AQMk-root", total_count: 0, unread_count: 0 },
  { object: "EmailFolder", id: "AQMk-historik", name: "Konversationshistorik", parent_id: "AQMk-root", total_count: 0, unread_count: 0 },
] };

Deno.test("outlook folders: the Inbox is found by role, never by name", () => {
  const { folders, nextCursor } = parseFolders(OUTLOOK_FOLDERS);
  assertEquals(nextCursor, null);
  assertEquals(folders.map((f) => f.role), ["ARCHIVE", "INBOX", "SENT", "SPAM", null]);
  assertEquals(inboxFolderId(folders), "AQMk-inkorg");
  assertEquals(inboxFolderId(folders.filter((f) => f.role !== "INBOX")), null); // no Inbox role
  assertEquals(inboxFolderId([...folders, { id: "x", name: "Inbox", role: "INBOX" }]), null); // not exactly one
  assertEquals(inboxFolderId([{ id: "y", name: "Inbox", role: null }]), null); // a folder named Inbox is not enough
  assertThrows(() => parseFolders({ items: [] }), "unipile_invalid_folders");
});

Deno.test("outlook folders: only the Inbox becomes a request (Junk, Sent, other folders never)", () => {
  const inbox = "AQMk-inkorg";
  assert(shouldHandleEmailEvent("microsoft", { folders: [inbox], folderId: inbox }, inbox));
  assertFalse(shouldHandleEmailEvent("microsoft", { folders: ["AQMk-skrap"], folderId: "AQMk-skrap" }, inbox)); // Junk
  assertFalse(shouldHandleEmailEvent("microsoft", { folders: ["AQMk-skickat"], folderId: "AQMk-skickat" }, inbox)); // own mail, also from an alias
  assertFalse(shouldHandleEmailEvent("microsoft", { folders: ["AQMk-arkiv"], folderId: "AQMk-arkiv" }, inbox));
  // the event's folder_id decides; without it the mail's own folders
  assertFalse(shouldHandleEmailEvent("microsoft", { folders: [inbox], folderId: "AQMk-skrap" }, inbox));
  assert(shouldHandleEmailEvent("microsoft", { folders: [inbox], folderId: null }, inbox));
  assertFalse(shouldHandleEmailEvent("microsoft", { folders: ["AQMk-skrap"], folderId: null }, inbox));
  // Gmail is unchanged by an inbox id
  assert(shouldHandleEmailEvent("google", { folders: ["INBOX"], folderId: "INBOX" }, inbox));
});

Deno.test("outlook folders: looked up once per cache; a failed lookup is reported, not cached", async () => {
  const cache = new Map<string, string | null>();
  let calls = 0;
  const list = (_: string): Promise<MailFolder[]> => { calls++; return Promise.resolve(parseFolders(OUTLOOK_FOLDERS).folders); };
  assertEquals(await resolveOutlookInbox(cache, "acc_1", list), "AQMk-inkorg");
  assertEquals(await resolveOutlookInbox(cache, "acc_1", list), "AQMk-inkorg");
  assertEquals(calls, 1);
  const failing = (_: string): Promise<MailFolder[]> => Promise.reject(new Error("unipile_folders_503"));
  assertEquals(await resolveOutlookInbox(cache, "acc_2", failing), "error");
  assertEquals(cache.has("acc_2"), false);
  assertEquals(await resolveOutlookInbox(cache, "acc_3", () => Promise.resolve([])), null);
});

Deno.test("sendEmail: retries once without reply_to_provider_id and uses fallbackHtml when original email is missing (404)", async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetcher = (_path: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    if (bodies.length === 1) {
      return Promise.resolve(
        Response.json(
          { object: "Error", type: "provider/resource_not_found", message: "Message not found" },
          { status: 404 },
        ),
      );
    }
    return Promise.resolve(Response.json({ id: "em_sent", message_id: "<reply-1@foretag.se>" }));
  };
  const id = await sendEmail(
    {
      accountId: "acc_company",
      to: { email: "kund@example.com", name: "Kund" },
      subject: "Re: Offert",
      html: "<p>Hej</p>",
      fallbackHtml: "<p>Hej</p><blockquote>Kundens fråga</blockquote>",
      replyToId: "old-nylas-id",
    },
    fetcher,
  );
  assertEquals(id, "reply-1@foretag.se");
  assertEquals(bodies.length, 2);
  assertEquals(bodies[0]?.reply_to_provider_id, "old-nylas-id");
  assertEquals(bodies[0]?.html, "<p>Hej</p>");
  assertEquals("reply_to_provider_id" in (bodies[1] ?? {}), false);
  assertEquals(bodies[1]?.html, "<p>Hej</p><blockquote>Kundens fråga</blockquote>");
});

Deno.test("sendEmail: a mail from another mailbox (400 invalid_parameters) goes out as a new mail only when asked to", async () => {
  const refuse = () => Response.json({ type: "provider/invalid_parameters", detail: "secret kund@example.com" }, { status: 400 });
  const args = {
    accountId: "acc_new",
    to: { email: "kund@example.com" },
    subject: "Re: Offert",
    html: "<p>Hej</p>",
    fallbackHtml: "<p>Ny adress</p><p>Hej</p>",
    replyToId: "id-in-old-mailbox",
  };
  // Off (default): one call, reported as before.
  let offCalls = 0;
  let offErr: unknown;
  try {
    await sendEmail(args, () => { offCalls++; return Promise.resolve(refuse()); });
  } catch (e) {
    offErr = e;
  }
  assertEquals(offCalls, 1);
  assert(offErr instanceof UnipileSendError);
  assertEquals(sendFailureReason(offErr), "send_rejected");

  // On: one retry without the thread link, with the fallback text, and the caller is told.
  const bodies: Record<string, unknown>[] = [];
  let asNew = 0;
  const id = await sendEmail(
    { ...args, newMailOnInvalidReply: true, onSentAsNew: () => { asNew++; } },
    (_path: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return Promise.resolve(bodies.length === 1 ? refuse() : Response.json({ id: "em_new", message_id: "<new-1@foretag.se>" }));
    },
  );
  assertEquals(id, "new-1@foretag.se");
  assertEquals(bodies.length, 2);
  assertEquals(bodies[0]?.reply_to_provider_id, "id-in-old-mailbox");
  assertEquals("reply_to_provider_id" in (bodies[1] ?? {}), false);
  assertEquals(bodies[1]?.html, "<p>Ny adress</p><p>Hej</p>");
  assertEquals(asNew, 1);

  // On, but the retry is refused too (the 400 had another cause): still reported as rejected, never as sent.
  let failCalls = 0;
  let failErr: unknown;
  let failAsNew = 0;
  try {
    await sendEmail({ ...args, newMailOnInvalidReply: true, onSentAsNew: () => { failAsNew++; } }, () => { failCalls++; return Promise.resolve(refuse()); });
  } catch (e) {
    failErr = e;
  }
  assertEquals(failCalls, 2);
  assertEquals(failAsNew, 0);
  assertEquals(sendFailureReason(failErr), "send_rejected");
});

Deno.test("sendEmail: the new mail's text and attachments are prepared only when the retry happens", async () => {
  const pdf = { filename: "Offert-1001.pdf", contentType: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]) };
  const base = { accountId: "acc_new", to: { email: "kund@example.com" }, subject: "Re: Offert", html: "<p>Hej</p>", fallbackHtml: "<p>Enkel</p>", replyToId: "old-id", newMailOnInvalidReply: true };
  let prepared = 0;
  const prepareFallback = () => { prepared++; return Promise.resolve({ html: "<p>Med sammanhang</p>", attachments: [pdf] }); };

  // Threaded send works: nothing is prepared.
  await sendEmail({ ...base, prepareFallback }, () => Promise.resolve(Response.json({ id: "em_ok", message_id: "<ok@foretag.se>" })));
  assertEquals(prepared, 0);

  // Thread link refused: the retry carries the prepared text and the extra attachment, without the thread link.
  const sent: (BodyInit | null | undefined)[] = [];
  await sendEmail({ ...base, prepareFallback }, (_path: string, init?: RequestInit) => {
    sent.push(init?.body);
    return Promise.resolve(sent.length === 1
      ? Response.json({ type: "provider/invalid_parameters" }, { status: 400 })
      : Response.json({ id: "em_new", message_id: "<new@foretag.se>" }));
  });
  assertEquals(prepared, 1);
  const form = sent[1];
  assert(form instanceof FormData);
  assertEquals(form.get("html"), "<p>Med sammanhang</p>");
  assertEquals(form.has("reply_to_provider_id"), false);
  assertEquals((form.get("attachments[0]") as File).name, "Offert-1001.pdf");

  // Preparing fails: the simple fallback text is used and the reply still goes out.
  const bodies: Record<string, unknown>[] = [];
  await sendEmail({ ...base, prepareFallback: () => Promise.reject(new Error("storage down")) }, (_path: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return Promise.resolve(bodies.length === 1
      ? Response.json({ type: "provider/invalid_parameters" }, { status: 400 })
      : Response.json({ id: "em_new2", message_id: "<new2@foretag.se>" }));
  });
  assertEquals(bodies[1]?.html, "<p>Enkel</p>");
});

Deno.test("sendEmail: normal threaded reply never sends fallbackHtml", async () => {
  const bodies: Record<string, unknown>[] = [];
  const id = await sendEmail(
    {
      accountId: "acc_company",
      to: { email: "kund@example.com" },
      subject: "Re: Offert",
      html: "<p>Hej</p>",
      fallbackHtml: "<p>Hej</p><blockquote>Bara vid fallback</blockquote>",
      replyToId: "valid-id",
    },
    (_path: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return Promise.resolve(Response.json({ id: "em_ok", message_id: "<ok@foretag.se>" }));
    },
  );
  assertEquals(id, "ok@foretag.se");
  assertEquals(bodies.length, 1);
  assertEquals(bodies[0]?.html, "<p>Hej</p>");
  assertEquals(bodies[0]?.reply_to_provider_id, "valid-id");
});

Deno.test("sendEmail: logs/throws Unipile error type when account itself is 404 or non-404 fails", async () => {
  let calls = 0;
  const accountGone = () => {
    calls++;
    return Promise.resolve(
      Response.json(
        { object: "Error", type: "api/resource_not_found", detail: "Account acc_old not found for kund@example.com" },
        { status: 404 },
      ),
    );
  };
  let caught: unknown;
  try {
    await sendEmail(
      { accountId: "acc_old", to: { email: "kund@example.com" }, subject: "Re: Hej", html: "<p>Hej</p>", replyToId: "msg_1" },
      accountGone,
    );
  } catch (e) {
    caught = e;
  }
  assertEquals(calls, 2);
  assert(caught instanceof UnipileSendError);
  assertEquals(caught.status, 404);
  assertEquals(caught.errorType, "api/resource_not_found");
  assertEquals(caught.message, "unipile_send_404:api/resource_not_found");
  assertEquals(sendFailureReason(caught), "mailbox_reconnect_required");

  // Non-404 errors never retry and still preserve safe error type without leaking response prose
  let serverCalls = 0;
  let serverErr: unknown;
  try {
    await sendEmail(
      { accountId: "acc_1", to: { email: "kund@example.com" }, subject: "Re: Hej", html: "<p>Hej</p>", replyToId: "msg_1" },
      () => {
        serverCalls++;
        return Promise.resolve(
          Response.json({ type: "errors/provider_error", detail: "secret kund@example.com" }, { status: 502 }),
        );
      },
    );
  } catch (e) {
    serverErr = e;
  }
  assertEquals(serverCalls, 1);
  assert(serverErr instanceof UnipileSendError);
  assertEquals(serverErr.message, "unipile_send_502:errors/provider_error");
  assertEquals(sendFailureReason(serverErr), "send_failed");
});

Deno.test("parseUnipileErrorType accepts structured codes only and drops prose or PII", () => {
  assertEquals(parseUnipileErrorType({ type: "provider/resource_not_found" }), "provider/resource_not_found");
  assertEquals(parseUnipileErrorType({ type: "api/resource_not_found" }), "api/resource_not_found");
  assertEquals(parseUnipileErrorType({ type: "Message for kund@example.com failed" }), null);
  assertEquals(parseUnipileErrorType({ type: "https://unipile.com/errors/404" }), null);
  assertEquals(parseUnipileErrorType("not-an-object"), null);
});

Deno.test("sendEmail: sends multipart FormData when attachments are present and enforces requireProviderId", async () => {
  let seenBody: BodyInit | null | undefined;
  const id = await sendEmail(
    {
      accountId: "acc_1",
      to: { email: "kund@example.com", name: "Kund" },
      subject: "Re: Försäkring",
      html: "<p>Här kommer beviset.</p>",
      replyToId: "msg_1",
      attachments: [{ filename: "bevis.pdf", contentType: "application/pdf", bytes: new Uint8Array([1, 2, 3]) }],
      requireProviderId: true,
    },
    (_path: string, init?: RequestInit) => {
      seenBody = init?.body;
      return Promise.resolve(Response.json({ id: "em_att_1" }));
    },
  );
  assertEquals(id, "em_att_1");
  assert(seenBody instanceof FormData);

  let missingErr: unknown;
  try {
    await sendEmail(
      {
        accountId: "acc_1",
        to: { email: "kund@example.com" },
        subject: "Re: Hej",
        html: "<p>Hej</p>",
        requireProviderId: true,
      },
      () => Promise.resolve(Response.json({})),
    );
  } catch (e) {
    missingErr = e;
  }
  assert(missingErr instanceof UnipileSendError);
  assertEquals(missingErr.errorType, "missing_provider_id");
});
