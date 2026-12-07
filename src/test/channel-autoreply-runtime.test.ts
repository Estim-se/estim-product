import { describe, expect, it, vi } from 'vitest';
import { createChannelAutoReplyRunnerPort, enqueueCompletedChannelAutoReply, runChannelAutoReplyBatch, type ChannelAutoReplyRuntime } from '@/lib/channel-autoreply-runtime';
import { runChannelAutoReply } from '@/lib/channel-autoreply-runner';
import { channelAutoReplyWorkerAuthorized } from '@/lib/channel-autoreply-auth';

const id = '10000000-0000-4000-8000-000000000001';
const companyId = '20000000-0000-4000-8000-000000000001';
const threadId = '30000000-0000-4000-8000-000000000001';
const triggerMessageId = '40000000-0000-4000-8000-000000000001';
const lease = '50000000-0000-4000-8000-000000000001';
const messageId = '60000000-0000-4000-8000-000000000001';
const reservation = '70000000-0000-4000-8000-000000000001';
const job = { id, companyId, threadId, triggerMessageId };
function setup() {
  const snapshot = { job, channel: 'whatsapp', setting: { channel: 'whatsapp', mode: 'deadline', leadMinutes: 120, waitMinutes: null },
    threadOverride: null, latestCustomerMessageId: triggerMessageId, lastCustomerAt: '2026-12-03T08:00:00Z',
    repliedSinceCustomer: false, draftSafe: true, senderEvidence: null };
  const responses: Record<string, unknown> = {
    estim_channel_autoreply_capabilities: { version: 1, atomicSend: true, senderVerification: true, threadPermissions: true, documentReservations: true },
    estim_channel_autoreply_due: [job], estim_channel_autoreply_claim: { job, lease },
    estim_channel_autoreply_snapshot: snapshot,
    estim_channel_autoreply_prepare_send: { action: 'reserved', messageId, companyId, threadId, triggerMessageId, channel: 'whatsapp', reservation },
    estim_channel_autoreply_begin_dispatch: true,
  };
  const call = vi.fn(async (name: string, _args: Record<string, unknown>) => responses[name] ?? null);
  const runtime = { enabled: vi.fn(() => true), now: () => new Date('2026-12-04T06:00:00Z'),
    rpc: { call }, deliver: vi.fn<ChannelAutoReplyRuntime['deliver']>(async () => ({ sent: true, providerId: 'provider-confirmation' })) } satisfies ChannelAutoReplyRuntime;
  return { runtime, call, responses, snapshot };
}
describe('durable autosend adapter', () => {
  it('does not enqueue while disabled', async () => {
    const f = setup(); f.runtime.enabled.mockReturnValue(false);
    expect(await enqueueCompletedChannelAutoReply(f.runtime, id)).toEqual({ action: 'disabled' });
    expect(f.call).not.toHaveBeenCalled();
  });
  it('enqueues completed jobs at the calculated deadline only through the atomic database operation', async () => {
    const f = setup(); f.runtime.now = () => new Date('2026-12-03T09:00:00Z');
    f.responses['estim_channel_autoreply_source'] = f.snapshot;
    f.responses['estim_channel_autoreply_enqueue'] = true;
    expect(await enqueueCompletedChannelAutoReply(f.runtime, id)).toEqual({ action: 'enqueue', dueAt: '2026-12-04T06:00:00.000Z', expiresAt: '2026-12-04T08:00:00.000Z' });
    expect(f.call).toHaveBeenCalledWith('estim_channel_autoreply_enqueue', { p_ai_job_id: id, p_trigger_message_id: triggerMessageId, p_due_at: '2026-12-04T06:00:00.000Z', p_expires_at: '2026-12-04T08:00:00.000Z' });
    expect(f.runtime.deliver).not.toHaveBeenCalled();
  });
  it('does not queue unsafe drafts and leaves them for the manual flow unchanged', async () => {
    const f = setup(); f.snapshot.draftSafe = false; f.responses['estim_channel_autoreply_source'] = f.snapshot;
    expect(await enqueueCompletedChannelAutoReply(f.runtime, id)).toEqual({ action: 'draft', reason: 'approval-required' });
    expect(f.call).not.toHaveBeenCalledWith('estim_channel_autoreply_require_approval', expect.anything());
    expect(f.call).not.toHaveBeenCalledWith('estim_channel_autoreply_enqueue', expect.anything());
    expect(f.runtime.deliver).not.toHaveBeenCalled();
  });
  it('mode off leaves the draft untouched so the existing manual send still accepts it', async () => {
    const f = setup(); f.snapshot.setting.mode = 'off'; f.responses['estim_channel_autoreply_source'] = f.snapshot;
    expect(await enqueueCompletedChannelAutoReply(f.runtime, id)).toEqual({ action: 'draft', reason: 'off' });
    expect(f.call.mock.calls.map(c => c[0])).toEqual(['estim_channel_autoreply_capabilities', 'estim_channel_autoreply_source']);
  });
  it('does not access the database with the flag off', async () => {
    const f = setup(); f.runtime.enabled.mockReturnValue(false);
    expect(await runChannelAutoReplyBatch(f.runtime)).toEqual({ enabled: false, ready: false, processed: 0, failed: 0 });
    expect(f.call).not.toHaveBeenCalled(); expect(f.runtime.deliver).not.toHaveBeenCalled();
  });
  it('does not claim work when the settings-only database lacks runtime capabilities', async () => {
    const f = setup(); f.responses['estim_channel_autoreply_capabilities'] = null;
    expect((await runChannelAutoReplyBatch(f.runtime)).ready).toBe(false);
    expect(f.call).toHaveBeenCalledTimes(1); expect(f.runtime.deliver).not.toHaveBeenCalled();
  });
  it('maps human approval to cancelled queue state and keeps the draft', async () => {
    const f = setup(); f.snapshot.draftSafe = false;
    await runChannelAutoReply(job, createChannelAutoReplyRunnerPort(f.runtime));
    expect(f.call).toHaveBeenCalledWith('estim_channel_autoreply_finish', { p_job_id: id, p_lease: lease, p_status: 'cancelled', p_reason: 'approval:approval-required' });
    expect(f.runtime.deliver).not.toHaveBeenCalled();
  });
  it('rejects a claim bound to a different company', async () => {
    const f = setup(); f.responses['estim_channel_autoreply_claim'] = { job: { ...job, companyId: threadId }, lease };
    await expect(runChannelAutoReply(job, createChannelAutoReplyRunnerPort(f.runtime))).rejects.toThrow('job-binding-mismatch');
    expect(f.runtime.deliver).not.toHaveBeenCalled();
  });
  it('a lost final reservation prevents delivery', async () => {
    const f = setup(); f.responses['estim_channel_autoreply_begin_dispatch'] = false;
    await runChannelAutoReply(job, createChannelAutoReplyRunnerPort(f.runtime));
    expect(f.runtime.deliver).not.toHaveBeenCalled();
  });
  it('uses the claim token and current incoming message at the shared reservation', async () => {
    const f = setup(); await runChannelAutoReply(job, createChannelAutoReplyRunnerPort(f.runtime));
    expect(f.call).toHaveBeenCalledWith('estim_channel_autoreply_prepare_send', { p_job_id: id, p_lease: lease, p_trigger_message_id: triggerMessageId });
    expect(f.runtime.deliver).toHaveBeenCalledTimes(1);
    expect(f.call).toHaveBeenCalledWith('estim_channel_autoreply_record_delivery', { p_job_id: id, p_lease: lease, p_reservation: reservation, p_delivered: true, p_provider_id: 'provider-confirmation', p_error: null });
  });
  it('records an ambiguous provider failure without a second delivery call', async () => {
    const f = setup(); f.runtime.deliver.mockRejectedValue(new Error('private provider content'));
    await runChannelAutoReply(job, createChannelAutoReplyRunnerPort(f.runtime));
    expect(f.runtime.deliver).toHaveBeenCalledTimes(1);
    expect(f.call).toHaveBeenCalledWith('estim_channel_autoreply_record_delivery', { p_job_id: id, p_lease: lease, p_reservation: reservation, p_delivered: false, p_provider_id: null, p_error: 'delivery-unknown' });
  });
  it('does not interpret a skipped delivery without provider confirmation as sent', async () => {
    const f = setup(); f.runtime.deliver.mockResolvedValue({ sent: true, providerId: null });
    await runChannelAutoReply(job, createChannelAutoReplyRunnerPort(f.runtime));
    expect(f.call).toHaveBeenCalledWith('estim_channel_autoreply_finish', { p_job_id: id, p_lease: lease, p_status: 'failed', p_reason: 'worker-failed' });
  });
});

describe('dedicated worker authentication', () => {
  const secret = 'synthetic-worker-credential-32-characters';
  it('refuses missing server configuration', () => expect(channelAutoReplyWorkerAuthorized(undefined, secret)).toBe(false));
  it('refuses a wrong credential', () => expect(channelAutoReplyWorkerAuthorized(secret, `${secret}x`)).toBe(false));
  it('accepts the exact dedicated credential', () => expect(channelAutoReplyWorkerAuthorized(secret, secret)).toBe(true));
});