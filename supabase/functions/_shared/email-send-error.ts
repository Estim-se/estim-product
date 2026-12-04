// Pure Unipile send-error parsing and classification. No Deno or Node APIs, so both Edge Function
// Deno tests and app Vitest tests run against the exact same code.
// Rules: never retain or log raw provider response bodies, details, addresses or mail content —
// only allowlisted machine-readable error `type` codes.

const ERROR_TYPE_RE = /^[a-z][a-z0-9_-]{0,40}(?:\/[a-z0-9_-]{1,64})?$/i;

const RECONNECT_ERROR_TYPES = new Set([
  "api/resource_not_found",
  "errors/account_not_found",
  "errors/disconnected_account",
  "errors/invalid_credentials",
  "errors/expired_credentials",
  "errors/invalid_authorization",
  "errors/missing_credentials",
  "errors/wrong_account",
  "errors/checkpoint_error",
]);

/** Extracts Unipile's structured RFC 7807 `type` code if it matches the safe code pattern; otherwise null. */
export function parseUnipileErrorType(data: unknown): string | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const raw = (data as Record<string, unknown>)["type"];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return ERROR_TYPE_RE.test(trimmed) ? trimmed : null;
}

/** Structured send error carrying HTTP status and safe Unipile error `type` (never response prose/PII). */
export class UnipileSendError extends Error {
  readonly status: number;
  readonly errorType: string | null;

  constructor(status: number, errorType: string | null = null) {
    super(errorType ? `unipile_send_${status}:${errorType}` : `unipile_send_${status}`);
    this.name = "UnipileSendError";
    this.status = status;
    this.errorType = errorType;
  }
}

export type EmailSendFailureReason = "mailbox_reconnect_required" | "send_rejected" | "send_failed";

/** Maps a provider send error to a safe client-facing failure reason for email-send. */
export function sendFailureReason(err: unknown): EmailSendFailureReason {
  if (err instanceof UnipileSendError) {
    if (
      err.status === 401 ||
      err.status === 403 ||
      err.status === 404 ||
      (err.errorType !== null && RECONNECT_ERROR_TYPES.has(err.errorType.toLowerCase()))
    ) {
      return "mailbox_reconnect_required";
    }
    if (err.status === 400 || err.status === 422) {
      return "send_rejected";
    }
  }
  return "send_failed";
}
