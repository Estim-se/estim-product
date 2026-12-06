import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { formatFullSwedishDateTime, formatSwedishTimestamp } from '@/lib/format-time';
import { sentLabel } from '@/lib/quotes-overview';
import { emptyRealState, workspaceState } from '@/lib/real-store';
import type { Thread } from '@/data/inbox';

vi.mock('@/components/estim/workspace-provider', () => ({
  useWorkspace: () => ({ mode: 'real', data: { company: { name: 'Test El AB' } } }),
}));
vi.mock('@/components/estim/sent-attachments', () => ({ SentAttachments: () => null }));
vi.mock('@/components/estim/mail-attachment', () => ({ MailAttachment: () => null }));

import { Message } from '@/components/estim/message';

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('formatSwedishTimestamp', () => {
  const now = new Date('2026-12-06T20:00:00Z'); // 2026-12-06 21:00 Europe/Stockholm

  it('formats today, yesterday, same year and earlier years in Europe/Stockholm 24h time', () => {
    expect(formatSwedishTimestamp('2026-12-06T13:32:00Z', now)).toBe('Idag 14:32');
    expect(formatSwedishTimestamp('2026-12-05T08:15:00Z', now)).toBe('Igår 09:15');
    expect(formatSwedishTimestamp('2026-12-04T10:20:00Z', now)).toBe('4 dec 11:20');
    expect(formatSwedishTimestamp('2025-12-28T15:05:00Z', now)).toBe('28 dec 2025 16:05');
  });

  it('handles Stockholm midnight, year boundary, DST and lowercase mode', () => {
    expect(formatSwedishTimestamp('2026-12-05T23:05:00Z', now)).toBe('Idag 00:05');
    expect(formatSwedishTimestamp('2026-12-31T22:45:00Z', new Date('2027-01-01T00:05:00Z'))).toBe('Igår 23:45');
    expect(formatSwedishTimestamp('2026-03-29T06:00:00Z', new Date('2026-03-30T10:00:00Z'))).toBe('Igår 08:00');
    expect(formatSwedishTimestamp('2026-12-06T13:32:00Z', now, { lowercase: true })).toBe('idag 14:32');
    expect(formatSwedishTimestamp('2026-12-05T08:15:00Z', now, { lowercase: true })).toBe('igår 09:15');
    expect(formatSwedishTimestamp('invalid', now)).toBe('');
    expect(formatSwedishTimestamp(null, now)).toBe('');
  });

  it('formats full tooltip date/time in Stockholm time', () => {
    expect(formatFullSwedishDateTime('2026-12-06T13:32:00Z')).toBe('2026-12-06 14:32');
    expect(formatFullSwedishDateTime('2026-07-10T10:05:00Z')).toBe('2026-07-10 12:05');
    expect(formatFullSwedishDateTime('invalid')).toBeUndefined();
    expect(formatFullSwedishDateTime(undefined)).toBeUndefined();
  });
});

describe('sentLabel', () => {
  const baseThread = { ch: 'email', msgs: [] } as unknown as Thread;
  const now = new Date('2026-12-06T20:00:00Z');

  it('includes relative date and 24h time when sentAt is known', () => {
    expect(sentLabel(baseThread, { sentAt: '2026-12-06T13:32:00Z', sentCh: 'email' }, now)).toBe('skickad idag 14:32 via e-post');
    expect(sentLabel(baseThread, { sentAt: '2026-11-24T10:20:00Z', sentCh: 'email' }, now)).toBe('skickad 24 nov 11:20 via e-post');
    expect(sentLabel(baseThread, { sentAt: '2025-12-28T15:05:00Z', sentCh: 'wa' }, now)).toBe('skickad 28 dec 2025 16:05 via WhatsApp');
    expect(sentLabel(baseThread, undefined, now)).toBe('skickad via e-post');
  });
});

describe('workspaceState and Message timestamps', () => {
  it('populates messages, threads and thread events with Swedish date+time and preserves ISO timestamps', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T20:00:00Z'));
    const state = workspaceState({
      platform: false,
      role: 'ägare',
      company: { id: 'c1', name: 'Test El AB', whatsapp_auto_reply: false, active: true },
      profile: null,
      threads: [{
        id: 't1', company_id: 'c1', customer_id: 'k1', channel: 'email', status: 'svar', read: true,
        autopilot: false, whatsapp_auto_override: null, job: 'Elcentral', place: '', why: '',
        asks: [], facts: [], pending_sender: null, suggested_merge_thread_id: null,
        last_customer_wa_at: null, last_message_at: '2026-12-05T08:15:00Z',
        created_at: '2026-12-04T10:20:00Z', updated_at: '2026-12-05T08:15:00Z',
      }],
      customers: [{ id: 'k1', company_id: 'c1', name: 'Anna Berg', place: 'Borås', address: '', phone: '', email: 'anna@example.se' }],
      messages: [
        { id: 'm1', thread_id: 't1', company_id: 'c1', from: 'kund', channel: 'email', text: 'Hej', attachments: [], attachment_files: [], delivery_status: 'sent', provider_message_id: null, sent_at: '2026-12-04T10:20:00Z' },
        { id: 'm2', thread_id: 't1', company_id: 'c1', from: 'vv', channel: 'email', text: 'Svar', attachments: [], attachment_files: [], delivery_status: 'sent', provider_message_id: 'p1', sent_at: '2026-12-05T08:15:00Z' },
      ],
      quotes: [],
      drafts: [],
      moments: [],
      audit: [
        { id: 'a1', created_at: '2026-12-06T13:32:00Z', event: 'Svar godkänt', actor_name: 'Anna', approved_name: 'Erik', after: { thread_id: 't1' } },
      ],
      channels: [],
      documentDeliveries: [],
      documentLibrary: [],
    } as never, emptyRealState());

    const t = state.threads[0]!;
    expect(t.time).toBe('Igår 09:15');
    expect(t.lastMessageAt).toBe('2026-12-05T08:15:00Z');
    expect(t.msgs[0]?.time).toBe('4 dec 11:20');
    expect(t.msgs[1]?.time).toBe('Igår 09:15');
    expect(t.events[0]).toEqual(['Idag 14:32', 'Svar godkänt · Godkänd av Erik', '2026-12-06T13:32:00Z']);

    const view = render(<Message message={t.msgs[0]!} thread={t} />);
    const timeEl = view.container.querySelector('time');
    expect(timeEl?.textContent).toBe('4 dec 11:20');
    expect(timeEl?.getAttribute('dateTime')).toBe('2026-12-04T10:20:00Z');
    expect(timeEl?.getAttribute('title')).toBe('2026-12-04 11:20');
  });
});
