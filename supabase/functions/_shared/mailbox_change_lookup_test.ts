// Run with:  deno test supabase/functions/_shared/mailbox_change_lookup_test.ts
// MAILBOX_CHANGE_REPLY with the table message_mailboxes: the draft gets the note only when the receiving mailbox is
// known and differs from the connected one; anything unknown or failing leaves the draft exactly as written.
import { draftTextForMailboxChange, latestMailCameToOtherMailbox, receivedMailbox, recordReceivedMailbox } from "./mailbox-change-lookup.ts";
import { draftWithNewAddress, mailboxChanged, mentionsQuote, NEW_ADDRESS_NOTE, normalizeMailbox } from "./mailbox-change-reply.ts";

function assertEquals(a: unknown, b: unknown, msg = "") { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${msg} expected ${y} but got ${x}`); }

type Row = Record<string, unknown>;
/** A tiny stand-in for the Supabase client: eq filters, newest first, one row. `broken` tables answer with an error. */
function fakeDb(tables: Record<string, Row[]>, broken: string[] = []) {
  const inserted: Record<string, Row[]> = {};
  return {
    inserted,
    from(table: string) {
      const filters: [string, unknown][] = [];
      let sort: string | null = null;
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        order: (c: string) => { sort = c; return q; },
        limit: () => q,
        maybeSingle: () => {
          if (broken.includes(table)) return Promise.resolve({ data: null, error: { message: "relation does not exist" } });
          let rows = (tables[table] ?? []).filter((r) => filters.every(([c, v]) => r[c] === v));
          if (sort) { const s = sort; rows = [...rows].sort((a, b) => String(b[s]).localeCompare(String(a[s]))); }
          return Promise.resolve({ data: rows[0] ?? null, error: null });
        },
        insert: (row: Row) => {
          if (broken.includes(table)) return Promise.resolve({ error: { message: "relation does not exist" } });
          (inserted[table] ??= []).push(row);
          return Promise.resolve({ error: null });
        },
      };
      return q;
    },
  };
}

const C = "c1", T = "t1";
const tables = (mailbox: string | null, quotes: Row[] = []) => ({
  messages: [
    { id: "m-old", company_id: C, thread_id: T, from: "kund", channel: "email", sent_at: "2026-12-09T10:00:00Z" },
    { id: "m-new", company_id: C, thread_id: T, from: "kund", channel: "email", sent_at: "2026-12-10T10:25:00Z" },
  ],
  message_mailboxes: mailbox ? [{ message_id: "m-new", company_id: C, mailbox_email: mailbox }] : [],
  sent_quotes: quotes,
});
const now = () => Promise.resolve("Ny@Firma.se");
const draft = (db: ReturnType<typeof fakeDb>, carriesQuote = false, currentMailbox: () => Promise<unknown> = now) =>
  draftTextForMailboxChange(db, { companyId: C, threadId: T, text: "Hej Anna!", carriesQuote, currentMailbox });

Deno.test("addresses are compared in lower case and an unknown one never counts as a change", () => {
  assertEquals(normalizeMailbox("  Info@Firma.SE "), "info@firma.se");
  assertEquals([normalizeMailbox(null), normalizeMailbox(""), normalizeMailbox("ingen-adress")], [null, null, null]);
  assertEquals(mailboxChanged("gammal@firma.se", "NY@firma.se"), true);
  assertEquals(mailboxChanged("ny@firma.se", " NY@firma.se"), false);
  assertEquals([mailboxChanged(null, "ny@firma.se"), mailboxChanged("gammal@firma.se", null)], [false, false]);
});

Deno.test("the receiving mailbox is stored in lower case; an invalid address or a missing table saves nothing", async () => {
  const db = fakeDb({});
  assertEquals(await recordReceivedMailbox(db, C, "m1", " Info@Firma.se "), true);
  assertEquals(db.inserted["message_mailboxes"], [{ message_id: "m1", company_id: C, mailbox_email: "info@firma.se" }]);
  assertEquals(await recordReceivedMailbox(db, C, "m2", null), false);
  assertEquals(await recordReceivedMailbox(fakeDb({}, ["message_mailboxes"]), C, "m1", "info@firma.se"), false);
  assertEquals(await receivedMailbox(fakeDb({}, ["message_mailboxes"]), C, "m1"), null);
});

Deno.test("the draft gets the new-address note when the latest customer mail came in to another mailbox", async () => {
  assertEquals(await draft(fakeDb(tables("gammal@firma.se"))), `${NEW_ADDRESS_NOTE}\n\nHej Anna!`);
  assertEquals(await latestMailCameToOtherMailbox(fakeDb(tables("gammal@firma.se")), C, T, now), true);
});

Deno.test("same mailbox, unknown mailbox, no connected mailbox or a failed read: the draft is unchanged", async () => {
  assertEquals(await draft(fakeDb(tables("ny@firma.se"))), "Hej Anna!");
  assertEquals(await draft(fakeDb(tables(null))), "Hej Anna!");
  assertEquals(await draft(fakeDb(tables("gammal@firma.se")), false, () => Promise.resolve(null)), "Hej Anna!");
  assertEquals(await draft(fakeDb(tables("gammal@firma.se"), ["message_mailboxes"])), "Hej Anna!");
  assertEquals(await draft(fakeDb(tables("gammal@firma.se")), false, () => Promise.reject(new Error("down"))), "Hej Anna!");
});

Deno.test("the earlier quote is named without promising an attachment, and only while it is still current", async () => {
  const quote = (over: Row = {}) => [{ company_id: C, thread_id: T, quote_nr: "1001", prisform: "fast", created_at: "2026-12-10T10:26:44Z", decision: "pending", superseded_at: null, ...over }];
  assertEquals(
    await draft(fakeDb(tables("gammal@firma.se", quote()))),
    `${NEW_ADDRESS_NOTE}\n\nVi skickade tidigare offert #1001 den 10 december från vår förra adress.\n\nHej Anna!`,
  );
  assertEquals(await draft(fakeDb(tables("gammal@firma.se", quote({ decision: "withdrawn" })))), `${NEW_ADDRESS_NOTE}\n\nHej Anna!`);
  assertEquals(await draft(fakeDb(tables("gammal@firma.se", quote({ superseded_at: "2026-12-10T11:00:00Z" })))), `${NEW_ADDRESS_NOTE}\n\nHej Anna!`);
  // The reply carries its own quote: the earlier one is not named.
  assertEquals(await draft(fakeDb(tables("gammal@firma.se", quote())), true), `${NEW_ADDRESS_NOTE}\n\nHej Anna!`);
  // The quote read fails: the note alone.
  assertEquals(await draft(fakeDb(tables("gammal@firma.se", quote()), ["sent_quotes"])), `${NEW_ADDRESS_NOTE}\n\nHej Anna!`);
});

Deno.test("the note is never added twice, and the PDF follows only while the text still names the quote", () => {
  const once = draftWithNewAddress("Hej!", null);
  assertEquals(draftWithNewAddress(once, null), once);
  assertEquals(mentionsQuote("Vi skickade tidigare offert #1001 den 10 december.", "1001"), true);
  assertEquals(mentionsQuote("Vi skickade offert #10011.", "1001"), false);
  assertEquals(mentionsQuote("Hej Anna!", "1001"), false);
  assertEquals(mentionsQuote("Offert #1001", ""), false);
});
