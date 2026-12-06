// Manual attachments on a draft (server flag MANUAL_ATTACHMENTS, off unless 1; SQL docs/inbox/manual-attachments.sql).
// Every call runs under the signed-in user's own client: RLS and estim_add_draft_attachment keep it to their company.
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from './input-limits';
import { draftUploadPath, isAllowedUpload, type DraftAttachmentsStatus, type DraftAttachmentItem } from './draft-attachments';

const enabled = () => process.env['MANUAL_ATTACHMENTS'] === '1';
const BUCKET = 'draft-attachments';
// Table or function missing because the SQL is not applied yet.
const missingSql = (code: string | undefined) => code === '42P01' || code === 'PGRST205' || code === 'PGRST202' || code === '42883';

function rpcError(code: string | undefined, message: string | undefined): Error {
  const m = message ?? '';
  if (m.includes('duplicate')) return new Error('Filen är redan bifogad.');
  if (m.includes('too_many')) return new Error('Högst 5 bilagor per svar.');
  if (m.includes('too_large')) return new Error('Bilagorna får vara högst 10 MB tillsammans.');
  if (m.includes('invalid_file')) return new Error('Filtypen stöds inte. Välj PDF, bild, Word eller Excel.');
  if (m.includes('file_missing')) return new Error('Filen hann inte laddas upp. Försök igen.');
  if (code === '42501') return new Error('Konversationen eller dokumentet hittades inte.');
  return new Error('Bilagan kunde inte läggas till. Försök igen.');
}

async function companyId(db: SupabaseClient, userId: string): Promise<string> {
  const member = await db.from('company_members').select('company_id').eq('user_id', userId).single();
  if (member.error || !member.data) throw new Error('Kunde inte kontrollera företaget.');
  return (member.data as { company_id: string }).company_id;
}

export const getDraftAttachments = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ threadId: z.string().uuid() }).parse(v); })
  .handler(async ({ data, context }): Promise<DraftAttachmentsStatus> => {
    if (!enabled()) return { enabled: false };
    const db = context.supabase as unknown as SupabaseClient;
    const rows = await db.from('draft_attachments').select('id,kind,document_id,file_name,mime,size_bytes').eq('thread_id', data.threadId).order('created_at');
    if (rows.error) {
      if (missingSql(rows.error.code)) return { enabled: false };
      throw new Error('Bilagorna kunde inte läsas.');
    }
    const library = await db.from('company_documents').select('id,name').order('name');
    if (library.error) throw new Error('Dokumentbiblioteket kunde inte läsas.');
    const items: DraftAttachmentItem[] = ((rows.data ?? []) as { id: string; kind: 'library' | 'upload'; document_id: string | null; file_name: string; mime: string; size_bytes: number | null }[])
      .map(r => ({ id: r.id, kind: r.kind, documentId: r.document_id, name: r.file_name, mime: r.mime, size: r.size_bytes }));
    return { enabled: true, items, library: ((library.data ?? []) as { id: string; name: string }[]).map(d => ({ id: d.id, name: d.name })) };
  });

export const addLibraryAttachment = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ threadId: z.string().uuid(), documentId: z.string().uuid() }).parse(v); })
  .handler(async ({ data, context }) => {
    if (!enabled()) throw new Error('Bilagor är inte aktiverade.');
    const db = context.supabase as unknown as SupabaseClient;
    const res = await db.rpc('estim_add_draft_attachment', { p_thread: data.threadId, p_document: data.documentId, p_path: null, p_name: null, p_mime: null, p_size: null });
    if (res.error) throw rpcError(res.error.code, res.error.message);
    return { ok: true };
  });

/** Where the browser uploads the file (the bucket's policy allows only the caller's company folder). */
export const prepareDraftUpload = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ threadId: z.string().uuid(), fileName: z.string().min(1).max(200), mime: z.string().max(120), size: z.number().int() }).parse(v); })
  .handler(async ({ data, context }) => {
    if (!enabled()) throw new Error('Bilagor är inte aktiverade.');
    if (!isAllowedUpload(data.mime, data.size)) throw new Error('Välj en PDF, bild, Word- eller Excelfil på högst 10 MB.');
    const cid = await companyId(context.supabase as unknown as SupabaseClient, context.userId);
    return { path: draftUploadPath(cid, data.threadId, crypto.randomUUID(), data.fileName, data.mime) };
  });

export const confirmDraftUpload = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ threadId: z.string().uuid(), path: z.string().min(1).max(400), fileName: z.string().min(1).max(200), mime: z.string().max(120), size: z.number().int() }).parse(v); })
  .handler(async ({ data, context }) => {
    if (!enabled()) throw new Error('Bilagor är inte aktiverade.');
    const db = context.supabase as unknown as SupabaseClient;
    const res = await db.rpc('estim_add_draft_attachment', { p_thread: data.threadId, p_document: null, p_path: data.path, p_name: data.fileName, p_mime: data.mime, p_size: data.size });
    if (res.error) {
      await db.storage.from(BUCKET).remove([data.path]);
      throw rpcError(res.error.code, res.error.message);
    }
    return { ok: true };
  });

export const removeDraftAttachment = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => { assertBoundedInput(v); return z.object({ id: z.string().uuid() }).parse(v); })
  .handler(async ({ data, context }) => {
    const db = context.supabase as unknown as SupabaseClient;
    const row = await db.from('draft_attachments').select('id,kind,file_path').eq('id', data.id).maybeSingle();
    if (row.error || !row.data) throw new Error('Bilagan hittades inte.');
    const del = await db.from('draft_attachments').delete().eq('id', data.id).select('id');
    if (del.error || !del.data?.length) throw new Error('Bilagan kunde inte tas bort.');
    // An uploaded file is no longer needed; a library document stays in the library.
    const r = row.data as { kind: string; file_path: string };
    if (r.kind === 'upload') await db.storage.from(BUCKET).remove([r.file_path]);
    return { ok: true };
  });
