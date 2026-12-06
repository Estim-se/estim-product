// Pure rules for the company document library (shared by UI and tests).
export const DOC_TYPES = [
  { id: 'forsakring', label: 'Försäkring' },
  { id: 'fskatt', label: 'F-skatt' },
  { id: 'certifikat', label: 'Certifikat' },
  { id: 'ovrigt', label: 'Övrigt' },
] as const;
export type DocType = typeof DOC_TYPES[number]['id'];
export type DocTypeFilter = 'all' | DocType;
export interface DocumentLike { name: string; doc_type: DocType; description: string; file_name: string }
export const DOC_MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic'];

export function docTypeLabel(t: DocType): string {
  return DOC_TYPES.find(x => x.id === t)?.label ?? t;
}

/** Filters documents by document type and Swedish case-insensitive word search. */
export function filterDocuments<T extends DocumentLike>(
  docs: readonly T[],
  { query, docType }: { query: string; docType: DocTypeFilter },
): T[] {
  const words = query.trim().toLocaleLowerCase('sv-SE').split(/\s+/).filter(Boolean);
  return docs.filter(d => {
    if (docType !== 'all' && d.doc_type !== docType) return false;
    if (!words.length) return true;
    const text = `${d.name} ${d.file_name} ${d.description} ${docTypeLabel(d.doc_type)}`.toLocaleLowerCase('sv-SE');
    return words.every(word => text.includes(word));
  });
}

/** Returns a Swedish error for an unacceptable file, or null when it may be uploaded. */
export function documentFileError(file: { type: string; size: number }): string | null {
  if (!ALLOWED.includes(file.type)) return 'Endast PDF och bilder (JPG, PNG, WEBP, HEIC).';
  if (file.size > DOC_MAX_BYTES) return 'Filen är större än 10 MB.';
  return null;
}

/** Storage path inside the company's own folder; RLS requires the first segment to be the company id. */
export function documentPath(companyId: string, fileName: string, id: string): string {
  const safe = fileName.normalize('NFKD').replace(/[^\w.-]+/g, '_').slice(-80) || 'fil';
  return `${companyId}/${id}-${safe}`;
}
