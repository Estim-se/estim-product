import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { draftUploadPath, isAllowedUpload } from '@/lib/draft-attachments';
import { manualAttachmentFilename, safeCompanyPath } from '../../supabase/functions/_shared/manual-attachments';

const f = vi.hoisted(() => ({ read: vi.fn(), add: vi.fn(), prepare: vi.fn(), confirm: vi.fn(), remove: vi.fn(), toast: vi.fn(), upload: vi.fn() }));
vi.mock('@tanstack/react-start', async (importOriginal) => ({ ...await importOriginal<typeof import('@tanstack/react-start')>(), useServerFn: (fn: unknown) => fn }));
vi.mock('@/lib/draft-attachments.functions', () => ({ getDraftAttachments: f.read, addLibraryAttachment: f.add, prepareDraftUpload: f.prepare, confirmDraftUpload: f.confirm, removeDraftAttachment: f.remove }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { storage: { from: () => ({ upload: f.upload }) } } }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'real', data: { company: { id: 'c1' } } }) }));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ actions: { toast: f.toast } }) }));
import { DraftAttachments } from '@/components/estim/draft-attachments';

const T = '33333333-3333-4333-8333-333333333333';
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const mount = (channel = 'email') => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DraftAttachments threadId={T} channel={channel} /></QueryClientProvider>);

describe('upload rules', () => {
  it('allows PDF, images, Word and Excel up to 10 MB', () => {
    expect(isAllowedUpload('application/pdf', 1000)).toBe(true);
    expect(isAllowedUpload('image/heic', 10 * 1024 * 1024)).toBe(true);
    expect(isAllowedUpload('application/pdf', 10 * 1024 * 1024 + 1)).toBe(false);
    expect(isAllowedUpload('application/x-msdownload', 10)).toBe(false);
    expect(isAllowedUpload('application/pdf', 0)).toBe(false);
  });
  it('stores uploads under the company and thread with an ASCII name', () => {
    expect(draftUploadPath('c1', T, 'r1', 'Offert åäö (1).PDF', 'application/pdf')).toBe(`c1/${T}/r1/Offert-aao-1.pdf`);
    expect(draftUploadPath('c1', T, 'r1', '...', 'image/png')).toBe(`c1/${T}/r1/bilaga.png`);
  });
  it('sends a readable name with the right extension and refuses paths outside the company', () => {
    expect(manualAttachmentFilename({ id: 'a', kind: 'upload', filePath: 'c1/t/r/x.pdf', fileName: 'Offert: Anna/Berg', mime: 'application/pdf', state: 'reserved' })).toBe('Offert Anna Berg.pdf');
    expect(safeCompanyPath('c1', 'c1/t/r/x.pdf')).toBe(true);
    expect(safeCompanyPath('c1', 'c2/t/r/x.pdf')).toBe(false);
    expect(safeCompanyPath('c1', 'c1/../c2/x.pdf')).toBe(false);
  });
});

describe('attach on a draft', () => {
  it('shows nothing while the flag is off', async () => {
    f.read.mockResolvedValue({ enabled: false });
    const view = mount();
    await waitFor(() => expect(f.read).toHaveBeenCalled());
    expect(view.container.innerHTML).toBe('');
  });
  it('shows nothing for channels that cannot carry attachments', () => {
    f.read.mockResolvedValue({ enabled: true, items: [], library: [] });
    const view = mount('sms');
    expect(view.container.innerHTML).toBe('');
    expect(f.read).not.toHaveBeenCalled();
  });
  it('lists attachments and removes one', async () => {
    f.read.mockResolvedValue({ enabled: true, items: [{ id: 'a1', kind: 'upload', documentId: null, name: 'Ritning.pdf', mime: 'application/pdf', size: 10 }], library: [] });
    f.remove.mockResolvedValue({ ok: true });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Ta bort Ritning.pdf' }));
    await waitFor(() => expect(f.remove).toHaveBeenCalledWith({ data: { id: 'a1' } }));
  });
  it('uploads a chosen file, then registers it', async () => {
    f.read.mockResolvedValue({ enabled: true, items: [], library: [] });
    f.prepare.mockResolvedValue({ path: `c1/${T}/r1/offert.pdf` }); f.upload.mockResolvedValue({ error: null }); f.confirm.mockResolvedValue({ ok: true });
    mount();
    const input = await screen.findByLabelText('Välj fil att bifoga');
    const file = new File(['%PDF'], 'Offert.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(f.confirm).toHaveBeenCalledWith({ data: { threadId: T, path: `c1/${T}/r1/offert.pdf`, fileName: 'Offert.pdf', mime: 'application/pdf', size: 4 } }));
    expect(f.upload).toHaveBeenCalledWith(`c1/${T}/r1/offert.pdf`, file, { contentType: 'application/pdf', upsert: false });
  });
  it('does not upload the same file twice on one draft', async () => {
    f.read.mockResolvedValue({ enabled: true, items: [{ id: 'a1', kind: 'upload', documentId: null, name: 'Offert.pdf', mime: 'application/pdf', size: 4 }], library: [] });
    mount();
    fireEvent.change(await screen.findByLabelText('Välj fil att bifoga'), { target: { files: [new File(['%PDF'], 'Offert.pdf', { type: 'application/pdf' })] } });
    expect(f.toast).toHaveBeenCalledWith('Filen är redan bifogad.');
    expect(f.prepare).not.toHaveBeenCalled();
  });
  it('refuses a file type that cannot be sent, without uploading', async () => {
    f.read.mockResolvedValue({ enabled: true, items: [], library: [] });
    mount();
    fireEvent.change(await screen.findByLabelText('Välj fil att bifoga'), { target: { files: [new File(['x'], 'virus.exe', { type: 'application/x-msdownload' })] } });
    expect(f.toast).toHaveBeenCalledWith(expect.stringContaining('PDF'));
    expect(f.prepare).not.toHaveBeenCalled();
  });
});
