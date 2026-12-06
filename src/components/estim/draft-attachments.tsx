// Manual attachments on a reply draft (server flag MANUAL_ATTACHMENTS): attach library documents or files from the
// device; they go out with the approved email or WhatsApp reply. Renders nothing while the flag or SQL is missing.
import { useContext, useRef, useState } from 'react';
import { QueryClientContext, useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { addLibraryAttachment, confirmDraftUpload, getDraftAttachments, prepareDraftUpload, removeDraftAttachment } from '@/lib/draft-attachments.functions';
import { DRAFT_UPLOAD_ACCEPT, isAllowedUpload } from '@/lib/draft-attachments';
import { Icon } from './icon';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';

type Props = { threadId: string; channel: string; look?: 'composer' | 'hem'; disabled?: boolean };

/** Renders only inside the app's query provider (isolated component tests of the composer have none). */
export function DraftAttachments(props: Props) {
  return useContext(QueryClientContext) ? <DraftAttachmentsInner {...props} /> : null;
}

function DraftAttachmentsInner({ threadId, channel, look = 'composer', disabled = false }: Props) {
  const workspace = useWorkspace();
  const { actions } = useEstim();
  const supported = workspace.mode === 'real' && (channel === 'email' || channel === 'wa');
  const read = useServerFn(getDraftAttachments);
  const addLibrary = useServerFn(addLibraryAttachment);
  const prepare = useServerFn(prepareDraftUpload);
  const confirm = useServerFn(confirmDraftUpload);
  const remove = useServerFn(removeDraftAttachment);
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  // Sending moves the attachments to the message; a short refetch keeps the list in step with the draft.
  const status = useQuery({ queryKey: ['draft-attachments', workspace.data?.company?.id, threadId], queryFn: () => read({ data: { threadId } }),
    enabled: supported, retry: false, staleTime: 0, refetchInterval: 20_000 });
  if (!supported || !status.data?.enabled) return null;
  const { items, library } = status.data;
  const attached = new Set(items.map(i => i.documentId).filter(Boolean));
  const off = disabled || busy;

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    try { await work(); await status.refetch(); }
    catch (error) { actions.toast(error instanceof Error ? error.message : 'Bilagan kunde inte sparas.'); }
    finally { setBusy(false); }
  }
  async function upload(file: File) {
    if (!isAllowedUpload(file.type, file.size)) { actions.toast('Välj en PDF, bild, Word- eller Excelfil på högst 10 MB.'); return; }
    // Same name and size already on the draft: don't upload the same file again.
    if (items.some(i => i.kind === 'upload' && i.name === file.name && i.size === file.size)) { actions.toast('Filen är redan bifogad.'); return; }
    await run(async () => {
      const { path } = await prepare({ data: { threadId, fileName: file.name, mime: file.type, size: file.size } });
      const up = await supabase.storage.from('draft-attachments').upload(path, file, { contentType: file.type, upsert: false });
      if (up.error) throw new Error('Filen kunde inte laddas upp. Försök igen.');
      await confirm({ data: { threadId, path, fileName: file.name, mime: file.type, size: file.size } });
    });
  }

  const chips = items.map(item => <span key={item.id} className={look === 'hem' ? 'v2-hem-review-pill' : 'att'}>
    <Icon name="clip" /><span className="truncate">{item.name}</span>
    <button type="button" className={look === 'hem' ? 'v2-hem-review-att-del' : 'att-del'} title="Ta bort" aria-label={`Ta bort ${item.name}`} disabled={off}
      onClick={() => void run(() => remove({ data: { id: item.id } }))}><Icon name="x" /></button>
  </span>);
  const menu = <DropdownMenu>
    <DropdownMenuTrigger asChild><Button variant="prototype" type="button" className="tchip" disabled={off || items.length >= 5}><Icon name="clip" />{busy ? 'Bifogar…' : 'Bifoga'}</Button></DropdownMenuTrigger>
    <DropdownMenuContent align="start">
      <DropdownMenuLabel>Från biblioteket</DropdownMenuLabel>
      {library.length === 0 && <DropdownMenuItem disabled>Inga dokument i biblioteket</DropdownMenuItem>}
      {library.map(doc => <DropdownMenuItem key={doc.id} disabled={attached.has(doc.id)} onSelect={() => void run(() => addLibrary({ data: { threadId, documentId: doc.id } }))}>{doc.name}</DropdownMenuItem>)}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => fileInput.current?.click()}>Från enheten…</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
  return <div className={look === 'hem' ? 'v2-hem-review-atts' : 'tools draft-attachments'}>
    {look === 'hem' && <p className="v2-hem-review-label">Egna bilagor</p>}
    <div className={look === 'hem' ? 'v2-hem-review-pills' : 'row wrap gap-2'}>{chips}{menu}</div>
    <input ref={fileInput} type="file" hidden accept={DRAFT_UPLOAD_ACCEPT} aria-label="Välj fil att bifoga"
      onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void upload(file); }} />
  </div>;
}
