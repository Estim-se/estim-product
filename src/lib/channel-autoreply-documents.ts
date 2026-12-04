import { documentFilename, documentPromiseWithoutAttachment, type LibraryDocument } from '../../supabase/functions/_shared/document-policy';
import { DOC_MAX_BYTES } from './documents';

export interface AutoReplyAttachment {
  documentId: string;
  filename: string;
  contentType: string;
  bytes: Uint8Array;
}

export interface AutoReplyDocumentPort {
  original(companyId: string, documentId: string): Promise<LibraryDocument | null>;
  /** Opens the private original; no caller-provided URL or bucket is accepted. */
  open(companyId: string, path: string): Promise<Response>;
}

export interface AutoReplyDocumentReservation {
  documentId: string;
  filePath: string;
  state: string;
}

export class AutoReplyDocumentError extends Error {
  constructor(public readonly code: 'invalid-selection' | 'unavailable-document' | 'invalid-file' | 'attachment-too-large' | 'missing-attachment') {
    super(code);
  }
}

const mimeTypes: Record<string, string> = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  webp: 'image/webp', heic: 'image/heic',
};

function companyOriginalPath(companyId: string, path: string): boolean {
  // Control characters are exactly what this refuses in a path.
  // eslint-disable-next-line no-control-regex
  if (!path.startsWith(`${companyId}/`) || /[\\\u0000-\u001f?#]/.test(path)) return false;
  // Refuse encoded traversal/separators too; never reinterpret a private path as a URL.
  let decoded: string;
  try { decoded = decodeURIComponent(path); } catch { return false; }
  return !decoded.includes('\\') && decoded.split('/').every(segment => segment !== '..' && segment !== '.' && segment.length > 0)
    && decoded.startsWith(`${companyId}/`);
}

/** The shared rule only knows the bare nouns dokument, försäkringsbevis and certifikat; their definite forms promise the same attachment. */
function promisesAttachment(text: string, count: number): boolean {
  return documentPromiseWithoutAttachment(text, count) ||
    (count === 0 && /\bhär är\s+(?:dokument|försäkringsbevis|certifikat)(?:et|en)\b/i.test(text));
}

async function readOriginal(response: Response, budget: number): Promise<Uint8Array> {
  if (!response.ok || !response.body) throw new AutoReplyDocumentError('unavailable-document');
  const length = response.headers.get('content-length');
  if (length && Number(length) > budget) {
    await response.body.cancel();
    throw new AutoReplyDocumentError('attachment-too-large');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > budget) {
        await reader.cancel();
        throw new AutoReplyDocumentError('attachment-too-large');
      }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  if (!size) throw new AutoReplyDocumentError('invalid-file');
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

/** All selected files are validated and loaded before any provider call. This function never sends or reserves. */
export async function prepareAutoReplyDocuments(input: {
  companyId: string; text: string; selected: unknown; reservations: AutoReplyDocumentReservation[];
}, port: AutoReplyDocumentPort): Promise<AutoReplyAttachment[]> {
  if (!Array.isArray(input.selected) || input.selected.length > 10 ||
      input.selected.some(id => typeof id !== 'string' || !id) ||
      new Set(input.selected).size !== input.selected.length || input.reservations.length !== input.selected.length) {
    throw new AutoReplyDocumentError('invalid-selection');
  }
  const ids = input.selected as string[];
  if (new Set(input.reservations.map(row => row.documentId)).size !== ids.length ||
      input.reservations.some(row => !ids.includes(row.documentId) || row.state !== 'reserved')) {
    throw new AutoReplyDocumentError('invalid-selection');
  }
  if (promisesAttachment(input.text, ids.length)) throw new AutoReplyDocumentError('missing-attachment');
  const attachments: AutoReplyAttachment[] = [];
  let remaining = DOC_MAX_BYTES;
  for (const id of ids) {
    const reservation = input.reservations.find(row => row.documentId === id);
    const doc = await port.original(input.companyId, id);
    if (!reservation || !doc || doc.id !== id || doc.file_path !== reservation.filePath ||
        !companyOriginalPath(input.companyId, doc.file_path)) throw new AutoReplyDocumentError('unavailable-document');
    let filename: string;
    try { filename = documentFilename(doc); } catch { throw new AutoReplyDocumentError('invalid-file'); }
    const extension = filename.split('.').at(-1)?.toLowerCase() ?? '';
    const contentType = mimeTypes[extension];
    if (!contentType) throw new AutoReplyDocumentError('invalid-file');
    const response = await port.open(input.companyId, doc.file_path);
    const bytes = await readOriginal(response, remaining);
    remaining -= bytes.byteLength;
    attachments.push({ documentId: id, filename, contentType, bytes });
  }
  return attachments;
}

export function attachmentBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(binary);
}