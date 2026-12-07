// LAZY_INBOX: what the workspace read leaves out, read when it is opened. Every call runs under the signed-in user's
// own client, so RLS keeps it to their company; nothing here writes.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertBoundedInput } from "./input-limits";
import { mentionedContacts } from "./customer-links";
import { WORKSPACE_AUDIT_COLUMNS, slimAudit } from "./workspace-columns";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

type WorkspaceMessages = Database["public"]["Tables"]["messages"]["Row"][];

const PAGE = 1000;

/** Every page of a query, so PostgREST's row limit never silently truncates a long history. */
async function allPages<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const res = await page(from, from + PAGE - 1);
    if (res.error || !res.data) throw new Error("Historiken kunde inte läsas.");
    rows.push(...res.data);
    if (res.data.length < PAGE) return rows;
  }
}

/** How many messages a conversation shows when it opens, and per older page when scrolled up. */
export const THREAD_PAGE = 30;
// Timestamps only (digits, T, :, ., +, -, Z, space), so a cursor can never change the filter it is put into.
const stamp = z.string().min(1).max(40).regex(/^[0-9T:.+\-Z ]+$/);
const cursor = z.object({ sentAt: stamp, createdAt: stamp, id: z.string().uuid() });
/** Input of getOlderMessages; exported for its test. */
export const olderMessagesInput = z.object({ threadId: z.string().uuid(), before: cursor });

/** The newest page of messages up to the cursor (exclusive), oldest first, and whether older messages exist. */
async function messagePage(db: SupabaseClient<Database>, threadId: string, before: z.infer<typeof cursor> | null) {
  let q = db.from("messages").select("*").eq("thread_id", threadId);
  // Keyset in the order the conversation shows: (sent_at, created_at, id).
  if (before) {
    const s = `"${before.sentAt}"`, c = `"${before.createdAt}"`;
    q = q.or(`sent_at.lt.${s},and(sent_at.eq.${s},created_at.lt.${c}),and(sent_at.eq.${s},created_at.eq.${c},id.lt.${before.id})`);
  }
  const res = await q.order("sent_at", { ascending: false }).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(THREAD_PAGE + 1);
  if (res.error || !res.data) throw new Error("Historiken kunde inte läsas.");
  const rows = res.data;
  return { messages: rows.slice(0, THREAD_PAGE).reverse(), hasOlder: rows.length > THREAD_PAGE };
}

/** When a conversation opens: its newest messages, all its quote versions and events, as the full read returns them. */
export const getThreadHistory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ threadId: z.string().uuid() }).parse(v); })
  .handler(async ({ data, context }) => {
    const db = context.supabase;
    const [page, quotes, audit] = await Promise.all([
      messagePage(db, data.threadId, null),
      allPages((from, to) => db.from("quotes").select("*").eq("thread_id", data.threadId).order("version", { ascending: false }).range(from, to)),
      allPages((from, to) => db.from("audit_log").select(WORKSPACE_AUDIT_COLUMNS).eq("after->>thread_id", data.threadId).order("created_at", { ascending: false }).range(from, to)),
    ]);
    return { threadId: data.threadId, messages: page.messages as WorkspaceMessages, hasOlder: page.hasOlder, quotes, audit: slimAudit(audit) };
  });

/** Scrolled up to the oldest shown message: the page before it. */
export const getOlderMessages = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return olderMessagesInput.parse(v); })
  .handler(async ({ data, context }) => {
    const page = await messagePage(context.supabase, data.threadId, data.before);
    return { messages: page.messages as WorkspaceMessages, hasOlder: page.hasOlder };
  });

/** Inställningar → Händelser: the company's whole event list, read when the tab is opened. */
export const getCompanyAudit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = context.supabase;
    const rows = await allPages((from, to) => db.from("audit_log").select(WORKSPACE_AUDIT_COLUMNS).order("created_at", { ascending: false }).range(from, to));
    return slimAudit(rows);
  });

/**
 * "Kan vara samma kund": the contact details customers wrote in their messages, per conversation. Only the found
 * phone numbers and e-mail addresses leave the server, never the message texts.
 */
export const getCustomerMentions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = context.supabase;
    const rows = await allPages((from, to) => db.from("messages").select("thread_id,text").eq("from", "kund").order("id").range(from, to));
    const mentions: { thread_id: string; from: "kund"; text: string }[] = [];
    for (const r of rows as { thread_id: string; text: string }[]) {
      const found = mentionedContacts(r.text ?? "");
      if (found.phones.length || found.emails.length) mentions.push({ thread_id: r.thread_id, from: "kund", text: [...found.phones.map((p) => `+${p}`), ...found.emails].join(" ") });
    }
    return mentions;
  });
