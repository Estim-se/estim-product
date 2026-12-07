import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { initialThreads } from '@/data/inbox';
import { Conversation } from '@/components/estim/conversation';
import { QuoteConversation } from '@/components/estim/v2/quote-conversation';
import { WorkspaceContext } from '@/components/estim/workspace-context';
import { demoThread, history, scrollable } from './helpers/lazy-history';

vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { drafts: {} } }) }));
vi.mock('@/components/estim/message', () => ({ Message: () => null }));
vi.mock('@/components/estim/status-card', () => ({ StatusCard: () => null }));
vi.mock('@/components/estim/composer', () => ({ Composer: () => null }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('contained conversation scrolling', () => {
  it('does not jump on incoming messages while reading older messages', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const thread = initialThreads()[0];
    if (!thread) throw new Error('Missing demo thread');
    const view = render(<Conversation thread={thread} contained />);
    const region = view.getByRole('region', { name: 'Meddelanden' });
    Object.defineProperties(region, { clientHeight: { value: 400 }, scrollHeight: { value: 1400 } });
    region.scrollTop = 200;
    fireEvent.scroll(region);
    const next = { ...thread, msgs: [...thread.msgs, { from: 'kund', time: '12:01', text: 'Nytt svar' }] };
    view.rerender(<Conversation thread={next} contained />);
    await waitFor(() => expect(region.scrollTop).toBe(200));
    fireEvent.click(view.getByRole('button', { name: 'Nytt meddelande, gå till senaste meddelandet' }));
    expect(region.scrollTop).toBe(1400);
    region.scrollTop = 1000;
    fireEvent.scroll(region);
    view.rerender(<Conversation thread={{ ...next, msgs: [...next.msgs, { from: 'kund', time: '12:02', text: 'Ännu ett svar' }] }} contained />);
    await waitFor(() => expect(region.scrollTop).toBe(1400));
    expect(view.queryByRole('button')).toBeNull();
  });
  it('offers a jump to the end only after scrolling well above it', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const thread = initialThreads()[0];
    if (!thread) throw new Error('Missing demo thread');
    const view = render(<Conversation thread={thread} contained />);
    const region = view.getByRole('region', { name: 'Meddelanden' });
    Object.defineProperties(region, { clientHeight: { value: 400 }, scrollHeight: { value: 1400 } });
    region.scrollTop = 900;
    fireEvent.scroll(region);
    expect(view.queryByRole('button', { name: 'Till slutet av konversationen' })).toBeNull();
    region.scrollTop = 200;
    fireEvent.scroll(region);
    fireEvent.click(view.getByRole('button', { name: 'Till slutet av konversationen' }));
    expect(region.scrollTop).toBe(1400);
  });
});

// LAZY_INBOX: a conversation's older messages arrive after it is opened, above the ones it started with.
describe('the newest messages read after the conversation opened', () => {
  function openThread() {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const thread = demoThread();
    const view = render(<WorkspaceContext.Provider value={history(false)}><Conversation thread={thread} contained /></WorkspaceContext.Provider>);
    const region = view.getByRole('region', { name: 'Meddelanden' });
    const box = scrollable(region);
    const arrives = () => view.rerender(<WorkspaceContext.Provider value={history(true)}><Conversation thread={thread} contained /></WorkspaceContext.Provider>);
    return { view, region, box, arrives };
  }

  it('leave the view at the bottom of the conversation', () => {
    const { region, box, arrives } = openThread();
    region.scrollTop = 900;
    box.grows();
    arrives();
    expect(region.scrollTop).toBe(1400);
  });

  it('leave the view where the person scrolled up to instead, and offer the way down', () => {
    const { view, region, box, arrives } = openThread();
    region.scrollTop = 200;
    fireEvent.scroll(region);
    box.grows();
    arrives();
    expect(region.scrollTop).toBe(200);
    expect(view.getByRole('button', { name: 'Nytt meddelande, gå till senaste meddelandet' })).toBeInTheDocument();
  });

  it('move nothing when the messages were already there when the conversation opened', () => {
    const thread = demoThread();
    const view = render(<WorkspaceContext.Provider value={history(true)}><Conversation thread={thread} contained /></WorkspaceContext.Provider>);
    const region = view.getByRole('region', { name: 'Meddelanden' });
    const box = scrollable(region);
    region.scrollTop = 200;
    box.grows();
    view.rerender(<WorkspaceContext.Provider value={history(true)}><Conversation thread={thread} contained /></WorkspaceContext.Provider>);
    expect(region.scrollTop).toBe(200);
    expect(view.queryByRole('button', { name: 'Nytt meddelande, gå till senaste meddelandet' })).toBeNull();
  });

  it('leave the conversation beside a quote at its end', () => {
    const thread = demoThread();
    const view = render(<WorkspaceContext.Provider value={history(false)}><QuoteConversation thread={thread} onClose={() => {}} /></WorkspaceContext.Provider>);
    const list = view.container.querySelector<HTMLElement>('.v2-quote-conv-b');
    if (!list) throw new Error('Missing conversation list');
    const box = scrollable(list);
    list.scrollTop = 900;
    box.grows();
    view.rerender(<WorkspaceContext.Provider value={history(true)}><QuoteConversation thread={thread} onClose={() => {}} /></WorkspaceContext.Provider>);
    expect(list.scrollTop).toBe(1400);
  });
});