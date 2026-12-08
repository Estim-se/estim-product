// Daily deletion of accounts without a company and of deactivated companies (#132), and the daily retry of mailbox
// disconnects for deactivated companies (#137), and the cleanup of manual reply attachments (MANUAL_ATTACHMENTS). Run by
// pg_cron through /api/public/account-retention.
//
// Flags (off by default): ACCOUNT_RETENTION and COMPANY_RETENTION turn the code on; the admin panel switches
// (retention_settings.*_deletion_enabled, off to begin with) decide whether anything is warned or deleted. While a
// switch is off, the countdown is only kept. DEACTIVATION_DISCONNECTS_EMAIL turns on the mailbox retries.
//
// The retention tables come from docs/access/account-retention.sql and company-retention.sql. Until Lovable has applied
// them and regenerated the database types, they are reached through an untyped client (`Raw`). Logs carry codes and
// counts only, never addresses or names.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { brandedEmailHtml } from '../../supabase/functions/_shared/notify-layout';
import { isResendEnabled, sendResendSystemEmail, type SystemEmailInput } from './resend.server';
import { MAILBOX_DISCONNECTED, disconnectAfterDeactivation, mailboxConnected, tryDisconnectMailbox } from './deactivation-email.server';
import { cleanDraftAttachments, manualAttachmentsEnabled } from './draft-attachments-cleanup.server';
import { quoteDeliveryEnabled } from './quote-delivery-flag.server';
import { cleanQuotePdfs } from './quote-delivery.server';
import {
  AUTO_DISCONNECT_ATTEMPTS, DISCONNECT_FAILED_EVENT, DISCONNECT_REASON_TEXT, DISCONNECT_STOPPED_EVENT, accountWarningMail,
  companyDeletionText, companyWarningMail, daysSince, deletionDate, dueWarningDay, mailboxStatusText, plainText,
  type DisconnectReason, type RetentionSettings,
} from './retention-rules';

type Db = SupabaseClient<Database>;
/** Untyped access to the retention tables and functions, which are not in the generated types yet. */
export type Raw = SupabaseClient;
type Env = Record<string, string | undefined>;

export const COMPANY_BUCKETS = ['price-files', 'company-documents', 'company-logos', 'tender-documents', 'mail-attachments', 'draft-attachments', 'quote-pdfs'] as const;
/** Buckets that exist only once their feature's SQL has run (manual-attachments.sql, quote-delivery.sql); a missing one holds no files. */
const OPTIONAL_BUCKETS: ReadonlySet<string> = new Set(['draft-attachments', 'quote-pdfs']);

async function bucketMissing(raw: Raw, bucket: string): Promise<boolean> {
  if (!OPTIONAL_BUCKETS.has(bucket)) return false;
  const found = await raw.storage.getBucket(bucket);
  return Boolean(found.error) && /not.?found/i.test(found.error?.message ?? '');
}

export const accountRetentionEnabled = (env: Env = process.env) => env['ACCOUNT_RETENTION'] === 'true';
export const companyRetentionEnabled = (env: Env = process.env) => env['COMPANY_RETENTION'] === 'true';
export const deactivationDisconnectsEmail = (env: Env = process.env) => env['DEACTIVATION_DISCONNECTS_EMAIL'] === 'true';

export interface RetentionDeps {
  send: (mail: SystemEmailInput, env: Env) => Promise<unknown>;
  /** Deletes the Auth user (cascades to profiles, company_members and platform_admins); true when it is gone. */
  deleteUser: (userId: string) => Promise<boolean>;
  fetcher: typeof fetch;
  now: () => number;
}

interface SettingsRow {
  account_days: number; company_days: number; account_warning_days: number[]; company_warning_days: number[];
  account_deletion_enabled: boolean; company_deletion_enabled: boolean;
}

export async function readSettings(raw: Raw): Promise<RetentionSettings> {
  const row = await raw.from('retention_settings').select('*').eq('id', true).maybeSingle();
  if (row.error || !row.data) throw new Error('retention_settings_unreadable');
  const s = row.data as SettingsRow;
  return {
    accountDays: s.account_days, companyDays: s.company_days,
    accountWarningDays: s.account_warning_days, companyWarningDays: s.company_warning_days,
    accountDeletionEnabled: s.account_deletion_enabled, companyDeletionEnabled: s.company_deletion_enabled,
  };
}

function appUrl(env: Env): string {
  const configured = (env['APP_URL'] ?? '').trim().replace(/\/+$/, '');
  return /^https:\/\/[^\s/]+$/i.test(configured) ? configured : 'https://app.estim.se';
}

type MailContent = { subject: string; heading: string; preheader: string; paragraphs: string[]; footer: string };
function mail(to: string, content: MailContent, env: Env, idempotencyKey: string): SystemEmailInput {
  return {
    to, subject: content.subject, text: plainText(content.paragraphs), idempotencyKey,
    html: brandedEmailHtml({ preheader: content.preheader, iconEntity: '&#9888;&#65039;', heading: content.heading, paragraphs: content.paragraphs, footer: content.footer, appUrl: appUrl(env) }),
  };
}

// ---------- Accounts ----------

interface AccountRow { user_id: string; email: string | null; without_company_since: string; delete_after_days: number; warning_days: number[]; last_warning_day: number | null; first_warned_at: string | null; last_warned_at: string | null }

export async function runAccounts(raw: Raw, env: Env, deps: RetentionDeps) {
  const settings = await readSettings(raw);
  const synced = await raw.rpc('estim_account_retention_sync', { max_rows: 500 });
  if (synced.error) throw new Error('account_sync_failed');
  const rows = (synced.data ?? []) as AccountRow[];
  const result = { listed: rows.length, warned: 0, deleted: 0, failed: 0, paused: !settings.accountDeletionEnabled };
  if (!settings.accountDeletionEnabled) return result;
  const now = deps.now();
  for (const row of rows) {
    const day = daysSince(row.without_company_since, now);
    if (day >= row.delete_after_days && row.first_warned_at) {
      const claim = await raw.rpc('estim_account_retention_claim', { uid: row.user_id });
      if (!claim.error && claim.data === true) {
        if (await deps.deleteUser(row.user_id)) result.deleted++; else result.failed++;
        continue;
      }
    }
    const warningDay = dueWarningDay({ day, deleteAfterDays: row.delete_after_days, warningDays: row.warning_days, lastWarningDay: row.last_warning_day, lastWarnedAt: row.last_warned_at, now });
    if (warningDay === null || !row.email || !isResendEnabled(env)) continue;
    const deleteOn = deletionDate({ since: row.without_company_since, deleteAfterDays: row.delete_after_days, warningDays: row.warning_days, firstWarnedAt: row.first_warned_at, now });
    try {
      await deps.send(mail(row.email, accountWarningMail(deleteOn), env, `retention:account:${row.user_id}:${row.without_company_since}:${warningDay}`), env);
      const warned = await raw.rpc('estim_account_retention_warned', { uid: row.user_id, day: warningDay });
      if (warned.error) result.failed++; else result.warned++;
    } catch {
      result.failed++;
    }
  }
  return result;
}

// ---------- Companies ----------

interface CompanyRow { company_id: string; company_name: string | null; deactivated_since: string; delete_after_days: number; warning_days: number[]; last_warning_day: number | null; first_warned_at: string | null; last_warned_at: string | null; deleted: boolean; files_removed: boolean; recipients: string[]; pending_user_ids: string[] }

/** Every object path under <companyId>/ in a bucket, walking folders. */
async function listCompanyFiles(raw: Raw, bucket: string, prefix: string): Promise<string[] | null> {
  const paths: string[] = [];
  for (let offset = 0; ; offset += 1000) {
    const page = await raw.storage.from(bucket).list(prefix, { limit: 1000, offset });
    if (page.error) return null;
    for (const entry of page.data ?? []) {
      const path = `${prefix}/${entry.name}`;
      if (entry.id) paths.push(path);
      else {
        const inner = await listCompanyFiles(raw, bucket, path);
        if (!inner) return null;
        paths.push(...inner);
      }
    }
    if ((page.data ?? []).length < 1000) return paths;
  }
}

/** Removes every file under <companyId>/ in the company buckets; true only when all of them are empty afterwards. */
export async function removeCompanyFiles(raw: Raw, companyId: string): Promise<boolean> {
  let done = true;
  for (const bucket of COMPANY_BUCKETS) {
    const paths = await listCompanyFiles(raw, bucket, companyId);
    if (!paths) { if (!await bucketMissing(raw, bucket)) done = false; continue; }
    for (let i = 0; i < paths.length; i += 100) {
      const removed = await raw.storage.from(bucket).remove(paths.slice(i, i + 100));
      if (removed.error) done = false;
    }
    const left = await listCompanyFiles(raw, bucket, companyId);
    if (!left || left.length) done = false;
  }
  return done;
}

async function finishDeletedCompany(raw: Raw, row: Pick<CompanyRow, 'company_id' | 'files_removed' | 'pending_user_ids'>, deps: RetentionDeps, result: { deleted: number; accountsDeleted: number; failed: number }) {
  if (!row.files_removed) {
    if (await removeCompanyFiles(raw, row.company_id)) await raw.rpc('estim_company_retention_files_removed', { cid: row.company_id });
    else result.failed++;
  }
  for (const uid of row.pending_user_ids) {
    const release = await raw.rpc('estim_company_retention_release', { cid: row.company_id, uid });
    // A failed account deletion leaves the account without a company; the account rule picks it up with warnings.
    if (!release.error && release.data === true) { if (await deps.deleteUser(uid)) result.accountsDeleted++; else result.failed++; }
  }
}

/** Blockers that mean the company will not be deleted soon, so nobody is warned that it will be. */
const STOPPING_BLOCKERS = new Set(['samtal', 'email', 'paused', 'active', 'gone']);
const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000';

export async function runCompanies(raw: Raw, env: Env, deps: RetentionDeps) {
  const settings = await readSettings(raw);
  const synced = await raw.rpc('estim_company_retention_sync', { max_rows: 100 });
  if (synced.error) throw new Error('company_sync_failed');
  const rows = (synced.data ?? []) as CompanyRow[];
  const result = { listed: rows.length, warned: 0, deleted: 0, accountsDeleted: 0, blocked: 0, failed: 0, paused: !settings.companyDeletionEnabled };
  const now = deps.now();
  for (const row of rows) {
    // A company whose rows are already deleted is always finished, even if the switch has been turned off since.
    if (row.deleted) { await finishDeletedCompany(raw, row, deps, result); continue; }
    if (!settings.companyDeletionEnabled) continue;
    let blocker = await raw.rpc('estim_company_retention_blocker', { cid: row.company_id });
    if (blocker.error) { result.failed++; continue; }
    const day = daysSince(row.deactivated_since, now);
    // On deletion day (e.g. 90 days), if only the mailbox still blocks deletion, disconnect it automatically first.
    if (String(blocker.data) === 'email' && day >= row.delete_after_days) {
      const disconnected = await tryDisconnectMailbox(row.company_id, SYSTEM_ACTOR, env, deps.fetcher);
      if (!disconnected.ok) {
        console.error('[retention] mailbox disconnect before deletion failed', disconnected.reason);
        const logged = await raw.from('audit_log').insert({ company_id: row.company_id, user_id: null, event: DISCONNECT_FAILED_EVENT, after: { reason: disconnected.reason, automatic: true } });
        if (logged.error) console.error('[retention] audit failed', logged.error.code ?? 'unknown');
        result.blocked++;
        continue;
      }
      blocker = await raw.rpc('estim_company_retention_blocker', { cid: row.company_id });
      if (blocker.error) { result.failed++; continue; }
    }
    if (STOPPING_BLOCKERS.has(String(blocker.data))) { result.blocked++; continue; }
    if (blocker.data === 'ok' && day >= row.delete_after_days) {
      const deleted = await raw.rpc('estim_company_retention_delete', { cid: row.company_id });
      if (deleted.error || deleted.data !== 'deleted') { result.failed++; continue; }
      result.deleted++;
      const after = await raw.from('company_retention').select('pending_user_ids').eq('company_id', row.company_id).maybeSingle();
      await finishDeletedCompany(raw, { company_id: row.company_id, files_removed: false, pending_user_ids: (after.data as { pending_user_ids?: string[] } | null)?.pending_user_ids ?? [] }, deps, result);
      continue;
    }
    const warningDay = dueWarningDay({ day, deleteAfterDays: row.delete_after_days, warningDays: row.warning_days, lastWarningDay: row.last_warning_day, lastWarnedAt: row.last_warned_at, now });
    if (warningDay === null || !row.recipients.length || !isResendEnabled(env)) continue;
    const deleteOn = deletionDate({ since: row.deactivated_since, deleteAfterDays: row.delete_after_days, warningDays: row.warning_days, firstWarnedAt: row.first_warned_at, now });
    let sent = 0;
    for (const to of row.recipients) {
      try { await deps.send(mail(to, companyWarningMail(row.company_name, deleteOn), env, `retention:company:${row.company_id}:${row.deactivated_since}:${warningDay}:${to}`), env); sent++; }
      catch { result.failed++; }
    }
    // Counted as warned when it reached at least one member; the others get the next warning.
    if (sent) { const warned = await raw.rpc('estim_company_retention_warned', { cid: row.company_id, day: warningDay }); if (warned.error) result.failed++; else result.warned++; }
  }
  return result;
}

// ---------- Mailbox disconnect retries (DEACTIVATION_DISCONNECTS_EMAIL) ----------

export interface MailboxAttempts { failures: number; lastReason: DisconnectReason | null; stopped: boolean }

/** The automatic attempts since the company was last deactivated, from its audit log. */
export async function mailboxAttempts(db: Db, companyId: string): Promise<MailboxAttempts> {
  const events = await db.from('audit_log').select('event,after,created_at').eq('company_id', companyId)
    .in('event', ['Företag avaktiverat', DISCONNECT_FAILED_EVENT, DISCONNECT_STOPPED_EVENT]).order('created_at', { ascending: false }).limit(50);
  const result: MailboxAttempts = { failures: 0, lastReason: null, stopped: false };
  for (const e of events.data ?? []) {
    if (e.event === 'Företag avaktiverat') break;
    if (e.event === DISCONNECT_STOPPED_EVENT) result.stopped = true;
    const after = (e.after ?? {}) as { reason?: DisconnectReason; automatic?: boolean };
    if (e.event === DISCONNECT_FAILED_EVENT) {
      result.lastReason ??= after.reason ?? 'unknown';
      if (after.automatic !== false) result.failures++;
    }
  }
  return result;
}

async function notifyPlatformAdmins(db: Db, env: Env, deps: RetentionDeps, companyName: string | null, reason: DisconnectReason | null) {
  if (!isResendEnabled(env)) return;
  const admins = await db.from('platform_admins').select('user_id');
  const company = (companyName?.trim() || 'Ett avaktiverat företag').replaceAll('*', '');
  const content: MailContent = {
    subject: `E-posten för ${company} kunde inte kopplas från`,
    heading: 'E-posten kunde inte kopplas från',
    preheader: `estim har försökt koppla från e-posten för ${company} i ${AUTO_DISCONNECT_ATTEMPTS} dagar.`,
    paragraphs: [
      `estim har försökt koppla från e-posten för **${company}**, som är avaktiverat, i ${AUTO_DISCONNECT_ATTEMPTS} dagar utan att lyckas. De automatiska försöken har stoppats.`,
      `Senaste orsak: ${reason ? DISCONNECT_REASON_TEXT[reason] : 'okänd.'}`,
      'Åtgärda felet och klicka sedan på Koppla från e-post för företaget i adminpanelen.',
    ],
    footer: 'Det här mejlet går bara till plattformsadministratörer.',
  };
  for (const admin of admins.data ?? []) {
    const user = await db.auth.admin.getUserById(admin.user_id);
    const to = user.data.user?.email;
    if (!to) continue;
    try { await deps.send(mail(to, content, env, `retention:mailbox-stopped:${admin.user_id}:${company}`), env); } catch { /* the panel shows it as well */ }
  }
}

export async function runMailboxRetries(db: Db, env: Env, deps: RetentionDeps) {
  const companies = await db.from('companies').select('id,name').eq('active', false);
  if (companies.error) throw new Error('companies_unreadable');
  const result = { tried: 0, disconnected: 0, failed: 0, stopped: 0 };
  for (const company of companies.data ?? []) {
    if (!await mailboxConnected(db, company.id)) continue;
    const before = await mailboxAttempts(db, company.id);
    if (before.stopped) continue;
    result.tried++;
    const outcome = await disconnectAfterDeactivation(db, company.id, null, env, deps.fetcher, true);
    if (!outcome || outcome.notice === MAILBOX_DISCONNECTED) { result.disconnected++; continue; }
    result.failed++;
    const after = await mailboxAttempts(db, company.id);
    if (after.failures >= AUTO_DISCONNECT_ATTEMPTS) {
      await db.from('audit_log').insert({ company_id: company.id, user_id: null, event: DISCONNECT_STOPPED_EVENT, after: { reason: after.lastReason } });
      await notifyPlatformAdmins(db, env, deps, company.name, after.lastReason);
      result.stopped++;
    }
  }
  return result;
}

// ---------- The daily run ----------

export function defaultDeps(db: Db): RetentionDeps {
  return {
    send: (m, env) => sendResendSystemEmail(m, env),
    deleteUser: async id => { const r = await db.auth.admin.deleteUser(id); return !r.error; },
    fetcher: fetch,
    now: () => Date.now(),
  };
}

/** Everything the daily call does; each part runs on its own, so one failing part never stops the others. */
export async function runRetention(db: Db, env: Env = process.env, deps: RetentionDeps = defaultDeps(db)) {
  const raw = db as unknown as Raw;
  const part = async <T,>(name: string, enabled: boolean, run: () => Promise<T>) => {
    if (!enabled) return 'disabled' as const;
    try { return await run(); } catch (error) {
      console.error('[retention]', name, error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : 'error');
      return 'failed' as const;
    }
  };
  return {
    accounts: await part('accounts', accountRetentionEnabled(env), () => runAccounts(raw, env, deps)),
    companies: await part('companies', companyRetentionEnabled(env), () => runCompanies(raw, env, deps)),
    mailboxes: await part('mailboxes', deactivationDisconnectsEmail(env), () => runMailboxRetries(db, env, deps)),
    draftAttachments: await part('draft_attachments', manualAttachmentsEnabled(env), () => cleanDraftAttachments(raw)),
    ...(quoteDeliveryEnabled(env) ? { quotePdfs: await part('quote_pdfs', true, () => cleanQuotePdfs(raw)) } : {}),
  };
}

/**
 * Manual permanent deletion of an already deactivated company by a platform admin.
 * Automatically disconnects any connected mailbox first (aborting without deleting anything if the provider does not
 * confirm), then deletes DB rows atomically via estim_admin_delete_company, then removes Storage files and eligible
 * former member accounts.
 */
export async function deleteDeactivatedCompany(
  db: Db,
  companyId: string,
  actorId: string,
  env: Env = process.env,
  deps: RetentionDeps = defaultDeps(db),
): Promise<{ notice?: string } | undefined> {
  const raw = db as unknown as Raw;
  if (await mailboxConnected(db, companyId)) {
    const disconnected = await tryDisconnectMailbox(companyId, actorId, env, deps.fetcher);
    if (!disconnected.ok) {
      console.error('[delete-company] mailbox disconnect failed', disconnected.reason);
      const logged = await db.from('audit_log').insert({ company_id: companyId, user_id: actorId, event: DISCONNECT_FAILED_EVENT, after: { reason: disconnected.reason, automatic: false } });
      if (logged.error) console.error('[delete-company] audit failed', logged.error.code ?? 'unknown');
      throw new Error(`Företaget kunde inte raderas eftersom e-posten inte gick att koppla från. Orsak: ${DISCONNECT_REASON_TEXT[disconnected.reason]}`);
    }
  }
  const deleted = await raw.rpc('estim_admin_delete_company', { cid: companyId, actor: actorId });
  if (deleted.error) {
    if (deleted.error.code === 'PGRST202') throw new Error('Manuell radering är inte aktiverad i databasen ännu.');
    if ((deleted.error.message ?? '').trim() === 'Not allowed') throw new Error('Du saknar behörighet.');
    throw new Error('Företaget kunde inte raderas.');
  }
  const status = String(deleted.data ?? '');
  if (status === 'active') throw new Error('Företaget måste avaktiveras innan det kan raderas.');
  if (status === 'gone') throw new Error('Företaget finns inte längre.');
  if (status === 'samtal') throw new Error('Företaget kan inte raderas eftersom det har Samtal-data.');
  if (status === 'email') throw new Error('Företaget kan inte raderas förrän e-posten är frånkopplad.');
  if (status === 'busy') throw new Error('Radering pågår redan för företaget. Försök igen om en stund.');
  if (status !== 'deleted') throw new Error('Företaget kunde inte raderas.');

  const after = await raw.from('company_retention').select('pending_user_ids').eq('company_id', companyId).maybeSingle();
  const cleanup = { deleted: 1, accountsDeleted: 0, failed: 0 };
  await finishDeletedCompany(raw, {
    company_id: companyId,
    files_removed: false,
    pending_user_ids: (after.data as { pending_user_ids?: string[] } | null)?.pending_user_ids ?? [],
  }, deps, cleanup);
  if (cleanup.failed > 0) {
    return { notice: 'Vissa filer eller konton kunde inte rensas direkt och slutförs automatiskt vid nästa körning.' };
  }
  return undefined;
}

// ---------- Admin panel ----------

/** What the admin panel shows for a deactivated company: the mailbox and the deletion. */
export async function adminCompanyStatus(db: Db, companyId: string, env: Env = process.env, now = Date.now()) {
  const status: { mailboxConnected?: boolean; mailboxText?: string; deletionText?: string } = {};
  if (deactivationDisconnectsEmail(env)) {
    status.mailboxConnected = await mailboxConnected(db, companyId);
    if (status.mailboxConnected) status.mailboxText = mailboxStatusText(await mailboxAttempts(db, companyId));
  }
  if (companyRetentionEnabled(env)) {
    const raw = db as unknown as Raw;
    try {
      const [settings, blocker, row] = await Promise.all([
        readSettings(raw),
        raw.rpc('estim_company_retention_blocker', { cid: companyId }),
        raw.from('company_retention').select('deactivated_since,first_warned_at').eq('company_id', companyId).maybeSingle(),
      ]);
      const r = row.data as { deactivated_since: string; first_warned_at: string | null } | null;
      const deleteOn = r ? deletionDate({ since: r.deactivated_since, deleteAfterDays: settings.companyDays, warningDays: settings.companyWarningDays, firstWarnedAt: r.first_warned_at, now }) : null;
      status.deletionText = companyDeletionText(blocker.error ? 'unknown' : String(blocker.data), deleteOn);
    } catch {
      status.deletionText = 'Raderingens status kunde inte läsas.';
    }
  }
  return status;
}
