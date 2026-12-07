// Manual draft attachments: browser-safe types and rules (flag MANUAL_ATTACHMENTS).
import { MANUAL_ATTACHMENT_MAX_BYTES, MANUAL_ATTACHMENT_MAX_COUNT, MANUAL_ATTACHMENT_TYPES } from '../../supabase/functions/_shared/manual-attachments';

export interface DraftAttachmentItem { id: string; kind: 'library' | 'upload'; documentId: string | null; name: string; mime: string; size: number | null; sha256: string | null }
export type DraftAttachmentsStatus = { enabled: false } | { enabled: true; items: DraftAttachmentItem[]; library: { id: string; name: string }[] };
export interface SentAttachmentItem { id: string; messageId: string; name: string; mime: string; size: number | null }
export type SentAttachmentsStatus = { enabled: false } | { enabled: true; items: SentAttachmentItem[] };

/** The file picker's accept list: types and extensions, since some systems know no type for .heic or Office files. */
export const DRAFT_UPLOAD_ACCEPT = [...Object.keys(MANUAL_ATTACHMENT_TYPES), '.jpeg', ...Object.values(MANUAL_ATTACHMENT_TYPES).map(e => `.${e}`)].join(',');

const EXTENSION_TYPES: Record<string, string> = { ...Object.fromEntries(Object.entries(MANUAL_ATTACHMENT_TYPES).map(([mime, ext]) => [ext, mime])), jpeg: 'image/jpeg' };
const extension = (name: string) => /\.([A-Za-z0-9]{1,8})$/.exec(name.trim())?.[1]?.toLowerCase() ?? '';

/** The file's type, or the one its extension names when the browser reports none (HEIC on Windows, some Office files). */
export function uploadMime(file: { type: string; name: string }): string {
  if (file.type && file.type !== 'application/octet-stream') return file.type;
  return EXTENSION_TYPES[extension(file.name)] ?? file.type;
}

/** Library documents both email and WhatsApp can carry (email-send's DOC_MIME; the SQL refuses the rest). */
export const SENDABLE_LIBRARY_EXTENSIONS = ['pdf', 'jpg', 'jpeg', 'png', 'webp', 'heic'] as const;
export const isSendableLibraryFile = (fileName: string) => (SENDABLE_LIBRARY_EXTENSIONS as readonly string[]).includes(extension(fileName));

export function isAllowedUpload(mime: string, size: number): boolean {
  return mime in MANUAL_ATTACHMENT_TYPES && Number.isInteger(size) && size > 0 && size <= MANUAL_ATTACHMENT_MAX_BYTES;
}

/** <company>/<thread>/<random>/<safe name>.<ext>: ASCII-only storage key; the original name is stored separately. */
export function draftUploadPath(companyId: string, threadId: string, random: string, fileName: string, mime: string): string {
  const ext = MANUAL_ATTACHMENT_TYPES[mime] ?? 'bin';
  const base = fileName.replace(/\.[^.]*$/, '').normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'bilaga';
  return `${companyId}/${threadId}/${random}/${base}.${ext}`;
}

/** Hex SHA-256 of the file's content: the same file is recognised whatever its name. */
export async function fileSha256(file: Blob): Promise<string> {
  const bytes = typeof file.arrayBuffer === 'function' ? await file.arrayBuffer() : await new Promise<ArrayBuffer>((resolve, reject) => {
    // Older browsers (and jsdom) have no Blob.arrayBuffer.
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('read_failed'));
    reader.readAsArrayBuffer(file);
  });
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase('sv') === b.trim().toLocaleLowerCase('sv');

/** What adding this file means for the draft: already there (same content), a name clash, or fine. */
export function uploadConflict(items: DraftAttachmentItem[], name: string, sha256: string):
  { kind: 'duplicate'; item: DraftAttachmentItem } | { kind: 'same-name'; item: DraftAttachmentItem } | null {
  const same = items.find(i => i.kind === 'upload' && i.sha256 === sha256);
  if (same) return { kind: 'duplicate', item: same };
  const clash = items.find(i => sameName(i.name, name));
  return clash ? { kind: 'same-name', item: clash } : null;
}

/** "Offert.pdf" → "Offert (1).pdf", or the next number not already used on the draft. */
export function nextFreeName(name: string, taken: string[]): string {
  const m = /^(.*?)(\.[A-Za-z0-9]{1,8})?$/.exec(name.trim());
  const stem = (m?.[1] ?? name).replace(/ \(\d+\)$/, ''), ext = m?.[2] ?? '';
  for (let n = 1; n < 100; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!taken.some(t => sameName(t, candidate))) return candidate;
  }
  return `${stem} (${Date.now()})${ext}`;
}

/** Over the send limits, e.g. after two conversations were merged: the reply cannot go out until some are removed. */
export function overLimits(items: DraftAttachmentItem[]): boolean {
  const uploaded = items.reduce((sum, i) => sum + (i.kind === 'upload' ? i.size ?? 0 : 0), 0);
  return items.length > MANUAL_ATTACHMENT_MAX_COUNT || uploaded > MANUAL_ATTACHMENT_MAX_BYTES;
}
