// Admin Support Mode, phase 1 (flag SUPPORT_MODE, off by default): rules shared by the support gateway and the
// read-only customer view. Browser-safe: no server imports, no database access.
import { secretState, testCompaniesOn } from '../../../supabase/functions/_shared/feature-flag';
import type { Quote } from '../quote';
import type { Json } from '@/integrations/supabase/types';

export const SUPPORT_FLAG = 'SUPPORT_MODE' as const;

/** What one gated call records in support_access_events (docs/access/support-access-events.sql). */
export type SupportAction = 'open' | 'refresh' | 'thread' | 'exit';

export type SupportDenyCode =
  | 'flag_off'
  | 'not_admin'
  | 'session'
  | 'no_company'
  | 'inactive'
  | 'audit_unavailable'
  | 'read_failed'
  | 'not_found'
  // Phase 3 (SUPPORT_ADMIN): changes.
  | 'admin_off'
  | 'no_session'
  | 'stale'
  | 'owner_only'
  | 'invalid'
  | 'save_failed'
  | 'upload_failed'
  // Phase 4 (SUPPORT_INTEGRATIONS): refusals inside the "Kanaler" tab; none of them closes the view ('invalid' above too).
  | 'integrations_off'
  | 'wa_off'
  | 'wa_failed';

/** Refusals carry a stable code in the message prefix so the browser can tell them apart without provider text. */
export const SUPPORT_DENY_TEXT: Record<SupportDenyCode, string> = {
  flag_off: 'Supportläget är inte påslaget för det här företaget.',
  not_admin: 'Du saknar behörighet.',
  session: 'Logga in igen.',
  no_company: 'Företaget finns inte.',
  inactive: 'Företaget är avaktiverat. Supportläget öppnas bara för aktiva företag.',
  audit_unavailable: 'Supportåtkomsten kan inte loggas just nu, så kundvyn öppnas inte.',
  read_failed: 'Kundvyn kunde inte läsas.',
  not_found: 'Konversationen finns inte i det här företaget.',
  admin_off: 'Ändringar i supportläget är inte påslagna för det här företaget.',
  no_session: 'Supportsessionen har gått ut. Öppna kundvyn igen.',
  stale: 'Kunden har ändrat det här sedan du öppnade det. Läs in igen och gör ändringen på nytt.',
  owner_only: 'Bara företagets ägare kan ändra det här.',
  invalid: 'Uppgifterna är inte giltiga.',
  save_failed: 'Ändringen kunde inte sparas.',
  upload_failed: 'Filen kunde inte laddas upp.',
  integrations_off: 'Kanalhjälpen i supportläget är inte påslagen för det här företaget.',
  wa_off: 'WhatsApp-anslutning är inte aktiverad.',
  wa_failed: 'WhatsApp-ändringen kunde inte sparas. Kontrollera att förfrågan fortfarande är öppen och att numret inte används av ett annat företag.',
};

const PREFIX = 'support:';
export function supportDenyMessage(code: SupportDenyCode): string {
  return `${PREFIX}${code}: ${SUPPORT_DENY_TEXT[code]}`;
}
/** The code of a refusal thrown by the gateway, or null for any other error. */
export function supportDenyCode(error: unknown): SupportDenyCode | null {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const match = /^support:([a-z_]+):/.exec(message);
  const code = match?.[1] as SupportDenyCode | undefined;
  return code && code in SUPPORT_DENY_TEXT ? code : null;
}
/** The text shown to the admin: the refusal's own sentence, never a provider or database message. */
export function supportErrorText(error: unknown): string {
  const code = supportDenyCode(error);
  return code ? SUPPORT_DENY_TEXT[code] : SUPPORT_DENY_TEXT.read_failed;
}

type Env = Record<string, string | undefined>;
/**
 * Whether SUPPORT_MODE can be on for any company, answered from the secrets alone: `off` never, `live` always, and
 * the test mode (unset or `test`) only while TEST_COMPANY is on. The gateway refuses on false before it touches the
 * database or loads the service-role client.
 */
export function supportFlagPossible(env: Env): boolean {
  const state = secretState(env[SUPPORT_FLAG]);
  if (state === 'off') return false;
  if (state === 'live') return true;
  return testCompaniesOn(env['TEST_COMPANY']);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function parseCompanyId(input: unknown): { companyId: string } {
  const value = input && typeof input === 'object' ? (input as { companyId?: unknown }).companyId : undefined;
  if (typeof value !== 'string' || !UUID.test(value)) throw new Error(supportDenyMessage('no_company'));
  return { companyId: value.toLowerCase() };
}
export function parseThreadRequest(input: unknown): { companyId: string; threadId: string } {
  const { companyId } = parseCompanyId(input);
  const value = (input as { threadId?: unknown }).threadId;
  if (typeof value !== 'string' || !UUID.test(value)) throw new Error(supportDenyMessage('not_found'));
  return { companyId, threadId: value.toLowerCase() };
}
export const SUPPORT_AVAILABILITY_MAX = 500;
export function parseCompanyIds(input: unknown): { companyIds: string[] } {
  const list = input && typeof input === 'object' ? (input as { companyIds?: unknown }).companyIds : undefined;
  if (!Array.isArray(list) || list.length > SUPPORT_AVAILABILITY_MAX) throw new Error('Ogiltig förfrågan.');
  const ids = list.filter((id): id is string => typeof id === 'string' && UUID.test(id)).map(id => id.toLowerCase());
  if (ids.length !== list.length) throw new Error('Ogiltig förfrågan.');
  return { companyIds: [...new Set(ids)] };
}

/** A 'refresh' or 'thread' access is recorded at most this often per admin, company (and conversation). */
export const SUPPORT_RECORD_REPEAT_MS = 15 * 60_000;
/** The view checks its access this often (no data read), so a lost access hides the data within it. */
export const SUPPORT_CHECK_MS = 15_000;
/** The view reads again this often; every read passes the gate again, so a lost access closes the view within it. */
export const SUPPORT_REFRESH_MS = 60_000;
/** Query keys of the support view; all start with 'support-' and are removed on refusal, exit and unmount. */
export const supportQueryKey = (companyId: string) => ['support-workspace', companyId] as const;
export const supportCheckKey = (companyId: string) => ['support-check', companyId] as const;
export const supportThreadKey = (companyId: string, threadId: string) => ['support-thread', companyId, threadId] as const;

/** Bounds of one support read; the view says when a list was cut. */
export const SUPPORT_LIMITS = {
  threads: 300,
  customers: 1000,
  quotes: 1000,
  drafts: 500,
  moments: 1000,
  documents: 500,
  threadMessages: 300,
} as const;

/**
 * Columns the support gateway reads, each list explicit so a new column never reaches the view by accident.
 * Left out on purpose: companies.inbound_address and settings, messages' provider ids, storage paths
 * (attachment_files, company_documents.file_path), delivery_error (provider text), channels.phone_number_id and
 * every email_connections credential (grant_id).
 */
export const SUPPORT_COLUMNS = {
  company: 'id,name,active,signature,reply_to_email,hourly_rate_ex_vat,travel_fee,whatsapp_auto_reply,created_at',
  customers: 'id,company_id,name,email,phone,address,place,created_at',
  quotes: 'id,company_id,thread_id,nr,version,status,lines,owners,add_on,prisform,created_at',
  drafts: 'id,company_id,thread_id,channel,text,edited,needs_review,warnings,variant,updated_at',
  moments: 'id,company_id,name,unit,hours_per_unit,material_per_unit_ex_vat,role,rot_eligible,active',
  documents: 'id,company_id,name,file_name,doc_type,description,uploaded_at',
  channels: 'id,company_id,type',
  email: 'company_id,email,provider,status',
  messages: 'id,company_id,thread_id,from,text,channel,email_subject,delivery_status,sent_at,created_at',
} as const;

export interface SupportCompany {
  id: string; name: string; active: boolean; signature: string; reply_to_email: string | null;
  hourly_rate_ex_vat: number; travel_fee: number; whatsapp_auto_reply: boolean | null; created_at: string;
}
export interface SupportThread {
  id: string; company_id: string; customer_id: string | null; channel: string; status: string; job: string | null;
  place: string | null; why: string | null; asks: Json; facts: Json; read: boolean | null; autopilot: boolean | null;
  whatsapp_auto_override: boolean | null; pending_sender: Json; suggested_merge_thread_id: string | null;
  last_message_at: string | null; last_customer_wa_at: string | null; created_at: string; updated_at: string;
}
export interface SupportCustomer { id: string; company_id: string; name: string | null; email: string | null; phone: string | null; address: string | null; place: string | null; created_at: string }
export interface SupportQuote { id: string; company_id: string; thread_id: string | null; nr: string | number | null; version: number | null; status: string | null; lines: Json; owners: number | null; add_on: boolean | null; prisform: string | null; created_at: string }
export interface SupportDraft { id: string; company_id: string; thread_id: string; channel: string | null; text: string | null; edited: boolean | null; needs_review: boolean | null; warnings: Json; variant: string | null; updated_at: string }
export interface SupportMoment { id: string; company_id: string; name: string; unit: string | null; hours_per_unit: number | null; material_per_unit_ex_vat: number | null; role: string | null; rot_eligible: boolean | null; active: boolean | null }
export interface SupportDocument { id: string; company_id: string; name: string | null; file_name: string | null; doc_type: string | null; description: string | null; uploaded_at: string | null }
export interface SupportMessage { id: string; company_id: string; thread_id: string; from: string; text: string | null; channel: string | null; email_subject: string | null; delivery_status: string | null; sent_at: string | null; created_at: string }

export interface SupportSnapshot {
  company: SupportCompany;
  threads: SupportThread[];
  customers: SupportCustomer[];
  quotes: SupportQuote[];
  drafts: SupportDraft[];
  moments: SupportMoment[];
  documents: SupportDocument[];
  channels: { type: string }[];
  email: { company_id: string; email: string | null; provider: string | null; status: string | null }[];
  /** Lists that reached their bound in SUPPORT_LIMITS. */
  truncated: string[];
  readAt: string;
}
export interface SupportThreadView { threadId: string; messages: SupportMessage[]; truncated: boolean }

/** The latest version of each quote number, newest first. */
export function latestQuotes(quotes: readonly SupportQuote[]): SupportQuote[] {
  const best = new Map<string, SupportQuote>();
  for (const quote of quotes) {
    const key = `${quote.thread_id ?? ''}:${quote.nr ?? quote.id}`;
    const seen = best.get(key);
    if (!seen || (quote.version ?? 0) > (seen.version ?? 0)) best.set(key, quote);
  }
  return [...best.values()].sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** The quote in the shape src/lib/quote.ts calculates with, the same mapping the customer workspace uses. */
export function supportQuoteForCalc(quote: SupportQuote): Quote {
  return {
    nr: String(quote.nr ?? ''),
    owners: typeof quote.owners === 'number' ? quote.owners : 1,
    addOn: quote.add_on === true,
    prisform: typeof quote.prisform === 'string' ? quote.prisform : '',
    lines: Array.isArray(quote.lines) ? (quote.lines as Quote['lines']) : [],
  };
}
