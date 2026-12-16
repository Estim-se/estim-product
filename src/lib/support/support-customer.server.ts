// Admin Support Mode in the customer's own workspace: the same workspace shape the customer's pages read
// (WorkspaceData, src/lib/real.functions.ts), for ONE target company, read with the service role after the gate
// (support-gate.server.ts). The customer's own read relies on the caller's membership and RLS; this one cannot, so
// every query filters on the target company and every returned row is checked against it again in code. Read only:
// no insert, update, delete, rpc or storage call, no AI call, nothing sent.
//
// What differs from the customer's own read, on purpose:
// - role is 'användare': the admin gets what every member of the company may do, so the pages' own owner-only locks
//   (docs/channels/owner-only-ai-settings.md) apply unchanged; the admin is never an owner of the customer.
// - platform is false and Anbud is off: Administration and the tender pages act for the admin's own company.
// - profile is the admin's own name (the real identity stays visible in the menu).
// - the inbox is read in full, newest first, up to SUPPORT_WORKSPACE_ROWS per table (no LAZY_INBOX: its functions
//   answer for the caller's own company).
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import type { WorkspaceData } from '../real.functions';
import { WORKSPACE_AUDIT_COLUMNS, WORKSPACE_THREAD_COLUMNS, slimAudit } from '../workspace-columns';
import { quotePortalEnabled } from '../quote-portal-flag.server';
import { latestSentQuotes } from '../sent-quote';
import { readSentQuoteRows } from '../sent-quote.server';
import { featuresView, viewChannels } from '../test-company.server';
import { readPortalDecisions } from '../portal-choice.server';
import { readDraftHolds } from '../person-draft.server';
import { readQuestionLists } from '../question-list.server';
import { readThreadCases } from '../thread-cases.server';
import { readCaseConversations } from '../case-conversations.server';
import { supportDenyMessage } from './support-rules';
import type { AdminDb } from './support-gate.server';

/** Rows read per history table (messages, quotes, events), newest first. */
export const SUPPORT_WORKSPACE_ROWS = 5000;
const PAGE = 1000;
const MISSING = new Set(['42P01', 'PGRST205']);
type Env = Record<string, string | undefined>;
type Db = SupabaseClient<Database>;
type Page<T> = { data: T[] | null; error: { code?: string } | null };

const fail = (name: string, code?: string): never => {
  console.error('[support] workspace read failed', name, code ?? 'unknown');
  throw new Error(supportDenyMessage('read_failed'));
};

/** Reads newest first, page by page, up to SUPPORT_WORKSPACE_ROWS. */
async function newest<T>(name: string, page: (from: number, to: number) => PromiseLike<Page<T>>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < SUPPORT_WORKSPACE_ROWS; from += PAGE) {
    const result = await page(from, from + PAGE - 1);
    if (result.error) fail(name, result.error.code);
    const rows = result.data ?? [];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

/**
 * The feature view of the target company. featuresView reads the caller's own marks under RLS; here every table it
 * reads is filtered on the target company first, so the service role sees exactly that company's ticks.
 */
function companyScoped(db: AdminDb, companyId: string) {
  return { from: (table: string) => ({ select: (columns: string) => db.from(table).select(columns).eq('company_id', companyId) }) };
}

export async function readSupportCustomerWorkspace(db: AdminDb, companyId: string, actor: string, env: Env = process.env): Promise<WorkspaceData> {
  const typed = db as unknown as Db;
  const features = await featuresView(companyScoped(db, companyId), true, env).catch(() => null);
  const portal = quotePortalEnabled();
  const caseChannels = viewChannels(features, 'CASES', env);
  const questionChannels = viewChannels(features, 'QUESTION_LIST', env);

  const [company, profile, threads, customers, drafts, moments, channels, deliveries, library, messages, quotes, audit, sentQuotes,
    portalChoices, draftHolds, questionLists, cases] = await Promise.all([
    typed.from('companies').select('*').eq('id', companyId).maybeSingle(),
    typed.from('profiles').select('display_name').eq('id', actor).maybeSingle(),
    typed.from('threads').select(WORKSPACE_THREAD_COLUMNS).eq('company_id', companyId).order('last_message_at', { ascending: false }),
    typed.from('customers').select('*').eq('company_id', companyId),
    typed.from('drafts').select('*').eq('company_id', companyId),
    typed.from('moments').select('*').eq('company_id', companyId).order('created_at'),
    typed.from('channels').select('*').eq('company_id', companyId),
    typed.from('company_document_deliveries').select('id,name,message_id,thread_id,company_id').eq('company_id', companyId).eq('state', 'sent'),
    typed.from('company_documents').select('id,name,company_id').eq('company_id', companyId),
    newest('messages', (from, to) => typed.from('messages').select('*').eq('company_id', companyId).order('sent_at', { ascending: false }).range(from, to)),
    newest('quotes', (from, to) => typed.from('quotes').select('*').eq('company_id', companyId).order('version', { ascending: false }).order('created_at', { ascending: false }).range(from, to)),
    newest('audit', (from, to) => typed.from('audit_log').select(`${WORKSPACE_AUDIT_COLUMNS},company_id`).eq('company_id', companyId).order('created_at', { ascending: false }).range(from, to)),
    portal ? readSentQuoteRows(typed, companyId) : Promise.resolve({ data: [], error: null }),
    viewChannels(features, 'PORTAL_CHOICE_VERSION', env).length ? readPortalDecisions(typed, companyId).catch(() => null) : null,
    readDraftHolds(typed, companyId, features, env).catch(() => []),
    questionChannels.length ? readQuestionLists(typed, companyId, questionChannels).catch(() => null) : null,
    caseChannels.length ? readThreadCases(typed, companyId).catch(() => null) : null,
  ]);
  if (company.error) fail('companies', company.error.code);
  if (!company.data || company.data.id !== companyId) throw new Error(supportDenyMessage('no_company'));
  if (!company.data.active) throw new Error(supportDenyMessage('inactive'));
  for (const [name, result] of [['profiles', profile], ['threads', threads], ['customers', customers], ['drafts', drafts], ['moments', moments],
    ['channels', channels], ['deliveries', deliveries], ['library', library]] as const) {
    if (result.error) fail(name, result.error.code);
  }
  if (sentQuotes.error && !MISSING.has(sentQuotes.error.code ?? '')) fail('sent_quotes', sentQuotes.error.code);
  const caseConversations = cases ? await readCaseConversations(typed, companyId).catch(() => null) : null;

  // Defence in depth: a row of another company never enters the workspace, whatever a query returned.
  const own = <T extends { company_id: string }>(list: readonly T[] | null | undefined) => (list ?? []).filter(row => row.company_id === companyId);
  const auditRows = own(audit as unknown as { company_id: string }[]).map(({ company_id: _company, ...row }) => row) as unknown as Parameters<typeof slimAudit>[0];
  const workspace = {
    platform: false,
    role: 'användare',
    company: company.data,
    profile: profile.data,
    threads: own(threads.data as unknown as { company_id: string }[]) as unknown as NonNullable<typeof threads.data>,
    customers: own(customers.data),
    // The customer's read orders messages oldest first.
    messages: own(messages).reverse(),
    quotes: own(quotes),
    drafts: own(drafts.data),
    moments: own(moments.data),
    audit: slimAudit(auditRows),
    channels: own(channels.data),
    documentLibrary: own(library.data).map(({ id, name }) => ({ id, name })),
    documentDeliveries: own(deliveries.data).map(({ id, name, message_id, thread_id }) => ({ id, name, message_id, thread_id })),
    whatsAppSendingConnected: Boolean(env['N8N_WA_SEND_URL']?.trim()),
    anbudEnabled: false,
    priceGapChannels: viewChannels(features, 'PRICE_GAP_BOX', env),
    quoteKeepEditsChannels: viewChannels(features, 'QUOTE_KEEP_EDITS', env),
    lazy: false,
    quotePortal: portal,
    // Read by company inside readSentQuoteRows; its rows carry no company id to check again.
    sentQuotes: latestSentQuotes(sentQuotes.data ?? []),
    portalChoices,
    draftHolds,
    questionLists,
    cases,
    caseChannels: cases ? (caseChannels as string[]) : [],
    caseConversations,
    features: features ?? undefined,
  };
  return workspace as unknown as WorkspaceData;
}
