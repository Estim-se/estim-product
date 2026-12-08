import { describe, expect, it } from 'vitest';
import type { Thread } from '@/data/inbox';
import { searchWorkspace } from '@/lib/search';

const thread = (over: Partial<Thread> & { id: string }): Thread => ({
  name: 'Anna Berg', ini: 'AB', ch: 'email', chs: ['email'], time: '', place: 'Borås', addr: '—', phone: '—', email: '—', job: 'Byte av uttag',
  status: 'ny', read: true, autopilot: false, waWin: false, msgs: [], asks: [], facts: [], why: '', att: [], events: [], q: null, ...over,
});
const quote = (nr: string): NonNullable<Thread['q']> => ({ nr, owners: 1, addOn: false, prisform: 'fast', lines: [] });

const threads: Thread[] = [
  thread({ id: 't1', name: 'Mohamed Ali', phone: '+46 70-123 45 67', job: 'Spotlights i kök', customerId: 'c1', q: quote('1007'), lastMessageAt: '2026-12-01T10:00:00Z',
    msgs: [{ from: 'customer', time: '', text: 'Hej! Vi bor på Björkvägen 24 och vill ha tio dimbara spotlights.' }] }),
  thread({ id: 't2', name: 'Mohamed Ali', job: 'Laddbox', customerId: 'c1', lastMessageAt: '2026-12-05T10:00:00Z' }),
  thread({ id: 't3', name: 'Anna Berg', email: 'anna@example.se', job: 'Byte av uttag', q: quote('1012'), lastMessageAt: '2026-11-20T10:00:00Z' }),
];

describe('searchWorkspace', () => {
  it('lists a customer once, pointing at their latest conversation', () => {
    const { customers } = searchWorkspace(threads, 'mohamed');
    expect(customers).toEqual([{ key: 'id:c1', name: 'Mohamed Ali', contact: '+46 70-123 45 67', threadId: 't2', conversations: 2 }]);
  });
  it('finds a customer by phone number however it is written, and by e-mail', () => {
    expect(searchWorkspace(threads, '070-123 45 67').customers.map(c => c.key)).toEqual(['id:c1']);
    expect(searchWorkspace(threads, '0701234567').customers.map(c => c.key)).toEqual(['id:c1']);
    expect(searchWorkspace(threads, 'anna@example').customers.map(c => c.threadId)).toEqual(['t3']);
  });
  it('finds a conversation by message text without accents and shows where it matched', () => {
    const { conversations, customers, quotes } = searchWorkspace(threads, 'bjorkvagen');
    expect(conversations.map(c => c.threadId)).toEqual(['t1']);
    expect(conversations[0]?.snippet).toContain('Björkvägen 24');
    expect(customers).toHaveLength(0);
    expect(quotes).toHaveLength(0);
  });
  it('requires every word to match', () => {
    expect(searchWorkspace(threads, 'mohamed laddbox').conversations.map(c => c.threadId)).toEqual(['t2']);
    expect(searchWorkspace(threads, 'mohamed uttag').conversations).toHaveLength(0);
  });
  it('finds a quote by its number, with or without #', () => {
    expect(searchWorkspace(threads, '1007').quotes.map(q => q.threadId)).toEqual(['t1']);
    expect(searchWorkspace(threads, '#1012').quotes.map(q => q.nr)).toEqual(['1012']);
    expect(searchWorkspace(threads, 'laddbox').quotes).toHaveLength(0);
  });
  it('shows the latest conversations, newest first, before anything is typed', () => {
    const result = searchWorkspace(threads, '  ');
    expect(result.conversations.map(c => c.threadId)).toEqual(['t2', 't1', 't3']);
    expect(result.customers).toHaveLength(0);
    expect(result.quotes).toHaveLength(0);
  });
  it('caps each group', () => {
    const many = Array.from({ length: 10 }, (_, i) => thread({ id: `m${i}`, name: `Kund ${i}`, email: `k${i}@example.se`, job: 'Elcentral', q: quote(`20${i}`) }));
    const result = searchWorkspace(many, 'elcentral', 4);
    expect(result.conversations).toHaveLength(4);
    expect(result.quotes).toHaveLength(4);
  });
  it('opens the latest conversation when matching contact details from an older thread, and keeps newest known contact values', () => {
    expect(searchWorkspace(threads, '0701234567').customers).toEqual([
      { key: 'id:c1', name: 'Mohamed Ali', contact: '+46 70-123 45 67', threadId: 't2', conversations: 2 },
    ]);
    const multi: Thread[] = [
      thread({ id: 'old', name: 'Eva Holm', customerId: 'c2', email: 'old@example.se', phone: '+46 70-111 22 33', lastMessageAt: '2026-12-01T10:00:00Z' }),
      thread({ id: 'mid', name: 'Eva Holm', customerId: 'c2', email: 'new@example.se', phone: '', lastMessageAt: '2026-12-03T10:00:00Z' }),
      thread({ id: 'new', name: 'Eva Holm', customerId: 'c2', email: '—', phone: '   ', lastMessageAt: '2026-12-05T10:00:00Z' }),
    ];
    expect(searchWorkspace(multi, 'old@example.se').customers).toEqual([
      { key: 'id:c2', name: 'Eva Holm', contact: 'new@example.se · +46 70-111 22 33', threadId: 'new', conversations: 3 },
    ]);
  });
});
