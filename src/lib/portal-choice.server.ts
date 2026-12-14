// Server side of PORTAL_CHOICE_VERSION (parts per thread channel, off by default; rules in src/lib/portal-choice.ts,
// SQL in docs/channels/portal-choice-version.sql). Every entry point checks the flag for the thread's company and
// channel first; while it is off nothing here reads anything, and while the SQL is missing every call falls back to
// today's function (estim_quote_portal_decide, estim_quote) with the same arguments.
import type { SupabaseClient } from '@supabase/supabase-js';
import { featurePartsForCompany, threadChannel } from '../../supabase/functions/_shared/feature-flag';
import {
  missingFunction,
  parseCheckedSave,
  PORTAL_CHOICE_COLUMNS,
  PORTAL_CHOICE_FLAG,
  portalDecisionSummaries,
  type PortalChoiceRow,
  type PortalDecisionSummary,
  type QuoteSaveBase,
  type QuoteSaveRefusal,
} from './portal-choice';

type Env = Record<string, string | undefined>;
type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };
type Rpc = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<RpcResult> };
type ThreadReader = {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        eq: (column: string, value: string) => { maybeSingle: () => PromiseLike<{ data: unknown; error: unknown }> };
      };
    };
  };
};

/**
 * Whether the flag covers one thread: the flag's parts for the company (no read while it is off or only live parts
 * apply), then the thread's channel. A failed read counts as off, so the caller keeps today's path.
 */
export async function portalChoiceForThread(db: unknown, companyId: string, threadId: string, env: Env = process.env): Promise<boolean> {
  const parts = await featurePartsForCompany(key => env[key], db, companyId, PORTAL_CHOICE_FLAG);
  if (!parts.length) return false;
  try {
    const thread = await (db as ThreadReader).from('threads').select('channel').eq('id', threadId).eq('company_id', companyId).maybeSingle();
    if (thread.error || !thread.data) return false;
    const channel = threadChannel((thread.data as { channel?: unknown }).channel);
    return Boolean(channel && parts.includes(channel));
  } catch {
    return false;
  }
}

/**
 * The portal decision (service role). With the flag on for the thread, estim_quote_portal_decide_v2 (same answer plus
 * version_written / conflict); without it, or while v2 is missing, today's estim_quote_portal_decide.
 */
export async function decidePortalQuote(
  admin: Rpc,
  thread: { companyId: string; threadId: string },
  args: Record<string, unknown>,
  env: Env = process.env,
): Promise<RpcResult> {
  if (thread.companyId && thread.threadId && (await portalChoiceForThread(admin, thread.companyId, thread.threadId, env))) {
    const v2 = await admin.rpc('estim_quote_portal_decide_v2', args);
    if (!missingFunction(v2.error)) return v2;
  }
  return admin.rpc('estim_quote_portal_decide', args);
}

/** unchecked: the flag is off for this thread or the SQL is missing, so the caller saves as today. */
export type CheckedSave = { status: 'unchecked' } | { status: 'saved' } | { status: 'refused'; refusal: QuoteSaveRefusal };

/**
 * A quote save from the drawer or the box (caller's RLS client). With the flag on for the thread,
 * estim_quote_save_checked saves only on top of the version and decision the browser knew of; a refusal is returned,
 * not thrown, so the browser can show it and retry.
 */
export async function saveQuoteChecked(
  db: unknown,
  companyId: string,
  threadId: string,
  quote: unknown,
  base: QuoteSaveBase,
  env: Env = process.env,
): Promise<CheckedSave> {
  if (!(await portalChoiceForThread(db, companyId, threadId, env))) return { status: 'unchecked' };
  const res = await (db as Rpc).rpc('estim_quote_save_checked', {
    tid: threadId,
    payload: quote,
    base_version: base.version,
    base_decided_at: base.decidedAt,
  });
  if (missingFunction(res.error)) return { status: 'unchecked' };
  if (res.error) throw new Error('Ändringen kunde inte sparas. Försök igen.');
  const parsed = parseCheckedSave(res.data);
  if (!parsed) throw new Error('Ändringen kunde inte sparas. Försök igen.');
  return parsed.ok ? { status: 'saved' } : { status: 'refused', refusal: parsed.refusal };
}

export const PORTAL_CHOICE_PAGE_SIZE = 1000;
export const PORTAL_CHOICE_MAX_PAGES = 20;

/**
 * loadWorkspace, only while the flag is on for some channel here: every sent version with its decision, summarised
 * per conversation. Null when the read fails (the browser then keeps today's save and shows no box); a missing table
 * means no sent quotes.
 */
export async function readPortalDecisions(db: SupabaseClient, companyId: string): Promise<PortalDecisionSummary[] | null> {
  const rows: PortalChoiceRow[] = [];
  for (let page = 0; page < PORTAL_CHOICE_MAX_PAGES; page++) {
    const from = page * PORTAL_CHOICE_PAGE_SIZE;
    const result = await db
      .from('sent_quotes')
      .select(PORTAL_CHOICE_COLUMNS)
      .eq('company_id', companyId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + PORTAL_CHOICE_PAGE_SIZE - 1);
    if (result.error) return ['42P01', 'PGRST205'].includes(result.error.code ?? '') ? [] : null;
    const batch = (result.data ?? []) as PortalChoiceRow[];
    rows.push(...batch);
    if (batch.length < PORTAL_CHOICE_PAGE_SIZE) return portalDecisionSummaries(rows);
  }
  // More than the pages allow: the decisions are not complete, so the checked save could miss one. Off for this read.
  console.warn('[portal-choice]', { code: 'page-limit', pages: PORTAL_CHOICE_MAX_PAGES });
  return null;
}
