// Transactional notifications to the craftsman / company owners.
//
// Two modes:
//  - Default (RESEND_NOTIFY_ENABLED off): "Draft ready" mail is sent through the company's own connected mailbox
//    (Nylas or Unipile), never to the connected mailbox itself (to prevent self-loops). Existing call order and
//    behaviour stay 100% unchanged.
//  - Resend mode (RESEND_NOTIFY_ENABLED=true + RESEND_API_KEY + RESEND_FROM):
//      * Draft / form-quarantine notifications go from estim's own system address (so sole proprietors whose login
//        email equals the connected mailbox still get notified, Sent folders stay clean, and no active mailbox
//        connection is required).
//      * Reconnect alerts go to company owners when a previously active mailbox connection expires or is revoked
//        externally, deduplicated with a 24-hour cooldown (RECONNECT_NOTIFY_COOLDOWN_HOURS).
//      * Optional internal ops alerts go to OPS_ALERT_EMAIL when configured (no customer PII).
//
// All notifications contain NO customer text, only a short note and a link into the app.
// Deduplicated through audit_log and capped at NOTIFY_HOURLY_CAP (default 20) per company and hour.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.119.0";
import { errCode, optNumber } from "./nylas.ts";
import { sendReply } from "./mail-provider.ts";
import { escapeHtml } from "./mail-format.ts";
import { cardMailHtml, cardMailText } from "./email-card.ts";
import { priceGapNames, priceGapOn } from "./price-gap.ts";
import { channelOn, featureChannelsForCompany } from "./feature-flag.ts";
import { hasCaseChoiceWait } from "./case-reply.ts";
import { jobAskNames } from "./job-bank.ts";
import { handPriceText, listPriceText, priceChoiceNames, priceChoiceSums, priceConflicts, priceSum, quoteKeepEditsOn,
  type PriceChoiceSums } from "./quote-merge.ts";
import { parseFromAddress, resendEnabled, resendFromAddress, sendResendEmail } from "./resend.ts";

export type DraftNotifyKind = "draft" | "form_quarantine";

const opsAlertSeen = new Map<string, number>();
const OPS_ALERT_COOLDOWN_MS = 15 * 60_000;

async function resolveMemberEmails(
  db: SupabaseClient,
  members: { user_id: string }[],
  exclude: Set<string>,
): Promise<string[]> {
  const emails: string[] = [];
  for (const m of members.slice(0, 20)) {
    try {
      // one broken account must not stop the others
      const u = await db.auth.admin.getUserById(m.user_id);
      const e = u.data.user?.email?.trim().toLowerCase();
      if (e && !exclude.has(e) && !emails.includes(e)) emails.push(e);
    } catch {
      console.error("[notify] could not read a member");
    }
  }
  return emails;
}

// Resend mode uses estim's card layout (email-card.ts); the legacy path (sent from the company's own mailbox
// with RESEND_NOTIFY_ENABLED off) keeps its original HTML byte for byte.
function draftCopy(kind: DraftNotifyKind, firm: string, appUrl: string, branded = false): {
  subject: string;
  html: string;
  text: string;
} {
  const safeFirm = escapeHtml(firm);
  const safeUrl = escapeHtml(appUrl);
  if (branded) {
    const form = kind === "form_quarantine";
    const heading = form ? "Nytt formulärmejl att godkänna" : "Nytt svarsutkast väntar på dig";
    const what = form
      ? "Ett nytt formulärmejl väntar på att avsändaren ska godkännas i estim för"
      : "Ett nytt svarsutkast är klart i estim för";
    const label = form ? "Öppna och kontrollera" : "Öppna och godkänn";
    return {
      subject: heading,
      html: cardMailHtml({
        preheader: form
          ? "Ett formulärmejl väntar på att avsändaren ska godkännas."
          : "Ett nytt svarsutkast är klart att granska i estim.",
        pill: form ? { text: "Avsändare att godkänna", tone: "amber" } : { text: "Utkast klart", tone: "green" },
        heading,
        intro: [`${what} **${firm.replaceAll("*", "")}**.`],
        sections: [],
        button: { label, url: appUrl },
        buttonNote: "Inget har skickats till kunden.",
        fallbackLink: true,
        footer: [`Du får det här mejlet eftersom du är användare i ${firm} i estim.`, "estim · estim.se"],
        appUrl,
      }),
      text: `${what} ${firm}.\n\n${label}: ${appUrl}\n\nInget har skickats till kunden.`,
    };
  }
  if (kind === "form_quarantine") {
    return {
      subject: "Nytt formulärmejl att godkänna",
      html: `<div style="font-family:Arial,sans-serif;font-size:15px"><p>Ett nytt formulärmejl väntar på att avsändaren ska godkännas i estim för ${safeFirm}.</p><p><a href="${safeUrl}">Öppna och kontrollera</a></p><p style="color:#666">Inget har skickats till kunden.</p></div>`,
      text: `Ett nytt formulärmejl väntar på att avsändaren ska godkännas i estim för ${firm}.\n\nÖppna och kontrollera: ${appUrl}\n\nInget har skickats till kunden.`,
    };
  }
  return {
    subject: "Nytt svarsutkast väntar på dig",
    html: `<div style="font-family:Arial,sans-serif;font-size:15px"><p>Ett nytt svarsutkast är klart i estim för ${safeFirm}.</p><p><a href="${safeUrl}">Öppna och godkänn</a></p><p style="color:#666">Inget har skickats till kunden.</p></div>`,
    text: `Ett nytt svarsutkast är klart i estim för ${firm}.\n\nÖppna och godkänn: ${appUrl}\n\nInget har skickats till kunden.`,
  };
}

// IP_NOTIFY_RULES (email part): the draft notice opens the conversation itself, and when estim answers by itself after a
// deadline the note says when instead of "Inget har skickats till kunden." (the inbox worker's rules, plan C0).
function ruleDraftCopy(firm: string, threadUrl: string, appUrl: string, branded: boolean, autoAt: string | null): { subject: string; html: string; text: string } {
  const subject = "Nytt svarsutkast väntar på dig";
  const what = "Ett nytt svarsutkast är klart i estim för";
  const label = "Öppna och granska";
  const note = autoAt ? `estim svarar automatiskt ${autoAt} om ingen har svarat.` : "Inget har skickats till kunden.";
  const text = `${what} ${firm}.\n\n${label}: ${threadUrl}\n\n${note}`;
  if (branded) {
    return {
      subject,
      html: cardMailHtml({
        preheader: "Ett nytt svarsutkast är klart att granska i estim.",
        pill: { text: "Utkast klart", tone: "green" },
        heading: subject,
        intro: [`${what} **${firm.replaceAll("*", "")}**.`],
        sections: [],
        button: { label, url: threadUrl },
        buttonNote: note,
        fallbackLink: true,
        footer: [`Du får det här mejlet eftersom du är användare i ${firm} i estim.`, "estim · estim.se"],
        appUrl,
      }),
      text,
    };
  }
  return {
    subject,
    html: `<div style="font-family:Arial,sans-serif;font-size:15px"><p>${what} ${escapeHtml(firm)}.</p><p><a href="${escapeHtml(threadUrl)}">${label}</a></p><p style="color:#666">${escapeHtml(note)}</p></div>`,
    text,
  };
}

// IP_NOTIFY_RULES (email part), JOB_BANK: the AI asks the company "Gör ni detta?" before it can write the reply; no
// customer text and no work names, the button opens the conversation.
function jobAskCopy(firm: string, threadUrl: string, appUrl: string, branded: boolean): { subject: string; html: string; text: string } {
  const subject = "Gör ni detta? Svara i estim så att AI:n kan fortsätta";
  const what = "estim har läst en förfrågan till";
  const rest = "och behöver veta om ni utför arbetet innan svaret kan skrivas. Svara i estim så att AI:n kan fortsätta.";
  const note = "Inget svar skickas till kunden förrän du har svarat.";
  const text = `${what} ${firm} ${rest}\n\nSvara i estim: ${threadUrl}\n\n${note}`;
  if (branded) {
    return {
      subject,
      html: cardMailHtml({
        preheader: "estim behöver veta om ni utför arbetet.",
        pill: { text: "Gör ni detta?", tone: "amber" },
        heading: "Gör ni detta?",
        intro: [`${what} **${firm.replaceAll("*", "")}** ${rest}`],
        sections: [],
        button: { label: "Svara i estim", url: threadUrl },
        buttonNote: note,
        fallbackLink: true,
        footer: [`Du får det här mejlet eftersom du är användare i ${firm} i estim.`, "estim · estim.se"],
        appUrl,
      }),
      text,
    };
  }
  return {
    subject,
    html: `<div style="font-family:Arial,sans-serif;font-size:15px"><p>${what} ${escapeHtml(firm)} ${rest}</p><p><a href="${escapeHtml(threadUrl)}">Svara i estim</a></p><p style="color:#666">${note}</p></div>`,
    text,
  };
}

/**
 * IP_NOTIFY_RULES (email part): the time of a pending automatic reply for the conversation, for the note in the draft
 * notice ("kl 14:30", "i morgon kl 07:00" or "den 23 dec kl 07:00", Swedish time). This notice is sent once, so it is
 * never skipped because of a queued reply: the reply may still be refused or fail. A failed read: none queued.
 */
async function queuedAutoReply(db: SupabaseClient, companyId: string, threadId: string): Promise<{ at: string } | null> {
  const job = await db.from("channel_autoreply_jobs").select("due_at").eq("company_id", companyId).eq("thread_id", threadId)
    .eq("status", "pending").order("due_at", { ascending: true }).limit(1);
  const due = !job.error && Array.isArray(job.data) ? (job.data[0] as { due_at?: unknown } | undefined)?.due_at : null;
  if (typeof due !== "string" || !Number.isFinite(Date.parse(due))) return null;
  const at = Date.parse(due), now = Date.now();
  const day = (t: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
  const clock = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", hour: "2-digit", minute: "2-digit" }).format(at);
  if (day(at) === day(now)) return { at: `kl ${clock}` };
  if (day(at) === day(now + 86_400_000)) return { at: `i morgon kl ${clock}` };
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", day: "numeric", month: "short" }).format(at).replace(".", "");
  return { at: `den ${date} kl ${clock}` };
}

// Price gap (PRICE_GAP_BOX covers email): the AI finished without a draft and the price box asks for a price. No
// customer text and no item names; the button opens the conversation, where the box is.
function priceGapCopy(firm: string, threadUrl: string, appUrl: string, branded: boolean): { subject: string; html: string; text: string } {
  const subject = "estim efterfrågar ett pris för att kunna svara på en förfrågan";
  const what = "estim har läst en förfrågan till";
  const rest = "men ett arbete saknar pris i prislistan. Lägg till priset i estim så att svaret kan skrivas klart.";
  const note = "Inget svar skickas till kunden förrän du har lagt till priset och godkänt svaret.";
  const text = `${what} ${firm}, ${rest}\n\nLägg till pris: ${threadUrl}\n\n${note}`;
  if (branded) {
    return {
      subject,
      html: cardMailHtml({
        preheader: "Ett arbete saknar pris i din prislista.",
        pill: { text: "Pris saknas", tone: "amber" },
        heading: "Lägg till pris så att estim kan skriva klart svaret",
        intro: [`${what} **${firm.replaceAll("*", "")}**, ${rest}`],
        sections: [],
        button: { label: "Lägg till pris", url: threadUrl },
        buttonNote: note,
        fallbackLink: true,
        footer: [`Du får det här mejlet eftersom du är användare i ${firm} i estim.`, "estim · estim.se"],
        appUrl,
      }),
      text,
    };
  }
  return {
    subject,
    html: `<div style="font-family:Arial,sans-serif;font-size:15px"><p>${what} ${escapeHtml(firm)}, ${rest}</p><p><a href="${escapeHtml(threadUrl)}">Lägg till pris</a></p><p style="color:#666">${note}</p></div>`,
    text,
  };
}

// Price choice (QUOTE_KEEP_EDITS covers email): the AI finished without a draft and the price choice box asks which of
// two prices applies. Built like the price gap notice, plus per item the company's own two prices that clash (its
// quote line and its price list); no customer text. The button opens the conversation, where the box is.
function priceChoiceCopy(firm: string, threadUrl: string, appUrl: string, branded: boolean, rows: PriceChoiceSums[]): { subject: string; html: string; text: string } {
  const subject = "estim behöver veta vilket pris som gäller för att kunna svara på en förfrågan";
  const what = "estim har läst en förfrågan till";
  const rest = "men ett arbete har både ett pris som du har satt i offerten och ett pris i prislistan. Välj i estim vilket som ska gälla.";
  const note = "Priser exkl. moms. Inget svar skickas till kunden förrän du har valt pris och godkänt svaret.";
  const lines = (r: PriceChoiceSums): [string, string][] => [
    [`Ditt pris (${handPriceText(r)})`, priceSum(r.hand.sum)],
    [`Prislistan (${listPriceText(r)})`, priceSum(r.list.sum)],
  ];
  const plain = rows.map((r) => `${r.name}\n${lines(r).map(([k, v]) => `${k}: ${v}`).join("\n")}`).join("\n\n");
  const text = `${what} ${firm}, ${rest}\n\n${plain ? plain + "\n\n" : ""}Välj pris: ${threadUrl}\n\n${note}`;
  if (branded) {
    return {
      subject,
      html: cardMailHtml({
        preheader: "Ett arbete har två priser.",
        pill: { text: "Välj pris", tone: "amber" },
        heading: "Välj pris så att estim kan skriva klart svaret",
        intro: [`${what} **${firm.replaceAll("*", "")}**, ${rest}`],
        sections: rows.map((r) => ({ kind: "lines" as const, label: r.name, lines: lines(r) })),
        button: { label: "Välj pris", url: threadUrl },
        buttonNote: note,
        fallbackLink: true,
        footer: [`Du får det här mejlet eftersom du är användare i ${firm} i estim.`, "estim · estim.se"],
        appUrl,
      }),
      text,
    };
  }
  const items = rows.map((r) => `<p><b>${escapeHtml(r.name)}</b><br>${lines(r).map(([k, v]) => `${escapeHtml(k)}: ${escapeHtml(v)}`).join("<br>")}</p>`).join("");
  return {
    subject,
    html: `<div style="font-family:Arial,sans-serif;font-size:15px"><p>${what} ${escapeHtml(firm)}, ${rest}</p>${items}<p><a href="${escapeHtml(threadUrl)}">Välj pris</a></p><p style="color:#666">${note}</p></div>`,
    text,
  };
}

// Case choice (CASES covers email): the AI finished without a draft and the choice box asks how to handle a new job
// after a sent, unanswered quote. No customer text; the button opens the conversation, where the box is.
function caseChoiceCopy(firm: string, threadUrl: string, appUrl: string, branded: boolean): { subject: string; html: string; text: string } {
  const subject = "Välj hur ett nytt jobb ska hanteras i estim";
  const what = "En kund nämner ett nytt jobb i en konversation hos";
  const rest = "medan en tidigare offert fortfarande är obesvarad. Välj i estim: Lägg i samma offert, Eget ärende eller Fråga kunden.";
  const note = "Inget svar skickas till kunden förrän du har valt och godkänt svaret.";
  const text = `${what} ${firm} ${rest}\n\nÖppna och välj: ${threadUrl}\n\n${note}`;
  if (branded) {
    return {
      subject,
      html: cardMailHtml({
        preheader: "Kunden nämner ett nytt jobb medan en offert är obesvarad. Välj i estim hur det ska hanteras.",
        pill: { text: "Nytt jobb", tone: "amber" },
        heading: "Välj hur det nya jobbet ska hanteras",
        intro: [`${what} **${firm.replaceAll("*", "")}** ${rest}`],
        sections: [],
        button: { label: "Öppna och välj", url: threadUrl },
        buttonNote: note,
        fallbackLink: true,
        footer: [`Du får det här mejlet eftersom du är användare i ${firm} i estim.`, "estim · estim.se"],
        appUrl,
      }),
      text,
    };
  }
  return {
    subject,
    html: `<div style="font-family:Arial,sans-serif;font-size:15px"><p>${what} ${escapeHtml(firm)} ${rest}</p><p><a href="${escapeHtml(threadUrl)}">Öppna och välj</a></p><p style="color:#666">${note}</p></div>`,
    text,
  };
}

/**
 * INBOX_NOTIFY=true and the inbox worker (src/lib/inbox-notify-worker.server.ts) ran in the last 5 minutes: it sends
 * one notice per conversation after the AI, so this pipeline sends none. Flag off: no database read at all. A missing
 * or stale heartbeat (schedule stopped, SQL not applied, read failed) keeps today's notice.
 */
export async function inboxNotifyTakesOver(db: SupabaseClient): Promise<boolean> {
  if ((Deno.env.get("INBOX_NOTIFY") ?? "").trim().toLowerCase() !== "true") return false;
  try {
    const beat = await db.from("inbox_notify_heartbeat").select("last_run_at").eq("id", true).maybeSingle();
    const at = Date.parse(String((beat.data as { last_run_at?: unknown } | null)?.last_run_at ?? ""));
    return !beat.error && Number.isFinite(at) && Date.now() - at < 5 * 60_000;
  } catch {
    return false;
  }
}

export async function notifyDraftReady(
  db: SupabaseClient,
  companyId: string,
  threadId: string,
  key: string,
  opts?: { kind?: DraftNotifyKind },
): Promise<void> {
  const appUrl = (Deno.env.get("APP_URL") ?? "").trim().replace(/\/$/, "");
  if (!/^https?:\/\//i.test(appUrl) || Deno.env.get("NOTIFY_ENABLED") === "false") return;
  if (await inboxNotifyTakesOver(db)) return; // INBOX_NOTIFY: the inbox worker sends the one notice for this message

  const useResend = resendEnabled();
  let legacyGrantId = "";
  let legacyOwnMailbox = "";
  if (!useResend) {
    const conn = await db
      .from("email_connections")
      .select("grant_id,status,email")
      .eq("company_id", companyId)
      .maybeSingle();
    if (!conn.data || conn.data.status !== "active") return;
    legacyGrantId = conn.data.grant_id;
    legacyOwnMailbox = String(conn.data.email ?? "").trim().toLowerCase();
  }

  const seen = await db
    .from("audit_log")
    .select("id", { count: "exact", head: true })
    .eq("company_id", companyId)
    .eq("event", "Notis skickad")
    .contains("after", { key });
  if (seen.error || (seen.count ?? 0) > 0) return;

  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const lastHour = await db
    .from("audit_log")
    .select("id", { count: "exact", head: true })
    .eq("company_id", companyId)
    .eq("event", "Notis skickad")
    .gte("created_at", hourAgo);
  if (lastHour.error) return;
  if ((lastHour.count ?? 0) >= optNumber("NOTIFY_HOURLY_CAP", 20)) {
    console.info("[notify] hourly cap reached");
    return;
  }

  // Only when a real draft exists (write-reply filled it), or, with PRICE_GAP_BOX covering email, when the empty
  // draft is the one write-reply saved for the price box. Flag unset: the read is exactly as before.
  // Per company: the live channels, plus those ticked on the page "Tester" (docs/feature-flags.md; no read while
  // TEST_COMPANY is off).
  const flagEnv = (name: string) => Deno.env.get(name);
  const gapOn = opts?.kind === undefined && priceGapOn(new Set(await featureChannelsForCompany(flagEnv, db, companyId, "PRICE_GAP_BOX")), "email");
  // QUOTE_KEEP_EDITS covering email: the same for the empty draft saved for the price choice box.
  const choiceOn = opts?.kind === undefined && quoteKeepEditsOn(new Set(await featureChannelsForCompany(flagEnv, db, companyId, "QUOTE_KEEP_EDITS")), "email");
  // CASES covering email: the same for the empty draft saved while the choice box waits for a new job.
  const casesOn = opts?.kind === undefined && channelOn(await featureChannelsForCompany(flagEnv, db, companyId, "CASES"), "email");
  // IP_NOTIFY_RULES covering email (plan C0, the inbox worker's rules): the job-bank question gets its own notice, the
  // button opens the conversation and a queued automatic reply is named with its time instead of "Inget har skickats".
  // This notice is sent once right after the AI job, so it is never skipped for a queued reply or a person's kept
  // draft (either could still need a person). Off: no extra read and today's notice.
  const rulesOn = opts?.kind === undefined && channelOn(await featureChannelsForCompany(flagEnv, db, companyId, "IP_NOTIFY_RULES"), "email");
  const draft = await db
    .from("drafts")
    .select(gapOn || choiceOn || casesOn || rulesOn ? "text,warnings,edited" : "text")
    .eq("thread_id", threadId)
    .eq("company_id", companyId)
    .maybeSingle();
  const draftRow = draft.data as { text?: string | null; warnings?: unknown; edited?: boolean | null } | null;
  let caseChoice = false;
  let priceGap = false;
  let priceChoice: string[] = [];
  let jobAsk = false;
  let autoAt: string | null = null;
  if (!draftRow?.text?.trim()) {
    if (!draftRow || draftRow.edited || !Array.isArray(draftRow.warnings)) return;
    if (casesOn && hasCaseChoiceWait(draftRow.warnings)) caseChoice = true;
    else if (rulesOn && jobAskNames(draftRow.warnings).length) jobAsk = true;
    else if (gapOn && priceGapNames(draftRow.warnings).length) priceGap = true;
    else if (choiceOn && priceChoiceNames(draftRow.warnings).length) priceChoice = priceChoiceNames(draftRow.warnings);
    else return;
  } else if (rulesOn) {
    autoAt = (await queuedAutoReply(db, companyId, threadId))?.at ?? null;
  }

  const [company, members] = await Promise.all([
    db.from("companies").select("name").eq("id", companyId).maybeSingle(),
    db.from("company_members").select("user_id").eq("company_id", companyId),
  ]);

  const exclude = new Set<string>();
  if (!useResend && legacyOwnMailbox) exclude.add(legacyOwnMailbox);
  if (useResend) {
    const sysFrom = resendFromAddress();
    if (sysFrom) exclude.add(sysFrom);
  }
  const emails = await resolveMemberEmails(db, (members.data ?? []) as { user_id: string }[], exclude);
  if (!emails.length) return;

  // Claim first (insert), so two parallel runs cannot both send.
  const after = {
    thread_id: threadId, key,
    ...(useResend ? { transport: "resend" } : {}),
    ...(caseChoice ? { kind: "case_choice" } : jobAsk ? { kind: "job_ask" } : priceGap ? { kind: "price_gap" } : priceChoice.length ? { kind: "price_choice" } : {}),
  };
  const claim = await db
    .from("audit_log")
    .insert({ company_id: companyId, event: "Notis skickad", after });
  if (claim.error) return;

  const firm = company.data?.name ?? "estim";
  const kind: DraftNotifyKind = useResend && opts?.kind === "form_quarantine" ? "form_quarantine" : "draft";
  // The two prices per item come from the saved interpretation; a failed read sends the notice without them.
  let choiceRows: PriceChoiceSums[] = [];
  if (priceChoice.length) {
    const saved = await db.from("threads").select("interpretation").eq("id", threadId).eq("company_id", companyId).maybeSingle();
    const wanted = new Set(priceChoice.map((n) => n.toLowerCase()));
    choiceRows = priceConflicts((saved.data as { interpretation?: unknown } | null)?.interpretation)
      .filter((c) => wanted.has(c.name.toLowerCase())).map(priceChoiceSums);
  }
  const threadUrl = `${appUrl}/inkorg?konversation=${encodeURIComponent(threadId)}`;
  const copy = caseChoice
    ? caseChoiceCopy(firm, threadUrl, appUrl, useResend)
    : priceGap
      ? priceGapCopy(firm, `${threadUrl}&pris=1`, appUrl, useResend)
      : priceChoice.length
        ? priceChoiceCopy(firm, threadUrl, appUrl, useResend, choiceRows)
        : jobAsk
          ? jobAskCopy(firm, threadUrl, appUrl, useResend)
          : rulesOn
            ? ruleDraftCopy(firm, threadUrl, appUrl, useResend, autoAt)
            : draftCopy(kind, firm, appUrl, useResend);

  for (const [idx, to] of emails.entries()) {
    try {
      if (useResend) {
        await sendResendEmail({
          to,
          subject: copy.subject,
          html: copy.html,
          text: copy.text,
          idempotencyKey: `draft:${companyId}:${key}:${idx}`,
        });
      } else {
        await sendReply({
          grantId: legacyGrantId,
          to: { email: to },
          subject: copy.subject,
          html: copy.html,
        });
      }
    } catch (e) {
      console.error("[notify] send failed:", errCode(e));
    }
  }
}

export interface ConnectionLostInput {
  companyId: string;
  email: string;
  grantId: string;
  newState: "expired" | "revoked";
}

/**
 * Alerts company owners via Resend when a previously active mailbox connection unexpectedly expires or is revoked
 * at the provider. Deactivated companies receive only the separate deactivation notice, never a reconnect alert.
 * Strictly gated on RESEND_NOTIFY_ENABLED=true and cooldown-deduplicated via audit_log.
 */
export async function notifyConnectionLost(
  db: SupabaseClient,
  input: ConnectionLostInput,
): Promise<void> {
  if (!resendEnabled()) return;
  const appUrl = (Deno.env.get("APP_URL") ?? "").trim().replace(/\/$/, "");
  if (!/^https?:\/\//i.test(appUrl) || Deno.env.get("NOTIFY_ENABLED") === "false") return;

  const cooldownHours = Math.max(1, optNumber("RECONNECT_NOTIFY_COOLDOWN_HOURS", 24));
  const since = new Date(Date.now() - cooldownHours * 3_600_000).toISOString();
  const recent = await db
    .from("audit_log")
    .select("id", { count: "exact", head: true })
    .eq("company_id", input.companyId)
    .eq("event", "Koppla-om-notis skickad")
    .gte("created_at", since);
  if (recent.error || (recent.count ?? 0) > 0) return;

  const [company, owners] = await Promise.all([
    db.from("companies").select("name,active").eq("id", input.companyId).maybeSingle(),
    db
      .from("company_members")
      .select("user_id")
      .eq("company_id", input.companyId)
      .eq("role", "ägare"),
  ]);
  // The provider can report the intentional disconnect before our connection row has been marked revoked.
  // Check the company here for both providers and both event states; an unreadable company must not trigger mail.
  if (company.error || company.data?.active !== true || owners.error) return;

  const exclude = new Set<string>();
  const sysFrom = resendFromAddress();
  if (sysFrom) exclude.add(sysFrom);
  const emails = await resolveMemberEmails(db, (owners.data ?? []) as { user_id: string }[], exclude);
  if (!emails.length) return;

  const claim = await db.from("audit_log").insert({
    company_id: input.companyId,
    event: "Koppla-om-notis skickad",
    after: { state: input.newState, transport: "resend" },
  });
  if (claim.error) return;

  const firm = company.data?.name?.trim() || "estim";
  const mailbox = input.email.trim();
  const reconnectUrl = `${appUrl}/kanaler`;
  const subject = "E-postkopplingen i estim behöver förnyas";
  const rows: [string, string][] = [
    ...(mailbox ? [["Brevlåda", mailbox] as [string, string]] : []),
    ["Företag", firm],
  ];
  const card = {
    preheader: "Nya kundmejl hämtas inte in förrän du har kopplat om brevlådan.",
    pill: { text: "Åtgärd krävs", tone: "red" as const },
    heading: "E-postkopplingen behöver förnyas",
    intro: [
      "Kopplingen till din brevlåda har avbrutits och behöver förnyas. Nya kundmejl hämtas inte in förrän du har kopplat om brevlådan.",
    ],
    sections: [{ kind: "rows" as const, rows }],
    button: { label: "Koppla om e-posten", url: reconnectUrl },
    fallbackLink: true,
    footer: [`Du får det här mejlet eftersom du är ägare i ${firm} i estim.`, "estim · estim.se"],
    appUrl,
  };
  const html = cardMailHtml(card);
  const text = cardMailText(card);

  const bucket = Math.floor(Date.now() / (cooldownHours * 3_600_000));
  for (const [idx, to] of emails.entries()) {
    try {
      await sendResendEmail({
        to,
        subject,
        html,
        text,
        idempotencyKey: `reconnect:${input.companyId}:${bucket}:${idx}`,
      });
    } catch (e) {
      console.error("[notify] reconnect send failed:", errCode(e));
    }
  }
}

/**
 * Optional internal operational alert via Resend. Active ONLY when RESEND_NOTIFY_ENABLED=true and OPS_ALERT_EMAIL
 * is set to a valid address. Never pass customer text or personal data in title/detail.
 */
export async function notifyOpsAlert(args: {
  key: string;
  title: string;
  detail: string;
}): Promise<void> {
  if (!resendEnabled()) return;
  const to = parseFromAddress(Deno.env.get("OPS_ALERT_EMAIL"));
  if (!to) return;

  const now = Date.now();
  const prev = opsAlertSeen.get(args.key);
  if (prev !== undefined && now - prev < OPS_ALERT_COOLDOWN_MS) return;
  opsAlertSeen.set(args.key, now);
  if (opsAlertSeen.size > 100) {
    for (const [k, ts] of opsAlertSeen) {
      if (now - ts >= OPS_ALERT_COOLDOWN_MS) opsAlertSeen.delete(k);
    }
  }

  const subject = `[estim drift] ${args.title}`.slice(0, 300);
  const html =
    `<div style="font-family:Arial,sans-serif;font-size:14px">` +
    `<p><b>${escapeHtml(args.title)}</b></p>` +
    `<p>${escapeHtml(args.detail)}</p>` +
    `</div>`;
  const text = `${args.title}\n\n${args.detail}`;
  const safeKey = args.key.replace(/[^A-Za-z0-9:._-]+/g, "_").slice(0, 120) || "alert";
  const bucket = Math.floor(now / OPS_ALERT_COOLDOWN_MS);
  try {
    await sendResendEmail({
      to,
      subject,
      html,
      text,
      idempotencyKey: `ops:${safeKey}:${bucket}`,
    });
  } catch (e) {
    console.error("[notify] ops alert failed:", errCode(e));
  }
}

/** Test helper to reset in-memory ops alert cooldown between test cases. */
export function _resetOpsAlertCache(): void {
  opsAlertSeen.clear();
}
