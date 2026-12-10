// Database reads and the one write behind MAILBOX_CHANGE_REPLY's table message_mailboxes (docs/channels/message-mailbox.sql).
// Every function here is optional context: a missing table, a failed read or an unknown address answers "not known",
// and the caller then behaves exactly as it did before the table existed. Nothing here throws.
import { draftWithNewAddress, earlierQuoteLine, earlierQuoteStillCurrent, mailboxChanged, normalizeMailbox } from "./mailbox-change-reply.ts";

// deno-lint-ignore no-explicit-any
type Db = { from: (table: string) => any };

/** Records which of the company's mailboxes received a stored mail. Returns false when nothing was saved. */
export async function recordReceivedMailbox(db: Db, companyId: string, messageId: string, mailboxEmail: unknown): Promise<boolean> {
  const email = normalizeMailbox(mailboxEmail);
  if (!email) return false;
  try {
    const saved = await db.from("message_mailboxes").insert({ message_id: messageId, company_id: companyId, mailbox_email: email });
    return !saved.error;
  } catch {
    return false;
  }
}

/** The mailbox that received this mail, or null when it is not known. */
export async function receivedMailbox(db: Db, companyId: string, messageId: string): Promise<string | null> {
  try {
    const row = await db.from("message_mailboxes").select("mailbox_email").eq("company_id", companyId).eq("message_id", messageId).maybeSingle();
    return row.error ? null : normalizeMailbox(row.data?.mailbox_email);
  } catch {
    return null;
  }
}

/** Whether the customer's latest mail in the conversation came in to another mailbox than the connected one. */
export async function latestMailCameToOtherMailbox(db: Db, companyId: string, threadId: string, currentMailbox: () => Promise<unknown>): Promise<boolean> {
  try {
    const parent = await db.from("messages").select("id").eq("company_id", companyId).eq("thread_id", threadId).eq("from", "kund")
      .eq("channel", "email").order("sent_at", { ascending: false }).limit(1).maybeSingle();
    const id = parent.error ? null : parent.data?.id;
    if (typeof id !== "string") return false;
    const received = await receivedMailbox(db, companyId, id);
    if (!received) return false;
    return mailboxChanged(received, await currentMailbox());
  } catch {
    return false;
  }
}

/**
 * The text an e-mail draft is saved with: unchanged unless the customer's latest mail came in to another mailbox, then
 * with the new-address note first and, when the reply carries no quote of its own, one sentence naming the quote the
 * customer already got. The person approving sees and can edit or remove both.
 */
export async function draftTextForMailboxChange(
  db: Db,
  args: { companyId: string; threadId: string; text: string; carriesQuote: boolean; currentMailbox: () => Promise<unknown> },
): Promise<string> {
  if (!(await latestMailCameToOtherMailbox(db, args.companyId, args.threadId, args.currentMailbox))) return args.text;
  let line: string | null = null;
  if (!args.carriesQuote) {
    try {
      const q = await db.from("sent_quotes").select("quote_nr,prisform,created_at,decision,superseded_at").eq("company_id", args.companyId)
        .eq("thread_id", args.threadId).order("created_at", { ascending: false }).limit(1).maybeSingle();
      const row = q.error ? null : q.data;
      if (row && typeof row.quote_nr === "string" && (row.prisform === "fast" || row.prisform === "ungefar") && earlierQuoteStillCurrent(row)) {
        // No promise of an attachment here: the PDF is attached again at send time only if it can be read then.
        line = earlierQuoteLine({ quoteNr: row.quote_nr, prisform: row.prisform, sentAt: String(row.created_at ?? ""), attached: false });
      }
    } catch { /* the note alone */ }
  }
  return draftWithNewAddress(args.text, line);
}
