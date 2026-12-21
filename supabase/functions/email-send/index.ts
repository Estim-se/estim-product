// POST /email-send   body: { message_id }     (verify_jwt = false; system mode only)
// Delivers an approved e-mail reply through the company's connected mailbox (Nylas or Unipile, see mail-provider.ts),
// in the same mail thread.
// Called ONLY by the app server (sendMessage, after estim_prepare_send has saved the approved reply with
// delivery_status "sending" and approved_by set) with the internal key. It never writes delivery status itself:
// the app calls estim_finish_send with the answer, exactly as for WhatsApp.
//
// Rules: the recipient is ALWAYS the customer's address from our database; only a message from "vv" on channel email,
// status "sending" and with approved_by set is ever sent; an hourly cap per company stops loops and abuse.
// Answers: { ok: true, provider_message_id } | { ok: true, skipped: true } (a thread that did not come by mail and no
// mailbox is connected: nothing to deliver, as before) | { ok: false, reason }.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.119.0";
import { json } from "../_shared/cors.ts";
import { env, MAX_ATTACHMENT_BYTES, optNumber, readBounded } from "../_shared/nylas.ts";
import { sendReplyWithRfcId } from "../_shared/mail-provider.ts";
import { sendFailureReason } from "../_shared/email-send-error.ts";
import { renderHtml, renderHtmlWithQuote } from "../_shared/mail-format.ts";
import {
  earlierQuoteLine,
  earlierQuoteStillCurrent,
  mailboxChanged,
  mailboxChangeReplyEnabled,
  mentionsQuote,
  newMailReplyText,
  quotedContext,
  withNewAddressNote,
} from "../_shared/mailbox-change-reply.ts";
import { receivedMailbox } from "../_shared/mailbox-change-lookup.ts";
import { loadEmailReplyParent } from "../_shared/case-email-thread.ts";
import { documentFilename, emailDocumentsEnabled, documentPromiseWithoutAttachment } from "../_shared/document-policy.ts";
import type { LibraryEmailAttachment } from "../_shared/library-email-request.ts";
import {
  claimManualAttachment, libraryFileCurrent, loadManualAttachments, manualAttachmentBucket, manualAttachmentFilename, markManualAttachment,
  MANUAL_ATTACHMENT_TYPES, type ManualAttachment,
  safeCompanyPath,
} from "../_shared/manual-attachments.ts";
import { parseChannelAutoReplyFlag } from "../_shared/channel-autoreply-flag.ts";
import { featureChannelsForCompany } from "../_shared/feature-flag.ts";
import { emailFlagMayBeOn, hourlyCapSenders, LOOP_GUARD_FLAG } from "../_shared/mail-intake.ts";
import { renderQuoteCardEmailHtml } from "../_shared/quote-email-card.ts";
import {
  isQuoteDeliveryEnabled,
  isQuotePortalEnabled,
  loadSentQuoteForMessage,
  QUOTE_PDF_BUCKET,
  sentQuoteFilename,
  verifyPortalUrlMatchesHash,
  type SentQuoteRecord,
} from "../_shared/sent-quote-delivery.ts";

const DOC_MIME: Record<string, string> = {
  pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg",
  png: "image/png", webp: "image/webp", heic: "image/heic",
};

function safeOriginalPath(companyId: string, path: string): boolean {
  // Control characters are exactly what this refuses in a storage path.
  // eslint-disable-next-line no-control-regex
  if (!path.startsWith(`${companyId}/`) || /[\\\u0000-\u001f?#]/.test(path)) return false;
  try {
    const decoded = decodeURIComponent(path);
    return !decoded.includes("\\") &&
      decoded.split("/").every((s) => s !== ".." && s !== "." && s.length > 0) &&
      decoded.startsWith(`${companyId}/`);
  } catch {
    return false;
  }
}

async function loadReservedEmailAttachments(
  db: SupabaseClient,
  companyId: string,
  messageId: string,
  text: string,
  documentIds: unknown,
): Promise<{ ok: true; attachments: LibraryEmailAttachment[] } | { ok: false; reason: string }> {
  const ids = Array.isArray(documentIds) ? documentIds.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
  const [companyRow, resRows] = await Promise.all([
    db.from("companies").select("settings").eq("id", companyId).single(),
    db.from("company_document_deliveries").select("id,document_id,file_path,state")
      .eq("message_id", messageId).eq("company_id", companyId).order("created_at").order("id"),
  ]);
  if (companyRow.error || resRows.error) return { ok: false, reason: "lookup_failed" };
  const rows = (resRows.data ?? []) as { id: string; document_id: string; file_path: string; state: string }[];
  if (!emailDocumentsEnabled(companyRow.data?.settings) && (rows.length > 0 || ids.length > 0)) {
    return { ok: false, reason: "document_unavailable" };
  }
  if (ids.length !== rows.length || new Set(ids).size !== ids.length) {
    return { ok: false, reason: "document_unavailable" };
  }
  if (documentPromiseWithoutAttachment(text, ids.length)) {
    return { ok: false, reason: "document_unavailable" };
  }
  const attachments: LibraryEmailAttachment[] = [];
  let remaining = MAX_ATTACHMENT_BYTES;
  for (const id of ids) {
    const res = rows.find((r) => r.document_id === id && r.state === "reserved");
    if (!res) return { ok: false, reason: "document_unavailable" };
    const doc = await db.from("company_documents")
      .select("id,name,doc_type,description,file_path,file_name")
      .eq("id", id).eq("company_id", companyId).maybeSingle();
    if (doc.error || !doc.data || doc.data.file_path !== res.file_path || !safeOriginalPath(companyId, doc.data.file_path)) {
      return { ok: false, reason: "document_unavailable" };
    }
    let filename: string;
    try { filename = documentFilename(doc.data); } catch { return { ok: false, reason: "document_unavailable" }; }
    const ext = filename.split(".").at(-1)?.toLowerCase() ?? "";
    const contentType = DOC_MIME[ext];
    if (!contentType) return { ok: false, reason: "document_unavailable" };
    const signed = await db.storage.from("company-documents").createSignedUrl(doc.data.file_path, 60);
    if (signed.error || !signed.data?.signedUrl) return { ok: false, reason: "document_unavailable" };
    const fetched = await fetch(signed.data.signedUrl, { signal: AbortSignal.timeout(15_000) });
    if (!fetched.ok) return { ok: false, reason: "document_unavailable" };
    const bytes = await readBounded(fetched, remaining);
    if (!bytes || bytes.byteLength === 0) return { ok: false, reason: "document_unavailable" };
    remaining -= bytes.byteLength;
    attachments.push({ filename, contentType, bytes });
  }
  return { ok: true, attachments };
}

/** Files a person attached to the draft, within the bytes the library documents left. */
async function loadManualEmailAttachments(
  db: SupabaseClient,
  companyId: string,
  rows: ManualAttachment[],
  remainingBytes: number,
): Promise<{ ok: true; attachments: LibraryEmailAttachment[] } | { ok: false; reason: string }> {
  const attachments: LibraryEmailAttachment[] = [];
  let remaining = remainingBytes;
  for (const a of rows) {
    if (a.state !== "reserved" || !(await libraryFileCurrent(db, companyId, a))) return { ok: false, reason: "document_unavailable" };
    const filename = manualAttachmentFilename(a);
    const ext = filename.split(".").at(-1)?.toLowerCase() ?? "";
    const contentType = a.kind === "library" ? DOC_MIME[ext] : (MANUAL_ATTACHMENT_TYPES[a.mime] ? a.mime : undefined);
    if (!contentType) return { ok: false, reason: "document_unavailable" };
    const signed = await db.storage.from(manualAttachmentBucket(a.kind)).createSignedUrl(a.filePath, 60);
    if (signed.error || !signed.data?.signedUrl) return { ok: false, reason: "document_unavailable" };
    const fetched = await fetch(signed.data.signedUrl, { signal: AbortSignal.timeout(15_000) });
    if (!fetched.ok) return { ok: false, reason: "document_unavailable" };
    const bytes = await readBounded(fetched, remaining);
    if (!bytes || bytes.byteLength === 0) return { ok: false, reason: "document_unavailable" };
    remaining -= bytes.byteLength;
    attachments.push({ filename, contentType, bytes });
  }
  return { ok: true, attachments };
}

/**
 * MAILBOX_CHANGE_REPLY: what a reply sent as a new mail carries so the customer recognises the conversation: our latest
 * sent reply and the quote sent earlier (still current, not withdrawn or declined), attached again when `pdfBudget`
 * allows. `pdfBudget` null = the reply carries its own quote, so no earlier one is named. Never throws.
 */
async function loadNewMailContext(
  db: SupabaseClient,
  companyId: string,
  threadId: string,
  messageId: string,
  pdfBudget: number | null,
): Promise<{ quoteLine: string | null; quoteNr: string | null; pdf: LibraryEmailAttachment | null; ourLastReply: string | null }> {
  const out: { quoteLine: string | null; quoteNr: string | null; pdf: LibraryEmailAttachment | null; ourLastReply: string | null } = { quoteLine: null, quoteNr: null, pdf: null, ourLastReply: null };
  try {
    const [last, earlier] = await Promise.all([
      db.from("messages").select("text").eq("company_id", companyId).eq("thread_id", threadId).in("from", ["vv", "ai"])
        .eq("delivery_status", "sent").neq("id", messageId).order("sent_at", { ascending: false }).limit(1).maybeSingle(),
      pdfBudget === null
        ? Promise.resolve({ data: null, error: null })
        : db.from("sent_quotes").select("quote_nr,prisform,pdf_path,created_at,decision,superseded_at").eq("company_id", companyId)
          .eq("thread_id", threadId).neq("message_id", messageId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (!last.error && typeof last.data?.text === "string") out.ourLastReply = last.data.text;
    const q = earlier.error ? null : (earlier.data as Record<string, unknown> | null);
    const prisform = q?.["prisform"];
    if (!q || typeof q["quote_nr"] !== "string" || (prisform !== "fast" && prisform !== "ungefar") || !earlierQuoteStillCurrent({ decision: q["decision"], superseded_at: q["superseded_at"] })) return out;
    const pdfPath = q["pdf_path"];
    if (typeof pdfPath === "string" && safeCompanyPath(companyId, pdfPath) && pdfBudget !== null && pdfBudget > 0) {
      try {
        const signed = await db.storage.from(QUOTE_PDF_BUCKET).createSignedUrl(pdfPath, 60);
        const fetched = signed.error || !signed.data?.signedUrl ? null : await fetch(signed.data.signedUrl, { signal: AbortSignal.timeout(15_000) });
        const bytes = fetched?.ok ? await readBounded(fetched, pdfBudget) : null;
        if (bytes && bytes.byteLength > 0) out.pdf = { filename: sentQuoteFilename(q["quote_nr"], prisform), contentType: "application/pdf", bytes };
      } catch { /* the line below then does not promise an attachment */ }
    }
    out.quoteNr = q["quote_nr"];
    out.quoteLine = earlierQuoteLine({ quoteNr: q["quote_nr"], prisform, sentAt: String(q["created_at"] ?? ""), attached: out.pdf !== null });
  } catch { /* context is optional */ }
  return out;
}

// The local part may contain an apostrophe (o'brien@kund.se); separators that could add a recipient are refused.
const EMAIL_RE = /^[^\s<>@,";:()]+@[^\s<>@,"';:()]+\.[^\s<>@,"';:()]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const enc = new TextEncoder();
function safeEqual(a: string, b: string): boolean {
  const x = enc.encode(a),
    y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const expected = Deno.env.get("INTERNAL_FUNCTION_KEY") ?? "";
  const supplied = req.headers.get("x-internal-key") ?? "";
  if (expected.length < 32 || !safeEqual(supplied, expected))
    return json({ error: "Åtkomst nekad." }, 401);

  const input = (await req.json().catch(() => null)) as {
    message_id?: unknown;
    quote_portal_url?: unknown;
    quote_confirmation_id?: unknown;
  } | null;

  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const flagEnv = (name: string) => Deno.env?.get?.(name);

  // Confirmation email after customer approves a final quote on /offert/$token (M3, QUOTE_PORTAL=true).
  // Sent from the company's connected mailbox in the same email thread with the accepted receipt PDF.
  if (typeof input?.quote_confirmation_id === "string" && UUID_RE.test(input.quote_confirmation_id)) {
    if (!isQuotePortalEnabled(Deno.env?.get?.("QUOTE_PORTAL"))) return json({ ok: true, skipped: true });
    const sqRes = await db
      .from("sent_quotes")
      .select("id,company_id,thread_id,quote_nr,prisform,decision,decided_name,decided_at,pdf_path,accepted_pdf_path,confirmation_message_id")
      .eq("id", input.quote_confirmation_id)
      .maybeSingle();
    if (sqRes.error || !sqRes.data) return json({ ok: false, reason: "not_sendable" }, 404);
    const sq = sqRes.data as Record<string, unknown>;
    if (sq["decision"] !== "accepted" || sq["prisform"] !== "fast" || sq["confirmation_message_id"] != null) {
      return json({ ok: true, skipped: true });
    }
    const cid = String(sq["company_id"]);
    const tid = String(sq["thread_id"]);
    const quoteNr = String(sq["quote_nr"] ?? "");
    const decidedName = typeof sq["decided_name"] === "string" ? sq["decided_name"] : "";
    const [threadRes, connRes, parentRes, companyRes] = await Promise.all([
      db.from("threads").select("customer_id,job").eq("id", tid).eq("company_id", cid).maybeSingle(),
      db.from("email_connections").select("grant_id,status").eq("company_id", cid).maybeSingle(),
      loadEmailReplyParent(db, cid, tid, flagEnv),
      db.from("companies").select("name,signature").eq("id", cid).maybeSingle(),
    ]);
    const grant = connRes.data?.status === "active" ? (connRes.data.grant_id as string) : null;
    if (!grant || !threadRes.data) return json({ ok: true, skipped: true });
    const custRes = await db.from("customers").select("name,email").eq("id", threadRes.data.customer_id).eq("company_id", cid).maybeSingle();
    const custTo = custRes.data?.email?.trim().toLowerCase();
    if (!custTo || !EMAIL_RE.test(custTo)) return json({ ok: true, skipped: true });

    const pdfPath = (typeof sq["accepted_pdf_path"] === "string" && sq["accepted_pdf_path"]) || (typeof sq["pdf_path"] === "string" ? sq["pdf_path"] : "");
    let confAtts: LibraryEmailAttachment[] | undefined;
    if (pdfPath && safeOriginalPath(cid, pdfPath)) {
      const signed = await db.storage.from(QUOTE_PDF_BUCKET).createSignedUrl(pdfPath, 60);
      if (!signed.error && signed.data?.signedUrl) {
        const fetched = await fetch(signed.data.signedUrl, { signal: AbortSignal.timeout(15_000) });
        if (fetched.ok) {
          const bytes = await readBounded(fetched, MAX_ATTACHMENT_BYTES);
          if (bytes && bytes.byteLength > 0) {
            confAtts = [{
              filename: sentQuoteFilename(quoteNr, "fast").replace(/\.pdf$/i, "-godkand.pdf"),
              contentType: "application/pdf",
              bytes,
            }];
          }
        }
      }
    }
    const companyName = companyRes.data?.name ?? "Företaget";
    const sig = companyRes.data?.signature?.trim() || companyName;
    const confText = `Hej${decidedName ? ` ${decidedName.split(" ")[0]}` : ""}!\n\nTack för ditt godkännande av Offert #${quoteNr}. Vi har tagit emot din bekräftelse och återkommer inom kort för att boka tid.${confAtts?.length ? " Din godkända offert ligger bifogad som PDF." : ""}\n\nMed vänlig hälsning,\n${sig}`;
    const baseSubj = String(parentRes.data?.email_subject ?? threadRes.data.job ?? `Offert #${quoteNr}`).trim() || `Offert #${quoteNr}`;
    const confSubj = /^(re|sv):/i.test(baseSubj) ? baseSubj : `Re: ${baseSubj}`;
    try {
      const sent = await sendReplyWithRfcId({
        grantId: grant,
        to: { email: custTo, ...(custRes.data?.name ? { name: custRes.data.name } : {}) },
        subject: confSubj,
        html: renderHtml(confText),
        fallbackHtml: typeof parentRes.data?.text === "string" ? renderHtmlWithQuote(confText, parentRes.data.text) : null,
        replyToMessageId: parentRes.data?.provider_message_id ?? null,
        ...(confAtts ? { attachments: confAtts } : {}),
      });
      const savedMsg = await db
        .from("messages")
        .insert({
          company_id: cid,
          thread_id: tid,
          from: "vv",
          channel: "email",
          text: confText,
          provider_message_id: sent.id,
          rfc_message_id: sent.rfcMessageId,
          delivery_status: "sent",
        })
        .select("id")
        .maybeSingle();
      if (savedMsg.data?.id) {
        await db.from("sent_quotes").update({ confirmation_message_id: savedMsg.data.id }).eq("id", String(sq["id"])).eq("company_id", cid);
      }
      return json({ ok: true, provider_message_id: sent.id });
    } catch (e) {
      console.error("[email-send] quote confirmation failed:", e instanceof Error ? e.message : "unknown");
      return json({ ok: false, reason: sendFailureReason(e) });
    }
  }

  const messageId = typeof input?.message_id === "string" ? input.message_id : "";
  if (!UUID_RE.test(messageId))
    return json({ ok: false, reason: "invalid_message" }, 400);

  const autoReplyFlag = parseChannelAutoReplyFlag(Deno.env.get("CHANNEL_AUTOREPLY")).includes("email");
  const msgQuery = db
    .from("messages")
    .select("id,company_id,thread_id,text,from,approved_by,document_ids")
    .eq("id", messageId)
    .eq("channel", "email")
    .eq("delivery_status", "sending");
  const msg = await (autoReplyFlag
    ? msgQuery.in("from", ["vv", "ai"])
    : msgQuery.eq("from", "vv").not("approved_by", "is", null)
  ).maybeSingle();
  if (msg.error) return json({ ok: false, reason: "lookup_failed" }, 500);
  if (!msg.data) return json({ ok: false, reason: "not_sendable" }, 409);
  const {
    company_id: companyId,
    thread_id: threadId,
    text,
    from: senderKind,
    approved_by: approvedBy,
    document_ids: documentIds,
  } = msg.data as {
    company_id: string;
    thread_id: string;
    text: string;
    from: string;
    approved_by: string | null;
    document_ids?: unknown;
  };
  const isAutoReply = autoReplyFlag && senderKind === "ai";
  if (senderKind === "vv" && !approvedBy) {
    return json({ ok: false, reason: "not_sendable" }, 409);
  }
  if (isAutoReply) {
    const verified = await db.rpc("estim_channel_autoreply_verify_email_send", { p_message_id: messageId });
    if (verified.error || verified.data !== true) {
      return json({ ok: false, reason: "not_sendable" }, 409);
    }
  }

  const [thread, conn, parent] = await Promise.all([
    db
      .from("threads")
      .select("customer_id,job,pending_sender")
      .eq("id", threadId)
      .eq("company_id", companyId)
      .maybeSingle(),
    db
      .from("email_connections")
      .select("grant_id,status,email")
      .eq("company_id", companyId)
      .maybeSingle(),
    // The customer's latest mail in this thread (or across its conversation when CASES covers email): the reply goes into the same mail thread.
    loadEmailReplyParent(db, companyId, threadId, flagEnv),
  ]);
  if (thread.error || conn.error || parent.error)
    return json({ ok: false, reason: "lookup_failed" }, 500);
  if (!thread.data) return json({ ok: false, reason: "thread_missing" });
  if (thread.data.pending_sender != null)
    return json({ ok: false, reason: "pending_sender" }, 409);

  const mailbox = conn.data?.status === "active" ? (conn.data.grant_id as string) : null;
  if (!mailbox) {
    // A thread that arrived by mail needs the mailbox: report it. A pasted/demo thread has nothing to deliver (old behaviour).
    return parent.data
      ? json({ ok: false, reason: "mailbox_not_connected" })
      : json({ ok: true, skipped: true });
  }

  // IP_EMAIL_LOOP_GUARD (email part): an AI send counts AI replies toward the hourly cap (a person's send keeps today's
  // cap on people's replies only) and carries Auto-Submitted / X-Estim-Auto. Off (or unset while TEST_COMPANY is off):
  // no read, and the cap query and the send are exactly as before.
  const loopGuard = emailFlagMayBeOn(flagEnv, LOOP_GUARD_FLAG) &&
    (await featureChannelsForCompany(flagEnv, db, companyId, LOOP_GUARD_FLAG)).includes("email");

  // Hourly cap per company (EMAIL_HOURLY_CAP, default 30).
  const since = new Date(Date.now() - 3_600_000).toISOString();
  const recentQuery = db
    .from("messages")
    .select("id", { count: "exact", head: true })
    .eq("company_id", companyId);
  const capSenders = hourlyCapSenders(loopGuard, isAutoReply);
  const recent = await (capSenders.length > 1 ? recentQuery.in("from", capSenders) : recentQuery.eq("from", "vv"))
    .eq("channel", "email")
    .in("delivery_status", ["sending", "sent"])
    .gte("created_at", since);
  if (recent.error) return json({ ok: false, reason: "lookup_failed" }, 500);
  if ((recent.count ?? 0) > optNumber("EMAIL_HOURLY_CAP", 30))
    return json({ ok: false, reason: "rate_limited" });

  const customer = await db
    .from("customers")
    .select("name,email")
    .eq("id", thread.data.customer_id)
    .eq("company_id", companyId)
    .maybeSingle();
  if (customer.error) return json({ ok: false, reason: "lookup_failed" }, 500);
  const to = customer.data?.email?.trim().toLowerCase();
  if (!to || !EMAIL_RE.test(to)) return json({ ok: false, reason: "no_recipient" });

  let attachments: LibraryEmailAttachment[] | undefined;
  let manualRows: ManualAttachment[] = [];
  let sentQuote: SentQuoteRecord | null = null;
  if (isAutoReply) {
    const loaded = await loadReservedEmailAttachments(db, companyId, messageId, text, documentIds);
    if (!loaded.ok) return json({ ok: false, reason: loaded.reason });
    if (loaded.attachments.length > 0) attachments = loaded.attachments;
  } else {
    // An approved reply carries the library documents reserved from its draft, any attached quote PDF (QUOTE_DELIVERY),
    // and the files a person attached. Without any of them, nothing is loaded and the send is exactly as before.
    const manual = await loadManualAttachments(db, companyId, messageId);
    if (!manual.ok) return json({ ok: false, reason: "lookup_failed" }, 500);
    manualRows = manual.rows;
    const quoteAttachments: LibraryEmailAttachment[] = [];
    if (isQuoteDeliveryEnabled(Deno.env?.get?.("QUOTE_DELIVERY"))) {
      const sq = await loadSentQuoteForMessage(db, companyId, messageId);
      if (!sq.ok) return json({ ok: false, reason: "document_unavailable" });
      if (sq.quote) {
        const signed = await db.storage.from(QUOTE_PDF_BUCKET).createSignedUrl(sq.quote.pdfPath, 60);
        if (signed.error || !signed.data?.signedUrl) return json({ ok: false, reason: "document_unavailable" });
        const fetched = await fetch(signed.data.signedUrl, { signal: AbortSignal.timeout(15_000) });
        if (!fetched.ok) return json({ ok: false, reason: "document_unavailable" });
        const bytes = await readBounded(fetched, MAX_ATTACHMENT_BYTES);
        if (!bytes || bytes.byteLength === 0) return json({ ok: false, reason: "document_unavailable" });
        quoteAttachments.push({
          filename: sentQuoteFilename(sq.quote.quoteNr, sq.quote.prisform),
          contentType: "application/pdf",
          bytes,
        });
        sentQuote = sq.quote;
      }
    }
    const libraryIds = Array.isArray(documentIds) ? documentIds.filter((x) => typeof x === "string" && x.length > 0) : [];
    if (libraryIds.length > 0 || manualRows.length > 0 || quoteAttachments.length > 0) {
      const library = libraryIds.length > 0
        ? await loadReservedEmailAttachments(db, companyId, messageId, text, documentIds)
        : { ok: true as const, attachments: [] as LibraryEmailAttachment[] };
      if (!library.ok) return json({ ok: false, reason: library.reason });
      const used =
        library.attachments.reduce((sum, a) => sum + a.bytes.byteLength, 0) +
        quoteAttachments.reduce((sum, a) => sum + a.bytes.byteLength, 0);
      if (used > MAX_ATTACHMENT_BYTES) return json({ ok: false, reason: "document_unavailable" });
      const extra = await loadManualEmailAttachments(db, companyId, manualRows, MAX_ATTACHMENT_BYTES - used);
      if (!extra.ok) return json({ ok: false, reason: extra.reason });
      const all = [...quoteAttachments, ...library.attachments, ...extra.attachments];
      if (all.length > 0) attachments = all;
      // Claim each reserved attachment once; another delivery that took one already must not send it again.
      for (const a of manualRows) {
        if (!(await claimManualAttachment(db, a.id))) return json({ ok: false, reason: "document_unavailable" });
      }
    }
  }

  const base =
    String(parent.data?.email_subject ?? thread.data.job ?? "Din förfrågan").trim() ||
    "Din förfrågan";
  const subject = /^(re|sv):/i.test(base) ? base : `Re: ${base}`;
  try {
    const parentText = typeof parent.data?.text === "string" ? parent.data.text : null;
    const verifiedPortalUrl =
      sentQuote && isQuotePortalEnabled(Deno.env?.get?.("QUOTE_PORTAL"))
        ? await verifyPortalUrlMatchesHash(input?.quote_portal_url, sentQuote.tokenHash)
        : null;
    const html = sentQuote
      ? renderQuoteCardEmailHtml({ replyText: text, snapshot: sentQuote.snapshot, ...(verifiedPortalUrl ? { portalUrl: verifiedPortalUrl } : {}) })
      : renderHtml(text);
    // MAILBOX_CHANGE_REPLY: a reply that cannot continue the customer's mail thread (the mail came in to another
    // mailbox) goes out as a new mail that says so. Off: the fallback text and the retry rule are exactly as before.
    const mailboxChange = mailboxChangeReplyEnabled(Deno.env?.get?.("MAILBOX_CHANGE_REPLY"));
    const fallbackText = mailboxChange ? withNewAddressNote(text) : text;
    let sentAsNew = false;
    // Known before sending (message_mailboxes): the customer's mail came in to another mailbox than the connected one.
    // The draft already carried the note for the person approving, so the approved text goes out as it is, as a new
    // mail with the conversation quoted; the earlier quote's PDF follows only while the text still names that quote.
    // Unknown mailbox (no row, missing table, failed read): null, and the refused-send retry below works as before.
    let knownChange: { html: string; attachments: LibraryEmailAttachment[] | undefined } | null = null;
    const parentId = (parent.data as { id?: unknown } | null)?.id;
    if (mailboxChange && typeof parentId === "string" && mailboxChanged(await receivedMailbox(db, companyId, parentId), (conn.data as { email?: unknown } | null)?.email)) {
      const used = (attachments ?? []).reduce((sum, a) => sum + a.bytes.byteLength, 0);
      const ctx = await loadNewMailContext(db, companyId, threadId, messageId, sentQuote ? null : MAX_ATTACHMENT_BYTES - used);
      const quoted = quotedContext(parentText, ctx.ourLastReply);
      const pdf = ctx.pdf && ctx.quoteNr && mentionsQuote(text, ctx.quoteNr) ? ctx.pdf : null;
      knownChange = {
        html: sentQuote
          ? renderQuoteCardEmailHtml({ replyText: text, snapshot: sentQuote.snapshot, ...(verifiedPortalUrl ? { portalUrl: verifiedPortalUrl } : {}), ...(quoted ? { quotedParentText: quoted } : {}) })
          : quoted ? renderHtmlWithQuote(text, quoted) : renderHtml(text),
        attachments: pdf ? [...(attachments ?? []), pdf] : attachments,
      };
      sentAsNew = true;
    }
    const fallbackHtml = parentText
      ? sentQuote
        ? renderQuoteCardEmailHtml({ replyText: fallbackText, snapshot: sentQuote.snapshot, ...(verifiedPortalUrl ? { portalUrl: verifiedPortalUrl } : {}), quotedParentText: parentText })
        : renderHtmlWithQuote(fallbackText, parentText)
      : null;
    const { id, rfcMessageId } = await sendReplyWithRfcId({
      grantId: mailbox,
      to: { email: to, ...(customer.data?.name ? { name: customer.data.name } : {}) },
      subject,
      html: knownChange?.html ?? html,
      fallbackHtml: knownChange ? null : fallbackHtml,
      replyToMessageId: knownChange ? null : (parent.data?.provider_message_id ?? null),
      ...((knownChange ? knownChange.attachments : attachments) ? { attachments: (knownChange ? knownChange.attachments : attachments)! } : {}),
      ...(isAutoReply ? { requireProviderId: true } : {}),
      ...(isAutoReply && loopGuard ? { autoReplyHeaders: true } : {}),
      ...(mailboxChange && !knownChange
        ? {
            newMailOnInvalidReply: true,
            onSentAsNew: () => { sentAsNew = true; },
            // Built only if the thread link is refused: the new mail names the quote the customer already got
            // (attached again when it fits) and quotes our latest reply. Any failed read leaves that part out.
            prepareFallback: async () => {
              const used = (attachments ?? []).reduce((sum, a) => sum + a.bytes.byteLength, 0);
              const ctx = await loadNewMailContext(db, companyId, threadId, messageId, sentQuote ? null : MAX_ATTACHMENT_BYTES - used);
              const replyText = newMailReplyText(text, ctx.quoteLine);
              const quoted = quotedContext(parentText, ctx.ourLastReply);
              const all = ctx.pdf ? [...(attachments ?? []), ctx.pdf] : attachments;
              return {
                html: sentQuote
                  ? renderQuoteCardEmailHtml({ replyText, snapshot: sentQuote.snapshot, ...(verifiedPortalUrl ? { portalUrl: verifiedPortalUrl } : {}), quotedParentText: quoted })
                  : renderHtmlWithQuote(replyText, quoted),
                ...(all ? { attachments: all } : {}),
              };
            },
          }
        : {}),
    });
    if (rfcMessageId) {
      const savedRfc = await db
        .from("messages")
        .update({ rfc_message_id: rfcMessageId })
        .eq("id", messageId)
        .eq("company_id", companyId);
      if (savedRfc.error) console.error("[email-send] could not save rfc_message_id");
    }
    for (const a of manualRows) await markManualAttachment(db, a.id, "sent", id ?? null);
    return json({ ok: true, provider_message_id: id, ...(mailboxChange && sentAsNew ? { sent_as_new: true } : {}) });
  } catch (e) {
    for (const a of manualRows) await markManualAttachment(db, a.id, "unknown");
    console.error("[email-send] send failed:", e instanceof Error ? e.message : "unknown"); // never log mail content
    return json({ ok: false, reason: sendFailureReason(e) });
  }
});
