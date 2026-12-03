import { describe, expect, it } from 'vitest';
import { canSetThreadAutoReply, decideAutoSend, clampLead, DEFAULT_LEAD_MINUTES, type AutoSendInput, type ChannelAutoReplySetting } from '@/lib/channel-autoreply';

const customerAt = new Date('2026-12-03T08:00:00Z');
const at = (h: number) => new Date(customerAt.getTime() + h * 3_600_000);
const wa = (mode: ChannelAutoReplySetting['mode'], lead = 120): ChannelAutoReplySetting => ({ channel: 'whatsapp', mode, leadMinutes: lead, waitMinutes: null });
const mail = (mode: ChannelAutoReplySetting['mode'], wait = 120): ChannelAutoReplySetting => ({ channel: 'email', mode, leadMinutes: null, waitMinutes: wait });
const input = (o: Partial<AutoSendInput> & Pick<AutoSendInput, 'setting'>): AutoSendInput => ({
  channel: o.setting.channel, threadOverride: null, lastCustomerAt: customerAt, repliedSinceCustomer: false, senderVerified: true, now: at(1), ...o,
});

describe('decideAutoSend', () => {
  it('defaults to 120 minutes and bounds WhatsApp lead to one through three hours', () => {
    expect(DEFAULT_LEAD_MINUTES).toBe(120);
    expect(clampLead(0)).toBe(60);
    expect(clampLead(240)).toBe(180);
  });
  it('always sends at once', () => expect(decideAutoSend(input({ setting: wa('always') })).action).toBe('send'));
  it('off leaves a draft for approval', () => expect(decideAutoSend(input({ setting: wa('off') }))).toEqual({ action: 'draft', reason: 'off' }));
  it('WhatsApp deadline holds until 2 hours before the 24-hour window closes', () => {
    expect(decideAutoSend(input({ setting: wa('deadline'), now: at(21) }))).toEqual({ action: 'hold', dueAt: at(22) });
    expect(decideAutoSend(input({ setting: wa('deadline'), now: at(22) })).action).toBe('send');
  });
  it('WhatsApp deadline respects the company lead time', () =>
    expect(decideAutoSend(input({ setting: wa('deadline', 60), now: at(22) }))).toEqual({ action: 'hold', dueAt: at(23) }));
  it('email deadline sends after the company wait time without a reply', () => {
    expect(decideAutoSend(input({ setting: mail('deadline', 180), now: at(2) }))).toEqual({ action: 'hold', dueAt: at(3) });
    expect(decideAutoSend(input({ setting: mail('deadline', 180), now: at(3) })).action).toBe('send');
  });
  it('a reply sent since the customer message cancels the AI send', () =>
    expect(decideAutoSend(input({ setting: wa('deadline'), now: at(22), repliedSinceCustomer: true }))).toEqual({ action: 'cancel', reason: 'replied' }));
  it('never sends WhatsApp free text after the window closed', () =>
    expect(decideAutoSend(input({ setting: wa('always'), now: at(24) }))).toEqual({ action: 'cancel', reason: 'window-closed' }));
  it('a thread switched off wins over the company setting', () =>
    expect(decideAutoSend(input({ setting: wa('always'), threadOverride: false })).action).toBe('draft'));
  it('a thread switched on sends even when the company is off', () =>
    expect(decideAutoSend(input({ setting: wa('off'), threadOverride: true })).action).toBe('send'));
  it('switching a thread on preserves WhatsApp deadline mode instead of sending immediately', () =>
    expect(decideAutoSend(input({ setting: wa('deadline'), threadOverride: true, now: at(1) }))).toEqual({ action: 'hold', dueAt: at(22) }));
  it('switching a thread on preserves the company email wait', () =>
    expect(decideAutoSend(input({ setting: mail('deadline', 180), threadOverride: true, now: at(1) }))).toEqual({ action: 'hold', dueAt: at(3) }));
  it('invalid customer dates cannot result in delivery', () =>
    expect(decideAutoSend(input({ setting: wa('always'), lastCustomerAt: new Date('invalid') }))).toEqual({ action: 'cancel', reason: 'invalid-context' }));
  it('a customer timestamp in the future cannot result in delivery', () =>
    expect(decideAutoSend(input({ setting: wa('always'), lastCustomerAt: at(2), now: at(1) }))).toEqual({ action: 'cancel', reason: 'invalid-context' }));
  it('cancels a replied-to email even if sender verification failed', () =>
    expect(decideAutoSend(input({ setting: mail('always'), repliedSinceCustomer: true, senderVerified: false }))).toEqual({ action: 'cancel', reason: 'replied' }));
  it('an unverified email sender always gets a draft, even with the thread switched on', () =>
    expect(decideAutoSend(input({ setting: mail('always'), threadOverride: true, senderVerified: false }))).toEqual({ action: 'draft', reason: 'unverified-sender' }));
});

describe('canSetThreadAutoReply', () => {
  it('anyone can switch a conversation off', () => expect(canSetThreadAutoReply(false, 'off', false)).toBe(true));
  it('anyone can switch on when the company has auto-reply on', () => expect(canSetThreadAutoReply(true, 'deadline', false)).toBe(true));
  it('only an owner can switch on when the company has auto-reply off', () => {
    expect(canSetThreadAutoReply(true, 'off', false)).toBe(false);
    expect(canSetThreadAutoReply(true, 'off', true)).toBe(true);
  });
});
