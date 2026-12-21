import { hideSmsThreads } from "./hide-sms";
import { forgetOwnDraft, isOwnDraft, markOwnDraft, startsOwnDraft } from "./own-draft";
import { canUseAiDraft } from "./can-use-ai-draft";
import { MERGE_KEPT_EDITED_TOAST, MERGE_REDRAFT_TOAST, mergeRedraft } from "./merge-redraft";
import { initial, type EstimState, type Draft, type DesktopPath } from "./estim-store";
import type { WorkspaceData } from "./real.functions";
import { toSentQuote } from "./sent-quote";
import { caseIndex } from "./thread-cases";
import type { RealMutation } from "./real.schemas";
import type { PendingSender, Thread } from "@/data/inbox";
import type { Quote } from "./quote";
import { auditTimeline } from "./real-presentation";
import { formatSwedishTimestamp } from "./format-time";
import { waWindowOpen } from "./channel-rules";
import { whatsappAutoReply } from "./whatsapp-auto";
import { AUTO_REPLY_TEXTS } from "./channel-autoreply";
import { isOwnerRole, OWNER_ONLY_SETTING_INDEXES, OWNER_ONLY_TEXT, ownerRuleMessage } from "./owner-ai-settings";
import { toAttachmentItems } from "./mail-attachments";
import {
  newestDecidedAt,
  portalChoiceBox,
  portalChoiceOn,
  refusalOf,
  type QuoteSaveBase,
  type QuoteSaveRefusal,
} from "./portal-choice";
import { HOLD_REFUSED, holdBeforeRewrite, holdFor, holdPart, holdWarnings, personDraftKeepOn } from "./person-draft";
import { PRICE_CHOICE_PREFIX } from "./price-choice";
import { settledHoldKey } from "./draft-boxes";

// AI steps are injected so the store stays testable without network access.
export interface RealAi {
  /** `priceChoice` (QUOTE_KEEP_EDITS): the person's choice between their own price and the price list's. */
  interpret(id: string, priceChoice?: { name: string; use: "hand" | "list" }[], decline?: { items: string[]; all: boolean }): Promise<unknown>;
  write(id: string, v: Draft["v"], ch: "email" | "sms" | "wa", questionMode?: "ask" | "price"): Promise<unknown>;
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
const rows = (value: unknown): string[][] =>
  Array.isArray(value) ? value.filter(Array.isArray).map((row) => row.map(String)) : [];
const asks = (value: unknown): (string | number)[][] =>
  Array.isArray(value)
    ? value.filter(Array.isArray).map((row) => [String(row[0] ?? ""), row[1] ? 1 : 0])
    : [];
export function emptyRealState(): EstimState {
  const s = initial();
  return {
    ...s,
    threads: [],
    drafts: {},
    sel: "",
    stats: { ai: 0, sek: 0 },
    settings: [true, true, false, true, true, true, true],
  };
}
const USER_MESSAGES = new Set([
  "Vänta tills AI:n är klar.",
  "Jobbet kunde inte markeras som vunnet.",
  "Jobbet kunde inte återställas.",
  "Meddelandet kunde inte flyttas.",
  "Kunderna kunde inte slås ihop.",
  "Välj två olika kunder.",
  "Avsändaren är redan godkänd.",
  "Avsändaren kunde inte godkännas.",
  "Välj två olika trådar.",
  "Tråden har en offert eller ett samtal och kan inte slås ihop.",
  "Trådarna kunde inte slås ihop.",
]);

function parsePendingSender(raw: unknown): PendingSender | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const source = o["source"] === "unverified" || o["source"] === "no_reply" ? o["source"] : "form";
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return { name: str(o["name"]), email: str(o["email"]), phone: str(o["phone"]), source };
}

export function workspaceState(data: WorkspaceData, previous: EstimState): EstimState {
  const drafts: Record<string, Draft> = {};
  for (const d of data.drafts) {
    const warn = strings(d.warnings);
    drafts[d.thread_id] = {
      text: d.text,
      v: d.variant === "kort" || d.variant === "formell" ? d.variant : "std",
      ch: d.channel,
      att: strings(d.attachments),
      edited: d.edited,
      warn,
      review: d.needs_review && warn.length > 0,
      // A person's own text from an empty box; the mark goes when the AI writes the draft again.
      ...(d.edited && isOwnDraft(d.thread_id) ? { own: true } : {}),
    };
    if (!d.edited) forgetOwnDraft(d.thread_id);
  }

  // Pre-index all related collections in O(N) maps so hydration scales linearly instead of O(T*M + T*A).
  const customersById = new Map(data.customers.map((c) => [c.id, c]));
  const quoteByThread = new Map<string, WorkspaceData["quotes"][number]>();
  for (const q of data.quotes) {
    if (!quoteByThread.has(q.thread_id)) quoteByThread.set(q.thread_id, q);
  }
  const sentQuoteByThread = new Map((data.sentQuotes ?? []).map((s) => [s.thread_id, toSentQuote(s)]));
  // CASES: null while the flag is off or nothing was read; then no thread gets a case and every list is today's.
  const cases = caseIndex(data);
  const deliveriesByMsg = new Map<string, { id: string; name: string }[]>();
  for (const d of data.documentDeliveries ?? []) {
    if (!d.message_id) continue;
    let list = deliveriesByMsg.get(d.message_id);
    if (!list) {
      list = [];
      deliveriesByMsg.set(d.message_id, list);
    }
    list.push({ id: d.id, name: d.name });
  }
  const outgoingByThread = new Map<string, WorkspaceData["messages"][number]>();
  const visibleMsgsByThread = new Map<string, WorkspaceData["messages"][number][]>();
  let aiCount = 0;
  for (const m of data.messages) {
    if (m.from === "ai") aiCount++;
    if (m.from === "vv" || m.from === "ai") outgoingByThread.set(m.thread_id, m);
    if (m.delivery_status === "sent" || deliveriesByMsg.has(m.id)) {
      let list = visibleMsgsByThread.get(m.thread_id);
      if (!list) {
        list = [];
        visibleMsgsByThread.set(m.thread_id, list);
      }
      list.push(m);
    }
  }
  const auditByThread = new Map<string, WorkspaceData["audit"][number][]>();
  for (const a of data.audit) {
    const after = a.after;
    if (after && typeof after === "object" && !Array.isArray(after)) {
      const tid = (after as Record<string, unknown>)["thread_id"];
      if (typeof tid === "string") {
        let list = auditByThread.get(tid);
        if (!list) {
          list = [];
          auditByThread.set(tid, list);
        }
        list.push(a);
      }
    }
  }

  const now = Date.now();
  const nowDate = new Date(now);
  const allThreads: Thread[] = data.threads.map((t) => {
    const c = customersById.get(t.customer_id);
    const q = quoteByThread.get(t.id);
    const outgoing = outgoingByThread.get(t.id);
    const sentQuote = sentQuoteByThread.get(t.id);
    const threadCase = cases?.of(t.id, t.channel);
    const msgs = (visibleMsgsByThread.get(t.id) ?? []).map((m) => {
      const att = strings(m.attachments);
      return {
        id: m.id,
        from: m.from,
        auto: m.from === "ai",
        ch: m.channel ?? t.channel,
        time: formatSwedishTimestamp(m.sent_at, nowDate),
        sentAt: m.sent_at,
        text: m.delivery_status === "sent" ? m.text : "Dokument skickat",
        att,
        attachmentFiles: toAttachmentItems(m.attachment_files),
        documents: deliveriesByMsg.get(m.id) ?? [],
        quote: att.some((a) => a.startsWith("Offert")),
      };
    });
    const threadAudit = auditByThread.get(t.id);
    const events: string[][] = [];
    if (threadAudit) {
      for (let i = threadAudit.length - 1; i >= 0; i--) {
        const a = threadAudit[i]!;
        events.push([formatSwedishTimestamp(a.created_at, nowDate), auditTimeline(a), a.created_at]);
      }
    }
    return {
      deliveryError:
        outgoing?.channel === "wa" && outgoing.delivery_status === "not_sent"
          ? (outgoing.delivery_error ?? "WhatsApp-svaret kunde inte skickas. Försök igen.")
          : undefined,
      waSent:
        outgoing?.channel === "wa" &&
        outgoing.delivery_status === "sent" &&
        Boolean(outgoing.provider_message_id),
      // A reply delivered through the connected mailbox carries the provider id; a saved-only reply has none.
      emailSent:
        outgoing?.channel === "email" &&
        outgoing.delivery_status === "sent" &&
        Boolean(outgoing.provider_message_id),
      id: t.id,
      customerId: t.customer_id,
      name: c?.name ?? "",
      ini: (c?.name ?? "")
        .split(" ")
        .map((n) => n[0])
        .slice(0, 2)
        .join(""),
      ch: t.channel,
      chs: [...new Set([t.channel, ...msgs.map((m) => m.ch)])],
      time: formatSwedishTimestamp(t.last_message_at, nowDate),
      lastMessageAt: t.last_message_at,
      place: c?.place ?? t.place ?? "",
      addr: c?.address ?? "—",
      phone: c?.phone || "—",
      email: c?.email || "—",
      job: t.job,
      status:
        t.status === "analys" && now - new Date(t.updated_at).getTime() > 90000
          ? "svar"
          : t.status,
      read: t.read,
      autopilot:
        t.channel === "wa"
          ? whatsappAutoReply(data.company?.whatsapp_auto_reply ?? false, t.whatsapp_auto_override)
          : t.autopilot,
      waWin: waWindowOpen(t.last_customer_wa_at),
      waLast: t.last_customer_wa_at ?? null,
      msgs,
      asks: asks(t.asks),
      facts: rows(t.facts),
      why: t.why,
      att: [],
      events,
      q: q
        ? {
            nr: q.nr,
            owners: q.owners,
            addOn: q.add_on,
            prisform: q.prisform,
            lines: Array.isArray(q.lines) ? (q.lines as unknown as Quote["lines"]) : [],
          }
        : null,
      pendingSender: parsePendingSender(t.pending_sender),
      suggestedMergeThreadId: t.suggested_merge_thread_id ?? null,
      ...(sentQuote ? { sentQuote } : {}),
      ...(threadCase ? { case: threadCase } : {}),
    };
  });
  // SMS is not connected: hide SMS conversations (incl. call threads drafted as SMS) everywhere.
  const threads = hideSmsThreads(allThreads, drafts);
  return {
    ...previous,
    threads,
    drafts,
    settings: Array.isArray(data.company?.settings)
      ? data.company.settings.map(Boolean)
      : previous.settings,
    sel: threads.some((t) => t.id === previous.sel) ? previous.sel : (threads[0]?.id ?? ""),
    stats: { ai: aiCount, sek: 0 },
  };
}

// Real actions never invoke the demo store: no scripts, fake replies, or simulated approvals.
export function createRealStore() {
  let state = emptyRealState();
  const listeners = new Set<() => void>();
  let data: WorkspaceData | null = null;
  let mutate: ((input: RealMutation) => Promise<unknown>) | undefined;
  let reload: (() => Promise<void>) | undefined;
  let queue = Promise.resolve();
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let writeError = false;
  let ai: RealAi | undefined;
  let delivery: ((id: string) => Promise<{ sent: boolean; error: string | null; notice?: string }>) | undefined;
  // PERSON_DRAFT_KEEP: holds a person's text before the AI rewrites it at their request (estim_draft_hold_keep).
  let holdText: ((id: string, channel: "email" | "whatsapp") => Promise<unknown>) | undefined;
  const AI_TIMEOUT_MS = 60000;
  const withTimeout = <T>(p: Promise<T>) =>
    new Promise<T>((res, rej) => {
      const t = setTimeout(() => rej(new Error("timeout")), AI_TIMEOUT_MS);
      p.then(
        (v) => {
          clearTimeout(t);
          res(v);
        },
        (e) => {
          clearTimeout(t);
          rej(e);
        },
      );
    });
  // Any AI failure or timeout returns the thread to "svar" so the user can write by hand.
  const aiFailed = async (id: string) => {
    update((s) => {
      const t = s.threads.find((t) => t.id === id);
      if (t && t.status === "analys") t.status = "svar";
    });
    toast("AI kunde inte svara just nu");
    try {
      await persist({ kind: "thread", id, status: "svar" });
    } catch {
      /* persist has already shown its own error toast */
    }
    try {
      await reload?.();
    } catch {
      /* a failed refresh keeps the local state; the next reload catches up */
    }
  };
  // PERSON_DRAFT_KEEP (test mode, per channel): "Försök igen" or a variant on a person's text first holds that text, so
  // the composer can offer it back. Flag off or no text of a person's: nothing to hold. Resolves false when the hold was
  // refused (the text could not be saved): the rewrite must then not go ahead, and the person is told why. A missing
  // function (SQL not applied) or a failed call is today's flow.
  // The part to hold for, or null when there is nothing to hold. Synchronous, so a flow without a hold is not delayed.
  const holdNeeded = (id: string) => {
    const t = state.threads.find((th) => th.id === id);
    const part = holdPart(t?.ch);
    return holdText && part && holdBeforeRewrite(personDraftKeepOn({ data }, t?.ch), state.drafts[id]) ? part : null;
  };
  const holdPersonText = async (id: string) => {
    const part = holdNeeded(id);
    if (!holdText || !part) return true;
    flushDraft(id);
    await queue;
    try {
      const out = (await holdText(id, part)) as { ok?: unknown; reason?: unknown } | null | undefined;
      if (out?.ok === true || out?.reason === 'missing') return true;
    } catch {
      /* today's flow */
    }
    toast(HOLD_REFUSED);
    return false;
  };
  // Runs one AI reply for a thread; failures keep the thread usable for manual writing.
  const aiReply = async (id: string, v: Draft["v"], questionMode?: "ask" | "price") => {
    const d = state.drafts[id];
    if (!ai || !d || d.busy || !canUseAiDraft(state.threads.find(t => t.id === id)?.msgs ?? [])) return;
    const ch = d.ch === "sms" || d.ch === "wa" ? d.ch : "email";
    activeAi.add(id);
    patchDraft(id, (x) => ({ ...x, busy: true }));
    try {
      // Saves pending text edits under the current variant; the new variant is shown once its reply exists.
      flushDraft(id);
      await queue;
      // PERSON_DRAFT_KEEP: a person's text is held first; when that is refused nothing is rewritten.
      if (!(await holdPersonText(id))) return;
      const res = (await withTimeout(questionMode ? ai.write(id, v, ch, questionMode) : ai.write(id, v, ch))) as {
        text?: unknown;
        why?: unknown;
        warnings?: unknown;
        needs_review?: unknown;
      } | null;
      // Apply the generated reply immediately so the user sees it without waiting for a full reload.
      if (res && typeof res.text === "string") {
        savedDrafts.delete(id);
        const warn = strings(res.warnings);
        patchDraft(id, (x) => ({
          ...x,
          text: res.text as string,
          v,
          edited: false,
          warn,
          review: Boolean(res.needs_review) && warn.length > 0,
          busy: false,
        }));
        if (typeof res.why === "string") {
          const nextWhy = res.why;
          update((s) => {
            const t = s.threads.find((th) => th.id === id);
            if (t) t.why = nextWhy;
          });
        }
        if (pendingAttFlush.delete(id)) {
          flushDraft(id);
          await queue;
        }
        // Refresh full workspace quietly in the background without blocking the UI.
        void reload?.().catch(() => {});
      } else {
        if (pendingAttFlush.delete(id)) {
          flushDraft(id);
          await queue;
        }
        await reload?.();
      }
    } catch {
      await aiFailed(id);
      if (pendingAttFlush.delete(id)) flushDraft(id);
    } finally {
      activeAi.delete(id);
      patchDraft(id, (x) => (x.busy ? { ...x, busy: false } : x));
      if (pendingAttFlush.delete(id)) flushDraft(id);
    }
  };
  let epoch = 0;
  const activeAi = new Set<string>();
  // IP-H (IR 9): a box operation (the price box, "Gör ni detta?", the price choice) per thread. While one runs the
  // thread keeps the status it had, also when a poll reads "analys", so the reply box is not swapped for the status
  // card and the box with its typed values stays mounted. Only these flagged boxes start one.
  const ops = new Map<string, number>();
  let opSeq = 0;
  const beginOp = (id: string) => {
    const n = ++opSeq;
    ops.set(id, n);
    return n;
  };
  const endOp = (id: string, n: number) => {
    if (ops.get(id) === n) ops.delete(id);
  };
  // IP-H (IR 9): what a person typed in a box, per thread and box, kept for the visit so a remount shows it again.
  const boxValues = new Map<string, unknown>();
  const pendingAttFlush = new Set<string>();
  const dirtyQuotes = new Set<string>();
  // PORTAL_CHOICE_VERSION: per quote being edited, the saved version it started from and the newest customer decision
  // the workspace knew of then (server timestamps). Recorded always; sent only while the flag covers the thread.
  const quoteBases = new Map<string, QuoteSaveBase>();
  const savedQuoteRow = (id: string) => data?.quotes.find((q) => q.thread_id === id);
  const currentBase = (id: string): QuoteSaveBase => ({
    version: savedQuoteRow(id)?.version ?? null,
    decidedAt: newestDecidedAt(data?.portalChoices, id),
  });
  const markQuoteDirty = (id: string) => {
    if (!dirtyQuotes.has(id)) quoteBases.set(id, currentBase(id));
    dirtyQuotes.add(id);
  };
  const forgetQuoteEdits = (id: string) => {
    dirtyQuotes.delete(id);
    quoteBases.delete(id);
  };
  const portalChoiceThread = (id: string) => {
    const t = state.threads.find((th) => th.id === id);
    return Boolean(t && portalChoiceOn(data, t.ch));
  };
  const draftTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const draftRevisions = new Map<string, number>();
  const dirtyDrafts = new Set<string>();
  // A draft as last saved, kept over polls that were read before the write landed (not a draft_person_holds row).
  type SavedDraft = { draft: Draft; until: number };
  const savedDrafts = new Map<string, SavedDraft>();
  const draftMatches = (a: Draft, b: Draft) =>
    a.text === b.text &&
    a.v === b.v &&
    a.ch === b.ch &&
    a.edited === b.edited &&
    a.att.length === b.att.length &&
    a.att.every((v, i) => v === b.att[i]);
  const DRAFT_DEBOUNCE_MS = 450;
  // Optimistic thread fields (read, autopilot) are reapplied over polls that were read before the write landed.
  const OPTIMISTIC_HOLD_MS = 30_000;
  type ThreadPatch = { read?: boolean; autopilot?: boolean; until?: number };
  const optimistic = new Map<string, ThreadPatch>();
  const holdThread = (id: string, patch: Omit<ThreadPatch, "until">) => {
    const { until: _settled, ...held } = optimistic.get(id) ?? {};
    optimistic.set(id, { ...held, ...patch });
  };
  const settleThread = (id: string, failed: boolean, field: "read" | "autopilot") => {
    const held = optimistic.get(id);
    if (!held) return;
    if (failed) {
      delete held[field];
      if (held.read === undefined && held.autopilot === undefined) optimistic.delete(id);
    } else held.until = Date.now() + OPTIMISTIC_HOLD_MS;
  };
  // Only known user-facing server messages are shown; anything else gets the generic text.
  const serverMessage = (error: unknown) =>
    error instanceof Error && USER_MESSAGES.has(error.message)
      ? error.message
      : "Ändringen kunde inte sparas. Försök igen.";
  const notify = () => listeners.forEach((l) => l());
  const update = (fn: (s: EstimState) => void) => {
    state = structuredClone(state);
    fn(state);
    notify();
  };
  // Shallow structural-sharing draft update: keeps state.threads reference-identical on every keystroke.
  const patchDraft = (id: string, fn: (d: Draft) => Draft) => {
    const cur = state.drafts[id];
    if (!cur) return;
    const next = fn(cur);
    if (next === cur) return;
    state = { ...state, drafts: { ...state.drafts, [id]: next } };
    notify();
  };
  const toast = (text: string) => {
    clearTimeout(toastTimer);
    state = { ...state, toast: text };
    notify();
    toastTimer = setTimeout(() => {
      state = { ...state, toast: "" };
      notify();
    }, 3200);
  };
  // ownErrorToast: the caller shows its own (more specific) failure message.
  const persist = (input: RealMutation, refresh = false, ownErrorToast = false) => {
    const write = mutate,
      read = reload;
    const own = epoch;
    const task = queue.then(async (): Promise<unknown> => {
      if (own !== epoch) return undefined;
      if (!write) throw new Error("Ingen anslutning.");
      const out = await write(input);
      if (own === epoch && refresh && read) await read();
      return out;
    });
    queue = task
      .then(() => {
        writeError = false;
      })
      .catch(() => {
        writeError = true;
        if (!ownErrorToast) toast("Ändringen kunde inte sparas. Försök igen.");
      });
    return task;
  };
  const flushDraft = (id: string, onFailure?: () => void) => {
    const pending = draftTimers.get(id);
    if (pending) {
      clearTimeout(pending);
      draftTimers.delete(id);
    }
    const draft = state.drafts[id];
    if (!draft) {
      dirtyDrafts.delete(id);
      return;
    }
    const rev = (draftRevisions.get(id) ?? 0) + 1;
    draftRevisions.set(id, rev);
    dirtyDrafts.add(id);
    savedDrafts.delete(id);
    const snapshot = {
      ...draft,
      att: draft.att.slice(),
      ch: draft.ch === "sms" ? ("sms" as const) : draft.ch === "wa" ? ("wa" as const) : ("email" as const),
    };
    void persist({ kind: "draft", id, draft: snapshot })
      .then(() => {
        if (draftRevisions.get(id) === rev) {
          dirtyDrafts.delete(id);
          savedDrafts.set(id, { draft: snapshot, until: Date.now() + OPTIMISTIC_HOLD_MS });
        }
      })
      .catch(() => {
        if (draftRevisions.get(id) === rev) {
          dirtyDrafts.delete(id);
          savedDrafts.delete(id);
          onFailure?.();
        }
      });
  };
  const scheduleDraftSave = (id: string) => {
    const prev = draftTimers.get(id);
    if (prev) clearTimeout(prev);
    const rev = (draftRevisions.get(id) ?? 0) + 1;
    draftRevisions.set(id, rev);
    dirtyDrafts.add(id);
    draftTimers.set(
      id,
      setTimeout(() => {
        draftTimers.delete(id);
        flushDraft(id);
      }, DRAFT_DEBOUNCE_MS),
    );
  };
  const flushAllDrafts = () => {
    for (const id of Array.from(draftTimers.keys())) flushDraft(id);
  };
  // Quote fields are visit-local until the explicit drawer save succeeds.
  const changeQuote = (fn: (q: Quote) => void) => {
    const id = state.drawer;
    if (!id) return;
    markQuoteDirty(id);
    update((s) => {
      const q = s.threads.find((t) => t.id === id)?.q;
      if (q) fn(q);
    });
  };
  // New request flow: analys -> interpret -> code-built quote -> reply draft -> svar. Never sends.
  // `write` false (the price box with "AI skriver svaret" off): the request is interpreted, so the quote and a declined
  // item are saved, but no reply is written; the box gives way to an empty draft the person writes in.
  // IP-H: resolves with what happened, so a box can say it ("ok", the AI failed, the hold was refused, no AI client).
  async function actions_runRequest(id: string, decline?: { items: string[]; all: boolean }, write = true): Promise<"ok" | "failed" | "refused" | "unavailable"> {
    if (!ai) return "unavailable";
    // PERSON_DRAFT_KEEP: a person's text is held first; when that is refused nothing is run. Without a text to hold
    // nothing is awaited, so the thread turns "analys" at once as today. Nothing to hold when no reply is written.
    if (write && holdNeeded(id) && !(await holdPersonText(id))) return "refused";
    // IP-H (IR 9): inside a box operation the thread keeps its status; the box shows the work instead.
    if (!ops.has(id)) update((s) => {
      const t = s.threads.find((t) => t.id === id);
      if (t) t.status = "analys";
    });
    try {
      await withTimeout(decline ? ai.interpret(id, undefined, decline) : ai.interpret(id));
      const channel = state.drafts[id]?.ch;
      if (write) {
        await withTimeout(
          ai.write(id, "std", channel === "sms" || channel === "wa" ? channel : "email"),
        );
      } else {
        await persist({ kind: "thread", id, status: "svar" });
      }
    } catch {
      await aiFailed(id);
      return "failed";
    }
    if (!write) {
      // IP-H: a person's own text (the box stood above it, PERSON_DRAFT_KEEP) is left exactly as it is, flags too.
      if (personKeeps(id)) patchDraft(id, (d) => ({ ...d, busy: false }));
      else {
        markOwnDraft(id);
        patchDraft(id, (d) => ({ ...d, text: "", edited: true, manual: true, own: true, warn: [], busy: false }));
        scheduleDraftSave(id);
      }
      update((s) => {
        const t = s.threads.find((t) => t.id === id);
        if (t) t.status = "svar";
      });
      return "ok";
    }
    try {
      await reload?.();
    } catch {
      /* a failed refresh keeps the local state; the next reload catches up */
    }
    return "ok";
  }
  // IP-H (C1.10): the box above a person's text was answered; it does not come back for this hold (draftBoxes).
  // `kind`: the price choice answers its "Välj pris" lines; the price box and "Gör ni detta?" answer the others.
  const settleHold = (id: string, kind: "price" | "choice") => {
    const hold = holdFor(data?.draftHolds, id);
    if (!hold) return;
    const key = settledHoldKey(id, hold.held_at);
    const lines = holdWarnings(hold).filter((w) => (kind === "choice") === w.startsWith(PRICE_CHOICE_PREFIX));
    const before = (boxValues.get(key) as string[] | undefined) ?? [];
    boxValues.set(key, [...new Set([...before, ...lines])]);
    // A new snapshot, so the views read the mark (the draft itself may not change).
    state = { ...state };
    notify();
  };
  // IP-H (C1.10): the draft is a person's text under PERSON_DRAFT_KEEP, so a box above it never lets the AI rewrite it.
  const personKeeps = (id: string) => {
    const t = state.threads.find((th) => th.id === id);
    return holdPart(t?.ch) !== null && holdBeforeRewrite(personDraftKeepOn({ data }, t?.ch), state.drafts[id]);
  };
  // Price box (PRICE_GAP_BOX): save the prices, read them back, then rerun interpretation and reply. A failed save
  // rejects so the box keeps its values and shows the error; nothing is rerun and nothing is ever sent.
  // PRICE_GAP_DECLINE: `decline` carries the items a person declined (or the whole request) to the rerun.
  // IP-H: rejects with "busy" (nothing saved), "ai_failed" (saved, but no reply came) or "refused"; a box says which.
  // Over a person's text (PERSON_DRAFT_KEEP) the request is interpreted but no reply is written: the text stays.
  const resolvePriceGap = async (id: string, save: () => Promise<void>, decline?: { items: string[]; all: boolean }, write = true) => {
    if (state.drafts[id]?.busy) throw new Error("busy");
    const keepPerson = personKeeps(id);
    patchDraft(id, (x) => ({ ...x, busy: true }));
    const op = beginOp(id);
    try {
      await save();
      try {
        await reload?.();
      } catch {
        /* the rerun reads the price list on the server; the next reload catches up */
      }
      const out = await actions_runRequest(id, decline, write && !keepPerson);
      if (out !== "ok") throw new Error(out === "refused" ? "refused" : "ai_failed");
      if (keepPerson) settleHold(id, "price");
    } finally {
      endOp(id, op);
      patchDraft(id, (x) => (x.busy ? { ...x, busy: false } : x));
    }
  };
  // Price choice (QUOTE_KEEP_EDITS): the person's choice is applied by a new interpretation, which saves the quote
  // version. The reply is then written, except with `keepPersonDraft` when a person wrote or changed the draft, or
  // when the customer did not write last (the "Försök igen" rule): that draft stays and "kept" is returned. A failed
  // step rejects after the conversation is usable again; nothing is ever sent.
  const resolvePriceChoice = async (id: string, choices: { name: string; use: "hand" | "list" }[], keepPersonDraft = false): Promise<"written" | "kept"> => {
    const d = state.drafts[id];
    const t = state.threads.find((t) => t.id === id);
    if (!ai || !t || !choices.length || d?.busy) throw new Error("busy");
    // IP-H (C1.10): the box stood above a person's kept text: that text stays too.
    const keep = (keepPersonDraft && (!canUseAiDraft(t.msgs) || Boolean(d && (d.edited || d.manual) && d.text.trim()))) || personKeeps(id);
    patchDraft(id, (x) => ({ ...x, busy: true }));
    // IP-H (IR 9): the price choice box stays in place while the AI works (no flip to "analys").
    const op = beginOp(id);
    try {
      await withTimeout(ai.interpret(id, choices));
      if (keep) await persist({ kind: "thread", id, status: "svar" });
      else await withTimeout(ai.write(id, d?.v ?? "std", d?.ch === "sms" || d?.ch === "wa" ? d.ch : "email"));
      if (personKeeps(id)) settleHold(id, "choice");
    } catch {
      await aiFailed(id);
      throw new Error("price choice failed");
    } finally {
      endOp(id, op);
      patchDraft(id, (x) => (x.busy ? { ...x, busy: false } : x));
    }
    try {
      await reload?.();
    } catch {
      /* a failed refresh keeps the local state; the next reload catches up */
    }
    return keep ? "kept" : "written";
  };
  // PERSON_DRAFT_KEEP: a person's choice in the box under the draft ("Använd AI:s text", "Behåll min text", "Ta tillbaka
  // min text"). Pending edits are saved first; the chosen text then comes from the server. Rejects when the choice was
  // not applied, after the conversation is usable again; nothing is ever sent.
  const chooseHold = async (id: string, choose: () => Promise<{ ok: boolean }>) => {
    const d = state.drafts[id];
    if (!d || d.busy) throw new Error("busy");
    patchDraft(id, (x) => ({ ...x, busy: true }));
    let ok = false;
    try {
      flushDraft(id);
      await queue;
      ok = (await choose()).ok;
      savedDrafts.delete(id);
    } finally {
      patchDraft(id, (x) => (x.busy ? { ...x, busy: false } : x));
    }
    try {
      await reload?.();
    } catch {
      /* a failed refresh keeps the local state; the next reload catches up */
    }
    if (!ok) throw new Error("hold choice failed");
  };
  // CASES (step 5): a correction or a choice in a conversation's cases, or "Markera som avslutad". Pending text edits
  // are saved first; afterwards the workspace is read again and the answer, worded by `say`, is shown. A thrown call
  // (the flag off, no connection) resolves with null. Nothing is ever sent.
  const caseAction = async <T,>(run: () => Promise<T>, say: (out: T | null) => string): Promise<T | null> => {
    flushAllDrafts();
    await queue;
    let out: T | null = null;
    try {
      out = await run();
    } catch {
      out = null;
    }
    try {
      await reload?.();
    } catch {
      /* a failed refresh keeps the local state; the next reload catches up */
    }
    toast(say(out));
    return out;
  };
  // "Försök igen": rewrite the reply (a quoted thread) or rerun the request flow. Writes a draft, never sends.
  const retryAi = (id: string) => {
    const t = state.threads.find((t) => t.id === id);
    if (!t || !canUseAiDraft(t.msgs)) return;
    if (t.q) {
      const d = state.drafts[id];
      if (d && !d.busy) void aiReply(id, d.v);
    } else void actions_runRequest(id);
  };
  // The quote write. With PORTAL_CHOICE_VERSION covering the thread it carries the base the edit started from, and a
  // refusal (a newer version, or the customer decided meanwhile) resolves with nothing saved and the edits kept, so the
  // drawer or the box can show it and retry. Flag off: today's write, and null.
  const saveQuoteFor = async (id: string, regenerateReply: boolean): Promise<QuoteSaveRefusal | null> => {
    if (!dirtyQuotes.has(id) || state.drafts[id]?.busy) return null;
    const q = state.threads.find((t) => t.id === id)?.q;
    if (!q) return null;
    const quote = {
      ...q,
      owners: q.owners === 2 ? (2 as const) : (1 as const),
      prisform: q.prisform === "fast" ? ("fast" as const) : ("ungefar" as const),
      lines: q.lines.map((l) => ({
        ...l,
        typ:
          l.typ === "arbete"
            ? ("arbete" as const)
            : l.typ === "material"
              ? ("material" as const)
              : ("resa" as const),
      })),
    };
    const check = portalChoiceThread(id) ? (quoteBases.get(id) ?? currentBase(id)) : null;
    const out = await persist(check ? { kind: "quote", id, quote, check } : { kind: "quote", id, quote });
    const refusal = check ? refusalOf(out) : null;
    if (refusal) return refusal;
    forgetQuoteEdits(id);
    try {
      await reload?.();
    } catch (error) {
      dirtyQuotes.add(id);
      throw error;
    }
    // Regenerate the reply with the saved numbers unless the user edited the text by hand.
    const d = state.drafts[id];
    if (regenerateReply && ai && d && !d.edited) void aiReply(id, d.v);
    return null;
  };
  /** The quote as last saved (the workspace), for undoing a local change that was not saved. */
  const savedQuote = (id: string): Quote | null => {
    const row = savedQuoteRow(id);
    return row
      ? {
          nr: row.nr,
          owners: row.owners,
          addOn: row.add_on,
          prisform: row.prisform,
          lines: Array.isArray(row.lines) ? (row.lines as unknown as Quote["lines"]) : [],
        }
      : null;
  };
  /** The box above the draft for one conversation, from the workspace; null when it does not apply. */
  const portalChoiceFor = (id: string) =>
    portalChoiceThread(id) ? portalChoiceBox(data?.portalChoices?.find((s) => s.threadId === id), savedQuoteRow(id)) : null;
  // "Ta med i offerten": the customer's owners and add-on go into the version the person is working on (their unsaved
  // edits, else the latest saved version) and are saved through the checked save, on top of this decision only. The
  // reply draft is never touched. A refusal or failure leaves the quote as it was.
  const applyPortalChoice = async (id: string): Promise<QuoteSaveRefusal | null> => {
    if (state.drafts[id]?.busy) throw new Error("busy");
    const info = portalChoiceFor(id);
    const t = state.threads.find((th) => th.id === id);
    if (!info || !t?.q) return null;
    const wasDirty = dirtyQuotes.has(id);
    const before = { owners: t.q.owners, addOn: t.q.addOn, base: quoteBases.get(id) };
    markQuoteDirty(id);
    // The person has seen this decision now: the save may land after it, never after one they have not seen.
    quoteBases.set(id, { ...(quoteBases.get(id) ?? currentBase(id)), decidedAt: newestDecidedAt(data?.portalChoices, id) });
    update((s) => {
      const q = s.threads.find((th) => th.id === id)?.q;
      if (q) {
        q.owners = info.choice.owners;
        q.addOn = info.choice.addOn;
      }
    });
    const undo = () => {
      if (!dirtyQuotes.has(id)) return;
      if (!wasDirty) forgetQuoteEdits(id);
      else if (before.base) quoteBases.set(id, before.base);
      const restored = wasDirty ? null : savedQuote(id);
      update((s) => {
        const th = s.threads.find((x) => x.id === id);
        if (!th) return;
        if (!wasDirty) th.q = restored;
        else if (th.q) {
          th.q.owners = before.owners;
          th.q.addOn = before.addOn;
        }
      });
    };
    try {
      const refusal = await saveQuoteFor(id, false);
      if (refusal) undo();
      return refusal;
    } catch (error) {
      undo();
      throw error;
    }
  };
  const actions = {
    update,
    toast,
    reset() {
      toast("Återställning finns bara i demoläge.");
    },
    select(id: string) {
      const target = state.threads.find((t) => t.id === id);
      const wasUnread = Boolean(target && !target.read);
      if (wasUnread) {
        update((s) => {
          s.sel = id;
          s.view = "desk";
          s.page = "inkorg";
          const t = s.threads.find((th) => th.id === id);
          if (t) t.read = true;
        });
        holdThread(id, { read: true });
        void persist({ kind: "thread", id, read: true }).then(() => settleThread(id, false, "read")).catch(() => {
          settleThread(id, true, "read");
          update((s) => {
            const t = s.threads.find((th) => th.id === id);
            if (t) t.read = false;
          });
        });
      } else {
        state = { ...state, sel: id, view: "desk", page: "inkorg" };
        notify();
      }
    },
    toggleSetting(index: number) {
      // The document switches (positions 3 and 7) are an owner's choice.
      if ((OWNER_ONLY_SETTING_INDEXES as readonly number[]).includes(index) && !isOwnerRole(data?.role)) {
        toast(OWNER_ONLY_TEXT);
        return;
      }
      update((s) => {
        s.settings[index] = !s.settings[index];
      });
      const c = data?.company;
      if (c)
        void persist(
          {
            kind: "company",
            company: {
              name: c.name,
              signature: c.signature,
              hourly_rate_ex_vat: c.hourly_rate_ex_vat,
              travel_fee: c.travel_fee,
              settings: state.settings,
              reply_to_email: c.reply_to_email ?? "",
            },
          },
          true,
        ).catch(() => {});
    },
    toggleAuto(id: string) {
      const t = state.threads.find((t) => t.id === id);
      if (!t || t.ch !== "wa") return;
      // Only an owner switches automatic replies; the server and the database refuse everyone else too.
      if (!isOwnerRole(data?.role)) {
        toast(AUTO_REPLY_TEXTS.askOwner);
        return;
      }
      const previous = t.autopilot;
      const autopilot = !previous;
      // Optimistic flip (0 ms) with rollback if the server write fails.
      update((s) => {
        const thread = s.threads.find((th) => th.id === id);
        if (thread) thread.autopilot = autopilot;
      });
      holdThread(id, { autopilot });
      void persist({ kind: "thread", id, autopilot }, false, true)
        .then(() => {
          settleThread(id, false, "autopilot");
          toast(
            autopilot
              ? "AI skickar svar automatiskt i den här WhatsApp-tråden."
              : "AI skriver utkast, du skickar",
          );
        })
        .catch((cause: unknown) => {
          toast(ownerRuleMessage(cause) ?? "Ändringen kunde inte sparas. Försök igen.");
          if (optimistic.get(id)?.autopilot === autopilot) settleThread(id, true, "autopilot");
          update((s) => {
            const thread = s.threads.find((th) => th.id === id);
            if (thread && thread.autopilot === autopilot) thread.autopilot = previous;
          });
        });
    },
    setDraft(id: string, variant: Draft["v"]) {
      if (state.drafts[id]?.busy) return;
      void aiReply(id, variant);
    },
    regen(id: string) {
      const d = state.drafts[id];
      if (d && !d.busy) void aiReply(id, d.v);
    },
    startDraft(id: string, ch: string, text: string) {
      if (state.drafts[id]) return;
      const channel = ch === "sms" || ch === "wa" ? ch : "email";
      state = {
        ...state,
        drafts: { ...state.drafts, [id]: { text, v: "std", ch: channel, att: [], edited: true, warn: [], manual: true, own: true } },
      };
      markOwnDraft(id);
      notify();
      scheduleDraftSave(id);
    },
    editDraft(id: string, text: string) {
      const own = startsOwnDraft(state.drafts[id], text);
      if (own) markOwnDraft(id);
      patchDraft(id, (d) => ({ ...d, text, edited: true, ...(own ? { own: true } : {}) }));
      scheduleDraftSave(id);
    },
    addAtt(id: string, value: string) {
      if (!value || state.drafts[id]?.sending) return;
      const before = state.drafts[id]?.att.slice();
      patchDraft(id, (d) => (d.att.includes(value) ? d : { ...d, att: [...d.att, value] }));
      // If AI is rewriting this draft, defer the DB write until the new text lands so we never overwrite it with old text.
      if (activeAi.has(id)) {
        pendingAttFlush.add(id);
        return;
      }
      flushDraft(id, () => {
        if (before) patchDraft(id, (d) => ({ ...d, att: before }));
      });
    },
    delAtt(id: string, index: number) {
      if (state.drafts[id]?.busy) return;
      const before = state.drafts[id]?.att.slice();
      patchDraft(id, (d) => ({ ...d, att: d.att.filter((_, i) => i !== index) }));
      flushDraft(id, () => {
        if (before) patchDraft(id, (d) => ({ ...d, att: before }));
      });
    },
    setCh(id: string, ch: string) {
      if (state.drafts[id]?.busy) return;
      if (ch !== "email" && ch !== "sms" && ch !== "wa") return;
      const before = state.drafts[id]?.ch;
      patchDraft(id, (d) => ({ ...d, ch }));
      flushDraft(id, () => {
        if (before) patchDraft(id, (d) => ({ ...d, ch: before }));
      });
    },
    openDrawer(id: string) {
      state = { ...state, drawer: id };
      notify();
    },
    closeDrawer() {
      const id = state.drawer;
      const wasDirty = Boolean(id && dirtyQuotes.has(id));
      if (id) forgetQuoteEdits(id);
      if (wasDirty && id && data) {
        const persistedQuote = data.quotes.find((q) => q.thread_id === id);
        const restored: Quote | null = persistedQuote
          ? {
              nr: persistedQuote.nr,
              owners: persistedQuote.owners,
              addOn: persistedQuote.add_on,
              prisform: persistedQuote.prisform,
              lines: Array.isArray(persistedQuote.lines)
                ? (persistedQuote.lines as unknown as Quote["lines"])
                : [],
            }
          : null;
        update((s) => {
          s.drawer = null;
          const t = s.threads.find((th) => th.id === id);
          if (t) t.q = restored;
        });
      } else {
        state = { ...state, drawer: null };
        notify();
      }
    },
    upd(index: number, key: "t" | "q" | "p", value: string) {
      changeQuote((q) => {
        const l = q.lines[index];
        if (!l) return;
        if (key === "t") l.t = value;
        else l[key] = Math.max(0, parseFloat(value.replace(/\s/g, "").replace(",", ".")) || 0);
      });
    },
    togRot(index: number) {
      changeQuote((q) => {
        const l = q.lines[index];
        if (l) l.rot = !l.rot;
      });
    },
    delL(index: number) {
      changeQuote((q) => {
        q.lines.splice(index, 1);
      });
    },
    addL(opt = false) {
      changeQuote((q) => {
        q.lines.push({
          t: opt ? "Nytt tillval" : "Ny rad",
          typ: "arbete",
          q: 1,
          u: "h",
          p: data?.company?.hourly_rate_ex_vat ?? 0,
          rot: true,
          ...(opt ? { opt: true } : {}),
        });
      });
    },
    setOwners(owners: number) {
      changeQuote((q) => {
        q.owners = owners;
      });
    },
    setPriceForm(prisform: string) {
      changeQuote((q) => {
        q.prisform = prisform;
      });
    },
    openCustomer(_id: string, _preview?: boolean) {
      toast("Kundens godkännande ansluts i ett senare steg.");
    },
    closeCustomer() {},
    markWon(id: string) {
      const t = state.threads.find((t) => t.id === id);
      if (!t) return;
      const won = t.status !== "vunnen";
      if (won && t.status === "analys") {
        toast("Vänta tills AI:n är klar.");
        return;
      }
      // The server decides the resulting status; the reload shows it only after a confirmed write.
      void persist({ kind: "won", id, won }, true, true)
        .then(() => {
          toast(won ? "Jobbet markerat som vunnet." : "Jobbet är återställt.");
        })
        .catch((error) => {
          toast(serverMessage(error));
        });
    },
    // Moves a customer message and everything after it to a new case for the same customer.
    splitThread(id: string, messageId: string) {
      const t = state.threads.find((t) => t.id === id);
      if (!t) return;
      if (t.status === "analys") {
        toast("Vänta tills AI:n är klar.");
        return;
      }
      void persist({ kind: "split", id, message: messageId }, true, true)
        .then((result) => {
          const next =
            result && typeof result === "object" && "id" in result && typeof result.id === "string"
              ? result.id
              : "";
          if (next) actions.select(next);
          toast("Meddelandet är flyttat till ett nytt ärende.");
        })
        .catch((error) => {
          toast(serverMessage(error));
        });
    },
    // Joins two customer records; each conversation keeps its own channel.
    mergeCustomers(keep: string, drop: string) {
      void persist({ kind: "merge", keep, drop }, true, true)
        .then(() => {
          toast("Kunderna är sammanslagna.");
        })
        .catch((error) => {
          toast(serverMessage(error));
        });
    },
    // Approves a quarantined email sender suggestion (form mail / unverified).
    approveEmailSender(
      id: string,
      input: { name?: string; email?: string; phone?: string; useCustomerId?: string },
    ) {
      return persist({ kind: "approve-email-sender", id, ...input }, true, true)
        .then(() => {
          toast("Avsändaren är godkänd.");
        })
        .catch((error) => {
          toast(serverMessage(error));
        });
    },
    // Merges a new email thread into the suggested existing open thread.
    mergeEmailThread(sourceId: string, targetId: string) {
      return persist({ kind: "merge-email-thread", sourceId, targetId }, true, true)
        .then((out) => {
          actions.select(targetId);
          if (!(out && typeof out === "object" && (out as { redraft?: unknown }).redraft === true)) {
            toast("Trådarna är sammanslagna.");
            return;
          }
          // The kept draft may answer only part of the merged conversation (src/lib/merge-redraft.ts).
          const kept = state.threads.find((t) => t.id === targetId);
          const decision = kept ? mergeRedraft(kept.msgs, state.drafts[targetId], Boolean(kept.q)) : "none";
          if (decision === "redraft") {
            toast(MERGE_REDRAFT_TOAST);
            retryAi(targetId);
          } else toast(decision === "keep-edited" ? MERGE_KEPT_EDITED_TOAST : "Trådarna är sammanslagna.");
        })
        .catch((error) => {
          toast(serverMessage(error));
        });
    },
    toggleAddOn(id: string) {
      markQuoteDirty(id);
      update((s) => {
        const q = s.threads.find((t) => t.id === id)?.q;
        if (q) q.addOn = !q.addOn;
      });
    },
    approveCustomer() {},
    submitCustomer() {},
    sendBrief(_id: string) {
      toast("Överlämning är inte ansluten ännu.");
    },
    send(id: string, _options?: { silent?: boolean }) {
      const d = state.drafts[id];
      if (!d?.text.trim()) {
        toast("Skriv ett svar först.");
        return;
      }
      if (d.busy) return;
      patchDraft(id, (draft) => ({ ...draft, busy: true, sending: true }));
      void (async () => {
        try {
          flushDraft(id);
          await queue;
          if (!delivery) throw new Error("Ingen anslutning.");
          const result = await delivery(id);
          savedDrafts.delete(id);
          await reload?.();
          if (result.sent) {
            toast(
              result.notice
                ? result.notice
                : d.ch === "wa"
                ? "Svar skickat via WhatsApp."
                : state.threads.find((t) => t.id === id)?.emailSent
                  ? "Svar skickat via e-post."
                  : "Svaret är sparat som skickat.",
            );
            if (state.m.scr === "thread" && state.m.id === id) actions.mobileGo("done", id);
          } else {
            const error = result.error ?? "WhatsApp-svaret kunde inte skickas. Försök igen.";
            update((s) => {
              const t = s.threads.find((t) => t.id === id);
              if (t) t.deliveryError = error;
            });
            toast(error);
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : "Svaret kunde inte skickas.";
          if (d.ch === "wa")
            update((s) => {
              const t = s.threads.find((t) => t.id === id);
              if (t) t.deliveryError = message;
            });
          toast(message);
        } finally {
          patchDraft(id, (draft) => ({ ...draft, busy: false, sending: false }));
        }
      })();
    },
    simNew() {
      toast("Använd Ny förfrågan.");
    },
    openMobile(path?: string) {
      update((s) => {
        if (
          path === "/" ||
          path === "/offerter" ||
          path === "/kanaler" ||
          path === "/installningar"
        )
          s.desktopPath = path as DesktopPath;
        s.view = "mob";
        s.m = { scr: "lock", id: null, editing: false };
      });
    },
    mobileGo(scr: EstimState["m"]["scr"], id?: string) {
      update((s) => {
        s.m = { scr, id: id || s.m.id, editing: false };
      });
    },
    mobileEdit() {
      update((s) => {
        s.m.editing = !s.m.editing;
      });
    },
    mobileApprove(id: string) {
      actions.send(id);
    },
    mobilePrice(id: string) {
      actions.select(id);
      actions.openDrawer(id);
    },
  };
  return {
    getSnapshot: () => state,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    actions,
    connectAi(next: RealAi) {
      ai = next;
    },
    connectDelivery(next: (id: string) => Promise<{ sent: boolean; error: string | null; notice?: string }>) {
      delivery = next;
    },
    connectDraftHold(next: (id: string, channel: "email" | "whatsapp") => Promise<unknown>) {
      holdText = next;
    },
    // "Försök igen": rerun only the missing steps (a saved quote means interpretation already ran).
    retryAi,
    resolvePriceGap,
    // IP-H (IR 9): a box's typed values for this visit, keyed by thread and box; never saved anywhere.
    boxValues: {
      get: <T,>(key: string): T | undefined => boxValues.get(key) as T | undefined,
      set: (key: string, value: unknown) => {
        boxValues.set(key, value);
      },
      delete: (key: string) => {
        boxValues.delete(key);
      },
    },
    // QUESTION_CONTROL: "Fråga kunden igen" ('ask') or "Skicka offerten ändå" ('price') from the box "Frågor till
    // kunden"; one reply through the same path as a rewrite, with the person's choice. Nothing is sent.
    questionReply(id: string, mode: "ask" | "price") {
      const d = state.drafts[id];
      return d ? aiReply(id, d.v, mode) : Promise.resolve();
    },
    resolvePriceChoice,
    chooseHold,
    caseAction,
    // New request flow: analys -> interpret -> code-built quote -> reply draft -> svar. Never sends.
    runRequest: actions_runRequest,
    connect(write: (input: RealMutation) => Promise<unknown>, read: () => Promise<void>) {
      mutate = write;
      reload = read;
    },
    hydrate(next: WorkspaceData) {
      data = next;
      const previous = state;
      const prevById = new Map(previous.threads.map((p) => [p.id, p]));
      state = workspaceState(next, state);
      // Preserve in-progress local draft edits and busy/sending flags while polling runs.
      const now = Date.now();
      for (const id of dirtyDrafts) {
        if (previous.drafts[id]) state.drafts[id] = previous.drafts[id]!;
      }
      for (const [id, held] of savedDrafts) {
        if (dirtyDrafts.has(id)) continue;
        const server = state.drafts[id];
        if (!server || draftMatches(server, held.draft) || now > held.until) {
          savedDrafts.delete(id);
          continue;
        }
        state.drafts[id] = {
          ...server,
          text: held.draft.text,
          v: held.draft.v,
          ch: held.draft.ch,
          att: held.draft.att.slice(),
          edited: held.draft.edited,
        };
      }
      for (const [id, prevDraft] of Object.entries(previous.drafts)) {
        if ((prevDraft.busy || prevDraft.sending) && state.drafts[id]) {
          state.drafts[id] = {
            ...state.drafts[id]!,
            ...(pendingAttFlush.has(id) ? { att: prevDraft.att.slice() } : {}),
            ...(prevDraft.busy ? { busy: true } : {}),
            ...(prevDraft.sending ? { sending: true } : {}),
          };
        }
      }
      let failed = false;
      for (const t of state.threads) {
        const held = optimistic.get(t.id);
        if (held) {
          const agrees =
            (held.read === undefined || held.read === t.read) &&
            (held.autopilot === undefined || held.autopilot === t.autopilot);
          if ((agrees && held.until !== undefined) || (held.until !== undefined && now > held.until))
            optimistic.delete(t.id);
          else {
            if (held.read !== undefined) t.read = held.read;
            if (held.autopilot !== undefined) t.autopilot = held.autopilot;
          }
        }
        const prev = prevById.get(t.id);
        if (dirtyQuotes.has(t.id)) t.q = prev?.q ?? t.q;
        // IP-H (IR 9): a box operation keeps the status the thread had when it started.
        if (ops.has(t.id) && prev && prev.status !== "analys" && t.status === "analys") t.status = prev.status;
        if (
          prev?.status === "analys" &&
          t.status === "svar" &&
          !state.drafts[t.id]?.text &&
          state.drafts[t.id]?.warn?.includes("AI kunde inte svara just nu")
        )
          failed = true;
      }
      notify();
      if (failed) toast("AI kunde inte svara just nu");
    },
    clear() {
      epoch++;
      clearTimeout(toastTimer);
      for (const timer of draftTimers.values()) clearTimeout(timer);
      draftTimers.clear();
      draftRevisions.clear();
      dirtyDrafts.clear();
      savedDrafts.clear();
      activeAi.clear();
      ops.clear();
      boxValues.clear();
      pendingAttFlush.clear();
      dirtyQuotes.clear();
      quoteBases.clear();
      optimistic.clear();
      data = null;
      mutate = undefined;
      reload = undefined;
      queue = Promise.resolve();
      writeError = false;
      state = emptyRealState();
      notify();
    },
    async flush() {
      flushAllDrafts();
      await queue;
      if (writeError) throw new Error("Kunde inte spara.");
    },
    /** The drawer's "Spara". Null when saved (or nothing to save); a refusal only with PORTAL_CHOICE_VERSION. */
    async saveQuote(): Promise<QuoteSaveRefusal | null> {
      const id = state.drawer;
      if (!id) return null;
      return saveQuoteFor(id, true);
    },
    /**
     * PORTAL_CHOICE_VERSION, after a refusal the person has read: read the workspace again, then save the same edits on
     * top of the version and decisions it now shows. Their edits stay until saved or the drawer is closed.
     */
    async retryQuoteSave(): Promise<QuoteSaveRefusal | null> {
      const id = state.drawer;
      if (!id || !dirtyQuotes.has(id)) return null;
      await reload?.();
      if (!dirtyQuotes.has(id)) return null;
      quoteBases.set(id, currentBase(id));
      return saveQuoteFor(id, true);
    },
    applyPortalChoice,
    /** The box's retry after a refusal: read the workspace again, then take the choice in if the box still applies. */
    async retryPortalChoice(id: string): Promise<QuoteSaveRefusal | null> {
      await reload?.();
      return applyPortalChoice(id);
    },
    async createQuote(id: string) {
      await queue;
      markQuoteDirty(id);
      const nr = String(Math.max(1000, ...(data?.quotes.map((q) => Number(q.nr)) ?? [])) + 1);
      update((s) => {
        const t = s.threads.find((t) => t.id === id);
        if (t) t.q = { nr, owners: 1, addOn: false, prisform: "ungefar", lines: [] };
      });
      actions.openDrawer(id);
    },
    addMoment(id: string) {
      const moment = data?.moments.find((m) => m.id === id);
      if (!moment) return;
      changeQuote((q) => {
        q.lines.push({
          t: moment.name,
          typ: "arbete",
          q: moment.hours_per_unit,
          u: "h",
          p: data?.company?.hourly_rate_ex_vat ?? 0,
          rot: moment.rot_eligible,
        });
        if (moment.material_per_unit_ex_vat)
          q.lines.push({
            t: moment.name + " · material",
            typ: "material",
            q: 1,
            u: moment.unit,
            p: moment.material_per_unit_ex_vat,
            rot: false,
          });
      });
    },
  };
}
