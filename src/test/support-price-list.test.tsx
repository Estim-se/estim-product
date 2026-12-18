// Admin Support Mode in the customer's own workspace: the customer's ORIGINAL settings form (company-form.tsx) under
// the support provider. "Lägg till moment" and an edited price are saved with the form's own button and reach the
// audited support function; the customer-side reads the form makes on its own are refused (as the request guard
// does), and the form still works. Synthetic data; the gateway is a fake, no network.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({
  load: vi.fn(), check: vi.fn(), end: vi.fn(), saveCompany: vi.fn(), saveMoment: vi.fn(),
  blocked: vi.fn(async () => { throw new Error('Det här går inte att göra i supportläget.'); }),
}));
vi.mock('@tanstack/react-start', async (importOriginal) => ({ ...await importOriginal<typeof import('@tanstack/react-start')>(), useServerFn: (fn: unknown) => fn }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(async () => {}),
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) => select({ location: { pathname: '/installningar' } }),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock('@/lib/support/support.functions', () => ({
  loadSupportCustomer: fx.load, checkSupportAccess: fx.check, endSupportSession: fx.end,
  supportSaveCompany: fx.saveCompany, supportSaveMoment: fx.saveMoment,
}));
// Everything the form asks the server for on its own acts for the signed-in person's own company: refused in support mode.
vi.mock('@/lib/email-client', () => ({ getEmailConnection: fx.blocked, startEmailConnect: fx.blocked, disconnectEmail: fx.blocked }));
vi.mock('@/lib/channel-autoreply.functions', () => ({ getChannelAutoReply: fx.blocked, saveChannelAutoReply: fx.blocked }));
vi.mock('@/lib/autoreply-price.functions', () => ({ getAutoReplyPrice: fx.blocked, saveAutoReplyPrice: fx.blocked, saveAutoReplyPriceKinds: fx.blocked, getAutoReplyPriceAvailable: fx.blocked }));
vi.mock('@/lib/quote-settings.functions', () => ({ getQuoteProfileSettings: fx.blocked, saveQuoteProfileSettings: fx.blocked }));
vi.mock('@/components/estim/company-logo', () => ({ CompanyLogo: () => <p>Egen logotyp</p> }));
vi.mock('@/components/estim/workspace-provider', async () => ({ useWorkspace: (await import('@/components/estim/workspace-context')).useWorkspace }));
vi.mock('@/lib/new-ui', () => ({ useNewUi: () => false }));

import { CompanyForm } from '@/components/estim/company-form';
import { SupportWorkspaceProvider } from '@/components/estim/support/support-provider';
import { WorkspaceContext, useWorkspace, type Workspace } from '@/components/estim/workspace-context';
import { EstimProvider } from '@/components/estim/store-provider';
import { createRealStore } from '@/lib/real-store';
import { endSupport, startSupport } from '@/lib/support/support-session';

const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const MID = '00000000-0000-4000-8000-0000000000b1';
const workspace = (moments: unknown[]) => ({
  platform: false, role: 'användare',
  company: { id: CUSTOMER, name: 'Kund AB', whatsapp_auto_reply: false, active: true, hourly_rate_ex_vat: 650, travel_fee: 450, signature: 'Hälsningar', reply_to_email: null, settings: [true, true, false, true, true, true, true] },
  profile: { display_name: 'Daniel' },
  threads: [], customers: [], messages: [], quotes: [], drafts: [], moments, audit: [], channels: [], portalChoices: null, questionLists: null, lazy: false,
});
const stored = { id: MID, company_id: CUSTOMER, name: 'Byta uttag', unit: 'st', hours_per_unit: 0.5, material_per_unit_ex_vat: 120, role: 'elektriker', rot_eligible: true, active: true, updated_at: 'u1' };
const ownMutate = vi.fn(async () => ({}));
const own: Workspace = {
  mode: 'real', setMode: () => {}, signedIn: true, loading: false, error: '',
  data: { platform: true, role: 'ägare', company: { id: 'own', name: 'Bygg Demo AB', hourly_rate_ex_vat: 999 }, moments: [], threads: [] } as never,
  realStore: createRealStore(), refresh: vi.fn(async () => undefined), mutate: ownMutate, signOut: vi.fn(async () => {}),
};

// The settings page keys the form on the price list, so it starts over when the workspace has read again.
function Form() {
  const ws = useWorkspace();
  if (!ws.data?.company) return null;
  return <CompanyForm v2 activeSection="Priser" key={ws.data.moments.map(m => m.id).join()} />;
}
function Ai() {
  const ws = useWorkspace();
  return ws.data?.company ? <CompanyForm v2 activeSection="AI" /> : null;
}
const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
  <WorkspaceContext.Provider value={own}><EstimProvider><SupportWorkspaceProvider companyId={CUSTOMER}><Form /></SupportWorkspaceProvider></EstimProvider></WorkspaceContext.Provider>
</QueryClientProvider>);

beforeEach(() => {
  startSupport(CUSTOMER);
  fx.load.mockResolvedValue({ workspace: workspace([stored]), changes: true, channels: false });
  fx.check.mockResolvedValue({ ok: true });
  fx.saveCompany.mockResolvedValue({ ok: true });
  fx.saveMoment.mockResolvedValue({ ok: true, id: MID });
});
afterEach(() => { cleanup(); endSupport(); vi.clearAllMocks(); });

describe('the customer\'s price list in support mode', () => {
  it('adds a new price item through "Lägg till moment" and the form\'s own save', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Lägg till moment' }));
    const names = screen.getAllByLabelText('Namn') as HTMLInputElement[];
    const added = names.find(input => input.value === 'Nytt moment')!;
    fireEvent.change(added, { target: { value: 'Dra kabel' } });
    fx.load.mockResolvedValue({ workspace: workspace([stored, { ...stored, id: '00000000-0000-4000-8000-0000000000b2', name: 'Dra kabel' }]), changes: true, channels: false });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara inställningar' })); });
    await waitFor(() => expect(fx.saveMoment).toHaveBeenCalledTimes(1));
    expect(fx.saveMoment).toHaveBeenCalledWith({ data: { companyId: CUSTOMER, momentId: null, changes: {
      name: { to: 'Dra kabel' }, unit: { to: 'st' }, hours_per_unit: { to: 1 }, material_per_unit_ex_vat: { to: 0 },
      role: { to: 'elektriker' }, rot_eligible: { to: true }, active: { to: true },
    } } });
    // Nothing else changed: no company save, and nothing saved in the admin's own company.
    expect(fx.saveCompany).not.toHaveBeenCalled();
    expect(ownMutate).not.toHaveBeenCalled();
    // The form starts over on the workspace read after the save and shows the saved item.
    await waitFor(() => expect((screen.getAllByLabelText('Namn') as HTMLInputElement[]).map(input => input.value).sort()).toEqual(['Byta uttag', 'Dra kabel']));
    expect(fx.load).toHaveBeenLastCalledWith({ data: { companyId: CUSTOMER, refresh: true } });
  });

  it('changes an existing price and the hourly rate, each with the value the admin saw', async () => {
    mount();
    await screen.findByRole('button', { name: 'Lägg till moment' });
    fireEvent.change(screen.getByLabelText('Material exkl. moms'), { target: { value: '150' } });
    fireEvent.change(screen.getByLabelText('Timpris exkl. moms'), { target: { value: '700' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Spara inställningar' })); });
    await waitFor(() => expect(fx.saveMoment).toHaveBeenCalledTimes(1));
    expect(fx.saveMoment).toHaveBeenCalledWith({ data: { companyId: CUSTOMER, momentId: MID, changes: { material_per_unit_ex_vat: { from: 120, to: 150 } } } });
    expect(fx.saveCompany).toHaveBeenCalledWith({ data: { companyId: CUSTOMER, changes: { hourly_rate_ex_vat: { from: 650, to: 700 } } } });
  });

  it('shows the customer\'s values and never the admin\'s own company or logo', async () => {
    mount();
    await screen.findByRole('button', { name: 'Lägg till moment' });
    expect((screen.getByLabelText('Timpris exkl. moms') as HTMLInputElement).value).toBe('650');
    expect((screen.getByLabelText('Företagsnamn') as HTMLInputElement).value).toBe('Kund AB');
    expect(screen.queryByText('Egen logotyp')).toBeNull();
  });

  it('keeps the owner-only switches locked for the admin, as for every member who is not the owner', async () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WorkspaceContext.Provider value={own}><EstimProvider><SupportWorkspaceProvider companyId={CUSTOMER}><Ai /></SupportWorkspaceProvider></EstimProvider></WorkspaceContext.Provider>
    </QueryClientProvider>);
    const auto = await screen.findByRole('switch', { name: 'AI svarar själv på alla WhatsApp-meddelanden' }) as HTMLButtonElement;
    expect(auto.disabled).toBe(true);
    for (const box of screen.getAllByRole('checkbox', { name: /AI får bifoga dokument ur biblioteket/ }) as HTMLInputElement[]) expect(box.disabled).toBe(true);
  });
});
