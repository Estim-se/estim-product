import { describe, expect, it } from 'vitest';
import { planChannelAutoReply, verifiedEmailForMessage } from '@/lib/channel-autoreply-schedule';
import type { AutoSendInput } from '@/lib/channel-autoreply';

const base: AutoSendInput = {
  channel: 'whatsapp', setting: { channel: 'whatsapp', mode: 'deadline', leadMinutes: 120, waitMinutes: null },
  threadOverride: null, lastCustomerAt: new Date('2026-12-03T08:00:00Z'),
  repliedSinceCustomer: false, senderVerified: true, now: new Date('2026-12-03T09:00:00Z'),
};
describe('durable scheduling inputs', () => {
  it('queues for 22 hours after the latest WhatsApp customer message, expiring at 24 hours', () => {
    expect(planChannelAutoReply(base)).toEqual({ action: 'enqueue', dueAt: '2026-12-04T06:00:00.000Z', expiresAt: '2026-12-04T08:00:00.000Z' });
  });
  it('moves the deadline when the latest customer message changes', () => {
    expect(planChannelAutoReply({ ...base, lastCustomerAt: new Date('2026-12-03T09:00:00Z') }))
      .toEqual({ action: 'enqueue', dueAt: '2026-12-04T07:00:00.000Z', expiresAt: '2026-12-04T09:00:00.000Z' });
  });
  it('never queues an already answered message', () => {
    expect(planChannelAutoReply({ ...base, repliedSinceCustomer: true })).toEqual({ action: 'cancel', reason: 'replied' });
  });
  it('does not give email a WhatsApp expiry', () => {
    expect(planChannelAutoReply({ ...base, channel: 'email', setting: { channel: 'email', mode: 'deadline', leadMinutes: null, waitMinutes: 180 } }))
      .toEqual({ action: 'enqueue', dueAt: '2026-12-03T11:00:00.000Z', expiresAt: null });
  });
  it('requires human approval when email verification is not positive', () => {
    expect(planChannelAutoReply({ ...base, channel: 'email', senderVerified: false,
      setting: { channel: 'email', mode: 'always', leadMinutes: null, waitMinutes: 120 } }))
      .toEqual({ action: 'draft', reason: 'unverified-sender' });
  });
});

describe('message-bound email verification', () => {
  const proof = { message_id: 'incoming', checked: true, status: 'verified', checked_at: '2026-12-03T08:00:00Z' };
  it('accepts only a performed positive check for the current message', () => expect(verifiedEmailForMessage(proof, 'incoming')).toBe(true));
  it('rejects proof from another message', () => expect(verifiedEmailForMessage(proof, 'other')).toBe(false));
  it('rejects disabled checks', () => expect(verifiedEmailForMessage({ ...proof, checked: false }, 'incoming')).toBe(false));
  it('rejects a failed check', () => expect(verifiedEmailForMessage({ ...proof, status: 'failed' }, 'incoming')).toBe(false));
  it('rejects missing evidence rather than interpreting it as successful verification', () => expect(verifiedEmailForMessage(null, 'incoming')).toBe(false));
});