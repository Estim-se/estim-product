import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Thread } from '@/data/inbox';

// Offerter: the open quote can show the conversation beside it, read-only (messages only, no writing or sending).
const fx = vi.hoisted(() => ({ pathname: '/offerter', thread: null as unknown, closeDrawer: vi.fn(), select: vi.fn(), navigate: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => fx.navigate, useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: fx.pathname } }) }));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { threads: [fx.thread], drawer: 't1', drafts: {} }, actions: { closeDrawer: fx.closeDrawer, select: fx.select, toast: vi.fn(), addL: vi.fn(), setOwners: vi.fn(), setPriceForm: vi.fn(), setL: vi.fn(), delL: vi.fn() } }) }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'demo', data: null }) }));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => true }));

import { QuoteDrawer } from '@/components/estim/quote-drawer';

const thread: Thread = {
  id: 't1', name: 'Anna Berg', ini: 'AB', ch: 'email', chs: ['email'], time: '10:00', place: '', addr: '', phone: '', email: 'a@b.se',
  job: 'Laddbox', status: 'svar', read: true, autopilot: false, waWin: false,
  msgs: [{ from: 'kund', ch: 'email', time: '09:00', text: 'Kan ni installera en laddbox?' }, { from: 'vv', ch: 'email', time: '09:30', text: 'Ja, offert kommer.' }],
  asks: [], facts: [], why: '', att: [], events: [],
  q: { nr: '1004', owners: 1, addOn: false, prisform: 'fast', lines: [{ t: 'Arbete', typ: 'arbete', q: 1, u: 'st', p: 1000, rot: true }] },
};

afterEach(() => { cleanup(); vi.clearAllMocks(); fx.pathname = '/offerter'; });

describe('Konversation beside an open quote', () => {
  it('opens the messages read-only beside the quote and closes again', () => {
    fx.thread = thread;
    render(<QuoteDrawer />);
    // Konversation comes before Inkorgen in the footer.
    const footer = screen.getByRole('button', { name: 'Inkorgen' }).parentElement!;
    const labels = Array.from(footer.querySelectorAll('button')).map(b => b.textContent);
    expect(labels.indexOf('Konversation')).toBeLessThan(labels.indexOf('Inkorgen'));
    expect(labels.indexOf('Konversation')).toBeGreaterThanOrEqual(0);
    fireEvent.click(screen.getByRole('button', { name: 'Konversation' }));
    const panel = screen.getByRole('complementary', { name: 'Konversation med Anna Berg' });
    expect(within(panel).getByText('Kan ni installera en laddbox?')).toBeTruthy();
    expect(within(panel).getByText('Ja, offert kommer.')).toBeTruthy();
    // Messages only: nothing to write in, and the only actions close it (the corner X, and Till offerten for narrow screens).
    expect(within(panel).queryByRole('textbox')).toBeNull();
    expect(within(panel).getAllByRole('button').map(b => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Stäng konversationen', 'Till offerten']);
    fireEvent.click(screen.getByRole('button', { name: 'Dölj konversation' }));
    expect(screen.queryByRole('complementary', { name: 'Konversation med Anna Berg' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Konversation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stäng konversationen' }));
    expect(screen.queryByRole('complementary')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Konversation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Till offerten' }));
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(fx.closeDrawer).not.toHaveBeenCalled();
  });

  it('is not offered in Inkorg, where the conversation is already open', () => {
    fx.thread = thread;
    fx.pathname = '/inkorg';
    render(<QuoteDrawer />);
    expect(screen.queryByRole('button', { name: 'Konversation' })).toBeNull();
  });
});
