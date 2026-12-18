// Inbox notifications for every channel (flag INBOX_NOTIFY): one scheduled run. Records a heartbeat (while it is
// fresh the email pipeline sends no notice of its own, so each message gets one mail), reads the last hour of customer
// messages, waits for each conversation's AI job, records every handled message in inbox_notices before sending, and
// mails the company's users one mail per conversation through Resend. It never changes threads, messages, drafts or
// jobs.
import type { SupabaseClient } from '@supabase/supabase-js';
import { cardMailHtml, cardMailText } from './email-card';
import {
  NOTIFY_CHANNELS,
  WINDOW_MS,
  decideConversation,
  isNoticeKind,
  noticeMail,
  questionRound,
  reviewOf,
  storedKind,
  type ConversationCase,
  type NoticeContent,
  type NoticeKind,
  type QuoteLine,
  type ThreadFacts,
  type ThreadOutcome,
} from './inbox-notify';
import { missingPriceItems, priceGapNames, priceGapOn } from '../../supabase/functions/_shared/price-gap';
import { REPLY_NEEDED_FIELD } from '../../supabase/functions/_shared/thanks-only';
import { priceChoiceNames, quoteKeepEditsOn } from '../../supabase/functions/_shared/quote-merge';
import { hasCaseChoiceWait } from '../../supabase/functions/_shared/case-reply';
import { channelOn } from '../../supabase/functions/_shared/feature-flag';
import { featureChannelsPerCompany, featurePerCompany } from './test-company.server';
import { priceChoiceRows } from './price-choice';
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
  // Heartbeat: only while this is fresh does the email pipeline leave its notice to us.
  const beat = await db.from('inbox_notify_heartbeat').upsert({ id: true, last_run_at: new Date(now).toISOString() });
  if (beat.error) return { ...result, ready: false, reason: missingTable(beat.error) ? 'table_missing' : 'read_failed' };

  // 1. Customer messages from the last hour in the notified channels, minus those already handled.
  const recent = await db.from('messages')
    .select('id,company_id,thread_id,channel,created_at,provider_message_id,text')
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
  const caseConvs = await loadCaseConversations(db, casePending, new Set(threadIds));
  const replyThreadIds = caseConvs.siblingThreadIds.length ? [...new Set([...threadIds, ...caseConvs.siblingThreadIds])] : threadIds;
  const [threads, drafts, jobs, replies, audits] = await Promise.all([
    db.from('threads').select('id,company_id,customer_id,job,place,pending_sender,interpretation').in('id', threadIds),
    db.from('drafts').select(anyBox ? 'thread_id,text,warnings,edited' : 'thread_id,text').in('thread_id', threadIds),
    db.from('ai_jobs').select('incoming_message_id,state,updated_at').in('incoming_message_id', [...newest.values()].map(m => m.id)),
    db.from('messages').select('thread_id,created_at').in('thread_id', replyThreadIds).in('from', ['vv', 'ai']).gte('created_at', oldestIso),
    db.from('audit_log').select('company_id,event,created_at,after').in('company_id', companyIds)
      .in('event', [NOTICE_EVENT, UNVERIFIED_EVENT]).gte('created_at', new Date(ms(oldestIso) - 60_000).toISOString()),
  ]);
  if (threads.error || drafts.error || jobs.error || replies.error || audits.error) return { ...result, ready: false, reason: 'read_failed' };

  const threadRow = new Map(((threads.data ?? []) as ThreadRow[]).map(t => [t.id, t]));
  const draftRows = (drafts.data ?? []) as unknown as { thread_id: string; text: string | null; warnings?: unknown; edited?: boolean | null }[];
  const draftText = new Map(draftRows.map(d => [d.thread_id, d.text ?? '']));
  // The names the price box asks for: the empty draft write-reply saved, untouched by a person.
  const gapNames = new Map(draftRows.map(d => [d.thread_id, !(d.text ?? '').trim() && !d.edited && Array.isArray(d.warnings) ? priceGapNames(d.warnings) : []]));
  // The names the price choice box asks about, under the same conditions.
  const choiceNames = new Map(draftRows.map(d => [d.thread_id, !(d.text ?? '').trim() && !d.edited && Array.isArray(d.warnings) ? priceChoiceNames(d.warnings) : []]));
  // CASES: the empty untouched draft write-reply saved while the choice box waits for a new job.
  const caseChoiceWait = new Map(draftRows.map(d => [d.thread_id, !(d.text ?? '').trim() && !d.edited && Array.isArray(d.warnings) && hasCaseChoiceWait(d.warnings)]));
  const jobOf = new Map(((jobs.data ?? []) as { incoming_message_id: string; state: string; updated_at: string }[])
    .map(j => [j.incoming_message_id, { state: j.state, updatedAt: ms(j.updated_at) }]));
  const replyList = (replies.data ?? []) as { thread_id: string; created_at: string }[];
  const auditList = (audits.data ?? []) as Audit[];

  // 3. Decide per conversation. It belongs to the company that owns the thread (never taken from the message alone).
  // Under CASES, threads sharing case_conversations.conversation_id are grouped so one mail is sent per conversation
  // and all of its customer messages are recorded in inbox_notices together.
  type PendingThread = { thread: ThreadRow; messages: Msg[]; oldestAt: number; newestMsg: Msg; newestAt: number; memberIds: string[] };
  const groups = new Map<string, PendingThread[]>();
  for (const [threadId, list] of byThread) {
    const thread = threadRow.get(threadId);
    if (!thread || list.some(m => m.company_id !== thread.company_id)) continue;
    const oldestAt = ms(list[0]!.created_at), newestMsg = list[list.length - 1]!, newestAt = ms(newestMsg.created_at);
    const convKey = casesOn(thread.company_id, newestMsg.channel) ? caseConvs.convKeyOf.get(`${thread.company_id}:${threadId}`) : undefined;
    const groupKey = convKey ?? `t:${thread.company_id}:${threadId}`;
    const memberIds = convKey ? [...new Set([threadId, ...(caseConvs.membersOf.get(convKey) ?? [])])] : [threadId];
    groups.set(groupKey, [...(groups.get(groupKey) ?? []), { thread, messages: list, oldestAt, newestMsg, newestAt, memberIds }]);
  }

  type Decided = { thread: ThreadRow; outcome: ThreadOutcome; messages: Msg[]; allMessages: Msg[]; memberIds: string[] };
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
      return { id: threadId, facts, data: item };
    });
    const decision = decideConversation(caseItems, now);
    if (decision) {
      const allMessages = items.flatMap(i => i.messages).sort((a, b) => ms(a.created_at) - ms(b.created_at) || a.id.localeCompare(b.id));
      decided.push({ thread: decision.winner.data.thread, outcome: decision.outcome, messages: decision.winner.data.messages, allMessages, memberIds });
    }
  }

  // 4. Per company: respect the hourly cap (shared with the email pipeline), claim, then one mail per conversation.
  const cap = hourlyCap(env);
  const hourAgo = new Date(now - 3_600_000).toISOString();
  const url = appUrl(env);
  const system = parseResendFromAddress(env['RESEND_FROM']);
  for (const companyId of new Set(decided.map(d => d.thread.company_id))) {
    const mine = decided.filter(d => d.thread.company_id === companyId);
    const silent = mine.filter(d => !isNoticeKind(d.outcome));
    let notices = mine.filter(d => isNoticeKind(d.outcome));
    if (notices.length) {
      const lastHour = await db.from('audit_log').select('id', { count: 'exact', head: true })
        .eq('company_id', companyId).eq('event', NOTICE_EVENT).gte('created_at', hourAgo);
      notices = lastHour.error ? [] : notices.slice(0, Math.max(0, cap - (lastHour.count ?? 0)));
      if (!notices.length) console.info('[inbox-notify]', { code: 'hourly-cap' });
    }

    // Claim before sending: a message another run already recorded is not sent again.
    const rows = [...silent, ...notices].flatMap(d => d.allMessages.map(m => ({ company_id: companyId, thread_id: m.thread_id, message_id: m.id, kind: storedKind(d.outcome) })));
    if (!rows.length) continue;
    const claim = await db.from('inbox_notices').upsert(rows, { onConflict: 'message_id', ignoreDuplicates: true }).select('message_id');
    if (claim.error) { console.error('[inbox-notify]', { code: 'claim-failed' }); continue; }
    const claimed = new Set(((claim.data ?? []) as { message_id: string }[]).map(r => r.message_id));
    result.recorded += silent.reduce((n, d) => n + d.allMessages.filter(m => claimed.has(m.id)).length, 0);
    const toSend = notices.filter(d => d.allMessages.some(m => claimed.has(m.id)));
    if (!toSend.length) continue;

    // Content: company, recipients with their role, and for draft, no-draft, case-choice and price notices the customer, quote and history.
    const withContent = toSend.filter(d => d.outcome === 'draft' || d.outcome === 'no_draft' || d.outcome === 'price_gap' || d.outcome === 'price_choice' || d.outcome === 'case_choice');
    const contentIds = withContent.map(d => d.thread.id);
    const earlierIds = [...new Set(withContent.flatMap(d => d.memberIds))];
    const customerIds = [...new Set(withContent.map(d => d.thread.customer_id).filter((x): x is string => !!x))];
    const [company, members, customers, quotes, earlier] = await Promise.all([
      db.from('companies').select('name').eq('id', companyId).maybeSingle(),
      db.from('company_members').select('user_id,role').eq('company_id', companyId),
      customerIds.length ? db.from('customers').select('id,name,address,place').eq('company_id', companyId).in('id', customerIds) : Promise.resolve({ data: [], error: null }),
      contentIds.length ? db.from('quotes').select('thread_id,lines,add_on,owners,version').eq('company_id', companyId).in('thread_id', contentIds) : Promise.resolve({ data: [], error: null }),
      earlierIds.length ? db.from('messages').select('thread_id,created_at').eq('company_id', companyId).in('thread_id', earlierIds).eq('from', 'kund').lt('created_at', latestFirstIso) : Promise.resolve({ data: [], error: null }),
    ]);
    if (members.error) { console.error('[inbox-notify]', { code: 'members-read-failed' }); continue; }
    const memberRows = ((members.data ?? []) as { user_id: string; role: string }[]).slice(0, MAX_RECIPIENTS);
    const emails = await userEmails(memberRows.map(m => m.user_id));
    const seen = new Set<string>();
    const recipients = memberRows.flatMap((m, i) => {
      const to = emails[i];
      if (!to || to === system || seen.has(to)) return [];
      seen.add(to);
      return [{ to, role: m.role }];
    });
    const customerOf = new Map(((customers.data ?? []) as { id: string; name: string | null; address: string | null; place: string | null }[]).map(c => [c.id, c]));
    const latestQuote = new Map<string, { lines: QuoteLine[]; addOn: boolean; owners: number | null; version: number }>();
    for (const q of (quotes.data ?? []) as { thread_id: string; lines: unknown; add_on: boolean; owners?: number | null; version: number }[]) {
      const prev = latestQuote.get(q.thread_id);
      if (!prev || q.version > prev.version) latestQuote.set(q.thread_id, { lines: Array.isArray(q.lines) ? q.lines as QuoteLine[] : [], addOn: q.add_on, owners: typeof q.owners === 'number' ? q.owners : null, version: q.version });
    }
    const earlierList = (earlier.data ?? []) as { thread_id: string; created_at: string }[];
    const companyName = (company.data as { name?: string } | null)?.name;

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
    const askOnly = new Set(toSend.filter(d => d.outcome === 'draft' && questionNoticeOn(companyId, d.messages[d.messages.length - 1]!.channel)
      && questionRound(d.thread.interpretation, draftText.get(d.thread.id) ?? '')).map(d => d.thread.id));
    const autoQueued = new Set<string>();
    if (askOnly.size) {
      const queued = await db.from('channel_autoreply_jobs').select('thread_id,trigger_message_id').eq('company_id', companyId).in('thread_id', [...askOnly]).eq('status', 'pending');
      if (!queued.error) for (const j of (queued.data ?? []) as { thread_id: string; trigger_message_id: string }[]) autoQueued.add(`${j.thread_id}:${j.trigger_message_id}`);
    }

    for (const d of toSend) {
      const firstContact = !earlierList.some(e => new Set(d.memberIds).has(e.thread_id) && ms(e.created_at) < ms(d.allMessages[0]!.created_at));
      const questions = askOnly.has(d.thread.id) ? (autoQueued.has(`${d.thread.id}:${d.messages[d.messages.length - 1]!.id}`) ? 'auto' as const : 'manual' as const) : null;
      // The AI asks the questions itself: one mail for the new request, none for each question, reminder or answer.
      if (questions === 'auto' && !firstContact) { result.recorded += d.allMessages.filter(m => claimed.has(m.id)).length; continue; }
      const audit = await db.from('audit_log').insert({
        company_id: companyId, event: NOTICE_EVENT,
        after: { thread_id: d.thread.id, key: `inbox:${d.messages[0]!.id}`, transport: 'resend', source: 'inbox_notify', kind: d.outcome },
      });
      if (audit.error) console.error('[inbox-notify]', { code: 'audit-failed' });
      result.notified++;

      const newestMsg = d.messages[d.messages.length - 1]!;
      const customer = d.thread.customer_id ? customerOf.get(d.thread.customer_id) : undefined;
      const quote = latestQuote.get(d.thread.id);
      const memberSet = new Set(d.memberIds);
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
      if (d.outcome === 'price_gap') {
        const items = missingPriceItems(d.thread.interpretation);
        const same = (a: string, b: string) => a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ');
        content.missing = (gapNames.get(d.thread.id) ?? []).map(name => {
          const item = items.find(i => same(i.name, name));
          return { name, quantity: item?.quantity, unit: item?.unit };
        });
      }
      if (d.outcome === 'price_choice') content.choices = priceChoiceRows(choiceNames.get(d.thread.id) ?? [], d.thread.interpretation);
      const threadUrl = `${url}/inkorg?konversation=${encodeURIComponent(d.thread.id)}`;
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
    }
  }
  return result;
}
