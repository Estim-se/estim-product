// Member removal v2 (flag MEMBER_REMOVAL_V2, off by default): server-only steps around estim_manage_member.
// The mailbox is disconnected through the existing nylas-connect function, called as the owner who removes the
// person, exactly as the "Koppla från" button does; no email code is changed. Never logs addresses.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { escapeHtml } from '../../supabase/functions/_shared/mail-format';
import { isResendEnabled, sendResendSystemEmail } from './resend.server';
import { disconnectFailedNotice, mailboxOnRemoval, removalMailContent, type RemovalPreview } from './member-removal';

type Db = SupabaseClient<Database>;
type Env = Record<string, string | undefined>;

export function memberRemovalV2Enabled(env: Env = process.env): boolean {
  return env['MEMBER_REMOVAL_V2'] === 'true';
}

export interface RemovalFacts {
  person: { id: string; email: string | null };
  companyName: string | null;
  mailbox: { address: string; ownAddress: boolean } | null;
  samtal: { numbers: number; providerAccounts: number };
}

/** Everything the confirmation and the steps after the removal need, read before anything changes. */
export async function readRemovalFacts(db: Db, companyId: string, userId: string): Promise<RemovalFacts> {
  const [user, company, connection, numbers, accounts] = await Promise.all([
    db.auth.admin.getUserById(userId),
    db.from('companies').select('name').eq('id', companyId).maybeSingle(),
    db.from('email_connections').select('email,connected_by').eq('company_id', companyId).maybeSingle(),
    db.from('samtal_numbers').select('user_id', { count: 'exact', head: true }).eq('company_id', companyId).eq('user_id', userId),
    db.from('samtal_provider_accounts').select('user_id', { count: 'exact', head: true }).eq('company_id', companyId).eq('user_id', userId),
  ]);
  if (user.error || company.error || connection.error || numbers.error || accounts.error) throw new Error('Kunde inte läsa vad borttagningen påverkar.');
  const person = { id: userId, email: user.data.user?.email ?? null };
  return {
    person,
    companyName: company.data?.name ?? null,
    mailbox: mailboxOnRemoval(connection.data ? { email: connection.data.email, connected_by: connection.data.connected_by } : null, person),
    samtal: { numbers: numbers.count ?? 0, providerAccounts: accounts.count ?? 0 },
  };
}

export function previewFromFacts(facts: RemovalFacts): RemovalPreview {
  return { enabled: true, mailbox: facts.mailbox, samtal: facts.samtal };
}

/** Calls nylas-connect's disconnect as the owner; true only when it answers ok. */
export async function disconnectAsOwner(bearer: string, env: Env = process.env, fetcher: typeof fetch = fetch): Promise<boolean> {
  const url = env['SUPABASE_URL'], key = env['SUPABASE_PUBLISHABLE_KEY'];
  if (!url || !key) return false;
  try {
    const response = await fetcher(`${url.replace(/\/+$/, '')}/functions/v1/nylas-connect`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bearer}`, apikey: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'disconnect' }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await response.json().catch(() => null)) as { ok?: unknown } | null;
    return response.ok && body?.ok === true;
  } catch {
    return false;
  }
}

export function removalMailHtml(paragraphs: string[]): string {
  const body = paragraphs.map(p => `<p style="margin:0 0 12px 0;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#2B2539;">${escapeHtml(p)}</p>`).join('');
  return `<!DOCTYPE html><html lang="sv"><head><meta charset="utf-8"><meta name="color-scheme" content="light"></head><body style="margin:0;padding:24px;background-color:#F5F4EF;">${body}</body></html>`;
}

export interface AfterRemovalInput {
  facts: RemovalFacts;
  /** True only when the caller is an owner in this very company; nylas-connect acts on the caller's own company. */
  callerOwnsCompany: boolean;
  bearer: string | null;
}

/**
 * Runs after estim_manage_member succeeded; nothing here can undo the removal. The person's own address is
 * disconnected, and a person who had connected the mailbox gets an information mail without any link.
 */
export async function afterRemoval(input: AfterRemovalInput, env: Env = process.env, deps = { disconnect: disconnectAsOwner, send: sendResendSystemEmail }): Promise<{ notice?: string }> {
  const { mailbox, person, companyName } = input.facts;
  if (!mailbox) return {};
  let disconnected = false;
  if (mailbox.ownAddress) {
    disconnected = input.callerOwnsCompany && Boolean(input.bearer) && await deps.disconnect(input.bearer!, env);
    if (!disconnected) console.error('[removal] mailbox disconnect failed');
  }
  if (person.email && isResendEnabled(env)) {
    const content = removalMailContent({ companyName, address: mailbox.address, disconnected });
    try {
      await deps.send({ to: person.email, subject: content.subject, html: removalMailHtml(content.paragraphs), text: content.paragraphs.join('\n\n') }, env);
    } catch (error) {
      console.error('[removal] information mail failed', error instanceof Error ? error.message.slice(0, 40) : 'unknown');
    }
  }
  return mailbox.ownAddress && !disconnected ? { notice: disconnectFailedNotice(mailbox.address) } : {};
}
