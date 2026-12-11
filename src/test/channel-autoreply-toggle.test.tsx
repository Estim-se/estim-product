import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const f = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn(), refresh: vi.fn(), toast: vi.fn() }));
vi.mock('@tanstack/react-start', async (importOriginal) => ({ ...await importOriginal<typeof import('@tanstack/react-start')>(), useServerFn: (fn: unknown) => fn }));
vi.mock('@/lib/channel-autoreply-thread.functions', () => ({ getThreadChannelAutoReply: f.read, setThreadChannelAutoReply: f.save }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'real', data: { company: { id: 'company' } }, refresh: f.refresh }) }));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ actions: { toast: f.toast } }) }));
import { ChannelAutoReplyToggle } from '@/components/estim/channel-autoreply-toggle';

let client: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  f.save.mockResolvedValue({ active: true }); f.refresh.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); client.clear(); });
function mount() {
  return render(<QueryClientProvider client={client}><ChannelAutoReplyToggle threadId="thread" supported fallback={<span>Legacy</span>} /></QueryClientProvider>);
}
describe('conversation auto-reply toggle', () => {
  it('a member cannot turn on with company auto-reply off and is told to ask the owner', async () => {
    f.read.mockResolvedValue({ enabled: true, active: false, mode: 'off', isOwner: false }); mount();
    const toggle = await screen.findByRole('switch');
    await waitFor(() => expect(toggle.getAttribute('aria-disabled')).toBe('true'));
    fireEvent.click(toggle);
    expect(f.save).not.toHaveBeenCalled();
    expect(f.toast).not.toHaveBeenCalled();
  });
  it('an owner can turn on with company auto-reply off', async () => {
    f.read.mockResolvedValue({ enabled: true, active: false, mode: 'off', isOwner: true }); mount();
    const toggle = await screen.findByRole('switch');
    await waitFor(() => expect(toggle.hasAttribute('disabled')).toBe(false)); fireEvent.click(toggle);
    await waitFor(() => expect(f.save).toHaveBeenCalledWith({ data: { threadId: 'thread', active: true } }));
    await waitFor(() => expect(f.refresh).toHaveBeenCalledTimes(1));
  });
  it('a member cannot turn off an active conversation and sees the ask-an-owner text', async () => {
    f.read.mockResolvedValue({ enabled: true, active: true, mode: 'always', isOwner: false }); mount();
    const toggle = await screen.findByRole('switch');
    await waitFor(() => expect(toggle.getAttribute('aria-disabled')).toBe('true'));
    expect(toggle.hasAttribute('disabled')).toBe(true);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    expect(f.save).not.toHaveBeenCalled();
    expect(screen.getByText('Be ägaren slå på autosvar i inställningarna')).toBeDefined();
  });
  it('an owner can turn off an active conversation', async () => {
    f.read.mockResolvedValue({ enabled: true, active: true, mode: 'always', isOwner: true }); mount();
    const toggle = await screen.findByRole('switch');
    await waitFor(() => expect(toggle.hasAttribute('disabled')).toBe(false)); fireEvent.click(toggle);
    await waitFor(() => expect(f.save).toHaveBeenCalledWith({ data: { threadId: 'thread', active: false } }));
  });
  it('a rejected save does not show successful activation', async () => {
    f.read.mockResolvedValue({ enabled: true, active: false, mode: 'always', isOwner: true });
    f.save.mockRejectedValue(new Error('Autosvaret kunde inte sparas.')); mount();
    const toggle = await screen.findByRole('switch');
    await waitFor(() => expect(toggle.hasAttribute('disabled')).toBe(false)); fireEvent.click(toggle);
    await waitFor(() => expect(f.toast).toHaveBeenCalledTimes(1));
    expect(f.refresh).not.toHaveBeenCalled();
  });
});