// Inbox notifications for every channel (flag INBOX_NOTIFY): one scheduled run. Records a heartbeat (while it is
// fresh the email pipeline sends no notice of its own, so each message gets one mail), reads the last hour of customer
// messages, waits for each conversation's AI job, records every handled message in inbox_notices before sending, and
// mails the company's users one mail per conversation through Resend. It never changes threads, messages, drafts or
// jobs.
//
// IP_NOTIFY_RULES (test mode, parts email and whatsapp by the thread's channel; off by default): a mail only when a
// person is needed (decideThreadRules in inbox-notify.ts), plus a flood digest, coalescing, a lock per conversation,
// retries per recipient and an audit entry only after a mail went out. While IP_NOTIFY_RULES is live for email the
// heartbeat is written after a successful run, a failing worker alerts OPS_ALERT_EMAIL, and after an outage each company
// gets one catch-up mail; while it is live for every channel the candidates are read by estim_inbox_notify_candidates
// (docs/inbox/inbox-notify-rules.sql). With the flag off every read and mail is exactly as before.
import type { SupabaseClient } from '@supabase/supabase-js';
import { cardMailHtml, cardMailText } from './email-card';
import {
  COALESCE_MS,
  FLOOD_WARNING,
  HEARTBEAT_FRESH_MS,
  NOTIFY_CHANNELS,
  TRIAGE_OTHER_KEPT_WARNING,
  WINDOW_MS,
  catchUpMail,
  decideConversation,
  floodMail,
  isNoticeKind,
  noticeMail,
  questionRound,
  reviewOf,
  storedKind,
  unansweredQuestions,
  type ConversationCase,
  type FloodDigest,
  type FloodRow,
  type NoticeContent,
  type NoticeKind,
  type NoticeMail,
  type QuoteLine,
  type RuleFacts,
  type ThreadFacts,
  type ThreadOutcome,
} from './inbox-notify';
import { missingPriceItems, priceGapNames, priceGapOn } from '../../supabase/functions/_shared/price-gap';
import { REPLY_NEEDED_FIELD } from '../../supabase/functions/_shared/thanks-only';
import { priceChoiceNames, quoteKeepEditsOn } from '../../supabase/functions/_shared/quote-merge';
import { hasCaseChoiceWait } from '../../supabase/functions/_shared/case-reply';
import { jobAskNames } from '../../supabase/functions/_shared/job-bank';
import { channelOn, flagParts, partSecretStates } from '../../supabase/functions/_shared/feature-flag';
import { featureChannelsPerCompany, featurePerCompany } from './test-company.server';
import { priceChoiceRows } from './price-choice';
import { autoReplyModes, modeFor, pendingAutoReplies, type AutoReplyMode, type PendingAutoReply } from './pending-auto-reply.server';
import { isResendEnabled, parseResendFromAddress, sendResendSystemEmail, type SystemEmailInput } from './resend.server';

type Env = Record<string, string | undefined>;
// inbox_notices and inbox_notify_heartbeat are extension tables outside the generated types.
type Db = SupabaseClient;

export interface InboxNotifyDeps {
  db: Db;
  env?: Env;
  now?: () => number;
  send?: (input: SystemEmailInput) => Promise<string>;
  /** Login address of each user, in the same order (null when unknown); defaults to the Auth admin API. */
  userEmails?: (userIds: string[]) => Promise<(string | null)[]>;
}

export interface InboxNotifyResult {
  ready: boolean;
  reason?: 'resend_off' | 'table_missing' | 'read_failed';
  /** Conversations that got a notice, mails sent, and messages recorded without a notice (covered or answered). */
  notified: number;
  mails: number;
  recorded: number;
}

const RETENTION_MS = 30 * 24 * 60 * 60_000;
const MAX_MESSAGES = 500;
const MAX_RECIPIENTS = 20;
const NOTICE_EVENT = 'Notis skickad';
const UNVERIFIED_EVENT = 'Overifierad avsändare';
// IP_NOTIFY_RULES: the flood digest and the catch-up mail have their own events, so they never count against the
// hourly cap of ordinary notices.
const FLOOD_EVENT = 'Flodnotis skickad';
const CATCH_UP_EVENT = 'Notiser i efterhand skickade';
/** At most one flood digest per company this often; under an hour, so its messages are still in the window. */
const FLOOD_EVERY_MS = 55 * 60_000;
/** After an outage the catch-up looks back at most this far. */
const CATCH_UP_MAX_MS = 24 * 60 * 60_000;
const LOCK_SECONDS = 120;
const OPS_EVERY_MS = 15 * 60_000;
const missingFunction = (e: { code?: string } | null) => e?.code === 'PGRST202' || e?.code === '42883';
const ownersFirst = <T extends { role: string }>(rows: readonly T[]) =>
  [...rows.filter(r => r.role === 'ägare'), ...rows.filter(r => r.role !== 'ägare')];
const attachesQuote = (attachments: unknown) => Array.isArray(attachments) && attachments.some(a => typeof a === 'string' && a.startsWith('Offert'));

/** PERSON_DRAFT_KEEP: the box the AI's held suggestion waits on, from the hold's warnings. */
function holdBoxOf(warnings: unknown): RuleFacts['holdBox'] {
  if (!Array.isArray(warnings)) return null;
  if (jobAskNames(warnings).length) return 'job_ask';
  if (priceGapNames(warnings).length) return 'price_gap';
  if (priceChoiceNames(warnings).length) return 'price_choice';
  return null;
}

/** Sends one mail, retried once with the same idempotency key (Resend sends it at most once). */
async function sendWithRetry(send: (input: SystemEmailInput) => Promise<string>, input: SystemEmailInput): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await send(input);
      return true;
    } catch (e) {
      // Resend answers 409 when the same Idempotency-Key was already used (also with a changed body): the mail went.
      if (e instanceof Error && e.message === 'resend_409') return true;
      console.error('[inbox-notify]', { code: 'send-failed', attempt, reason: e instanceof Error ? e.message.slice(0, 40) : 'unknown' });
    }
  }
  return false;
}

/** IP_NOTIFY_RULES: an operations alert without customer data, at most once per OPS_EVERY_MS per kind. */
async function opsAlert(env: Env, now: number, send: (input: SystemEmailInput) => Promise<string>, kind: 'failing' | 'back', detail: string) {
  const to = parseResendFromAddress(env['OPS_ALERT_EMAIL']);
  if (!to) return;
  const title = kind === 'failing' ? 'Notisworkern misslyckas' : 'Notisworkern är igång igen';
  try {
    await send({ to, subject: `[estim drift] ${title}`, html: `<p><b>${title}</b></p><p>${detail}</p>`, text: `${title}\n\n${detail}`,
      idempotencyKey: `ops:inbox-notify:${kind}:${Math.floor(now / OPS_EVERY_MS)}` });
  } catch {
    console.error('[inbox-notify]', { code: 'ops-alert-failed' });
  }
}

type Msg = { id: string; company_id: string; thread_id: string; channel: string; created_at: string; provider_message_id: string | null; text: string | null };
type Audit = { company_id: string; event: string; created_at: string; after: Record<string, unknown> | null };
type ThreadRow = { id: string; company_id: string; customer_id: string | null; job: string | null; place: string | null; pending_sender: unknown; interpretation: unknown };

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

/** The first thing the AI was unsure about, else its first assumption. */
function checkOf(interpretation: unknown): string | null {
  const i = interpretation && typeof interpretation === 'object' ? interpretation as { unclear?: unknown; assumptions?: unknown } : null;
  const first = (v: unknown) => (Array.isArray(v) ? v.find(x => typeof x === 'string' && x.trim()) as string | undefined : undefined);
  return first(i?.unclear) ?? first(i?.assumptions) ?? null;
}

/** THANKS_NO_REPLY: interpret-request stored for exactly this message that no reply is needed. The field exists only
 * while that flag was on, so nothing has to be read or switched here. */
function noReplyNeeded(interpretation: unknown, messageId: string): boolean {
  const answer = interpretation && typeof interpretation === 'object' ? (interpretation as Record<string, unknown>)[REPLY_NEEDED_FIELD] : null;
  return !!answer && typeof answer === 'object' && (answer as Record<string, unknown>)['needed'] === false && (answer as Record<string, unknown>)['message_id'] === messageId;
}

type CaseConvMap = { convKeyOf: Map<string, string>; membersOf: Map<string, string[]>; siblingThreadIds: string[] };

/**
 * CASES: reads case_conversations for the pending threads whose (company, channel) has CASES on, plus all sibling
 * thread IDs of those conversations so replies/notices on sibling cases are seen. Zero reads when no pending thread is
 * covered by CASES; missing table (SQL not applied) or failed read falls back cleanly to per-thread behaviour.
 */
async function loadCaseConversations(
  db: Db,
  pending: readonly { companyId: string; threadId: string }[],
  allPendingThreadIds: ReadonlySet<string>,
): Promise<CaseConvMap> {
  const convKeyOf = new Map<string, string>();
  const membersOf = new Map<string, string[]>();
  const siblingThreadIds: string[] = [];
  if (!pending.length) return { convKeyOf, membersOf, siblingThreadIds };
  const companyIds = [...new Set(pending.map(p => p.companyId))];
  const threadIds = [...new Set(pending.map(p => p.threadId))];
  const expectedCompany = new Map(pending.map(p => [p.threadId, p.companyId]));
  const first = await db.from('case_conversations')
    .select('thread_id,company_id,conversation_id')
    .in('company_id', companyIds)
    .in('thread_id', threadIds);
  if (first.error) {
    if (!missingTable(first.error)) console.warn('[inbox-notify]', { code: 'case-conversations-read-failed' });
    return { convKeyOf, membersOf, siblingThreadIds };
  }
  const matched = ((first.data ?? []) as { thread_id?: unknown; company_id?: unknown; conversation_id?: unknown }[])
    .filter((r): r is { thread_id: string; company_id: string; conversation_id: string } =>
      typeof r.thread_id === 'string' && typeof r.company_id === 'string' && typeof r.conversation_id === 'string'
      && expectedCompany.get(r.thread_id) === r.company_id);
  if (!matched.length) return { convKeyOf, membersOf, siblingThreadIds };

  const convCompanies = [...new Set(matched.map(r => r.company_id))];
  const convIds = [...new Set(matched.map(r => r.conversation_id))];
  const allRes = await db.from('case_conversations')
    .select('thread_id,company_id,conversation_id')
    .in('company_id', convCompanies)
    .in('conversation_id', convIds);
  const memberRows = (!allRes.error && Array.isArray(allRes.data))
    ? (allRes.data as { thread_id?: unknown; company_id?: unknown; conversation_id?: unknown }[])
      .filter((r): r is { thread_id: string; company_id: string; conversation_id: string } =>
        typeof r.thread_id === 'string' && typeof r.company_id === 'string' && typeof r.conversation_id === 'string')
    : matched;
  if (allRes.error && !missingTable(allRes.error)) console.warn('[inbox-notify]', { code: 'case-conversations-read-failed' });

  const matchedKeys = new Set(matched.map(r => `${r.company_id}:${r.conversation_id}`));
  for (const r of matched) convKeyOf.set(`${r.company_id}:${r.thread_id}`, `${r.company_id}:${r.conversation_id}`);
  const seenSiblings = new Set<string>();
  for (const r of memberRows) {
    const key = `${r.company_id}:${r.conversation_id}`;
    if (!matchedKeys.has(key)) continue;
    const list = membersOf.get(key) ?? [];
    if (!list.includes(r.thread_id)) list.push(r.thread_id);
    membersOf.set(key, list);
    if (!allPendingThreadIds.has(r.thread_id) && !seenSiblings.has(r.thread_id)) {
      seenSiblings.add(r.thread_id);
      siblingThreadIds.push(r.thread_id);
    }
  }
  return { convKeyOf, membersOf, siblingThreadIds };
}

interface RuleData {
  /** The rule threads with a customer message before their first pending one: not a new request. */
  earlier: Set<string>;
  /** PERSON_DRAFT_KEEP holds: the AI's held suggestion's warnings and when it was written. */
  holds: Map<string, { aiWarnings: unknown; aiAt: number | null }>;
  /** CASES: the choice rows of the rule conversations' cases. */
  choices: { thread_id: string; parent_thread_id: string | null; state: string; chosen_at: string | null }[];
  /** Pending automatic replies per thread, and each company's mode per channel part. */
  pending: Map<string, PendingAutoReply[]>;
  modes: Map<string, Map<string, AutoReplyMode>>;
}

/**
 * IP_NOTIFY_RULES: the extra reads for the conversations under the new rules. A failed read of earlier messages fails
 * the run (a new request must not be missed); a missing or failed hold, choice or queue read means "none".
 */
async function loadRuleData(
  db: Db,
  ruleThreadIds: readonly string[],
  firstPending: ReadonlyMap<string, string>,
  newest: ReadonlyMap<string, Msg>,
  caseConvs: CaseConvMap,
  casesOn: (companyId: string, channel: string) => boolean,
): Promise<RuleData | false> {
  const choiceIds = [...new Set(ruleThreadIds.flatMap(tid => {
    const m = newest.get(tid)!;
    if (!casesOn(m.company_id, m.channel)) return [];
    const key = caseConvs.convKeyOf.get(`${m.company_id}:${tid}`);
    return [tid, ...(key ? caseConvs.membersOf.get(key) ?? [] : [])];
  }))];
  // One head count per thread (a row read would be cut at the database's row limit and drop threads), ten at a time.
  const earlier = new Set<string>();
  for (let i = 0; i < ruleThreadIds.length; i += 10) {
    const chunk = ruleThreadIds.slice(i, i + 10);
    const counts = await Promise.all(chunk.map(tid => db.from('messages').select('id', { count: 'exact', head: true })
      .eq('thread_id', tid).eq('from', 'kund').lt('created_at', firstPending.get(tid)!)));
    for (const [j, c] of counts.entries()) {
      if (c.error) return false;
      if ((c.count ?? 0) > 0) earlier.add(chunk[j]!);
    }
  }
  const [holds, choices] = await Promise.all([
    db.from('draft_person_holds').select('thread_id,ai_warnings,ai_at').in('thread_id', [...ruleThreadIds]),
    choiceIds.length
      ? db.from('case_choices').select('thread_id,parent_thread_id,state,chosen_at').in('thread_id', choiceIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (holds.error && !missingTable(holds.error)) console.warn('[inbox-notify]', { code: 'holds-read-failed' });
  if (choices.error && !missingTable(choices.error)) console.warn('[inbox-notify]', { code: 'case-choices-read-failed' });
  const holdMap = new Map<string, { aiWarnings: unknown; aiAt: number | null }>();
  for (const h of (holds.error ? [] : holds.data ?? []) as { thread_id: string; ai_warnings: unknown; ai_at: string | null }[]) {
    holdMap.set(h.thread_id, { aiWarnings: h.ai_warnings, aiAt: h.ai_at ? ms(h.ai_at) : null });
  }
  const pending = new Map<string, PendingAutoReply[]>();
  const modes = new Map<string, Map<string, AutoReplyMode>>();
  for (const companyId of new Set(ruleThreadIds.map(tid => newest.get(tid)!.company_id))) {
    const ids = ruleThreadIds.filter(tid => newest.get(tid)!.company_id === companyId);
    const queued = await pendingAutoReplies(db, companyId, ids);
    if (queued.failed) console.warn('[inbox-notify]', { code: 'autoreply-queue-read-failed' });
    for (const [tid, list] of queued.byThread) pending.set(tid, list);
    if (queued.byThread.size) modes.set(companyId, await autoReplyModes(db, companyId));
  }
  return {
    earlier,
    holds: holdMap,
    choices: (choices.error ? [] : choices.data ?? []) as RuleData['choices'],
    pending,
    modes,
  };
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
        console.error('[inbox-notify]', { code: 'member-read-failed' });
        emails.push(null);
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

  // IP_NOTIFY_RULES, the parts of the run that cover every company (no company to ask): live for email moves the
  // heartbeat after a successful run (the email pipeline then keeps its own notice while the worker fails); live for
  // every channel reads the candidates in SQL. Not live: exactly as before.
  const states = partSecretStates(env['IP_NOTIFY_RULES'], flagParts('IP_NOTIFY_RULES'));
  const lateBeat = states['email'] === 'live';
  const sqlCandidates = Object.values(states).length > 0 && Object.values(states).every(s => s === 'live');
  if (!lateBeat) {
    // Heartbeat: only while this is fresh does the email pipeline leave its notice to us.
    const beat = await db.from('inbox_notify_heartbeat').upsert({ id: true, last_run_at: new Date(now).toISOString() });
    if (beat.error) return { ...result, ready: false, reason: missingTable(beat.error) ? 'table_missing' : 'read_failed' };
    return notifyRecent({ db, env, now, send, userEmails, sqlCandidates, lateBeat }, result);
  }

  const prev = await db.from('inbox_notify_heartbeat').select('last_run_at').eq('id', true).maybeSingle();
  if (prev.error) return { ...result, ready: false, reason: missingTable(prev.error) ? 'table_missing' : 'read_failed' };
  const prevAt = Date.parse(String((prev.data as { last_run_at?: unknown } | null)?.last_run_at ?? ''));
  const lastOk = Number.isFinite(prevAt) ? prevAt : null;
  const out = await notifyRecent({ db, env, now, send, userEmails, sqlCandidates, lateBeat }, result);
  const down = lastOk !== null && now - lastOk > HEARTBEAT_FRESH_MS;
  if (!out.ready) {
    // Repeated failures: the last successful run is older than the email pipeline's grace period.
    if (down) await opsAlert(env, now, send, 'failing', `Senaste lyckade körning: ${new Date(lastOk!).toISOString()}. Orsak: ${out.reason ?? 'okänd'}.`);
    return out;
  }
  const beat = await db.from('inbox_notify_heartbeat').upsert({ id: true, last_run_at: new Date(now).toISOString() });
  if (beat.error) return { ...out, ready: false, reason: 'read_failed' };
  if (down) await opsAlert(env, now, send, 'back', `Notisworkern var nere i ${Math.round((now - lastOk!) / 60_000)} minuter.`);
  // Every run, not only right after an outage: the catch-up finds what is still unrecorded, so a failed send or read
  // is tried again on the next run instead of being lost behind a fresh heartbeat.
  await catchUp({ db, env, now, send, userEmails, sqlCandidates, lateBeat }, out);
  return out;
}

type Recipient = { to: string; role: string; userId: string };

interface RunCtx {
  db: Db;
  env: Env;
  now: number;
  send: (input: SystemEmailInput) => Promise<string>;
  userEmails: (userIds: string[]) => Promise<(string | null)[]>;
  sqlCandidates: boolean;
  /** IP_NOTIFY_RULES live for email: the heartbeat is written after a successful run. */
  lateBeat: boolean;
}

/** The members to mail: owners first (IP_NOTIFY_RULES) or in today's order; the system address and doubles left out. */
async function recipientsOf(ctx: RunCtx, memberRows: readonly { user_id: string; role: string }[], rulesOrder: boolean) {
  const system = parseResendFromAddress(ctx.env['RESEND_FROM']);
  const rows = (rulesOrder ? ownersFirst(memberRows) : memberRows).slice(0, MAX_RECIPIENTS);
  const emails = await ctx.userEmails(rows.map(m => m.user_id));
  const seen = new Set<string>();
  return rows.flatMap((m, i) => {
    const to = emails[i];
    if (!to || to === system || seen.has(to)) return [];
    seen.add(to);
    return [{ to, role: m.role, userId: m.user_id }];
  });
}

/**
 * IP_NOTIFY_RULES (plan C1.6): customer messages of the last day that left the window without being recorded (the
 * worker was down, or a send or read failed). WhatsApp (part whatsapp) and forms (part email: they arrive like mail
 * and have no notice of their own) get one mail per company and at most one an hour; email itself is left out, because
 * the email pipeline sends its own notice while the heartbeat is stale. The messages are recorded only after a mail
 * went out, so a failure is tried again on the next run.
 */
async function catchUp(ctx: RunCtx, result: InboxNotifyResult): Promise<void> {
  const { db, now } = ctx;
  // Never before the worker's oldest recorded message: messages from before it ran (or before the flag went live)
  // were never its to notify, so turning the flag on sends no catch-up mail for them.
  const first = await db.from('inbox_notices').select('created_at').order('created_at', { ascending: true }).limit(1).maybeSingle();
  const firstAt = Date.parse(String((first.data as { created_at?: unknown } | null)?.created_at ?? ''));
  if (first.error || !Number.isFinite(firstAt)) return;
  const from = new Date(Math.max(now - CATCH_UP_MAX_MS, firstAt)).toISOString();
  const to = new Date(now - WINDOW_MS).toISOString();
  const missed = await db.from('messages').select('id,company_id,thread_id,channel')
    .eq('from', 'kund').in('channel', ['wa', 'form']).gte('created_at', from).lt('created_at', to)
    .order('created_at', { ascending: false }).limit(MAX_MESSAGES);
  if (missed.error || !(missed.data ?? []).length) return;
  const rows = (missed.data ?? []) as Pick<Msg, 'id' | 'company_id' | 'thread_id' | 'channel'>[];
  const handled = await db.from('inbox_notices').select('message_id').in('message_id', rows.map(m => m.id));
  if (handled.error) return;
  const done = new Set(((handled.data ?? []) as { message_id: string }[]).map(r => r.message_id));
  const open = rows.filter(m => !done.has(m.id));
  if (!open.length) return;
  const companyIds = [...new Set(open.map(m => m.company_id))];
  const parts = await featureChannelsPerCompany(db, companyIds, 'IP_NOTIFY_RULES', ctx.env);
  const url = appUrl(ctx.env);
  for (const companyId of companyIds) {
    const list = parts.get(companyId) ?? [];
    const mine = open.filter(m => m.company_id === companyId && (m.channel === 'form' ? list.includes('email') : channelOn(list, m.channel)));
    if (!mine.length) continue;
    const recent = await db.from('audit_log').select('id', { count: 'exact', head: true })
      .eq('company_id', companyId).eq('event', CATCH_UP_EVENT).gte('created_at', new Date(now - 3_600_000).toISOString());
    if (recent.error || (recent.count ?? 0) > 0) continue; // at most one catch-up mail an hour; the rest waits for it
    // Company and members first, the mail next, the claim last: a failed read or send leaves the messages for the
    // next run's catch-up instead of recording them as handled.
    const [company, members] = await Promise.all([
      db.from('companies').select('name,active').eq('id', companyId).maybeSingle(),
      db.from('company_members').select('user_id,role').eq('company_id', companyId),
    ]);
    const firm = company.data as { name?: string; active?: boolean } | null;
    if (members.error || company.error || firm?.active === false) continue;
    const recipients = await recipientsOf(ctx, (members.data ?? []) as { user_id: string; role: string }[], true);
    let sent = 0;
    for (const r of recipients) {
      const mail = catchUpMail(mine.length, { companyName: firm?.name, role: r.role, inboxUrl: `${url}/inkorg` });
      const card = { ...mail.card, appUrl: url };
      if (await sendWithRetry(ctx.send, { to: r.to, subject: mail.subject, html: cardMailHtml(card), text: cardMailText(card), idempotencyKey: `catchup:${companyId}:${mine[0]!.id}:${r.userId}` })) sent++;
    }
    if (!sent) continue;
    result.mails += sent;
    const claim = await db.from('inbox_notices').upsert(
      mine.map(m => ({ company_id: companyId, thread_id: m.thread_id, message_id: m.id, kind: 'covered' })),
      { onConflict: 'message_id', ignoreDuplicates: true }).select('message_id');
    if (claim.error) console.error('[inbox-notify]', { code: 'catch-up-claim-failed' });
    else result.recorded += ((claim.data ?? []) as { message_id: string }[]).length;
    await db.from('audit_log').insert({ company_id: companyId, event: CATCH_UP_EVENT, after: { count: mine.length, source: 'inbox_notify' } });
  }
}

async function notifyRecent(ctx: RunCtx, result: InboxNotifyResult): Promise<InboxNotifyResult> {
  const { db, env, now, send, userEmails } = ctx;

  // 1. Customer messages from the last hour in the notified channels, minus those already handled.
  // IP_NOTIFY_RULES live for every channel: filtered in SQL, newest first and fair across companies (plan C1.5); a
  // missing function keeps today's read.
  let candidates: Msg[] | null = null;
  if (ctx.sqlCandidates) {
    const rpc = await db.rpc('estim_inbox_notify_candidates', {
      p_since: new Date(now - WINDOW_MS).toISOString(), p_channels: [...NOTIFY_CHANNELS], p_per_company: 100, p_limit: MAX_MESSAGES,
    });
    if (!rpc.error) candidates = ((rpc.data ?? []) as Msg[]).sort((a, b) => ms(a.created_at) - ms(b.created_at) || a.id.localeCompare(b.id));
    else if (!missingFunction(rpc.error)) return { ...result, ready: false, reason: 'read_failed' };
  }
  if (!candidates) {
    const recent = await db.from('messages')
      .select('id,company_id,thread_id,channel,created_at,provider_message_id,text')
      .eq('from', 'kund').in('channel', [...NOTIFY_CHANNELS])
      .gte('created_at', new Date(now - WINDOW_MS).toISOString())
      .order('created_at', { ascending: true }).limit(MAX_MESSAGES);
    if (recent.error) return { ...result, ready: false, reason: 'read_failed' };
    candidates = (recent.data ?? []) as Msg[];
  }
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

  // 2. What we need to decide: conversation, draft, AI job of the newest message, later replies and audit events.
  const threadIds = [...byThread.keys()];
  const newest = new Map([...byThread].map(([t, list]) => [t, list[list.length - 1]!]));
  const firsts = [...byThread.values()].map(l => l[0]!.created_at).sort();
  const oldestIso = firsts[0]!, latestFirstIso = firsts[firsts.length - 1]!;
  const companyIds = [...new Set(candidates.map(m => m.company_id))];

  // PRICE_GAP_BOX (channel list, empty by default): only then are the draft's warnings read, to tell a price box from
  // an ordinary empty draft. QUOTE_KEEP_EDITS: the same, to tell a price choice box from an ordinary empty draft.
  // CASES: the same, to tell a waiting case-choice box and to group cases of one conversation into one notice mail. Per
  // company: the live channels, plus those ticked on the page "Tester" (one read, only while TEST_COMPANY is on and a
  // channel is left to the page). Unset: the reads below are exactly as before.
  // PRICE_NOTICE_SHORT (test mode): the companies whose price notices get the short heading; no read while it is off.
  const [gapByCompany, choiceByCompany, casesByCompany, shortHeading, priceFirst] = await Promise.all([
    featureChannelsPerCompany(db, companyIds, 'PRICE_GAP_BOX', env),
    featureChannelsPerCompany(db, companyIds, 'QUOTE_KEEP_EDITS', env),
    featureChannelsPerCompany(db, companyIds, 'CASES', env),
    featurePerCompany(db, companyIds, 'PRICE_NOTICE_SHORT', env),
    // PRICE_NOTICE_FIRST (test mode): the missing prices and their button come before the customer's message.
    featurePerCompany(db, companyIds, 'PRICE_NOTICE_FIRST', env),
  ]);
  const casesOn = (companyId: string, channel: string) => channelOn(casesByCompany.get(companyId) ?? [], channel);
  // QUESTION_NOTICE (test mode, per channel): the draft notice of a question round. Only while it is on for some
  // company are QUESTIONS_FIRST and QUESTION_LIST read too; a channel counts when one of them covers it as well.
  const questionNotice = await featureChannelsPerCompany(db, companyIds, 'QUESTION_NOTICE', env);
  const anyQuestionNotice = [...questionNotice.values()].some(list => list.length > 0);
  const [askFirstBy, askListBy] = anyQuestionNotice
    ? await Promise.all([featureChannelsPerCompany(db, companyIds, 'QUESTIONS_FIRST', env), featureChannelsPerCompany(db, companyIds, 'QUESTION_LIST', env)])
    : [new Map<string, never[]>(), new Map<string, never[]>()];
  const questionNoticeOn = (companyId: string, channel: string) => channelOn(questionNotice.get(companyId) ?? [], channel)
    && (channelOn(askFirstBy.get(companyId) ?? [], channel) || channelOn(askListBy.get(companyId) ?? [], channel));

  const casePending = threadIds.flatMap(tid => {
    const m = newest.get(tid)!;
    return casesOn(m.company_id, m.channel) ? [{ companyId: m.company_id, threadId: tid }] : [];
  });
  const anyBox = casePending.length > 0 || [...gapByCompany.values(), ...choiceByCompany.values()].some(list => list.length > 0);
  // IP_NOTIFY_RULES (test mode, per channel): the conversations decided by the new rules. Only while it covers one of
  // them are the extra columns and tables below read; otherwise every read is exactly as before.
  const rulesBy = await featureChannelsPerCompany(db, companyIds, 'IP_NOTIFY_RULES', env);
  const rulesOn = (companyId: string, channel: string) => channelOn(rulesBy.get(companyId) ?? [], channel);
  const ruleThreadIds = threadIds.filter(tid => rulesOn(newest.get(tid)!.company_id, newest.get(tid)!.channel));
  const anyRules = ruleThreadIds.length > 0;
  const caseConvs = await loadCaseConversations(db, casePending, new Set(threadIds));
  const replyThreadIds = caseConvs.siblingThreadIds.length ? [...new Set([...threadIds, ...caseConvs.siblingThreadIds])] : threadIds;
  // The conversation key a thread is decided and mailed under (CASES groups the cases of one conversation).
  const groupKeyOf = (companyId: string, channel: string, threadId: string) =>
    (casesOn(companyId, channel) ? caseConvs.convKeyOf.get(`${companyId}:${threadId}`) : undefined) ?? `t:${companyId}:${threadId}`;
  // IP_NOTIFY_RULES (plan C2.3): one lock per conversation, taken before the conversation is read and decided, so an
  // overlapping run neither decides on stale audit rows nor mails it twice. The SQL not applied yet: no lock, as today.
  // A run slower than LOCK_SECONDS can lose its lock; the claims in inbox_notices still prevent a second mail.
  const lockToken = crypto.randomUUID();
  const lockKeys = [...new Set(ruleThreadIds.map(tid => groupKeyOf(newest.get(tid)!.company_id, newest.get(tid)!.channel, tid)))];
  const lockedOut = new Set<string>();
  if (lockKeys.length) {
    const locked = await db.rpc('estim_inbox_notify_lock', { p_keys: lockKeys, p_seconds: LOCK_SECONDS, p_token: lockToken });
    if (!locked.error) {
      const got = new Set(((locked.data ?? []) as unknown[]).map(k => (typeof k === 'string' ? k : Object.values(k as object)[0] as string)));
      for (const k of lockKeys) if (!got.has(k)) lockedOut.add(k);
    } else if (!missingFunction(locked.error)) {
      console.error('[inbox-notify]', { code: 'lock-failed' });
      // Live for email (heartbeat written after the run): fail the run, so the heartbeat does not move, the email
      // pipeline keeps its own notice and operations are alerted. Otherwise the heartbeat was already written, and
      // failing would silence every company: only the rule conversations wait for the next run.
      if (ctx.lateBeat) return { ...result, ready: false, reason: 'read_failed' };
      for (const k of lockKeys) lockedOut.add(k);
    }
  }
  try {
  const auditSince = anyRules ? Math.min(ms(oldestIso) - 60_000, now - COALESCE_MS) : ms(oldestIso) - 60_000;
  const [threads, drafts, jobs, replies, audits] = await Promise.all([
    db.from('threads').select('id,company_id,customer_id,job,place,pending_sender,interpretation').in('id', threadIds),
    db.from('drafts').select(anyRules ? 'thread_id,text,warnings,edited,attachments,updated_at' : anyBox ? 'thread_id,text,warnings,edited' : 'thread_id,text').in('thread_id', threadIds),
    db.from('ai_jobs').select('incoming_message_id,state,updated_at').in('incoming_message_id', [...newest.values()].map(m => m.id)),
    db.from('messages').select(anyRules ? 'thread_id,created_at,from,delivery_status,text' : 'thread_id,created_at').in('thread_id', replyThreadIds).in('from', ['vv', 'ai']).gte('created_at', oldestIso),
    db.from('audit_log').select('company_id,event,created_at,after').in('company_id', companyIds)
      .in('event', [NOTICE_EVENT, UNVERIFIED_EVENT]).gte('created_at', new Date(auditSince).toISOString()),
  ]);
  if (threads.error || drafts.error || jobs.error || replies.error || audits.error) return { ...result, ready: false, reason: 'read_failed' };
  const firstPending = new Map([...byThread].map(([t, list]) => [t, list[0]!.created_at]));
  const rule = anyRules ? await loadRuleData(db, ruleThreadIds, firstPending, newest, caseConvs, (c, ch) => casesOn(c, ch)) : null;
  if (rule === false) return { ...result, ready: false, reason: 'read_failed' };

  const threadRow = new Map(((threads.data ?? []) as ThreadRow[]).map(t => [t.id, t]));
  const draftRows = (drafts.data ?? []) as unknown as { thread_id: string; text: string | null; warnings?: unknown; edited?: boolean | null; attachments?: unknown; updated_at?: string | null }[];
  const draftOf = new Map(draftRows.map(d => [d.thread_id, d]));
  const draftText = new Map(draftRows.map(d => [d.thread_id, d.text ?? '']));
  // The names the price box asks for: the empty draft write-reply saved, untouched by a person.
  const gapNames = new Map(draftRows.map(d => [d.thread_id, !(d.text ?? '').trim() && !d.edited && Array.isArray(d.warnings) ? priceGapNames(d.warnings) : []]));
  // The names the price choice box asks about, under the same conditions.
  const choiceNames = new Map(draftRows.map(d => [d.thread_id, !(d.text ?? '').trim() && !d.edited && Array.isArray(d.warnings) ? priceChoiceNames(d.warnings) : []]));
  // CASES: the empty untouched draft write-reply saved while the choice box waits for a new job.
  const caseChoiceWait = new Map(draftRows.map(d => [d.thread_id, !(d.text ?? '').trim() && !d.edited && Array.isArray(d.warnings) && hasCaseChoiceWait(d.warnings)]));
  const jobOf = new Map(((jobs.data ?? []) as { incoming_message_id: string; state: string; updated_at: string }[])
    .map(j => [j.incoming_message_id, { state: j.state, updatedAt: ms(j.updated_at) }]));
  const replyList = (replies.data ?? []) as unknown as { thread_id: string; created_at: string; from?: string; delivery_status?: string | null; text?: string | null }[];
  const auditList = (audits.data ?? []) as Audit[];
  // IP_NOTIFY_RULES: the empty, untouched draft that asks the company "Gör ni detta?" (JOB_BANK).
  const jobAsk = new Map(draftRows.map(d => [d.thread_id, !(d.text ?? '').trim() && !d.edited && Array.isArray(d.warnings) ? jobAskNames(d.warnings) : []]));
  const hasWarning = (threadId: string, warning: string) => {
    const w = draftOf.get(threadId)?.warnings;
    return Array.isArray(w) && w.includes(warning);
  };

  // 3. Decide per conversation. It belongs to the company that owns the thread (never taken from the message alone).
  // Under CASES, threads sharing case_conversations.conversation_id are grouped so one mail is sent per conversation
  // and all of its customer messages are recorded in inbox_notices together.
  type PendingThread = { thread: ThreadRow; messages: Msg[]; oldestAt: number; newestMsg: Msg; newestAt: number; memberIds: string[]; groupKey: string };
  const groups = new Map<string, PendingThread[]>();
  for (const [threadId, list] of byThread) {
    const thread = threadRow.get(threadId);
    if (!thread || list.some(m => m.company_id !== thread.company_id)) continue;
    const oldestAt = ms(list[0]!.created_at), newestMsg = list[list.length - 1]!, newestAt = ms(newestMsg.created_at);
    const convKey = casesOn(thread.company_id, newestMsg.channel) ? caseConvs.convKeyOf.get(`${thread.company_id}:${threadId}`) : undefined;
    const groupKey = convKey ?? `t:${thread.company_id}:${threadId}`;
    if (lockedOut.has(groupKey)) continue; // IP_NOTIFY_RULES: another run holds this conversation
    const memberIds = convKey ? [...new Set([threadId, ...(caseConvs.membersOf.get(convKey) ?? [])])] : [threadId];
    groups.set(groupKey, [...(groups.get(groupKey) ?? []), { thread, messages: list, oldestAt, newestMsg, newestAt, memberIds, groupKey }]);
  }

  type Decided = {
    thread: ThreadRow; outcome: ThreadOutcome; messages: Msg[]; allMessages: Msg[]; memberIds: string[];
    /** IP_NOTIFY_RULES covers the conversation: the winner's rule facts and its lock key. */
    rules?: { facts: RuleFacts; key: string } | undefined;
  };
  const decided: Decided[] = [];
  for (const items of groups.values()) {
    const companyId = items[0]!.thread.company_id;
    const memberIds = [...new Set(items.flatMap(i => i.memberIds))];
    const memberSet = new Set(memberIds);
    const convOldestAt = Math.min(...items.map(i => i.oldestAt));
    const convNewestAt = Math.max(...items.map(i => i.newestAt));
    const convNotifiedSince = auditList.some(a =>
      a.company_id === companyId && a.event === NOTICE_EVENT && a.after?.['source'] !== 'inbox_notify'
      && typeof a.after?.['thread_id'] === 'string' && memberSet.has(a.after['thread_id']) && ms(a.created_at) >= convOldestAt);
    const convAnsweredSince = replyList.some(r => memberSet.has(r.thread_id) && ms(r.created_at) > convNewestAt);
    const caseItems: ConversationCase<PendingThread>[] = items.map(item => {
      const threadId = item.thread.id;
      const providerIds = new Set(item.messages.map(m => m.provider_message_id).filter(Boolean));
      const threadAudits = auditList.filter(a => a.company_id === companyId && a.after?.['thread_id'] === threadId);
      const ch = item.newestMsg.channel;
      const facts: ThreadFacts = {
        oldestAt: item.oldestAt,
        newestAt: item.newestAt,
        job: jobOf.get(item.newestMsg.id) ?? null,
        draftText: draftText.get(threadId) ?? '',
        review: reviewOf(item.thread.pending_sender, threadAudits.some(a => a.event === UNVERIFIED_EVENT && providerIds.has(a.after?.['provider_message_id'] as string))),
        notifiedSince: convNotifiedSince,
        answeredSince: convAnsweredSince,
        caseChoice: casesOn(companyId, ch) && (caseChoiceWait.get(threadId) ?? false),
        priceGap: priceGapOn(new Set(gapByCompany.get(companyId) ?? []), ch) ? gapNames.get(threadId) ?? [] : [],
        priceChoice: quoteKeepEditsOn(new Set(choiceByCompany.get(companyId) ?? []), ch) ? choiceNames.get(threadId) ?? [] : [],
        // THANKS_NO_REPLY: write-reply wrote nothing for a message that only thanks after a quote was sent, so the draft
        // is empty; no mail asks the company to answer it.
        thanksOnly: jobOf.get(item.newestMsg.id)?.state === 'done' && !(draftText.get(threadId) ?? '').trim() && noReplyNeeded(item.thread.interpretation, item.newestMsg.id),
      };
      if (rule && rulesOn(companyId, ch)) {
        // IP_NOTIFY_RULES: delivery of later replies, a new request per case, the queued automatic reply, a person's
        // draft and the hold behind it, the job-bank question, the case choice and mail stored without AI.
        const draft = draftOf.get(threadId);
        const hold = rule.holds.get(threadId);
        const ownIds = new Set(item.messages.map(m => m.id));
        const queued = (rule.pending.get(threadId) ?? []).find(j => ownIds.has(j.triggerMessageId)) ?? null;
        const casesHere = casesOn(companyId, ch);
        const memberChoices = casesHere ? rule.choices.filter(c => memberSet.has(c.thread_id)) : [];
        facts.rules = {
          replies: replyList.filter(r => memberSet.has(r.thread_id) && ms(r.created_at) > convNewestAt)
            .map(r => ({ at: ms(r.created_at), from: r.from ?? '', status: r.delivery_status ?? null }))
            .sort((a, b) => a.at - b.at),
          firstContact: !rule.earlier.has(threadId),
          autoQueued: queued ? { dueAt: queued.dueAt, mode: modeFor(rule.modes.get(companyId) ?? new Map(), ch) } : null,
          draftEdited: draft?.edited === true,
          // A person's change after the newest message and after the AI job (which may have put a held text back).
          draftEditedAfter: draft?.edited === true && !!draft.updated_at
            && ms(draft.updated_at) > Math.max(item.newestAt, jobOf.get(item.newestMsg.id)?.updatedAt ?? 0),
          holdBox: hold && hold.aiAt !== null && hold.aiAt >= item.oldestAt ? holdBoxOf(hold.aiWarnings) : null,
          jobAsk: jobAsk.get(threadId) ?? [],
          caseChoiceOpen: memberChoices.some(c => c.thread_id === threadId && c.state === 'vantar'),
          caseAnswer: memberChoices.some(c => c.state === 'fraga' && !!c.chosen_at && ms(c.chosen_at) < item.newestAt),
          flood: hasWarning(threadId, FLOOD_WARNING),
          storedOther: hasWarning(threadId, TRIAGE_OTHER_KEPT_WARNING),
        };
        // THANKS_NO_REPLY: also when write-reply put a held draft back (the draft is then not empty; plan C2.5).
        // Only a batch of one message: a question before a quick "Tack!" must still be mailed.
        facts.thanksOnly = item.messages.length === 1 && jobOf.get(item.newestMsg.id)?.state === 'done' && noReplyNeeded(item.thread.interpretation, item.newestMsg.id);
      }
      return { id: threadId, facts, data: item };
    });
    const decision = decideConversation(caseItems, now);
    if (decision) {
      const winnerRules = decision.winner.facts.rules;
      // IP_NOTIFY_RULES (plan C2.2): no second mail within COALESCE_MS for a conversation still unanswered; its new
      // messages stay unrecorded and join the next mail.
      if (winnerRules && isNoticeKind(decision.outcome) && auditList.some(a =>
        a.company_id === companyId && a.event === NOTICE_EVENT && a.after?.['source'] === 'inbox_notify'
        && typeof a.after?.['thread_id'] === 'string' && memberSet.has(a.after['thread_id']) && now - ms(a.created_at) < COALESCE_MS)) {
        continue;
      }
      const allMessages = items.flatMap(i => i.messages).sort((a, b) => ms(a.created_at) - ms(b.created_at) || a.id.localeCompare(b.id));
      decided.push({
        thread: decision.winner.data.thread, outcome: decision.outcome, messages: decision.winner.data.messages, allMessages, memberIds,
        ...(winnerRules ? { rules: { facts: winnerRules, key: `${companyId}:${decision.winner.data.groupKey}` } } : {}),
      });
    }
  }

  // 4. Per company: respect the hourly cap (shared with the email pipeline), claim, then one mail per conversation.
  const cap = hourlyCap(env);
  const hourAgo = new Date(now - 3_600_000).toISOString();
  const url = appUrl(env);
  const system = parseResendFromAddress(env['RESEND_FROM']);
  for (const companyId of new Set(decided.map(d => d.thread.company_id))) {
    await notifyCompany(companyId, decided.filter(d => d.thread.company_id === companyId));
  }
  return result;

  async function notifyCompany(companyId: string, mine: Decided[]): Promise<void> {
    const silent = mine.filter(d => !isNoticeKind(d.outcome) && d.outcome !== 'flood');
    // IP_NOTIFY_RULES: under the hourly cap, mails that need a person go before the short "Ny förfrågan" mails.
    let notices = [...mine.filter(d => isNoticeKind(d.outcome) && d.outcome !== 'new_request'), ...mine.filter(d => d.outcome === 'new_request')];
    // IP_NOTIFY_RULES (plan C2.1): flood mail gets one digest per company and FLOOD_EVERY_MS; until then its messages
    // stay unrecorded and join the next digest. The digest does not count against the hourly cap.
    let floods = mine.filter(d => d.outcome === 'flood');
    if (floods.length) {
      const lastDigest = await db.from('audit_log').select('id', { count: 'exact', head: true })
        .eq('company_id', companyId).eq('event', FLOOD_EVENT).gte('created_at', new Date(now - FLOOD_EVERY_MS).toISOString());
      if (lastDigest.error || (lastDigest.count ?? 0) > 0) floods = [];
    }
    if (notices.length) {
      const lastHour = await db.from('audit_log').select('id', { count: 'exact', head: true })
        .eq('company_id', companyId).eq('event', NOTICE_EVENT).gte('created_at', hourAgo);
      notices = lastHour.error ? [] : notices.slice(0, Math.max(0, cap - (lastHour.count ?? 0)));
      if (!notices.length) console.info('[inbox-notify]', { code: 'hourly-cap' });
    }

    // Claim before sending: a message another run already recorded is not sent again.
    const rows = [...silent, ...notices, ...floods].flatMap(d => d.allMessages.map(m => ({ company_id: companyId, thread_id: m.thread_id, message_id: m.id, kind: storedKind(d.outcome) })));
    if (!rows.length) return;
    const claim = await db.from('inbox_notices').upsert(rows, { onConflict: 'message_id', ignoreDuplicates: true }).select('message_id');
    if (claim.error) { console.error('[inbox-notify]', { code: 'claim-failed' }); return; }
    const claimed = new Set(((claim.data ?? []) as { message_id: string }[]).map(r => r.message_id));
    result.recorded += silent.reduce((n, d) => n + d.allMessages.filter(m => claimed.has(m.id)).length, 0);
    const toSend = notices.filter(d => d.allMessages.some(m => claimed.has(m.id)));
    const floodSend = floods.filter(d => d.allMessages.some(m => claimed.has(m.id)));
    if (!toSend.length && !floodSend.length) return;
    // IP_NOTIFY_RULES: a mail that reached nobody gives its messages back, so the next run tries again (plan C1.5).
    const release = async (d: Decided) => {
      const ids = d.allMessages.filter(m => claimed.has(m.id)).map(m => m.id);
      if (!ids.length) return;
      const undo = await db.from('inbox_notices').delete().in('message_id', ids);
      if (undo.error) console.error('[inbox-notify]', { code: 'release-failed' });
    };

    // Content: company, recipients with their role, and for draft, no-draft, case-choice and price notices the customer, quote and history.
    const withContent = toSend.filter(d => d.outcome === 'draft' || d.outcome === 'no_draft' || d.outcome === 'price_gap' || d.outcome === 'price_choice' || d.outcome === 'case_choice'
      || d.outcome === 'autoreply_failed' || d.outcome === 'job_ask' || d.outcome === 'new_request' || d.outcome === 'case_answer');
    const contentIds = withContent.map(d => d.thread.id);
    const earlierIds = [...new Set(withContent.flatMap(d => d.memberIds))];
    const customerIds = [...new Set(withContent.map(d => d.thread.customer_id).filter((x): x is string => !!x))];
    const anyRuleMail = toSend.some(d => d.rules) || floodSend.length > 0;
    const [company, members, customers, quotes, earlier] = await Promise.all([
      db.from('companies').select(anyRuleMail ? 'name,active' : 'name').eq('id', companyId).maybeSingle(),
      db.from('company_members').select('user_id,role').eq('company_id', companyId),
      customerIds.length ? db.from('customers').select('id,name,address,place').eq('company_id', companyId).in('id', customerIds) : Promise.resolve({ data: [], error: null }),
      contentIds.length ? db.from('quotes').select('thread_id,lines,add_on,owners,version').eq('company_id', companyId).in('thread_id', contentIds) : Promise.resolve({ data: [], error: null }),
      earlierIds.length ? db.from('messages').select('thread_id,created_at').eq('company_id', companyId).in('thread_id', earlierIds).eq('from', 'kund').lt('created_at', latestFirstIso) : Promise.resolve({ data: [], error: null }),
    ]);
    if (members.error) {
      console.error('[inbox-notify]', { code: 'members-read-failed' });
      // IP_NOTIFY_RULES: the rule mails try again next run instead of being lost.
      for (const d of [...toSend, ...floodSend]) if (d.rules) await release(d);
      return;
    }
    const allMembers = (members.data ?? []) as { user_id: string; role: string }[];
    const companyRow = company.data as { name?: string; active?: boolean } | null;
    // IP_NOTIFY_RULES (plan C3): owners first, and no mail at all for a deactivated company.
    const ruleRecipients = anyRuleMail && companyRow?.active !== false ? await recipientsOf(ctx, allMembers, true) : [];
    let recipients: { to: string; role: string }[] = [];
    if (toSend.some(d => !d.rules)) {
      const memberRows = allMembers.slice(0, MAX_RECIPIENTS);
      const emails = await userEmails(memberRows.map(m => m.user_id));
      const seen = new Set<string>();
      recipients = memberRows.flatMap((m, i) => {
        const to = emails[i];
        if (!to || to === system || seen.has(to)) return [];
        seen.add(to);
        return [{ to, role: m.role }];
      });
    }
    const customerOf = new Map(((customers.data ?? []) as { id: string; name: string | null; address: string | null; place: string | null }[]).map(c => [c.id, c]));
    const latestQuote = new Map<string, { lines: QuoteLine[]; addOn: boolean; owners: number | null; version: number }>();
    for (const q of (quotes.data ?? []) as { thread_id: string; lines: unknown; add_on: boolean; owners?: number | null; version: number }[]) {
      const prev = latestQuote.get(q.thread_id);
      if (!prev || q.version > prev.version) latestQuote.set(q.thread_id, { lines: Array.isArray(q.lines) ? q.lines as QuoteLine[] : [], addOn: q.add_on, owners: typeof q.owners === 'number' ? q.owners : null, version: q.version });
    }
    const earlierList = (earlier.data ?? []) as { thread_id: string; created_at: string }[];
    const companyName = companyRow?.name;

    // Optional enrichment for case_choice mails: the parent case's unanswered quote number. Missing table or failed
    // read leaves the number out and still sends the mail.
    const caseChoiceIds = toSend.filter(d => d.outcome === 'case_choice').map(d => d.thread.id);
    const parentQuoteNr = new Map<string, string>();
    if (caseChoiceIds.length) {
      const chRes = await db.from('case_choices').select('thread_id,parent_thread_id').eq('company_id', companyId).in('thread_id', caseChoiceIds);
      if (!chRes.error && Array.isArray(chRes.data)) {
        const parentOf = new Map<string, string>();
        for (const r of chRes.data as { thread_id?: unknown; parent_thread_id?: unknown }[]) {
          if (typeof r.thread_id === 'string' && typeof r.parent_thread_id === 'string') parentOf.set(r.thread_id, r.parent_thread_id);
        }
        const parentIds = [...new Set(parentOf.values())];
        if (parentIds.length) {
          const pq = await db.from('quotes').select('thread_id,nr,version').eq('company_id', companyId).in('thread_id', parentIds);
          if (!pq.error && Array.isArray(pq.data)) {
            const best = new Map<string, { nr: string; version: number }>();
            for (const q of pq.data as { thread_id?: unknown; nr?: unknown; version?: unknown }[]) {
              if (typeof q.thread_id !== 'string' || typeof q.nr !== 'string' || !q.nr.trim() || typeof q.version !== 'number') continue;
              const prev = best.get(q.thread_id);
              if (!prev || q.version > prev.version) best.set(q.thread_id, { nr: q.nr.trim(), version: q.version });
            }
            for (const [tid, pid] of parentOf) {
              const nr = best.get(pid)?.nr;
              if (nr) parentQuoteNr.set(tid, nr);
            }
          }
        }
      } else if (chRes.error && !missingTable(chRes.error)) {
        console.warn('[inbox-notify]', { code: 'case-choices-read-failed' });
      }
    }

    // QUESTION_NOTICE: the drafts that only ask questions, and which of them are queued to go out automatically
    // (a pending auto-reply job bound to the conversation's newest customer message). A failed or missing read: none.
    // IP_NOTIFY_RULES conversations already decided on their queued reply ("Ny förfrågan"), so theirs is not read.
    const askOnly = new Set(toSend.filter(d => d.outcome === 'draft' && questionNoticeOn(companyId, d.messages[d.messages.length - 1]!.channel)
      && questionRound(d.thread.interpretation, draftText.get(d.thread.id) ?? '')).map(d => d.thread.id));
    const askQueued = toSend.filter(d => askOnly.has(d.thread.id) && !d.rules).map(d => d.thread.id);
    const autoQueued = new Set<string>();
    if (askQueued.length) {
      const queued = await db.from('channel_autoreply_jobs').select('thread_id,trigger_message_id').eq('company_id', companyId).in('thread_id', askQueued).eq('status', 'pending');
      if (!queued.error) for (const j of (queued.data ?? []) as { thread_id: string; trigger_message_id: string }[]) autoQueued.add(`${j.thread_id}:${j.trigger_message_id}`);
    }

    for (const d of toSend) {
      const firstContact = d.rules ? d.rules.facts.firstContact : !earlierList.some(e => new Set(d.memberIds).has(e.thread_id) && ms(e.created_at) < ms(d.allMessages[0]!.created_at));
      const questions = askOnly.has(d.thread.id) ? (!d.rules && autoQueued.has(`${d.thread.id}:${d.messages[d.messages.length - 1]!.id}`) ? 'auto' as const : 'manual' as const) : null;
      // The AI asks the questions itself: one mail for the new request, none for each question, reminder or answer.
      if (questions === 'auto' && !firstContact) { result.recorded += d.allMessages.filter(m => claimed.has(m.id)).length; continue; }
      if (d.rules && companyRow?.active === false) continue; // IP_NOTIFY_RULES: a deactivated company gets no mail
      // IP_NOTIFY_RULES: the key carries the case too, since one message can concern several cases (DG E8).
      const key = d.rules ? `inbox:${d.thread.id}:${d.messages[0]!.id}` : `inbox:${d.messages[0]!.id}`;
      const auditRow = { company_id: companyId, event: NOTICE_EVENT, after: { thread_id: d.thread.id, key, transport: 'resend', source: 'inbox_notify', kind: d.outcome } };
      if (!d.rules) {
        const audit = await db.from('audit_log').insert(auditRow);
        if (audit.error) console.error('[inbox-notify]', { code: 'audit-failed' });
        result.notified++;
      }

      const newestMsg = d.messages[d.messages.length - 1]!;
      const customer = d.thread.customer_id ? customerOf.get(d.thread.customer_id) : undefined;
      const quote = latestQuote.get(d.thread.id);
      const content: NoticeContent = {
        kind: d.outcome as NoticeKind,
        ...(shortHeading.get(d.thread.company_id) ? { shortHeading: true } : {}),
        ...(priceFirst.get(d.thread.company_id) ? { priceFirst: true } : {}),
        channel: newestMsg.channel,
        firstContact,
        customerName: customer?.name ?? null,
        address: customer?.address || d.thread.place || customer?.place || null,
        job: d.thread.job,
        message: newestMsg.text ? { text: newestMsg.text, at: ms(newestMsg.created_at) } : null,
        quote: quote ? { lines: quote.lines, addOn: quote.addOn, owners: quote.owners } : null,
        draftText: draftText.get(d.thread.id) ?? '',
        check: checkOf(d.thread.interpretation),
      };
      if (questions) content.questions = questions;
      if (d.outcome === 'case_choice') content.parentQuoteNr = parentQuoteNr.get(d.thread.id) ?? null;
      const hold = d.rules && rule ? rule.holds.get(d.thread.id) : undefined;
      const holdWarnings = hold && Array.isArray(hold.aiWarnings) ? hold.aiWarnings : [];
      if (d.outcome === 'price_gap' || (d.rules && d.outcome === 'case_choice')) {
        const items = missingPriceItems(d.thread.interpretation);
        const same = (a: string, b: string) => a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ');
        // IP_NOTIFY_RULES: behind a person's draft the names come from the AI's held suggestion (plan C1.10).
        const names = gapNames.get(d.thread.id)?.length || !d.rules ? gapNames.get(d.thread.id) ?? [] : priceGapNames(holdWarnings);
        const missing = names.map(name => {
          const item = items.find(i => same(i.name, name));
          return { name, quantity: item?.quantity, unit: item?.unit };
        });
        if (d.outcome === 'price_gap' || missing.length) content.missing = missing;
      }
      if (d.outcome === 'price_choice') {
        const names = choiceNames.get(d.thread.id)?.length || !d.rules ? choiceNames.get(d.thread.id) ?? [] : priceChoiceNames(holdWarnings);
        content.choices = priceChoiceRows(names, d.thread.interpretation);
      }
      if (d.rules) {
        const draft = draftOf.get(d.thread.id);
        const facts = d.rules.facts;
        const memberSet = new Set(d.memberIds);
        const lastAt = ms(d.allMessages[d.allMessages.length - 1]!.created_at);
        const aiAfter = replyList.filter(r => memberSet.has(r.thread_id) && r.from === 'ai' && ms(r.created_at) > lastAt);
        content.rules = true;
        content.attachesQuote = attachesQuote(draft?.attachments);
        if (d.outcome === 'draft' && facts.draftEdited) content.ownDraft = true;
        if (facts.replies.some(r => r.from === 'ai' && r.status === 'sent')) content.auto = { sent: true };
        else if (facts.autoQueued) content.auto = { at: facts.autoQueued.dueAt };
        if (d.outcome === 'job_ask') content.jobAsk = jobAsk.get(d.thread.id)?.length ? jobAsk.get(d.thread.id)! : jobAskNames(holdWarnings);
        if (d.outcome === 'autoreply_failed') content.failedReply = aiAfter[aiAfter.length - 1]?.text ?? null;
        const unanswered = unansweredQuestions(d.thread.interpretation);
        if (unanswered.length) content.unanswered = unanswered;
      }
      const threadUrl = `${url}/inkorg?konversation=${encodeURIComponent(d.thread.id)}`;
      if (!d.rules) {
        for (const [i, r] of recipients.entries()) {
          const mail = noticeMail(content, { companyName, role: r.role, threadUrl, now });
          const card = { ...mail.card, appUrl: url };
          try {
            await send({ to: r.to, subject: mail.subject, html: cardMailHtml(card), text: cardMailText(card), idempotencyKey: `inbox:${d.messages[0]!.id}:${i}` });
            result.mails++;
          } catch (e) {
            console.error('[inbox-notify]', { code: 'send-failed', reason: e instanceof Error ? e.message.slice(0, 40) : 'unknown' });
          }
        }
        continue;
      }
      // IP_NOTIFY_RULES (plan C1.5): each recipient is retried once with the same key; the audit entry is written only
      // after a mail went out, and a mail that reached nobody gives its messages back for the next run.
      const sent = await mailEach(ruleRecipients, r => noticeMail(content, { companyName, role: r.role, threadUrl, now }), r => `${key}:${r.userId}`);
      if (!sent) { await release(d); continue; }
      result.mails += sent;
      result.notified++;
      const audit = await db.from('audit_log').insert(auditRow);
      if (audit.error) console.error('[inbox-notify]', { code: 'audit-failed' });
    }

    if (floodSend.length && companyRow?.active !== false) {
      const digest = await floodDigest(ctx, companyId, floodSend.flatMap(d => d.allMessages.filter(m => claimed.has(m.id))));
      const inboxUrl = `${url}/inkorg`;
      const firstId = floodSend[0]!.allMessages[0]!.id;
      const sent = digest ? await mailEach(ruleRecipients, r => floodMail(digest, { companyName, role: r.role, inboxUrl, now }), r => `flood:${companyId}:${firstId}:${r.userId}`) : 0;
      if (!sent) { for (const d of floodSend) await release(d); return; }
      result.mails += sent;
      result.notified++;
      const audit = await db.from('audit_log').insert({ company_id: companyId, event: FLOOD_EVENT, after: { count: digest!.rows.length, source: 'inbox_notify' } });
      if (audit.error) console.error('[inbox-notify]', { code: 'audit-failed' });
    }
  }

  /** Sends one mail per recipient (retried once each, keyed on the user, never on the position) and counts them. */
  async function mailEach(to: Recipient[], build: (r: Recipient) => NoticeMail, keyOf: (r: Recipient) => string): Promise<number> {
    let sent = 0;
    for (const r of to) {
      const mail = build(r);
      const card = { ...mail.card, appUrl: url };
      if (await sendWithRetry(send, { to: r.to, subject: mail.subject, html: cardMailHtml(card), text: cardMailText(card), idempotencyKey: keyOf(r) })) sent++;
    }
    return sent;
  }
  } finally {
    if (lockKeys.length) {
      const unlocked = await db.rpc('estim_inbox_notify_unlock', { p_keys: lockKeys, p_token: lockToken });
      if (unlocked.error && !missingFunction(unlocked.error)) console.warn('[inbox-notify]', { code: 'unlock-failed' });
    }
  }
}

/**
 * IP_NOTIFY_RULES (plan C2.1): the rows and the cause of a flood digest. The sender, subject and time of each mail
 * and whether the sender is a known customer; never the body. A failed read leaves the digest out (null).
 */
async function floodDigest(ctx: RunCtx, companyId: string, messages: Msg[]): Promise<FloodDigest | null> {
  const { db, env, now } = ctx;
  if (!messages.length) return null;
  const threadIds = [...new Set(messages.map(m => m.thread_id))];
  const [threads, subjects, hour] = await Promise.all([
    db.from('threads').select('id,customer_id').eq('company_id', companyId).in('id', threadIds),
    db.from('messages').select('id,email_subject').eq('company_id', companyId).in('id', messages.map(m => m.id)),
    db.from('messages').select('created_at').eq('company_id', companyId).eq('from', 'kund').eq('channel', 'email').gte('created_at', new Date(now - 3_600_000).toISOString()),
  ]);
  if (threads.error || subjects.error || hour.error) return null;
  const customerOfThread = new Map(((threads.data ?? []) as { id: string; customer_id: string | null }[]).map(t => [t.id, t.customer_id]));
  const customerIds = [...new Set([...customerOfThread.values()].filter((x): x is string => !!x))];
  const [customers, otherThreads] = customerIds.length
    ? await Promise.all([
      db.from('customers').select('id,name,email').eq('company_id', companyId).in('id', customerIds),
      db.from('threads').select('id,customer_id').eq('company_id', companyId).in('customer_id', customerIds),
    ])
    : [{ data: [], error: null }, { data: [], error: null }];
  if (customers.error || otherThreads.error) return null;
  const customer = new Map(((customers.data ?? []) as { id: string; name: string | null; email: string | null }[]).map(c => [c.id, c]));
  const flooded = new Set(threadIds);
  const known = new Set(((otherThreads.data ?? []) as { id: string; customer_id: string | null }[])
    .filter(t => t.customer_id && !flooded.has(t.id)).map(t => t.customer_id as string));
  const subjectOf = new Map(((subjects.data ?? []) as { id: string; email_subject: string | null }[]).map(s => [s.id, s.email_subject]));
  const rows: FloodRow[] = [...messages].sort((a, b) => ms(b.created_at) - ms(a.created_at)).map(m => {
    const cid = customerOfThread.get(m.thread_id) ?? null;
    const c = cid ? customer.get(cid) : undefined;
    return { senderName: c?.name ?? null, senderAddress: c?.email ?? null, subject: subjectOf.get(m.id) ?? null, at: ms(m.created_at), known: !!cid && known.has(cid) };
  });
  const senderCap = Number(env['EMAIL_SENDER_HOURLY_CAP']) > 0 ? Math.floor(Number(env['EMAIL_SENDER_HOURLY_CAP'])) : 10;
  const companyCap = Number(env['EMAIL_INBOUND_HOURLY_CAP']) > 0 ? Math.floor(Number(env['EMAIL_INBOUND_HOURLY_CAP'])) : 60;
  const perSender = new Map<string, number[]>();
  for (const r of rows) if (r.senderAddress) perSender.set(r.senderAddress.toLowerCase(), [...(perSender.get(r.senderAddress.toLowerCase()) ?? []), r.at]);
  const [topAddress, topTimes] = [...perSender].sort((a, b) => b[1].length - a[1].length)[0] ?? [null, []];
  if (topAddress && topTimes.length >= senderCap) {
    return { rows, cause: { kind: 'sender', address: topAddress, count: topTimes.length }, resumeAt: Math.min(...topTimes) + 3_600_000 };
  }
  const times = ((hour.data ?? []) as { created_at: string }[]).map(h => ms(h.created_at)).filter(Number.isFinite);
  const from = times.length ? Math.min(...times) : Math.min(...rows.map(r => r.at));
  const to = times.length ? Math.max(...times) : Math.max(...rows.map(r => r.at));
  return { rows, cause: { kind: 'company', count: Math.max(times.length, rows.length), from, to, cap: companyCap }, resumeAt: from + 3_600_000 };
}
