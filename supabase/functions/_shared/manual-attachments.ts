// Manual attachments on a sent reply (docs/inbox/manual-attachments.sql): library documents or files from the device
// that a person attached to the draft. Shared by email-send and the WhatsApp delivery.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.119.0';

export const MANUAL_ATTACHMENT_BUCKET = 'draft-attachments';
export const MANUAL_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const MANUAL_ATTACHMENT_MAX_COUNT = 5;
/** File types a person may upload, with the extension used for the stored name. */
export const MANUAL_ATTACHMENT_TYPES: Record<string, string> = {
  'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
};

export interface ManualAttachment { id: string; kind: 'library' | 'upload'; filePath: string; fileName: string; mime: string; state: string }

export const manualAttachmentBucket = (kind: ManualAttachment['kind']) => kind === 'library' ? 'company-documents' : MANUAL_ATTACHMENT_BUCKET;

/** A storage path inside the company's own folder, without traversal or control characters. */
export function safeCompanyPath(companyId: string, path: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (!companyId || !path.startsWith(`${companyId}/`) || /[\\\u0000-\u001f?#]/.test(path)) return false;
  return path.split('/').every(s => s !== '..' && s !== '.' && s.length > 0);
}

// Table missing because docs/inbox/manual-attachments.sql is not applied yet: there are no manual attachments.
const missingTable = (code: unknown) => code === '42P01' || code === 'PGRST205';

/** The message's manual attachments. ok:false on a lookup error, so a reply never goes out without what was chosen. */
export async function loadManualAttachments(db: SupabaseClient, companyId: string, messageId: string): Promise<{ ok: true; rows: ManualAttachment[] } | { ok: false }> {
  const res = await db.from('message_attachments').select('id,kind,file_path,file_name,mime,state')
    .eq('message_id', messageId).eq('company_id', companyId).order('created_at').order('id');
  if (res.error) return missingTable((res.error as { code?: unknown }).code) ? { ok: true, rows: [] } : { ok: false };
  const rows: ManualAttachment[] = [];
  for (const r of (res.data ?? []) as Record<string, unknown>[]) {
    if ((r['kind'] !== 'library' && r['kind'] !== 'upload') || typeof r['file_path'] !== 'string' || typeof r['file_name'] !== 'string' ||
        typeof r['mime'] !== 'string' || typeof r['id'] !== 'string' || !safeCompanyPath(companyId, r['file_path'])) return { ok: false };
    rows.push({ id: r['id'], kind: r['kind'], filePath: r['file_path'], fileName: r['file_name'], mime: r['mime'], state: String(r['state']) });
  }
  return { ok: true, rows };
}

/** A library attachment is sent only while the document still exists with the same file. */
export async function libraryFileCurrent(db: SupabaseClient, companyId: string, a: ManualAttachment): Promise<boolean> {
  if (a.kind !== 'library') return true;
  const doc = await db.from('company_documents').select('id').eq('company_id', companyId).eq('file_path', a.filePath).maybeSingle();
  return !doc.error && Boolean(doc.data);
}

/** Moves a reserved attachment to attempted; false when another delivery already took it, so it is never sent twice. */
export async function claimManualAttachment(db: SupabaseClient, id: string): Promise<boolean> {
  const res = await db.from('message_attachments').update({ state: 'attempted' }).eq('id', id).eq('state', 'reserved').select('id').maybeSingle();
  return !res.error && Boolean(res.data);
}

export async function markManualAttachment(db: SupabaseClient, id: string, state: 'attempted' | 'sent' | 'unknown', providerId: string | null = null) {
  const res = await db.from('message_attachments').update({ state, provider_message_id: providerId }).eq('id', id);
  return !res.error;
}

/** The name the customer sees: the stored name with an extension matching its type. */
export function manualAttachmentFilename(a: ManualAttachment): string {
  const ext = MANUAL_ATTACHMENT_TYPES[a.mime] ?? a.filePath.split('.').at(-1)?.toLowerCase() ?? '';
  // eslint-disable-next-line no-control-regex
  const base = a.fileName.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150) || 'Bilaga';
  return ext && !base.toLowerCase().endsWith(`.${ext}`) ? `${base}.${ext}` : base;
}
