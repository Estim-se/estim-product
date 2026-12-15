// Admin Support Mode, phase 4 (flag SUPPORT_INTEGRATIONS, off by default, on top of SUPPORT_MODE): rules for the
// "Kanaler" tab, where a platform admin helps one customer with WhatsApp, email and onboarding. Browser-safe: no
// server imports, no database access.
//   WhatsApp: the existing platform-admin mechanism (src/lib/whatsapp-admin.server.ts, flag WHATSAPP_ONBOARDING),
//   limited to the target company: mark a request in progress, failed or cancelled, and connect or replace the
//   number. Each action writes that mechanism's own audit_log event with the admin's user id. Nothing is sent.
//   Email: read-only. Connecting, reconnecting and disconnecting stay the customer owner's own OAuth sign-in
//   (nylas-connect is owner-only), so the tab says what the owner should do and whom to contact.
//   Onboarding: read-only status; the admin continues it from Administration, as today.
import { secretState, testCompaniesOn } from '../../../supabase/functions/_shared/feature-flag';
import type { WhatsAppFailureReason, WhatsAppRequestStatus } from '../whatsapp-onboarding';
import type { OnboardingStatus } from '../onboarding';
import { supportDenyMessage } from './support-rules';

export const SUPPORT_INTEGRATIONS_FLAG = 'SUPPORT_INTEGRATIONS' as const;

type Env = Record<string, string | undefined>;
/** As supportFlagPossible: `off` never, `live` always, the test mode only while TEST_COMPANY is on. */
export function supportIntegrationsPossible(env: Env): boolean {
  const state = secretState(env[SUPPORT_INTEGRATIONS_FLAG]);
  if (state === 'off') return false;
  if (state === 'live') return true;
  return testCompaniesOn(env['TEST_COMPANY']);
}
/** The existing WhatsApp connection mechanism is on only when WHATSAPP_ONBOARDING is exactly '1'. */
export const whatsAppOnboardingOn = (env: Env) => env['WHATSAPP_ONBOARDING'] === '1';

export const SUPPORT_INTEGRATION_LIMITS = { requests: 10, invitations: 20, owners: 20 } as const;

export interface SupportWhatsAppRequest {
  id: string;
  status: WhatsAppRequestStatus;
  phone: string;
  displayName: string;
  failureReason: WhatsAppFailureReason | null;
  createdAt: string;
}
export interface SupportEmailConnection {
  email: string;
  provider: string;
  status: string;
  lastEventAt: string | null;
  watchAddress: string | null;
}
export interface SupportOwner { name: string; email: string }
export interface SupportInvitation { email: string; role: string; expiresAt: string | null }
export interface SupportIntegrations {
  whatsapp: {
    /** WHATSAPP_ONBOARDING is on, so the actions can be offered. */
    actions: boolean;
    connected: boolean;
    /** The last four digits of the connected phone_number_id, never the whole id. */
    numberTail: string | null;
    requests: SupportWhatsAppRequest[];
  };
  email: SupportEmailConnection[];
  owners: SupportOwner[];
  invitations: SupportInvitation[];
  onboarding: null | { status: OnboardingStatus; steps: { step: string; state: StepState }[]; updatedAt: string };
  readAt: string;
}

export const OPEN_REQUEST: readonly WhatsAppRequestStatus[] = ['requested', 'in_progress'];
export const WA_STATUS_TEXT: Record<WhatsAppRequestStatus, string> = { requested: 'Begärd', in_progress: 'Pågår', connected: 'Ansluten', failed: 'Misslyckad', cancelled: 'Avbruten' };
export const WA_REASON_TEXT: Record<WhatsAppFailureReason, string> = {
  number_in_whatsapp_app: 'Numret används i WhatsApp-appen',
  code_not_received: 'Koden kom inte fram',
  display_name_rejected: 'Visningsnamnet godkändes inte',
  other: 'Annat',
};
export const EMAIL_STATUS_TEXT: Record<string, string> = { active: 'Ansluten', expired: 'Har gått ut', revoked: 'Frånkopplad' };
export const EMAIL_PROVIDER_TEXT: Record<string, string> = { google: 'Google', microsoft: 'Microsoft 365', imap: 'Annan e-postleverantör' };
export const ONBOARDING_STATUS_TEXT: Record<OnboardingStatus, string> = {
  draft: 'Förbereds av estim',
  ready_for_customer: 'Väntar på kunden',
  in_progress: 'Kunden fyller i',
  approved: 'Godkänd, inte tillämpad',
  applied: 'Klar',
};

/** What the admin tells the customer about the mailbox; the connection itself is always the owner's own sign-in. */
export function emailGuidance(connections: readonly SupportEmailConnection[]): string {
  const active = connections.find(c => c.status === 'active');
  if (active) return 'E-posten är ansluten. Kontakta ägaren om den ska bytas eller kopplas från.';
  if (connections.some(c => c.status === 'expired')) return 'Anslutningen har gått ut. Be ägaren logga in igen under Inställningar → Kanaler.';
  return 'Ingen e-post är ansluten. Be ägaren ansluta e-posten under Inställningar → Kanaler; inloggningen hos Google eller Microsoft görs av ägaren själv.';
}

export type StepState = 'prepared' | 'skipped' | 'confirmed';
export const STEP_STATE_TEXT: Record<StepState, string> = { prepared: 'Förberett', skipped: 'Hoppas över', confirmed: 'Bekräftat' };
export const STEP_TEXT: Record<string, string> = { team: 'Team', company: 'Företag', prices: 'Priser', moments: 'Moment', documents: 'Dokument', channels: 'Kanaler', ai: 'AI', tender: 'Anbud' };

/** Each onboarding step's state from the row's steps object ({ key: { status } }); internal keys (_invitations) are left out. */
export function stepStates(steps: unknown): { step: string; state: StepState }[] {
  if (!steps || typeof steps !== 'object' || Array.isArray(steps)) return [];
  const out: { step: string; state: StepState }[] = [];
  for (const [key, value] of Object.entries(steps as Record<string, unknown>)) {
    if (!/^[a-z][a-z_]{0,29}$/.test(key) || !value || typeof value !== 'object') continue;
    const state = (value as { status?: unknown }).status;
    if (state === 'prepared' || state === 'skipped' || state === 'confirmed') out.push({ step: key, state });
  }
  return out.sort((a, b) => a.step.localeCompare(b.step));
}

/** The last four digits only; anything else gives null. */
export function numberTail(id: unknown): string | null {
  return typeof id === 'string' && /^\d{4,100}$/.test(id) ? id.slice(-4) : null;
}

export type SupportWhatsAppAction =
  | { kind: 'in_progress'; requestId: string }
  | { kind: 'failed'; requestId: string; reason: WhatsAppFailureReason; note?: string }
  | { kind: 'cancelled'; requestId: string; note?: string }
  | { kind: 'connect'; phoneNumberId: string; requestId?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REASONS = Object.keys(WA_REASON_TEXT) as WhatsAppFailureReason[];
const invalid = () => new Error(supportDenyMessage('invalid'));

function note(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.length > 200) throw invalid();
  return value.trim() || undefined;
}
function requestId(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw invalid();
  return value.toLowerCase();
}

/** Parses one WhatsApp action; the company always comes from the gated companyId, never from the action. */
export function parseWhatsAppAction(input: unknown): SupportWhatsAppAction {
  const raw = input && typeof input === 'object' ? (input as { action?: unknown }).action : undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid();
  const a = raw as Record<string, unknown>;
  if ('companyId' in a) throw invalid();
  switch (a['kind']) {
    case 'in_progress': return { kind: 'in_progress', requestId: requestId(a['requestId']) };
    case 'failed': {
      const reason = a['reason'];
      if (typeof reason !== 'string' || !REASONS.includes(reason as WhatsAppFailureReason)) throw invalid();
      const n = note(a['note']);
      return { kind: 'failed', requestId: requestId(a['requestId']), reason: reason as WhatsAppFailureReason, ...(n ? { note: n } : {}) };
    }
    case 'cancelled': {
      const n = note(a['note']);
      return { kind: 'cancelled', requestId: requestId(a['requestId']), ...(n ? { note: n } : {}) };
    }
    case 'connect': {
      const id = typeof a['phoneNumberId'] === 'string' ? a['phoneNumberId'].trim() : '';
      if (!/^\d{1,100}$/.test(id)) throw invalid();
      return { kind: 'connect', phoneNumberId: id, ...(a['requestId'] !== undefined && a['requestId'] !== null ? { requestId: requestId(a['requestId']) } : {}) };
    }
    default: throw invalid();
  }
}

export const supportIntegrationsKey = (companyId: string) => ['support-integrations', companyId] as const;
