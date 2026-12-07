import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { CompanyForm } from '@/components/estim/company-form';

// Keep createMiddleware and createServerFn: the form's AI settings import the auto-reply server functions, which build their middleware when loaded.
vi.mock('@tanstack/react-start', async (importOriginal) => ({ ...await importOriginal<typeof import('@tanstack/react-start')>(), useServerFn: (fn: unknown) => fn }));
vi.mock('@/components/estim/company-logo', () => ({ CompanyLogo: () => null }));
vi.mock('@/components/estim/company-auto-reply', () => ({ CompanyAutoReply: () => null }));
const moment = (id: string, name: string) => ({ id, name, unit: 'st', hours_per_unit: 0.5, material_per_unit_ex_vat: 120, role: 'elektriker', rot_eligible: true, active: true, updated_at: '' });
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({
  data: { company: { id: 'company-a', name: 'Testbolaget', signature: '', reply_to_email: '', hourly_rate_ex_vat: 650, travel_fee: 450, settings: [true, true, false, true, true, true, false] }, profile: { display_name: 'Anna' }, moments: [moment('a', 'Byte till jordat uttag'), moment('b', 'Installation spotlight')], channels: [], role: 'ägare' },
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
});
