import { describe, expect, it } from 'vitest';
import { inQuiet, latestSendTime, localMinutes, planSendTime, quietHours } from '../../supabase/functions/_shared/channel-autoreply-timing';
import { decideAutoSend, type ChannelAutoReplySetting } from '@/lib/channel-autoreply';

// December: Swedish time is UTC+1. June: UTC+2.
const at = (iso: string) => new Date(iso);
const night = quietHours(21 * 60, 7 * 60)!;
const longNight = quietHours(21 * 60, 8 * 60)!; // ends 08:00, after the window's last send time 07:30

describe('quiet hours in Swedish time', () => {
  it('reads local minutes in winter and summer time', () => {
    expect(localMinutes(at('2026-12-06T20:30:00Z'))).toBe(21 * 60 + 30);
    expect(localMinutes(at('2026-06-06T19:30:00Z'))).toBe(21 * 60 + 30);
  });
  it('a period over midnight covers both sides', () => {
    expect(inQuiet(at('2026-12-06T20:00:00Z'), night)).toBe(true); // 21:00
    expect(inQuiet(at('2026-12-07T05:59:00Z'), night)).toBe(true); // 06:59
    expect(inQuiet(at('2026-12-07T06:00:00Z'), night)).toBe(false); // 07:00
    expect(inQuiet(at('2026-12-06T19:59:00Z'), night)).toBe(false); // 20:59
  });
  it('off or unusable periods never block a reply', () => {
    expect(quietHours(null, null)).toBeNull();
    expect(quietHours(600, 610)).toBeNull();
    expect(quietHours(60, 900)).toBeNull();
    expect(quietHours(1260, 1260)).toBeNull();
  });
});

describe('when a reply may go out', () => {
  it('outside quiet hours it goes at its due time', () => {
    const due = at('2026-12-06T14:00:00Z');
    expect(planSendTime({ due, now: at('2026-12-06T13:00:00Z'), quiet: night, latest: null })).toEqual(due);
  });
  it('email due at night waits until the quiet hours end', () => {
    const sent = planSendTime({ due: at('2026-12-06T22:00:00Z'), now: at('2026-12-06T21:00:00Z'), quiet: night, latest: null });
    expect(sent).toEqual(at('2026-12-07T06:00:00Z')); // 07:00
  });
  it('WhatsApp goes after the quiet hours when the window is still open then', () => {
    const customer = at('2026-12-06T21:30:00Z'); // 22:30
    const sent = planSendTime({ due: customer, now: customer, quiet: night, latest: latestSendTime('whatsapp', customer) });
    expect(sent).toEqual(at('2026-12-07T06:00:00Z'));
  });
  it('WhatsApp goes before the quiet hours when the window would close during them', () => {
    const customer = at('2026-12-06T07:00:00Z'); // 08:00; window closes 08:00 next day
    const due = at('2026-12-07T05:00:00Z'); // 06:00 next day (22-hour wait), inside the quiet hours
    const latest = latestSendTime('whatsapp', customer)!;
    const sent = planSendTime({ due, now: customer, quiet: longNight, latest });
    expect(sent).toEqual(at('2026-12-06T19:45:00Z')); // 20:45, before 21:00
    // When the worker runs at that time, it sends then instead of moving it again.
    expect(planSendTime({ due, now: at('2026-12-06T19:46:00Z'), quiet: longNight, latest })).toEqual(at('2026-12-06T19:46:00Z'));
  });
  it('a reply that can neither wait nor go before stays a draft', () => {
    const customer = at('2026-12-06T07:00:00Z');
    const due = at('2026-12-07T05:00:00Z');
    expect(planSendTime({ due, now: at('2026-12-06T21:00:00Z'), quiet: longNight, latest: latestSendTime('whatsapp', customer) })).toBeNull();
  });
  it('never later than 30 minutes before the WhatsApp window closes', () => {
    const customer = at('2026-12-06T10:00:00Z');
    expect(planSendTime({ due: at('2026-12-07T09:45:00Z'), now: at('2026-12-07T09:45:00Z'), quiet: null, latest: latestSendTime('whatsapp', customer) })).toBeNull();
  });
});

describe('decideAutoSend with the new timing', () => {
  const base = { threadOverride: null, repliedSinceCustomer: false, senderVerified: true };
  const wa = (o: Partial<ChannelAutoReplySetting> = {}): ChannelAutoReplySetting => ({ channel: 'whatsapp', mode: 'deadline', leadMinutes: null, waitMinutes: 120, ...o });
  it('WhatsApp waits the chosen minutes after the customer', () => {
    const d = decideAutoSend({ ...base, channel: 'whatsapp', setting: wa(), lastCustomerAt: at('2026-12-06T10:00:00Z'), now: at('2026-12-06T10:05:00Z') });
    expect(d).toEqual({ action: 'hold', dueAt: at('2026-12-06T12:00:00Z') });
  });
  it('older WhatsApp settings (lead, no wait) keep their timing', () => {
    const d = decideAutoSend({ ...base, channel: 'whatsapp', setting: wa({ leadMinutes: 120, waitMinutes: null }), lastCustomerAt: at('2026-12-06T10:00:00Z'), now: at('2026-12-06T10:05:00Z') });
    expect(d).toEqual({ action: 'hold', dueAt: at('2026-12-07T08:00:00Z') });
  });
  it('"always" during quiet hours holds until they end', () => {
    const d = decideAutoSend({ ...base, channel: 'email', setting: { channel: 'email', mode: 'always', leadMinutes: null, waitMinutes: 120, quietFrom: 1260, quietTo: 420 },
      lastCustomerAt: at('2026-12-06T22:00:00Z'), now: at('2026-12-06T22:01:00Z') });
    expect(d).toEqual({ action: 'hold', dueAt: at('2026-12-07T06:00:00Z') });
  });
  it('without quiet hours "always" still sends at once', () => {
    const d = decideAutoSend({ ...base, channel: 'email', setting: { channel: 'email', mode: 'always', leadMinutes: null, waitMinutes: 120 },
      lastCustomerAt: at('2026-12-06T22:00:00Z'), now: at('2026-12-06T22:01:00Z') });
    expect(d).toEqual({ action: 'send' });
  });
});
