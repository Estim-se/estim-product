// Replies after a company changed its mailbox (server flag MAILBOX_CHANGE_REPLY, off by default).
// The customer's mail lives only in the mailbox that received it, so the new mailbox cannot continue that mail thread.
// With the flag on, such a reply goes out as a new mail with the customer's text quoted and a short note about the new
// address, and the person who approved it is told. Pure: no Deno or Node APIs, so Deno and Vitest test the same code.

/** Only the exact value "true" turns the feature on. */
export function mailboxChangeReplyEnabled(flagValue: string | undefined | null): boolean {
  return flagValue === "true";
}

/**
 * Whether a refused threaded send may be tried again as a new mail. Unipile answers 400 provider/invalid_parameters
 * when the referenced mail belongs to another mailbox; nothing was sent, so one retry cannot duplicate the reply.
 * A 400 for any other reason fails the retry too and is reported as before.
 */
export function retryAsNewMail(status: number, errorType: string | null, hasReplyTo: boolean): boolean {
  return hasReplyTo && status === 400 && errorType?.toLowerCase() === "provider/invalid_parameters";
}

/** First paragraph of a reply that could not continue the customer's mail thread. */
export const NEW_ADDRESS_NOTE =
  "Obs: vi svarar från en ny e-postadress. Svara gärna direkt på det här mejlet, så kommer ditt svar rätt.";

export function withNewAddressNote(text: string): string {
  return `${NEW_ADDRESS_NOTE}\n\n${text}`;
}

/** Shown to the person who approved the reply. */
export const SENT_AS_NEW_NOTICE =
  "Svaret skickades som ett nytt mejl från er nuvarande e-postadress, eftersom kundens mejl kom in till en annan brevlåda.";

/* ---------- Context in the new mail ---------- */
// The customer sees a first mail from an unknown address, so it names the quote they already got (attached again when
// it fits) and quotes our latest reply under their own text.

const QUOTE_EACH_MAX = 700;

function svDayMonth(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("sv-SE", { day: "numeric", month: "long", timeZone: "Europe/Stockholm" });
}

/** One sentence about the quote sent earlier in this conversation. */
export function earlierQuoteLine(q: { quoteNr: string; prisform: "fast" | "ungefar"; sentAt: string; attached: boolean }): string {
  const what = q.prisform === "fast" ? "offert" : "prisuppskattning";
  const day = svDayMonth(q.sentAt);
  const nr = q.quoteNr.replace(/[\r\n]/g, " ").trim().slice(0, 40);
  return `Vi skickade tidigare ${what} #${nr}${day ? ` den ${day}` : ""} från vår förra adress.${q.attached ? " Den finns bifogad igen här." : ""}`;
}

/** The reply text of the new mail: the address note, the earlier quote (if any), then the reply itself. */
export function newMailReplyText(text: string, quoteLine?: string | null): string {
  return [NEW_ADDRESS_NOTE, ...(quoteLine ? [quoteLine] : []), text].join("\n\n");
}

const clip = (value: string) => {
  const t = value.replace(/\r\n/g, "\n").trim();
  return t.length > QUOTE_EACH_MAX ? `${t.slice(0, QUOTE_EACH_MAX).trimEnd()}…` : t;
};

/** What is quoted under the new mail: the customer's latest text and, when there is one, our latest sent reply. */
export function quotedContext(customerText: string | null | undefined, ourLastReply: string | null | undefined): string | null {
  const customer = typeof customerText === "string" ? clip(customerText) : "";
  const ours = typeof ourLastReply === "string" ? clip(ourLastReply) : "";
  if (!customer && !ours) return null;
  if (!ours) return customer;
  return `${customer ? `${customer}\n\n` : ""}Vårt senaste svar:\n${ours}`;
}

/** An earlier quote is offered again only while it is still the customer's current one. */
export function earlierQuoteStillCurrent(row: { decision: unknown; superseded_at: unknown }): boolean {
  return row.superseded_at == null && (row.decision === "pending" || row.decision === "accepted" || row.decision === "proceeded");
}

/* ---------- Known before sending (table message_mailboxes) ---------- */
// When the receiving mailbox of the customer's mail is stored, the change is known when the draft is written: the
// note and the sentence about the earlier quote are put into the draft, where a person can edit or remove them, and
// the send goes straight out as a new mail carrying exactly the approved text.

/** A mailbox address as stored (lower case, trimmed), or null when it cannot be one. */
export function normalizeMailbox(email: unknown): string | null {
  if (typeof email !== "string") return null;
  const e = email.trim().toLowerCase();
  return e.length >= 3 && e.length <= 320 && e.includes("@") ? e : null;
}

/** True only when both addresses are known and differ; an unknown address is treated exactly as before. */
export function mailboxChanged(received: unknown, current: unknown): boolean {
  const a = normalizeMailbox(received), b = normalizeMailbox(current);
  return a !== null && b !== null && a !== b;
}

/** The draft text with the new-address note (and the earlier-quote sentence) first; never added twice. */
export function draftWithNewAddress(text: string, quoteLine?: string | null): string {
  return text.includes(NEW_ADDRESS_NOTE) ? text : newMailReplyText(text, quoteLine);
}

/** Whether the approved text still names the earlier quote; only then is its PDF attached again. */
export function mentionsQuote(text: string, quoteNr: string): boolean {
  const nr = quoteNr.trim();
  return nr.length > 0 && new RegExp(`#${nr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(text);
}
