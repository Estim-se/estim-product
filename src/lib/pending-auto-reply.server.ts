// The automatic replies still waiting to go out for a conversation (channel_autoreply_jobs with status 'pending'),
// read with the service role. One helper for the inbox notices (IP_NOTIFY_RULES) and, later, the app (plan item A4:
// "AI skickar kl 14:30 · Avbryt"), so both see the same queue. Read-only: it never reserves, cancels or sends.
// The settings row (company_channel_autoreply) tells whether the company sends "always" or only after a deadline.
import type { SupabaseClient } from '@supabase/supabase-js';
import { threadChannel } from '../../supabase/functions/_shared/feature-flag';

export interface PendingAutoReply {
  threadId: string;
  /** The customer message the reply answers. */
  triggerMessageId: string;
  /** When the worker sends it (ms). */
  dueAt: number;
}

export type AutoReplyMode = 'off' | 'always' | 'deadline';

export interface PendingAutoReplies {
  /** Per thread, earliest first. */
  byThread: Map<string, PendingAutoReply[]>;
  /** The read failed or the table is missing: callers treat it as "none queued" and say so in their own terms. */
  failed: boolean;
}

/** The pending jobs of some threads of one company (the same read the notice worker used for QUESTION_NOTICE). */
export async function pendingAutoReplies(db: SupabaseClient, companyId: string, threadIds: readonly string[]): Promise<PendingAutoReplies> {
  const byThread = new Map<string, PendingAutoReply[]>();
  if (!threadIds.length) return { byThread, failed: false };
  const res = await db.from('channel_autoreply_jobs').select('thread_id,trigger_message_id,due_at')
    .eq('company_id', companyId).in('thread_id', [...new Set(threadIds)]).eq('status', 'pending');
  if (res.error) return { byThread, failed: true };
  for (const r of (res.data ?? []) as { thread_id?: unknown; trigger_message_id?: unknown; due_at?: unknown }[]) {
    const dueAt = typeof r.due_at === 'string' ? Date.parse(r.due_at) : NaN;
    if (typeof r.thread_id !== 'string' || typeof r.trigger_message_id !== 'string' || !Number.isFinite(dueAt)) continue;
    byThread.set(r.thread_id, [...(byThread.get(r.thread_id) ?? []), { threadId: r.thread_id, triggerMessageId: r.trigger_message_id, dueAt }]);
  }
  for (const list of byThread.values()) list.sort((a, b) => a.dueAt - b.dueAt);
  return { byThread, failed: false };
}

/** The earliest pending automatic reply of one conversation, or null (none queued, or the read failed). */
export async function pendingAutoReply(db: SupabaseClient, companyId: string, threadId: string): Promise<PendingAutoReply | null> {
  const { byThread } = await pendingAutoReplies(db, companyId, [threadId]);
  return byThread.get(threadId)?.[0] ?? null;
}

/** The company's automatic-reply mode per channel part ('email', 'whatsapp'); a missing row or failed read is 'off'. */
export async function autoReplyModes(db: SupabaseClient, companyId: string): Promise<Map<string, AutoReplyMode>> {
  const modes = new Map<string, AutoReplyMode>();
  const res = await db.from('company_channel_autoreply').select('channel,mode').eq('company_id', companyId);
  if (res.error) return modes;
  for (const r of (res.data ?? []) as { channel?: unknown; mode?: unknown }[]) {
    if (typeof r.channel === 'string' && (r.mode === 'always' || r.mode === 'deadline' || r.mode === 'off')) modes.set(r.channel, r.mode);
  }
  return modes;
}

/** The mode for a thread's stored channel ("wa" is WhatsApp). */
export function modeFor(modes: ReadonlyMap<string, AutoReplyMode>, storedChannel: unknown): AutoReplyMode {
  const part = threadChannel(storedChannel);
  return (part && modes.get(part)) || 'off';
}
