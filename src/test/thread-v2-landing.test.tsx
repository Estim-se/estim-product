import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { ThreadV2 } from '@/components/estim/v2/inbox-v2';
import { WorkspaceContext, type Workspace } from '@/components/estim/workspace-context';
import { demoThread, history } from './helpers/lazy-history';

vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { drafts: {} }, actions: {} }) }));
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
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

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
