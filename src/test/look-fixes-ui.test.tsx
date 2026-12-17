// LOOK_FIXES (parts, off by default): the message's three-dots menu (plan item 21) and the loading in the draft box
// (plan item 26). With the part off both render exactly today's markup.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { initialThreads } from '@/data/inbox';

const fx = vi.hoisted(() => ({ parts: [] as string[] }));
vi.mock('@/components/estim/workspace-provider', () => ({
  useWorkspace: () => ({ mode: 'real', data: { features: { on: [], parts: { LOOK_FIXES: fx.parts }, testCompany: false, testCompanies: false } } }),
}));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: {}, actions: {} }) }));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => true }));
vi.mock('@/components/estim/sent-quote-box', () => ({ SentQuoteBox: () => null }));
import { Message } from '@/components/estim/message';
import { StatusCard } from '@/components/estim/status-card';

afterEach(() => { cleanup(); fx.parts = []; });
const thread = () => { const t = initialThreads()[0]; if (!t) throw new Error('fixture'); return t; };

describe('"Flytta till nytt ärende" on a message', () => {
  const msg = { from: 'kund', text: 'Hej', time: '10:00' } as never;
  it('is a link under the message while the part is off', () => {
    render(<Message message={msg} thread={thread()} onSplit={() => {}} />);
    expect(screen.getByRole('button', { name: 'Flytta till nytt ärende' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Fler val för meddelandet' })).toBeNull();
  });
  it('sits in a three-dots menu with the part on', () => {
    fx.parts = ['move_menu'];
    render(<Message message={msg} thread={thread()} onSplit={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Flytta till nytt ärende' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Fler val för meddelandet' })).toBeTruthy();
  });
  it('shows no menu where the message cannot be moved', () => {
    fx.parts = ['move_menu'];
    render(<Message message={msg} thread={thread()} />);
    expect(screen.queryByRole('button', { name: 'Fler val för meddelandet' })).toBeNull();
  });
});

describe('"AI läser och skriver…"', () => {
  it('is the small row while the part is off', () => {
    const { container } = render(<StatusCard thread={{ ...thread(), status: 'analys' }} />);
    expect(container.querySelector('.statuscard-draft')).toBeNull();
    expect(container.textContent).toContain('AI läser och skriver…');
  });
  it('takes the draft box\'s place with the part on', () => {
    fx.parts = ['draft_loading'];
    const { container } = render(<StatusCard thread={{ ...thread(), status: 'analys' }} />);
    expect(container.querySelector('.statuscard-draft')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('AI läser och skriver…');
  });
});
