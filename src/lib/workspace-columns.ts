/**
 * Columns loadWorkspace reads on every poll. Each poll returns the whole company inbox, so columns the browser never
 * shows are left out to keep Supabase egress down:
 * - threads: every column except `interpretation` (the raw AI JSON; the inbox shows the derived asks/facts columns).
 * - audit_log: only what the event lists show, plus the thread id from `after`, which links events to threads.
 */
export const WORKSPACE_THREAD_COLUMNS =
  "id,company_id,customer_id,channel,status,job,place,why,asks,facts,read,autopilot,whatsapp_auto_override,pending_sender,suggested_merge_thread_id,last_message_at,last_customer_wa_at,created_at,updated_at" as const;

export const WORKSPACE_AUDIT_COLUMNS =
  "id,created_at,event,actor_name,approved_name,thread_id:after->>thread_id" as const;

type SlimAuditRow = {
  id: string;
  created_at: string;
  event: string;
  actor_name: string;
  approved_name: string;
  thread_id: string | null;
};

/** Restores the `after.thread_id` shape that thread timelines and the quote overview read. */
export function slimAudit(rows: readonly SlimAuditRow[]) {
  return rows.map(({ thread_id, ...row }) => ({
    ...row,
    after: thread_id ? { thread_id } : null,
  }));
}
