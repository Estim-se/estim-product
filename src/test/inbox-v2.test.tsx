import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useSyncExternalStore, type ReactNode } from 'react';
import { createEstimStore } from '@/lib/estim-store';
import { filterThreads, waitingThreads } from '@/data/inbox';

const fx = vi.hoisted(() => ({
  store: null as unknown as ReturnType<typeof import('@/lib/estim-store').createEstimStore>,
  spies: {} as Record<string, ReturnType<typeof vi.fn>>,
  mode: 'demo' as 'demo' | 'real',
  newUi: false,
  role: null as string | null,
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
  useWorkspace: () => ({ mode: fx.mode, data: fx.role ? { role: fx.role, threads: [], drafts: [] } : null, realStore: { createQuote: vi.fn(), retryAi: vi.fn() } }),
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

beforeEach(() => { fx.store = createEstimStore(); fx.spies = {}; fx.mode = 'demo'; fx.newUi = false; fx.role = null; });
afterEach(() => cleanup());

const snap = () => fx.store.getSnapshot();
const cardNames = () => screen.getAllByTestId('inbox-card').map(c => c.getAttribute('aria-label'));
// Won jobs are listed under Vunna only.
const firstNames = (filter: 'mig' | 'alla' | 'vunna') => [...new Set(filterThreads(snap().threads, filter).filter(t => filter === 'vunna' || t.status !== 'vunnen').map(t => t.name))];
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

  it.each([['användare', true], ['ägare', false]] as const)("in a real company 'AI svarar själv' is locked for %s: %s", async (role, locked) => {
    fx.mode = 'real'; fx.role = role;
    const t = snap().threads[0]!;
    act(() => { fx.store.actions.update(s => { s.threads.find(x => x.id === t.id)!.ch = 'wa'; }); });
    openThread(t.id);
    render(<InboxV2 />);
    openMenu(screen.getByRole('button', { name: 'Mer' }));
    const item = await screen.findByRole('menuitemcheckbox', { name: 'AI svarar själv' });
    expect(item.getAttribute('aria-disabled') === 'true').toBe(locked);
    fireEvent.click(item);
    expect(fx.spies['toggleAuto']?.mock.calls.length ?? 0).toBe(locked ? 0 : 1);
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
    // SMS is not offered unless the draft is already on SMS.
    for (const name of ['AI-förslag', 'Kortare', 'Mer formell', 'Ändra offerten', 'E-post', 'WhatsApp']) expect(p.getByRole('button', { name: new RegExp(name) })).toBeTruthy();
    expect(p.getByRole('button', { name: 'Bifoga' })).toBeTruthy();
    // One tap on "Skicka" sends (plan item 3); nothing goes out without a click.
    const send = p.getByRole('button', { name: 'Skicka' });
    expect(fx.spies['send']).toBeUndefined();
    fireEvent.click(send);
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
    expect((panel.getByRole('button', { name: 'Skicka' }) as HTMLButtonElement).disabled).toBe(true);
    if ('busy' in patch) expect(panel.getByText('AI uppdaterar svarsutkastet…')).toBeTruthy();
  });

  it('send is disabled in real mode until the sender is approved', () => {
    fx.mode = 'real';
    const t = snap().threads.find(x => snap().drafts[x.id] && x.status === 'svar')!;
    act(() => { fx.store.actions.update(s => { s.sel = t.id; s.threads.find(x => x.id === t.id)!.pendingSender = { email: 'a@b.se' } as never; Object.assign(s.drafts[t.id]!, { ch: 'email', text: 'Hej' }); }); });
    render(<InboxV2 />);
    const panel = within(document.querySelector('.v2-ib-reply-dark') as HTMLElement);
    expect((panel.getByRole('button', { name: 'Skicka' }) as HTMLButtonElement).disabled).toBe(true);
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

  it("'Visa allt' keeps its label and sizes its chevron in v2.css", () => {
    // Read from disk: under Vitest a `?raw` CSS import is empty, and jsdom cannot parse v2.css (container queries).
    openThread(snap().threads[0]!.id);
    render(<InboxV2 />);
    const trigger = screen.getByRole('button', { name: 'Visa allt' });
    expect(trigger.textContent).toBe('Visa allt');
    expect(trigger.querySelector('svg')).not.toBeNull();
    expect(trigger.className).toContain('v2-ib-link');
    const css = readFileSync(resolve(__dirname, '../styles/v2.css'), 'utf8');
    expect(css).toMatch(/\.ui-v2 \.v2-ib-link svg\s*\{[^}]*\bwidth:\s*\d+(?:\.\d+)?px/);
  });

  it('marks the page that fills the window and the boxes that scroll on their own', () => {
    openThread(snap().threads[0]!.id);
    const { container } = render(<InboxV2 />);
    expect(container.querySelector('.v2-ib')).toHaveClass('v2-fill');
    // The requests and the conversation scroll; the heading and the filters stay above the requests.
    for (const box of ['.v2-ib-cards', '.v2-ib-stack']) expect(container.querySelector(box)).toHaveClass('v2-scroll');
    const head = container.querySelector('.v2-ib-list-head') as HTMLElement;
    expect(head.querySelector('.v2-ib-head')).not.toBeNull();
    expect(head.querySelector('.v2-ib-filters')).not.toBeNull();
  });

  it('reserves the scrollbar space of those boxes and of the page, in v2.css', () => {
    // Read from disk like above.
    const css = readFileSync(resolve(__dirname, '../styles/v2.css'), 'utf8');
    expect(css).toMatch(/\.ui-v2 \.v2-scroll \{[^}]*scrollbar-gutter: stable/);
    expect(css).toMatch(/\.ui-v2 \.v2-scroll \{[^}]*scrollbar-width: thin/);
    for (const box of ['v2-ib-cards', 'v2-ib-stack']) {
      expect(css).toMatch(new RegExp(`\\.ui-v2 \\.v2-ib\\.v2-fill \\.${box} \\{[^}]*overflow-y: auto`));
    }
    // The page gets the window's height. The document keeps its reserved scrollbar space and only loses the scrollbar's look.
    expect(css).toMatch(/\.ui-v2\.v2-shell:has\(\.v2-fill\) \{[^}]*height: 100dvh/);
    expect(css).toMatch(/html:has\(\.ui-v2\.v2-shell\):has\(\.v2-fill\) \{[^}]*scrollbar-color: transparent transparent[^}]*\}/);
    expect(css).not.toMatch(/html:has\(\.ui-v2\.v2-shell\):has\(\.v2-fill\) \{[^}]*overflow/);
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
  ])("the send button is the same in both looks and is disabled in the same cases (%s)", (_label, patch) => {
    fx.mode = 'real';
    const t = snap().threads.find(x => snap().drafts[x.id] && x.status === 'svar')!;
    act(() => { fx.store.actions.update(s => { s.sel = t.id; Object.assign(s.drafts[t.id]!, { ch: 'email', text: 'Hej', ...patch }); }); });
    // Send is one step in both looks: the button says "Skicka".
    const seen: [string | null, boolean][] = [];
    for (const flag of [true, false]) {
      fx.newUi = flag;
      const { unmount } = render(<InboxV2 />);
      const button = within(document.querySelector('.v2-ib-reply-dark') as HTMLElement).getByRole('button', { name: 'Skicka' }) as HTMLButtonElement;
      seen.push([button.textContent, button.disabled]);
      unmount();
    }
    expect(seen[0]?.[0]).toBe('Skicka');
    expect(seen[1]).toEqual(seen[0]);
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

  it('toggles the AI summary text in the new UI and resets when switching threads', () => {
    fx.newUi = true;
    const withWhy = snap().threads.filter(x => snap().drafts[x.id] && ['svar', 'oppnad'].includes(x.status) && x.why?.trim());
    expect(withWhy.length).toBeGreaterThanOrEqual(2);
    openThread(withWhy[0]!.id);
    render(<InboxV2 />);
    const toggle = document.querySelector('.cmp-why-toggle') as HTMLButtonElement;
    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.classList.contains('is-open')).toBe(false);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.classList.contains('is-open')).toBe(true);
    act(() => { fx.store.actions.select(withWhy[1]!.id); });
    const nextToggle = document.querySelector('.cmp-why-toggle') as HTMLButtonElement;
    expect(nextToggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('with the flag off the current inbox renders', () => {
    // The thread header's auto-reply toggle reads its status with useQuery, so it needs a client like the app has.
    render(<QueryClientProvider client={new QueryClient()}><InboxScreen /></QueryClientProvider>);
    expect(screen.queryAllByTestId('inbox-card')).toHaveLength(0);
    expect(screen.getByRole('region', { name: 'Förfrågningar' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Väntande' })).toBeTruthy();
    expect(waitingThreads(snap().threads).length).toBeGreaterThan(0);
  });
});

describe('Inkorg v2: Vunna', () => {
  const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
  // A customer with one conversation, so the card stands for exactly that job.
  const single = (won: boolean) => {
    const t = snap().threads.find(x => (x.status === 'vunnen') === won && snap().threads.filter(y => y.name === x.name).length === 1);
    if (!t) throw new Error('fixture needs a customer with one conversation');
    return t;
  };
  async function confirmWon(item: string, confirm: string) {
    openMenu(screen.getByRole('button', { name: 'Mer' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: item }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: confirm }));
  }

  it('has a Vunna tab that lists the won jobs, and the active lists leave them out', () => {
    const won = firstNames('vunna');
    expect(won.length).toBeGreaterThan(0);
    render(<InboxV2 />);
    const tab = screen.getByRole('button', { name: 'Vunna' });
    expect(tab.getAttribute('aria-pressed')).toBe('false');
    for (const name of [single(true).name]) expect(cardNames()).not.toContain(name);
    fireEvent.click(tab);
    expect(tab.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /^Alla/ }).getAttribute('aria-pressed')).toBe('false');
    expect(new Set(cardNames())).toEqual(new Set(won));
    // The shared filter value is untouched, so the existing look keeps its own two filters.
    expect(snap().filter).toBe('alla');
    press(/Väntar på dig/);
    expect(cardNames()).not.toContain(single(true).name);
    expect(tab.getAttribute('aria-pressed')).toBe('false');
  });

  it('Markera vunnen moves the job from the active list to Vunna, and Återställ moves it back', async () => {
    const t = single(false);
    openThread(t.id);
    render(<InboxV2 />);
    expect(cardNames()).toContain(t.name);
    await confirmWon('Markera vunnen', 'Markera vunnen');
    expect(snap().threads.find(x => x.id === t.id)!.status).toBe('vunnen');
    expect(cardNames()).not.toContain(t.name);
    press('Vunna');
    expect(cardNames()).toContain(t.name);
    await confirmWon('Återställ vunnet jobb', 'Återställ');
    expect(snap().threads.find(x => x.id === t.id)!.status).not.toBe('vunnen');
    expect(cardNames()).not.toContain(t.name);
    press(/^Alla/);
    expect(cardNames()).toContain(t.name);
  });

  it.each([['edited', { edited: true }], ['manual', { edited: false, manual: true }]] as const)('a won job shows its status card with an %s draft', (_n, flags) => {
    const t = single(true);
    act(() => { fx.store.actions.update(s => { s.drafts[t.id] = { text: 'Hej!', v: 'std', ch: 'email', att: [], ...flags }; }); });
    openThread(t.id);
    render(<InboxV2 />);
    expect(screen.getByTestId('status-card')).toBeTruthy();
    expect(document.querySelector('.v2-ib-reply-dark')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Skicka' })).toBeNull();
  });

  it('a job that is not won still opens the composer for an edited draft', () => {
    // A sent reply without new customer text: only the edited draft opens the composer.
    const t = snap().threads.find(x => x.status !== 'vunnen')!;
    act(() => { fx.store.actions.update(s => { s.threads.find(x => x.id === t.id)!.status = 'skickad'; s.drafts[t.id] = { text: 'Hej!', v: 'std', ch: 'email', att: [], edited: true }; }); });
    openThread(t.id);
    render(<InboxV2 />);
    expect(document.querySelector('.v2-ib-reply-dark')).not.toBeNull();
    expect(screen.queryByTestId('status-card')).toBeNull();
  });
});
