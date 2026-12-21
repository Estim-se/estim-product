// IP-B1 (loop protection) and IP-B2 (no mail lost silently): the pure rules for both email flags.
// Import-free apart from the shared flag rules, so the Edge Deno tests and the app's Vitest suite run the same code.
// Rules: never log mail content, addresses, subjects or header values; reasons are short codes.
//
//   IP_EMAIL_LOOP_GUARD (part email): AI mails carry Auto-Submitted and X-Estim-Auto, the hourly send cap counts AI
//     replies too, and incoming auto-replies, bounces and estim's own AI mails are skipped (loopSkipReason). A mail
//     fetched without headers records no automatic-send proof.
//   IP_EMAIL_INTAKE (part email): an empty mail is stored with its subject, no-reply mail is quarantined at every
//     level, skipped mail is audited, bulk/list mail is triaged and kept as a request, inline images and mislabelled
//     files are kept, Delivered-To/X-Original-To count for the watch address, the RFC Message-ID dedupes, Nylas is
//     answered before the work and mail sorting has its own AI cap.

import { type EnvRead, partSecretStates, testCompaniesOn } from "./feature-flag.ts";
import { ALLOWED_ATTACHMENT_TYPES, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, MAX_TOTAL_ATTACHMENT_BYTES } from "./mail-format.ts";

export const LOOP_GUARD_FLAG = "IP_EMAIL_LOOP_GUARD";
export const INTAKE_FLAG = "IP_EMAIL_INTAKE";

/**
 * Whether an email-part flag can be on for any company, without a database read. False when the secret turns the
 * email part off, or leaves it to the page while TEST_COMPANY is off: then nothing more is read (flag-off call lists).
 */
export function emailFlagMayBeOn(env: EnvRead, flag: string): boolean {
  const state = partSecretStates(env(flag), ["email"])["email"];
  if (state === "live") return true;
  if (state === "page") return testCompaniesOn(env("TEST_COMPANY"));
  return false;
}

/* ---------- IP-B1: loop protection ---------- */

/**
 * Header sets for an AI reply (never a person's approved reply), tried in order: RFC 3834 plus our markers; then only
 * X- headers (Microsoft Graph refuses other custom headers); then none, so a marker can never cost the reply.
 * X-Auto-Response-Suppress keeps Exchange from answering an AI reply with an out-of-office or auto-reply; delivery
 * reports (NDR, DR) are not suppressed, so a bounced AI reply still comes back.
 */
export const AUTO_REPLY_HEADER_TIERS: readonly (readonly { name: string; value: string }[])[] = [
  [
    { name: "Auto-Submitted", value: "auto-replied" },
    { name: "X-Auto-Response-Suppress", value: "OOF, AutoReply" },
    { name: "X-Estim-Auto", value: "1" },
  ],
  [
    { name: "X-Auto-Response-Suppress", value: "OOF, AutoReply" },
    { name: "X-Estim-Auto", value: "1" },
  ],
];
export const AUTO_REPLY_HEADERS = AUTO_REPLY_HEADER_TIERS[0]!;

/**
 * Subjects an auto-responder or a delivery report starts with. Matched at the very start only (an auto-reply puts its
 * word first; "SV: Automatiskt svar: …" is a person answering one), and the word must be followed by a colon or end
 * the subject, so "Frånvaro av värme" and "Out of office (kontor) renovering" are customers' subjects.
 */
const AUTO_SUBJECT =
  /^(autosvar|automatiskt svar|automatic reply|auto[- ]?reply|autoreply|out of (the )?office|fr[åa]nvaro(meddelande)?|abwesenheitsnotiz|undeliverable|olevererbart|kan inte levereras|mail delivery failed|returned mail)\s*(:|$)|^delivery status notification\s*(:|\(|$)/i;

/** Headers that only automatic or server-generated mail carries; a subject rule needs one when headers exist. */
function automaticHeader(h: { name: string; value: string }): boolean {
  const name = h.name.trim().toLowerCase();
  if (name === "return-path") return h.value.trim() === "<>";
  return name === "x-ms-exchange-generated-message-source" || name === "x-ms-exchange-inbox-rules-loop" || name === "x-loop" ||
    name === "auto-submitted" || name === "x-auto-response-suppress";
}

export interface LoopMail {
  from: { email: string }[];
  subject?: string | null;
  headers: { name: string; value: string }[];
}

/**
 * A reason to skip a mail that shouldSkip (nylas.ts) lets through but that only an automatic sender writes, or null.
 * Read only while IP_EMAIL_LOOP_GUARD covers email. A subject alone decides only when the provider gave no headers.
 */
export function loopSkipReason(msg: LoopMail): string | null {
  const from = msg.from[0]?.email.trim().toLowerCase() ?? "";
  // Exchange non-delivery reports: MicrosoftExchange329e71ec88ae4615bbc36ab6ce41109e@contoso.com
  if (/^microsoftexchange[0-9a-f]*@/i.test(from)) return "automated_sender";
  for (const h of msg.headers) {
    const name = h.name.trim().toLowerCase();
    const value = h.value.trim();
    if (name === "x-estim-auto") return "estim_auto_reply";
    if (name === "precedence" && /auto[_-]?reply/i.test(value)) return "auto_reply";
    if (name === "x-autoreply" || name === "x-autorespond" || name === "x-autoresponder") return "auto_reply";
    if (name === "x-failed-recipients") return "bounce";
    if (name === "content-type" && /^multipart\/report\b/i.test(value)) return "bounce";
  }
  const subject = (msg.subject ?? "").trim();
  if (AUTO_SUBJECT.test(subject) && (msg.headers.length === 0 || msg.headers.some(automaticHeader))) return "auto_reply_subject";
  return null;
}

/** Reasons loopSkipReason gives: audited while the loop guard covers email, also without IP_EMAIL_INTAKE. */
const LOOP_REASONS = new Set(["automated_sender", "estim_auto_reply", "auto_reply", "bounce", "auto_reply_subject"]);

/**
 * The hourly send cap's `from` values. An AI send counts AI replies too while the loop guard covers email; a person's
 * send keeps today's cap on people's replies only, so a busy auto-reply hour never blocks a person.
 */
export function hourlyCapSenders(loopGuard: boolean, autoReply: boolean): string[] {
  return loopGuard && autoReply ? ["vv", "ai"] : ["vv"];
}

/** A provider answer that refused the request itself (nothing was sent), so a send with fewer headers may follow. */
export function refusedRequest(e: unknown): boolean {
  if (typeof e !== "object" || e === null) return false;
  const status = (e as { status?: unknown }).status;
  if (status === 400 || status === 422) return true;
  const message = e instanceof Error ? e.message : "";
  return /^nylas_send_(400|422)$/.test(message);
}

/* ---------- IP-B2: intake ---------- */

/** The text stored for a mail whose body is empty after cleaning (D1): its subject, else a placeholder. */
export function emptyMailText(subject: string | null | undefined, attachments: number): string {
  const s = (subject ?? "").replace(/[\r\n]+/g, " ").trim();
  if (s) return s.slice(0, 500);
  return attachments > 0 ? "(inget meddelande, se bilagor)" : "(inget meddelande)";
}

const ADDRESS = /<?([^\s<>@,;"']+@[^\s<>@,;"']+\.[^\s<>@,;"']+)>?/;

/** The first address in a header value such as `"Anna" <anna@x.se>, b@y.se`. */
function firstAddress(value: string): string | null {
  const match = ADDRESS.exec(value);
  return match ? match[1]!.toLowerCase() : null;
}

/** The Reply-To address (D2): a possible customer address, shown for a person's approval, never sent to automatically. */
export function replyToAddress(headers: { name: string; value: string }[], fromEmail: string): string | null {
  const from = fromEmail.trim().toLowerCase();
  for (const h of headers) {
    if (h.name.trim().toLowerCase() !== "reply-to") continue;
    const address = firstAddress(h.value);
    if (address && address !== from) return address;
  }
  return null;
}

/** Envelope recipients that BCC and forwarded mail carry instead of To/Cc (D13). */
export function envelopeRecipients(headers: { name: string; value: string }[]): string[] {
  const out: string[] = [];
  for (const h of headers) {
    const name = h.name.trim().toLowerCase();
    if (name !== "delivered-to" && name !== "x-original-to") continue;
    for (const part of h.value.split(",")) {
      const address = firstAddress(part);
      if (address) out.push(address);
    }
  }
  return out;
}

/**
 * Skip reasons that are not audited: our own mail (every sent reply would leave a row) and mail to the owner's other
 * addresses. Everything else is, with IP_EMAIL_INTAKE; loop-guard reasons also with IP_EMAIL_LOOP_GUARD alone.
 */
const NOT_AUDITED = new Set(["own_message", "estim_system_mail", "not_addressed_to_watch_address"]);
export function auditedSkip(reason: string, flags: { loopGuard: boolean; intake: boolean }): boolean {
  if (NOT_AUDITED.has(reason)) return false;
  return flags.intake || (flags.loopGuard && LOOP_REASONS.has(reason));
}

/** A mail an automatic sender hides behind list headers (shouldSkip returns at the first header it knows). */
function hiddenAutoReason(headers: { name: string; value: string }[]): string | null {
  for (const h of headers) {
    const name = h.name.trim().toLowerCase();
    if (name === "auto-submitted" && !/^no$/i.test(h.value.trim())) return "auto_submitted";
    if (name === "x-auto-response-suppress") return "auto_response";
  }
  return null;
}

/** A calendar answer ("Accepterat: Platsbesök"): METHOD=REPLY in a text/calendar part. Never a request. */
export function calendarReply(msg: { headers: { name: string; value: string }[]; attachments?: { content_type: string }[] }): boolean {
  const reply = (type: string) => /text\/calendar/i.test(type) && /method\s*=\s*"?reply/i.test(type);
  return msg.headers.some((h) => h.name.trim().toLowerCase() === "content-type" && reply(h.value)) ||
    (msg.attachments ?? []).some((a) => reply(a.content_type));
}

export interface SkipMail extends LoopMail {
  to: { email: string }[];
  cc: { email: string }[];
  attachments?: { content_type: string }[];
}

/**
 * The webhook's skip decision after shouldSkip (`base`): the watch address also through Delivered-To/X-Original-To,
 * the loop guard's reasons, calendar answers, and list/bulk mail turned into a mail to sort (`bulk`) only when no
 * automatic sender hides behind the list headers and it is addressed to the watch address. Flags off: `base`.
 */
export function intakeSkip(
  msg: SkipMail,
  base: string | null,
  watchAddress: string | null | undefined,
  flags: { loopGuard: boolean; intake: boolean },
): { reason: string | null; bulk: "mailing_list" | "bulk" | null } {
  const watch = watchAddress?.trim().toLowerCase() || null;
  const addressed = () =>
    !watch || [...msg.to, ...msg.cc].some((a) => a.email.trim().toLowerCase() === watch) ||
    envelopeRecipients(msg.headers).includes(watch);
  let reason = base;
  if (flags.intake && reason === "not_addressed_to_watch_address" && addressed()) reason = null;
  if (flags.loopGuard && (reason === null || triagedBulk(reason))) reason = loopSkipReason(msg) ?? reason;
  if (flags.intake && reason === null && calendarReply(msg)) reason = "calendar_reply";
  if (flags.intake && triagedBulk(reason)) {
    const hidden = hiddenAutoReason(msg.headers);
    if (hidden) return { reason: hidden, bulk: null };
    if (!addressed()) return { reason: "not_addressed_to_watch_address", bulk: null };
    return { reason: null, bulk: reason };
  }
  return { reason, bulk: null };
}

/**
 * The Reply-To address offered for a no-reply lead (D2): only when the sender passed the authentication check, the
 * mail has one From, and the address is not the company's own mailbox or watch address. A suggestion for a person.
 */
export function trustedReplyTo(
  headers: { name: string; value: string }[],
  fromEmail: string,
  verdict: string,
  own: (string | null | undefined)[],
): string | null {
  if (verdict !== "pass") return null;
  const address = replyToAddress(headers, fromEmail);
  const ours = own.map((a) => (a ?? "").trim().toLowerCase()).filter(Boolean);
  return address && !ours.includes(address) ? address : null;
}

/** shouldSkip reasons that are triaged instead of dropped (D3): lead platforms often send with List-Unsubscribe. */
export function triagedBulk(reason: string | null): reason is "mailing_list" | "bulk" {
  return reason === "mailing_list" || reason === "bulk";
}

/** Inline images at least this large are photos, not signature logos (D12). */
export const INLINE_IMAGE_MIN_BYTES = 20 * 1024;

/** The attachments offered for download, real files first so inline photos never take a PDF's place in the limits. */
export function offeredAttachments<T extends { is_inline: boolean; content_type: string; size: number }>(items: T[]): T[] {
  return [...items.filter((a) => !a.is_inline), ...items.filter((a) => a.is_inline && attachmentWanted(a))];
}

/** Whether an attachment is offered for download at all (D12): files, and inline images that are not tiny. */
export function attachmentWanted(a: { is_inline: boolean; content_type: string; size: number }): boolean {
  if (!a.is_inline) return true;
  return /^image\//i.test(a.content_type) && a.size >= INLINE_IMAGE_MIN_BYTES;
}

/** Declared types that may hide a PDF or an image (D12): the bytes decide. */
export function sniffable(type: string): boolean {
  const t = type.toLowerCase().split(";")[0]!.trim();
  return t === "" || t === "application/octet-stream" || t === "binary/octet-stream" || t === "application/x-download";
}

/**
 * pickAttachments (mail-format.ts) that also lets through a file whose declared type hides its real one: those are
 * downloaded and keptType decides from the bytes. `dropped` counts what was left out (a type the AI cannot read, too
 * large, over the limits): each is one "could not be read".
 */
export function pickIntakeAttachments<T extends { type: string; size: number }>(items: T[]): { kept: T[]; dropped: number } {
  const kept: T[] = [];
  let total = 0;
  for (const item of items) {
    const type = item.type.toLowerCase().split(";")[0]!.trim();
    if (!ALLOWED_ATTACHMENT_TYPES.has(type) && !sniffable(type)) continue;
    // A declared size of 0 is unknown for a sniffed file (some providers leave it out); the download is bounded anyway.
    if (item.size < 0 || item.size > MAX_ATTACHMENT_BYTES || (item.size === 0 && !sniffable(type))) continue;
    if (kept.length >= MAX_ATTACHMENTS || total + item.size > MAX_TOTAL_ATTACHMENT_BYTES) continue;
    kept.push(item);
    total += item.size;
  }
  return { kept, dropped: items.length - kept.length };
}

/** The type a downloaded file is stored as, or null when the AI cannot read it (then it counts as unreadable). */
export function keptType(declared: string, bytes: Uint8Array): string | null {
  const type = declared.toLowerCase().split(";")[0]!.trim();
  if (!sniffable(type)) return type;
  const sniffed = sniffType(bytes);
  // HEIC is recognised but the AI cannot read it: it is reported, never stored as something else.
  return sniffed && ALLOWED_ATTACHMENT_TYPES.has(sniffed) ? sniffed : null;
}

/** The real type of a file from its first bytes, or null when it is none of the kinds we keep. */
export function sniffType(bytes: Uint8Array): string | null {
  const b = bytes;
  const at = (i: number, ...v: number[]) => v.every((x, j) => b[i + j] === x);
  if (at(0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return "application/pdf"; // %PDF-
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp"; // RIFF....WEBP
  if (at(4, 0x66, 0x74, 0x79, 0x70)) {
    // ISO BMFF "ftyp" box: the brand says HEIC/HEIF
    const brand = String.fromCharCode(...b.slice(8, 12));
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand)) return "image/heic";
  }
  return null;
}

/** File extensions for a sniffed type, so a stored name says what the file is. */
const EXTENSIONS: Record<string, string> = {
  "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/heic": ".heic",
};
export function nameForType(name: string, type: string): string {
  const ext = EXTENSIONS[type];
  if (!ext || name.toLowerCase().endsWith(ext) || (type === "image/jpeg" && /\.jpe?g$/i.test(name))) return name;
  return `${name}${ext}`;
}

/** Draft warning when some attachments could not be read or kept (D12). */
export function unreadableWarning(n: number): string {
  return n === 1 ? "1 bilaga kunde inte läsas." : `${n} bilagor kunde inte läsas.`;
}

/** Draft warning for a mail with no text of its own (only a subject, attachments or quoted text): never sent to automatically. */
export const EMPTY_BODY_WARNING =
  "Mejlet hade ingen egen text (bara ämne, bilagor eller citerad text). Läs hela mejlet i inkorgen hos din e-post innan du svarar.";

/** Quarantine warning when the suggested customer address comes from Reply-To. */
export const REPLY_TO_LEAD_WARNING =
  "Mejlet kom från en no-reply-adress. Den föreslagna kundadressen kommer från Reply-To: kontrollera den innan du godkänner avsändaren.";

/** Draft warning when mail sorting reached its own daily cap: the mail is kept for a person, without AI (D13). */
export const TRIAGE_CAP_WARNING =
  "Dagens gräns för AI-sortering av mejl är nådd. Mejlet sparades utan AI: läs det och svara manuellt.";

/** Draft warning for a list/bulk mail kept as a request (D3): it may be a newsletter, so it is never sent automatically. */
export const BULK_KEPT_WARNING =
  "Mejlet skickades som utskick (nyhetsbrev eller formulärtjänst). Kontrollera att det är en förfrågan innan du svarar.";
