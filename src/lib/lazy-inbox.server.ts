// LAZY_INBOX (server flag, off unless 1): loadWorkspace reads only the rows the lists, cards, Hem and Offerter show,
// through the functions in docs/inbox/lazy-inbox.sql. Runs under the caller's own client and RLS.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

type Db = SupabaseClient<Database>;
type Row<T extends keyof Database["public"]["Tables"]> = Database["public"]["Tables"][T]["Row"];
export type LazyAuditRow = {
  id: string;
  created_at: string;
  event: string;
  actor_name: string;
  approved_name: string;
  thread_id: string | null;
};

export const lazyInboxEnabled = (env: Record<string, string | undefined> = process.env) => env["LAZY_INBOX"] === "1";

// Function missing because the SQL is not applied yet.
const missingFunction = (code: unknown) => code === "PGRST202" || code === "42883";

/**
 * The lazy rows, or null when the SQL is not applied (the caller then reads the full history). Any other error
 * fails the read, like the full read does.
 */
export async function readLazyInboxRows(db: Db): Promise<{ messages: Row<"messages">[]; quotes: Row<"quotes">[]; audit: LazyAuditRow[] } | null> {
  const raw = db as unknown as SupabaseClient;
  const [messages, quotes, audit] = await Promise.all([
    raw.rpc("estim_workspace_messages"),
    raw.rpc("estim_workspace_quotes"),
    raw.rpc("estim_workspace_audit"),
  ]);
  const errors = [messages.error, quotes.error, audit.error].filter(Boolean) as { code?: unknown }[];
  if (errors.length) {
    if (errors.every((e) => missingFunction(e.code))) return null;
    throw new Error("Kunde inte läsa företagets uppgifter.");
  }
  return {
    messages: (messages.data ?? []) as Row<"messages">[],
    quotes: (quotes.data ?? []) as Row<"quotes">[],
    audit: (audit.data ?? []) as LazyAuditRow[],
  };
}
