// "Dra in offert" (server flag QUOTE_PORTAL): pure, browser-safe rules and words for withdrawing a sent quote
// through estim_withdraw_sent_quote (docs/quotes/quote-withdraw.sql).
import type { SentQuote } from './sent-quote';

/** Reasons the database function answers with, plus two of our own: flag off and a failed call. */
export type WithdrawReason = 'not_found' | 'busy' | 'already_decided' | 'superseded' | 'expired' | 'disabled' | 'failed';
export type WithdrawResult = { ok: true } | { ok: false; reason: WithdrawReason; decision?: string };

const RPC_REASONS: ReadonlySet<string> = new Set(['not_found', 'busy', 'already_decided', 'superseded', 'expired']);

/** The function's JSON answer as a typed result; anything unexpected is a failed call, never a success. */
export function parseWithdrawAnswer(raw: unknown): WithdrawResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'failed' };
  const r = raw as Record<string, unknown>;
  if (r['ok'] === true) return { ok: true };
  const reason = r['reason'];
  if (r['ok'] !== false || typeof reason !== 'string' || !RPC_REASONS.has(reason)) return { ok: false, reason: 'failed' };
  const decision = r['decision'];
  return { ok: false, reason: reason as WithdrawReason, ...(typeof decision === 'string' ? { decision } : {}) };
}

export const WITHDRAW_DONE = 'Offerten har dragits in.';

const MESSAGES: Record<WithdrawReason, string> = {
  not_found: 'Offerten hittades inte.',
  busy: 'Offerten används just nu. Försök igen om en stund.',
  already_decided: 'Kunden har redan svarat på offerten.',
  superseded: 'Offerten har ersatts av en nyare version.',
  expired: 'Offertens giltighetstid har gått ut.',
  disabled: 'Det går inte att dra in offerter just nu.',
  failed: 'Offerten kunde inte dras in. Försök igen.',
};

/** The short Swedish line shown after a withdrawal attempt. */
export function withdrawMessage(result: WithdrawResult): string {
  if (result.ok) return WITHDRAW_DONE;
  if (result.reason === 'already_decided' && result.decision === 'withdrawn') return 'Offerten är redan indragen.';
  return MESSAGES[result.reason];
}

/**
 * Whether "Dra in offert" is offered for a conversation's latest sent version: it is still waiting for an answer,
 * has not expired and its message is known. Older versions are superseded, so only the latest one can qualify.
 * The database function decides for real; this only keeps the button off rows it would refuse.
 */
export function canWithdrawSentQuote(sent: SentQuote | null | undefined, now: number = Date.now()): sent is SentQuote & { messageId: string } {
  if (!sent || sent.decision !== 'pending' || !sent.messageId) return false;
  if (!sent.expiresAt) return true;
  const expires = Date.parse(sent.expiresAt);
  return Number.isNaN(expires) || expires > now;
}
