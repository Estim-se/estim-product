// Manual attachments on a reply draft (server flag MANUAL_ATTACHMENTS): attach library documents or files from the
// device; they go out with the approved email or WhatsApp reply. Nothing renders while the flag or SQL is missing.
// The composer puts "Dokument" and "Ladda upp" in its own Bifoga menu (useDraftAttachMenu) and shows the chips with
// DraftAttachmentsPanel; DraftAttachments has its own Bifoga button, and Hem's review uses it readOnly (changes happen
// in Redigera).
import { useContext, useRef, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { DraftAttachmentsContext, type DraftAttachmentsState } from './draft-attachments-context';
import { QueryClientContext, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { addLibraryAttachment, confirmDraftUpload, getDraftAttachments, prepareDraftUpload, removeDraftAttachment } from '@/lib/draft-attachments.functions';
import { DRAFT_UPLOAD_ACCEPT, fileSha256, isAllowedUpload, nextFreeName, overLimits, uploadConflict, uploadMime, type DraftAttachmentItem } from '@/lib/draft-attachments';
import { Icon } from './icon';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';

type Props = { threadId: string; channel: string; disabled?: boolean };
// A file whose name is already on the draft (other content): replace that attachment or keep both under a new name.
type Pending = { file: File; mime: string; sha256: string; clash: DraftAttachmentItem; naming: boolean; name: string };

const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase('sv') === b.trim().toLocaleLowerCase('sv');

/** Renders its children with the draft's attachment state. Without the app's query provider (isolated composer tests)
 * or with the flag off, children render alone. Keyed by conversation, so a pending choice never carries over. */
export function DraftAttachmentsProvider({ children, ...props }: Props & { children: ReactNode }) {
  return useContext(QueryClientContext) ? <Inner key={props.threadId} {...props}>{children}</Inner> : <>{children}</>;
}

/** Chips, a name clash, the limit warning and the hidden file picker. */
export function DraftAttachmentsPanel({ look = 'composer' }: { look?: 'composer' | 'hem' }) {
  const state = useContext(DraftAttachmentsContext);
  return state?.active ? <>{state.panel(look)}</> : null;
}

/** The panel with its own Bifoga button; `readOnly` (Hem's review) lists the chips with no Bifoga or remove buttons. */
export function DraftAttachments({ look = 'composer', readOnly = false, ...props }: Props & { look?: 'composer' | 'hem'; readOnly?: boolean }) {
  return <DraftAttachmentsProvider {...props}><StandaloneAttachments look={look} readOnly={readOnly} /></DraftAttachmentsProvider>;
}

function StandaloneAttachments({ look, readOnly }: { look: 'composer' | 'hem'; readOnly: boolean }) {
  const menu = useContext(DraftAttachmentsContext);
  if (!menu?.active) return null;
  if (readOnly) return <>{menu.panel(look, undefined, true)}</>;
  const button = <DropdownMenu onOpenChange={menu.onMenuOpenChange}>
    <DropdownMenuTrigger asChild><Button variant="prototype" type="button" className="tchip" disabled={menu.full}><Icon name="clip" />Bifoga</Button></DropdownMenuTrigger>
    <DropdownMenuContent align="start">{menu.libraryView ? menu.libraryItems : menu.startItems}</DropdownMenuContent>
  </DropdownMenu>;
  return <>{menu.panel(look, button)}</>;
}

function Inner({ threadId, channel, disabled = false, children }: Props & { children: ReactNode }) {
  const workspace = useWorkspace();
  const { actions } = useEstim();
  const queryClient = useQueryClient();
  const supported = workspace.mode === 'real' && (channel === 'email' || channel === 'wa');
  const read = useServerFn(getDraftAttachments);
  const addLibrary = useServerFn(addLibraryAttachment);
  const prepare = useServerFn(prepareDraftUpload);
  const confirm = useServerFn(confirmDraftUpload);
  const remove = useServerFn(removeDraftAttachment);
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [libraryView, setLibraryView] = useState(false);
  // Sending moves the attachments to the message; a short refetch keeps the list in step with the draft.
  const status = useQuery({ queryKey: ['draft-attachments', workspace.data?.company?.id, threadId], queryFn: () => read({ data: { threadId } }),
    enabled: supported, retry: false, staleTime: 0, refetchInterval: 20_000 });
  const data = supported && status.data?.enabled ? status.data : null;
  if (!data) return <DraftAttachmentsContext.Provider value={null}>{children}</DraftAttachmentsContext.Provider>;
  const { items, library } = data;
  const attached = new Set(items.map(i => i.documentId).filter(Boolean));
  const off = disabled || busy;

  async function run(work: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    try {
      await work(); await status.refetch();
      void queryClient.invalidateQueries({ queryKey: ['sent-attachments', threadId] });
      return true;
    }
    catch (error) { actions.toast(error instanceof Error ? error.message : 'Bilagan kunde inte sparas.'); return false; }
    finally { setBusy(false); }
  }
  async function send(file: File, mime: string, sha256: string, name: string, replaceId: string | null) {
    const ok = await run(async () => {
      const { path } = await prepare({ data: { threadId, fileName: name, mime, size: file.size } });
      const up = await supabase.storage.from('draft-attachments').upload(path, file, { contentType: mime, upsert: false });
      if (up.error) throw new Error('Filen kunde inte laddas upp. Försök igen.');
      await confirm({ data: { threadId, path, fileName: name, mime, size: file.size, sha256, replaceId } });
    });
    if (ok) setPending(null);
  }
  async function choose(file: File) {
    const mime = uploadMime(file);
    if (!isAllowedUpload(mime, file.size)) { actions.toast('Välj en PDF, bild, Word- eller Excelfil på högst 10 MB.'); return; }
    let sha256: string;
    try { sha256 = await fileSha256(file); } catch { actions.toast('Filen kunde inte läsas.'); return; }
    const conflict = uploadConflict(items, file.name, sha256);
    if (conflict?.kind === 'duplicate') { actions.toast(`Filen är redan bifogad som ${conflict.item.name}.`); return; }
    if (conflict) { setPending({ file, mime, sha256, clash: conflict.item, naming: false, name: nextFreeName(file.name, items.map(i => i.name)) }); return; }
    await send(file, mime, sha256, file.name, null);
  }

  const full = off || items.length >= 5 || pending !== null;
  const startItems = <>
    <DropdownMenuItem disabled={full} onSelect={e => { e.preventDefault(); setLibraryView(true); }}><Icon name="doc" />Dokument</DropdownMenuItem>
    <DropdownMenuItem disabled={full} onSelect={() => fileInput.current?.click()}><Icon name="upload" />Ladda upp</DropdownMenuItem>
  </>;
  const libraryItems = <>
    <DropdownMenuItem onSelect={e => { e.preventDefault(); setLibraryView(false); }}>‹ Tillbaka</DropdownMenuItem>
    <DropdownMenuSeparator />
    {library.length === 0 && (
      <div className="draft-att-empty">
        Ladda upp dokument i <Link to="/installningar" search={{ del: 'dokument' }} className="draft-att-settings-link">inställningar</Link>
      </div>
    )}
    {library.map(doc => <DropdownMenuItem key={doc.id} disabled={full || attached.has(doc.id)} onSelect={() => void run(() => addLibrary({ data: { threadId, documentId: doc.id } }))}>{doc.name}</DropdownMenuItem>)}
  </>;

  const panel = (look: 'composer' | 'hem', button?: ReactNode, readOnly = false) => {
    const hem = look === 'hem';
    const chips = items.map(item => <span key={item.id} className={hem ? 'v2-hem-review-pill' : 'att'}>
      <Icon name="clip" /><span className="truncate">{item.name}</span>
      {!readOnly && <button type="button" className={hem ? 'v2-hem-review-att-del' : 'att-del'} title="Ta bort" aria-label={`Ta bort ${item.name}`} disabled={off}
        onClick={() => void run(() => remove({ data: { id: item.id } }))}><Icon name="x" /></button>}
    </span>);
    let clash = null;
    if (pending) {
      const name = pending.name.trim();
      const taken = items.some(i => sameName(i.name, name));
      clash = <div className="draft-att-clash" role="group" aria-label="Filen finns redan">
        <p className="small">Det finns redan en bilaga som heter <b>{pending.clash.name}</b>.</p>
        {!pending.naming ? <div className="row wrap gap-2 mt8">
          <Button variant="prototype" type="button" className="tchip" disabled={off} onClick={() => void send(pending.file, pending.mime, pending.sha256, pending.file.name, pending.clash.id)}>Ersätt</Button>
          <Button variant="prototype" type="button" className="tchip" disabled={off} onClick={() => setPending({ ...pending, naming: true })}>Behåll båda</Button>
          <Button variant="prototype" type="button" className="tchip" disabled={off} onClick={() => setPending(null)}>Avbryt</Button>
        </div> : <form className="row wrap gap-2 mt8" onSubmit={e => { e.preventDefault(); if (name && !taken) void send(pending.file, pending.mime, pending.sha256, name, null); }}>
          <input className="input sm grow" aria-label="Namn på den nya bilagan" value={pending.name} maxLength={200} autoFocus
            onChange={e => setPending({ ...pending, name: e.target.value })} />
          <Button variant="prototype" type="submit" className="tchip" disabled={off || !name || taken}>Spara</Button>
          <Button variant="prototype" type="button" className="tchip" disabled={off} onClick={() => setPending(null)}>Avbryt</Button>
          {taken && <p className="xs muted w-full">Välj ett namn som inte redan finns på svaret.</p>}
        </form>}
      </div>;
    }
    if (readOnly && items.length === 0) return null;
    const show = items.length > 0 || pending !== null || Boolean(button);
    return <div className={hem ? 'v2-hem-review-atts' : 'tools draft-attachments'} hidden={!show}>
      {hem && <p className="v2-hem-review-label">Egna bilagor</p>}
      {(items.length > 0 || button) && <div className={hem ? 'v2-hem-review-pills' : 'row wrap gap-2'}>{chips}{button}</div>}
      {busy && <p className="xs muted" role="status">Bifogar…</p>}
      {overLimits(items) && <p role="alert" className="xs muted mt4">Högst 5 bilagor och 10 MB uppladdat per svar. Ta bort någon innan du skickar.</p>}
      {clash}
      <input ref={fileInput} type="file" hidden accept={DRAFT_UPLOAD_ACCEPT} aria-label="Välj fil att bifoga"
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void choose(file); }} />
    </div>;
  };
  const value: DraftAttachmentsState = { active: true, full, libraryView, startItems, libraryItems, panel,
    onMenuOpenChange: open => { if (!open) setLibraryView(false); } };
  return <DraftAttachmentsContext.Provider value={value}>{children}</DraftAttachmentsContext.Provider>;
}
