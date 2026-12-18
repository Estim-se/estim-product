import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { parseMutation } from "./real.schemas";
import { adminWithoutActiveCompany } from "./access-rules";
import { saveCompanyAutoReply } from "./company-auto-reply";
import { anbudEnabled } from "./anbud-flag.server";
import { WORKSPACE_AUDIT_COLUMNS, WORKSPACE_THREAD_COLUMNS, slimAudit } from "./workspace-columns";
import { lazyInboxEnabled, readLazyInboxRows } from "./lazy-inbox.server";
import { quotePortalEnabled } from "./quote-portal-flag.server";
import { latestSentQuotes } from "./sent-quote";
import { readSentQuoteRows, type SentQuoteRead } from "./sent-quote.server";
import { featuresView, viewChannels } from "./test-company.server";
import { readPortalDecisions } from "./portal-choice.server";
import type { PortalDecisionSummary } from "./portal-choice";
import { readDraftHolds } from "./person-draft.server";
import type { DraftHoldRow } from "./person-draft";
import { readQuestionLists } from "./question-list.server";
import type { QuestionLists } from "./question-list-box";
import { readVisitRecommendations } from './visit-person-choice.server';
import type { VisitRecommendations } from './visit-person-choice';
import { readOngoingClosed } from './ongoing.server';
import type { OngoingClosed } from './ongoing';
import { readThreadCases } from "./thread-cases.server";
import type { ThreadCaseRow } from "./thread-cases";
import { readCaseConversations } from "./case-conversations.server";
import type { CaseConversationsRead } from "./case-conversations";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

// Every read and write revalidates the caller; ordinary queries run under RLS.
export const loadWorkspace = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = context.supabase;
    // Wave 1: validate session and resolve role, membership, and profile in one parallel RTT.
    const [session, platform, membership, profile] = await Promise.all([
      db.rpc("estim_session_valid"),
      db.from("platform_admins").select("user_id").eq("user_id", context.userId).maybeSingle(),
      db
        .from("company_members")
        .select("company_id,role")
        .eq("user_id", context.userId)
        .maybeSingle(),
      db.from("profiles").select("display_name").eq("id", context.userId).maybeSingle(),
    ]);
    if (session.error || !session.data) throw new Error("Logga in igen.");
    if (platform.error || membership.error || profile.error)
      throw new Error("Kunde inte läsa ditt konto.");
    const isPlatform = Boolean(platform.data);
    // A platform admin whose own company is deactivated keeps the administration: the same workspace as an admin
    // without a company (no company data). Asked only for admins, so nobody else gets an extra read; a failed answer
    // falls through to the ordinary read and its error.
    const activeCompany = isPlatform && membership.data ? await db.rpc("my_company") : null;
    const adminOnly = Boolean(activeCompany && !activeCompany.error && adminWithoutActiveCompany(isPlatform, activeCompany.data));
    if (!membership.data || adminOnly) {
      // TEST_COMPANY (off by default): undefined and no read while it is off and no listed flag is live.
      const features = await featuresView(db, false).catch(() => null);
      return {
        platform: isPlatform,
        role: null,
        company: null,
        profile: profile.data,
        threads: [],
        customers: [],
        messages: [],
        quotes: [],
        drafts: [],
        moments: [],
        audit: [],
        channels: [],
        anbudEnabled: anbudEnabled(),
        priceGapChannels: viewChannels(features, "PRICE_GAP_BOX"),
        // Server flag QUOTE_KEEP_EDITS (channel list, empty by default): where the price choice box and "Ersätt" may show.
        quoteKeepEditsChannels: viewChannels(features, "QUOTE_KEEP_EDITS"),
        lazy: false,
        quotePortal: false,
        sentQuotes: [],
        // PORTAL_CHOICE_VERSION: no company, no decisions.
        portalChoices: null as PortalDecisionSummary[] | null,
        draftHolds: [] as DraftHoldRow[],
        // QUESTION_LIST: no company, no lists.
        questionLists: null as QuestionLists | null,
        visitRecommendations: null as VisitRecommendations | null,
        // ONGOING_LIST: no company, no ticks.
        ongoingClosed: null as OngoingClosed | null,
        // CASES: no company, no cases.
        cases: null as ThreadCaseRow[] | null,
        caseChannels: [] as string[],
        caseConversations: null as CaseConversationsRead | null,
        features: features ?? undefined,
      };
    }
    const cid = membership.data.company_id;
    // LAZY_INBOX (off by default): only the rows the lists and cards show (docs/inbox/lazy-inbox.sql); an opened
    // conversation reads the rest through thread-history.functions.ts. Falls back to the full read without the SQL.
    // Settled, so a failure while the other reads run is never an unhandled rejection; it is rethrown below.
    const lazyRows = lazyInboxEnabled()
      ? readLazyInboxRows(db).then(
          (rows) => ({ rows, error: null }),
          (error: unknown) => ({ rows: null, error }),
        )
      : null;
    const portal = quotePortalEnabled();
    // TEST_COMPANY (off by default): which listed flags are on here and whether this is a test company, read beside
    // wave 2. Undefined and no read while it is off and no listed flag is live; a failure leaves the test features off.
    const featuresRead = featuresView(db, true).catch(() => null);
    // PORTAL_CHOICE_VERSION (off by default): the customer decisions per conversation, read beside wave 2 only while the
    // flag is on for a channel here (the box above the draft and the checked quote save). Null: no read, or it failed.
    const portalChoicesRead = featuresRead
      .then((view) => (viewChannels(view, "PORTAL_CHOICE_VERSION").length ? readPortalDecisions(db, cid) : null))
      .catch(() => null);
    // PERSON_DRAFT_KEEP (test mode, per channel; docs/channels/person-draft-keep.sql): a person's kept text and the AI's
    // suggestion, read only while the flag is on for a channel here; a missing table or a failed read means none. The
    // same read serves the full and the lazy inbox (drafts are read whole in both).
    const holdsRead = featuresRead.then((f) => readDraftHolds(db, cid, f)).catch(() => [] as DraftHoldRow[]);
    // QUESTION_LIST (off by default): per conversation the stored question list for the box "Frågor till kunden",
    // read beside wave 2 only while the flag is on for a channel here. Null: no read, or it failed (the box hides).
    const questionListsRead = featuresRead
      .then((view) => {
        const channels = viewChannels(view, "QUESTION_LIST");
        return channels.length ? readQuestionLists(db, cid, channels) : null;
      })
      .catch(() => null);
    const visitsRead = featuresRead.then(view => {
      const channels = viewChannels(view, 'VISIT_PERSON_CHOICE');
      return channels.length ? readVisitRecommendations(db, cid, channels) : null;
    }).catch(() => null);
    // ONGOING_LIST (off by default; docs/channels/ongoing-closed.sql): the points a person ticked off in "Pågående",
    // read only while the flag is on for a channel here. Null: no read, or it failed (the card shows today's list).
    const ongoingRead = featuresRead.then(view => readOngoingClosed(db, cid, viewChannels(view, 'ONGOING_LIST'))).catch(() => null);
    // CASES (off by default; docs/channels/thread-cases.sql): the case rows of the listed threads, read beside wave 2
    // only while the flag covers a channel here; the same read with and without LAZY_INBOX. Null: no read, the table is
    // missing or the read failed, and every list stays as today.
    const casesRead = featuresRead
      .then((view) => (viewChannels(view, "CASES").length ? readThreadCases(db, cid) : null))
      .catch(() => null);
    // CASES, step 5 (docs/channels/case-conversations.sql): the conversations, message links and choices, read beside
    // wave 2 only while the flag covers a channel here; the same read with and without LAZY_INBOX. Null: no read, a
    // table is missing or the read failed, and every list and view stays as today.
    const caseConversationsRead = featuresRead
      .then((view) => (viewChannels(view, "CASES").length ? readCaseConversations(db, cid) : null))
      .catch(() => null);
    // Wave 2: load all company-scoped tables in a single parallel RTT (RLS enforces my_company()).
    const [
      company,
      threads,
      customers,
      messages,
      quotes,
      drafts,
      moments,
      audit,
      channels,
      documents,
      library,
      sentQuotes,
    ] = await Promise.all([
      db.from("companies").select("*").eq("id", cid).single(),
      db
        .from("threads")
        .select(WORKSPACE_THREAD_COLUMNS)
        .eq("company_id", cid)
        .order("last_message_at", { ascending: false }),
      db.from("customers").select("*").eq("company_id", cid),
      lazyRows ? Promise.resolve({ data: [], error: null }) : db.from("messages").select("*").eq("company_id", cid).order("sent_at"),
      lazyRows ? Promise.resolve({ data: [], error: null }) : db.from("quotes").select("*").eq("company_id", cid).order("version", { ascending: false }),
      db.from("drafts").select("*").eq("company_id", cid),
      db.from("moments").select("*").eq("company_id", cid).order("created_at"),
      lazyRows
        ? Promise.resolve({ data: [], error: null })
        : db
            .from("audit_log")
            .select(WORKSPACE_AUDIT_COLUMNS)
            .eq("company_id", cid)
            .order("created_at", { ascending: false }),
      db.from("channels").select("*").eq("company_id", cid),
      db
        .from("company_document_deliveries")
        .select("id,name,message_id,thread_id")
        .eq("company_id", cid)
        .eq("state", "sent"),
      db.from("company_documents").select("id,name").eq("company_id", cid),
      // QUOTE_PORTAL (off by default): the sent quote versions with the customer's decision, the same paged read with
      // and without LAZY_INBOX (1,000 rows per page, newest first). Flag off means no read.
      portal ? readSentQuoteRows(db, cid) : Promise.resolve<SentQuoteRead>({ data: [], error: null }),
    ]);
    if (
      [company, threads, customers, messages, quotes, drafts, moments, audit].some(
        (result) => result.error,
      )
    )
      throw new Error("Kunde inte läsa företagets uppgifter.");
    if (!company.data?.active) throw new Error("Företaget är avaktiverat.");
    if (channels.error) throw new Error("Kunde inte läsa kanalerna.");
    if (documents.error) throw new Error("Dokumenthistoriken kunde inte läsas.");
    if (library.error) throw new Error("Dokumentbiblioteket kunde inte läsas.");
    // A missing table (SQL not applied) means no sent quotes; any other failure fails the read like the rest.
    if (sentQuotes.error && !["42P01", "PGRST205"].includes(sentQuotes.error.code ?? ""))
      throw new Error("Kunde inte läsa företagets uppgifter.");
    const settled = lazyRows ? await lazyRows : null;
    if (settled?.error) throw settled.error;
    const lazy = settled?.rows ?? null;
    const full = lazyRows && !lazy ? await readFullHistory(db, cid) : null;
    const features = await featuresRead;
    const portalChoices = await portalChoicesRead;
    const draftHolds = await holdsRead;
    const questionLists = await questionListsRead;
    const visitRecommendations = await visitsRead;
    const ongoingClosed = await ongoingRead;
    const cases = await casesRead;
    const caseConversations = cases ? await caseConversationsRead : null;
    return {
      platform: isPlatform,
      role: membership.data.role,
      company: company.data,
      profile: profile.data,
      threads: threads.data ?? [],
      customers: customers.data ?? [],
      messages: lazy?.messages ?? full?.messages ?? messages.data ?? [],
      quotes: lazy?.quotes ?? full?.quotes ?? quotes.data ?? [],
      drafts: drafts.data ?? [],
      moments: moments.data ?? [],
      audit: slimAudit(lazy?.audit ?? full?.audit ?? audit.data ?? []),
      channels: channels.data ?? [],
      documentLibrary: library.data ?? [],
      documentDeliveries: documents.data ?? [],
      whatsAppSendingConnected: Boolean(process.env["N8N_WA_SEND_URL"]?.trim()),
      // Server flag ANBUD_ENABLED (off by default): every Anbud entry in the app is shown only when this is true.
      anbudEnabled: anbudEnabled(),
      // Server flag PRICE_GAP_BOX (channel list, empty by default): the channels where the price box may show; the live
      // channels plus, in a company chosen on the page "Tester", the channels ticked there (docs/feature-flags.md).
      priceGapChannels: viewChannels(features, "PRICE_GAP_BOX"),
      // Server flag QUOTE_KEEP_EDITS (channel list, empty by default): where the price choice box and "Ersätt" may show.
      quoteKeepEditsChannels: viewChannels(features, "QUOTE_KEEP_EDITS"),
      // True when messages, quotes and audit hold only what the lists show; the browser then reads a conversation's
      // history when it is opened (src/lib/thread-history.ts).
      lazy: Boolean(lazy),
      // Server flag QUOTE_PORTAL: Offerter shows the customer's decision only when this is true.
      quotePortal: portal,
      // Per conversation the latest sent quote version (latest created_at); empty with the flag off.
      sentQuotes: latestSentQuotes(sentQuotes.data ?? []),
      // PORTAL_CHOICE_VERSION: per conversation the newest decision and the latest sent version; null with the flag off.
      portalChoices,
      draftHolds,
      // QUESTION_LIST: per conversation the question list (only lists with questions); null with the flag off.
      questionLists,
      visitRecommendations,
      ongoingClosed,
      // CASES: the case rows (null when not read) and the channels whose threads show cases (src/lib/thread-cases.ts).
      cases,
      caseChannels: cases ? (viewChannels(features, "CASES") as string[]) : [],
      // CASES step 5: one conversation, separate cases (src/lib/case-conversations.ts); null when not read.
      caseConversations,
      features: features ?? undefined,
    };
  });

/** The full read of the three history tables, used when LAZY_INBOX is on but its SQL is not applied yet. */
async function readFullHistory(db: SupabaseClient<Database>, cid: string) {
  const [messages, quotes, audit] = await Promise.all([
    db.from("messages").select("*").eq("company_id", cid).order("sent_at"),
    db.from("quotes").select("*").eq("company_id", cid).order("version", { ascending: false }),
    db.from("audit_log").select(WORKSPACE_AUDIT_COLUMNS).eq("company_id", cid).order("created_at", { ascending: false }),
  ]);
  if (messages.error || quotes.error || audit.error) throw new Error("Kunde inte läsa företagets uppgifter.");
  return { messages: messages.data ?? [], quotes: quotes.data ?? [], audit: audit.data ?? [] };
}
export type WorkspaceData = Awaited<ReturnType<typeof loadWorkspace>>;

// Starts a queued AI job; if dispatch fails the thread falls back to a manual reply instead of hanging.
async function startAiJob(
  db: SupabaseClient<Database>,
  cid: string,
  threadId: string,
  jobId: string,
) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { dispatchAiJob } = await import("./channel.server");
  try {
    await dispatchAiJob(jobId);
  } catch {
    await supabaseAdmin
      .from("ai_jobs")
      .update({ state: "failed" })
      .eq("id", jobId)
      .eq("company_id", cid);
    await db
      .from("drafts")
      .update({ text: "", warnings: ["AI kunde inte svara just nu"], needs_review: true })
      .eq("thread_id", threadId)
      .eq("company_id", cid);
    await db.from("threads").update({ status: "svar" }).eq("id", threadId).eq("company_id", cid);
  }
}

export const mutateWorkspace = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(parseMutation)
  .handler(async ({ data, context }) => {
    const db = context.supabase;
    if (data.kind === "profile") {
      const session = await db.rpc("estim_session_valid");
      if (session.error || !session.data) throw new Error("Logga in igen.");
      const result = await db
        .from("profiles")
        .update({ display_name: data.display_name })
        .eq("id", context.userId);
      if (result.error) throw new Error("Kunde inte spara ditt namn.");
      return { id: context.userId };
    }
    if (data.kind === "onboard") {
      throw new Error("Företag skapas av en plattformsadministratör.");
    }
    // Single atomic DB check: my_company() verifies valid_session(), company_members, and companies.active.
    const activeCompany = await db.rpc("my_company");
    const cid = typeof activeCompany.data === "string" ? activeCompany.data : null;
    if (!cid) {
      // Diagnostic lookup only on failure so error messages stay identical without slowing the happy path.
      const [session, membership] = await Promise.all([
        db.rpc("estim_session_valid"),
        db
          .from("company_members")
          .select("company_id")
          .eq("user_id", context.userId)
          .maybeSingle(),
      ]);
      if (session.error || !session.data) throw new Error("Logga in igen.");
      if (membership.error) throw new Error("Kunde inte kontrollera företaget.");
      if (!membership.data?.company_id) throw new Error("Skapa ett företag först.");
      throw new Error("Företaget är avaktiverat.");
    }
    let result;
    switch (data.kind) {
      case "whatsapp-auto": {
        // Only an owner switches automatic replies; the role is read from the caller's own membership row.
        const { assertOwner } = await import("./owner-ai-settings.server");
        await assertOwner(db, context.userId, cid);
        return saveCompanyAutoReply(db, cid, data.enabled);
      }
      case "request": {
        const r = data.request;
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        // A manual request is always a new case: new_thread keeps it out of the customer's open thread
        // (estim_receive honours it only for user-created requests, i.e. when actor is set).
        const saved = await supabaseAdmin.rpc("estim_receive", {
          cid,
          actor: context.userId,
          payload: {
            channel: r.channel,
            customer_name: r.name,
            customer_phone: r.phone,
            customer_email: r.email,
            text: r.text,
            job: r.job,
            address: r.address,
            place: r.place,
            new_thread: true,
          },
        });
        if (saved.error) throw new Error("Kunde inte skapa förfrågan.");
        const received = saved.data as { id: string; job_id: string };
        await startAiJob(db, cid, received.id, received.job_id);
        return { id: received.id };
      }
      case "split": {
        // Moves a customer message and everything after it into a new thread for the same customer,
        // then lets the AI interpret the new case. The old thread keeps its quote and earlier messages.
        const split = await db.rpc("estim_split_thread", { tid: data.id, mid: data.message });
        if (split.error)
          throw new Error(
            /busy/i.test(split.error.message)
              ? "Vänta tills AI:n är klar."
              : "Meddelandet kunde inte flyttas.",
          );
        // jsonb result: {"id": new thread id, "job_id": queued AI job}
        const created = split.data as { id?: unknown; job_id?: unknown } | null;
        if (typeof created?.id !== "string" || typeof created.job_id !== "string")
          throw new Error("Meddelandet kunde inte flyttas.");
        await startAiJob(db, cid, created.id, created.job_id);
        return { id: created.id };
      }
      case "merge": {
        if (data.keep === data.drop) throw new Error("Välj två olika kunder.");
        const merged = await db.rpc("estim_merge_customers", {
          keep_id: data.keep,
          drop_id: data.drop,
        });
        if (merged.error || !merged.data) throw new Error("Kunderna kunde inte slås ihop.");
        return { id: merged.data };
      }
      case "approve-email-sender": {
        const approved = await db.rpc("estim_approve_email_sender", {
          tid: data.id,
          ...(data.name !== undefined ? { edited_name: data.name } : {}),
          ...(data.email !== undefined ? { edited_email: data.email } : {}),
          ...(data.phone !== undefined ? { edited_phone: data.phone } : {}),
          ...(data.useCustomerId ? { use_customer_id: data.useCustomerId } : {}),
        });
        if (approved.error || !approved.data) {
          throw new Error(
            /Nothing pending/i.test(approved.error?.message ?? "")
              ? "Avsändaren är redan godkänd."
              : "Avsändaren kunde inte godkännas.",
          );
        }
        return { id: data.id };
      }
      case "merge-email-thread": {
        if (data.sourceId === data.targetId) throw new Error("Välj två olika trådar.");
        const merged = await db.rpc("estim_merge_email_thread", {
          source_tid: data.sourceId,
          target_tid: data.targetId,
        });
        if (merged.error || !merged.data) {
          const msg = merged.error?.message ?? "";
          if (/busy/i.test(msg)) throw new Error("Vänta tills AI:n är klar.");
          if (/Has quotes/i.test(msg))
            throw new Error("Tråden har en offert eller ett samtal och kan inte slås ihop.");
          throw new Error("Trådarna kunde inte slås ihop.");
        }
        // MERGE_REDRAFT (off by default): the browser then writes a new AI draft for the kept thread unless a person
        // wrote it (src/lib/merge-redraft.ts); the merge itself is unchanged.
        return { id: data.targetId, redraft: process.env["MERGE_REDRAFT"] === "1" };
      }
      case "quote": {
        // PORTAL_CHOICE_VERSION (off by default): the browser sends `check` only with the flag on; the server checks the
        // flag for this thread again. A refusal (newer version, customer decided) is returned, not thrown, so the browser
        // can show it and retry; flag off for the thread, or the SQL missing, saves exactly as before.
        if (data.check) {
          const { saveQuoteChecked } = await import("./portal-choice.server");
          const checked = await saveQuoteChecked(db, cid, data.id, data.quote, data.check);
          if (checked.status === "refused") return { id: null, refused: checked.refusal };
          if (checked.status === "saved") return { id: null };
        }
        result = await db.rpc("estim_quote", { tid: data.id, payload: data.quote });
        break;
      }
      case "approve":
        result = await db.rpc("estim_approve", { tid: data.id });
        break;
      case "draft": {
        const fields = {
          text: data.draft.text,
          variant: data.draft.v,
          channel: data.draft.ch,
          attachments: data.draft.att,
          edited: data.draft.edited,
        };
        result = await db
          .from("drafts")
          .update(fields)
          .eq("thread_id", data.id)
          .eq("company_id", cid)
          .select("id");
        // No draft left (the last one was sent): a person writes a new message by hand. No AI job is started.
        if (!result.error && Array.isArray(result.data) && result.data.length === 0) {
          const own = await db
            .from("threads")
            .select("id")
            .eq("id", data.id)
            .eq("company_id", cid)
            .maybeSingle();
          if (own.error || !own.data) throw new Error("Not allowed");
          result = await db
            .from("drafts")
            .insert({ ...fields, company_id: cid, thread_id: data.id, needs_review: false, warnings: [] })
            .select("id");
        }
        break;
      }
      case "thread": {
        // Automatic replies per conversation are an owner's choice; checked before anything is written, so marking
        // read or changing status in the same request is never saved alone. Read and status stay every member's.
        if (data.autopilot !== undefined) {
          const { assertOwner } = await import("./owner-ai-settings.server");
          await assertOwner(db, context.userId, cid);
        }
        // A channel the auto-reply module handles now goes through its owner rule; other channels keep the old update.
        const moduleAutopilot = data.autopilot !== undefined
          && await (await import('./channel-autoreply-flag.server')).threadUsesChannelAutoReply(db, data.id, cid);
        if (moduleAutopilot && data.autopilot !== undefined) {
          // The legacy mutation must not bypass the new owner rule.
          const { saveThreadAutoReply } = await import('./channel-autoreply-thread.server');
          await saveThreadAutoReply(db, context.userId, data.id, data.autopilot);
          if (data.read === undefined && !data.status) return { id: data.id };
        }
        result = await db
          .from("threads")
          .update({
            ...(data.read !== undefined ? { read: data.read } : {}),
            ...(data.autopilot !== undefined && !moduleAutopilot
              ? { autopilot: data.autopilot, whatsapp_auto_override: data.autopilot }
              : {}),
            ...(data.status ? { status: data.status } : {}),
          })
          .eq("id", data.id)
          .eq("company_id", cid);
        if (result.error && data.autopilot !== undefined) {
          const { saveFailure } = await import("./owner-ai-settings.server");
          throw saveFailure(result.error.code, true);
        }
        break;
      }
      case "won": {
        // Manual win marking until customer approval is connected. estim_set_won locks the thread,
        // checks the current status, derives the restored status from stored messages and writes
        // the audit event atomically; it raises instead of silently changing nothing.
        const won = await db.rpc("estim_set_won", { tid: data.id, won: data.won });
        if (won.error || !won.data)
          throw new Error(
            /busy/i.test(won.error?.message ?? "")
              ? "Vänta tills AI:n är klar."
              : data.won
                ? "Jobbet kunde inte markeras som vunnet."
                : "Jobbet kunde inte återställas.",
          );
        return { id: data.id };
      }
      case "company": {
        // Every member saves company details and prices; a non-owner's save keeps the stored document switches.
        const { saveCompanyDetails } = await import("./owner-ai-settings.server");
        return saveCompanyDetails(db, context.userId, cid, data.company);
      }
      case "moment": {
        const { id, ...moment } = data.moment;
        result = id
          ? await db.from("moments").update(moment).eq("id", id).eq("company_id", cid)
          : await db.from("moments").insert({ ...moment, company_id: cid });
        break;
      }
    }
    if (result.error) throw new Error("Ändringen kunde inte sparas. Försök igen.");
    return { id: typeof result.data === "string" ? result.data : null };
  });
