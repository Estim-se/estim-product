// IP-C (flag IP_NOTIFY_RULES, part email; plan C1.8): the daily run behind /api/public/connection-reminders-worker
// (schedule in docs/inbox/connection-reminders.sql). A series starts with the mailbox webhook's first "connection lost"
// mail (notifyConnectionLost, audit "Koppla-om-notis skickad"); the webhook sends a new first mail only for a connection
// that was active, so a series restarts only after the connection worked in between. Each reminder is claimed in
// audit_log with its series and step before it is sent, so no step goes out twice. It never changes connections,
// companies or members. docs/inbox/connection-reminders.sql adds a unique index on (company, series, step) for these
// audit rows, so two overlapping runs cannot both claim a step; a claim that reached nobody is removed again.
import type { SupabaseClient } from '@supabase/supabase-js';
import { cardMailHtml, cardMailText } from './email-card';
import { DAY_MS, DISCONNECT_EVENT, LOST_EVENT, REMINDER_DAYS, REMINDER_EVENT, dueStep, elapsedDays, reminderMail, stopReason, type StopReason } from './connection-reminders';
import { featureChannelsPerCompany } from './test-company.server';
import { isResendEnabled, parseResendFromAddress, sendResendSystemEmail, type SystemEmailInput } from './resend.server';

type Env = Record<string, string | undefined>;
type Db = SupabaseClient;

export interface ConnectionRemindersDeps {
  db: Db;
  env?: Env;
  now?: () => number;
  send?: (input: SystemEmailInput) => Promise<string>;
  /** Login address of each user, in the same order (null when unknown); defaults to the Auth admin API. */
  userEmails?: (userIds: string[]) => Promise<(string | null)[]>;
}

export interface ConnectionRemindersResult {
  ready: boolean;
  reason?: 'resend_off' | 'read_failed';
  /** Reminders that reached at least one owner (one per company and step), mails sent, and series stopped at send time. */
  reminders: number;
  mails: number;
  stopped: Partial<Record<StopReason, number>>;
}

/** A series older than the last step (plus slack for a missed run) is not read at all. */
const LOOK_BACK_MS = (REMINDER_DAYS[REMINDER_DAYS.length - 1]! + 2) * DAY_MS;
const MAX_RECIPIENTS = 20;

function appUrl(env: Env): string {
  const configured = (env['APP_URL'] ?? '').trim().replace(/\/+$/, '');
  return /^https:\/\/[^\s/]+$/i.test(configured) ? configured : 'https://app.estim.se';
}

function defaultUserEmails(db: Db) {
  return async (userIds: string[]) => {
    const emails: (string | null)[] = [];
    for (const id of userIds) {
      try {
        // one broken account must not stop the others
        const u = await db.auth.admin.getUserById(id);
        emails.push(u.data.user?.email?.trim().toLowerCase() || null);
      } catch {
        console.error('[connection-reminders]', { code: 'member-read-failed' });
        emails.push(null);
      }
    }
    return emails;
  };
}

export async function runConnectionReminders(deps: ConnectionRemindersDeps): Promise<ConnectionRemindersResult> {
  const { db } = deps;
  const env = deps.env ?? process.env;
  const now = (deps.now ?? Date.now)();
  const send = deps.send ?? ((input: SystemEmailInput) => sendResendSystemEmail(input, env));
  const userEmails = deps.userEmails ?? defaultUserEmails(db);
  const result: ConnectionRemindersResult = { ready: true, reminders: 0, mails: 0, stopped: {} };
  if (!isResendEnabled(env)) return { ...result, ready: false, reason: 'resend_off' };

  // The newest first "connection lost" mail per company within the look-back: the start of its series.
  const lost = await db.from('audit_log').select('company_id,created_at').eq('event', LOST_EVENT)
    .gte('created_at', new Date(now - LOOK_BACK_MS).toISOString()).order('created_at', { ascending: false }).limit(1000);
  if (lost.error) return { ...result, ready: false, reason: 'read_failed' };
  const series = new Map<string, string>();
  for (const r of (lost.data ?? []) as { company_id: string; created_at: string }[]) {
    const prev = series.get(r.company_id);
    if (!prev || Date.parse(r.created_at) > Date.parse(prev)) series.set(r.company_id, r.created_at);
  }
  if (!series.size) return result;

  // Only the companies IP_NOTIFY_RULES covers for email (live, or ticked on the page "Tester").
  const parts = await featureChannelsPerCompany(db, [...series.keys()], 'IP_NOTIFY_RULES', env);
  const url = appUrl(env);
  const system = parseResendFromAddress(env['RESEND_FROM']);
  const stop = (why: StopReason) => { result.stopped[why] = (result.stopped[why] ?? 0) + 1; };

  for (const [companyId, startedIso] of series) {
    if (!(parts.get(companyId) ?? []).includes('email')) continue;
    const lostAt = Date.parse(startedIso);
    const sent = await db.from('audit_log').select('after').eq('company_id', companyId).eq('event', REMINDER_EVENT).gte('created_at', startedIso);
    if (sent.error) { console.error('[connection-reminders]', { code: 'reminders-read-failed' }); continue; }
    const steps = ((sent.data ?? []) as { after: Record<string, unknown> | null }[])
      .filter(r => r.after?.['series'] === startedIso && typeof r.after?.['step'] === 'number').map(r => r.after!['step'] as number);
    const step = dueStep(lostAt, steps, now);
    if (step === null) continue;

    // Checked at send time: the connection, a deliberate disconnect, the company and its owners.
    const [conn, disconnected, company, owners] = await Promise.all([
      db.from('email_connections').select('status,email').eq('company_id', companyId).maybeSingle(),
      db.from('audit_log').select('id', { count: 'exact', head: true }).eq('company_id', companyId).eq('event', DISCONNECT_EVENT).gte('created_at', startedIso),
      db.from('companies').select('name,active').eq('id', companyId).maybeSingle(),
      db.from('company_members').select('user_id').eq('company_id', companyId).eq('role', 'ägare').order('user_id', { ascending: true }),
    ]);
    if (conn.error || disconnected.error || company.error || owners.error) { console.error('[connection-reminders]', { code: 'check-read-failed' }); continue; }
    const ownerRows = ((owners.data ?? []) as { user_id: string }[]).slice(0, MAX_RECIPIENTS);
    const why = stopReason({
      connection: conn.data as { status: string } | null,
      disconnectedSince: (disconnected.count ?? 0) > 0,
      company: company.data as { active?: boolean | null } | null,
      owners: ownerRows.length,
    });
    if (why) { stop(why); continue; }
    const emails = await userEmails(ownerRows.map(o => o.user_id));
    const seen = new Set<string>();
    const recipients = ownerRows.flatMap((o, i) => {
      const to = emails[i];
      if (!to || to === system || seen.has(to)) return [];
      seen.add(to);
      return [{ to, userId: o.user_id }];
    });
    if (!recipients.length) { stop('no_owner'); continue; }

    // Claim the step before sending. With the unique index a second claim of the same step fails (23505): another run
    // has it. Without the index (SQL not applied yet) the daily schedule is the only guard.
    const after = { series: startedIso, step, transport: 'resend' };
    const claim = await db.from('audit_log').insert({ company_id: companyId, event: REMINDER_EVENT, after }).select('id').maybeSingle();
    if (claim.error) {
      if ((claim.error as { code?: string }).code !== '23505') console.error('[connection-reminders]', { code: 'claim-failed' });
      continue;
    }
    const claimId = (claim.data as { id?: string } | null)?.id ?? null;
    const mailbox = String((conn.data as { email?: unknown } | null)?.email ?? '');
    const mail = reminderMail({ step, days: elapsedDays(lostAt, now), mailbox, companyName: (company.data as { name?: string } | null)?.name, reconnectUrl: `${url}/kanaler` });
    const card = { ...mail.card, appUrl: url };
    let mails = 0;
    for (const r of recipients) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          // The key names the user, never a position in the list, so a changed member order sends no duplicate.
          await send({ to: r.to, subject: mail.subject, html: cardMailHtml(card), text: cardMailText(card), idempotencyKey: `reconnect-reminder:${companyId}:${Math.floor(lostAt / 60_000)}:${step}:${r.userId}` });
          mails++;
          break;
        } catch (e) {
          // 409: the same key was already accepted by Resend.
          if (e instanceof Error && e.message === 'resend_409') { mails++; break; }
          console.error('[connection-reminders]', { code: 'send-failed', attempt, reason: e instanceof Error ? e.message.slice(0, 40) : 'unknown' });
        }
      }
    }
    if (!claimId) { result.mails += mails; if (mails) result.reminders++; continue; }
    if (!mails) {
      // Nobody got it: give the step back so the next daily run tries again.
      const undo = await db.from('audit_log').delete().eq('id', claimId);
      if (undo.error) console.error('[connection-reminders]', { code: 'release-failed' });
      continue;
    }
    result.reminders++;
    result.mails += mails;
    const counted = await db.from('audit_log').update({ after: { ...after, mails } }).eq('id', claimId);
    if (counted.error) console.warn('[connection-reminders]', { code: 'count-failed' });
  }
  return result;
}
