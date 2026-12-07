import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuditHistory } from '@/components/estim/audit-history';
import { auditEventOptions, auditPersonOptions, filterAuditItems } from '@/lib/audit-filter';

const now = new Date();
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();

const sampleAudit = [
  { id: 'a1', created_at: hoursAgo(1), event: 'Svar godkänt', actor_name: 'Anna', approved_name: 'Erik', after: null },
  { id: 'a2', created_at: daysAgo(3), event: 'Offert ändrad', actor_name: 'Anna', approved_name: '', after: null },
  { id: 'a3', created_at: daysAgo(45), event: 'E-post ansluten', actor_name: 'Karin', approved_name: '', after: null },
];

const ws = vi.hoisted(() => ({ lazy: false, read: vi.fn() }));
vi.mock('@/components/estim/workspace-provider', () => ({
  useWorkspace: () => ({ data: ws.lazy ? { lazy: true, company: { id: 'c1' }, audit: [] } : { audit: sampleAudit } }),
}));
vi.mock('@tanstack/react-start', async (importOriginal) => ({ ...await importOriginal<typeof import('@tanstack/react-start')>(), useServerFn: (fn: unknown) => fn }));
vi.mock('@/lib/thread-history.functions', () => ({ getCompanyAudit: ws.read }));

afterEach(cleanup);

describe('AuditHistory filtering', () => {
  it('filters by event type, person, search text and time period', () => {
    render(<AuditHistory />);
    const rows = () => screen.getAllByRole('row').slice(1);
    expect(rows()).toHaveLength(3);

    fireEvent.change(screen.getByLabelText('Händelsetyp'), { target: { value: 'Offert ändrad' } });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.textContent).toContain('Offert ändrad av Anna');

    fireEvent.click(screen.getByRole('button', { name: 'Rensa filter' }));
    expect(rows()).toHaveLength(3);

    // Filtering by approver name finds Svar godkänt approved by Erik.
    fireEvent.change(screen.getByLabelText('Person'), { target: { value: 'Erik' } });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.textContent).toContain('Svar godkänt');

    fireEvent.click(screen.getByRole('button', { name: 'Rensa filter' }));
    fireEvent.change(screen.getByLabelText('Tidsperiod'), { target: { value: '7d' } });
    expect(rows()).toHaveLength(2);

    fireEvent.change(screen.getByLabelText('Sök händelser'), { target: { value: 'karin' } });
    expect(screen.getByRole('status').textContent).toContain('Inga händelser matchar filtret');
  });

  it('pure helpers extract sorted Swedish options and filter by period', () => {
    const fixedNow = new Date('2026-12-06T15:00:00Z');
    const items = [
      { id: '1', created_at: '2026-12-06T09:00:00Z', event: 'Offert ändrad', actor_name: 'Åsa', approved_name: '' },
      { id: '2', created_at: '2026-12-01T09:00:00Z', event: 'Svar godkänt', actor_name: 'Bo', approved_name: 'Erik' },
      { id: '3', created_at: '2026-10-01T09:00:00Z', event: 'E-post ansluten', actor_name: 'Karin', approved_name: '' },
    ];
    expect(auditEventOptions(items)).toEqual(['E-post ansluten', 'Offert ändrad', 'Svar godkänt']);
    expect(auditPersonOptions(items)).toEqual(['Bo', 'Erik', 'Karin', 'Åsa']);
    expect(filterAuditItems(items, { query: '', event: '', person: '', period: 'today' }, fixedNow).map(i => i.id)).toEqual(['1']);
    expect(filterAuditItems(items, { query: '', event: '', person: '', period: '7d' }, fixedNow).map(i => i.id)).toEqual(['1', '2']);
    expect(filterAuditItems(items, { query: '', event: '', person: '', period: '30d' }, fixedNow).map(i => i.id)).toEqual(['1', '2']);
  });
});

describe('AuditHistory with LAZY_INBOX', () => {
  it('reads the whole event list itself, since the workspace holds only the latest events', async () => {
    ws.lazy = true; ws.read.mockResolvedValue(sampleAudit);
    render(<QueryClientProvider client={new QueryClient()}><AuditHistory /></QueryClientProvider>);
    expect(await screen.findByText(/Offert ändrad av Anna/)).toBeDefined();
    expect(screen.getAllByRole('row').slice(1)).toHaveLength(3);
    expect(ws.read).toHaveBeenCalledTimes(1);
    ws.lazy = false;
  });
});
