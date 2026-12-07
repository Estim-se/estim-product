import { describe, expect, it, vi } from 'vitest';
import { connectNumber, listOpenRequests, markCancelled, markFailed, markInProgress, requirePlatformAdmin, WA_NUMBER_TAKEN } from '@/lib/whatsapp-admin.server';
import { cardState } from '@/lib/whatsapp-onboarding';

type Row = Record<string, unknown>;
// Minimal in-memory stand-in for the Supabase query builder (only the calls the module makes).
function fakeDb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const rows = (tables[table] ??= []);
    const filters: ((r: Row) => boolean)[] = [];
    let op: { kind: 'select' } | { kind: 'update'; patch: Row } = { kind: 'select' };
    let single = false;
    const run = () => {
      const hit = rows.filter(r => filters.every(f => f(r)));
      if (op.kind === 'update') { const patch = op.patch; hit.forEach(r => Object.assign(r, patch)); }
      return { data: single ? hit[0] ?? null : hit.map(r => ({ ...r })), error: null };
    };
    const b: Record<string, unknown> = {
      select: () => b, order: () => b, limit: () => b,
      eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return b; },
      neq: (k: string, v: unknown) => { filters.push(r => r[k] !== v); return b; },
      in: (k: string, v: unknown[]) => { filters.push(r => v.includes(r[k])); return b; },
      maybeSingle: () => { single = true; return Promise.resolve(run()); },
      update: (patch: Row) => { op = { kind: 'update', patch }; return b; },
      insert: (row: Row) => { rows.push(row); return Promise.resolve({ error: null }); },
      upsert: (row: Row) => {
        if (rows.some(r => r['phone_number_id'] === row['phone_number_id'] && r['company_id'] !== row['company_id'])) return Promise.resolve({ error: { code: '23505' } });
        const existing = rows.find(r => r['company_id'] === row['company_id'] && r['type'] === row['type']);
        if (existing) Object.assign(existing, row); else rows.push({ ...row });
        return Promise.resolve({ error: null });
      },
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
    };
    return b;
  };
  return { from, tables } as never as Parameters<typeof connectNumber>[0] & { tables: Record<string, Row[]> };
}

const A = '00000000-0000-4000-8000-00000000000a', B = '00000000-0000-4000-8000-00000000000b';
const R1 = '00000000-0000-4000-8000-000000000001', ADMIN = '00000000-0000-4000-8000-0000000000ad';
const seed = () => fakeDb({
  companies: [{ id: A, name: 'Elfirma A' }, { id: B, name: 'Bygg B' }],
  channels: [{ company_id: B, type: 'wa', phone_number_id: '222' }],
  whatsapp_requests: [{ id: R1, company_id: A, phone_e164: '+46701234567', display_name: 'Elfirma A', created_at: '2026-12-01T10:00:00Z', status: 'requested', failure_reason: null }],
  audit_log: [],
});
const userDb = (platform: boolean) => ({
  rpc: vi.fn().mockResolvedValue({ data: true, error: null }),
  from: (table: string) => ({ select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: table === 'platform_admins' ? (platform ? { user_id: ADMIN } : null) : { company_id: A, role: 'ägare' }, error: null }) }) }) }),
}) as never;

describe('WhatsApp admin access', () => {
  it('only platform admins pass the check; company owners are refused', async () => {
    await expect(requirePlatformAdmin(userDb(true), ADMIN)).resolves.toBeUndefined();
    await expect(requirePlatformAdmin(userDb(false), ADMIN)).rejects.toThrow('Du saknar behörighet.');
  });
});

describe('WhatsApp admin actions', () => {
  it('lists open requests with company name, full number and display name', async () => {
    const list = await listOpenRequests(seed());
    expect(list).toEqual([{ id: R1, companyId: A, companyName: 'Elfirma A', phone: '+46701234567', displayName: 'Elfirma A', createdAt: '2026-12-01T10:00:00Z', status: 'requested' }]);
  });

  it('Markera pågår and Markera misslyckad update the status and write audit events', async () => {
    const db = seed();
    await markInProgress(db, ADMIN, R1);
    expect(db.tables['whatsapp_requests']![0]!['status']).toBe('in_progress');
    await markFailed(db, ADMIN, R1, 'code_not_received', 'Väntar på nytt nummer');
    expect(db.tables['whatsapp_requests']![0]).toMatchObject({ status: 'failed', failure_reason: 'code_not_received' });
    expect(db.tables['audit_log']!.map(e => e['event'])).toEqual(['WhatsApp-anslutning pågår', 'WhatsApp-anslutning misslyckades: Väntar på nytt nummer']);
    expect(db.tables['audit_log']![1]).toMatchObject({ after: { failure_reason: 'code_not_received', note: 'Väntar på nytt nummer' } });
    await expect(markInProgress(db, ADMIN, R1)).rejects.toThrow('inte längre öppen');
  });

  it('Avsluta ärende cancels an open request with an optional admin note without showing a failure to the customer', async () => {
    const db = seed();
    await markCancelled(db, ADMIN, R1, 'Testkonto');
    expect(db.tables['whatsapp_requests']![0]).toMatchObject({ status: 'cancelled', failure_reason: null });
    expect(db.tables['audit_log']![0]).toMatchObject({
      company_id: A, user_id: ADMIN, event: 'WhatsApp-förfrågan avslutad: Testkonto',
      after: { request_id: R1, status: 'cancelled', note: 'Testkonto' },
    });
    expect(cardState({ enabled: true, connected: false, request: { id: R1, status: 'cancelled', phone: '+46 70*** ** 67', displayName: 'Elfirma A', failureReason: null } })).toBe('not_connected');
    await expect(markCancelled(db, ADMIN, R1)).rejects.toThrow('inte längre öppen');
  });

  it('Koppla nummer writes the channel for the right company only and marks the request connected', async () => {
    const db = seed();
    await connectNumber(db, ADMIN, { companyId: A, phoneNumberId: '111', requestId: R1 });
    expect(db.tables['channels']).toEqual([{ company_id: B, type: 'wa', phone_number_id: '222' }, { company_id: A, type: 'wa', phone_number_id: '111' }]);
    expect(db.tables['whatsapp_requests']![0]!['status']).toBe('connected');
    expect(db.tables['audit_log']![0]).toMatchObject({ company_id: A, user_id: ADMIN, event: 'WhatsApp-nummer kopplat' });
    // The customer card reads a WhatsApp channel row as connected.
    expect(cardState({ enabled: true, connected: true, request: null })).toBe('connected');
  });

  it('refuses a phone_number_id another company uses, without writing anything', async () => {
    const db = seed();
    await expect(connectNumber(db, ADMIN, { companyId: A, phoneNumberId: '222', requestId: R1 })).rejects.toThrow(WA_NUMBER_TAKEN);
    expect(db.tables['channels']).toHaveLength(1);
    expect(db.tables['whatsapp_requests']![0]!['status']).toBe('requested');
    expect(db.tables['audit_log']).toHaveLength(0);
  });

  it('refuses a request that belongs to another company and non-digit ids', async () => {
    const db = seed();
    await expect(connectNumber(db, ADMIN, { companyId: B, phoneNumberId: '333', requestId: R1 })).rejects.toThrow('annat företag');
    await expect(connectNumber(db, ADMIN, { companyId: A, phoneNumberId: '12a' })).rejects.toThrow('siffror');
  });

  it('manual fallback connects a company without a request', async () => {
    const db = seed();
    await connectNumber(db, ADMIN, { companyId: B, phoneNumberId: '999' });
    expect(db.tables['channels']).toEqual([{ company_id: B, type: 'wa', phone_number_id: '999' }]);
  });
});
