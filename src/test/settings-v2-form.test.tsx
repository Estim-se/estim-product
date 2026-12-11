import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { CompanyForm } from '@/components/estim/company-form';

// Keep createMiddleware and createServerFn: the form's AI settings import the auto-reply server functions, which build their middleware when loaded.
vi.mock('@tanstack/react-start', async (importOriginal) => ({ ...await importOriginal<typeof import('@tanstack/react-start')>(), useServerFn: (fn: unknown) => fn }));
vi.mock('@/components/estim/company-logo', () => ({ CompanyLogo: () => null }));
vi.mock('@/components/estim/company-auto-reply', () => ({ CompanyAutoReply: () => null }));
const moment = (id: string, name: string, active = true) => ({ id, name, unit: 'st', hours_per_unit: 0.5, material_per_unit_ex_vat: 120, role: 'elektriker', rot_eligible: true, active, updated_at: '' });
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({
  data: { company: { id: 'company-a', name: 'Testbolaget', signature: '', reply_to_email: '', hourly_rate_ex_vat: 650, travel_fee: 450, settings: [true, true, false, true, true, true, false] }, profile: { display_name: 'Anna' }, moments: [moment('a', 'Byte till jordat uttag'), moment('b', 'Installation spotlight'), moment('c', 'Gammal spotlight', false)], channels: [], role: 'ägare' },
  mutate: vi.fn(), refresh: vi.fn(),
}) }));
afterEach(cleanup);
// CompanyForm reads the connected mailbox with useQuery, so it needs a client like the app has.
const renderForm = (props: ComponentProps<typeof CompanyForm>) => render(<QueryClientProvider client={new QueryClient()}><CompanyForm {...props} /></QueryClientProvider>);

describe('Företaget with the new look', () => {
  it('filters arbetsmoment by the search text', () => {
    const view = renderForm({ v2: true, activeSection: 'Priser' });
    const rows = () => Array.from(view.getByRole('list', { name: 'Arbetsmoment' }).querySelectorAll('li')).filter(li => !li.hidden);
    expect(rows()).toHaveLength(2);
    fireEvent.change(view.getByLabelText('Sök arbetsmoment'), { target: { value: 'spot' } });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.textContent).toContain('Installation spotlight');
  });
  it('shows the save bar only after a change', () => {
    const view = renderForm({ v2: true, activeSection: 'Priser' });
    const bar = view.container.querySelector<HTMLElement>('.settings-save');
    expect(bar?.hidden).toBe(true);
    expect(view.queryByRole('button', { name: 'Spara inställningar', hidden: true })).toBeNull();
    fireEvent.change(view.getByLabelText('Timpris exkl. moms'), { target: { value: '720' } });
    expect(bar?.hidden).toBe(false);
    expect(view.getByRole('button', { name: 'Spara inställningar' })).toBeDefined();
    expect(view.getByText('Du har osparade ändringar.')).toBeDefined();
  });
  it('keeps switched-off arbetsmoment under their own collapsed row, in both looks', () => {
    const view = renderForm({ v2: true, activeSection: 'Priser' });
    const main = view.getByRole('list', { name: 'Arbetsmoment' });
    expect(main.textContent).not.toContain('Gammal spotlight');
    const toggle = view.getByRole('button', { name: 'Avstängda moment (1)' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(view.queryByRole('list', { name: 'Avstängda moment' })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(view.getByRole('list', { name: 'Avstängda moment' }).textContent).toContain('Gammal spotlight · inaktiv');
    fireEvent.click(toggle);
    // A search finds switched-off items too and opens the row; no match hides it.
    fireEvent.change(view.getByLabelText('Sök arbetsmoment'), { target: { value: 'gammal' } });
    expect(view.getByRole('list', { name: 'Avstängda moment' }).textContent).toContain('Gammal spotlight');
    fireEvent.change(view.getByLabelText('Sök arbetsmoment'), { target: { value: 'jordat' } });
    expect(view.queryByRole('button', { name: /Avstängda moment/ })).toBeNull();
    cleanup();
    const old = renderForm({ activeSection: 'Priser' });
    const group = old.getByText('Avstängda moment (1)').closest('details');
    expect(group?.open).toBe(false);
    expect(group?.textContent).toContain('Gammal spotlight');
    expect(old.getAllByText('Byte till jordat uttag')[0]?.closest('.settings-moment-off')).toBeNull();
  });
  it('leaves an item unticked now in the list until it is saved', () => {
    const view = renderForm({ v2: true, activeSection: 'Priser' });
    const main = view.getByRole('list', { name: 'Arbetsmoment' });
    const box = main.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1];
    if (!box) throw new Error('Missing Aktiv');
    fireEvent.click(box);
    expect(main.textContent).toContain('Byte till jordat uttag · inaktiv');
    expect(view.getByRole('button', { name: 'Avstängda moment (1)' })).toBeDefined();
  });
});
