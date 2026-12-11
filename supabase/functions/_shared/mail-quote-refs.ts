// Wiring for the reply-trimming engine (mail-quote-v2.ts), behind the Edge flag EMAIL_QUOTE_TRIM.
// Unset: returns today's text without reading anything. "shadow": stores today's text and logs what the new rule
// would have done (rule name and lengths only). "true": stores the new rule's text (see receivedReplyText).
// Any failed read or thrown error gives today's text: receiving a mail never depends on this module.
// Never log mail text, subjects or addresses from here.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.119.0";
import { extractReplyCandidates, type MailHeader, parseThreadHeaders } from "./mail-identity.ts";
import { renderHtml, renderHtmlWithQuote } from "./mail-format.ts";
import { type QuoteEmailCardSnapshot, renderQuoteCardEmailHtml } from "./quote-email-card.ts";
import {
  isForwardSubject,
  quoteTrimMode,
  receivedReplyText,
  replyHtmlToText,
  trimEmailReply,
} from "./mail-quote-v2.ts";

const MAX_OUTGOING = 10;
const MAX_THREAD_ROWS = 40;
const MAX_STORED = 20;
/** Stands in for the customer's portal link: links are ignored by the comparison, the button's words are not. */
const PORTAL_PLACEHOLDER = "https://example.invalid/offert/0";

export interface QuoteComparison {
  threadMatched: boolean;
  texts: string[];
  /** A read failed: nothing is known, so today's text is stored. */
  failed: boolean;
}
const NONE: QuoteComparison = { threadMatched: false, texts: [], failed: false };
const FAILED: QuoteComparison = { threadMatched: false, texts: [], failed: true };

interface ThreadRow { id: string; from: string; text: string | null }

/**
 * The mails we sent in the one conversation this mail answers (In-Reply-To/References against our stored ids),
 * rebuilt the way email-send builds them: plain reply, reply with the customer's mail quoted, and the quote card
 * with and without the portal button, plus the customer's own stored messages. No match or several conversations:
 * nothing to compare with. A failed read: `failed`, and the caller stores today's text.
 */
export async function loadQuoteComparison(
  db: SupabaseClient,
  companyId: string,
  headers: MailHeader[],
): Promise<QuoteComparison> {
  const ids = extractReplyCandidates(parseThreadHeaders(headers));
  if (!ids.length) return NONE;
  const [byRfc, byProvider] = await Promise.all([
    db.from("messages").select("thread_id").eq("company_id", companyId).eq("channel", "email")
      .in("rfc_message_id", ids).limit(50),
    db.from("messages").select("thread_id").eq("company_id", companyId).eq("channel", "email")
      .in("from", ["vv", "ai"]).in("provider_message_id", ids).limit(50),
  ]);
  if (byRfc.error || byProvider.error) return FAILED;
  const threads = new Set<string>();
  for (const r of [...(byRfc.data ?? []), ...(byProvider.data ?? [])]) {
    const t = (r as { thread_id?: unknown }).thread_id;
    if (typeof t === "string") threads.add(t);
  }
  if (threads.size !== 1) return NONE;
  const threadId = [...threads][0]!;

  const rows = await db.from("messages").select("id,from,text").eq("company_id", companyId)
    .eq("thread_id", threadId).eq("channel", "email")
    .order("sent_at", { ascending: false }).order("created_at", { ascending: false }).limit(MAX_THREAD_ROWS);
  if (rows.error) return FAILED;
  const newestFirst = (rows.data ?? []) as ThreadRow[];
  const outgoing = newestFirst.filter((m) => m.from === "vv" || m.from === "ai").slice(0, MAX_OUTGOING);
  if (!outgoing.length) return { threadMatched: true, texts: [], failed: false };

  const snapshots = new Map<string, QuoteEmailCardSnapshot>();
  const quotes = await db.from("sent_quotes").select("message_id,snapshot").eq("company_id", companyId)
    .in("message_id", outgoing.map((m) => m.id));
  // A failed or missing sent_quotes read only means quote-card mails cannot be confirmed, so they are kept whole.
  if (!quotes.error) {
    for (const q of (quotes.data ?? []) as { message_id?: unknown; snapshot?: unknown }[]) {
      if (typeof q.message_id === "string" && q.snapshot && typeof q.snapshot === "object") {
        snapshots.set(q.message_id, q.snapshot as QuoteEmailCardSnapshot);
      }
    }
  }

  const texts: string[] = [];
  const add = (build: () => string) => {
    try {
      const t = replyHtmlToText(build());
      if (t) texts.push(t);
    } catch {
      /* a snapshot we cannot render is simply not a reference */
    }
  };
  for (const m of outgoing) {
    const text = typeof m.text === "string" ? m.text : "";
    if (!text.trim()) continue;
    // The customer's mail we answered: the nearest earlier customer message in the conversation.
    const at = newestFirst.indexOf(m);
    const parent = newestFirst.slice(at + 1).find((p) => p.from === "kund")?.text ?? null;
    const snapshot = snapshots.get(m.id);
    if (snapshot) {
      add(() => renderQuoteCardEmailHtml({ replyText: text, snapshot }));
      add(() => renderQuoteCardEmailHtml({ replyText: text, snapshot, portalUrl: PORTAL_PLACEHOLDER }));
      if (parent) {
        add(() => renderQuoteCardEmailHtml({ replyText: text, snapshot, quotedParentText: parent }));
        add(() => renderQuoteCardEmailHtml({ replyText: text, snapshot, portalUrl: PORTAL_PLACEHOLDER, quotedParentText: parent }));
      }
    } else {
      add(() => renderHtml(text));
      if (parent) add(() => renderHtmlWithQuote(text, parent));
    }
  }
  // The conversation's stored messages as well: a customer who quotes their own earlier mail is confirmed by it.
  for (const m of newestFirst.slice(0, MAX_STORED)) {
    if (m.from === "kund" && typeof m.text === "string" && m.text.trim()) texts.push(m.text);
  }
  return { threadMatched: true, texts, failed: false };
}

export interface ReceivedMailArgs {
  companyId: string;
  /** The mail body as the provider returned it (HTML, or plain text when there is no HTML part). */
  body: string;
  /** What today's rule (mailText) stores. Returned unchanged whenever the new rule is off, unsure or fails. */
  legacy: string;
  headers: MailHeader[];
  mailbox: string | null;
  subject: string | null;
  max: number;
  tag: string;
}

export async function receivedMailText(db: SupabaseClient, args: ReceivedMailArgs): Promise<string> {
  const mode = quoteTrimMode(Deno.env.get("EMAIL_QUOTE_TRIM"));
  if (mode === "off" || !args.body) return args.legacy;
  try {
    const comparison = await loadQuoteComparison(db, args.companyId, args.headers);
    if (comparison.failed) {
      console.info(`[${args.tag}] quote-trim ${mode}:`, JSON.stringify({ rule: "keep:lookup-failed", legacy_chars: args.legacy.length }));
      return args.legacy;
    }
    const candidate = trimEmailReply({
      body: args.body,
      threadMatched: comparison.threadMatched,
      comparisonTexts: comparison.texts,
      isForward: isForwardSubject(args.subject),
      max: args.max,
      ...(args.mailbox ? { mailbox: args.mailbox } : {}),
    });
    const text = receivedReplyText(mode, args.legacy, candidate);
    // Rule name and lengths only: enough to judge the rule in shadow mode without any customer text in the logs.
    console.info(`[${args.tag}] quote-trim ${mode}:`, JSON.stringify({
      rule: candidate.rule,
      matched: comparison.threadMatched,
      references: comparison.texts.length,
      legacy_chars: args.legacy.length,
      candidate_chars: candidate.text.length,
      stored_chars: text.length,
    }));
    return text;
  } catch {
    console.error(`[${args.tag}] quote-trim failed, kept today's text`);
    return args.legacy;
  }
}
