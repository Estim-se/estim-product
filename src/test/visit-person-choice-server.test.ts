import { describe, expect, it, vi } from 'vitest';
import { readVisitRecommendations, rejectVisitFor } from '@/lib/visit-person-choice.server';
import { visitScope } from '../../supabase/functions/_shared/visit-person-choice';
const row = { id: 't1', channel: 'email', job: 'Badrum', place: 'Hem', action: 'platsbesok', risks: [], items: [{ moment_id: 'a', quantity: 1 }] };
function fake(choices: unknown[] | null = [], error: unknown = null) {
  const calls: string[] = [];
  const rpc = vi.fn(async () => ({ data: null, error: { code: 'PGRST202' } }));
  const db = { rpc, from: (table: string) => {
    calls.push(table);
    const b = { select: () => b, eq: (key: string, value: string) => { calls.push(`${key}:${value}`); return b; }, neq: () => b, maybeSingle: async () => ({ data: row, error: null }),
      then: (f: (x: unknown) => unknown) => Promise.resolve({ data: table === 'threads' ? [row, { ...row, id: 'wa', channel: 'wa' }] : choices, error: table === 'threads' ? null : error }).then(f) };
    return b;
  } };
  return { db, calls, rpc };
}
describe('visit recommendation persistence boundaries', () => {
  it('reads nothing when off, scopes by company, and filters by channel', async () => {
    const f = fake();
    expect(await readVisitRecommendations(f.db, 'c1', [])).toBeNull();
    expect(f.calls).toEqual([]);
    expect(await readVisitRecommendations(f.db, 'c1', ['email'])).toEqual({ t1: { scope: visitScope(row.job, row.place, row.items), canReject: true } });
    expect(f.calls).toContain('company_id:c1');
  });
  it('hides a persisted rejection only for that scope', async () => {
    const scope = visitScope(row.job, row.place, row.items);
    expect(await readVisitRecommendations(fake([{ thread_id: 't1', scope }]).db, 'c1', ['email'])).toEqual({});
    expect(await readVisitRecommendations(fake([{ thread_id: 't1', scope: 'old' }]).db, 'c1', ['email'])).toHaveProperty('t1');
  });
  it('does not pretend missing storage saved a rejection', async () => {
    const f = fake(null, { code: '42P01' });
    expect(await readVisitRecommendations(f.db, 'c1', ['email'])).toHaveProperty('t1.canReject', false);
    const scope = visitScope(row.job, row.place, row.items);
    expect(await rejectVisitFor(f.db, { threadId: 't1', channel: 'email', scope }, { VISIT_PERSON_CHOICE: 'email' })).toEqual({ ok: false, reason: 'missing' });
  });
  it('refuses off before reading and rejects changed scope before writing', async () => {
    const f = fake();
    await expect(rejectVisitFor(f.db, { threadId: 't1', channel: 'email', scope: 'old' }, { VISIT_PERSON_CHOICE: 'off' })).rejects.toThrow();
    expect(f.calls).toEqual([]);
    expect(await rejectVisitFor(f.db, { threadId: 't1', channel: 'email', scope: 'old' }, { VISIT_PERSON_CHOICE: 'email' })).toEqual({ ok: false, reason: 'changed' });
    expect(f.rpc).not.toHaveBeenCalled();
  });
});