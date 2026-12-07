import { decideAutoSend, WHATSAPP_WINDOW_MINUTES, type AutoSendInput } from './channel-autoreply';

export type AutoReplySchedule =
  | { action: 'enqueue'; dueAt: string; expiresAt: string | null }
  | { action: 'cancel'; reason: string }
  | { action: 'draft'; reason: string };

/** Uses the same rules as delivery; incoming/internal events never invent their own deadline. */
export function planChannelAutoReply(input: AutoSendInput): AutoReplySchedule {
  const decision = decideAutoSend(input);
  if (decision.action === 'draft' || decision.action === 'cancel') return decision;
  return {
    action: 'enqueue',
    dueAt: (decision.action === 'hold' ? decision.dueAt : input.now).toISOString(),
    expiresAt: input.channel === 'whatsapp'
      ? new Date(input.lastCustomerAt.getTime() + WHATSAPP_WINDOW_MINUTES * 60_000).toISOString()
      : null,
  };
}

/** Missing/disabled checks are not positive verification. Evidence is bound to the exact incoming mail. */
export function verifiedEmailForMessage(evidence: unknown, messageId: string): boolean {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return false;
  const row = evidence as Record<string, unknown>;
  return row['message_id'] === messageId && row['status'] === 'verified' &&
    row['checked'] === true && typeof row['checked_at'] === 'string' &&
    Number.isFinite(Date.parse(row['checked_at']));
}