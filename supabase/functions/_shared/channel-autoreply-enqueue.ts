// Edge Function enqueue hook for the channels listed in CHANNEL_AUTOREPLY (see channel-autoreply-flag.ts).
// Zero external dependencies so Deno Edge Functions import it directly.
// Matches src/lib/channel-autoreply.ts + src/lib/channel-autoreply-schedule.ts + src/lib/channel-autoreply-runtime.ts.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.119.0";
import {
  autoReplyChannelOfThread,
  channelAutoReplyWorkerLive,
  parseChannelAutoReplyFlag,
  type ChannelAutoReplyFlagChannel,
} from "./channel-autoreply-flag.ts";

declare const Deno: { env: { get(name: string): string | undefined } };

const WHATSAPP_WINDOW_MINUTES = 24 * 60;
const DEFAULT_LEAD_MINUTES = 120;
const DEFAULT_WAIT_MINUTES = 60;
const LEAD_MIN = 60, LEAD_MAX = 180;
const WAIT_MIN = 15, WAIT_MAX = 7 * 24 * 60;

/** True when the flag lists at least one channel; the listed channel and worker liveness decide per job. */
export function isChannelAutoReplyEnabled(): boolean {
  return parseChannelAutoReplyFlag(Deno.env.get("CHANNEL_AUTOREPLY")).length > 0;
}

export function isChannelAutoReplyChannelEnabled(channel: ChannelAutoReplyFlagChannel): boolean {
  return parseChannelAutoReplyFlag(Deno.env.get("CHANNEL_AUTOREPLY")).includes(channel);
}

/**
 * Decides whether a completed AI job goes to the new module instead of the existing automatic send: only when the
 * flag lists the thread's channel AND the scheduled worker has run recently. Every failure keeps the existing path.
 */
export async function channelAutoReplyHandlesThread(db: SupabaseClient, threadId: string, companyId: string): Promise<boolean> {
  if (!isChannelAutoReplyEnabled()) return false;
  try {
    const thread = await db.from("threads").select("channel").eq("id", threadId).eq("company_id", companyId).maybeSingle();
    const channel = thread.error ? null : autoReplyChannelOfThread((thread.data as { channel?: unknown } | null)?.channel);
    if (!channel || !isChannelAutoReplyChannelEnabled(channel)) return false;
    return await channelAutoReplyWorkerLive((name, args) => db.rpc(name, args));
  } catch {
    return false;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Math.round(v)));
}

function addMin(d: Date, m: number): Date {
  return new Date(d.getTime() + m * 60_000);
}

function verifiedEmailForMessage(evidence: unknown, messageId: string): boolean {
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) return false;
  const row = evidence as Record<string, unknown>;
  return row["message_id"] === messageId &&
    row["status"] === "verified" &&
    row["checked"] === true &&
    typeof row["checked_at"] === "string" &&
    Number.isFinite(Date.parse(row["checked_at"]));
}

interface SourceSnapshot {
  job: { id: string; companyId: string; threadId: string; triggerMessageId: string };
  channel: "whatsapp" | "email";
  setting: {
    channel: "whatsapp" | "email";
    mode: "off" | "always" | "deadline";
    leadMinutes: number | null;
    waitMinutes: number | null;
  };
  threadOverride: boolean | null;
  latestCustomerMessageId: string;
  lastCustomerAt: string;
  repliedSinceCustomer: boolean;
  draftSafe: boolean;
  senderEvidence?: unknown;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function capabilitiesReady(data: unknown): boolean {
  if (!isObject(data)) return false;
  return data["version"] === 1 &&
    data["atomicSend"] === true &&
    data["senderVerification"] === true &&
    data["threadPermissions"] === true &&
    data["documentReservations"] === true;
}

function parseSnapshot(raw: unknown): SourceSnapshot | null {
  if (!isObject(raw) || !isObject(raw["job"]) || !isObject(raw["setting"])) return null;
  const job = raw["job"], setting = raw["setting"];
  if (typeof job["id"] !== "string" || typeof job["companyId"] !== "string" ||
      typeof job["threadId"] !== "string" || typeof job["triggerMessageId"] !== "string") return null;
  if (raw["channel"] !== "whatsapp" && raw["channel"] !== "email") return null;
  if (setting["channel"] !== raw["channel"]) return null;
  if (setting["mode"] !== "off" && setting["mode"] !== "always" && setting["mode"] !== "deadline") return null;
  if (typeof raw["latestCustomerMessageId"] !== "string" || typeof raw["lastCustomerAt"] !== "string") return null;
  if (typeof raw["repliedSinceCustomer"] !== "boolean" || typeof raw["draftSafe"] !== "boolean") return null;
  const override = raw["threadOverride"];
  if (override !== null && override !== undefined && typeof override !== "boolean") return null;
  return {
    job: { id: job["id"], companyId: job["companyId"], threadId: job["threadId"], triggerMessageId: job["triggerMessageId"] },
    channel: raw["channel"],
    setting: {
      channel: raw["channel"],
      mode: setting["mode"],
      leadMinutes: typeof setting["leadMinutes"] === "number" ? setting["leadMinutes"] : null,
      waitMinutes: typeof setting["waitMinutes"] === "number" ? setting["waitMinutes"] : null,
    },
    threadOverride: override ?? null,
    latestCustomerMessageId: raw["latestCustomerMessageId"],
    lastCustomerAt: raw["lastCustomerAt"],
    repliedSinceCustomer: raw["repliedSinceCustomer"],
    draftSafe: raw["draftSafe"],
    senderEvidence: raw["senderEvidence"],
  };
}

export type EnqueueOutcome =
  | { action: "disabled" }
  | { action: "unavailable" }
  | { action: "cancel"; reason: string }
  | { action: "draft"; reason: string }
  | { action: "enqueue"; dueAt: string; expiresAt: string | null };

/** Enqueues a completed AI job into channel_autoreply_jobs using the same rules as the worker. */
export async function enqueueCompletedChannelAutoReplyEdge(
  db: SupabaseClient,
  aiJobId: string,
  now: Date = new Date(),
): Promise<EnqueueOutcome> {
  if (!isChannelAutoReplyEnabled()) return { action: "disabled" };
  const cap = await db.rpc("estim_channel_autoreply_capabilities", {});
  if (cap.error || !capabilitiesReady(cap.data)) return { action: "unavailable" };

  const src = await db.rpc("estim_channel_autoreply_source", { p_ai_job_id: aiJobId });
  if (src.error) throw new Error("autoreply-source-failed");
  if (src.data === null || src.data === undefined) return { action: "cancel", reason: "superseded" };

  const row = parseSnapshot(src.data);
  if (!row || row.job.id !== aiJobId || row.latestCustomerMessageId !== row.job.triggerMessageId) {
    return { action: "cancel", reason: "superseded" };
  }
  if (!isChannelAutoReplyChannelEnabled(row.channel)) return { action: "disabled" };

  const lastCustomerAt = new Date(row.lastCustomerAt);
  if (!Number.isFinite(lastCustomerAt.getTime()) || !Number.isFinite(now.getTime()) || lastCustomerAt > now) {
    return { action: "cancel", reason: "invalid-context" };
  }
  if (row.repliedSinceCustomer) return { action: "cancel", reason: "replied" };

  const senderVerified = row.channel === "whatsapp" || verifiedEmailForMessage(row.senderEvidence, row.job.triggerMessageId);
  if (row.channel === "email" && !senderVerified) {
    await db.rpc("estim_channel_autoreply_require_approval", {
      p_ai_job_id: aiJobId, p_trigger_message_id: row.job.triggerMessageId, p_reason: "unverified-sender",
    });
    return { action: "draft", reason: "unverified-sender" };
  }

  const windowCloses = addMin(lastCustomerAt, WHATSAPP_WINDOW_MINUTES);
  if (row.channel === "whatsapp" && now >= windowCloses) return { action: "cancel", reason: "window-closed" };

  const mode = row.threadOverride === false
    ? "off"
    : row.threadOverride === true && row.setting.mode === "off"
    ? "always"
    : row.setting.mode;

  if (mode === "off" || !row.draftSafe) {
    const reason = mode === "off" ? "off" : "approval-required";
    await db.rpc("estim_channel_autoreply_require_approval", {
      p_ai_job_id: aiJobId, p_trigger_message_id: row.job.triggerMessageId, p_reason: reason,
    });
    return { action: "draft", reason };
  }

  let dueAt = now;
  if (mode === "deadline") {
    const target = row.channel === "whatsapp"
      ? addMin(windowCloses, -clamp(row.setting.leadMinutes ?? DEFAULT_LEAD_MINUTES, LEAD_MIN, LEAD_MAX))
      : addMin(lastCustomerAt, clamp(row.setting.waitMinutes ?? DEFAULT_WAIT_MINUTES, WAIT_MIN, WAIT_MAX));
    if (now < target) dueAt = target;
  }

  const dueIso = dueAt.toISOString();
  const expiresIso = row.channel === "whatsapp" ? windowCloses.toISOString() : null;
  const enq = await db.rpc("estim_channel_autoreply_enqueue", {
    p_ai_job_id: aiJobId,
    p_trigger_message_id: row.job.triggerMessageId,
    p_due_at: dueIso,
    p_expires_at: expiresIso,
  });
  if (enq.error || enq.data !== true) return { action: "cancel", reason: "superseded" };
  return { action: "enqueue", dueAt: dueIso, expiresAt: expiresIso };
}
