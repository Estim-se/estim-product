import { describe, expect, it, vi } from 'vitest';
import { runChannelAutoReply, type AutoReplyRunnerPort, type AutoReplySnapshot } from '@/lib/channel-autoreply-runner';

const job = { id: 'job', companyId: 'company', threadId: 'thread', triggerMessageId: 'customer-message' };
const customerAt = new Date('2026-12-03T08:00:00Z');
function setup(overrides: Partial<AutoReplySnapshot> = {}) {
  const snapshot: AutoReplySnapshot = {
    input: { channel: 'whatsapp', setting: { channel: 'whatsapp', mode: 'deadline', leadMinutes: 120, waitMinutes: null }, threadOverride: null, lastCustomerAt: customerAt, repliedSinceCustomer: false, senderVerified: true, now: new Date('2026-12-04T06:00:00Z') },
    latestCustomerMessageId: job.triggerMessageId, draftSafe: true, ...overrides,
  };
  const port = {
    enabled: vi.fn(async () => true), claim: vi.fn(async () => true), read: vi.fn(async () => snapshot),
    hold: vi.fn(async () => {}), finish: vi.fn(async () => {}), deliverIfCurrent: vi.fn(async () => 'sent' as const),
  } satisfies AutoReplyRunnerPort;
  return { port, snapshot };
}
describe('deadline worker safety', () => {
  it('does not claim or send when the feature is disabled', async () => {
    const { port } = setup(); port.enabled.mockResolvedValue(false);
    await runChannelAutoReply(job, port);
    expect(port.claim).not.toHaveBeenCalled(); expect(port.deliverIfCurrent).not.toHaveBeenCalled();
  });
  it('does not send after losing the durable claim', async () => {
    const { port } = setup(); port.claim.mockResolvedValue(false);
    await runChannelAutoReply(job, port);
    expect(port.read).not.toHaveBeenCalled(); expect(port.deliverIfCurrent).not.toHaveBeenCalled();
  });
  it('cancels the old job when a newer customer message exists', async () => {
    const { port } = setup({ latestCustomerMessageId: 'new-message' });
    await runChannelAutoReply(job, port);
    expect(port.finish).toHaveBeenCalledWith(job, 'cancelled', 'superseded');
    expect(port.deliverIfCurrent).not.toHaveBeenCalled();
  });
  it('cancels after a manual reply', async () => {
    const { port, snapshot } = setup(); snapshot.input.repliedSinceCustomer = true;
    await runChannelAutoReply(job, port);
    expect(port.finish).toHaveBeenCalledWith(job, 'cancelled', 'replied');
    expect(port.deliverIfCurrent).not.toHaveBeenCalled();
  });
  it('holds WhatsApp until two hours before the window closes', async () => {
    const { port, snapshot } = setup(); snapshot.input.now = new Date('2026-12-04T05:00:00Z');
    await runChannelAutoReply(job, port);
    expect(port.hold).toHaveBeenCalledWith(job, new Date('2026-12-04T06:00:00Z'));
    expect(port.deliverIfCurrent).not.toHaveBeenCalled();
  });
  it('leaves unverified email as an approval draft, even with a thread override', async () => {
    const { port, snapshot } = setup();
    snapshot.input.channel = 'email'; snapshot.input.setting = { channel: 'email', mode: 'always', leadMinutes: null, waitMinutes: 120 };
    snapshot.input.senderVerified = false; snapshot.input.threadOverride = true;
    await runChannelAutoReply(job, port);
    expect(port.finish).toHaveBeenCalledWith(job, 'draft', 'unverified-sender');
    expect(port.deliverIfCurrent).not.toHaveBeenCalled();
  });
  it('keeps an unsafe draft for human approval', async () => {
    const { port } = setup({ draftSafe: false });
    await runChannelAutoReply(job, port);
    expect(port.finish).toHaveBeenCalledWith(job, 'draft', 'approval-required');
    expect(port.deliverIfCurrent).not.toHaveBeenCalled();
  });
  it('rechecks the flag before delivery', async () => {
    const { port } = setup(); port.enabled.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await runChannelAutoReply(job, port);
    expect(port.finish).toHaveBeenCalledWith(job, 'cancelled', 'disabled');
    expect(port.deliverIfCurrent).not.toHaveBeenCalled();
  });
  it('uses only the final current-message reservation for delivery', async () => {
    const { port } = setup();
    await runChannelAutoReply(job, port);
    expect(port.deliverIfCurrent).toHaveBeenCalledWith(job);
    expect(port.finish).toHaveBeenCalledWith(job, 'sent');
  });
  it('records an ambiguous provider failure without an automatic resend', async () => {
    const { port } = setup(); port.deliverIfCurrent.mockRejectedValue(new Error('private provider content'));
    await runChannelAutoReply(job, port);
    expect(port.finish).toHaveBeenCalledWith(job, 'failed', 'worker-failed');
    expect(port.deliverIfCurrent).toHaveBeenCalledTimes(1);
  });
});