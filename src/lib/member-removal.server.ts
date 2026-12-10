// Member removal v2 (flag MEMBER_REMOVAL_V2, off by default): server-only steps around estim_manage_member.
// The mailbox is disconnected through the existing nylas-connect function, called as the owner who removes the
// person, exactly as the "Koppla från" button does; no email code is changed. Never logs addresses.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { brandedEmailHtml } from '../../supabase/functions/_shared/notify-layout';
import { isResendEnabled, sendResendSystemEmail } from './resend.server';
import { disconnectFailedNotice, mailboxOnRemoval, removalMailContent, removalMailText, type RemovalPreview } from './member-removal';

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
    db.from('email_connections').select('email,connected_by,status').eq('company_id', companyId).maybeSingle(),
    db.from('samtal_numbers').select('user_id', { count: 'exact', head: true }).eq('company_id', companyId).eq('user_id', userId),
    db.from('samtal_provider_accounts').select('user_id', { count: 'exact', head: true }).eq('company_id', companyId).eq('user_id', userId),
  ]);
  if (user.error || company.error || connection.error || numbers.error || accounts.error) throw new Error('Kunde inte läsa vad borttagningen påverkar.');
  const person = { id: userId, email: user.data.user?.email ?? null };
  return {
    person,
    companyName: company.data?.name ?? null,
    mailbox: mailboxOnRemoval(connection.data ? { email: connection.data.email, connected_by: connection.data.connected_by, status: connection.data.status } : null, person),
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

/** The information mail in estim's layout (logo, white card, footer), with no button and no link. */
export function removalMailHtml(content: ReturnType<typeof removalMailContent>, appUrl: string): string {
  return brandedEmailHtml({ preheader: content.preheader, iconEntity: '&#9993;&#65038;', heading: content.heading, paragraphs: content.paragraphs, footer: content.footer, appUrl });
}

export interface AfterRemovalInput {
  facts: RemovalFacts;
  /** True only when the caller is an owner in this very company; nylas-connect acts on the caller's own company. */
  callerOwnsCompany: boolean;
  bearer: string | null;
  /** App origin for the logo in the information mail. */
  appUrl: string;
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
      await deps.send({ to: person.email, subject: content.subject, html: removalMailHtml(content, input.appUrl), text: removalMailText(content.paragraphs) }, env);
    } catch (error) {
      console.error('[removal] information mail failed', error instanceof Error ? error.message.slice(0, 40) : 'unknown');
    }
  }
  return mailbox.ownAddress && !disconnected ? { notice: disconnectFailedNotice(mailbox.address) } : {};
}
