// LAZY_INBOX: what the workspace read leaves out, read when it is opened. Every call runs under the signed-in user's
// own client, so RLS keeps it to their company; nothing here writes.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertBoundedInput } from "./input-limits";
import { mentionedContacts } from "./customer-links";
import { WORKSPACE_AUDIT_COLUMNS, slimAudit } from "./workspace-columns";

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

/** A conversation's messages, quote versions and events, as the full workspace read returns them. */
export const getThreadHistory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ threadId: z.string().uuid() }).parse(v); })
  .handler(async ({ data, context }) => {
    const db = context.supabase;
    const [messages, quotes, audit] = await Promise.all([
      allPages((from, to) => db.from("messages").select("*").eq("thread_id", data.threadId).order("sent_at").order("created_at").order("id").range(from, to)),
      allPages((from, to) => db.from("quotes").select("*").eq("thread_id", data.threadId).order("version", { ascending: false }).range(from, to)),
      allPages((from, to) => db.from("audit_log").select(WORKSPACE_AUDIT_COLUMNS).eq("after->>thread_id", data.threadId).order("created_at", { ascending: false }).range(from, to)),
    ]);
    return { threadId: data.threadId, messages, quotes, audit: slimAudit(audit) };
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
