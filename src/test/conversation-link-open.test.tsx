// "Öppna i inkorgen" in a mail opens a new tab: the workspace starts in its start state (demo, loading) and only then
// becomes the person's own. The linked conversation must open once it is there (plan item 17).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

const ID = '0b5f8a52-3c1d-4e8f-9a6b-1d2e3f4a5b6c';
const OTHER = '1b5f8a52-3c1d-4e8f-9a6b-1d2e3f4a5b6c';
type Ws = { mode: 'demo' | 'real'; loading: boolean; signedIn: boolean; error: string; data: { threads: { id: string }[] } | null };
const fx = vi.hoisted(() => ({
  ws: null as unknown as Ws,
  threads: [] as { id: string }[],
  select: null as unknown as ReturnType<typeof vi.fn>,
  navigate: null as unknown as ReturnType<typeof vi.fn>,
}));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => fx.navigate }));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ state: { threads: fx.threads }, actions: { select: fx.select } }) }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => fx.ws }));

import { useConversationLink } from '@/components/estim/conversation-link';

function Probe({ id }: { id: string }) { return <p>{useConversationLink(id) ? 'klar' : 'väntar'}</p>; }
const start: Ws = { mode: 'demo', loading: true, signedIn: false, error: '', data: null };

beforeEach(() => { fx.ws = { ...start }; fx.threads = [{ id: 'lind' }]; fx.select = vi.fn(); fx.navigate = vi.fn(); });
afterEach(() => { cleanup(); sessionStorage.clear(); });

describe('a conversation link opened in a new tab', () => {
  it('waits while the session is read and opens the conversation once the workspace has it', () => {
    const view = render(<Probe id={ID} />);
    expect(view.container.textContent).toBe('väntar');
    expect(fx.navigate).not.toHaveBeenCalled();

    fx.ws = { ...start, mode: 'real', signedIn: true };
    view.rerender(<Probe id={ID} />);
    expect(view.container.textContent).toBe('väntar');

    // The customer has several conversations; the linked one is not the first.
    fx.ws = { mode: 'real', loading: false, signedIn: true, error: '', data: { threads: [{ id: OTHER }, { id: ID }] } };
    fx.threads = [{ id: OTHER }, { id: ID }];
    view.rerender(<Probe id={ID} />);
    expect(fx.select).toHaveBeenCalledTimes(1);
    expect(fx.select).toHaveBeenCalledWith(ID);
    expect(view.container.textContent).toBe('klar');
    expect(fx.navigate).toHaveBeenCalledWith({ to: '/inkorg', search: {}, replace: true });
  });

  it('opens Inkorgen without a conversation when the id is not in the workspace', () => {
    fx.ws = { mode: 'real', loading: false, signedIn: true, error: '', data: { threads: [{ id: OTHER }] } };
    fx.threads = [{ id: OTHER }];
    const view = render(<Probe id={ID} />);
    expect(fx.select).not.toHaveBeenCalled();
    expect(view.container.textContent).toBe('klar');
  });

  it('remembers the link for after sign-in when nobody is signed in', () => {
    fx.ws = { ...start, loading: false };
    render(<Probe id={ID} />);
    expect(fx.select).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('estim:open-conversation')).toContain(ID);
  });
});
