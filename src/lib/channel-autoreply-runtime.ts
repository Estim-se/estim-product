import { z } from 'zod';
import { runChannelAutoReply, type AutoReplyJob, type AutoReplyRunnerPort, type AutoReplySnapshot } from './channel-autoreply-runner';
import { verifiedEmailForMessage } from './channel-autoreply-schedule';
import { planChannelAutoReply } from './channel-autoreply-schedule';

const uuid = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });
const jobSchema = z.object({ id: uuid, companyId: uuid, threadId: uuid, triggerMessageId: uuid });
const snapshotSchema = z.object({
  job: jobSchema,
  channel: z.enum(['whatsapp', 'email']),
  setting: z.object({ channel: z.enum(['whatsapp', 'email']), mode: z.enum(['off', 'always', 'deadline']),
    leadMinutes: z.number().int().min(60).max(180).nullable(), waitMinutes: z.number().int().min(15).max(10080).nullable(),
    // Absent until docs/channels/channel-autoreply-timing.sql is applied; absent or null means no quiet hours.
    quietFrom: z.number().int().min(0).max(1439).nullable().optional(), quietTo: z.number().int().min(0).max(1439).nullable().optional() }),
  threadOverride: z.boolean().nullable(), latestCustomerMessageId: uuid,
  lastCustomerAt: timestamp, repliedSinceCustomer: z.boolean(), draftSafe: z.boolean(),
  senderEvidence: z.unknown().optional(),
});
const leaseSchema = z.object({ job: jobSchema, lease: uuid });
const reservationSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('cancelled') }),
  z.object({ action: z.literal('draft') }),
  z.object({ action: z.literal('reserved'), messageId: uuid, companyId: uuid, threadId: uuid, triggerMessageId: uuid,
    channel: z.enum(['whatsapp', 'email']), reservation: uuid }),
]);

export interface ChannelAutoReplyRpc {
  /** Privileged caller only. Every operation must verify its DB role, bindings and claim token. */
  call(name: string, args: Record<string, unknown>): Promise<unknown>;
}
export type ReservedChannelAutoReply = Extract<z.infer<typeof reservationSchema>, { action: 'reserved' }>;
export interface ChannelAutoReplyRuntime {
  enabled(): boolean;
  /** Optional per-channel gate: a reserved job for a channel no longer listed is aborted and its draft kept. */
  channelEnabled?(channel: 'whatsapp' | 'email'): boolean;
  now(): Date;
  rpc: ChannelAutoReplyRpc;
  deliver(reserved: ReservedChannelAutoReply): Promise<{ sent: boolean; providerId: string | null }>;
}

function sameJob(a: AutoReplyJob, b: AutoReplyJob): boolean {
  return a.id === b.id && a.companyId === b.companyId && a.threadId === b.threadId && a.triggerMessageId === b.triggerMessageId;
}

/** Capability check happens before any claim. The currently applied settings-only schema is NOT sufficient. */
export async function channelAutoReplyRuntimeReady(rpc: ChannelAutoReplyRpc): Promise<boolean> {
  try {
    const result = await rpc.call('estim_channel_autoreply_capabilities', {});
    const ready = z.object({ version: z.literal(1), atomicSend: z.literal(true), senderVerification: z.literal(true),
      threadPermissions: z.literal(true), documentReservations: z.literal(true) }).safeParse(result);
    return ready.success;
  } catch { return false; }
}

/** Entry point after the existing AI job completes. DB source binding and atomic enqueue prevent forged/stale jobs. */
export async function enqueueCompletedChannelAutoReply(runtime: Pick<ChannelAutoReplyRuntime, 'enabled' | 'now' | 'rpc'>, aiJobId: string) {
  uuid.parse(aiJobId);
  if (!runtime.enabled()) return { action: 'disabled' as const };
  if (!await channelAutoReplyRuntimeReady(runtime.rpc)) return { action: 'unavailable' as const };
  const source = await runtime.rpc.call('estim_channel_autoreply_source', { p_ai_job_id: aiJobId });
  if (source === null) return { action: 'cancel' as const, reason: 'superseded' };
  const row = snapshotSchema.parse(source);
  if (row.job.id !== aiJobId || row.latestCustomerMessageId !== row.job.triggerMessageId) return { action: 'cancel' as const, reason: 'superseded' };
  const plan = planChannelAutoReply({ channel: row.channel, setting: row.setting, threadOverride: row.threadOverride,
    lastCustomerAt: new Date(row.lastCustomerAt), repliedSinceCustomer: row.repliedSinceCustomer,
    senderVerified: row.channel === 'whatsapp' || verifiedEmailForMessage(row.senderEvidence, row.job.triggerMessageId), now: runtime.now() });
  if (!runtime.enabled()) return { action: 'disabled' as const };
  if (plan.action === 'cancel') return plan;
  // A job that will not be sent automatically leaves the draft exactly as today's manual flow has it: an approval
  // warning would make the existing manual send refuse the unedited draft (estim_prepare_send).
  if (plan.action === 'draft') return plan;
  if (!row.draftSafe) return { action: 'draft' as const, reason: 'approval-required' };
  const result = await runtime.rpc.call('estim_channel_autoreply_enqueue', { p_ai_job_id: aiJobId,
    p_trigger_message_id: row.job.triggerMessageId, p_due_at: plan.dueAt, p_expires_at: plan.expiresAt });
  if (result !== true) return { action: 'cancel' as const, reason: 'superseded' };
  return plan;
}

/** All durable state transitions are claim-token checked in the database, never read-then-write sends. */
export function createChannelAutoReplyRunnerPort(runtime: ChannelAutoReplyRuntime): AutoReplyRunnerPort {
  const leases = new Map<string, string>();
  function leaseFor(job: AutoReplyJob): string {
    const lease = leases.get(job.id);
    if (!lease) throw new Error('claim-required');
    return lease;
  }
  const rpc = runtime.rpc;
  return {
    enabled: async () => runtime.enabled(),
    claim: async job => {
      if (!runtime.enabled()) return false;
      const result = await rpc.call('estim_channel_autoreply_claim', { p_job_id: job.id });
      if (result === null) return false;
      const claimed = leaseSchema.parse(result);
      if (!sameJob(claimed.job, job)) throw new Error('job-binding-mismatch');
      leases.set(job.id, claimed.lease);
      return true;
    },
    read: async (job): Promise<AutoReplySnapshot> => {
      const row = snapshotSchema.parse(await rpc.call('estim_channel_autoreply_snapshot', {
        p_job_id: job.id, p_lease: leaseFor(job),
      }));
      if (!sameJob(row.job, job) || row.setting.channel !== row.channel) throw new Error('job-binding-mismatch');
      return {
        latestCustomerMessageId: row.latestCustomerMessageId, draftSafe: row.draftSafe,
        input: {
          channel: row.channel, setting: row.setting, threadOverride: row.threadOverride,
          lastCustomerAt: new Date(row.lastCustomerAt), repliedSinceCustomer: row.repliedSinceCustomer,
          senderVerified: row.channel === 'whatsapp' || verifiedEmailForMessage(row.senderEvidence, job.triggerMessageId),
          now: runtime.now(),
        },
      };
    },
    hold: async (job, dueAt) => {
      await rpc.call('estim_channel_autoreply_hold', { p_job_id: job.id, p_lease: leaseFor(job), p_due_at: dueAt.toISOString() });
      leases.delete(job.id);
    },
    finish: async (job, status, reason) => {
      await rpc.call('estim_channel_autoreply_finish', { p_job_id: job.id, p_lease: leaseFor(job),
        // The applied queue has no "draft" status. Keep the draft and terminate the job as cancelled.
        p_status: status === 'draft' ? 'cancelled' : status,
        // Mode off is not an approval request: it must not mark the draft for review.
        p_reason: status === 'draft' ? (reason === 'off' ? 'off' : `approval:${reason ?? 'required'}`) : reason ?? null });
      leases.delete(job.id);
    },
    deliverIfCurrent: async job => {
      if (!runtime.enabled()) return 'cancelled';
      const result = reservationSchema.parse(await rpc.call('estim_channel_autoreply_prepare_send', {
        p_job_id: job.id, p_lease: leaseFor(job), p_trigger_message_id: job.triggerMessageId,
      }));
      if (result.action !== 'reserved') return result.action;
      if (result.companyId !== job.companyId || result.threadId !== job.threadId || result.triggerMessageId !== job.triggerMessageId) {
        throw new Error('send-binding-mismatch');
      }
      // Revocation is still allowed after reservation; the DB abort keeps the draft and prevents dispatch.
      if (!runtime.enabled() || (runtime.channelEnabled && !runtime.channelEnabled(result.channel))) {
        await rpc.call('estim_channel_autoreply_abort_send', { p_job_id: job.id, p_lease: leaseFor(job), p_reservation: result.reservation });
        return 'cancelled';
      }
      // This atomically marks dispatch attempted. An expired claim or a manual send that won the reservation cancels it.
      const dispatch = await rpc.call('estim_channel_autoreply_begin_dispatch', {
        p_job_id: job.id, p_lease: leaseFor(job), p_reservation: result.reservation,
      });
      if (dispatch !== true) return 'cancelled';
      let delivered: { sent: boolean; providerId: string | null };
      try { delivered = await runtime.deliver(result); }
      catch {
        // An attempted network call is ambiguous. Finalize once and never automatically resend it.
        await rpc.call('estim_channel_autoreply_record_delivery', { p_job_id: job.id, p_lease: leaseFor(job),
          p_reservation: result.reservation, p_delivered: false, p_provider_id: null, p_error: 'delivery-unknown' });
        throw new Error('delivery-unknown');
      }
      const sent = delivered.sent === true && typeof delivered.providerId === 'string' && delivered.providerId.length > 0;
      await rpc.call('estim_channel_autoreply_record_delivery', { p_job_id: job.id, p_lease: leaseFor(job),
        p_reservation: result.reservation, p_delivered: sent, p_provider_id: sent ? delivered.providerId : null,
        p_error: sent ? null : 'delivery-unconfirmed' });
      if (!sent) throw new Error('delivery-unconfirmed');
      return 'sent';
    },
  };
}

/** Bounded synchronous batch: no detached Worker timers, and no database writes before readiness succeeds. */
export async function runChannelAutoReplyBatch(runtime: ChannelAutoReplyRuntime, limit = 3) {
  if (!runtime.enabled()) return { enabled: false, ready: false, processed: 0, failed: 0 };
  if (!await channelAutoReplyRuntimeReady(runtime.rpc)) return { enabled: true, ready: false, processed: 0, failed: 0 };
  const count = Math.min(5, Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : 3));
  const rows = await runtime.rpc.call('estim_channel_autoreply_due', { p_limit: count });
  if (!Array.isArray(rows) || rows.length > count) throw new Error('invalid-job-batch');
  const jobs = rows.map(row => jobSchema.parse(row));
  const port = createChannelAutoReplyRunnerPort(runtime);
  let processed = 0, failed = 0;
  for (const job of jobs) {
    if (!runtime.enabled()) break;
    try { await runChannelAutoReply(job, port); processed++; }
    catch { failed++; }
  }
  return { enabled: runtime.enabled(), ready: true, processed, failed };
}