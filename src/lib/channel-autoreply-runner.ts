import { decideAutoSend, type AutoSendInput } from './channel-autoreply';

export interface AutoReplyJob {
  id: string;
  companyId: string;
  threadId: string;
  triggerMessageId: string;
}

export type AutoReplySnapshot = { input: AutoSendInput; latestCustomerMessageId: string; draftSafe: boolean };

/** Server-only implementations must reserve delivery atomically with manual sends.
 * No browser timers, provider calls, queue writes or automatic activation live here. */
export interface AutoReplyRunnerPort {
  enabled(): Promise<boolean>;
  claim(job: AutoReplyJob): Promise<boolean>;
  read(job: AutoReplyJob): Promise<AutoReplySnapshot>;
  hold(job: AutoReplyJob, dueAt: Date): Promise<void>;
  finish(job: AutoReplyJob, status: 'draft' | 'cancelled' | 'sent' | 'failed', reason?: string): Promise<void>;
  /** Must revalidate customer identity, manual replies, sender check and flags under the shared send reservation. */
  deliverIfCurrent(job: AutoReplyJob): Promise<'sent' | 'cancelled' | 'draft'>;
}

/** Durable worker orchestration, kept independent of the channel delivery/provider code. */
export async function runChannelAutoReply(job: AutoReplyJob, port: AutoReplyRunnerPort): Promise<void> {
  if (!await port.enabled() || !await port.claim(job)) return;
  try {
    if (!await port.enabled()) { await port.finish(job, 'cancelled', 'disabled'); return; }
    const snapshot = await port.read(job);
    if (snapshot.latestCustomerMessageId !== job.triggerMessageId) { await port.finish(job, 'cancelled', 'superseded'); return; }
    const decision = decideAutoSend(snapshot.input);
    if (decision.action === 'hold') { await port.hold(job, decision.dueAt); return; }
    if (decision.action === 'draft') { await port.finish(job, 'draft', decision.reason); return; }
    if (decision.action === 'cancel') { await port.finish(job, 'cancelled', decision.reason); return; }
    if (!snapshot.draftSafe) { await port.finish(job, 'draft', 'approval-required'); return; }
    if (!await port.enabled()) { await port.finish(job, 'cancelled', 'disabled'); return; }
    await port.finish(job, await port.deliverIfCurrent(job));
  } catch {
    // Never expose raw provider errors or retry an ambiguous delivery automatically.
    await port.finish(job, 'failed', 'worker-failed');
  }
}