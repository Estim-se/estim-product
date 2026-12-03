import { describe, expect, it } from 'vitest';
import { inboxChannels } from '@/components/estim/v2/inbox-channels';

describe('Inbox customer channels', () => {
  it('orders existing channels as email, phone, WhatsApp regardless of arrival order', () => {
    expect(inboxChannels([
      { ch: 'wa', msgs: [] }, { ch: 'samtal', msgs: [] }, { ch: 'email', msgs: [] },
    ])).toEqual(['email', 'samtal', 'wa']);
  });

  it('keeps disconnected SMS hidden in both thread and message channels', () => {
    expect(inboxChannels([{ ch: 'sms', msgs: [{ from: 'kund', ch: 'sms', text: '', time: '' }] }])).toEqual([]);
  });

  it('includes follow-up message channels once without exposing SMS', () => {
    expect(inboxChannels([{ ch: 'wa', msgs: [
      { from: 'kund', ch: 'email', text: '', time: '' },
      { from: 'kund', ch: 'sms', text: '', time: '' },
      { from: 'kund', ch: 'wa', text: '', time: '' },
      { from: 'kund', ch: 'samtal', text: '', time: '' },
    ] }])).toEqual(['email', 'samtal', 'wa']);
  });

  it('preserves other existing channels after the requested priority', () => {
    expect(inboxChannels([
      { ch: 'form', msgs: [] }, { ch: 'wa', msgs: [] }, { ch: 'email', msgs: [] }, { ch: 'samtal', msgs: [] },
    ])).toEqual(['email', 'samtal', 'wa', 'form']);
  });
});