// Admin Support Mode, phase 3 (flag SUPPORT_ADMIN, off by default; needs SUPPORT_MODE): rules shared by the support
// server functions and the editors in the customer view. Browser-safe and pure.
//
// What support may change is what every member of the company may change (docs/channels/owner-only-ai-settings.md):
// company details, the price list and the document library. The settings switches in use (documents on WhatsApp and
// e-mail), automatic replies, light prices and the quote profile are an owner's and are never offered. Every change
// carries the value the admin saw, so the database refuses it when the customer changed the same field meanwhile.
import { secretState, testCompaniesOn } from '../../../supabase/functions/_shared/feature-flag';
import { documentsEnabled, emailDocumentsEnabled } from '../../../supabase/functions/_shared/document-policy';
import { DOC_TYPES, type DocType } from '../documents';
import { supportDenyMessage, type SupportDenyCode } from './support-rules';
import type { Json } from '@/integrations/supabase/types';

export const SUPPORT_ADMIN_FLAG = 'SUPPORT_ADMIN' as const;

type Env = Record<string, string | undefined>;
/** Whether SUPPORT_ADMIN can be on for any company, from the secrets alone (as supportFlagPossible). */
export function supportAdminPossible(env: Env): boolean {
  const state = secretState(env[SUPPORT_ADMIN_FLAG]);
  if (state === 'off') return false;
  if (state === 'live') return true;
  return testCompaniesOn(env['TEST_COMPANY']);
}

export const COMPANY_FIELDS = ['name', 'signature', 'reply_to_email', 'hourly_rate_ex_vat', 'travel_fee'] as const;
export type CompanyField = typeof COMPANY_FIELDS[number];
export const MOMENT_FIELDS = ['name', 'unit', 'hours_per_unit', 'material_per_unit_ex_vat', 'role', 'rot_eligible', 'active'] as const;
export type MomentField = typeof MOMENT_FIELDS[number];
export const DOCUMENT_FIELDS = ['name', 'doc_type', 'description'] as const;
export type DocumentField = typeof DOCUMENT_FIELDS[number];

export interface SupportAdminCompany { name: string; signature: string; reply_to_email: string | null; hourly_rate_ex_vat: number; travel_fee: number }
export interface SupportAdminMoment { id: string; name: string; unit: string; hours_per_unit: number; material_per_unit_ex_vat: number; role: string; rot_eligible: boolean; active: boolean }
export interface SupportAdminDocument { id: string; name: string; doc_type: DocType; description: string; file_name: string; uploaded_at: string }
export interface SupportAdminChange { operation: string; fields: string[]; createdAt: string; byMe: boolean }

export interface SupportAdminData {
  readAt: string;
  company: SupportAdminCompany;
  moments: SupportAdminMoment[];
  documents: SupportAdminDocument[];
  /** Whether the AI may attach library documents to replies (owner's switches, read only here). */
  documentsAttached: { whatsapp: boolean; email: boolean };
  /** The latest changes made in support mode (internal record), newest first. */
  changes: SupportAdminChange[];
}

export const SUPPORT_ADMIN_LIMITS = { moments: 1000, documents: 500, changes: 50 } as const;

/** Whether the AI may attach library documents on each channel, from the company's stored switches. */
export function documentsAttached(settings: Json | null | undefined): { whatsapp: boolean; email: boolean } {
  return { whatsapp: documentsEnabled(settings), email: emailDocumentsEnabled(settings) };
}

/** The warning shown before a document is added while the AI may attach library documents to replies. */
export function documentWarning(attached: { whatsapp: boolean; email: boolean }): string | null {
  const channels = [attached.email && 'e-post', attached.whatsapp && 'WhatsApp'].filter(Boolean) as string[];
  if (!channels.length) return null;
  return `AI:n får bifoga dokument ur biblioteket i svar på ${channels.join(' och ')}. Ett dokument du lägger till här kan därför bifogas i framtida svar till kunder. Lägg bara till dokument som företaget vill skicka till sina kunder.`;
}

// ---- Changes: {field: {from, to}} ----------------------------------------------------------------------------
export type FieldChange = { from?: Json; to: Json };
export type Changes<F extends string> = Partial<Record<F, FieldChange>>;

const deny = (code: SupportDenyCode) => new Error(supportDenyMessage(code));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function scalar(value: unknown): value is string | number | boolean | null {
  return value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
}

/** Checks a change object's shape (known fields, scalar values, short texts); values themselves the database checks. */
export function parseChanges<F extends string>(raw: unknown, fields: readonly F[], isNew = false): Changes<F> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw deny('invalid');
  const entries = Object.entries(raw as Record<string, unknown>);
  if (!entries.length || entries.length > fields.length) throw deny('invalid');
  const out: Changes<F> = {};
  for (const [key, change] of entries) {
    if (!(fields as readonly string[]).includes(key) || !change || typeof change !== 'object') throw deny('invalid');
    const { from, to } = change as { from?: unknown; to?: unknown };
    if (!scalar(to) || (!isNew && !scalar(from)) || (isNew && from !== undefined)) throw deny('invalid');
    if ((typeof to === 'string' && to.length > 2000) || (typeof from === 'string' && from.length > 2000)) throw deny('invalid');
    out[key as F] = isNew ? { to } : { from: from as Json, to };
  }
  return out;
}

/** The fields whose value differs between what was loaded and what was edited, as a change object. */
export function diffChanges<F extends string>(loaded: Record<F, Json>, edited: Record<F, Json>, fields: readonly F[]): Changes<F> {
  const out: Changes<F> = {};
  for (const field of fields) if (edited[field] !== loaded[field]) out[field] = { from: loaded[field], to: edited[field] };
  return out;
}

export function parseId(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw deny('invalid');
  return value.toLowerCase();
}

// ---- Document upload ---------------------------------------------------------------------------------------
export interface DocumentUploadRequest { fileName: string; type: string; size: number; docType: DocType }
export interface DocumentConfirmRequest { uploadId: string; fileName: string; name: string; docType: DocType; description: string }

function docType(value: unknown): DocType {
  if (typeof value !== 'string' || !DOC_TYPES.some(t => t.id === value)) throw deny('invalid');
  return value as DocType;
}
function shortText(value: unknown, min: number, max: number): string {
  if (typeof value !== 'string') throw deny('invalid');
  const text = value.trim();
  if (text.length < min || text.length > max) throw deny('invalid');
  return text;
}

export function parseUploadRequest(raw: unknown): DocumentUploadRequest {
  const r = (raw ?? {}) as Record<string, unknown>;
  const size = r['size'];
  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) throw deny('invalid');
  return { fileName: shortText(r['fileName'], 1, 200), type: shortText(r['type'], 1, 100), size, docType: docType(r['docType']) };
}

export function parseConfirmRequest(raw: unknown): DocumentConfirmRequest {
  const r = (raw ?? {}) as Record<string, unknown>;
  const description = r['description'] === undefined ? '' : r['description'];
  return {
    uploadId: shortText(r['uploadId'], 36, 36),
    fileName: shortText(r['fileName'], 1, 200),
    name: shortText(r['name'], 1, 120),
    docType: docType(r['docType']),
    description: shortText(description, 0, 500),
  };
}

/** <company_id>/support/<upload id>-<sanitised file name>; chosen by the server, never sent by the browser. */
export function supportDocumentFolder(companyId: string) {
  return `${companyId}/support`;
}

/** Codes a database refusal carries ('support_admin:<code>'), as the support refusal the browser understands. */
export function adminRefusal(message: string | undefined | null): SupportDenyCode {
  const code = /support_admin:([a-z_]+)/.exec(message ?? '')?.[1];
  switch (code) {
    case 'not_admin': return 'not_admin';
    case 'inactive': return 'inactive';
    case 'no_session': return 'no_session';
    case 'stale': return 'stale';
    case 'owner_only': return 'owner_only';
    case 'invalid': return 'invalid';
    case 'not_found': return 'invalid';
    default: return 'save_failed';
  }
}

/** Refusals after which the view must re-check its access (and closes if refused); others stay in the editor. */
export const ACCESS_CODES: readonly SupportDenyCode[] = ['flag_off', 'not_admin', 'session', 'no_company', 'inactive', 'audit_unavailable', 'no_session'];

export const OPERATION_TEXT: Record<string, string> = {
  company: 'Företagsuppgifter',
  moment_add: 'Moment tillagt',
  moment_update: 'Moment ändrat',
  document_add: 'Dokument tillagt',
  document_update: 'Dokument ändrat',
  document_remove: 'Dokument borttaget',
};

export const supportAdminKey = (companyId: string) => ['support-admin', companyId] as const;
