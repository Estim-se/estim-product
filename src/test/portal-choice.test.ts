// PORTAL_CHOICE_VERSION (parts per thread channel, off by default; SQL docs/channels/portal-choice-version.sql, not
// applied yet): the pure rules for the box and the checked save, the portal decision (v2 or today's call), the checked
// quote save on the server and the quote mutation. Flag off must call exactly today's functions with today's payloads
// and read nothing extra; a missing function falls back to today's call.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-start', () => {
  type Handler = (opts: { context: unknown; data: unknown }) => unknown;
  const builder = () => {
    let validate = (value: unknown) => value;
    const api = {
      middleware: () => api,
      inputValidator: (fn: (value: unknown) => unknown) => { validate = fn; return api; },
      handler: (fn: Handler) => (opts: { context: unknown; data: unknown }) => fn({ context: opts.context, data: validate(opts.data) }),
    };
    return api;
  };
  return { createServerFn: builder };
});
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));

import { FEATURE_FLAGS, registryProblems, type FeatureInfo } from '../../supabase/functions/_shared/feature-flag';
import {
  missingFunction, newestDecidedAt, parseCheckedSave, parseCustomerChoice, portalChoiceBox, portalChoiceNote, portalChoiceOn,
  portalChoiceText, portalDecisionSummaries, refusalOf, refusalText, type PortalChoiceRow, type PortalDecisionSummary,
} from '@/lib/portal-choice';
import { decidePortalQuote, portalChoiceForThread, readPortalDecisions, saveQuoteChecked } from '@/lib/portal-choice.server';
import { hashPortalToken, submitPortalDecision } from '@/lib/quote-portal.server';
import { mutateWorkspace } from '@/lib/real.functions';

afterEach(() => { vi.unstubAllEnvs(); });

const TID = '11111111-1111-4111-8111-111111111111';
const DECIDED = '2026-12-14T10:00:00.123456+00:00';

describe('PORTAL_CHOICE_VERSION in the registry', () => {
  it('is listed per channel under the price group, and the registry stays valid', () => {
    expect(FEATURE_FLAGS.PORTAL_CHOICE_VERSION).toEqual({ label: 'Kundens val i portalen sparas i offerten', group: 'Priser i AI-utkast', added: '2026-12-14', parts: ['email', 'whatsapp'] });
    expect(registryProblems(FEATURE_FLAGS as Record<string, FeatureInfo>)).toEqual([]);
  });
});

const row = (over: Partial<PortalChoiceRow>): PortalChoiceRow => ({
  thread_id: 't1', quote_nr: '1002', quote_version: 3, decision: 'pending', decided_at: null, decided_choice: null, created_at: '2026-12-14T09:00:00Z', ...over,
});
const accepted: PortalDecisionSummary = {
  threadId: 't1', decidedAt: DECIDED, latest: { nr: '1002', version: 3, decision: 'accepted', decidedAt: DECIDED, choice: { owners: 2, addOn: true } },
};
const v4 = { nr: '1002', version: 4, owners: 1, add_on: false };

describe('box and save rules', () => {
  it('reads only a complete portal choice', () => {
    expect(parseCustomerChoice({ owners: 2, addOn: true })).toEqual({ owners: 2, addOn: true });
    expect(parseCustomerChoice({ owners: 3, addOn: true })).toBeNull();
    expect(parseCustomerChoice({ owners: 2 })).toBeNull();
    expect(parseCustomerChoice('x')).toBeNull();
    expect(parseCustomerChoice(null)).toBeNull();
  });

  it('summarises per conversation: the newest decision of any version and the latest sent version', () => {
    const summaries = portalDecisionSummaries([
      row({ quote_version: 4, created_at: '2026-12-14T11:00:00Z' }),
      row({ quote_version: 3, decision: 'accepted', decided_at: DECIDED, decided_choice: { owners: 2, addOn: true } }),
      row({ thread_id: 't2', quote_version: 1, decision: 'declined', decided_at: '2026-12-13T08:00:00Z' }),
    ]);
    expect(summaries).toEqual([
      { threadId: 't1', decidedAt: DECIDED, latest: { nr: '1002', version: 4, decision: 'pending', decidedAt: null, choice: null } },
      { threadId: 't2', decidedAt: '2026-12-13T08:00:00Z', latest: { nr: '1002', version: 1, decision: 'declined', decidedAt: '2026-12-13T08:00:00Z', choice: null } },
    ]);
    // The exact server string is kept (microseconds), so the database compares the same instant.
    expect(newestDecidedAt(summaries, 't1')).toBe(DECIDED);
    expect(newestDecidedAt(summaries, 't3')).toBeNull();
    expect(newestDecidedAt(null, 't1')).toBeNull();
  });

  it('shows the box only for an accepted or proceeded choice that differs from a newer saved version', () => {
    const shown = portalChoiceBox(accepted, v4);
    expect(shown).toMatchObject({ nr: '1002', sentVersion: 3, latestVersion: 4, decision: 'accepted', choice: { owners: 2, addOn: true } });
    expect(shown?.key).toBe(`t1:1002:3:${DECIDED}`);
    expect(portalChoiceBox({ ...accepted, latest: { ...accepted.latest!, decision: 'proceeded' } }, v4)?.decision).toBe('proceeded');
    // The choice was written as the newest version (no conflict), or it equals what the person saved.
    expect(portalChoiceBox(accepted, { ...v4, owners: 2, add_on: true })).toBeNull();
    // Only the add-on differs: still shown.
    expect(portalChoiceBox(accepted, { ...v4, owners: 2 })).not.toBeNull();
    // The sent version is still the latest, an older one, or another quote.
    expect(portalChoiceBox(accepted, { ...v4, version: 3 })).toBeNull();
    expect(portalChoiceBox(accepted, { ...v4, version: 2 })).toBeNull();
    expect(portalChoiceBox(accepted, { ...v4, nr: '1003' })).toBeNull();
    // Declined, pending, no choice, no quote, no decision.
    for (const decision of ['declined', 'pending']) expect(portalChoiceBox({ ...accepted, latest: { ...accepted.latest!, decision } }, v4)).toBeNull();
    expect(portalChoiceBox({ ...accepted, latest: { ...accepted.latest!, choice: null } }, v4)).toBeNull();
    expect(portalChoiceBox(accepted, undefined)).toBeNull();
    expect(portalChoiceBox(undefined, v4)).toBeNull();
    expect(portalChoiceBox({ ...accepted, latest: null }, v4)).toBeNull();
  });

  it('names the decision, the version and the choice, and says the newer version is not approved', () => {
    const info = portalChoiceBox(accepted, v4)!;
    expect(portalChoiceText(info)).toBe('Kunden godkände #1002 v3 med 2 ROT-personer och tillvalet medan du ändrade.');
    expect(portalChoiceText({ ...info, choice: { owners: 1, addOn: false } })).toBe('Kunden godkände #1002 v3 med 1 ROT-person utan tillvalet medan du ändrade.');
    expect(portalChoiceText({ ...info, decision: 'proceeded' })).toBe('Kunden gick vidare med #1002 v3 med 2 ROT-personer och tillvalet medan du ändrade.');
    expect(portalChoiceNote(info)).toBe('Kunden har godkänt v3. Version 4 med dina ändringar är inte godkänd förrän den har skickats och godkänts igen.');
  });

  it('follows the flag part of the thread channel, and stays off when the decisions could not be read', () => {
    const data = (parts: string[] | undefined, portalChoices: PortalDecisionSummary[] | null = []) => ({
      features: parts ? { on: [], parts: { PORTAL_CHOICE_VERSION: parts }, testCompany: false, testCompanies: true } : undefined,
      portalChoices,
    });
    expect(portalChoiceOn(data(['email']), 'email')).toBe(true);
    expect(portalChoiceOn(data(['whatsapp']), 'wa')).toBe(true);
    expect(portalChoiceOn(data(['email']), 'wa')).toBe(false);
    expect(portalChoiceOn(data(['email', 'whatsapp']), 'sms')).toBe(false);
    expect(portalChoiceOn(data([]), 'email')).toBe(false);
    expect(portalChoiceOn(data(undefined), 'email')).toBe(false);
    expect(portalChoiceOn(data(['email'], null), 'email')).toBe(false);
    expect(portalChoiceOn(null, 'email')).toBe(false);
  });

  it('parses the checked save and its refusals, and says what happened', () => {
    expect(parseCheckedSave({ ok: true, version: 5 })).toEqual({ ok: true });
    expect(parseCheckedSave({ ok: false, reason: 'newer_version', latest_version: 6 })).toEqual({ ok: false, refusal: { reason: 'newer_version', latestVersion: 6 } });
    const decided = parseCheckedSave({ ok: false, reason: 'customer_decided', decision: 'accepted', decided_at: DECIDED, quote_nr: '1002', quote_version: 3, choice: { owners: 2, addOn: true } });
    expect(decided).toEqual({ ok: false, refusal: { reason: 'customer_decided', decision: 'accepted', quoteNr: '1002', quoteVersion: 3, choice: { owners: 2, addOn: true } } });
    expect(parseCheckedSave({ ok: false, reason: 'other' })).toBeNull();
    expect(parseCheckedSave(5)).toBeNull();
    expect(refusalOf({ id: null, refused: { reason: 'newer_version' } })).toEqual({ reason: 'newer_version' });
    expect(refusalOf({ id: null })).toBeNull();
    expect(refusalOf(null)).toBeNull();
    expect(refusalText({ reason: 'newer_version', latestVersion: 6 })).toBe('Offerten har sparats i en nyare version (version 6) sedan du började ändra. Inget sparades.');
    if (decided && !decided.ok) expect(refusalText(decided.refusal)).toBe('Kunden har godkänt #1002 v3 med 2 ROT-personer och tillvalet medan du ändrade. Inget sparades.');
    expect(refusalText({ reason: 'customer_decided', decision: 'declined', quoteNr: '1002', quoteVersion: 3, choice: null })).toBe('Kunden har avböjt #1002 v3 medan du ändrade. Inget sparades.');
    expect(missingFunction({ code: 'PGRST202' })).toBe(true);
    expect(missingFunction({ code: '42883' })).toBe(true);
    expect(missingFunction({ code: '42501' })).toBe(false);
    expect(missingFunction(null)).toBe(false);
  });
});

// ---- Server: a fake client that records every rpc and table read ----

type Answer = { data: unknown; error: { code?: string; message?: string } | null };
function fakeDb(answers: Record<string, Answer> = {}, opts: { channel?: string; ticks?: string[] } = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const reads: string[] = [];
  const db = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === 'my_company') return { data: 'c1', error: null };
      return answers[fn] ?? { data: 7, error: null };
    },
    from: (table: string) => {
      reads.push(table);
      const query = {
        select: () => query,
        eq: () => query,
        in: async () => ({ data: (opts.ticks ?? []).map(flag => ({ company_id: 'c1', flag })), error: null }),
        maybeSingle: async () => (table === 'threads' ? { data: { channel: opts.channel ?? 'email' }, error: null } : { data: null, error: null }),
      };
      return query;
    },
  };
  return { db, calls, reads };
}

describe('portal decision (estim_quote_portal_decide_v2 behind the flag)', () => {
  const args = { p_token_hash: 'h', p_decision: 'accepted', p_name: 'Anna', p_choice: { owners: 2, addOn: true }, p_reason: null, p_ip_hash: null };
  const thread = { companyId: 'c1', threadId: 't1' };
  const v2Answer = { data: { ok: true, id: 'sq-1', version_written: false, conflict: true, latest_version: 4 }, error: null };

  it('flag off: today\'s function with the same arguments, and no extra read', async () => {
    const { db, calls, reads } = fakeDb();
    await decidePortalQuote(db, thread, args, {});
    expect(calls).toEqual([{ fn: 'estim_quote_portal_decide', args }]);
    expect(reads).toEqual([]);
    // An emergency stop and a channel the flag does not list behave the same.
    const off = fakeDb();
    await decidePortalQuote(off.db, thread, args, { PORTAL_CHOICE_VERSION: 'off', TEST_COMPANY: 'true' });
    expect(off.calls.map(c => c.fn)).toEqual(['estim_quote_portal_decide']);
    expect(off.reads).toEqual([]);
    const other = fakeDb({}, { channel: 'email' });
    await decidePortalQuote(other.db, thread, args, { PORTAL_CHOICE_VERSION: 'whatsapp' });
    expect(other.calls.map(c => c.fn)).toEqual(['estim_quote_portal_decide']);
  });

  it('flag on for the thread\'s channel: v2 with the same arguments', async () => {
    const { db, calls, reads } = fakeDb({ estim_quote_portal_decide_v2: v2Answer }, { channel: 'wa' });
    const res = await decidePortalQuote(db, thread, args, { PORTAL_CHOICE_VERSION: 'whatsapp' });
    expect(calls).toEqual([{ fn: 'estim_quote_portal_decide_v2', args }]);
    expect(reads).toEqual(['threads']);
    expect(res).toEqual(v2Answer);
  });

  it('test mode: only a company chosen for the channel on the page gets v2', async () => {
    const chosen = fakeDb({ estim_quote_portal_decide_v2: v2Answer }, { ticks: ['PORTAL_CHOICE_VERSION_EMAIL'] });
    await decidePortalQuote(chosen.db, thread, args, { TEST_COMPANY: 'true' });
    expect(chosen.calls.map(c => c.fn)).toEqual(['estim_quote_portal_decide_v2']);
    const whatsappOnly = fakeDb({}, { ticks: ['PORTAL_CHOICE_VERSION_WHATSAPP'] });
    await decidePortalQuote(whatsappOnly.db, thread, args, { TEST_COMPANY: 'true' });
    expect(whatsappOnly.calls.map(c => c.fn)).toEqual(['estim_quote_portal_decide']);
    const notChosen = fakeDb();
    await decidePortalQuote(notChosen.db, thread, args, { TEST_COMPANY: 'true' });
    expect(notChosen.calls.map(c => c.fn)).toEqual(['estim_quote_portal_decide']);
    expect(notChosen.reads).toEqual(['feature_tests']);
  });

  it('falls back to today\'s function while v2 is missing, but not on other errors', async () => {
    for (const code of ['PGRST202', '42883']) {
      const { db, calls } = fakeDb({ estim_quote_portal_decide_v2: { data: null, error: { code } } });
      await decidePortalQuote(db, thread, args, { PORTAL_CHOICE_VERSION: 'live' });
      expect(calls).toEqual([{ fn: 'estim_quote_portal_decide_v2', args }, { fn: 'estim_quote_portal_decide', args }]);
    }
    const failed = fakeDb({ estim_quote_portal_decide_v2: { data: null, error: { code: '40001' } } });
    const res = await decidePortalQuote(failed.db, thread, args, { PORTAL_CHOICE_VERSION: 'live' });
    expect(failed.calls.map(c => c.fn)).toEqual(['estim_quote_portal_decide_v2']);
    expect(res.error).toEqual({ code: '40001' });
  });

  it('counts an unreadable thread as off', async () => {
    const db = { ...fakeDb().db, from: () => { throw new Error('down'); } };
    expect(await portalChoiceForThread(db, 'c1', 't1', { PORTAL_CHOICE_VERSION: 'live' })).toBe(false);
  });
});

describe('submitPortalDecision with the flag', () => {
  const TOKEN = 'b'.repeat(64);
  const snapshot = {
    version: 1, quote_nr: '1002', quote_version: 3, prisform: 'fast', owners: 1, add_on: false, issued_at: '2026-12-08T12:00:00.000Z',
    expires_at: '2027-01-07T12:00:00.000Z', job: 'Elcentral', company: { name: 'Estim El AB', email: 'a@b.se', org_nr: '', phone: '', address: '', terms_text: '' },
    customer: { name: 'Anna Lind', email: 'anna@example.se', phone: '', address: '', place: '' },
    lines: [{ t: 'Elinstallation', typ: 'arbete', q: 2, u: 'h', p: 650, rot: true }], totals: { exkl: 1300, moms: 325, inkl: 1625, arb: 1300, mat: 0, av: 487.5, betala: 1137.5 },
  };
  function portalAdmin(decideFn: Record<string, Answer>) {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    const reads: string[] = [];
    let decided = false;
    const admin = {
      rpc: async (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, args });
        if (fn === 'estim_quote_portal_lookup') {
          return { data: { status: decided ? 'declined' : 'open', id: 'sq-1', company_id: 'c1', thread_id: 't1', quote_nr: '1002', quote_version: 3, prisform: 'fast', snapshot, pdf_path: 'c1/t1/o.pdf', expires_at: snapshot.expires_at, decision: decided ? 'declined' : 'pending', history: [] }, error: null };
        }
        const answer = decideFn[fn];
        if (answer && !answer.error) decided = true;
        return answer ?? { data: null, error: { code: 'PGRST202' } };
      },
      from: (table: string) => {
        reads.push(table);
        const query = { select: () => query, eq: () => query, in: async () => ({ data: [], error: null }), maybeSingle: async () => ({ data: { channel: 'email' }, error: null }) };
        return query;
      },
    };
    return { admin, calls, reads };
  }
  const ok = { data: { ok: true, id: 'sq-1', company_id: 'c1', thread_id: 't1', decision: 'declined', quote_nr: '1002', quote_version: 3, prisform: 'fast' }, error: null };
  const input = { token: TOKEN, decision: 'declined' as const, name: 'Anna Lind', reason: 'För dyrt', ip: '198.51.100.1' };
  const expectedArgs = { p_token_hash: hashPortalToken(TOKEN), p_decision: 'declined', p_name: 'Anna Lind', p_choice: null, p_reason: 'För dyrt', p_ip_hash: expect.any(String) };

  it('flag off: the same decision call and the same answer as before, without reading threads or ticks', async () => {
    const { admin, calls, reads } = portalAdmin({ estim_quote_portal_decide: ok });
    const res = await submitPortalDecision(admin as never, input, {});
    expect(res.ok).toBe(true);
    expect(calls.map(c => c.fn)).toEqual(['estim_quote_portal_lookup', 'estim_quote_portal_decide', 'estim_quote_portal_lookup']);
    expect(calls[1]!.args).toEqual(expectedArgs);
    expect(reads).toEqual([]);
  });

  it('flag on: v2 with the same arguments and the same answer to the customer; missing v2 falls back', async () => {
    const on = portalAdmin({ estim_quote_portal_decide_v2: { data: { ...ok.data, version_written: false, conflict: false }, error: null } });
    const res = await submitPortalDecision(on.admin as never, input, { PORTAL_CHOICE_VERSION: 'email' });
    expect(on.calls.map(c => c.fn)).toEqual(['estim_quote_portal_lookup', 'estim_quote_portal_decide_v2', 'estim_quote_portal_lookup']);
    expect(on.calls[1]!.args).toEqual(expectedArgs);
    const off = portalAdmin({ estim_quote_portal_decide: ok });
    const before = await submitPortalDecision(off.admin as never, input, {});
    expect(res).toEqual(before);

    const missing = portalAdmin({ estim_quote_portal_decide: ok });
    const fallback = await submitPortalDecision(missing.admin as never, input, { PORTAL_CHOICE_VERSION: 'email' });
    expect(missing.calls.map(c => c.fn)).toEqual(['estim_quote_portal_lookup', 'estim_quote_portal_decide_v2', 'estim_quote_portal_decide', 'estim_quote_portal_lookup']);
    expect(fallback).toEqual(before);
  });
});

describe('checked quote save on the server', () => {
  const quote = { nr: '1002', owners: 2 as const, addOn: true, prisform: 'fast' as const, lines: [] };
  const base = { version: 4, decidedAt: DECIDED };

  it('flag off: unchecked without any read', async () => {
    const { db, calls, reads } = fakeDb();
    expect(await saveQuoteChecked(db, 'c1', TID, quote, base, {})).toEqual({ status: 'unchecked' });
    expect(calls).toEqual([]);
    expect(reads).toEqual([]);
  });

  it('flag on: estim_quote_save_checked with the base; a refusal is returned, a missing function is unchecked', async () => {
    const saved = fakeDb({ estim_quote_save_checked: { data: { ok: true, version: 5 }, error: null } });
    expect(await saveQuoteChecked(saved.db, 'c1', TID, quote, base, { PORTAL_CHOICE_VERSION: 'email' })).toEqual({ status: 'saved' });
    expect(saved.calls).toEqual([{ fn: 'estim_quote_save_checked', args: { tid: TID, payload: quote, base_version: 4, base_decided_at: DECIDED } }]);

    const refused = fakeDb({ estim_quote_save_checked: { data: { ok: false, reason: 'newer_version', latest_version: 5 }, error: null } });
    expect(await saveQuoteChecked(refused.db, 'c1', TID, quote, base, { PORTAL_CHOICE_VERSION: 'email' })).toEqual({ status: 'refused', refusal: { reason: 'newer_version', latestVersion: 5 } });

    const missing = fakeDb({ estim_quote_save_checked: { data: null, error: { code: 'PGRST202' } } });
    expect(await saveQuoteChecked(missing.db, 'c1', TID, quote, base, { PORTAL_CHOICE_VERSION: 'email' })).toEqual({ status: 'unchecked' });

    const broken = fakeDb({ estim_quote_save_checked: { data: null, error: { code: '42501' } } });
    await expect(saveQuoteChecked(broken.db, 'c1', TID, quote, base, { PORTAL_CHOICE_VERSION: 'email' })).rejects.toThrow('Ändringen kunde inte sparas');

    const otherChannel = fakeDb({}, { channel: 'wa' });
    expect(await saveQuoteChecked(otherChannel.db, 'c1', TID, quote, base, { PORTAL_CHOICE_VERSION: 'email' })).toEqual({ status: 'unchecked' });
    expect(otherChannel.calls).toEqual([]);
  });

  it('reads the decisions for the workspace, none without the table and null on another failure', async () => {
    const page = (result: Answer) => ({
      from: () => {
        const query = { select: () => query, eq: () => query, order: () => query, range: async () => result };
        return query;
      },
    });
    const rows = [row({ decision: 'accepted', decided_at: DECIDED, decided_choice: { owners: 2, addOn: true } })];
    expect(await readPortalDecisions(page({ data: rows, error: null }) as never, 'c1')).toEqual([accepted]);
    expect(await readPortalDecisions(page({ data: null, error: { code: '42P01' } }) as never, 'c1')).toEqual([]);
    expect(await readPortalDecisions(page({ data: null, error: { code: '500' } }) as never, 'c1')).toBeNull();
  });
});

describe('quote mutation (mutateWorkspace)', () => {
  const quote = { nr: '1002', owners: 2, addOn: true, prisform: 'fast', lines: [{ t: 'Elarbete', typ: 'arbete', q: 2, u: 'h', p: 650, rot: true }] };
  const run = async (db: unknown, data: unknown) =>
    (mutateWorkspace as unknown as (opts: { context: unknown; data: unknown }) => Promise<unknown>)({ context: { supabase: db, userId: 'u1' }, data });

  it('without a check (the browser with the flag off): today\'s estim_quote and payload', async () => {
    const { db, calls, reads } = fakeDb();
    await expect(run(db, { kind: 'quote', id: TID, quote })).resolves.toEqual({ id: null });
    expect(calls).toEqual([{ fn: 'my_company', args: undefined }, { fn: 'estim_quote', args: { tid: TID, payload: quote } }]);
    expect(reads).toEqual([]);
  });

  it('a check while the flag is off for the thread is ignored: today\'s save', async () => {
    const { db, calls, reads } = fakeDb();
    await run(db, { kind: 'quote', id: TID, quote, check: { version: 4, decidedAt: DECIDED } });
    expect(calls.map(c => c.fn)).toEqual(['my_company', 'estim_quote']);
    expect(reads).toEqual([]);
  });

  it('flag on: the checked save, a structured refusal, and today\'s save while the SQL is missing', async () => {
    vi.stubEnv('PORTAL_CHOICE_VERSION', 'email');
    const refusal = { ok: false, reason: 'customer_decided', decision: 'accepted', decided_at: DECIDED, quote_nr: '1002', quote_version: 3, choice: { owners: 2, addOn: true } };
    const refused = fakeDb({ estim_quote_save_checked: { data: refusal, error: null } });
    await expect(run(refused.db, { kind: 'quote', id: TID, quote, check: { version: 4, decidedAt: null } })).resolves.toEqual({
      id: null,
      refused: { reason: 'customer_decided', decision: 'accepted', quoteNr: '1002', quoteVersion: 3, choice: { owners: 2, addOn: true } },
    });
    expect(refused.calls.map(c => c.fn)).toEqual(['my_company', 'estim_quote_save_checked']);
    expect(refused.calls[1]!.args).toEqual({ tid: TID, payload: quote, base_version: 4, base_decided_at: null });

    const saved = fakeDb({ estim_quote_save_checked: { data: { ok: true, version: 5 }, error: null } });
    await expect(run(saved.db, { kind: 'quote', id: TID, quote, check: { version: 4, decidedAt: DECIDED } })).resolves.toEqual({ id: null });
    expect(saved.calls.map(c => c.fn)).toEqual(['my_company', 'estim_quote_save_checked']);

    const missing = fakeDb({ estim_quote_save_checked: { data: null, error: { code: '42883' } } });
    await run(missing.db, { kind: 'quote', id: TID, quote, check: { version: 4, decidedAt: DECIDED } });
    expect(missing.calls.map(c => c.fn)).toEqual(['my_company', 'estim_quote_save_checked', 'estim_quote']);
  });

  it('refuses a malformed check before anything runs', async () => {
    const { db, calls } = fakeDb();
    await expect(run(db, { kind: 'quote', id: TID, quote, check: { version: 4, decidedAt: 'not a time' } })).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});
