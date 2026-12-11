// Run with:  deno test --allow-env supabase/functions/_shared/mail_quote_refs_test.ts
// The database lookup behind EMAIL_QUOTE_TRIM (mail-quote-refs.ts) on the fake database: whatever the lookup does,
// receivedMailText returns a text, and it returns today's text unless the quoted history is confirmed against a mail
// this company sent. Synthetic data only; no network.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.119.0";
import { FakeDb, type Row } from "./test-db.ts";
import { extractReplyCandidates, parseThreadHeaders } from "./mail-identity.ts";
import { receivedMailText } from "./mail-quote-refs.ts";

function assertEquals(a: unknown, b: unknown) {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`expected ${y} but got ${x}`);
}
function assert(v: unknown, msg = "assertion failed"): asserts v {
  if (!v) throw new Error(msg);
}

const TODAY = "TODAY'S TEXT"; // what mailText stored before this module existed; passed in by the webhook
const SENT = "Hej Test! Vi kan komma på tisdag eller torsdag. Vilken dag passar dig bäst? Mvh Bygg AB";
const HEADERS = [{ name: "In-Reply-To", value: "<sent-1@bygg.example>" }];
const SENT_ID = extractReplyCandidates(parseThreadHeaders(HEADERS))[0]!;
// A Gmail reply quoting the mail above, written by the company mailbox.
const BODY =
  `<div dir="ltr">Tisdag passar bra.</div><br><div class="gmail_quote"><div class="gmail_attr">` +
  `Den fre 11 dec. 2026 kl 10:29 skrev Bygg AB &lt;info@bygg.example&gt;:<br></div>` +
  `<blockquote class="gmail_quote"><p>${SENT}</p></blockquote></div>`;

const sentMessage = (companyId: string, threadId: string): Row => ({
  id: `m-${companyId}`, company_id: companyId, thread_id: threadId, channel: "email", from: "vv", text: SENT,
  rfc_message_id: SENT_ID, provider_message_id: `p-${companyId}`,
  sent_at: "2026-12-11T09:29:00Z", created_at: "2026-12-11T09:29:00Z",
});

async function receive(db: FakeDb, flag: string | null, companyId = "c1"): Promise<string> {
  if (flag === null) Deno.env.delete("EMAIL_QUOTE_TRIM");
  else Deno.env.set("EMAIL_QUOTE_TRIM", flag);
  try {
    return await receivedMailText(db as unknown as SupabaseClient, {
      companyId, body: BODY, legacy: TODAY, headers: HEADERS, mailbox: "info@bygg.example",
      subject: "Re: Fråga om tid", max: 8000, tag: "test",
    });
  } finally {
    Deno.env.delete("EMAIL_QUOTE_TRIM");
  }
}

Deno.test("control: a quote of a mail this company sent is confirmed and cut", async () => {
  const db = new FakeDb({ tables: { messages: [sentMessage("c1", "t1")], sent_quotes: [] } });
  assertEquals(await receive(db, "true"), "Tisdag passar bra.");
});

Deno.test("flag unset or shadow: today's text; unset reads nothing", async () => {
  const db = new FakeDb({ tables: { messages: [sentMessage("c1", "t1")], sent_quotes: [] } });
  assertEquals(await receive(db, null), TODAY);
  assertEquals(db.calls.length, 0);
  assertEquals(await receive(db, "false"), TODAY);
  assertEquals(db.calls.length, 0);
  assertEquals(await receive(db, "shadow"), TODAY);
  assert(db.calls.length > 0, "shadow runs the lookup");
});

Deno.test("a) the lookup fails: the mail is still received and today's text is stored", async () => {
  // The id lookup fails.
  let db = new FakeDb({ tables: { messages: [sentMessage("c1", "t1")], sent_quotes: [] } });
  db.fail("messages.select(thread_id)");
  assertEquals(await receive(db, "true"), TODAY);
  // The conversation read fails after a match.
  db = new FakeDb({ tables: { messages: [sentMessage("c1", "t1")], sent_quotes: [] } });
  db.fail("messages.select(id,from,text)");
  assertEquals(await receive(db, "true"), TODAY);
  // The quote lookup fails: a plain reply is still confirmed without it, nothing is thrown.
  db = new FakeDb({ tables: { messages: [sentMessage("c1", "t1")], sent_quotes: [] } });
  db.fail("sent_quotes.select");
  assertEquals(await receive(db, "true"), "Tisdag passar bra.");
  // The client itself throws.
  const broken = { from() { throw new Error("down"); } } as unknown as FakeDb;
  assertEquals(await receive(broken, "true"), TODAY);
});

Deno.test("b) the lookup returns nothing: today's text is stored", async () => {
  // No message carries the id.
  let db = new FakeDb({ tables: { messages: [], sent_quotes: [] } });
  assertEquals(await receive(db, "true"), TODAY);
  // The id matches a conversation whose sent mail has another text: nothing confirms the quote.
  db = new FakeDb({ tables: { messages: [{ ...sentMessage("c1", "t1"), text: "Ett helt annat svar." }], sent_quotes: [] } });
  assertEquals(await receive(db, "true"), TODAY);
  // The id matches two conversations: no single conversation to compare with.
  db = new FakeDb({ tables: { messages: [sentMessage("c1", "t1"), { ...sentMessage("c1", "t2"), id: "m-2" }], sent_quotes: [] } });
  assertEquals(await receive(db, "true"), TODAY);
});

Deno.test("c) an rfc_message_id of another company never matches: today's text is stored", async () => {
  const db = new FakeDb({ tables: { messages: [sentMessage("c2", "t9")], sent_quotes: [] } });
  assertEquals(await receive(db, "true", "c1"), TODAY);
  // Every read is limited to the receiving company, and the other company's conversation is never read.
  assert(db.calls.length > 0);
  for (const call of db.calls) assert(call.includes('.eq(company_id,c1)'), `not company-scoped: ${call}`);
  assert(!db.calls.some((c) => c.includes("t9")), "another company's conversation was read");
  // The same rows do match for their own company (so the test above can fail).
  assertEquals(await receive(db, "true", "c2"), "Tisdag passar bra.");
});
