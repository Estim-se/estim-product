// Inbox notifications for every channel (flag INBOX_NOTIFY): one scheduled run. Reads the last hour of customer
// messages, waits for each thread's AI job, records every handled message in inbox_notices before sending, and mails
// each company's users at most once per run through Resend. It reads only our own database and never changes
// threads, messages, drafts or jobs; the email pipeline's own notice is left as it is and counts as already sent.
import type { SupabaseClient } from '@supabase/supabase-js';
import { brandedEmailHtml } from '../../supabase/functions/_shared/notify-layout';
import {
  NOTIFY_CHANNELS,
  WINDOW_MS,
  decideThread,
  isNoticeKind,
  noticeCopy,
  noticeText,
  type NoticeItem,
  type ThreadOutcome,
} from './inbox-notify';
import { isResendEnabled, parseResendFromAddress, sendResendSystemEmail, type SystemEmailInput } from './resend.server';

type Env = Record<string, string | undefined>;
// inbox_notices is an extension table outside the generated types.
type Db = SupabaseClient;

export interface InboxNotifyDeps {
  db: Db;
  env?: Env;
  now?: () => number;
  send?: (input: SystemEmailInput) => Promise<string>;
  /** Login addresses of the given users; defaults to the Auth admin API. */
  userEmails?: (userIds: string[]) => Promise<string[]>;
}

export interface InboxNotifyResult {
  ready: boolean;
  reason?: 'resend_off' | 'table_missing' | 'read_failed';
  /** Threads that got a notice, mails sent, and messages recorded without a notice (covered or answered). */
  notified: number;
  mails: number;
  recorded: number;
}

const RETENTION_MS = 30 * 24 * 60 * 60_000;
const MAX_MESSAGES = 500;
const MAX_RECIPIENTS = 20;
const NOTICE_EVENT = 'Notis skickad';
const UNVERIFIED_EVENT = 'Overifierad avsändare';

type Msg = { id: string; company_id: string; thread_id: string; channel: string; created_at: string; provider_message_id: string | null };
type Audit = { company_id: string; event: string; created_at: string; after: Record<string, unknown> | null };

const ms = (iso: string) => new Date(iso).getTime();
const missingTable = (e: { code?: string } | null) => e?.code === '42P01' || e?.code === 'PGRST205';

function appUrl(env: Env): string {
  const configured = (env['APP_URL'] ?? '').trim().replace(/\/+$/, '');
  return /^https:\/\/[^\s/]+$/i.test(configured) ? configured : 'https://app.estim.se';
}

function hourlyCap(env: Env): number {
  const n = Number(env['NOTIFY_HOURLY_CAP']);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 20;
}

function defaultUserEmails(db: Db) {
  return async (userIds: string[]) => {
    const emails: string[] = [];
    for (const id of userIds.slice(0, MAX_RECIPIENTS)) {
      try {
        // one broken account must not stop the others
        const u = await db.auth.admin.getUserById(id);
        const e = u.data.user?.email?.trim().toLowerCase();
        if (e) emails.push(e);
      } catch {
        console.error('[inbox-notify]', { code: 'member-read-failed' });
      }
    }
    return emails;
  };
}

export async function runInboxNotify(deps: InboxNotifyDeps): Promise<InboxNotifyResult> {
  const { db } = deps;
  const env = deps.env ?? process.env;
  const now = (deps.now ?? Date.now)();
  const send = deps.send ?? ((input: SystemEmailInput) => sendResendSystemEmail(input, env));
  const userEmails = deps.userEmails ?? defaultUserEmails(db);
  const result: InboxNotifyResult = { ready: true, notified: 0, mails: 0, recorded: 0 };

  if (!isResendEnabled(env)) return { ...result, ready: false, reason: 'resend_off' };

  // Retention: handled-message rows are kept 30 days. Also tells us whether the SQL is applied.
  const cleaned = await db.from('inbox_notices').delete().lt('created_at', new Date(now - RETENTION_MS).toISOString());
  if (cleaned.error) return { ...result, ready: false, reason: missingTable(cleaned.error) ? 'table_missing' : 'read_failed' };

  // 1. Customer messages from the last hour in the notified channels, minus those already handled.
  const recent = await db.from('messages')
    .select('id,company_id,thread_id,channel,created_at,provider_message_id')
    .eq('from', 'kund').in('channel', [...NOTIFY_CHANNELS])
    .gte('created_at', new Date(now - WINDOW_MS).toISOString())
    .order('created_at', { ascending: true }).limit(MAX_MESSAGES);
  if (recent.error) return { ...result, ready: false, reason: 'read_failed' };
  const candidates = (recent.data ?? []) as Msg[];
  if (!candidates.length) return result;

  const handled = await db.from('inbox_notices').select('message_id').in('message_id', candidates.map(m => m.id));
  if (handled.error) return { ...result, ready: false, reason: 'read_failed' };
  const done = new Set(((handled.data ?? []) as { message_id: string }[]).map(r => r.message_id));
  const byThread = new Map<string, Msg[]>();
  for (const m of candidates) {
    if (done.has(m.id)) continue;
    byThread.set(m.thread_id, [...(byThread.get(m.thread_id) ?? []), m]);
  }
  if (!byThread.size) return result;

  // 2. What we need to decide: thread, draft, AI job of the newest message, later replies and audit events.
  const threadIds = [...byThread.keys()];
  const newest = new Map([...byThread].map(([t, list]) => [t, list[list.length - 1]!]));
  const oldestIso = [...byThread.values()].map(l => l[0]!.created_at).sort()[0]!;
  const companyIds = [...new Set(candidates.map(m => m.company_id))];

  const [threads, drafts, jobs, replies, audits] = await Promise.all([
    db.from('threads').select('id,company_id,pending_sender').in('id', threadIds),
    db.from('drafts').select('thread_id,text').in('thread_id', threadIds),
    db.from('ai_jobs').select('incoming_message_id,state,updated_at').in('incoming_message_id', [...newest.values()].map(m => m.id)),
    db.from('messages').select('thread_id,created_at').in('thread_id', threadIds).neq('from', 'kund').gte('created_at', oldestIso),
    db.from('audit_log').select('company_id,event,created_at,after').in('company_id', companyIds)
      .in('event', [NOTICE_EVENT, UNVERIFIED_EVENT]).gte('created_at', new Date(ms(oldestIso) - 60_000).toISOString()),
  ]);
  if (threads.error || drafts.error || jobs.error || replies.error || audits.error) return { ...result, ready: false, reason: 'read_failed' };

  const threadRow = new Map(((threads.data ?? []) as { id: string; company_id: string; pending_sender: unknown }[]).map(t => [t.id, t]));
  const draftText = new Map(((drafts.data ?? []) as { thread_id: string; text: string | null }[]).map(d => [d.thread_id, d.text ?? '']));
  const jobOf = new Map(((jobs.data ?? []) as { incoming_message_id: string; state: string; updated_at: string }[])
    .map(j => [j.incoming_message_id, { state: j.state, updatedAt: ms(j.updated_at) }]));
  const replyList = (replies.data ?? []) as { thread_id: string; created_at: string }[];
  const auditList = (audits.data ?? []) as Audit[];

  // 3. Decide per thread. A thread belongs to the company that owns it (never taken from the message alone).
  const decided: { threadId: string; companyId: string; channel: string; outcome: ThreadOutcome; messages: Msg[] }[] = [];
  for (const [threadId, list] of byThread) {
    const thread = threadRow.get(threadId);
    if (!thread || list.some(m => m.company_id !== thread.company_id)) continue;
    const oldestAt = ms(list[0]!.created_at), newestMsg = list[list.length - 1]!, newestAt = ms(newestMsg.created_at);
    const providerIds = new Set(list.map(m => m.provider_message_id).filter(Boolean));
    const threadAudits = auditList.filter(a => a.company_id === thread.company_id && a.after?.['thread_id'] === threadId);
    const outcome = decideThread({
      oldestAt,
      newestAt,
      job: jobOf.get(newestMsg.id) ?? null,
      draftText: draftText.get(threadId) ?? '',
      needsReview: thread.pending_sender != null
        || threadAudits.some(a => a.event === UNVERIFIED_EVENT && providerIds.has(a.after?.['provider_message_id'] as string)),
      notifiedSince: threadAudits.some(a => a.event === NOTICE_EVENT && a.after?.['source'] !== 'inbox_notify' && ms(a.created_at) >= oldestAt),
      answeredSince: replyList.some(r => r.thread_id === threadId && ms(r.created_at) > newestAt),
    }, now);
    if (outcome) decided.push({ threadId, companyId: thread.company_id, channel: newestMsg.channel, outcome, messages: list });
  }

  // 4. Per company: respect the hourly cap (shared with the email pipeline), claim, then send one mail.
  const cap = hourlyCap(env);
  const hourAgo = new Date(now - 3_600_000).toISOString();
  for (const companyId of new Set(decided.map(d => d.companyId))) {
    const mine = decided.filter(d => d.companyId === companyId);
    const silent = mine.filter(d => !isNoticeKind(d.outcome));
    let notices = mine.filter(d => isNoticeKind(d.outcome));
    if (notices.length) {
      const lastHour = await db.from('audit_log').select('id', { count: 'exact', head: true })
        .eq('company_id', companyId).eq('event', NOTICE_EVENT).gte('created_at', hourAgo);
      if (lastHour.error) notices = [];
      else notices = notices.slice(0, Math.max(0, cap - (lastHour.count ?? 0)));
      if (!notices.length) console.info('[inbox-notify]', { code: 'hourly-cap' });
    }

    // Claim before sending: a message another run already recorded is not sent again.
    const rows = [...silent, ...notices].flatMap(d => d.messages.map(m => ({ company_id: companyId, thread_id: d.threadId, message_id: m.id, kind: d.outcome })));
    if (!rows.length) continue;
    const claim = await db.from('inbox_notices').upsert(rows, { onConflict: 'message_id', ignoreDuplicates: true }).select('message_id');
    if (claim.error) { console.error('[inbox-notify]', { code: 'claim-failed' }); continue; }
    const claimed = new Set(((claim.data ?? []) as { message_id: string }[]).map(r => r.message_id));
    result.recorded += silent.reduce((n, d) => n + d.messages.filter(m => claimed.has(m.id)).length, 0);
    const toSend = notices.filter(d => d.messages.some(m => claimed.has(m.id)));
    if (!toSend.length) continue;

    const [company, members] = await Promise.all([
      db.from('companies').select('name').eq('id', companyId).maybeSingle(),
      db.from('company_members').select('user_id').eq('company_id', companyId),
    ]);
    if (members.error) { console.error('[inbox-notify]', { code: 'members-read-failed' }); continue; }
    const system = parseResendFromAddress(env['RESEND_FROM']);
    const recipients = [...new Set(await userEmails(((members.data ?? []) as { user_id: string }[]).map(m => m.user_id)))]
      .filter(e => e !== system).slice(0, MAX_RECIPIENTS);

    for (const d of toSend) {
      const audit = await db.from('audit_log').insert({
        company_id: companyId, event: NOTICE_EVENT,
        after: { thread_id: d.threadId, key: `inbox:${d.messages[0]!.id}`, transport: 'resend', source: 'inbox_notify', kind: d.outcome },
      });
      if (audit.error) console.error('[inbox-notify]', { code: 'audit-failed' });
    }
    result.notified += toSend.length;
    if (!recipients.length) continue;

    const items: NoticeItem[] = toSend.map(d => ({ kind: d.outcome as NoticeItem['kind'], channel: d.channel }));
    const url = appUrl(env);
    const copy = noticeCopy(items, (company.data as { name?: string } | null)?.name, url);
    const html = brandedEmailHtml({ preheader: copy.preheader, iconEntity: '&#9993;&#65038;', heading: copy.heading, paragraphs: copy.paragraphs, button: copy.button, footer: copy.footer, appUrl: url });
    const key = `inbox:${companyId}:${toSend[0]!.messages[0]!.id}`;
    for (const [i, to] of recipients.entries()) {
      try {
        await send({ to, subject: copy.subject, html, text: noticeText(copy), idempotencyKey: `${key}:${i}` });
        result.mails++;
      } catch (e) {
        console.error('[inbox-notify]', { code: 'send-failed', reason: e instanceof Error ? e.message.slice(0, 40) : 'unknown' });
      }
    }
  }
  return result;
}
