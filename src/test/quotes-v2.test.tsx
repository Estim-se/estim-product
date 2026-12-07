import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import type { Thread } from '@/data/inbox';
import { calc } from '@/lib/quote';
import { filterQuotes, quoteMetaFromData, quoteSummary } from '@/lib/quotes-overview';

const fx = vi.hoisted(() => ({ openDrawer: vi.fn(), select: vi.fn(), simNew: vi.fn(), navigate: vi.fn(), threads: [] as unknown[] }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => fx.navigate }));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { threads: fx.threads }, actions: { openDrawer: fx.openDrawer, select: fx.select, simNew: fx.simNew } }) }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'demo', data: null }) }));

import { OfferterV2 } from '@/components/estim/v2/offerter-v2';

const line = (p: number) => ({ t: 'Arbete', typ: 'arbete', q: 1, u: 'st', p, rot: true });
function thread(id: string, status: string, sent: boolean, price: number): Thread {
  return {
    id, name: `Kund ${id}`, ini: 'K', ch: 'email', chs: ['email'], time: '10:00', place: 'Borås', addr: '', phone: '', email: '',
    job: `Jobb ${id}`, status, read: true, autopilot: false, waWin: false,
    msgs: sent ? [{ from: 'vv', ch: 'email', time: '10:00', text: 'Offert', quote: true }] : [],
    asks: [], facts: [], why: '', att: [], events: [],
    q: { nr: `10${id}`, owners: 1, addOn: false, prisform: 'fast', lines: [line(price)] },
  };
}
const threads = [thread('1', 'svar', false, 1000), thread('2', 'skickad', true, 2000), thread('3', 'oppnad', true, 3000), thread('4', 'vunnen', true, 4000), { ...thread('5', 'svar', false, 1), q: null }];

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Offerter v2', () => {
  it('filters each tab by quote state', () => {
    expect(filterQuotes(threads, 'utkast').map(t => t.id)).toEqual(['1']);
    expect(filterQuotes(threads, 'skickade').map(t => t.id)).toEqual(['2', '3']);
    expect(filterQuotes(threads, 'vunna').map(t => t.id)).toEqual(['4']);
    expect(filterQuotes(threads, 'alla').map(t => t.id)).toEqual(['1', '2', '3', '4']);
  });

  it('sums sent and won-this-month totals with calc', () => {
    const now = new Date('2026-12-15T12:00:00Z');
    const meta = quoteMetaFromData({ messages: [], audit: [{ event: 'Jobb markerat som vunnet', created_at: '2026-12-02T09:00:00Z', after: { thread_id: '4' } }] });
    const s = quoteSummary(threads, meta, now);
    expect(s.openTotal).toBe(calc(threads[1]!.q!).betala + calc(threads[2]!.q!).betala);
    expect(s.openCount).toBe(2);
    expect(s.wonTotal).toBe(calc(threads[3]!.q!).betala);
    expect(s.wonCount).toBe(1);
    expect(quoteSummary(threads, meta, new Date('2027-01-15T12:00:00Z')).wonCount).toBe(0);
  });

  it('opens on Utkast, and opens the drawer from a card and follows up in the inbox', () => {
    fx.threads = threads;
    const view = render(<OfferterV2 />);
    // Utkast is the start tab; the sent quotes are one tab away.
    expect(view.getByRole('tab', { name: /Utkast/ })).toHaveAttribute('aria-selected', 'true');
    expect(view.getAllByTestId('quote-card')).toHaveLength(1);
    fireEvent.click(view.getByRole('tab', { name: /Skickade/ }));
    const cards = view.getAllByTestId('quote-card');
    expect(cards).toHaveLength(2);
    fireEvent.click(cards[0]!);
    expect(fx.openDrawer).toHaveBeenCalledWith('2');
    fireEvent.click(within(cards[1]!).getByRole('button', { name: 'Följ upp' }));
    expect(fx.select).toHaveBeenCalledWith('3');
    expect(fx.navigate).toHaveBeenCalledWith({ to: '/inkorg' });
    expect(fx.openDrawer).toHaveBeenCalledTimes(1);
    fireEvent.click(view.getByRole('tab', { name: /Utkast/ }));
    expect(view.getAllByTestId('quote-card')).toHaveLength(1);
    expect(view.queryByRole('button', { name: 'Följ upp' })).toBeNull();
  });

  it('opens the conversation in Inkorgen from a card', () => {
    fx.threads = threads;
    const view = render(<OfferterV2 />);
    fireEvent.click(within(view.getAllByTestId('quote-card')[0]!).getByRole('button', { name: 'Inkorgen' }));
    expect(fx.select).toHaveBeenCalledWith('1');
    expect(fx.navigate).toHaveBeenCalledWith({ to: '/inkorg' });
    expect(fx.openDrawer).not.toHaveBeenCalled();
  });

  it('lays out cards automatically until a person steps to 1, 2 or 3 per row, and stepping back to Automatiskt forgets it', () => {
    window.localStorage.removeItem('estim.offerter.cols');
    fx.threads = threads;
    const view = render(<OfferterV2 />);
    fireEvent.click(view.getByRole('tab', { name: /Skickade/ }));
    const grid = () => view.getAllByTestId('quote-card')[0]!.parentElement!;
    const button = () => view.getByRole('button', { name: /^Kort per rad:/ });
    expect(grid().getAttribute('data-cols')).toBe('auto');
    expect(button().getAttribute('aria-label')).toBe('Kort per rad: Automatiskt, byt till 1 kort per rad');
    fireEvent.click(button());
    fireEvent.click(button());
    expect(grid().getAttribute('data-cols')).toBe('2');
    expect(window.localStorage.getItem('estim.offerter.cols')).toBe('2');
    fireEvent.click(button());
    fireEvent.click(button());
    expect(grid().getAttribute('data-cols')).toBe('auto');
    expect(window.localStorage.getItem('estim.offerter.cols')).toBeNull();
  });
});
