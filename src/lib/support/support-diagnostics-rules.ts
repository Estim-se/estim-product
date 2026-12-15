// Admin Support Mode, phase 2 (diagnostics, flag SUPPORT_MODE): rules shared by the diagnostics reader and the view.
// Browser-safe and pure. Diagnostics are read-only: they explain generated replies and quotes, processing errors,
// channel status and automatic-reply decisions, and never show a credential, token, storage path, provider id or the
// AI's raw input.
import type { Json } from '@/integrations/supabase/types';

/** Bounds of one diagnostics read. */
export const DIAGNOSTIC_LIMITS = {
  aiJobs: 50,
  aiErrors: 30,
  autoreplyJobs: 50,
  deliveryErrors: 30,
  whatsappRequests: 20,
  threadMessages: 100,
  threadAudit: 100,
  threadNotices: 50,
  quoteVersions: 50,
  sentQuotes: 50,
  drafts: 10,
} as const;

/**
 * Columns each diagnostics read may return. Secret or internal columns are never listed: email_connections.grant_id,
 * sent_quotes.token_hash / pdf_path / accepted_pdf_path / decided_ip_hash, draft_reply_safety.content_md5,
 * ai_calls.input / output / request_id, messages.provider_message_id, and every user id (only "a person" or not).
 */
export const DIAGNOSTIC_COLUMNS = {
  channels: 'id,company_id,type,phone_number_id,created_at,updated_at',
  email: 'company_id,email,provider,status,watch_address,last_event_at,created_at,updated_at',
  whatsappRequests: 'company_id,status,failure_reason,phone_e164,display_name,created_at,updated_at',
  companyAutoReply: 'company_id,channel,mode,wait_minutes,lead_minutes,quiet_from,quiet_to,updated_at',
  lightPrices: 'company_id,channel,light_prices,updated_at',
  companySettings: 'id,whatsapp_auto_reply,settings',
  featureTicks: 'company_id,flag',
  heartbeat: 'last_run_at',
  aiJobs: 'id,company_id,thread_id,state,interpret,created_at,updated_at',
  aiErrors: 'company_id,step,model,prompt_version,error,duration_ms,input_tokens,output_tokens,created_at',
  autoreplyJobs: 'company_id,thread_id,status,attempts,last_error,due_at,expires_at,created_at,updated_at',
  deliveryErrors: 'company_id,thread_id,channel,from,delivery_status,delivery_error,created_at',
  thread: 'id,company_id,channel,status,autopilot,whatsapp_auto_override,interpretation,suggested_merge_thread_id,last_message_at',
  drafts: 'id,company_id,thread_id,channel,text,attachments,edited,needs_review,warnings,variant,updated_at,estim_reply_safety_kind',
  replySafety: 'company_id,thread_id,draft_id,kind,policy_version,verified_at',
  personHold: 'company_id,thread_id,by_person,held_at,person_text,warnings,ai_text,ai_warnings,ai_at',
  quotes: 'id,company_id,thread_id,nr,version,status,lines,owners,add_on,prisform,created_at',
  sentQuotes: 'company_id,thread_id,quote_nr,quote_version,prisform,decision,decided_at,decided_choice,decided_reason,opened_at,expires_at,superseded_at,created_at',
  threadOverride: 'company_id,thread_id,enabled,updated_at',
  messages: 'id,company_id,thread_id,from,channel,delivery_status,delivery_error,approved_by,sent_at,created_at',
  audit: 'id,company_id,created_at,event,actor_name,approved_name',
  notices: 'company_id,thread_id,kind,created_at',
} as const;

/** An AI job still queued or running after this long is shown as stuck. */
export const STUCK_AFTER_MS = 10 * 60_000;
/** The channel auto-reply module handles its channels only while its worker ran this recently (AGENTS.md). */
export const AUTOREPLY_WORKER_LIVE_MS = 10 * 60_000;
/** Error texts are cut to this length after redaction. */
export const ERROR_TEXT_MAX = 400;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Error and provider texts may carry a token, key or URL with credentials. This keeps the readable part and replaces
 * anything that looks like a secret; when in doubt it redacts.
 */
export function redactDiagnostic(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const out = text
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [dold]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?/g, '[dold]')
    .replace(/\b(?:sk|pk|rk|xox[abpr]|ghp|gho|ghs|github_pat|glpat|whsec|acc)[-_][-_A-Za-z0-9]{8,}/g, '[dold]')
    .replace(/\b(?:AKIA[A-Z0-9]{12,}|AIza[-_A-Za-z0-9]{20,})/g, '[dold]')
    .replace(/([?&](?:token|key|secret|signature|sig|code|state|access_token|api_key|apikey|password|__lovable_token)=)[^&\s"']+/gi, '$1[dold]')
    .replace(/\b((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|authorization|x-estim-secret|x-internal-key|x-estim-job-secret|grant[_-]?id)["']?\s*[:=]\s*["']?)(?!\[dold\])[^\s"',;}]+/gi, '$1[dold]')
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[dold]@')
    // Long runs mixing letters and digits look like keys; UUIDs (record ids) are kept, they are not secrets.
    .replace(/[A-Za-z0-9+/_-]{32,}={0,2}/g, run => UUID.test(run) || !/\d/.test(run) || !/[A-Za-z]/.test(run) ? run : '[dold]')
    .trim();
  return out.length > ERROR_TEXT_MAX ? `${out.slice(0, ERROR_TEXT_MAX)}…` : out;
}

/** Shows only the end of an identifier (a WhatsApp number id or phone number), enough to compare with the customer. */
export function maskTail(value: unknown, keep = 4): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const v = value.trim();
  return v.length <= keep ? '•'.repeat(v.length) : `…${v.slice(-keep)}`;
}

/** Whether a queued or running AI job has waited longer than it should. */
export function aiJobStuck(job: { state: string; updated_at: string }, now: number): boolean {
  if (job.state !== 'queued' && job.state !== 'running') return false;
  const at = Date.parse(job.updated_at);
  return Number.isFinite(at) && now - at > STUCK_AFTER_MS;
}

/** Whether a heartbeat time is recent enough for its worker to count as running. */
export function heartbeatLive(lastRunAt: string | null, now: number, windowMs = AUTOREPLY_WORKER_LIVE_MS): boolean {
  if (!lastRunAt) return false;
  const at = Date.parse(lastRunAt);
  return Number.isFinite(at) && now - at <= windowMs;
}

/** The thread channel as the auto-reply module names it ('wa' is stored for WhatsApp). */
export function diagnosticChannel(channel: unknown): 'whatsapp' | 'email' | null {
  if (channel === 'wa' || channel === 'whatsapp') return 'whatsapp';
  if (channel === 'email') return 'email';
  return null;
}

/** The automatic-reply block reasons estim_autoreply_block_reason returns, in words. */
export function blockReasonText(reason: string | null | undefined): string {
  if (reason === null || reason === undefined || reason === '') return 'Ingen spärr i regeln: utkastet får skickas automatiskt om kanalens inställning tillåter det.';
  if (reason === 'confidence') return 'Spärrad: tolkningen är inte säker nog (inte hög/medel) och svaret är inte verifierat som en ren fråga eller kvittens.';
  if (reason === 'price') return 'Spärrad: utkastet innehåller pris eller offert, och lätta priser är inte påslagna för kanalen med hög säkerhet.';
  return `Spärrad: ${reason}`;
}

/** Why an existing draft would not go out on its own, besides the price guard. */
export function draftHoldReasons(draft: { edited: boolean | null; needsReview: boolean | null; text: string | null }): string[] {
  const reasons: string[] = [];
  if (!draft.text?.trim()) reasons.push('Utkastet är tomt.');
  if (draft.edited) reasons.push('En person har ändrat utkastet; ändrade utkast skickas aldrig automatiskt.');
  if (draft.needsReview) reasons.push('Utkastet är markerat för granskning.');
  return reasons;
}

export interface DiagnosticAiJob { id: string; threadId: string; state: string; interpret: boolean | null; createdAt: string; updatedAt: string; stuck: boolean }
export interface DiagnosticAutoreplyJob { threadId: string; status: string; attempts: number | null; lastError: string | null; dueAt: string | null; expiresAt: string | null; updatedAt: string }

export interface CompanyDiagnostics {
  readAt: string;
  sending: { whatsappSendConfigured: boolean };
  channels: { type: string; number: string | null; createdAt: string; updatedAt: string }[];
  email: { provider: string | null; status: string | null; email: string | null; watchAddress: string | null; lastEventAt: string | null; createdAt: string; updatedAt: string }[];
  whatsappRequests: { status: string; failureReason: string | null; phone: string | null; displayName: string | null; updatedAt: string }[];
  autoReply: {
    companyWhatsappAutoReply: boolean | null;
    moduleChannels: string[];
    workerLastRunAt: string | null;
    workerLive: boolean;
    channelSettings: { channel: string; mode: string | null; waitMinutes: number | null; leadMinutes: number | null; quietFrom: number | null; quietTo: number | null; updatedAt: string }[];
    lightPrices: { channel: string; on: boolean; updatedAt: string }[];
  };
  inboxNotifyLastRunAt: string | null;
  documentSettings: boolean[] | null;
  features: { name: string; label: string; on: boolean; parts: string[] }[];
  aiJobs: DiagnosticAiJob[];
  aiErrors: { step: string; model: string | null; promptVersion: string | null; error: string | null; durationMs: number | null; tokens: number | null; createdAt: string }[];
  autoreplyJobs: DiagnosticAutoreplyJob[];
  deliveryErrors: { threadId: string; channel: string | null; status: string | null; error: string | null; createdAt: string }[];
  /** Sections whose table is not there (SQL not applied): shown as such, never as "nothing". */
  missing: string[];
  truncated: string[];
}

export interface ThreadDiagnostics {
  readAt: string;
  thread: { id: string; channel: string; status: string; autopilot: boolean | null; whatsappAutoOverride: boolean | null; moduleOverride: boolean | null; suggestedMerge: boolean; lastMessageAt: string | null };
  interpretation: Json | null;
  drafts: {
    id: string; channel: string | null; text: string | null; edited: boolean | null; needsReview: boolean | null; warnings: Json;
    attachmentCount: number; variant: string | null; updatedAt: string; safetyKind: string | null;
    safetyRecord: { kind: string; policyVersion: number; verifiedAt: string } | null;
    blockReason: string | null; blockText: string | null; holdReasons: string[];
  }[];
  lightPrices: boolean;
  personHold: { byPerson: boolean; heldAt: string; personText: string; warnings: Json; aiText: string | null; aiWarnings: Json; aiAt: string | null } | null;
  quoteVersions: { id: string; nr: string | null; version: number | null; status: string | null; lines: Json; owners: number | null; addOn: boolean | null; prisform: string | null; createdAt: string }[];
  sentQuotes: { quoteNr: string; quoteVersion: number; prisform: string | null; decision: string | null; decidedAt: string | null; decidedChoice: Json; decidedReason: string | null; openedAt: string | null; expiresAt: string | null; supersededAt: string | null; createdAt: string }[];
  aiJobs: DiagnosticAiJob[];
  autoreplyJobs: DiagnosticAutoreplyJob[];
  messages: { id: string; from: string; channel: string | null; status: string | null; error: string | null; approvedByPerson: boolean; createdAt: string; sentAt: string | null }[];
  audit: { id: string; createdAt: string; event: string; actorName: string | null; approvedName: string | null }[];
  notices: { kind: string; createdAt: string }[];
  missing: string[];
  truncated: string[];
}

export const supportDiagnosticsKey = (companyId: string) => ['support-diagnostics', companyId] as const;
export const supportThreadDiagnosticsKey = (companyId: string, threadId: string) => ['support-thread-diagnostics', companyId, threadId] as const;
