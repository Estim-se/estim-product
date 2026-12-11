import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { preserveOwnerOnlySettings, ownerRuleMessage, isOwnerRole } from '@/lib/owner-ai-settings';
import { assertOwner, callerIsOwner, saveCompanyDetails, saveFailure } from '@/lib/owner-ai-settings.server';
import { companySettingFailure } from '@/lib/company-auto-reply';

const ASK_OWNER = 'Be ägaren slå på autosvar i inställningarna';

describe('settings a non-owner may save (pure rule)', () => {
  const stored = [true, true, false, true, true, true, false, false];
  it('keeps the stored document switches and saves every other position', () => {
    expect(preserveOwnerOnlySettings([false, true, true, false, false, true, true, true], stored))
      .toEqual([false, true, true, true, false, true, true, false]);
  });
  it('a stale form does not undo an owner change made after the form was opened', () => {
    const formOpenedBefore = [true, true, false, true, true, true, false, false];
    const ownerChangedSince = [true, true, false, false, true, true, false, true];
    expect(preserveOwnerOnlySettings(formOpenedBefore, ownerChangedSince)).toEqual(ownerChangedSince);
  });
  it('does not add the e-mail position when the company has not chosen it', () => {
    expect(preserveOwnerOnlySettings([true, false, false, false, true, true, true, true], stored.slice(0, 7)))
      .toEqual([true, false, false, true, true, true, true]);
  });
  it('keeps a stored e-mail choice when the form sends the short list', () => {
    expect(preserveOwnerOnlySettings([true, true, false, false, true, true, false], stored))
      .toEqual([true, true, false, true, true, true, false, false]);
  });
  it('leaves settings out when the stored list cannot be kept as it is', () => {
    expect(preserveOwnerOnlySettings([true, true, false, true, true, true, false], null)).toBeNull();
    expect(preserveOwnerOnlySettings([true, true], stored)).toBeNull();
  });
  it('never changes the submitted list in place', () => {
    const submitted = [false, false, false, false, false, false, false, true];
    preserveOwnerOnlySettings(submitted, stored);
    expect(submitted).toEqual([false, false, false, false, false, false, false, true]);
  });
  it('only the owner role counts as owner', () => {
    expect(isOwnerRole('ägare')).toBe(true);
    for (const role of ['användare', 'medarbetare', 'owner', '', null, undefined]) expect(isOwnerRole(role)).toBe(false);
  });
  it('recognises the owner-rule texts and nothing else', () => {
    expect(ownerRuleMessage(new Error(ASK_OWNER))).toBe(ASK_OWNER);
    expect(ownerRuleMessage(new Error('Bara ägaren kan ändra AI-inställningarna.'))).toBe('Bara ägaren kan ändra AI-inställningarna.');
    expect(ownerRuleMessage(new Error('network'))).toBeNull();
    expect(ownerRuleMessage('x')).toBeNull();
  });
});

interface Options {
  role?: string | null; roleError?: boolean; stored?: unknown; storedError?: boolean;
  /** Error codes for successive company updates; undefined = success. */
  updateCodes?: (string | undefined)[];
  /** Stored settings returned by successive reads (falls back to `stored`). */
  storedSequence?: unknown[];
}
function fake(o: Options = {}) {
  const calls: { table: string; op: 'select' | 'update'; payload?: Record<string, unknown>; filters: [string, unknown][] }[] = [];
  let updates = 0, reads = 0;
  const db = { from(table: string) {
    const call: (typeof calls)[number] = { table, op: 'select', filters: [] };
    calls.push(call);
    const chain = {
      select: () => chain,
      update: (payload: Record<string, unknown>) => { call.op = 'update'; call.payload = payload; return chain; },
      eq: (key: string, value: unknown) => { call.filters.push([key, value]); return chain; },
      maybeSingle: async () => o.roleError ? { data: null, error: { code: 'XX000' } }
        : { data: o.role === null ? null : { role: o.role ?? 'användare' }, error: null },
      single: async () => {
        if (o.storedError) return { data: null, error: { code: 'XX000' } };
        const value = o.storedSequence ? o.storedSequence[Math.min(reads, o.storedSequence.length - 1)] : o.stored;
        reads++;
        return { data: { settings: value }, error: null };
      },
      then: (resolve: (v: { error: { code: string } | null }) => unknown) => {
        const code = o.updateCodes?.[updates++];
        return Promise.resolve(resolve({ error: code ? { code } : null }));
      },
    };
    return chain;
  } } as unknown as SupabaseClient<Database>;
  const companyUpdates = () => calls.filter(c => c.table === 'companies' && c.op === 'update');
  return { db, calls, companyUpdates };
}
const details = { name: 'Test AB', signature: 'Hälsningar', hourly_rate_ex_vat: 720, travel_fee: 500, reply_to_email: '',
  settings: [false, true, false, false, true, true, false, true] };

describe('the role comes from the caller\'s own membership row', () => {
  it('reads company_members under the caller\'s access, for this user and this company only', async () => {
    const f = fake({ role: 'ägare' });
    expect(await callerIsOwner(f.db, 'user-1', 'company-1')).toBe(true);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]?.table).toBe('company_members');
    expect(f.calls[0]?.filters).toEqual([['user_id', 'user-1'], ['company_id', 'company-1']]);
  });
  it('no membership row in that company is not an owner (tenant isolation)', async () => {
    expect(await callerIsOwner(fake({ role: null }).db, 'user-1', 'other-company')).toBe(false);
    await expect(assertOwner(fake({ role: null }).db, 'user-1', 'other-company')).rejects.toThrow(ASK_OWNER);
  });
  it('a failed role read is never treated as owner', async () => {
    await expect(callerIsOwner(fake({ roleError: true }).db, 'u', 'c')).rejects.toThrow('Kunde inte kontrollera behörigheten.');
    await expect(assertOwner(fake({ roleError: true }).db, 'u', 'c')).rejects.toThrow('Kunde inte kontrollera behörigheten.');
  });
  it('an employee is refused with the ask-an-owner text, an owner passes', async () => {
    await expect(assertOwner(fake({ role: 'användare' }).db, 'u', 'c')).rejects.toThrow(ASK_OWNER);
    await expect(assertOwner(fake({ role: 'ägare' }).db, 'u', 'c')).resolves.toBeUndefined();
  });
});

describe('saving company details and prices', () => {
  it('an owner saves everything, the document switches included, without an extra read', async () => {
    const f = fake({ role: 'ägare' });
    await expect(saveCompanyDetails(f.db, 'u', 'c', details)).resolves.toEqual({ id: null });
    expect(f.companyUpdates()).toHaveLength(1);
    expect(f.companyUpdates()[0]?.payload).toEqual({ name: 'Test AB', signature: 'Hälsningar', hourly_rate_ex_vat: 720,
      travel_fee: 500, settings: details.settings, reply_to_email: null });
    expect(f.companyUpdates()[0]?.filters).toEqual([['id', 'c']]);
    expect(f.calls.filter(c => c.table === 'companies' && c.op === 'select')).toHaveLength(0);
  });
  it('an employee saves name, signature, hourly rate, travel fee and the other switches; the document switches keep their stored values', async () => {
    const f = fake({ stored: [true, true, false, true, true, true, false, false] });
    await saveCompanyDetails(f.db, 'u', 'c', details);
    expect(f.companyUpdates()).toHaveLength(1);
    expect(f.companyUpdates()[0]?.payload).toEqual({ name: 'Test AB', signature: 'Hälsningar', hourly_rate_ex_vat: 720,
      travel_fee: 500, settings: [false, true, false, true, true, true, false, false], reply_to_email: null });
    expect(f.companyUpdates()[0]?.filters).toEqual([['id', 'c']]);
  });
  it('an employee with a stale form does not change what an owner chose meanwhile', async () => {
    const ownerChoice = [true, true, false, false, true, true, false, true];
    const f = fake({ stored: ownerChoice });
    await saveCompanyDetails(f.db, 'u', 'c', { ...details, settings: [true, true, false, true, true, true, false, false] });
    expect(f.companyUpdates()[0]?.payload?.['settings']).toEqual(ownerChoice);
  });
  it('an owner changing a switch between the read and the write is followed once, not reported as a failure', async () => {
    const f = fake({ updateCodes: ['42501', undefined],
      storedSequence: [[true, true, false, true, true, true, false, false], [true, true, false, false, true, true, false, false]] });
    await expect(saveCompanyDetails(f.db, 'u', 'c', details)).resolves.toEqual({ id: null });
    expect(f.companyUpdates()).toHaveLength(2);
    expect(f.companyUpdates()[1]?.payload?.['settings']).toEqual([false, true, false, false, true, true, false, false]);
  });
  it('a refusal that stays maps to the ask-an-owner text and never reports success', async () => {
    const f = fake({ updateCodes: ['42501', '42501'], stored: [true, true, false, true, true, true, false] });
    await expect(saveCompanyDetails(f.db, 'u', 'c', details)).rejects.toThrow(ASK_OWNER);
    expect(f.companyUpdates()).toHaveLength(2);
  });
  it('an owner refused by the database (role just removed) gets the same text after one attempt', async () => {
    const f = fake({ role: 'ägare', updateCodes: ['42501'] });
    await expect(saveCompanyDetails(f.db, 'u', 'c', details)).rejects.toThrow(ASK_OWNER);
    expect(f.companyUpdates()).toHaveLength(1);
  });
  it('any other failure stays the general message', async () => {
    await expect(saveCompanyDetails(fake({ role: 'ägare', updateCodes: ['23514'] }).db, 'u', 'c', details)).rejects.toThrow('Ändringen kunde inte sparas. Försök igen.');
  });
  it('nothing is written when the stored switches cannot be read', async () => {
    const f = fake({ storedError: true });
    await expect(saveCompanyDetails(f.db, 'u', 'c', details)).rejects.toThrow('Ändringen kunde inte sparas. Försök igen.');
    expect(f.companyUpdates()).toHaveLength(0);
  });
  it('nothing is written when the role cannot be read', async () => {
    const f = fake({ roleError: true });
    await expect(saveCompanyDetails(f.db, 'u', 'c', details)).rejects.toThrow('Kunde inte kontrollera behörigheten.');
    expect(f.companyUpdates()).toHaveLength(0);
  });
  it('a save without the settings list writes no settings for anyone', async () => {
    const { settings: _settings, ...plain } = details;
    for (const role of ['ägare', 'användare']) {
      const f = fake({ role });
      await saveCompanyDetails(f.db, 'u', 'c', plain);
      expect(f.companyUpdates()[0]?.payload).not.toHaveProperty('settings');
    }
  });
  it('an employee in a company whose stored list is unusable still saves the details, without settings', async () => {
    const f = fake({ stored: null });
    await saveCompanyDetails(f.db, 'u', 'c', details);
    expect(f.companyUpdates()[0]?.payload).toEqual({ name: 'Test AB', signature: 'Hälsningar', hourly_rate_ex_vat: 720, travel_fee: 500, reply_to_email: null });
  });
});

describe('permission error 42501', () => {
  it('maps to the ask-an-owner text for owner-only changes only', () => {
    expect(saveFailure('42501', true).message).toBe(ASK_OWNER);
    expect(saveFailure('42501', false).message).toBe('Ändringen kunde inte sparas. Försök igen.');
    expect(saveFailure('23505', true).message).toBe('Ändringen kunde inte sparas. Försök igen.');
    expect(saveFailure(undefined, true).message).toBe('Ändringen kunde inte sparas. Försök igen.');
  });
  it('the older WhatsApp switch reports the same text', () => {
    expect(companySettingFailure('42501')).toBe(ASK_OWNER);
    expect(companySettingFailure('PGRST116')).toContain('Felkod: PGRST116.');
  });
});

describe('mutateWorkspace wiring', () => {
  // The handler itself needs a signed-in request, so the order of its checks is pinned on the source.
  it('checks the owner before the older WhatsApp switch and before any conversation write, and leaves manual sending alone', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync('src/lib/real.functions.ts', 'utf8');
    const part = (from: string, to: string) => source.slice(source.indexOf(from), source.indexOf(to));
    const whatsapp = part('case "whatsapp-auto"', 'case "request"');
    expect(whatsapp.indexOf('assertOwner(db, context.userId, cid)')).toBeGreaterThan(-1);
    expect(whatsapp.indexOf('assertOwner(')).toBeLessThan(whatsapp.indexOf('saveCompanyAutoReply('));
    const thread = part('case "thread"', 'case "won"');
    expect(thread.indexOf('if (data.autopilot !== undefined) {')).toBeGreaterThan(-1);
    expect(thread.indexOf('assertOwner(db, context.userId, cid)')).toBeLessThan(thread.indexOf('saveThreadAutoReply('));
    expect(thread.indexOf('assertOwner(db, context.userId, cid)')).toBeLessThan(thread.indexOf('.update('));
    expect(part('case "company"', 'case "moment"')).toContain('saveCompanyDetails(db, context.userId, cid, data.company)');
    // Editing, approving and sending a reply, quotes and the price catalog carry no owner check.
    for (const [from, to] of [['case "approve"', 'case "draft"'], ['case "draft"', 'case "thread"'], ['case "quote"', 'case "approve"'], ['case "moment"', 'if (result.error)']] as const)
      expect(part(from, to)).not.toMatch(/assertOwner|callerIsOwner|owner-ai-settings/);
    // No request field carries a role: the mutation handler never reads one from its input.
    expect(source.slice(source.indexOf('export const mutateWorkspace'))).not.toMatch(/data\.role|data\.isOwner|data\.owner/);
  });
});
