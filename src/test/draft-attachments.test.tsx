import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DRAFT_UPLOAD_ACCEPT, draftUploadPath, fileSha256, isAllowedUpload, isSendableLibraryFile, nextFreeName, overLimits, uploadConflict, uploadMime, type DraftAttachmentItem } from '@/lib/draft-attachments';
import { manualAttachmentFilename, safeCompanyPath } from '../../supabase/functions/_shared/manual-attachments';

const f = vi.hoisted(() => ({ read: vi.fn(), add: vi.fn(), prepare: vi.fn(), confirm: vi.fn(), remove: vi.fn(), toast: vi.fn(), upload: vi.fn(), sent: vi.fn(), open: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, search, className }: { children?: React.ReactNode; to: string; search?: Record<string, string>; className?: string }) => {
    const qs = search ? new URLSearchParams(search).toString() : '';
    return <a href={qs ? `${to}?${qs}` : to} className={className}>{children}</a>;
  },
}));
vi.mock('@tanstack/react-start', async (importOriginal) => ({ ...await importOriginal<typeof import('@tanstack/react-start')>(), useServerFn: (fn: unknown) => fn }));
vi.mock('@/lib/draft-attachments.functions', () => ({ getDraftAttachments: f.read, addLibraryAttachment: f.add, prepareDraftUpload: f.prepare, confirmDraftUpload: f.confirm, removeDraftAttachment: f.remove, getSentAttachments: f.sent, openSentAttachment: f.open }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { storage: { from: () => ({ upload: f.upload }) } } }));
vi.mock('@/components/estim/workspace-provider', () => ({ useWorkspace: () => ({ mode: 'real', data: { company: { id: 'c1' } } }) }));
vi.mock('@/components/estim/store-provider', () => ({ useEstim: () => ({ actions: { toast: f.toast } }) }));
import { DraftAttachments } from '@/components/estim/draft-attachments';
import { SentAttachments } from '@/components/estim/sent-attachments';

const T = '33333333-3333-4333-8333-333333333333', T2 = '44444444-4444-4444-8444-444444444444';
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const mount = (channel = 'email') => render(<QueryClientProvider client={client()}><DraftAttachments threadId={T} channel={channel} /></QueryClientProvider>);
const item = (over: Partial<DraftAttachmentItem> = {}): DraftAttachmentItem => ({ id: 'a1', kind: 'upload', documentId: null, name: 'Offert.pdf', mime: 'application/pdf', size: 4, sha256: 'a'.repeat(64), ...over });
const pdf = (name = 'Offert.pdf', body = '%PDF') => new File([body], name, { type: 'application/pdf' });
const choose = async (file: File) => fireEvent.change(await screen.findByLabelText('Välj fil att bifoga'), { target: { files: [file] } });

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
  it('recognises the same content whatever its name, and a name clash with other content', async () => {
    const sha = await fileSha256(pdf());
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
    expect(await fileSha256(pdf('Annat.pdf'))).toBe(sha);
    expect(await fileSha256(pdf('Offert.pdf', '%PDF2'))).not.toBe(sha);
    const items = [item({ sha256: sha })];
    expect(uploadConflict(items, 'Kopia.pdf', sha)?.kind).toBe('duplicate');
    expect(uploadConflict(items, ' offert.PDF', 'b'.repeat(64))?.kind).toBe('same-name');
    expect(uploadConflict(items, 'Ritning.pdf', 'b'.repeat(64))).toBeNull();
  });
  it('suggests the next free name with a number', () => {
    expect(nextFreeName('Offert.pdf', ['Offert.pdf'])).toBe('Offert (1).pdf');
    expect(nextFreeName('Offert.pdf', ['Offert.pdf', 'offert (1).pdf'])).toBe('Offert (2).pdf');
    expect(nextFreeName('Offert (1).pdf', ['Offert (1).pdf'])).toBe('Offert (2).pdf');
    expect(nextFreeName('Ritning', ['Ritning'])).toBe('Ritning (1)');
  });
  it('warns when a draft is over the send limits, e.g. after a merge', () => {
    expect(overLimits([item()])).toBe(false);
    expect(overLimits(Array.from({ length: 6 }, (_, i) => item({ id: `a${i}` })))).toBe(true);
    expect(overLimits([item({ size: 6 * 1024 * 1024 }), item({ id: 'a2', size: 5 * 1024 * 1024 })])).toBe(true);
  });
  it('takes the type from the extension when the browser reports none', () => {
    expect(uploadMime({ type: '', name: 'IMG_1234.HEIC' })).toBe('image/heic');
    expect(uploadMime({ type: 'application/octet-stream', name: 'Kalkyl.xlsx' })).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(uploadMime({ type: '', name: 'bild.jpeg' })).toBe('image/jpeg');
    expect(uploadMime({ type: 'application/pdf', name: 'x.heic' })).toBe('application/pdf');
    expect(uploadMime({ type: '', name: 'program.exe' })).toBe('');
    expect(DRAFT_UPLOAD_ACCEPT).toContain('.heic');
  });
  it('offers only library documents every channel can send', () => {
    expect(['a.pdf', 'b.JPG', 'c.jpeg', 'd.png', 'e.webp', 'f.heic'].every(isSendableLibraryFile)).toBe(true);
    expect(['logo.gif', 'ritning.svg', 'scan.tiff', 'utan-andelse'].some(isSendableLibraryFile)).toBe(false);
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
    await waitFor(() => expect(f.confirm).toHaveBeenCalledWith({ data: { threadId: T, path: `c1/${T}/r1/offert.pdf`, fileName: 'Offert.pdf', mime: 'application/pdf', size: 4, sha256: expect.stringMatching(/^[0-9a-f]{64}$/), replaceId: null } }));
    expect(f.upload).toHaveBeenCalledWith(`c1/${T}/r1/offert.pdf`, file, { contentType: 'application/pdf', upsert: false });
  });
  it('does not upload the same content twice on one draft, whatever it is called', async () => {
    f.read.mockResolvedValue({ enabled: true, items: [item({ name: 'Offert maj.pdf', sha256: await fileSha256(pdf()) })], library: [] });
    mount();
    await choose(pdf('Kopia.pdf'));
    await waitFor(() => expect(f.toast).toHaveBeenCalledWith('Filen är redan bifogad som Offert maj.pdf.'));
    expect(f.prepare).not.toHaveBeenCalled();
  });
  it('replaces an attachment with the same name but other content', async () => {
    f.read.mockResolvedValue({ enabled: true, items: [item({ sha256: 'b'.repeat(64) })], library: [] });
    f.prepare.mockResolvedValue({ path: `c1/${T}/r2/offert.pdf` }); f.upload.mockResolvedValue({ error: null }); f.confirm.mockResolvedValue({ ok: true });
    mount();
    await choose(pdf());
    fireEvent.click(await screen.findByRole('button', { name: 'Ersätt' }));
    await waitFor(() => expect(f.confirm).toHaveBeenCalledWith({ data: expect.objectContaining({ fileName: 'Offert.pdf', replaceId: 'a1' }) }));
  });
  it('keeps both under a numbered name the person can change', async () => {
    f.read.mockResolvedValue({ enabled: true, items: [item({ sha256: 'b'.repeat(64) })], library: [] });
    f.prepare.mockResolvedValue({ path: `c1/${T}/r2/offert.pdf` }); f.upload.mockResolvedValue({ error: null }); f.confirm.mockResolvedValue({ ok: true });
    mount();
    await choose(pdf());
    fireEvent.click(await screen.findByRole('button', { name: 'Behåll båda' }));
    const name = await screen.findByLabelText('Namn på den nya bilagan') as HTMLInputElement;
    expect(name.value).toBe('Offert (1).pdf');
    fireEvent.change(name, { target: { value: 'offert.pdf' } });
    expect((screen.getByRole('button', { name: 'Spara' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(name, { target: { value: 'Offert reviderad.pdf' } });
    fireEvent.click(screen.getByRole('button', { name: 'Spara' }));
    await waitFor(() => expect(f.confirm).toHaveBeenCalledWith({ data: expect.objectContaining({ fileName: 'Offert reviderad.pdf', replaceId: null }) }));
    expect(f.prepare).toHaveBeenCalledWith({ data: expect.objectContaining({ fileName: 'Offert reviderad.pdf' }) });
  });
  it('uploads a HEIC file the browser gives no type, with the type from its extension', async () => {
    f.read.mockResolvedValue({ enabled: true, items: [], library: [] });
    f.prepare.mockResolvedValue({ path: `c1/${T}/r1/img.heic` }); f.upload.mockResolvedValue({ error: null }); f.confirm.mockResolvedValue({ ok: true });
    mount();
    const file = new File(['heic'], 'IMG_1234.HEIC', { type: '' });
    await choose(file);
    await waitFor(() => expect(f.confirm).toHaveBeenCalledWith({ data: expect.objectContaining({ mime: 'image/heic' }) }));
    expect(f.upload).toHaveBeenCalledWith(`c1/${T}/r1/img.heic`, file, { contentType: 'image/heic', upsert: false });
  });
  it('a pending name clash does not follow the composer to another conversation', async () => {
    f.read.mockResolvedValue({ enabled: true, items: [item({ sha256: 'b'.repeat(64) })], library: [] });
    const qc = client();
    const view = render(<QueryClientProvider client={qc}><DraftAttachments threadId={T} channel="email" /></QueryClientProvider>);
    await choose(pdf());
    expect(await screen.findByRole('button', { name: 'Behåll båda' })).toBeDefined();
    view.rerender(<QueryClientProvider client={qc}><DraftAttachments threadId={T2} channel="email" /></QueryClientProvider>);
    await waitFor(() => expect(f.read).toHaveBeenCalledWith({ data: { threadId: T2 } }));
    expect(screen.queryByRole('button', { name: 'Behåll båda' })).toBeNull();
  });
  it("read-only (Hem's review) lists the attachments without Bifoga or remove buttons", async () => {
    f.read.mockResolvedValue({ enabled: true, items: [{ id: 'a1', kind: 'upload', documentId: null, name: 'Ritning.pdf', mime: 'application/pdf', size: 10 }], library: [] });
    render(<QueryClientProvider client={client()}><DraftAttachments threadId={T} channel="email" look="hem" readOnly /></QueryClientProvider>);
    expect(await screen.findByText('Ritning.pdf')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Bifoga' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ta bort Ritning.pdf' })).toBeNull();
  });

  it('Bifoga asks Dokument or Ladda upp, and Dokument lists the library in the same menu', async () => {
    f.read.mockResolvedValue({ enabled: true, items: [], library: [{ id: 'd1', name: 'Försäkringsbevis' }] });
    f.add.mockResolvedValue({ ok: true });
    mount();
    const bifoga = await screen.findByRole('button', { name: 'Bifoga' });
    fireEvent.keyDown(bifoga, { key: 'Enter' });
    expect(await screen.findByRole('menuitem', { name: 'Ladda upp' })).toBeDefined();
    expect(screen.queryByRole('menuitem', { name: 'Försäkringsbevis' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Dokument' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Försäkringsbevis' }));
    await waitFor(() => expect(f.add).toHaveBeenCalledWith({ data: { threadId: T, documentId: 'd1' } }));
  });
  it('shows a link to settings when Dokument is opened and the library is empty', async () => {
    f.read.mockResolvedValue({ enabled: true, items: [], library: [] });
    mount();
    const bifoga = await screen.findByRole('button', { name: 'Bifoga' });
    fireEvent.keyDown(bifoga, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Dokument' }));
    const link = await screen.findByRole('link', { name: 'inställningar' });
    expect(link.getAttribute('href')).toBe('/installningar?del=dokument');
    expect(link.parentElement?.textContent).toBe('Ladda upp dokument i inställningar');
  });
  it('refuses a file type that cannot be sent, without uploading', async () => {
    f.read.mockResolvedValue({ enabled: true, items: [], library: [] });
    mount();
    fireEvent.change(await screen.findByLabelText('Välj fil att bifoga'), { target: { files: [new File(['x'], 'virus.exe', { type: 'application/x-msdownload' })] } });
    expect(f.toast).toHaveBeenCalledWith(expect.stringContaining('PDF'));
    expect(f.prepare).not.toHaveBeenCalled();
  });
});

describe('sent attachments in the conversation', () => {
  const show = (messageId: string) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SentAttachments threadId={T} messageId={messageId} /></QueryClientProvider>);
  it("shows only this message's attachments and opens one through a short link", async () => {
    f.sent.mockResolvedValue({ enabled: true, items: [{ id: 's1', messageId: 'm1', name: 'Ritning.pdf', mime: 'application/pdf', size: 2048 }, { id: 's2', messageId: 'm2', name: 'Annan.pdf', mime: 'application/pdf', size: 1 }] });
    f.open.mockResolvedValue({ url: 'https://storage.example/signed' });
    const tab = { opener: {}, location: { href: '' }, close: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    show('m1');
    fireEvent.click(await screen.findByRole('button', { name: /Ritning\.pdf/ }));
    await waitFor(() => expect(tab.location.href).toBe('https://storage.example/signed'));
    expect(f.open).toHaveBeenCalledWith({ data: { id: 's1' } });
    expect(screen.queryByText('Annan.pdf')).toBeNull();
  });
  it('shows nothing while the flag is off', async () => {
    f.sent.mockResolvedValue({ enabled: false });
    const view = show('m1');
    await waitFor(() => expect(f.sent).toHaveBeenCalled());
    expect(view.container.innerHTML).toBe('');
  });
});
