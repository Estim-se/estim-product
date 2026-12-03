import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useSyncExternalStore, type ReactNode } from 'react';
import { createEstimStore } from '@/lib/estim-store';
import { filterThreads, waitingThreads } from '@/data/inbox';

const fx = vi.hoisted(() => ({
  store: null as unknown as ReturnType<typeof import('@/lib/estim-store').createEstimStore>,
  spies: {} as Record<string, ReturnType<typeof vi.fn>>,
  mode: 'demo' as 'demo' | 'real',
  newUi: false,
}));

vi.mock('@/lib/new-ui', async orig => ({ ...(await orig<typeof import('@/lib/new-ui')>()), useNewUi: () => fx.newUi }));

vi.mock('@/components/estim/store-provider', () => ({
  useEstim: () => {
    const state = useSyncExternalStore(fx.store.subscribe, fx.store.getSnapshot);
    const actions = new Proxy(fx.store.actions, {
      get(target, key: string) {
        const fn = (target as Record<string, unknown>)[key];
        if (typeof fn !== 'function') return fn;
        fx.spies[key] ??= vi.fn((...args: unknown[]) => (fn as (...a: unknown[]) => unknown)(...args));
        return fx.spies[key];
      },
    });
    return { state, actions };
  },
}));
vi.mock('@/components/estim/workspace-provider', () => ({
  useWorkspace: () => ({ mode: fx.mode, data: null, realStore: { createQuote: vi.fn(), retryAi: vi.fn() } }),
}));
vi.mock('@/components/estim/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => <main className="ui-v2">{children}</main> }));
vi.mock('@/components/estim/top-header', () => ({ TopHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('@/components/estim/message', () => ({ Message: ({ message }: { message: { text: string } }) => <p data-testid="msg">{message.text}</p> }));
vi.mock('@/components/estim/status-card', () => ({ StatusCard: () => <div data-testid="status-card" /> }));
vi.mock('@/components/estim/context-panel', () => ({ ContextPanel: () => <div data-testid="context-panel"><button type="button">Öppna offerten</button></div>, CustomerCard: () => null }));
vi.mock('@/components/estim/new-request', () => ({ NewRequest: () => null }));
vi.mock('@/components/estim/samtal-inbox', () => ({ SamtalCallPane: () => null, SamtalCallDetails: () => null, SamtalCallTasks: () => null }));
vi.mock('@/components/estim/samtal-inbox-data', () => ({ SAMTAL_ITEM: 'samtal:', pendingCallThreads: () => [], useSamtalCalls: () => [] }));

import { InboxV2 } from '@/components/estim/v2/inbox-v2';
import { InboxScreen } from '@/components/estim/inbox-screen';
import { markOpenFromHem } from '@/components/estim/v2/open-from-hem';

beforeEach(() => { fx.store = createEstimStore(); fx.spies = {}; fx.mode = 'demo'; fx.newUi = false; });
afterEach(() => cleanup());

const snap = () => fx.store.getSnapshot();
const cardNames = () => screen.getAllByTestId('inbox-card').map(c => c.getAttribute('aria-label'));
const firstNames = (filter: 'mig' | 'alla') => [...new Set(filterThreads(snap().threads, filter).map(t => t.name))];
// Radix opens its menu on pointerdown with PointerEvent fields jsdom lacks; Enter is its supported keyboard path.
function openMenu(trigger: HTMLElement) {
  fireEvent.keyDown(trigger, { key: 'Enter' });
}
function openThread(id: string) {
  act(() => { fx.store.actions.select(id); });
}

describe('Inkorg v2', () => {
  it('filters show the same threads as the existing filter values', () => {
    render(<InboxV2 />);
    fireEvent.click(screen.getByRole('button', { name: /Väntar på dig/ }));
    expect(snap().filter).toBe('mig');
    expect(new Set(cardNames())).toEqual(new Set(firstNames('mig')));
    fireEvent.click(screen.getByRole('button', { name: 'Alla' }));
    expect(snap().filter).toBe('alla');
    expect(new Set(cardNames())).toEqual(new Set(firstNames('alla')));
    expect(screen.queryByRole('button', { name: 'Samtal' })).toBeNull();
  });

  it('clicking a card selects once and marks only that thread read', () => {
    const unread = snap().threads.filter(t => !t.read);
    const target = unread.find(t => snap().threads.filter(x => x.name === t.name).length === 1);
    if (!target) throw new Error('fixture needs a single unread thread');
    act(() => { fx.store.actions.update(s => { s.filter = 'alla'; }); });
    render(<InboxV2 />);
    fireEvent.click(screen.getByRole('button', { name: target.name }));
    expect(fx.spies['select']).toHaveBeenCalledTimes(1);
    expect(fx.spies['select']).toHaveBeenCalledWith(target.id);
    const after = snap().threads.filter(t => !t.read);
    expect(after.length).toBe(unread.length - 1);
    expect(after.map(t => t.id)).toEqual(unread.filter(t => t.id !== target.id).map(t => t.id));
  });

  it('opening Mer by pointer keeps page scrolling available and does not change the conversation', async () => {
    const t = snap().threads[0];
    if (!t) throw new Error('fixture needs a thread');
    openThread(t.id);
    render(<InboxV2 />);
    const before = snap();
    const trigger = screen.getByRole('button', { name: 'Mer' });
    fireEvent(trigger, new MouseEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false }));
    const menu = await screen.findByRole('menu');
    expect(document.body.hasAttribute('data-scroll-locked')).toBe(false);
    expect(snap()).toBe(before);
    expect(fx.spies['toggleAuto']).toBeUndefined();
    expect(fx.spies['markWon']).toBeUndefined();
    expect(fx.spies['send']).toBeUndefined();
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(snap().sel).toBe(t.id);
  });

  it('opening Bifoga also keeps page scrolling available without adding attachments or sending', async () => {
    const t = snap().threads.find(thread => snap().drafts[thread.id] && thread.status === 'svar');
    if (!t) throw new Error('fixture needs a draft');
    openThread(t.id);
    render(<InboxV2 />);
    const before = snap();
    openMenu(screen.getByRole('button', { name: 'Bifoga' }));
    expect(await screen.findByRole('menu')).toBeTruthy();
    expect(document.body.hasAttribute('data-scroll-locked')).toBe(false);
    expect(snap()).toBe(before);
    expect(fx.spies['addAtt']).toBeUndefined();
    expect(fx.spies['send']).toBeUndefined();
  });

  it("'AI svarar själv' reflects state and toggles once per click", async () => {
    const t = snap().threads[0]!;
    openThread(t.id);
    render(<InboxV2 />);
    const before = snap().threads.find(x => x.id === t.id)!.autopilot;
    openMenu(screen.getByRole('button', { name: 'Mer' }));
    const item = await screen.findByRole('menuitemcheckbox', { name: 'AI svarar själv' });
    expect(item.getAttribute('aria-checked')).toBe(String(before));
    fireEvent.click(item);
    expect(fx.spies['toggleAuto']).toHaveBeenCalledTimes(1);
    expect(snap().threads.find(x => x.id === t.id)!.autopilot).toBe(!before);
    expect(fx.spies['markWon']).toBeUndefined();
  });

  it("'Markera vunnen' confirms before markWon", async () => {
    const t = snap().threads.find(x => x.status !== 'vunnen')!;
    openThread(t.id);
    render(<InboxV2 />);
    openMenu(screen.getByRole('button', { name: 'Mer' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Markera vunnen' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(fx.spies['markWon']).toBeUndefined();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Markera vunnen' }));
    expect(fx.spies['markWon']).toHaveBeenCalledTimes(1);
  });

  it('the reply panel holds every Composer control and sends once per click', () => {
    const t = snap().threads.find(x => snap().drafts[x.id] && ['svar', 'oppnad'].includes(x.status) && x.q)!;
    openThread(t.id);
    render(<InboxV2 />);
    const panel = document.querySelector('.v2-ib-reply-dark') as HTMLElement;
    const p = within(panel);
    for (const name of ['AI-förslaget', 'Kortare', 'Mer formell', 'Ändra offerten', 'E-post', 'SMS', 'WhatsApp']) expect(p.getByRole('button', { name: new RegExp(name) })).toBeTruthy();
    expect(p.getByRole('button', { name: 'Bifoga' })).toBeTruthy();
    const send = p.getByRole('button', { name: /Godkänn/ });
    fireEvent.click(send);
    expect(fx.spies['send']).not.toHaveBeenCalled();
    fireEvent.click(p.getByRole('button', { name: /Skicka$/ }));
    expect(fx.spies['send']).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['AI busy', { busy: true }],
    ['review needs an edit', { review: true, edited: false, warn: ['Kontrollera pris'] }],
  ])('send is disabled in real mode when %s', (_label, patch) => {
    fx.mode = 'real';
    const t = snap().threads.find(x => snap().drafts[x.id] && x.status === 'svar')!;
    act(() => { fx.store.actions.update(s => { s.sel = t.id; Object.assign(s.drafts[t.id]!, { ch: 'email', text: 'Hej', ...patch }); }); });
    render(<InboxV2 />);
    const panel = within(document.querySelector('.v2-ib-reply-dark') as HTMLElement);
    expect((panel.getByRole('button', { name: /Godkänn och skicka/ }) as HTMLButtonElement).disabled).toBe(true);
    if ('busy' in patch) expect(panel.getByText('AI skriver…')).toBeTruthy();
  });

  it('send is disabled in real mode until the sender is approved', () => {
    fx.mode = 'real';
    const t = snap().threads.find(x => snap().drafts[x.id] && x.status === 'svar')!;
    act(() => { fx.store.actions.update(s => { s.sel = t.id; s.threads.find(x => x.id === t.id)!.pendingSender = { email: 'a@b.se' } as never; Object.assign(s.drafts[t.id]!, { ch: 'email', text: 'Hej' }); }); });
    render(<InboxV2 />);
    const panel = within(document.querySelector('.v2-ib-reply-dark') as HTMLElement);
    expect((panel.getByRole('button', { name: /Godkänn och skicka/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(panel.getByText(/Godkänn avsändaren/)).toBeTruthy();
  });

  it('shows a delivery error with role=alert', () => {
    fx.mode = 'real';
    const t = snap().threads.find(x => snap().drafts[x.id] && x.status === 'svar')!;
    act(() => { fx.store.actions.update(s => { s.sel = t.id; s.threads.find(x => x.id === t.id)!.deliveryError = 'Kunde inte skickas'; }); });
    render(<InboxV2 />);
    expect(screen.getByRole('alert').textContent).toContain('Kunde inte skickas');
  });

  it('a message arriving while the thread is open is visible without expanding', () => {
    const t = snap().threads.find(x => x.msgs.length >= 3)!;
    openThread(t.id);
    render(<InboxV2 />);
    act(() => { fx.store.actions.update(s => { s.threads.find(x => x.id === t.id)!.msgs.push({ from: 'kund', ch: t.ch, time: 'nu', text: 'Helt nytt meddelande' } as never); }); });
    expect(screen.getByText('Helt nytt meddelande')).toBeTruthy();
    const last = [...t.msgs].reverse().find(m => m.from === 'kund');
    if (last) expect(screen.getAllByTestId('msg').map(el => el.textContent)).toContain(last.text);
  });

  it("'Visa allt' opens and closes the sheet and returns focus", async () => {
    openThread(snap().threads[0]!.id);
    render(<InboxV2 />);
    const trigger = screen.getByRole('button', { name: 'Visa allt' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(await screen.findByTestId('context-panel')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stäng' }));
    await act(async () => { await new Promise(r => requestAnimationFrame(() => r(null))); });
    expect(screen.queryByTestId('context-panel')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("'Visa allt' chevron is sized by v2.css and the label stays 'Visa allt'", async () => {
    const css = (await import('@/styles/v2.css?raw')).default;
    const style = document.createElement('style'); style.textContent = css; document.head.appendChild(style);
    try {
      openThread(snap().threads[0]!.id);
      render(<div className="ui-v2"><InboxV2 /></div>);
      const trigger = screen.getByRole('button', { name: 'Visa allt' });
      expect(trigger.textContent).toBe('Visa allt');
      const svg = trigger.querySelector('svg')!;
      expect(getComputedStyle(svg).width).toBe('20px');
      expect(getComputedStyle(svg).height).toBe('20px');
    } finally { style.remove(); }
  });

  it('opening the quote while the sheet is open closes the sheet', async () => {
    const t = snap().threads.find(x => x.q)!;
    openThread(t.id);
    render(<InboxV2 />);
    fireEvent.click(screen.getByRole('button', { name: 'Visa allt' }));
    expect(await screen.findByTestId('context-panel')).toBeTruthy();
    act(() => { fx.store.actions.openDrawer(t.id); });
    expect(screen.queryByTestId('context-panel')).toBeNull();
  });

  it.each([
    ['AI busy', { busy: true }],
    ['review needs an edit', { review: true, edited: false, warn: ['Kontrollera pris'] }],
    ['ready', {}],
  ])("send label follows the flag and is disabled in the same cases (%s)", (_label, patch) => {
    fx.mode = 'real';
    const t = snap().threads.find(x => snap().drafts[x.id] && x.status === 'svar')!;
    act(() => { fx.store.actions.update(s => { s.sel = t.id; Object.assign(s.drafts[t.id]!, { ch: 'email', text: 'Hej', ...patch }); }); });
    const states: boolean[] = [];
    for (const [flag, name] of [[true, 'Skicka'], [false, 'Godkänn och skicka']] as const) {
      fx.newUi = flag;
      const { unmount } = render(<InboxV2 />);
      const panel = within(document.querySelector('.v2-ib-reply-dark') as HTMLElement);
      states.push((panel.getByRole('button', { name }) as HTMLButtonElement).disabled);
      unmount();
    }
    expect(states[0]).toBe(states[1]);
  });

  it('opening a conversation from Hem shows it full screen and marks only that one read', () => {
    window.innerWidth = 390;
    const unread = snap().threads.filter(t => !t.read);
    const target = unread[0]!;
    act(() => { fx.store.actions.select(target.id); markOpenFromHem(); });
    const { container } = render(<InboxV2 />);
    expect(container.querySelector('.v2-ib-open')).toBeTruthy();
    expect(snap().threads.filter(t => !t.read).map(t => t.id)).toEqual(unread.filter(t => t.id !== target.id).map(t => t.id));
    cleanup();
    render(<InboxV2 />);
    expect(document.querySelector('.v2-ib-open')).toBeNull();
  });

  it('with the flag off the current inbox renders', () => {
    render(<InboxScreen />);
    expect(screen.queryAllByTestId('inbox-card')).toHaveLength(0);
    expect(screen.getByRole('region', { name: 'Förfrågningar' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Väntande' })).toBeTruthy();
    expect(waitingThreads(snap().threads).length).toBeGreaterThan(0);
  });
});
