import { describe, expect, it } from 'vitest';
import { buildAdminDashboard, classifyFollowUp, type AdminDashboardCompany } from '@/lib/admin-dashboard';

const NOW = new Date('2026-12-07T12:00:00Z');

const company = (overrides: Partial<AdminDashboardCompany> & Pick<AdminDashboardCompany, 'id' | 'name'>): AdminDashboardCompany => ({
  active: true,
  activity: '2026-12-05T10:00:00Z',
  requests: 5,
  members: [{ user_id: 'u1', email: 'ada@test.se', name: 'Ada', role: 'ägare' }],
  invitations: [],
  audit: [],
  ...overrides,
});

describe('admin dashboard pure model', () => {
  it('classifies onboarding follow-up dates relative to today', () => {
    expect(classifyFollowUp('2026-12-06', '2026-12-07')).toBe('overdue');
    expect(classifyFollowUp('2026-12-07', '2026-12-07')).toBe('today');
    expect(classifyFollowUp('2026-12-08', '2026-12-07')).toBe('upcoming');
    expect(classifyFollowUp(null, '2026-12-07')).toBeNull();
  });

  it('aggregates incoming cases, skips failed WhatsApp when an open request exists, and counts per company', () => {
    const c1 = company({ id: 'c1', name: 'Aktivt El' });
    const c2 = company({ id: 'c2', name: 'Avaktiverat El', active: false, mailboxConnected: true, mailboxText: 'Kvar' });
    const c3 = company({ id: 'c3', name: 'Misslyckat El' });

    const model = buildAdminDashboard({
      companies: [c1, c2, c3],
      waRequests: [{ id: 'w1', companyId: 'c1', companyName: 'Aktivt El', phone: '+46700000001', displayName: 'Aktivt', createdAt: '2026-12-07T08:00:00Z', status: 'requested' }],
      onboardingRows: [],
      health: {
        expiredEmails: [
          { companyId: 'c1', email: 'info@aktivt.se', provider: 'google' },
          { companyId: 'c2', email: 'info@avaktiverat.se', provider: 'google' }, // inactive company -> handled by deactivatedWithMailbox
        ],
        failedWhatsApp: [
          { id: 'f1', companyId: 'c1', phone: '+46700000001', displayName: 'Aktivt', failureReason: 'other', createdAt: '2026-12-06T08:00:00Z' }, // superseded by open request
          { id: 'f2', companyId: 'c3', phone: '+46700000003', displayName: 'Misslyckat', failureReason: 'code_not_received', createdAt: '2026-12-06T08:00:00Z' },
        ],
        onboardings: [],
        retention: { enabled: false, accounts: false, companies: false, accountDeletionEnabled: false, companyDeletionEnabled: false, waiting: { accounts: 0, companies: 0 } },
      },
      now: NOW,
    });

    expect(model.openCasesTotal).toBe(4);
    expect(model.openCasesByCompany.get('c1')).toBe(2); // WA request + expired email
    expect(model.openCasesByCompany.get('c2')).toBe(1); // deactivated with mailbox
    expect(model.openCasesByCompany.get('c3')).toBe(1); // failed WA
    expect(model.expiredEmails.map(e => e.companyId)).toEqual(['c1']);
    expect(model.failedWhatsApp.map(f => f.companyId)).toEqual(['c3']);
  });

  it('sorts ongoing onboardings with overdue and today follow-ups first and ignores applied ones', () => {
    const companies = [
      company({ id: 'a', name: 'Alfa' }),
      company({ id: 'b', name: 'Beta' }),
      company({ id: 'c', name: 'Gamma' }),
      company({ id: 'd', name: 'Delta' }),
    ];
    const model = buildAdminDashboard({
      companies,
      waRequests: [],
      onboardingRows: [
        { companyId: 'a', status: 'draft' },
        { companyId: 'd', status: 'applied' },
      ],
      health: {
        expiredEmails: [],
        failedWhatsApp: [],
        onboardings: [
          { companyId: 'b', status: 'ready_for_customer', followUpAt: '2026-12-07' },
          { companyId: 'c', status: 'in_progress', followUpAt: '2026-12-05' },
        ],
        retention: { enabled: false, accounts: false, companies: false, accountDeletionEnabled: false, companyDeletionEnabled: false, waiting: { accounts: 0, companies: 0 } },
      },
      now: NOW,
    });

    expect(model.onboardings.map(o => [o.companyId, o.followUpState])).toEqual([
      ['c', 'overdue'],
      ['b', 'today'],
      ['a', null],
    ]);
    expect(model.dueFollowUps).toBe(2);
  });

  it('detects companies without members, expired invites, 30+ day inactivity, deletions, and newest events', () => {
    const companies = [
      company({ id: 'no-mem', name: 'Tomt AB', members: [], invitations: [{ id: 'i1', email: 'a@b.se', role: 'ägare', expires_at: '2026-12-01T00:00:00Z', accepted_at: null, revoked_at: null }] }),
      company({
        id: 'stale', name: 'Tyst AB', activity: '2026-10-01T00:00:00Z',
        invitations: [{ id: 'i2', email: 'old@b.se', role: 'användare', expires_at: '2026-11-01T00:00:00Z', accepted_at: null, revoked_at: null }],
        audit: [{ id: 'e1', event: 'Företag aktiverat', actor_name: 'Admin', created_at: '2026-12-06T09:00:00Z' }],
      }),
      company({
        id: 'del', name: 'Bort AB', active: false, deletionText: 'Raderas om 7 dagar.',
        audit: [{ id: 'e2', event: 'Företag avaktiverat', actor_name: 'Admin', created_at: '2026-12-07T10:00:00Z' }],
      }),
    ];
    const model = buildAdminDashboard({
      companies,
      waRequests: [],
      onboardingRows: [],
      health: {
        expiredEmails: [],
        failedWhatsApp: [],
        onboardings: [],
        retention: { enabled: true, accounts: true, companies: true, accountDeletionEnabled: false, companyDeletionEnabled: true, waiting: { accounts: 2, companies: 1 } },
      },
      now: NOW,
    });

    expect(model.attention.noMembers.map(x => x.companyId)).toEqual(['no-mem']);
    expect(model.attention.noMembers[0]?.expiredInvites).toBe(1);
    expect(model.attention.expiredInvites.map(x => x.companyId)).toEqual(['stale']);
    expect(model.attention.inactive.map(x => x.companyId)).toEqual(['stale']);
    expect(model.deletions.companies.map(x => x.companyId)).toEqual(['del']);
    expect(model.deletions.gdprWarning).toBe(true);
    expect(model.deletions.total).toBe(3); // 1 company + 2 accounts
    expect(model.recentEvents.map(e => e.event)).toEqual(['Företag avaktiverat', 'Företag aktiverat']);
  });
});
