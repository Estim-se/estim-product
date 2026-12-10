import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('../../supabase/functions/_shared/mail-provider.ts', () => ({ sendReply: vi.fn() }));
vi.mock('../../supabase/functions/_shared/resend.ts', () => ({
  resendEnabled: () => true,
  resendFromAddress: () => 'notiser@example.test',
  parseFromAddress: () => null,
  sendResendEmail: fx.send,
}));
// Load Edge-only modules at runtime so their Deno types do not enter the app's TypeScript program.
const notifyModule = '../../supabase/functions/_shared/notify.ts';
const dbModule = '../../supabase/functions/_shared/test-db.ts';
type Row = Record<string, unknown>;
interface TestDb {
  users: Record<string, string>;
  tables: Record<string, Row[]>;
  rows(table: string): Row[];
  fail(match: string, error: { code: string; message: string }): void;
}
type Input = { companyId: string; email: string; grantId: string; newState: 'expired' | 'revoked' };
const { notifyConnectionLost } = await import(/* @vite-ignore */ notifyModule) as {
  notifyConnectionLost: (db: unknown, input: Input) => Promise<void>;
};
const { FakeDb, asClient } = await import(/* @vite-ignore */ dbModule) as {
  FakeDb: new (init: { tables: Record<string, Row[]> }) => TestDb;
  asClient: (db: TestDb) => unknown;
};

beforeEach(() => {
  vi.clearAllMocks();
  fx.send.mockResolvedValue({ id: 'synthetic' });
  vi.stubGlobal('Deno', { env: { get: (key: string) => key === 'APP_URL' ? 'https://app.example.test' : undefined } });
});
afterEach(() => vi.unstubAllGlobals());

function companyDb(active: boolean) {
  const db = new FakeDb({ tables: {
    companies: [{ id: 'c1', name: 'Testföretag', active }],
    company_members: [{ company_id: 'c1', user_id: 'u1', role: 'ägare' }],
    audit_log: [],
  } });
  db.users = { u1: 'owner@example.test' };
  return db;
}
const input = { companyId: 'c1', email: 'mailbox@example.test', grantId: 'acc_test' };

describe('reconnect notification after company deactivation', () => {
  it.each(['revoked', 'expired'] as const)('sends no reconnect mail for a deactivated company on %s', async newState => {
    const db = companyDb(false);
    await notifyConnectionLost(asClient(db), { ...input, newState });
    expect(fx.send).not.toHaveBeenCalled();
    expect(db.rows('audit_log')).toEqual([]);
  });

  it.each(['revoked', 'expired'] as const)('still notifies the active company owner on %s', async newState => {
    const db = companyDb(true);
    await notifyConnectionLost(asClient(db), { ...input, newState });
    expect(fx.send).toHaveBeenCalledTimes(1);
    expect(fx.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'owner@example.test' }));
    expect(db.rows('audit_log')).toHaveLength(1);
  });

  it('sends no reconnect mail if the company status cannot be read', async () => {
    const db = companyDb(true);
    db.fail('companies.select', { code: 'XX000', message: 'synthetic failure' });
    await notifyConnectionLost(asClient(db), { ...input, newState: 'revoked' });
    expect(fx.send).not.toHaveBeenCalled();
    expect(db.rows('audit_log')).toEqual([]);
  });

  it('sends no reconnect mail for a missing company', async () => {
    const db = companyDb(true);
    db.tables['companies'] = [];
    await notifyConnectionLost(asClient(db), { ...input, newState: 'revoked' });
    expect(fx.send).not.toHaveBeenCalled();
    expect(db.rows('audit_log')).toEqual([]);
  });
});