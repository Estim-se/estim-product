// The part of "receive mail" after Nylas has delivered and we fetched the message:
//   duplicate check -> flood guard -> triage (existing AI function, new threads only) -> save attachments
//   -> estim_receive (the existing function that creates customer, thread, message, draft and the AI job)
//   -> AFTER the answer to Nylas: start the existing AI job (interpret-request + write-reply), then the notification mail.
// The AI steps themselves are the other developer's Edge Functions and are only called over HTTP.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.119.0";
import { callAiFunction, dispatchAiJob, isNoReplySender, optNumber, sha256Hex } from "./nylas.ts";
import { notifyDraftReady } from "./notify.ts";
import { MAX_TOTAL_ATTACHMENT_BYTES, pickAttachments, safeFileName } from "./mail-format.ts";
import { aiBudgetLeft, FLOOD_WARNING, floodDecision, floodGuardV2 } from "./mail-flood.ts";
import { type SenderVerdict, withUnverifiedWarning } from "./sender-auth.ts";
import { parseChannelAutoReplyFlag } from "./channel-autoreply-flag.ts";
import { mailboxChangeReplyEnabled } from "./mailbox-change-reply.ts";
import { recordReceivedMailbox } from "./mailbox-change-lookup.ts";
import {
  type CandidateMessage,
  decideQuarantine,
  decideThreadMatch,
  extractReplyCandidates,
  inboundLevel,
  type MailHeader,
  NO_REPLY_LEAD_WARNING,
  parseThreadHeaders,
  type QuarantineDecision,
  type ThreadHeaders,
  TRIAGE_OTHER_KEPT_WARNING,
  unverifiedReplyClaim,
  withDraftWarning,
} from "./mail-identity.ts";
import { normalizeMessageId } from "./unipile.ts";
import {
  BULK_KEPT_WARNING,
  EMPTY_BODY_WARNING,
  keptType,
  nameForType,
  pickIntakeAttachments,
  REPLY_TO_LEAD_WARNING,
  TRIAGE_CAP_WARNING,
  unreadableWarning,
} from "./mail-intake.ts";
import { featureChannelsForCompany, featureForCompany } from "./feature-flag.ts";
import { callClaudeTool, MODELS } from "./anthropic.ts";
import {
  CASE_UNPLACED_WARNING,
  type CasePlan,
  casePlanWarnings,
  type CaseSignals,
  classifierCases,
  conversationCases,
  type CustomerCase,
  planCase,
  quoteNumbersIn,
} from "./case-routing.ts";
import { CASE_CLASSIFY_VERSION, type CaseClassifyResult, classifyCase } from "./case-classify.ts";
import {
  CASE_NOT_UPDATED_WARNING,
  CASE_THREAD_COLUMNS,
  caseSqlMissing,
  type CaseThreadRow,
  loadCases,
  loadLatestCompanyMessage,
  recordCasePlan,
} from "./case-store.ts";

export { caseSqlMissing };

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const AI_FAIL_TEXT = "AI kunde inte svara just nu";
/** How long the AI wait loop sleeps between polls. Only tests change it (to 0); the edge functions keep 4 s. */
export const pipelineTiming = { pollMs: 4000 };

export interface InboundAttachmentIn {
  name: string;
  type: string;
  size: number;
  load: () => Promise<Uint8Array>;
}
export interface InboundMail {
  companyId: string;
  messageKey: string; // the Nylas message id: unique per mail, identical on provider retries
  fromEmail: string;
  fromName: string | null;
  subject: string;
  text: string; // text is already cleaned and cut
  triageText?: string; // set only when EMAIL_QUOTE_TRIM stored another text: mail sorting keeps reading today's text
  ts: number | null;
  attachments: InboundAttachmentIn[];
  senderCheck?: SenderVerdict; // set with EMAIL_SENDER_CHECK or EMAIL_INBOUND_LEVEL >= 1
  threadHeaders?: ThreadHeaders; // parsed Message-ID / In-Reply-To / References (read only when EMAIL_INBOUND_LEVEL >= 2)
  headers?: MailHeader[]; // optional raw headers fallback when threadHeaders is not pre-parsed
  mailboxEmail?: string | null; // the company mailbox that received the mail (stored only with MAILBOX_CHANGE_REPLY)
  // IP_EMAIL_LOOP_GUARD: the provider returned no headers, so no loop check could run; no automatic-send proof.
  noAutoProof?: boolean;
  // IP_EMAIL_INTAKE (set by nylas-webhook only while the flag covers email for the company; absent = today's path).
  intake?: IntakeOptions;
}
export interface IntakeOptions {
  bulk?: "mailing_list" | "bulk" | null; // a list/bulk mail: triaged, kept only as a request, never sent to automatically
  replyTo?: string | null; // a trusted Reply-To (trustedReplyTo): suggested for a no-reply lead, never used without a person
  emptyBody?: boolean; // the mail had no text of its own: a draft warning and no automatic-send proof
}
export interface Outcome {
  retry?: boolean;
  after?: () => Promise<void>;
}

interface Triage {
  category: "forfragan" | "svar" | "ovrigt";
  is_form_mail: boolean;
  customer: { name: string | null; email: string | null; phone: string | null };
}

const SENT_AT_PAST_MS = 30 * 86_400_000,
  SENT_AT_FUTURE_MS = 5 * 60_000;
/**
 * The time stored as the message's sent_at. The mail's own Date header is chosen by the sender: it is used only within
 * [now - 30 days, now + 5 minutes], otherwise our receive time. (A forged "Date: 2099" would pin the thread on top of
 * the inbox, decide which mail email-send replies to and sort last in the conversation the AI reads.) Compared as
 * absolute UTC instants, so time zones do not matter. null = the mail had no date (estim_receive sets it).
 */
export function sentAtFor(ts: number | null, now = Date.now()): string | null {
  if (ts == null) return null;
  const ms = ts * 1000;
  return new Date(
    Number.isFinite(ms) && ms >= now - SENT_AT_PAST_MS && ms <= now + SENT_AT_FUTURE_MS ? ms : now,
  ).toISOString();
}

/** `known` (sender has an open thread) only matters with EMAIL_FLOOD_GUARD_V2: unknown senders get a share of the cap. */
export async function aiAllowed(
  db: SupabaseClient,
  companyId: string,
  known?: boolean,
  withoutTriage = false, // IP_EMAIL_INTAKE: mail sorting has its own cap (triageAllowed), so it never uses up replies
): Promise<boolean> {
  if (Deno.env.get("AI_ENABLED") === "false") return false;
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const query = db
    .from("ai_calls")
    .select("id", { count: "exact", head: true })
    .eq("company_id", companyId);
  const used = await (withoutTriage ? query.neq("step", "triage-email") : query).gte("created_at", since);
  return aiBudgetLeft({ used: used.error ? null : (used.count ?? 0), known, flag: floodGuardV2() });
}

/**
 * IP_EMAIL_INTAKE: mail sorting's own daily cap (AI_TRIAGE_DAILY_CAP, default 200). A failed count is never 0. List and
 * bulk mail may use only the first half (`share` 0.5), so newsletters cannot use up sorting for new customers.
 */
export async function triageAllowed(db: SupabaseClient, companyId: string, share = 1): Promise<boolean> {
  if (Deno.env.get("AI_ENABLED") === "false") return false;
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const query = db
    .from("ai_calls")
    .select("id", { count: "exact", head: true })
    .eq("company_id", companyId)
    .eq("step", "triage-email");
  // The list-mail share counts only real sorting calls (TRIAGE_VERSION "triage-email@N"): the CASES classifier logs
  // under the same step for both channels, and a busy case day must not drop list-mail leads.
  const used = await (share < 1 ? query.ilike("prompt_version", "triage-email@%") : query).gte("created_at", since);
  return !used.error && (used.count ?? 0) < optNumber("AI_TRIAGE_DAILY_CAP", 200) * share;
}

/** Does this sender already have an open mail thread? Then the mail is a continuation and needs no triage. */
async function hasOpenThread(
  db: SupabaseClient,
  companyId: string,
  email: string,
): Promise<boolean | null> {
  const pattern = email.replace(/[\\%_]/g, (c) => "\\" + c); // exact match, case-insensitive
  const customers = await db
    .from("customers")
    .select("id")
    .eq("company_id", companyId)
    .ilike("email", pattern)
    .limit(5);
  if (customers.error) return null;
  const ids = (customers.data ?? []).map((c: { id: string }) => c.id);
  if (!ids.length) return false;
  const threads = await db
    .from("threads")
    .select("id")
    .eq("company_id", companyId)
    .eq("channel", "email")
    .in("customer_id", ids)
    .not("status", "in", "(vunnen,stangd)")
    .limit(1);
  if (threads.error) return null;
  return (threads.data ?? []).length > 0;
}

/** This sender's customer mails in the last hour (EMAIL_FLOOD_GUARD_V2 only). null = lookup failed. */
async function senderMailsSince(
  db: SupabaseClient,
  companyId: string,
  email: string,
  sinceIso: string,
): Promise<number | null> {
  const pattern = email.replace(/[\\%_]/g, (c) => "\\" + c); // exact match, case-insensitive (as in hasOpenThread)
  const customers = await db
    .from("customers")
    .select("id")
    .eq("company_id", companyId)
    .ilike("email", pattern)
    .limit(5);
  if (customers.error) return null;
  const ids = (customers.data ?? []).map((c: { id: string }) => c.id);
  if (!ids.length) return 0;
  const threads = await db
    .from("threads")
    .select("id")
    .eq("company_id", companyId)
    .in("customer_id", ids)
    .limit(200);
  if (threads.error) return null;
  const threadIds = (threads.data ?? []).map((t: { id: string }) => t.id);
  if (!threadIds.length) return 0;
  const count = await db
    .from("messages")
    .select("id", { count: "exact", head: true })
    .eq("company_id", companyId)
    .in("thread_id", threadIds)
    .eq("from", "kund")
    .eq("channel", "email")
    .gte("created_at", sinceIso);
  return count.error ? null : (count.count ?? 0);
}

/** Finds the id of an open email thread for this sender address (EMAIL_INBOUND_LEVEL >= 2). "error" = lookup failed. */
async function findOpenEmailThreadByEmail(
  db: SupabaseClient,
  companyId: string,
  email: string,
): Promise<string | null | "error"> {
  const pattern = email.replace(/[\\%_]/g, (c) => "\\" + c);
  const customers = await db
    .from("customers")
    .select("id")
    .eq("company_id", companyId)
    .ilike("email", pattern)
    .limit(5);
  if (customers.error) return "error";
  const ids = (customers.data ?? []).map((c: { id: string }) => c.id);
  if (!ids.length) return null;
  const threads = await db
    .from("threads")
    .select("id")
    .eq("company_id", companyId)
    .eq("channel", "email")
    .in("customer_id", ids)
    .not("status", "in", "(vunnen,stangd)")
    .limit(1);
  if (threads.error) return "error";
  return (threads.data?.[0] as { id?: string } | undefined)?.id ?? null;
}

/**
 * Looks up candidate messages in this company matching any reply Message-ID (EMAIL_INBOUND_LEVEL >= 2).
 * Checks both rfc_message_id (incoming and outgoing) and provider_message_id on our outgoing replies (Unipile stores
 * the normalized RFC Message-ID there). Returns null on any lookup error so the caller retries instead of guessing.
 */
async function lookupThreadCandidates(
  db: SupabaseClient,
  companyId: string,
  replyIds: string[],
): Promise<CandidateMessage[] | null> {
  if (!replyIds.length) return [];
  const [byRfc, bySentProvider] = await Promise.all([
    db
      .from("messages")
      .select("thread_id,from,rfc_message_id,provider_message_id")
      .eq("company_id", companyId)
      .eq("channel", "email")
      .in("rfc_message_id", replyIds)
      .limit(50),
    db
      .from("messages")
      .select("thread_id,from,rfc_message_id,provider_message_id")
      .eq("company_id", companyId)
      .eq("channel", "email")
      .eq("from", "vv")
      .in("provider_message_id", replyIds)
      .limit(50),
  ]);
  if (byRfc.error || bySentProvider.error) return null;

  type MsgRow = {
    thread_id: string;
    from: string;
    rfc_message_id: string | null;
    provider_message_id: string | null;
  };
  const raw = [...((byRfc.data ?? []) as MsgRow[]), ...((bySentProvider.data ?? []) as MsgRow[])];
  if (!raw.length) return [];

  const threadIds = [...new Set(raw.map((m) => m.thread_id).filter(Boolean))];
  const threadsRes = await db
    .from("threads")
    .select("id,status,customer_id")
    .eq("company_id", companyId)
    .in("id", threadIds);
  if (threadsRes.error) return null;
  const threadMap = new Map<string, { status: string; customer_id: string | null }>();
  for (const t of (threadsRes.data ?? []) as {
    id: string;
    status: string;
    customer_id: string | null;
  }[]) {
    threadMap.set(t.id, { status: t.status, customer_id: t.customer_id });
  }

  const customerIds = [
    ...new Set(
      [...threadMap.values()].map((t) => t.customer_id).filter((id): id is string => Boolean(id)),
    ),
  ];
  const emailMap = new Map<string, string | null>();
  if (customerIds.length) {
    const custRes = await db
      .from("customers")
      .select("id,email")
      .eq("company_id", companyId)
      .in("id", customerIds);
    if (custRes.error) return null;
    for (const c of (custRes.data ?? []) as { id: string; email: string | null }[])
      emailMap.set(c.id, c.email);
  }

  const seen = new Set<string>();
  const out: CandidateMessage[] = [];
  for (const m of raw) {
    if (m.from !== "vv" && m.from !== "kund") continue;
    const key = `${m.thread_id}|${m.from}|${m.rfc_message_id ?? ""}|${m.provider_message_id ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const t = threadMap.get(m.thread_id);
    if (!t) continue;
    out.push({
      threadId: m.thread_id,
      from: m.from,
      rfcMessageId: m.rfc_message_id ?? null,
      providerMessageId: m.provider_message_id ?? null,
      threadStatus: t.status,
      customerEmail: t.customer_id ? (emailMap.get(t.customer_id) ?? null) : null,
    });
  }
  return out;
}

/** Short-code audit entry when an inbound mail is skipped/dropped at EMAIL_INBOUND_LEVEL >= 3 or with IP_EMAIL_INTAKE (D3: no PII). */
export async function auditSkip(
  db: SupabaseClient,
  companyId: string,
  reason: string,
  tag: string,
  messageKey?: string, // IP flags: the provider id, so a redelivered webhook does not write the row again
): Promise<void> {
  if (messageKey) {
    const seen = await db
      .from("audit_log")
      .select("id")
      .eq("company_id", companyId)
      .eq("event", "Mejl hoppat över")
      .contains("after", { message_key: messageKey })
      .limit(1);
    if (!seen.error && (seen.data ?? []).length) return;
  }
  const res = await db.from("audit_log").insert({
    company_id: companyId,
    event: "Mejl hoppat över",
    after: { reason, provider: tag, ...(messageKey ? { message_key: messageKey } : {}) },
  });
  if (res.error) console.error("[mail] could not log skipped mail");
}

/** Appends a warning to the thread's draft. Runs after write-reply, which overwrites warnings. */
async function warnDraft(
  db: SupabaseClient,
  companyId: string,
  threadId: string,
  warning: string,
): Promise<void> {
  const draft = await db
    .from("drafts")
    .select("warnings")
    .eq("thread_id", threadId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (draft.error || !draft.data) {
    console.error("[mail] could not read draft for warning");
    return;
  }
  const next =
    warning === withUnverifiedWarning([]).at(0)
      ? withUnverifiedWarning(draft.data.warnings)
      : withDraftWarning(draft.data.warnings, warning);
  const res = await db
    .from("drafts")
    .update({ warnings: next, needs_review: true })
    .eq("thread_id", threadId)
    .eq("company_id", companyId);
  if (res.error) console.error("[mail] could not save draft warning");
}

/** Appends the unverified-sender warning to the thread's draft. Runs after write-reply, which overwrites warnings. */
async function warnUnverified(
  db: SupabaseClient,
  companyId: string,
  threadId: string,
): Promise<void> {
  const draft = await db
    .from("drafts")
    .select("warnings")
    .eq("thread_id", threadId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (draft.error || !draft.data) {
    console.error("[mail] could not read draft for sender warning");
    return;
  }
  const res = await db
    .from("drafts")
    .update({ warnings: withUnverifiedWarning(draft.data.warnings), needs_review: true })
    .eq("thread_id", threadId)
    .eq("company_id", companyId);
  if (res.error) console.error("[mail] could not save sender warning");
}

async function failJob(
  db: SupabaseClient,
  companyId: string,
  threadId: string,
  jobId: string,
  warning = AI_FAIL_TEXT,
  keepWon = false, // CASES: a message stored with keep_status leaves the won case 'vunnen'
) {
  await db.from("ai_jobs").update({ state: "failed" }).eq("id", jobId);
  await db
    .from("drafts")
    .update({ text: "", warnings: [warning], needs_review: true })
    .eq("thread_id", threadId)
    .eq("company_id", companyId);
  const svar = db
    .from("threads")
    .update({ status: "svar" })
    .eq("id", threadId)
    .eq("company_id", companyId);
  await (keepWon ? svar.neq("status", "vunnen") : svar);
}

/* ---------- CASES (email part): routing an incoming mail to the right case ---------- */
// Rules in case-routing.ts, reads and records in case-store.ts (shared with the WhatsApp adapter), decisions in
// docs/channels/thread-cases-display.md, SQL in docs/channels/thread-cases.sql and docs/channels/case-conversations.sql.
// The email adapter: In-Reply-To/References point at a case, which picks the conversation (the mail thread).
// Runs only while CASES covers email for the company, for a mail that is neither quarantined nor from an unverified
// sender. When the SQL is not applied (a missing table or function) the mail takes today's path unchanged.

/**
 * The case a mail replies to (In-Reply-To / References), with decideThreadMatch's trust rules but for every status
 * (won and completed cases count here; case-routing.ts decides what that means): a Message-ID the company sent, or
 * the customer's own Message-ID when the mail comes from that customer's address.
 */
export function emailCaseSignal(
  replyIds: string[],
  candidates: CandidateMessage[],
  fromEmail: string,
): CaseSignals {
  const from = fromEmail.trim().toLowerCase();
  for (const refId of replyIds) {
    const target = normalizeMessageId(refId);
    if (!target) continue;
    const ours = candidates.find(
      (c) =>
        c.from === "vv" &&
        (normalizeMessageId(c.rfcMessageId) === target ||
          normalizeMessageId(c.providerMessageId) === target),
    );
    if (ours) return { caseId: ours.threadId, repliedToCompany: true };
    const theirs = candidates.find(
      (c) =>
        c.from === "kund" &&
        normalizeMessageId(c.rfcMessageId) === target &&
        (c.customerEmail ?? "").trim().toLowerCase() === from,
    );
    if (theirs) return { caseId: theirs.threadId, repliedToCompany: false };
  }
  return {};
}

/** The customer's email threads (and the replied-to one, which may belong to another address). */
async function loadEmailRows(
  db: SupabaseClient,
  companyId: string,
  customerEmail: string,
  anchorId: string | null,
): Promise<CaseThreadRow[] | "retry"> {
  const pattern = customerEmail.replace(/[\\%_]/g, (c) => "\\" + c); // exact match, case-insensitive
  const customers = await db
    .from("customers")
    .select("id")
    .eq("company_id", companyId)
    .ilike("email", pattern)
    .limit(5);
  if (customers.error) return "retry";
  const ids = (customers.data ?? []).map((c: { id: string }) => c.id);
  const rows: CaseThreadRow[] = [];
  if (ids.length) {
    const own = await db
      .from("threads")
      .select(CASE_THREAD_COLUMNS)
      .eq("company_id", companyId)
      .eq("channel", "email")
      .in("customer_id", ids)
      .order("last_message_at", { ascending: false })
      .limit(30);
    if (own.error) return "retry";
    rows.push(...((own.data ?? []) as CaseThreadRow[]));
  }
  if (anchorId && !rows.some((r) => r.id === anchorId)) {
    const anchor = await db
      .from("threads")
      .select(CASE_THREAD_COLUMNS)
      .eq("company_id", companyId)
      .eq("channel", "email")
      .eq("id", anchorId)
      .maybeSingle();
    if (anchor.error) return "retry";
    if (anchor.data) rows.push(anchor.data as CaseThreadRow);
  }
  return rows;
}

/** The classifier call in the ai_calls log, under the mail-sorting step and without message content. */
async function logCaseClassify(
  db: SupabaseClient,
  companyId: string,
  log: CaseClassifyResult["log"],
  cases: number,
): Promise<void> {
  const res = await db.from("ai_calls").insert({
    company_id: companyId,
    step: "triage-email",
    model: log.model ?? null,
    prompt_version: CASE_CLASSIFY_VERSION,
    input: { cases },
    output: { accepted: log.accepted, entries: log.entries ?? 0, rejected: log.rejected ?? 0 },
    error: log.error ?? null,
    duration_ms: log.durationMs ?? null,
    input_tokens: log.inputTokens ?? null,
    output_tokens: log.outputTokens ?? null,
  });
  if (res.error) console.error("[mail] could not log case classification");
}

interface CaseRouting {
  plan: CasePlan;
  cases: CustomerCase[];
}

/**
 * Signals, the conversation's cases, the classifier when it can change the route, then the rules. The reply headers
 * pick the conversation; the classifier chooses among all of its open and won cases. null = SQL missing (today's path).
 */
async function routeEmailCase(
  db: SupabaseClient,
  args: {
    companyId: string;
    customerEmail: string;
    fromEmail: string;
    replyIds: string[];
    candidates: CandidateMessage[] | null; // already read for EMAIL_INBOUND_LEVEL >= 2
    subject: string;
    text: string;
    mayClassify: () => Promise<boolean>;
  },
): Promise<CaseRouting | "retry" | null> {
  const candidates = args.candidates ??
    (args.replyIds.length ? await lookupThreadCandidates(db, args.companyId, args.replyIds) : []);
  if (candidates === null) return "retry";
  const signal = emailCaseSignal(args.replyIds, candidates, args.fromEmail);
  const rows = await loadEmailRows(db, args.companyId, args.customerEmail, signal.caseId ?? null);
  if (rows === "retry") return "retry";
  const signals: CaseSignals = { ...signal, quoteNumbers: quoteNumbersIn(args.text) };
  const load = await loadCases(db, args.companyId, rows, { channel: "email", signals });
  if (load === "retry") return "retry";
  if (load === "missing") return null;
  const shown = classifierCases(signals, load.cases, load.conversations);
  const convIds = conversationCases(signals, load.cases, load.conversations).map((c) => c.id);
  const latestCompany = shown.length && convIds.length
    ? await loadLatestCompanyMessage(db, args.companyId, convIds, load.conversations)
    : null;
  let result: CaseClassifyResult | null = null;
  if (shown.length && (await args.mayClassify())) {
    result = await classifyCase(
      callClaudeTool,
      { subject: args.subject, text: args.text },
      shown,
      MODELS.fast,
      latestCompany,
    );
    await logCaseClassify(db, args.companyId, result.log, shown.length);
  }
  const plan = planCase(signals, load.cases, result?.answers ?? null, {
    rejected: result?.rejected ?? 0,
    conversations: load.conversations,
    messageText: args.text,
    latestCompany,
  });
  return { plan, cases: load.cases };
}

/** Starts the AI jobs queued for the other cases a message concerns; one that cannot start is marked failed. */
async function startLinkedJobs(db: SupabaseClient, companyId: string, jobs: string[], allowed: boolean): Promise<void> {
  for (const jobId of jobs) {
    try {
      if (!allowed) throw new Error("ai_not_allowed");
      await dispatchAiJob(jobId);
    } catch {
      const res = await db.from("ai_jobs").update({ state: "failed" }).eq("id", jobId).eq("company_id", companyId);
      if (res.error) console.error("[mail] could not mark linked case job failed");
    }
  }
}

/** estim_case_receive refuses a case that changed after it was routed; nothing was stored. */
const CASE_REFUSED = /Wrong mode for thread|Not allowed|Case completed/;

export async function ingestMail(
  db: SupabaseClient,
  mail: InboundMail,
  tag: string,
): Promise<Outcome> {
  const companyId = mail.companyId;
  const level = inboundLevel();

  const dup = await db
    .from("messages")
    .select("id")
    .eq("company_id", companyId)
    .eq("channel", "email")
    .eq("provider_message_id", mail.messageKey)
    .maybeSingle();
  if (dup.error) return { retry: true };
  if (dup.data) return {};
  const intake = mail.intake;
  if (intake && level >= 2) {
    // IP_EMAIL_INTAKE: the same mail reached us under another provider id (BCC and To, a forward, a reconnect). Only
    // from level 2, where estim_receive_email stores rfc_message_id; below it there is nothing to match.
    const rfc = (mail.threadHeaders ?? parseThreadHeaders(mail.headers ?? [])).messageId;
    if (rfc) {
      const same = await db
        .from("messages")
        .select("id")
        .eq("company_id", companyId)
        .eq("channel", "email")
        .eq("from", "kund")
        .eq("rfc_message_id", rfc)
        .limit(1);
      if (same.error) return { retry: true };
      if ((same.data ?? []).length) {
        console.info(`[${tag}] skipped message: duplicate_rfc_message_id`);
        return {};
      }
    }
  }

  // Flood guard: many mails in an hour never turn into many AI calls or threads (see mail-flood.ts; with
  // EMAIL_FLOOD_GUARD_V2 off this is exactly the old company cap that drops the mail).
  const flag = floodGuardV2();
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const inbound = await db
    .from("messages")
    .select("id", { count: "exact", head: true })
    .eq("company_id", companyId)
    .eq("from", "kund")
    .eq("channel", "email")
    .gte("created_at", hourAgo);
  const senderCount = flag ? await senderMailsSince(db, companyId, mail.fromEmail, hourAgo) : 0;
  if (senderCount === null) return { retry: true };
  const flood = floodDecision({
    senderCount,
    companyCount: inbound.error ? null : (inbound.count ?? 0),
    flag,
  });
  if (flood === "retry") return { retry: true };
  if (flood === "drop") {
    console.info(`[${tag}] skipped message: inbound_rate_limited`);
    if (level >= 3 || intake) await auditSkip(db, companyId, "inbound_rate_limited", tag, intake ? mail.messageKey : undefined);
    return {};
  }
  if (flood === "store_no_ai") console.info(`[${tag}] flood: stored without ai`);

  const noReply = isNoReplySender(mail.fromEmail, level);
  const unverified = mail.senderCheck === "fail";

  // Level 2+ (D17): resolve Message-ID thread match and open-thread merge hint before triage.
  const th = level >= 2 ? (mail.threadHeaders ?? parseThreadHeaders(mail.headers ?? [])) : null;
  const replyIds = th ? extractReplyCandidates(th) : [];
  let threadMatch: ReturnType<typeof decideThreadMatch> | null = null;
  let known: boolean;

  let levelCandidates: CandidateMessage[] | null = null;
  let openByFrom: string | null = null;
  if (level >= 2) {
    const candidates = replyIds.length ? await lookupThreadCandidates(db, companyId, replyIds) : [];
    if (candidates === null) return { retry: true };
    levelCandidates = candidates;
    const foundOpen = noReply
      ? null
      : await findOpenEmailThreadByEmail(db, companyId, mail.fromEmail);
    if (foundOpen === "error") return { retry: true };
    openByFrom = foundOpen;
    threadMatch = decideThreadMatch({
      replyIds,
      candidates,
      fromEmail: mail.fromEmail,
      senderCheck: mail.senderCheck,
      openThreadByFrom: openByFrom,
    });
    known = threadMatch.kind === "join" || openByFrom !== null;
  } else {
    const k = await hasOpenThread(db, companyId, mail.fromEmail);
    if (k === null) return { retry: true };
    known = k;
  }

  let customer: { email?: string; name?: string; phone?: string } = {};
  let isFormMail = false;
  let extracted: { name?: string | null; email?: string | null; phone?: string | null } = {};
  let triageOtherThreadId: string | null = null;
  let triageCategory: Triage["category"] | null = null;
  // IP_EMAIL_INTAKE: list mail is sorted and kept only as a request, unless a header joins it to one of our threads.
  const bulkSorted = Boolean(intake?.bulk) && threadMatch?.kind !== "join";
  const skipTriage =
    bulkSorted
      ? false
      : level >= 2
      ? threadMatch!.kind === "join" && !noReply && !unverified
      : level === 1
        ? known && !noReply && !unverified
        : known;

  // IP_EMAIL_INTAKE: sorting has its own cap. A new sender's mail that could not be sorted for that reason is kept
  // for a person without AI, so a spam wave cannot use up the replies for real customers.
  let triageCapped = false;
  const mayTriage = async (): Promise<boolean> => {
    if (!intake) return await aiAllowed(db, companyId, known);
    const ok = await triageAllowed(db, companyId, bulkSorted ? 0.5 : 1);
    triageCapped = !ok && !known;
    return ok;
  };
  if (!skipTriage && flood === "normal" && (await mayTriage())) {
    // no triage call for flood mail
    try {
      const triage = await callAiFunction<Triage>(
        "triage-email",
        companyId,
        { from: mail.fromEmail, subject: mail.subject, text: mail.triageText ?? mail.text },
        60_000,
      );
      triageCategory = triage.category;
      if (triage.category === "ovrigt") {
        if (level >= 2 && !noReply && !unverified && openByFrom) {
          triageOtherThreadId = openByFrom;
          console.info(`[${tag}] kept message without ai: triage_other_known_customer`);
        } else {
          console.info(`[${tag}] skipped message: triage_other`);
          if (level >= 3) await auditSkip(db, companyId, "triage_other", tag);
          return {};
        }
      } else {
        isFormMail = triage.is_form_mail === true;
        extracted = triage.customer ?? {};
        const found = triage.customer?.email?.trim().toLowerCase();
        if ((isFormMail || noReply) && found && EMAIL_RE.test(found)) {
          customer = {
            email: found,
            ...(triage.customer.name ? { name: triage.customer.name } : {}),
            ...(triage.customer.phone ? { phone: triage.customer.phone } : {}),
          };
        }
      }
    } catch {
      /* triage unavailable: keep the mail rather than lose a customer */
    }
  }

  // IP_EMAIL_INTAKE: a list/bulk mail is kept only when sorting called it a request; everything else is audited.
  if (intake?.bulk && bulkSorted && triageCategory !== "forfragan") {
    console.info(`[${tag}] skipped message: ${intake.bulk}`);
    await auditSkip(db, companyId, intake.bulk, tag, mail.messageKey);
    return {};
  }

  let quarantine: QuarantineDecision = decideQuarantine({
    level,
    isFormMail,
    noReply,
    senderCheck: mail.senderCheck,
    fromEmail: mail.fromEmail,
    fromName: mail.fromName,
    extracted,
  });

  // IP_EMAIL_INTAKE: a no-reply lead is quarantined at every level, also when sorting did not run; the Reply-To
  // address is only a suggestion a person approves (a pending sender is never sent to).
  const replyToSuggestion = intake?.replyTo && !isNoReplySender(intake.replyTo, level) ? intake.replyTo : null;
  if (intake && quarantine.reason === "no_reply_lead" && quarantine.suggestion && !quarantine.suggestion.email && replyToSuggestion) {
    quarantine = { ...quarantine, suggestion: { ...quarantine.suggestion, email: replyToSuggestion }, warning: REPLY_TO_LEAD_WARNING };
  }
  let noReplyLead = false;
  if (!quarantine.quarantine && !known && noReply && !customer.email) {
    if (!intake) {
      console.info(`[${tag}] skipped message: no_reply_address`);
      if (level >= 3) await auditSkip(db, companyId, "no_reply_address", tag);
      return {};
    }
    noReplyLead = true;
    quarantine = {
      quarantine: true,
      reason: "no_reply_lead",
      suggestion: {
        name: extracted.name?.trim().slice(0, 200) || null,
        email: replyToSuggestion,
        phone: extracted.phone?.trim().slice(0, 100) || null,
        source: "no_reply",
      },
      warning: replyToSuggestion ? REPLY_TO_LEAD_WARNING : NO_REPLY_LEAD_WARNING,
    };
  }

  // Attachments: only PDF and images, size limited, saved in the private bucket. The AI developer reads them from there.
  const files: { name: string; type: string; size: number; path: string }[] = [];
  // IP_EMAIL_INTAKE: a file whose declared type hides a PDF or an image is downloaded and its bytes decide, and every
  // attachment that could not be kept is counted for a draft warning.
  const { kept, dropped } = intake ? pickIntakeAttachments(mail.attachments) : pickAttachments(mail.attachments);
  if (dropped > 0) console.info(`[${tag}] attachments dropped: ${dropped}`);
  let unreadable = dropped;
  let keptBytes = 0; // IP_EMAIL_INTAKE: a sniffed file has no trusted declared size, so the total is checked after download
  const folder = `${companyId}/inbox/${(await sha256Hex(mail.messageKey)).slice(0, 24)}`;
  for (const [i, a] of kept.entries()) {
    try {
      const bytes = await a.load();
      if (bytes.length === 0 || bytes.length > 10 * 1024 * 1024) { // the declared size is never trusted
        unreadable++;
        continue;
      }
      const type = intake ? keptType(a.type, bytes) : a.type.split(";")[0]!.trim().toLowerCase();
      if (!type || (intake && keptBytes + bytes.length > MAX_TOTAL_ATTACHMENT_BYTES)) {
        unreadable++;
        continue;
      }
      const name = intake ? nameForType(a.name, type) : a.name;
      const path = `${folder}/${i + 1}-${safeFileName(name)}`;
      const up = await db.storage
        .from("mail-attachments")
        .upload(path, bytes, { contentType: intake ? type : a.type.split(";")[0]!.trim(), upsert: true });
      if (up.error) {
        console.error(`[${tag}] attachment upload failed`);
        unreadable++;
        continue;
      }
      keptBytes += bytes.length;
      files.push({
        name: name.slice(0, 120),
        type,
        size: bytes.length,
        path,
      });
    } catch {
      console.error(`[${tag}] attachment fetch failed`);
      unreadable++;
    } // the mail is still stored without it
  }

  // Store the message: at level 0 (and non-quarantined level 1), call existing estim_receive unchanged (D1/D2).
  // At level 1 quarantine and all level 2+ paths, call the email-only estim_receive_email RPC.
  // NUL and bidi controls are removed and a lone surrogate (an emoji cut by a slice) is made well-formed,
  // so only truly unstoreable input reaches the acknowledged 22P05/22021 path below.
  const stripUnsafe = (s: string): string =>
    s.replace(/[\0\u202A-\u202E\u2066-\u2069]/g, "").toWellFormed();
  const cut = (s: string, max: number): string => s.slice(0, max).toWellFormed();
  const cleanText = stripUnsafe(mail.text);
  const cleanSubject = stripUnsafe(mail.subject);
  const cleanFromName = mail.fromName ? stripUnsafe(mail.fromName) : null;
  const sentAt = sentAtFor(mail.ts);
  const job = cut(cleanSubject || "E-postförfrågan", 120);
  const rfcMessageId = th?.messageId ?? null;
  const inReplyTo = replyIds[0] ?? null;

  // CASES (email part): route the mail to its case before it is stored (see routeEmailCase). Flag off (or TEST_COMPANY
  // off with CASES unset): no read and no call, so today's call list is unchanged.
  // A failed case read or a case the function refuses never costs the mail: the read is tried once more, a refused
  // store is routed once more against the changed case, and after that the mail takes today's path below instead of
  // asking the provider to retry until it gives up (plan item 6).
  // Behind CASE_RECEIVE_RETRY (off by default, read only when such a failure happens): off is the earlier
  // behaviour, where both failures ask the provider to retry.
  let softCase: boolean | null = null;
  const caseSoft = async (): Promise<boolean> =>
    (softCase ??= await featureForCompany((n) => Deno.env.get(n), db, companyId, "CASE_RECEIVE_RETRY"));
  const routeCase = async (): Promise<CaseRouting | null | "retry"> => {
    const caseChannels = await featureChannelsForCompany((n) => Deno.env.get(n), db, companyId, "CASES");
    if (!caseChannels.includes("email")) return null;
    const caseHeaders = th ?? parseThreadHeaders(mail.headers ?? []);
    for (let attempt = 0; attempt < 2; attempt++) {
      const routed = await routeEmailCase(db, {
        companyId,
        customerEmail: customer.email ?? mail.fromEmail,
        fromEmail: mail.fromEmail,
        replyIds: th ? replyIds : extractReplyCandidates(caseHeaders),
        candidates: th ? levelCandidates : null,
        subject: cleanSubject,
        text: cleanText,
        mayClassify: async () => flood === "normal" && (await aiAllowed(db, companyId, known, Boolean(intake))),
      });
      if (routed !== "retry") return routed;
      if (!(await caseSoft())) return "retry";
    }
    console.error(`[${tag}] case routing failed, plain path`);
    return null;
  };
  const firstRoute = !quarantine.quarantine && !unverified && !triageOtherThreadId ? await routeCase() : null;
  if (firstRoute === "retry") return { retry: true };
  let caseRouting: CaseRouting | null = firstRoute;

  let stored;
  for (let attempt = 0; caseRouting && attempt < 2; attempt++) {
    const caseHeaders = th ?? parseThreadHeaders(mail.headers ?? []);
    const caseReplyIds = th ? replyIds : extractReplyCandidates(caseHeaders);
    const rfc = caseHeaders.messageId ?? null;
    const irt = caseReplyIds[0] ?? null;
    const { route } = caseRouting.plan;
    if (route.mode === "new") {
      // A new case is made by estim_receive_email (customer matching by the sender's address, name, Message-ID
      // fields, as before) and joined to the conversation afterwards (case-store.ts), not by estim_case_receive_new,
      // which takes the anchor's customer.
      const name = customer.name ?? cleanFromName;
      stored = await db.rpc("estim_receive_email", {
        cid: companyId,
        payload: {
          mode: "new_thread",
          customer_email: customer.email ?? mail.fromEmail,
          ...(name ? { customer_name: cut(stripUnsafe(name), 200) } : {}),
          text: cleanText,
          provider_message_id: mail.messageKey,
          ...(sentAt ? { sent_at: sentAt } : {}),
          job,
          ...(route.suggestMerge ? { suggested_merge_thread_id: route.suggestMerge } : {}),
          ...(rfc ? { rfc_message_id: rfc } : {}),
          ...(irt ? { in_reply_to: irt } : {}),
        },
      });
    } else {
      stored = await db.rpc("estim_case_receive", {
        cid: companyId,
        payload: {
          channel: "email",
          text: cleanText,
          provider_message_id: mail.messageKey,
          ...(sentAt ? { sent_at: sentAt } : {}),
          ...(rfc ? { rfc_message_id: rfc } : {}),
          ...(irt ? { in_reply_to: irt } : {}),
          email_subject: cut(cleanSubject, 300),
        },
        target_thread: route.target,
        mode: route.mode,
      });
      // Not applied yet: nothing was stored, so today's path below takes the mail.
      if (caseSqlMissing(stored.error)) {
        caseRouting = null;
        stored = undefined;
      } else if (stored.error && CASE_REFUSED.test(stored.error.message ?? "") && (await caseSoft())) {
        // The case changed meanwhile (completed, another mode): route once more, then today's path.
        console.error(`[${tag}] case receive refused`);
        stored = undefined;
        const again = attempt === 0 ? await routeCase() : null;
        caseRouting = again === "retry" ? null : again;
        continue;
      }
    }
    break;
  }
  if (stored) {
    // stored through the case path above
  } else if (quarantine.quarantine) {
    const suggestedMerge =
      quarantine.reason === "unverified_sender" && threadMatch
        ? threadMatch.kind === "join"
          ? threadMatch.threadId
          : threadMatch.suggestedMergeThreadId
        : null;
    stored = await db.rpc("estim_receive_email", {
      cid: companyId,
      payload: {
        mode: "quarantine",
        text: cleanText,
        provider_message_id: mail.messageKey,
        ...(sentAt ? { sent_at: sentAt } : {}),
        job,
        pending_sender: quarantine.suggestion,
        ...(suggestedMerge ? { suggested_merge_thread_id: suggestedMerge } : {}),
        ...(rfcMessageId ? { rfc_message_id: rfcMessageId } : {}),
        ...(inReplyTo ? { in_reply_to: inReplyTo } : {}),
      },
    });
  } else if (level >= 2 && threadMatch) {
    stored = await db.rpc("estim_receive_email", {
      cid: companyId,
      payload:
        threadMatch.kind === "join" || triageOtherThreadId
          ? {
              mode: "join_thread",
              target_thread_id:
                triageOtherThreadId ?? (threadMatch.kind === "join" ? threadMatch.threadId : ""),
              text: cleanText,
              provider_message_id: mail.messageKey,
              ...(sentAt ? { sent_at: sentAt } : {}),
              job,
              ...(rfcMessageId ? { rfc_message_id: rfcMessageId } : {}),
              ...(inReplyTo ? { in_reply_to: inReplyTo } : {}),
            }
          : {
              mode: "new_thread",
              customer_email: mail.fromEmail,
              ...(cleanFromName ? { customer_name: cut(cleanFromName, 200) } : {}),
              text: cleanText,
              provider_message_id: mail.messageKey,
              ...(sentAt ? { sent_at: sentAt } : {}),
              job,
              ...(threadMatch.suggestedMergeThreadId
                ? { suggested_merge_thread_id: threadMatch.suggestedMergeThreadId }
                : {}),
              ...(rfcMessageId ? { rfc_message_id: rfcMessageId } : {}),
              ...(inReplyTo ? { in_reply_to: inReplyTo } : {}),
            },
    });
  } else {
    const payload = {
      channel: "email",
      customer_email: customer.email ?? mail.fromEmail,
      text: cleanText,
      provider_message_id: mail.messageKey,
      ...((customer.name ?? cleanFromName)
        ? { customer_name: cut(stripUnsafe((customer.name ?? cleanFromName)!), 200) }
        : {}),
      ...(customer.phone ? { customer_phone: cut(stripUnsafe(customer.phone), 100) } : {}),
      ...(sentAt ? { sent_at: sentAt } : {}),
      job,
    };
    stored = await db.rpc("estim_receive", { cid: companyId, payload });
  }

  if (stored.error) {
    // Invalid, inactive, or unstoreable Unicode/encoding: acknowledge (a retry would fail the same way). Anything else is transient.
    const pgCode = (stored.error as { code?: string }).code ?? "";
    // IP_EMAIL_INTAKE: the no-reply lead needs estim_receive_email; without it the mail is dropped as before, audited.
    if (noReplyLead && (pgCode === "PGRST202" || pgCode === "42883")) {
      console.info(`[${tag}] skipped message: no_reply_address`);
      await auditSkip(db, companyId, "no_reply_address", tag, mail.messageKey);
      return {};
    }
    if (
      /Invalid message|Inactive company/.test(stored.error.message) ||
      pgCode === "22P05" ||
      pgCode === "22021"
    ) {
      console.error(`[${tag}] receive rejected`);
      return {};
    }
    console.error(`[${tag}] receive failed`);
    return { retry: true };
  }
  const result = stored.data as { duplicate?: boolean; id?: string; job_id?: string } | null;
  if (!result || result.duplicate || !result.id || !result.job_id) return {};
  const threadId = result.id,
    jobId = result.job_id;

  // CASES: a new thread records how it was routed (thread_cases.routed_by / routing_confidence) and, for an add-on or
  // a follow-up, the case it hangs on; a new case joins the conversation, a new job after a sent, unanswered quote
  // waits for the craftsman's choice, and every other case the mail concerns gets a link with the customer's words and
  // its own AI job (case-store.ts). A failure leaves an ordinary conversation, so it is only logged; a link that could
  // not be written is shown to the craftsman.
  let caseJobs: string[] = [];
  const caseWarnings: string[] = [];
  if (caseRouting) {
    const recorded = await recordCasePlan(db, {
      companyId,
      plan: caseRouting.plan,
      threadId,
      channel: "email",
      providerMessageId: mail.messageKey,
      tag,
    });
    caseJobs = recorded.jobs;
    caseWarnings.push(...casePlanWarnings(caseRouting.plan, caseRouting.cases));
    if (recorded.unlinked && !caseWarnings.includes(CASE_UNPLACED_WARNING)) caseWarnings.push(CASE_UNPLACED_WARNING);
    if (recorded.notUpdated) caseWarnings.push(CASE_NOT_UPDATED_WARNING);
  }
  const keepWon = caseRouting?.plan.route.mode === "keep_status";

  // Mail-only columns on the message that receive just created.
  const names = files.map((f) => cut(stripUnsafe(f.name), 120));
  const extra = await db
    .from("messages")
    .update({
      attachments: names,
      attachment_files: files.map((f, i) => ({ ...f, name: names[i]! })),
      email_subject: cut(cleanSubject, 300),
    })
    .eq("company_id", companyId)
    .eq("channel", "email")
    .eq("provider_message_id", mail.messageKey);
  if (extra.error) console.error(`[${tag}] could not save attachment info`);

  // MAILBOX_CHANGE_REPLY: remember which mailbox received the mail, so a reply written after the company changed
  // mailbox can say so in the draft. Optional: a missing table or failed write changes nothing. Flag off: no calls.
  if (mailboxChangeReplyEnabled(Deno.env.get("MAILBOX_CHANGE_REPLY")) && mail.mailboxEmail) {
    const received = await db
      .from("messages")
      .select("id")
      .eq("company_id", companyId)
      .eq("thread_id", threadId)
      .eq("channel", "email")
      .eq("provider_message_id", mail.messageKey)
      .maybeSingle();
    const receivedId = (received.data as { id?: string } | null)?.id;
    if (receivedId && !(await recordReceivedMailbox(db, companyId, receivedId, mail.mailboxEmail))) {
      console.error(`[${tag}] could not save receiving mailbox`);
    }
  }

  // EMAIL_SENDER_CHECK / EMAIL_INBOUND_LEVEL >= 1: the From address could not be verified. Logged without address or content.
  if (unverified) {
    const audit = await db
      .from("audit_log")
      .insert({
        company_id: companyId,
        event: "Overifierad avsändare",
        after: { thread_id: threadId, provider_message_id: mail.messageKey },
      });
    if (audit.error) console.error(`[${tag}] could not log unverified sender`);
  }

  // EMAIL_INBOUND_LEVEL >= 3: audit when a known customer's "ovrigt" mail was kept without AI (no PII/content).
  if (triageOtherThreadId && level >= 3) {
    const audit = await db.from("audit_log").insert({
      company_id: companyId,
      event: "Mejl sparat utan AI",
      after: { thread_id: threadId, reason: "triage_other", provider: tag },
    });
    if (audit.error) console.error(`[${tag}] could not log kept mail`);
  }

  // CHANNEL_AUTOREPLY lists email: persist durable sender verification evidence bound to the exact stored message.
  // Missing/failed proof safely fails closed to human approval. Flag off keeps the golden call list unchanged.
  // CASES: an uncertain route, one the classifier decided or one into a won case records no proof, so its draft is
  // never sent automatically. Likewise a mail triage called a reply without a header match to one of our threads
  // (unverifiedReplyClaim): a sender address or a "Re:" subject alone is not a conversation.
  // IP_EMAIL_LOOP_GUARD / IP_EMAIL_INTAKE: a mail without headers, a list mail and a new sender's mail kept unsorted
  // because of the sorting cap record no proof either.
  if (
    parseChannelAutoReplyFlag(Deno.env.get("CHANNEL_AUTOREPLY")).includes("email") &&
    !mail.noAutoProof &&
    !intake?.bulk &&
    !intake?.emptyBody &&
    // IP_EMAIL_INTAKE: a quarantined mail's reply would go to an address a person approves later (a Reply-To or a
    // form's address), which no check verified. Flag off: today's condition.
    !(intake && quarantine.quarantine) &&
    !triageCapped &&
    !caseRouting?.plan.route.manualOnly &&
    !unverifiedReplyClaim(triageCategory, threadMatch) &&
    !triageOtherThreadId
  ) {
    const storedMsg = await db
      .from("messages")
      .select("id")
      .eq("company_id", companyId)
      .eq("thread_id", threadId)
      .eq("channel", "email")
      .eq("provider_message_id", mail.messageKey)
      .maybeSingle();
    const msgId = (storedMsg.data as { id?: string } | null)?.id;
    if (msgId) {
      const checked = mail.senderCheck === "pass" || mail.senderCheck === "fail" || mail.senderCheck === "unknown";
      const status = mail.senderCheck === "pass"
        ? "verified"
        : mail.senderCheck === "fail"
        ? "unverified"
        : "unknown";
      const proof = await db.rpc("estim_record_email_sender_proof", {
        p_company_id: companyId,
        p_message_id: msgId,
        p_checked: checked,
        p_status: status,
      });
      if (proof.error) console.error(`[${tag}] could not save sender verification proof`);
    }
  }

  // The AI job; resolves "done" when the draft is ready, otherwise "other".
  const runAi = async (): Promise<"done" | "other"> => {
    if (flood === "store_no_ai") {
      await failJob(db, companyId, threadId, jobId, FLOOD_WARNING, keepWon);
      return "other";
    }
    if (triageOtherThreadId) {
      await failJob(db, companyId, threadId, jobId, TRIAGE_OTHER_KEPT_WARNING, keepWon);
      return "other";
    }
    if (triageCapped) {
      await failJob(db, companyId, threadId, jobId, TRIAGE_CAP_WARNING, keepWon);
      return "other";
    }
    if (!(await aiAllowed(db, companyId, known, Boolean(intake)))) {
      await failJob(db, companyId, threadId, jobId, AI_FAIL_TEXT, keepWon);
      return "other";
    }
    try {
      await dispatchAiJob(jobId);
    } catch {
      await failJob(db, companyId, threadId, jobId, AI_FAIL_TEXT, keepWon);
      return "other";
    }
    // The job runs in the background: wait for it.
    for (let i = 0; i < 28; i++) {
      await new Promise((r) => setTimeout(r, pipelineTiming.pollMs));
      const job = await db.from("ai_jobs").select("state").eq("id", jobId).maybeSingle();
      if (job.data?.state === "done") return "done";
      if (job.data?.state === "failed") return "other";
    }
    return "other";
  };

  return {
    after: async () => {
      // CASES: the other cases this mail concerns get their own AI run (no read or call without linked cases).
      if (caseJobs.length) {
        await startLinkedJobs(db, companyId, caseJobs, flood === "normal" && (await aiAllowed(db, companyId, known, Boolean(intake))));
      }
      const state = await runAi();
      // IP_EMAIL_INTAKE: what a person must check before replying (after write-reply, which overwrites warnings).
      if (intake?.bulk) await warnDraft(db, companyId, threadId, BULK_KEPT_WARNING);
      if (intake?.emptyBody) await warnDraft(db, companyId, threadId, EMPTY_BODY_WARNING);
      if (intake && unreadable > 0) await warnDraft(db, companyId, threadId, unreadableWarning(unreadable));
      if (quarantine.warning) {
        await warnDraft(db, companyId, threadId, quarantine.warning);
        if (unverified) return; // never announce an unverified mail
        if (state === "done")
          await notifyDraftReady(
            db,
            companyId,
            threadId,
            jobId,
            quarantine.reason === "form_mail" ? { kind: "form_quarantine" } : undefined,
          );
        return;
      }
      if (unverified) {
        await warnUnverified(db, companyId, threadId);
        return;
      } // never announce an unverified mail
      for (const warning of caseWarnings) await warnDraft(db, companyId, threadId, warning); // CASES: check the route
      if (state === "done") await notifyDraftReady(db, companyId, threadId, jobId); // notify (once) when the draft is ready
    },
  };
}
