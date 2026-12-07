// Platform-admin handling of WhatsApp connection requests (flag WHATSAPP_ONBOARDING). Callers check the platform
// role with requirePlatformAdmin on the user's own client before the service-role client is loaded.
import type { SupabaseClient } from '@supabase/supabase-js';
import { readAccess } from './access.server';
import type { WhatsAppFailureReason, WhatsAppRequestStatus } from './whatsapp-onboarding';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any>;

export const WA_NUMBER_TAKEN = 'Kunde inte spara WhatsApp-numret. Kontrollera att det inte används av ett annat företag.';
const OPEN: WhatsAppRequestStatus[] = ['requested', 'in_progress'];

export interface AdminWhatsAppRequest { id: string; companyId: string; companyName: string; phone: string; displayName: string; createdAt: string; status: WhatsAppRequestStatus }
export interface AdminCompanyWhatsApp { companyId: string; phoneNumberId: string | null; requestStatus: WhatsAppRequestStatus | null }

export async function requirePlatformAdmin(userDb: Db, userId: string) {
  const access = await readAccess(userDb, userId);
  if (!access.platform) throw new Error('Du saknar behörighet.');
}

async function audit(admin: Db, companyId: string, actor: string, event: string, before: unknown, after: unknown) {
  const saved = await admin.from('audit_log').insert({ company_id: companyId, user_id: actor, event, before, after });
  if (saved.error) throw new Error('Händelsen kunde inte sparas.');
}

export async function listOpenRequests(admin: Db): Promise<AdminWhatsAppRequest[]> {
  const rows = await admin.from('whatsapp_requests').select('id,company_id,phone_e164,display_name,created_at,status').in('status', OPEN).order('created_at', { ascending: true });
  if (rows.error) throw new Error('Kunde inte läsa WhatsApp-förfrågningarna.');
  const ids = [...new Set((rows.data ?? []).map(r => r.company_id as string))];
  const companies = ids.length ? await admin.from('companies').select('id,name').in('id', ids) : { data: [], error: null };
  if (companies.error) throw new Error('Kunde inte läsa företagen.');
  const names = new Map((companies.data ?? []).map(c => [c.id as string, c.name as string]));
  return (rows.data ?? []).map(r => ({ id: r.id, companyId: r.company_id, companyName: names.get(r.company_id) ?? '', phone: r.phone_e164, displayName: r.display_name, createdAt: r.created_at, status: r.status }));
}

export async function companyWhatsApp(admin: Db, companyIds: string[]): Promise<AdminCompanyWhatsApp[]> {
  if (!companyIds.length) return [];
  const [channels, requests] = await Promise.all([
    admin.from('channels').select('company_id,phone_number_id').eq('type', 'wa').in('company_id', companyIds),
    admin.from('whatsapp_requests').select('company_id,status,created_at').in('company_id', companyIds).order('created_at', { ascending: false }),
  ]);
  if (channels.error || requests.error) throw new Error('Kunde inte läsa WhatsApp-status.');
  return companyIds.map(companyId => ({
    companyId,
    phoneNumberId: (channels.data ?? []).find(c => c.company_id === companyId)?.phone_number_id ?? null,
    requestStatus: (requests.data ?? []).find(r => r.company_id === companyId)?.status ?? null,
  }));
}

async function openRequest(admin: Db, id: string) {
  const row = await admin.from('whatsapp_requests').select('id,company_id,status').eq('id', id).maybeSingle();
  if (row.error) throw new Error('Kunde inte läsa förfrågan.');
  if (!row.data || !OPEN.includes(row.data.status)) throw new Error('Förfrågan är inte längre öppen.');
  return row.data as { id: string; company_id: string; status: WhatsAppRequestStatus };
}

async function setStatus(
  admin: Db, actor: string, id: string, status: WhatsAppRequestStatus, event: string,
  failureReason: WhatsAppFailureReason | null = null, note?: string,
) {
  const request = await openRequest(admin, id);
  const saved = await admin.from('whatsapp_requests').update({ status, failure_reason: failureReason }).eq('id', id).in('status', OPEN).select('id');
  if (saved.error || !saved.data?.length) throw new Error('Förfrågan kunde inte uppdateras.');
  const cleanNote = note?.trim().slice(0, 200) || undefined;
  const label = cleanNote ? `${event}: ${cleanNote}` : event;
  await audit(
    admin, request.company_id, actor, label,
    { request_id: id, status: request.status },
    { request_id: id, status, ...(failureReason ? { failure_reason: failureReason } : {}), ...(cleanNote ? { note: cleanNote } : {}) },
  );
}

export const markInProgress = (admin: Db, actor: string, id: string) => setStatus(admin, actor, id, 'in_progress', 'WhatsApp-anslutning pågår');
export const markFailed = (admin: Db, actor: string, id: string, reason: WhatsAppFailureReason, note?: string) =>
  setStatus(admin, actor, id, 'failed', 'WhatsApp-anslutning misslyckades', reason, note);
export const markCancelled = (admin: Db, actor: string, id: string, note?: string) =>
  setStatus(admin, actor, id, 'cancelled', 'WhatsApp-förfrågan avslutad', null, note);

/** Same validation and uniqueness handling as saveWhatsAppChannel, for the given company only. */
export async function connectNumber(admin: Db, actor: string, input: { companyId: string; phoneNumberId: string; requestId?: string | undefined }) {
  if (!/^\d{1,100}$/.test(input.phoneNumberId)) throw new Error('phone_number_id får bara innehålla siffror.');
  if (input.requestId) {
    const request = await openRequest(admin, input.requestId);
    if (request.company_id !== input.companyId) throw new Error('Förfrågan hör till ett annat företag.');
  }
  const taken = await admin.from('channels').select('company_id').eq('phone_number_id', input.phoneNumberId).neq('company_id', input.companyId).limit(1);
  if (taken.error || taken.data?.length) throw new Error(WA_NUMBER_TAKEN);
  const before = await admin.from('channels').select('phone_number_id').eq('company_id', input.companyId).eq('type', 'wa').maybeSingle();
  const saved = await admin.from('channels').upsert({ company_id: input.companyId, type: 'wa', phone_number_id: input.phoneNumberId }, { onConflict: 'company_id,type' });
  if (saved.error) throw new Error(WA_NUMBER_TAKEN);
  const closed = await admin.from('whatsapp_requests').update({ status: 'connected', failure_reason: null }).eq('company_id', input.companyId).in('status', OPEN).select('id');
  if (closed.error) throw new Error('Numret sparades men förfrågan kunde inte uppdateras.');
  await audit(admin, input.companyId, actor, 'WhatsApp-nummer kopplat', { phone_number_id: before.data?.phone_number_id ?? null }, { phone_number_id: input.phoneNumberId, request_ids: (closed.data ?? []).map(r => r.id) });
}

/** Short internal notice about a new request; skipped unless WHATSAPP_REQUEST_NOTIFY_EMAIL and Resend are set. */
export async function notifyNewRequest(env: Record<string, string | undefined> = process.env) {
  const to = env['WHATSAPP_REQUEST_NOTIFY_EMAIL']?.trim();
  if (!to) return;
  const { isResendEnabled, sendResendSystemEmail } = await import('./resend.server');
  if (!isResendEnabled(env)) return;
  const text = 'En ny WhatsApp-förfrågan väntar under WhatsApp att ansluta i administrationen.';
  try { await sendResendSystemEmail({ to, subject: 'Ny WhatsApp-förfrågan', text, html: `<p>${text}</p>` }, env); }
  catch { /* the request itself is saved; the notice is best effort */ }
}
