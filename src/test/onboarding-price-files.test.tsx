import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Inställningar > Priser: staged onboarding price files open the existing price import and are marked after saving.
const fx = vi.hoisted(() => ({ list: vi.fn(), mark: vi.fn(), remove: vi.fn(), download: vi.fn(), upload: vi.fn(), rpc: vi.fn(), extract: vi.fn(), refresh: vi.fn() }));
vi.mock('@tanstack/react-start', () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock('@/lib/onboarding.functions', () => ({ listOnboardingPriceFiles: fx.list, markOnboardingPriceFilesHandled: fx.mark, removeOnboardingPriceFile: fx.remove }));
vi.mock('@/lib/ai-client', () => ({ extractPrices: fx.extract }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: fx.rpc, storage: { from: () => ({ download: fx.download, upload: fx.upload }) } } }));
vi.mock('@/components/estim/workspace-provider', () => ({
  useWorkspace: () => ({ signedIn: true, mode: 'real', refresh: fx.refresh, data: { role: 'användare', moments: [], company: { id: 'c1', name: 'Elfirma Norr AB', hourly_rate_ex_vat: 650 } } }),
}));

import { OnboardingPrices } from '@/components/estim/onboarding-price-files';

const PATH = 'c1/onboarding/0190f000-0000-7000-8000-000000000000-faktura.pdf';
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('staged onboarding price files', () => {
  it('Granska preloads the stored file into the import review; saving marks it handled', async () => {
    fx.list.mockResolvedValue([{ id: 'f1', file_name: 'faktura.pdf', path: PATH }]);
    fx.download.mockResolvedValue({ data: new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])], { type: 'application/pdf' }), error: null });
    fx.extract.mockResolvedValue({ items: [{ description: 'Byte av vägguttag', quantity: 1, unit: 'st', unit_price_ex_vat: 450, typ: 'arbete', role: null, rot: true, source: { file: 'faktura.pdf', page: 1, row: 2 }, date: null }] });
    fx.rpc.mockResolvedValue({ data: 1, error: null });
    fx.mark.mockResolvedValue({ handled: 1 });
    const view = wrap(<OnboardingPrices />);
    expect(await view.findByRole('heading', { name: 'Prisfiler från uppstarten' })).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Granska' }));
    expect(await view.findByRole('heading', { name: 'Hittade rader' })).toBeDefined();
    expect(fx.download).toHaveBeenCalledWith(PATH);
    expect(fx.upload).not.toHaveBeenCalled();
    expect(fx.mark).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole('button', { name: 'Spara prislista' }));
    await waitFor(() => expect(fx.mark).toHaveBeenCalledWith({ data: { ids: ['f1'] } }));
    expect(fx.rpc).toHaveBeenCalledWith('estim_import_prices', expect.anything());
  });

  it('a failed save leaves the file unmarked', async () => {
    fx.list.mockResolvedValue([{ id: 'f1', file_name: 'faktura.pdf', path: PATH }]);
    fx.download.mockResolvedValue({ data: new Blob([new Uint8Array([1])], { type: 'application/pdf' }), error: null });
    fx.extract.mockResolvedValue({ items: [{ description: 'Byte av vägguttag', quantity: 1, unit: 'st', unit_price_ex_vat: 450, typ: 'arbete', role: null, rot: true, source: { file: 'faktura.pdf', page: 1, row: 2 }, date: null }] });
    fx.rpc.mockResolvedValue({ data: null, error: { message: 'x' } });
    const view = wrap(<OnboardingPrices />);
    fireEvent.click(await view.findByRole('button', { name: 'Granska' }));
    fireEvent.click(await view.findByRole('button', { name: 'Spara prislista' }));
    expect(await view.findByText(/Kunde inte spara prislistan/)).toBeDefined();
    expect(fx.mark).not.toHaveBeenCalled();
  });

  it('Ta bort removes an unwanted staged price file', async () => {
    fx.list.mockResolvedValue([{ id: 'f1', file_name: 'test.pdf', path: PATH }]);
    fx.remove.mockResolvedValue({ ok: true });
    const view = wrap(<OnboardingPrices />);
    fireEvent.click(await view.findByRole('button', { name: 'Ta bort test.pdf' }));
    await waitFor(() => expect(fx.remove).toHaveBeenCalledWith({ data: { fileId: 'f1' } }));
  });
});
