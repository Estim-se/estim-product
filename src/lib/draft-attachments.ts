// Manual draft attachments: browser-safe types and rules (flag MANUAL_ATTACHMENTS).
import { MANUAL_ATTACHMENT_MAX_BYTES, MANUAL_ATTACHMENT_TYPES } from '../../supabase/functions/_shared/manual-attachments';

export interface DraftAttachmentItem { id: string; kind: 'library' | 'upload'; documentId: string | null; name: string; mime: string; size: number | null }
export type DraftAttachmentsStatus = { enabled: false } | { enabled: true; items: DraftAttachmentItem[]; library: { id: string; name: string }[] };

/** The file picker's accept list. */
export const DRAFT_UPLOAD_ACCEPT = Object.keys(MANUAL_ATTACHMENT_TYPES).join(',');

export function isAllowedUpload(mime: string, size: number): boolean {
  return mime in MANUAL_ATTACHMENT_TYPES && Number.isInteger(size) && size > 0 && size <= MANUAL_ATTACHMENT_MAX_BYTES;
}

/** <company>/<thread>/<random>/<safe name>.<ext>: ASCII-only storage key; the original name is stored separately. */
export function draftUploadPath(companyId: string, threadId: string, random: string, fileName: string, mime: string): string {
  const ext = MANUAL_ATTACHMENT_TYPES[mime] ?? 'bin';
  const base = fileName.replace(/\.[^.]*$/, '').normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'bilaga';
  return `${companyId}/${threadId}/${random}/${base}.${ext}`;
}
