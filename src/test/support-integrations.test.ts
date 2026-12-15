// Admin Support Mode, phase 4 (SUPPORT_INTEGRATIONS): the "Kanaler" rules (support-integrations-rules.ts) and the
// server side (support-integrations.server.ts) against a fake service-role client. Every read is filtered on the gated
// company and never selects credentials; the WhatsApp steps call the existing mechanism only for an open request of
// the gated company, always pass the gated company id, and turn its errors into one fixed refusal. Synthetic; no network.
import { describe, expect, it, vi } from 'vitest';
import {
  emailGuidance,
  numberTail,
  parseWhatsAppAction,
  stepStates,
  supportIntegrationsPossible,
  whatsAppOnboardingOn,
} from '@/lib/support/support-integrations-rules';
import { readSupportIntegrations, runSupportWhatsApp, type WhatsAppMechanism } from '@/lib/support/support-integrations.server';
import { supportDenyCode } from '@/lib/support/support-rules';

const C1 = '00000000-0000-4000-8000-0000000000c1';
const C2 = '00000000-0000-4000-8000-0000000000c2';
const ADMIN = '00000000-0000-4000-8000-0000000000a9';
const REQ = '00000000-0000-4000-8000-0000000000e1';
const OWNER = '00000000-0000-4000-8000-0000000000b1';
const NOW = new Date('2026-12-15T10:00:00Z');
const code = async (p: unknown) => { try { await p; return 'passed'; } catch (e) { return supportDenyCode(e) ?? String(e); } };

type Answer = { data?: unknown; error?: unknown };
interface Read { table: string; columns: string; filters: [string, string, unknown][] }

/** A chainable fake: records each read's table, columns and filters and answers per table. */
function fakeDb(answers: Record<string, Answer>, users: Record<string, string> = {}) {
  const reads: Read[] = [];
  const from = (table: string) => {
    const read: Read = { table, columns: '', filters: [] };
    reads.push(read);
    const answer = () => Promise.resolve({ data: answers[table]?.data ?? null, error: answers[table]?.error ?? null });
    const builder: Record<string, unknown> = {
      select: (columns: string) => { read.columns = columns; return builder; },
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => answer().then(ok, bad),
      maybeSingle: () => answer().then(r => ({ ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data })),
    };
    for (const op of ['eq', 'is', 'gt', 'in', 'neq']) builder[op] = (column: string, value: unknown) => { read.filters.push([op, column, value]); return builder; };
    for (const op of ['order', 'limit']) builder[op] = () => builder;
    for (const op of ['insert', 'update', 'upsert', 'delete']) builder[op] = () => { throw new Error(`write: ${table}.${op}`); };
    return builder;
  };
  const getUserById = vi.fn(async (id: string) => ({ data: { user: users[id] ? { id, email: users[id] } : null }, error: null }));
  return { db: { from, rpc: () => { throw new Error('rpc'); }, storage: new Proxy({}, { get: () => { throw new Error('storage'); } }), auth: { admin: { getUserById } } } as never, reads, getUserById };
}

const mechanism = (): WhatsAppMechanism => ({
  markInProgress: vi.fn(async () => {}),
  markFailed: vi.fn(async () => {}),
  markCancelled: vi.fn(async () => {}),
  connectNumber: vi.fn(async () => {}),
});

describe('support integration rules', () => {
  it('is possible only by the secrets, as the other support flags', () => {
    expect(supportIntegrationsPossible({})).toBe(false);
    expect(supportIntegrationsPossible({ SUPPORT_INTEGRATIONS: 'off', TEST_COMPANY: 'true' })).toBe(false);
    expect(supportIntegrationsPossible({ SUPPORT_INTEGRATIONS: 'test', TEST_COMPANY: 'true' })).toBe(true);
    expect(supportIntegrationsPossible({ SUPPORT_INTEGRATIONS: 'live' })).toBe(true);
    expect(whatsAppOnboardingOn({ WHATSAPP_ONBOARDING: '1' })).toBe(true);
    for (const value of [undefined, '', 'true', 'on', 'live']) expect(whatsAppOnboardingOn({ WHATSAPP_ONBOARDING: value })).toBe(false);
  });

  it('parses WhatsApp steps strictly and never takes a company from the action', () => {
    const p = (action: unknown) => { try { return parseWhatsAppAction({ companyId: C1, action }); } catch (e) { return supportDenyCode(e); } };
    expect(p({ kind: 'in_progress', requestId: REQ.toUpperCase() })).toEqual({ kind: 'in_progress', requestId: REQ });
    expect(p({ kind: 'failed', requestId: REQ, reason: 'code_not_received', note: '  ring igen  ' })).toEqual({ kind: 'failed', requestId: REQ, reason: 'code_not_received', note: 'ring igen' });
    expect(p({ kind: 'cancelled', requestId: REQ, note: '   ' })).toEqual({ kind: 'cancelled', requestId: REQ });
    expect(p({ kind: 'connect', phoneNumberId: ' 1234567 ' })).toEqual({ kind: 'connect', phoneNumberId: '1234567' });
    expect(p({ kind: 'connect', phoneNumberId: '123', requestId: REQ })).toEqual({ kind: 'connect', phoneNumberId: '123', requestId: REQ });
    for (const bad of [
      null, [], { kind: 'delete' }, { kind: 'in_progress', requestId: 'x' }, { kind: 'failed', requestId: REQ, reason: 'nope' },
      { kind: 'cancelled', requestId: REQ, note: 'x'.repeat(201) }, { kind: 'connect', phoneNumberId: '12a' }, { kind: 'connect', phoneNumberId: '' },
      { kind: 'connect', phoneNumberId: '1'.repeat(101) }, { kind: 'connect', phoneNumberId: '123', companyId: C2 },
    ]) expect(p(bad), JSON.stringify(bad)).toBe('invalid');
  });

  it('summarises onboarding steps, the number and the mailbox guidance', () => {
    expect(stepStates({ team: { status: 'confirmed' }, prices: { status: 'skipped' }, _invitations: { sent: ['a'] }, ai: { status: 'other' }, x: true })).toEqual([
      { step: 'prices', state: 'skipped' }, { step: 'team', state: 'confirmed' },
    ]);
    expect(stepStates(null)).toEqual([]);
    expect(numberTail('109876543210')).toBe('3210');
    expect(numberTail('12')).toBeNull();
    expect(numberTail(null)).toBeNull();
    expect(emailGuidance([])).toMatch(/Be ägaren ansluta/);
    expect(emailGuidance([{ email: 'a@x.test', provider: 'google', status: 'expired', lastEventAt: null, watchAddress: null }])).toMatch(/logga in igen/);
    expect(emailGuidance([{ email: 'a@x.test', provider: 'google', status: 'active', lastEventAt: null, watchAddress: null }])).toMatch(/är ansluten/);
  });
});

describe('reading the Kanaler tab', () => {
  const answers = (): Record<string, Answer> => ({
    channels: { data: { company_id: C1, phone_number_id: '109876543210' } },
    whatsapp_requests: { data: [
      { id: REQ, company_id: C1, status: 'failed', phone_e164: '+46701234567', display_name: 'Kund AB', failure_reason: 'code_not_received', created_at: '2026-12-14T09:00:00Z' },
      { id: 'other', company_id: C2, status: 'requested', phone_e164: '+46700000000', display_name: 'Annan', failure_reason: null, created_at: '2026-12-14T09:00:00Z' },
    ] },
    email_connections: { data: [{ company_id: C1, email: 'info@kund.test', provider: 'google', status: 'active', last_event_at: null, watch_address: null }] },
    company_members: { data: [{ company_id: C1, user_id: OWNER, role: 'ägare' }] },
    profiles: { data: [{ id: OWNER, display_name: 'Olle' }] },
    company_invitations: { data: [{ company_id: C1, email: 'ny@kund.test', role: 'anställd', expires_at: '2026-12-20T00:00:00Z' }] },
    company_onboarding: { data: { company_id: C1, status: 'in_progress', steps: { company: { status: 'confirmed' } }, updated_at: '2026-12-10T00:00:00Z' } },
  });

  it('filters every read on the gated company and selects no credential, token or draft', async () => {
    const { db, reads } = fakeDb(answers(), { [OWNER]: 'olle@kund.test' });
    const result = await readSupportIntegrations(db, C1, true, NOW);
    for (const read of reads) {
      if (read.table === 'profiles') expect(read.filters).toEqual([['in', 'id', [OWNER]]]);
      else expect(read.filters, read.table).toContainEqual(['eq', 'company_id', C1]);
      const columns = read.columns.split(',');
      for (const secret of ['*', 'grant_id', 'token_hash', 'draft', 'connected_by']) expect(columns, `${read.table} ${secret}`).not.toContain(secret);
    }
    expect(reads.find(r => r.table === 'company_members')!.filters).toContainEqual(['eq', 'role', 'ägare']);
    const invitations = reads.find(r => r.table === 'company_invitations')!.filters;
    expect(invitations).toEqual(expect.arrayContaining([['is', 'accepted_at', null], ['is', 'revoked_at', null], ['gt', 'expires_at', NOW.toISOString()]]));

    expect(result.whatsapp).toEqual({ actions: true, connected: true, numberTail: '3210', requests: [
      { id: REQ, status: 'failed', phone: '+46701234567', displayName: 'Kund AB', failureReason: 'code_not_received', createdAt: '2026-12-14T09:00:00Z' },
    ] });
    expect(JSON.stringify(result)).not.toContain('109876543210');
    expect(JSON.stringify(result)).not.toContain('Annan');
    expect(result.owners).toEqual([{ name: 'Olle', email: 'olle@kund.test' }]);
    expect(result.invitations).toEqual([{ email: 'ny@kund.test', role: 'anställd', expiresAt: '2026-12-20T00:00:00Z' }]);
    expect(result.onboarding).toEqual({ status: 'in_progress', steps: [{ step: 'company', state: 'confirmed' }], updatedAt: '2026-12-10T00:00:00Z' });
  });

  it('drops a row of another company even if the database returned one', async () => {
    const a = answers();
    a['channels'] = { data: { company_id: C2, phone_number_id: '5555' } };
    a['company_onboarding'] = { data: { company_id: C2, status: 'draft', steps: {}, updated_at: '2026-12-10T00:00:00Z' } };
    a['company_members'] = { data: [{ company_id: C2, user_id: OWNER, role: 'ägare' }] };
    const { db, getUserById } = fakeDb(a);
    const result = await readSupportIntegrations(db, C1, false, NOW);
    expect(result.whatsapp.connected).toBe(false);
    expect(result.whatsapp.numberTail).toBeNull();
    expect(result.onboarding).toBeNull();
    expect(result.owners).toEqual([]);
    expect(getUserById).not.toHaveBeenCalled();
  });

  it('refuses with a fixed text when a read fails', async () => {
    const a = answers();
    a['email_connections'] = { error: { code: '42P01', message: 'relation "x" with secret detail' } };
    const { db } = fakeDb(a);
    expect(await code(readSupportIntegrations(db, C1, true, NOW))).toBe('read_failed');
  });
});

describe('WhatsApp steps for the gated company', () => {
  const env = { WHATSAPP_ONBOARDING: '1' };
  const open = (company = C1, status = 'requested') => ({ whatsapp_requests: { data: { id: REQ, company_id: company, status } } });

  it('checks the request against the gated company before the existing mechanism runs', async () => {
    const { db, reads } = fakeDb(open());
    const m = mechanism();
    await runSupportWhatsApp(db, m, ADMIN, C1, { kind: 'in_progress', requestId: REQ }, env);
    expect(reads[0]!.filters).toEqual([['eq', 'id', REQ], ['eq', 'company_id', C1]]);
    expect(m.markInProgress).toHaveBeenCalledWith(db, ADMIN, REQ);
    await runSupportWhatsApp(db, m, ADMIN, C1, { kind: 'failed', requestId: REQ, reason: 'other', note: 'n' }, env);
    expect(m.markFailed).toHaveBeenCalledWith(db, ADMIN, REQ, 'other', 'n');
    await runSupportWhatsApp(db, m, ADMIN, C1, { kind: 'cancelled', requestId: REQ }, env);
    expect(m.markCancelled).toHaveBeenCalledWith(db, ADMIN, REQ, undefined);
  });

  it('refuses another company\'s request or a closed one and calls nothing', async () => {
    for (const answer of [open(C2), open(C1, 'connected'), open(C1, 'cancelled'), { whatsapp_requests: { data: null } }]) {
      const { db } = fakeDb(answer);
      const m = mechanism();
      expect(await code(runSupportWhatsApp(db, m, ADMIN, C1, { kind: 'in_progress', requestId: REQ }, env))).toBe('wa_failed');
      expect(await code(runSupportWhatsApp(db, m, ADMIN, C1, { kind: 'connect', phoneNumberId: '123', requestId: REQ }, env))).toBe('wa_failed');
      for (const fn of Object.values(m)) expect(fn).not.toHaveBeenCalled();
    }
  });

  it('connects a number for the gated company only', async () => {
    const { db } = fakeDb(open());
    const m = mechanism();
    await runSupportWhatsApp(db, m, ADMIN, C1, { kind: 'connect', phoneNumberId: '123' }, env);
    expect(m.connectNumber).toHaveBeenCalledWith(db, ADMIN, { companyId: C1, phoneNumberId: '123' });
    await runSupportWhatsApp(db, m, ADMIN, C1, { kind: 'connect', phoneNumberId: '456', requestId: REQ }, env);
    expect(m.connectNumber).toHaveBeenLastCalledWith(db, ADMIN, { companyId: C1, phoneNumberId: '456', requestId: REQ });
  });

  it('turns the mechanism\'s errors into one fixed refusal', async () => {
    const { db } = fakeDb(open());
    const m = mechanism();
    vi.mocked(m.connectNumber).mockRejectedValueOnce(new Error('Kunde inte spara WhatsApp-numret. duplicate key value violates "channels_phone"'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await code(runSupportWhatsApp(db, m, ADMIN, C1, { kind: 'connect', phoneNumberId: '123' }, env))).toBe('wa_failed');
    error.mockRestore();
  });

  it('refuses while WHATSAPP_ONBOARDING is not 1, before any read', async () => {
    const { db, reads } = fakeDb(open());
    const m = mechanism();
    expect(await code(runSupportWhatsApp(db, m, ADMIN, C1, { kind: 'in_progress', requestId: REQ }, {}))).toBe('wa_off');
    expect(reads).toEqual([]);
    for (const fn of Object.values(m)) expect(fn).not.toHaveBeenCalled();
  });
});
