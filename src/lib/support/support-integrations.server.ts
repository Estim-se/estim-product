// Admin Support Mode, phase 4 (SUPPORT_INTEGRATIONS): reads the "Kanaler" tab for one company and runs the existing
// WhatsApp mechanism for it. Called only from support.functions.ts after the support gate and the flag checks.
// Every read is filtered on the gated company id; explicit columns only (no grant_id, no token_hash, no draft, no
// whole phone_number_id). The WhatsApp actions call src/lib/whatsapp-admin.server.ts unchanged, after checking that
// the request belongs to the gated company; that module writes its own audit_log event with the admin's user id.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { WhatsAppFailureReason, WhatsAppRequestStatus } from '../whatsapp-onboarding';
import type { OnboardingStatus } from '../onboarding';
import { supportDenyMessage } from './support-rules';
import {
  OPEN_REQUEST,
  SUPPORT_INTEGRATION_LIMITS as LIMITS,
  numberTail,
  stepStates,
  type SupportIntegrations,
  type SupportWhatsAppAction,
} from './support-integrations-rules';

type Db = SupabaseClient;
type Env = Record<string, string | undefined>;

export async function readSupportIntegrations(db: Db, companyId: string, actions: boolean, now: Date = new Date()): Promise<SupportIntegrations> {
  const [channel, requests, email, members, invitations, onboarding] = await Promise.all([
    db.from('channels').select('company_id,phone_number_id').eq('company_id', companyId).eq('type', 'wa').maybeSingle(),
    db.from('whatsapp_requests').select('id,company_id,status,phone_e164,display_name,failure_reason,created_at').eq('company_id', companyId).order('created_at', { ascending: false }).limit(LIMITS.requests),
    db.from('email_connections').select('company_id,email,provider,status,last_event_at,watch_address').eq('company_id', companyId),
    db.from('company_members').select('company_id,user_id,role').eq('company_id', companyId).eq('role', 'ägare').limit(LIMITS.owners),
    db.from('company_invitations').select('company_id,email,role,expires_at').eq('company_id', companyId).is('accepted_at', null).is('revoked_at', null).gt('expires_at', now.toISOString()).order('created_at', { ascending: false }).limit(LIMITS.invitations),
    db.from('company_onboarding').select('company_id,status,steps,updated_at').eq('company_id', companyId).maybeSingle(),
  ]);
  if ([channel, requests, email, members, invitations, onboarding].some(r => r.error)) throw new Error(supportDenyMessage('read_failed'));
  const mine = <T extends { company_id?: unknown }>(rows: T[] | null) => (rows ?? []).filter(r => r.company_id === companyId);

  const ownerIds = mine(members.data as { company_id: string; user_id: string }[] | null).map(m => m.user_id);
  const owners = await readOwners(db, ownerIds);

  const wa = channel.data as { company_id: string; phone_number_id: string | null } | null;
  const onb = onboarding.data as { company_id: string; status: OnboardingStatus; steps: unknown; updated_at: string } | null;
  return {
    whatsapp: {
      actions,
      connected: Boolean(wa && wa.company_id === companyId && wa.phone_number_id),
      numberTail: wa && wa.company_id === companyId ? numberTail(wa.phone_number_id) : null,
      requests: mine(requests.data as { company_id: string; id: string; status: WhatsAppRequestStatus; phone_e164: string; display_name: string; failure_reason: WhatsAppFailureReason | null; created_at: string }[] | null)
        .map(r => ({ id: r.id, status: r.status, phone: r.phone_e164, displayName: r.display_name, failureReason: r.failure_reason, createdAt: r.created_at })),
    },
    email: mine(email.data as { company_id: string; email: string; provider: string; status: string; last_event_at: string | null; watch_address: string | null }[] | null)
      .map(c => ({ email: c.email, provider: c.provider, status: c.status, lastEventAt: c.last_event_at, watchAddress: c.watch_address })),
    owners,
    invitations: mine(invitations.data as { company_id: string; email: string; role: string; expires_at: string | null }[] | null)
      .map(i => ({ email: i.email, role: i.role, expiresAt: i.expires_at })),
    onboarding: onb && onb.company_id === companyId ? { status: onb.status, steps: stepStates(onb.steps), updatedAt: onb.updated_at } : null,
    readAt: now.toISOString(),
  };
}

/** The owners' names and sign-in addresses, the same lookup Administration uses; nothing else from the user record. */
async function readOwners(db: Db, ids: string[]) {
  if (!ids.length) return [];
  const profiles = await db.from('profiles').select('id,display_name').in('id', ids);
  if (profiles.error) throw new Error(supportDenyMessage('read_failed'));
  const names = new Map((profiles.data ?? []).map(p => [p.id as string, (p.display_name as string | null) ?? '']));
  return Promise.all(ids.map(async id => {
    const user = await db.auth.admin.getUserById(id);
    if (user.error) throw new Error(supportDenyMessage('read_failed'));
    return { name: names.get(id) ?? '', email: user.data.user?.email ?? '' };
  }));
}

export interface WhatsAppMechanism {
  markInProgress: (admin: Db, actor: string, id: string) => Promise<void>;
  markFailed: (admin: Db, actor: string, id: string, reason: WhatsAppFailureReason, note?: string) => Promise<void>;
  markCancelled: (admin: Db, actor: string, id: string, note?: string) => Promise<void>;
  connectNumber: (admin: Db, actor: string, input: { companyId: string; phoneNumberId: string; requestId?: string | undefined }) => Promise<void>;
}

/**
 * One WhatsApp action for the gated company. A request id must name an open request of this company; otherwise
 * nothing is called. The existing mechanism's errors become one fixed refusal, so no database text reaches the view.
 */
export async function runSupportWhatsApp(db: Db, mechanism: WhatsAppMechanism, actor: string, companyId: string, action: SupportWhatsAppAction, env: Env): Promise<void> {
  if (env['WHATSAPP_ONBOARDING'] !== '1') throw new Error(supportDenyMessage('wa_off'));
  if (action.requestId) {
    const row = await db.from('whatsapp_requests').select('id,company_id,status').eq('id', action.requestId).eq('company_id', companyId).maybeSingle();
    if (row.error) throw new Error(supportDenyMessage('read_failed'));
    const request = row.data as { id: string; company_id: string; status: WhatsAppRequestStatus } | null;
    if (!request || request.company_id !== companyId || !OPEN_REQUEST.includes(request.status)) throw new Error(supportDenyMessage('wa_failed'));
  }
  try {
    if (action.kind === 'in_progress') await mechanism.markInProgress(db, actor, action.requestId);
    else if (action.kind === 'failed') await mechanism.markFailed(db, actor, action.requestId, action.reason, action.note);
    else if (action.kind === 'cancelled') await mechanism.markCancelled(db, actor, action.requestId, action.note);
    else await mechanism.connectNumber(db, actor, { companyId, phoneNumberId: action.phoneNumberId, ...(action.requestId ? { requestId: action.requestId } : {}) });
  } catch (error) {
    console.error('[support] whatsapp action failed', action.kind, error instanceof Error && error.message.length < 200 ? error.message : 'unknown');
    throw new Error(supportDenyMessage('wa_failed'));
  }
}
