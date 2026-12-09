import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { ThreadV2 } from '@/components/estim/v2/inbox-v2';
import { WorkspaceContext, type Workspace } from '@/components/estim/workspace-context';
import { demoThread, history } from './helpers/lazy-history';

const fx = vi.hoisted(() => ({ drafts: {} as Record<string, { text: string; manual?: boolean }> }));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { drafts: fx.drafts }, actions: {} }) }));
// The same parts are left out as in inbox-v2.test.tsx; the conversation itself is what is tested here.
vi.mock('@/components/estim/app-shell', () => ({ AppShell: () => null }));
vi.mock('@/components/estim/message', async () => {
  const React = await import('react');
  return { Message: () => React.createElement('div', { className: 'msg' }) };
});
vi.mock('@/components/estim/status-card', () => ({ StatusCard: () => null }));
vi.mock('@/components/estim/composer', () => ({ Composer: () => null }));
vi.mock('@/components/estim/context-panel', () => ({ ContextPanel: () => null, CustomerCard: () => null }));
vi.mock('@/components/estim/new-request', () => ({ NewRequest: () => null }));
vi.mock('@/components/estim/samtal-inbox', () => ({ SamtalCallPane: () => null, SamtalCallDetails: () => null, SamtalCallTasks: () => null }));
vi.mock('@/components/estim/samtal-inbox-data', () => ({ SAMTAL_ITEM: 'samtal:', pendingCallThreads: () => [], useSamtalCalls: () => [] }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); fx.drafts = {}; });

// LAZY_INBOX: a conversation's older messages arrive after it is opened, above the ones it started with. The view lands
// at the bottom edge of the reply panel when it opens (and once more on the next animation frame).
describe('ThreadV2 when the newest messages are read after opening', () => {
  async function openThread(loaded = false) {
    // Nothing of the conversation is near the top of the screen, so nothing older is asked for.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 5000, bottom: 5020 } as DOMRect);
    const intoView = vi.spyOn(window.Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    const thread = demoThread();
    const show = (value: Workspace, shown = thread) =>
      <WorkspaceContext.Provider value={value}><ThreadV2 thread={shown} onBack={() => {}} /></WorkspaceContext.Provider>;
    const view = render(show(history(loaded)));
    // The landing asked for on the next animation frame.
    await act(async () => { await new Promise(r => requestAnimationFrame(() => r(null))); });
    return { view, thread, intoView, show };
  }

  it('lands at the bottom again', async () => {
    const { view, intoView, show } = await openThread();
    const landings = intoView.mock.calls.length;
    view.rerender(show(history(true)));
    expect(intoView.mock.calls.length).toBe(landings + 1);
  });

  it('does not when the person has left the bottom meanwhile', async () => {
    const { view, intoView, show } = await openThread();
    // The reply panel is a screen further down than the viewport: the person has scrolled up to read.
    const panel = view.container.querySelector('.v2-ib-reply') as HTMLElement;
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({ top: 5000, bottom: 5300 } as DOMRect);
    await act(async () => { fireEvent.scroll(document); });
    const landings = intoView.mock.calls.length;
    view.rerender(show(history(true)));
    expect(intoView.mock.calls.length).toBe(landings);
  });

  it('never lands again when the messages were already there when the conversation opened', async () => {
    const { view, intoView, show } = await openThread(true);
    const landings = intoView.mock.calls.length;
    view.rerender(show(history(true)));
    expect(intoView.mock.calls.length).toBe(landings);
  });

  it('shows the older messages folded from the first moment they are there, so the landing is on the layout it keeps', async () => {
    const { view, thread, show } = await openThread();
    const conv = view.container.querySelector('.v2-ib-conv .conv') as HTMLElement;
    const before = conv.children.length;
    const removed: Node[] = [];
    const observer = new MutationObserver(records => { for (const r of records) removed.push(...r.removedNodes); });
    observer.observe(conv, { childList: true });
    // Like the page read: 30 messages, oldest first; the newest 20 show and the 10 before them start folded.
    const read = Array.from({ length: 30 }, (_, i) => ({ id: `older-${i}`, from: 'kund' as const, time: `${i}`, text: `Äldre ${i}` }));
    await act(async () => { view.rerender(show(history(true), { ...thread, msgs: read })); });
    observer.disconnect();
    expect(conv.children).toHaveLength(20);
    // Only the messages the conversation opened with were replaced; none of the read ones was shown and then folded.
    expect(removed).toHaveLength(before);
  });
});

// From 1280px the conversation scrolls in a box of its own (v2.css). The view measures against that box, never against
// the window: jsdom's window is 768 px high and the box below ends at 400, so the two can be told apart.
describe('ThreadV2 in a box that scrolls on its own', () => {
  const BOX_END = 400;
  async function openThread(inBox: boolean, loaded = false) {
    // Nothing is near the top of the window or of the box, so nothing older is asked for. The rest of every style
    // stays jsdom's, as far as Testing Library needs it.
    const boxes = new Map<HTMLElement, { top: number; bottom: number }>();
    const computedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation(el => {
      const style = computedStyle(el);
      Object.defineProperty(style, 'overflowY', { value: inBox && el.classList.contains('v2-ib-stack') ? 'auto' : 'visible', configurable: true });
      return style;
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const box = boxes.get(this);
      return box ? { top: box.top, bottom: box.bottom } as DOMRect : { top: 5000, bottom: 5020 } as DOMRect;
    });
    const intoView = vi.spyOn(window.Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    const thread = demoThread();
    const show = (value: Workspace, shown = thread) =>
      <WorkspaceContext.Provider value={value}><ThreadV2 thread={shown} onBack={() => {}} /></WorkspaceContext.Provider>;
    const view = render(show(history(loaded)));
    // The landing asked for on the next animation frame.
    await act(async () => { await new Promise(r => requestAnimationFrame(() => r(null))); });
    const box = view.container.querySelector('.v2-ib-stack') as HTMLElement;
    const panel = view.container.querySelector('.v2-ib-reply') as HTMLElement;
    const band = view.container.querySelector('.v2-ib-band') as HTMLElement;
    boxes.set(box, { top: 0, bottom: BOX_END });
    const panelAt = (top: number, bottom: number) => boxes.set(panel, { top, bottom });
    return { view, thread, intoView, show, box, panel, band, panelAt };
  }

  it('lands at the bottom again, judged by the box and not by the window', async () => {
    const { view, intoView, show, box, panelAt } = await openThread(true);
    // Below the end of the box: the person has scrolled up to read.
    panelAt(420, 760);
    await act(async () => { fireEvent.scroll(box); });
    // Back at the end of the box.
    panelAt(100, 380);
    await act(async () => { fireEvent.scroll(box); });
    const landings = intoView.mock.calls.length;
    view.rerender(show(history(true)));
    expect(intoView.mock.calls.length).toBe(landings + 1);
  });

  it('does not land again while the panel is below the end of the box, although the window still shows it', async () => {
    const { view, intoView, show, box, panelAt } = await openThread(true);
    panelAt(420, 760);
    await act(async () => { fireEvent.scroll(box); });
    const landings = intoView.mock.calls.length;
    view.rerender(show(history(true)));
    expect(intoView.mock.calls.length).toBe(landings);
  });

  it('folds the draft into the bottom bar by the height of the box', async () => {
    const { view, thread, box, panelAt } = await openThread(true);
    fx.drafts[thread.id] = { text: 'Hej!', manual: true };
    // 200 px below the box, past the share of its height where the draft folds; the window reaches further down.
    panelAt(600, 900);
    view.rerender(<WorkspaceContext.Provider value={history(false)}><ThreadV2 thread={thread} onBack={() => {}} /></WorkspaceContext.Provider>);
    await act(async () => { fireEvent.scroll(box); });
    expect(view.getByRole('button', { name: /Svarsutkast/ })).toBeInTheDocument();
  });

  it('folds the header once the box is scrolled, and not when another box scrolls', async () => {
    const { view, box, band } = await openThread(true);
    box.scrollTop = 200;
    await act(async () => { fireEvent.scroll(box); });
    expect(band).toHaveClass('v2-ib-band-compact');
    box.scrollTop = 0;
    await act(async () => { fireEvent.scroll(box); });
    expect(band).not.toHaveClass('v2-ib-band-compact');
    const requests = document.createElement('div');
    view.container.appendChild(requests);
    requests.scrollTop = 500;
    await act(async () => { fireEvent.scroll(requests); });
    expect(band).not.toHaveClass('v2-ib-band-compact');
  });

  // A header 146 px high when it is whole and 87 px when folded (jsdom has no layout).
  function headerHeights(full: number, folded: number) {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('v2-ib-band') ? (this.classList.contains('v2-ib-band-compact') ? folded : full) : 0;
    });
  }

  it('keeps the full height of the folded header in the flow on the page', async () => {
    headerHeights(146, 87);
    const { view, band } = await openThread(false);
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(200);
    await act(async () => { fireEvent.scroll(document); });
    expect(band).toHaveClass('v2-ib-band-compact');
    expect(view.container.querySelector('.v2-ib-detail > [aria-hidden="true"]')).toHaveStyle({ height: '59px' });
  });

  it('needs no placeholder for the folded header in a box: nothing below the header moves there', async () => {
    headerHeights(146, 87);
    const { view, box, band } = await openThread(true);
    box.scrollTop = 200;
    await act(async () => { fireEvent.scroll(box); });
    expect(band).toHaveClass('v2-ib-band-compact');
    expect(view.container.querySelector('.v2-ib-detail > [aria-hidden="true"]')).toBeNull();
  });
});
