// Admin Support Mode, phase 1: the read-only snapshot of one company, read with the service role after the gate.
// Every query names its columns (SUPPORT_COLUMNS, WORKSPACE_THREAD_COLUMNS) and filters on the target company; nested
// reads (a conversation's messages) also check that the thread belongs to that company. Read only: no insert,
// update, delete, rpc, storage or AI call is made here.
import { WORKSPACE_THREAD_COLUMNS } from '../workspace-columns';
import {
  SUPPORT_COLUMNS,
  SUPPORT_LIMITS,
  supportDenyMessage,
  type SupportCompany,
  type SupportSnapshot,
  type SupportThreadView,
} from './support-rules';
import type { AdminDb } from './support-gate.server';

type Read<T> = { data: T[] | null; error: { code?: string } | null };
const MISSING = new Set(['42P01', 'PGRST205']);

function rows<T>(name: string, result: Read<T>, optional = false): T[] {
  if (result.error) {
    if (optional && MISSING.has(result.error.code ?? '')) return [];
    console.error('[support] read failed', name, result.error.code ?? 'unknown');
    throw new Error(supportDenyMessage('read_failed'));
  }
  return result.data ?? [];
}

export async function readSupportSnapshot(db: AdminDb, companyId: string, now = () => new Date()): Promise<SupportSnapshot> {
  const [company, threads, customers, quotes, drafts, moments, documents, channels, email] = await Promise.all([
    db.from('companies').select(SUPPORT_COLUMNS.company).eq('id', companyId).maybeSingle(),
    db.from('threads').select(WORKSPACE_THREAD_COLUMNS).eq('company_id', companyId).order('last_message_at', { ascending: false, nullsFirst: false }).limit(SUPPORT_LIMITS.threads),
    db.from('customers').select(SUPPORT_COLUMNS.customers).eq('company_id', companyId).order('created_at', { ascending: false }).limit(SUPPORT_LIMITS.customers),
    db.from('quotes').select(SUPPORT_COLUMNS.quotes).eq('company_id', companyId).order('created_at', { ascending: false }).limit(SUPPORT_LIMITS.quotes),
    db.from('drafts').select(SUPPORT_COLUMNS.drafts).eq('company_id', companyId).order('updated_at', { ascending: false }).limit(SUPPORT_LIMITS.drafts),
    db.from('moments').select(SUPPORT_COLUMNS.moments).eq('company_id', companyId).order('name', { ascending: true }).limit(SUPPORT_LIMITS.moments),
    db.from('company_documents').select(SUPPORT_COLUMNS.documents).eq('company_id', companyId).order('uploaded_at', { ascending: false }).limit(SUPPORT_LIMITS.documents),
    db.from('channels').select(SUPPORT_COLUMNS.channels).eq('company_id', companyId),
    db.from('email_connections').select(SUPPORT_COLUMNS.email).eq('company_id', companyId),
  ]);
  if (company.error) throw new Error(supportDenyMessage('read_failed'));
  const companyRow = company.data as unknown as SupportCompany | null;
  if (!companyRow || companyRow.id !== companyId) throw new Error(supportDenyMessage('no_company'));

  // Defence in depth: every row is checked again against the target company, so a dropped filter, an inconsistent
  // foreign key or a nested reference can never bring another company's row into the view.
  const own = <T extends { company_id: string }>(list: T[]) => list.filter(row => row.company_id === companyId);
  const lists = {
    threads: own(rows('threads', threads as Read<SupportSnapshot['threads'][number]>)),
    customers: own(rows('customers', customers as unknown as Read<SupportSnapshot['customers'][number]>)),
    quotes: own(rows('quotes', quotes as unknown as Read<SupportSnapshot['quotes'][number]>)),
    drafts: own(rows('drafts', drafts as unknown as Read<SupportSnapshot['drafts'][number]>)),
    moments: own(rows('moments', moments as unknown as Read<SupportSnapshot['moments'][number]>)),
    documents: own(rows('documents', documents as unknown as Read<SupportSnapshot['documents'][number]>, true)),
    channels: own(rows('channels', channels as unknown as Read<{ id: string; company_id: string; type: string }>, true)),
    email: own(rows('email', email as unknown as Read<SupportSnapshot['email'][number]>, true)),
  };
  const truncated = (Object.keys(SUPPORT_LIMITS) as (keyof typeof SUPPORT_LIMITS)[])
    .filter(key => key in lists && (lists as Record<string, unknown[]>)[key]!.length >= SUPPORT_LIMITS[key]);
  return {
    company: companyRow,
    threads: lists.threads,
    customers: lists.customers,
    quotes: lists.quotes,
    drafts: lists.drafts,
    moments: lists.moments,
    documents: lists.documents,
    channels: lists.channels.map(c => ({ type: c.type })),
    email: lists.email,
    truncated,
    readAt: now().toISOString(),
  };
}

/** The newest messages of one conversation, only when the thread belongs to the company. */
export async function readSupportThread(db: AdminDb, companyId: string, threadId: string): Promise<SupportThreadView> {
  const thread = await db.from('threads').select('id,company_id').eq('id', threadId).eq('company_id', companyId).maybeSingle();
  if (thread.error) throw new Error(supportDenyMessage('read_failed'));
  const row = thread.data as { id: string; company_id: string } | null;
  if (!row || row.company_id !== companyId) throw new Error(supportDenyMessage('not_found'));
  const messages = await db.from('messages').select(SUPPORT_COLUMNS.messages)
    .eq('company_id', companyId).eq('thread_id', threadId)
    .order('created_at', { ascending: false }).limit(SUPPORT_LIMITS.threadMessages);
  const list = rows('messages', messages as unknown as Read<SupportThreadView['messages'][number]>)
    .filter(m => m.thread_id === threadId && m.company_id === companyId)
    .reverse();
  return { threadId, messages: list, truncated: list.length >= SUPPORT_LIMITS.threadMessages };
}
