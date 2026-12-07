// Pure helpers for the platform admin Dashboard: groups open cases, onboardings, deletions,
// company health signals and recent activity without touching server/DB clients.
import { invitationStatus } from './access-rules';
import type { OnboardingStatus } from './onboarding';
import type { WhatsAppFailureReason, WhatsAppRequestStatus } from './whatsapp-onboarding';

export const INACTIVE_COMPANY_DAYS = 30;
const DAY_MS = 86_400_000;

export interface AdminDashboardCompany {
  id: string;
  name: string;
  active: boolean;
  activity: string;
  requests: number;
  members: Array<{ user_id: string; email: string; name: string; role: string }>;
  invitations: Array<{ id: string; email: string; role: string; expires_at: string; accepted_at: string | null; revoked_at: string | null }>;
  audit: Array<{ id: string; event: string; actor_name?: string | null; created_at: string }>;
  mailboxConnected?: boolean | undefined;
  mailboxText?: string | undefined;
  deletionText?: string | undefined;
}

export interface AdminDashboardWhatsAppRequest {
  id: string;
  companyId: string;
  companyName: string;
  phone: string;
  displayName: string;
  createdAt: string;
  status: WhatsAppRequestStatus;
}

export interface AdminDashboardOnboardingRow {
  companyId: string;
  status: OnboardingStatus;
  followUpAt?: string | null | undefined;
  contactName?: string | null | undefined;
  contactPhone?: string | null | undefined;
  preferredMethod?: 'self' | 'phone' | 'admin_does_all' | null | undefined;
}

export interface AdminExpiredEmail {
  companyId: string;
  email: string;
  provider: string;
}

export interface AdminFailedWhatsApp {
  id: string;
  companyId: string;
  phone: string;
  displayName: string;
  failureReason: WhatsAppFailureReason | null;
  createdAt: string;
}

export interface AdminRetentionSummary {
  enabled: boolean;
  accounts: boolean;
  companies: boolean;
  accountDeletionEnabled: boolean;
  companyDeletionEnabled: boolean;
  waiting: { accounts: number; companies: number };
}

export interface AdminDashboardHealth {
  expiredEmails: AdminExpiredEmail[];
  failedWhatsApp: AdminFailedWhatsApp[];
  onboardings: AdminDashboardOnboardingRow[];
  retention: AdminRetentionSummary;
}

export const EMPTY_DASHBOARD_HEALTH: AdminDashboardHealth = {
  expiredEmails: [],
  failedWhatsApp: [],
  onboardings: [],
  retention: {
    enabled: false,
    accounts: false,
    companies: false,
    accountDeletionEnabled: false,
    companyDeletionEnabled: false,
    waiting: { accounts: 0, companies: 0 },
  },
};

export const ONBOARDING_STATUS_LABEL: Record<OnboardingStatus, string> = {
  draft: 'Utkast',
  ready_for_customer: 'Skickad till kund',
  in_progress: 'Pågår hos kund',
  approved: 'Godkänd av kund',
  applied: 'Klar',
};

export const ONBOARDING_METHOD_LABEL: Record<'self' | 'phone' | 'admin_does_all', string> = {
  self: 'Kunden gör själv',
  phone: 'Genomgång per telefon',
  admin_does_all: 'estim gör allt',
};

export type FollowUpState = 'overdue' | 'today' | 'upcoming' | null;

export function todayIsoDate(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function classifyFollowUp(followUpAt: string | null | undefined, today: string): FollowUpState {
  if (!followUpAt) return null;
  if (followUpAt < today) return 'overdue';
  if (followUpAt === today) return 'today';
  return 'upcoming';
}

export interface DashboardOnboardingItem {
  companyId: string;
  companyName: string;
  status: OnboardingStatus;
  statusLabel: string;
  followUpAt: string | null;
  followUpState: FollowUpState;
  contactName: string | null;
  contactPhone: string | null;
  methodLabel: string | null;
}

export interface DashboardRecentEvent {
  id: string;
  companyId: string;
  companyName: string;
  event: string;
  actorName: string | null;
  createdAt: string;
}

export function buildAdminDashboard(input: {
  companies: AdminDashboardCompany[];
  waRequests: AdminDashboardWhatsAppRequest[];
  onboardingRows: AdminDashboardOnboardingRow[];
  health?: AdminDashboardHealth | null | undefined;
  now?: Date | undefined;
}) {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const today = todayIsoDate(now);
  const health = input.health ?? EMPTY_DASHBOARD_HEALTH;
  const companyMap = new Map(input.companies.map(c => [c.id, c]));
  const openWaCompanyIds = new Set(input.waRequests.map(r => r.companyId));

  // 1. Incoming actionable cases
  const deactivatedWithMailbox = input.companies
    .filter(c => !c.active && c.mailboxConnected)
    .map(c => ({ companyId: c.id, companyName: c.name, text: c.mailboxText || 'E-posten är fortfarande kopplad.' }));

  const expiredEmails = health.expiredEmails
    .filter(e => companyMap.get(e.companyId)?.active)
    .map(e => ({ ...e, companyName: companyMap.get(e.companyId)?.name ?? '' }));

  const failedWhatsApp = health.failedWhatsApp
    .filter(f => companyMap.has(f.companyId) && !openWaCompanyIds.has(f.companyId))
    .map(f => ({ ...f, companyName: companyMap.get(f.companyId)?.name ?? '' }));

  const openCasesByCompany = new Map<string, number>();
  const bumpCase = (companyId: string) => openCasesByCompany.set(companyId, (openCasesByCompany.get(companyId) ?? 0) + 1);
  for (const r of input.waRequests) bumpCase(r.companyId);
  for (const m of deactivatedWithMailbox) bumpCase(m.companyId);
  for (const e of expiredEmails) bumpCase(e.companyId);
  for (const f of failedWhatsApp) bumpCase(f.companyId);

  const openCasesTotal =
    input.waRequests.length +
    deactivatedWithMailbox.length +
    expiredEmails.length +
    failedWhatsApp.length;

  // 2. Ongoing onboardings (merge status rows with richer admin metadata when available)
  const mergedOnboardings = new Map<string, AdminDashboardOnboardingRow>();
  for (const r of input.onboardingRows) {
    if (r.status !== 'applied') mergedOnboardings.set(r.companyId, r);
  }
  for (const r of health.onboardings) {
    if (r.status !== 'applied') mergedOnboardings.set(r.companyId, { ...(mergedOnboardings.get(r.companyId) ?? {}), ...r });
  }
  const followRank = (s: FollowUpState) => (s === 'overdue' ? 0 : s === 'today' ? 1 : s === 'upcoming' ? 2 : 3);
  const onboardings: DashboardOnboardingItem[] = [...mergedOnboardings.values()]
    .filter(r => companyMap.has(r.companyId))
    .map(r => {
      const followUpAt = r.followUpAt ?? null;
      return {
        companyId: r.companyId,
        companyName: companyMap.get(r.companyId)!.name,
        status: r.status,
        statusLabel: ONBOARDING_STATUS_LABEL[r.status],
        followUpAt,
        followUpState: classifyFollowUp(followUpAt, today),
        contactName: r.contactName ?? null,
        contactPhone: r.contactPhone ?? null,
        methodLabel: r.preferredMethod ? ONBOARDING_METHOD_LABEL[r.preferredMethod] : null,
      };
    })
    .sort((a, b) => {
      const diff = followRank(a.followUpState) - followRank(b.followUpState);
      if (diff !== 0) return diff;
      if (a.followUpAt && b.followUpAt && a.followUpAt !== b.followUpAt) return a.followUpAt.localeCompare(b.followUpAt);
      return a.companyName.localeCompare(b.companyName, 'sv');
    });
  const dueFollowUps = onboardings.filter(o => o.followUpState === 'overdue' || o.followUpState === 'today').length;

  // 3. Pending deletions (companies + accounts without company)
  const deletionCompanies = input.companies
    .filter(c => !c.active && Boolean(c.deletionText))
    .map(c => ({ companyId: c.id, companyName: c.name, deletionText: c.deletionText! }));
  const retention = health.retention;
  const gdprWarning =
    retention.enabled &&
    ((retention.accounts && !retention.accountDeletionEnabled) || (retention.companies && !retention.companyDeletionEnabled));
  const deletionTotal = deletionCompanies.length + (retention.enabled ? retention.waiting.accounts : 0);

  // 4. Companies needing attention
  const noMembers = input.companies
    .filter(c => c.active && c.members.length === 0)
    .map(c => {
      const pendingInvites = c.invitations.filter(i => invitationStatus(i, nowMs) === 'Skickad').length;
      const expiredInvites = c.invitations.filter(i => invitationStatus(i, nowMs) === 'Utgången').length;
      return { companyId: c.id, companyName: c.name, pendingInvites, expiredInvites };
    });

  const expiredInviteCompanies = input.companies
    .filter(c => c.active && c.members.length > 0)
    .map(c => {
      const memberEmails = new Set(c.members.map(m => m.email.toLowerCase()));
      const activeInviteEmails = new Set(
        c.invitations.filter(i => invitationStatus(i, nowMs) === 'Skickad').map(i => i.email.toLowerCase()),
      );
      const expiredEmailsList = [
        ...new Set(
          c.invitations
            .filter(i => invitationStatus(i, nowMs) === 'Utgången')
            .map(i => i.email.toLowerCase())
            .filter(email => !memberEmails.has(email) && !activeInviteEmails.has(email)),
        ),
      ];
      return { companyId: c.id, companyName: c.name, expiredCount: expiredEmailsList.length, emails: expiredEmailsList };
    })
    .filter(c => c.expiredCount > 0);

  const inactiveCutoff = nowMs - INACTIVE_COMPANY_DAYS * DAY_MS;
  const inactiveCompanies = input.companies
    .filter(c => c.active && c.members.length > 0 && Date.parse(c.activity) < inactiveCutoff)
    .map(c => ({
      companyId: c.id,
      companyName: c.name,
      activity: c.activity,
      daysInactive: Math.max(INACTIVE_COMPANY_DAYS, Math.floor((nowMs - Date.parse(c.activity)) / DAY_MS)),
    }))
    .sort((a, b) => b.daysInactive - a.daysInactive);

  const attentionTotal = noMembers.length + expiredInviteCompanies.length + inactiveCompanies.length;

  // 5. Recent activity across all companies
  const recentEvents: DashboardRecentEvent[] = input.companies
    .flatMap(c =>
      c.audit.map(ev => ({
        id: `${c.id}:${ev.id}`,
        companyId: c.id,
        companyName: c.name,
        event: ev.event,
        actorName: ev.actor_name ?? null,
        createdAt: ev.created_at,
      })),
    )
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, 8);

  return {
    openCasesByCompany,
    openCasesTotal,
    deactivatedWithMailbox,
    expiredEmails,
    failedWhatsApp,
    onboardings,
    dueFollowUps,
    deletions: {
      companies: deletionCompanies,
      retention,
      gdprWarning,
      total: deletionTotal,
    },
    attention: {
      noMembers,
      expiredInvites: expiredInviteCompanies,
      inactive: inactiveCompanies,
      total: attentionTotal,
    },
    recentEvents,
  };
}
