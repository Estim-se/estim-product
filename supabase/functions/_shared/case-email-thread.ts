// Conversation-wide reply target for email-send when CASES covers email.
// In a conversation with several cases (case_conversations), a new case may have no customer email of its own, or a
// person replying from an earlier case would otherwise thread onto an older email. With CASES (email) on, email-send
// looks up the conversation's latest incoming customer email across all its cases (matching email-send's own filters
// and fields), so replies and MAILBOX_CHANGE_REPLY checks target that email.
//
// When CASES (email) is off: zero extra DB reads, identical to today's own-thread lookup.
// Missing table (42P01 / PGRST205), no conversation row, no customer email found, or any DB error in the conversation
// lookup falls back cleanly to today's own-thread lookup so sending never breaks.
import { featurePartsForCompany, type EnvRead } from "./feature-flag.ts";

// Shared by the Edge Supabase client and Vitest's fake DB.
// deno-lint-ignore no-explicit-any
type Db = { from: (table: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface EmailReplyParent {
  id: string;
  provider_message_id: string | null;
  email_subject: string | null;
  text: string | null;
}

export interface EmailReplyParentResult {
  data: EmailReplyParent | null;
  error: unknown | null;
}

/** Today's own-thread lookup: the customer's latest incoming email in this thread with a provider_message_id. */
async function loadOwnThreadEmailParent(
  db: Db,
  companyId: string,
  threadId: string,
): Promise<EmailReplyParentResult> {
  const res = await db
    .from("messages")
    .select("id,provider_message_id,email_subject,text")
    .eq("company_id", companyId)
    .eq("thread_id", threadId)
    .eq("from", "kund")
    .eq("channel", "email")
    .not("provider_message_id", "is", null)
    .order("sent_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return {
    data: (res.data as EmailReplyParent | null) ?? null,
    error: res.error ?? null,
  };
}

/**
 * Conversation-wide lookup across case_conversations for (companyId, threadId).
 * Returns the latest incoming customer email with a provider_message_id across all cases in the conversation,
 * or null when not in a multi-case conversation, table is missing, no email exists, or any DB error occurs.
 * Never throws.
 */
async function loadConversationEmailParent(
  db: Db,
  companyId: string,
  threadId: string,
): Promise<EmailReplyParent | null> {
  try {
    const row = await db
      .from("case_conversations")
      .select("conversation_id")
      .eq("company_id", companyId)
      .eq("thread_id", threadId)
      .maybeSingle();
    if (row.error) return null;
    const conversationId = row.data?.conversation_id;
    if (typeof conversationId !== "string" || !conversationId) return null;

    const rows = await db
      .from("case_conversations")
      .select("thread_id")
      .eq("company_id", companyId)
      .eq("conversation_id", conversationId);
    if (rows.error || !Array.isArray(rows.data)) return null;

    const members = [
      ...new Set([
        threadId,
        ...rows.data
          .map((r: { thread_id?: unknown } | null) => r?.thread_id)
          .filter((id: unknown): id is string => typeof id === "string" && id !== ""),
      ]),
    ];
    if (members.length < 2) return null;

    const newest = await db
      .from("messages")
      .select("id,provider_message_id,email_subject,text")
      .eq("company_id", companyId)
      .in("thread_id", members)
      .eq("from", "kund")
      .eq("channel", "email")
      .not("provider_message_id", "is", null)
      .order("sent_at", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (newest.error || !newest.data) return null;
    const data = newest.data as Record<string, unknown>;
    if (typeof data["id"] !== "string" || typeof data["provider_message_id"] !== "string") {
      return null;
    }
    return {
      id: data["id"],
      provider_message_id: data["provider_message_id"],
      email_subject: typeof data["email_subject"] === "string" ? data["email_subject"] : null,
      text: typeof data["text"] === "string" ? data["text"] : null,
    };
  } catch {
    return null;
  }
}

/**
 * Resolves the customer email that email-send should reply to.
 * When CASES covers email for this company, looks across the case's conversation first and falls back cleanly to
 * today's own-thread lookup on any missing table, missing row, or DB error. When CASES (email) is off, performs no
 * extra DB reads and runs only today's own-thread lookup.
 */
export async function loadEmailReplyParent(
  db: Db,
  companyId: string,
  threadId: string,
  env: EnvRead,
): Promise<EmailReplyParentResult> {
  let casesEmailOn = false;
  try {
    const parts = await featurePartsForCompany(env, db, companyId, "CASES", ["email"]);
    casesEmailOn = parts.includes("email");
  } catch {
    casesEmailOn = false;
  }
  if (casesEmailOn) {
    const convParent = await loadConversationEmailParent(db, companyId, threadId);
    if (convParent) return { data: convParent, error: null };
  }
  return await loadOwnThreadEmailParent(db, companyId, threadId);
}
