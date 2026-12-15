// Admin Support Mode, phase 3 (flag SUPPORT_ADMIN): the server side of the customer-view editors, used only by
// support.functions.ts after the support gate and the SUPPORT_ADMIN check. Every change goes through one of the
// explicitly authorized database functions in docs/access/support-admin-changes.sql, which check the admin and the
// open support session again, refuse stale and owner-only changes and record the change in the same transaction.
// No table is written directly. Storage is used only for the document library's private bucket: uploads go to
// <company>/support/<upload id>-<name> through a signed upload link and are checked (age, size, real type) before
// they are registered; a removed document's file is deleted only when the database returned its path for this company.
// Nothing here sends, queues an AI job or touches channels, quotes or drafts.
import {
  ONBOARDING_MAX_BYTES,
  UPLOAD_ID,
  UPLOAD_TTL_MS,
  newUploadId,
  onboardingFileError,
  realTypeAllowed,
  sanitiseFileName,
  sniffType,
  uploadIssuedAt,
} from '../onboarding';
import {
  SUPPORT_ADMIN_LIMITS,
  adminRefusal,
  documentsAttached,
  supportDocumentFolder,
  type Changes,
  type CompanyField,
  type DocumentConfirmRequest,
  type DocumentField,
  type DocumentUploadRequest,
  type MomentField,
  type SupportAdminData,
  type SupportAdminDocument,
  type SupportAdminMoment,
} from './support-admin-rules';
import { supportDenyMessage, type SupportDenyCode } from './support-rules';
import type { AdminDb } from './support-gate.server';
import type { Json } from '@/integrations/supabase/types';

const BUCKET = 'company-documents';
const MISSING_TABLE = new Set(['42P01', 'PGRST205']);
const MISSING_FUNCTION = new Set(['PGRST202', '42883']);
const deny = (code: SupportDenyCode) => new Error(supportDenyMessage(code));
type Refusal = { code?: string; message?: string } | null;

/** A database refusal as a support refusal; a missing function (SQL not applied) never looks like success. */
function refused(name: string, error: Refusal): Error {
  if (MISSING_FUNCTION.has(error?.code ?? '')) {
    console.error('[support] admin function missing', name);
    return deny('save_failed');
  }
  const code = adminRefusal(error?.message);
  if (code === 'save_failed') console.error('[support] admin change failed', name, error?.code ?? 'unknown');
  return deny(code);
}

export async function readSupportAdmin(db: AdminDb, companyId: string, actor: string, now = () => new Date()): Promise<SupportAdminData & { ready: boolean }> {
  const [company, moments, documents, changes] = await Promise.all([
    db.from('companies').select('id,name,signature,reply_to_email,hourly_rate_ex_vat,travel_fee,settings').eq('id', companyId).maybeSingle(),
    db.from('moments').select('id,company_id,name,unit,hours_per_unit,material_per_unit_ex_vat,role,rot_eligible,active')
      .eq('company_id', companyId).order('name', { ascending: true }).limit(SUPPORT_ADMIN_LIMITS.moments),
    db.from('company_documents').select('id,company_id,name,doc_type,description,file_name,uploaded_at')
      .eq('company_id', companyId).order('uploaded_at', { ascending: false }).limit(SUPPORT_ADMIN_LIMITS.documents),
    db.from('support_change_events').select('company_id,actor,operation,fields,created_at')
      .eq('company_id', companyId).order('created_at', { ascending: false }).limit(SUPPORT_ADMIN_LIMITS.changes),
  ]);
  if (company.error || moments.error || documents.error) throw deny('read_failed');
  const c = company.data as { id: string; name: string; signature: string; reply_to_email: string | null; hourly_rate_ex_vat: number; travel_fee: number; settings: Json } | null;
  if (!c || c.id !== companyId) throw deny('no_company');
  // Without the change record table (SQL not applied) nothing can be changed; the editors say so.
  const ready = !changes.error;
  if (changes.error && !MISSING_TABLE.has(changes.error.code ?? '')) throw deny('read_failed');
  const own = <T extends { company_id: string }>(rows: unknown) => ((rows ?? []) as T[]).filter(row => row.company_id === companyId);
  return {
    ready,
    readAt: now().toISOString(),
    company: { name: c.name, signature: c.signature, reply_to_email: c.reply_to_email, hourly_rate_ex_vat: Number(c.hourly_rate_ex_vat), travel_fee: Number(c.travel_fee) },
    moments: own<SupportAdminMoment & { company_id: string }>(moments.data).map(({ company_id: _c, ...m }) => ({
      ...m, hours_per_unit: Number(m.hours_per_unit), material_per_unit_ex_vat: Number(m.material_per_unit_ex_vat),
    })),
    documents: own<SupportAdminDocument & { company_id: string }>(documents.data).map(({ company_id: _c, ...d }) => d),
    documentsAttached: documentsAttached(c.settings),
    changes: ready ? own<{ company_id: string; actor: string; operation: string; fields: string[]; created_at: string }>(changes.data)
      .map(e => ({ operation: e.operation, fields: e.fields ?? [], createdAt: e.created_at, byMe: e.actor === actor })) : [],
  };
}

export async function saveSupportCompany(db: AdminDb, actor: string, companyId: string, changes: Changes<CompanyField>): Promise<void> {
  const result = await db.rpc('estim_support_save_company', { p_actor: actor, p_company: companyId, p_changes: changes });
  if (result.error) throw refused('estim_support_save_company', result.error);
}

export async function saveSupportMoment(db: AdminDb, actor: string, companyId: string, momentId: string | null, changes: Changes<MomentField>): Promise<string> {
  const result = await db.rpc('estim_support_save_moment', { p_actor: actor, p_company: companyId, p_moment: momentId, p_changes: changes });
  if (result.error) throw refused('estim_support_save_moment', result.error);
  if (typeof result.data !== 'string') throw deny('save_failed');
  return result.data;
}

export async function updateSupportDocument(db: AdminDb, actor: string, companyId: string, documentId: string, changes: Changes<DocumentField>): Promise<void> {
  const result = await db.rpc('estim_support_update_document', { p_actor: actor, p_company: companyId, p_document: documentId, p_changes: changes });
  if (result.error) throw refused('estim_support_update_document', result.error);
}

/** Removes the row (database function, recorded), then the file at the path the database returned for this company. */
export async function removeSupportDocument(db: AdminDb, actor: string, companyId: string, documentId: string): Promise<void> {
  const result = await db.rpc('estim_support_remove_document', { p_actor: actor, p_company: companyId, p_document: documentId });
  if (result.error) throw refused('estim_support_remove_document', result.error);
  const path = result.data;
  if (typeof path === 'string' && path.startsWith(`${companyId}/`) && !path.includes('..')) {
    const removed = await db.storage.from(BUCKET).remove([path]);
    if (removed.error) console.error('[support] document file not removed', removed.error.name ?? 'unknown');
  }
}

const supportPath = (companyId: string, uploadId: string, fileName: string) =>
  `${supportDocumentFolder(companyId)}/${uploadId}-${sanitiseFileName(fileName)}`;

/**
 * Removes this company's support uploads that were never registered and are older than twice the upload window
 * (the browser was closed between upload and confirmation). Only objects named <upload id>-... in <company>/support
 * that no document row points to; a failed read removes nothing.
 */
async function sweepUnregistered(db: AdminDb, companyId: string, now: number): Promise<void> {
  const folder = supportDocumentFolder(companyId);
  const [listed, rows] = await Promise.all([
    db.storage.from(BUCKET).list(folder, { limit: 100 }),
    db.from('company_documents').select('company_id,file_path').eq('company_id', companyId).like('file_path', `${folder}/%`),
  ]);
  if (listed.error || rows.error) return;
  const used = new Set(((rows.data ?? []) as { company_id: string; file_path: string }[]).filter(r => r.company_id === companyId).map(r => r.file_path));
  const stale = (listed.data ?? [])
    .map(o => o.name)
    .filter(name => {
      const id = name.slice(0, 36);
      return UPLOAD_ID.test(id) && name[36] === '-' && now - uploadIssuedAt(id) > 2 * UPLOAD_TTL_MS && !used.has(`${folder}/${name}`);
    })
    .map(name => `${folder}/${name}`);
  if (stale.length) await db.storage.from(BUCKET).remove(stale);
}

/** A signed upload link for one file into <company>/support/; the server chooses the path. */
export async function prepareSupportDocument(db: AdminDb, companyId: string, input: DocumentUploadRequest, now = Date.now()) {
  const problem = onboardingFileError('document', input, input.docType);
  // The browser shows the same check's text before asking; here a refusal is enough.
  if (problem) throw deny('invalid');
  await sweepUnregistered(db, companyId, now);
  const uploadId = newUploadId(now);
  const signed = await db.storage.from(BUCKET).createSignedUploadUrl(supportPath(companyId, uploadId, input.fileName));
  if (signed.error || !signed.data?.signedUrl) throw deny('upload_failed');
  return { uploadId, signedUrl: signed.data.signedUrl, expiresAt: new Date(now + UPLOAD_TTL_MS).toISOString() };
}

/** Checks the uploaded object (age, size, real type) and registers it; the file is removed again on any refusal. */
export async function confirmSupportDocument(db: AdminDb, actor: string, companyId: string, input: DocumentConfirmRequest, now = Date.now()): Promise<string> {
  if (!UPLOAD_ID.test(input.uploadId)) throw deny('invalid');
  const folder = supportDocumentFolder(companyId);
  const path = supportPath(companyId, input.uploadId, input.fileName);
  const name = path.slice(folder.length + 1);
  const listed = await db.storage.from(BUCKET).list(folder, { search: name, limit: 100 });
  const object = listed.data?.find(o => o.name === name) as { metadata?: { size?: number } } | undefined;
  if (listed.error || !object) throw deny('upload_failed');
  const refuse = async (code: SupportDenyCode): Promise<never> => {
    await db.storage.from(BUCKET).remove([path]);
    throw deny(code);
  };
  if (now - uploadIssuedAt(input.uploadId) > UPLOAD_TTL_MS) await refuse('upload_failed');
  const size = Number(object.metadata?.size ?? 0);
  if (!(size > 0) || size > ONBOARDING_MAX_BYTES) await refuse('invalid');
  const downloaded = await db.storage.from(BUCKET).download(path);
  if (downloaded.error || !downloaded.data) await refuse('upload_failed');
  const bytes = new Uint8Array(await (downloaded.data as Blob).arrayBuffer());
  if (bytes.byteLength > ONBOARDING_MAX_BYTES) await refuse('invalid');
  if (!realTypeAllowed('document', sniffType(bytes.subarray(0, 16)))) await refuse('invalid');
  const result = await db.rpc('estim_support_add_document', {
    p_actor: actor, p_company: companyId, p_name: input.name, p_doc_type: input.docType,
    p_description: input.description, p_file_path: path, p_file_name: input.fileName.slice(0, 200),
  });
  if (result.error || typeof result.data !== 'string') {
    await db.storage.from(BUCKET).remove([path]);
    throw result.error ? refused('estim_support_add_document', result.error) : deny('save_failed');
  }
  return result.data;
}
