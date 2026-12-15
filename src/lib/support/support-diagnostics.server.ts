// Admin Support Mode, phase 2: read-only diagnostics of one company and one of its conversations, read with the
// service role after the support gate (support-gate.server.ts). Like the snapshot, every query names its columns
// (DIAGNOSTIC_COLUMNS) and filters on the target company, and every row is checked again in code. Error and provider
// texts pass through redactDiagnostic, phone numbers and WhatsApp number ids are masked, user ids become "a person".
//
// Nothing here inserts, updates, deletes, queues a job, calls the AI or sends. The only database function called is
// estim_autoreply_block_reason, the IMMUTABLE rule the automatic send paths use (docs/channels/autoreply-price-guard.sql,
// autoreply-reply-safety.sql): it reads only its arguments, so showing its answer changes nothing. The two heartbeat
// tables are global (one row, a time, no company data).
import type { Json } from '@/integrations/supabase/types';
import {
  FEATURE_FLAGS,
  type FeatureInfo,
  flagOn,
  partSecretStates,
  partsOn,
  secretState,
  testCompaniesOn,
} from '../../../supabase/functions/_shared/feature-flag';
import { parseChannelAutoReplyFlag } from '../../../supabase/functions/_shared/channel-autoreply-flag';
import {
  DIAGNOSTIC_COLUMNS,
  DIAGNOSTIC_LIMITS,
  aiJobStuck,
  blockReasonText,
  diagnosticChannel,
  draftHoldReasons,
  heartbeatLive,
  maskTail,
  redactDiagnostic,
  type CompanyDiagnostics,
  type DiagnosticAiJob,
  type DiagnosticAutoreplyJob,
  type ThreadDiagnostics,
} from './support-diagnostics-rules';
import { supportDenyMessage } from './support-rules';
import type { AdminDb } from './support-gate.server';

type Env = Record<string, string | undefined>;
type Result = { data: unknown; error: { code?: string } | null };
const MISSING = new Set(['42P01', 'PGRST205', '42703', 'PGRST204']);

/** Rows of a read; a missing table or column (SQL not applied) is recorded in `missing`, any other error refuses. */
function list<T extends { company_id: string }>(name: string, result: Result, companyId: string, missing: string[], optional = true): T[] {
  if (result.error) {
    if (optional && MISSING.has(result.error.code ?? '')) { missing.push(name); return []; }
    console.error('[support] diagnostics read failed', name, result.error.code ?? 'unknown');
    throw new Error(supportDenyMessage('read_failed'));
  }
  const rows = Array.isArray(result.data) ? (result.data as T[]) : [];
  return rows.filter(row => row.company_id === companyId);
}

/** A global heartbeat time; unreadable counts as never run. */
function heartbeat(result: Result): string | null {
  if (result.error) return null;
  const row = result.data as { last_run_at?: unknown } | null;
  return typeof row?.last_run_at === 'string' ? row.last_run_at : null;
}

const aiJob = (now: number) => (row: { id: string; thread_id: string; state: string; interpret: boolean | null; created_at: string; updated_at: string }): DiagnosticAiJob => ({
  id: row.id, threadId: row.thread_id, state: row.state, interpret: row.interpret,
  createdAt: row.created_at, updatedAt: row.updated_at, stuck: aiJobStuck(row, now),
});
const autoreplyJob = (row: { thread_id: string; status: string; attempts: number | null; last_error: string | null; due_at: string | null; expires_at: string | null; updated_at: string }): DiagnosticAutoreplyJob => ({
  threadId: row.thread_id, status: row.status, attempts: row.attempts, lastError: redactDiagnostic(row.last_error),
  dueAt: row.due_at, expiresAt: row.expires_at, updatedAt: row.updated_at,
});

/** Which listed flags are on for this company and, for flags with parts, which parts. One read of its ticks. */
export function companyFeatures(env: Env, ticks: ReadonlySet<string>) {
  const main = testCompaniesOn(env['TEST_COMPANY']);
  return Object.entries(FEATURE_FLAGS as Record<string, FeatureInfo>).map(([name, info]) => {
    const parts = info.parts ?? [];
    if (parts.length) {
      const on = partsOn(name, partSecretStates(env[name], parts), { testCompaniesOn: main, ticked: tick => ticks.has(tick) });
      return { name, label: info.label, on: on.length > 0, parts: on };
    }
    return { name, label: info.label, on: flagOn(secretState(env[name]), { testCompaniesOn: main, ticked: ticks.has(name) }), parts: [] };
  });
}

export async function readCompanyDiagnostics(db: AdminDb, companyId: string, env: Env, now = () => new Date()): Promise<CompanyDiagnostics> {
  const at = now();
  const missing: string[] = [];
  const [
    company, channels, email, requests, autoReply, lightPrices, ticks, autoBeat, notifyBeat, jobs, calls, autoJobs, failed,
  ] = await Promise.all([
    db.from('companies').select(DIAGNOSTIC_COLUMNS.companySettings).eq('id', companyId).maybeSingle(),
    db.from('channels').select(DIAGNOSTIC_COLUMNS.channels).eq('company_id', companyId),
    db.from('email_connections').select(DIAGNOSTIC_COLUMNS.email).eq('company_id', companyId),
    db.from('whatsapp_requests').select(DIAGNOSTIC_COLUMNS.whatsappRequests).eq('company_id', companyId).order('updated_at', { ascending: false }).limit(DIAGNOSTIC_LIMITS.whatsappRequests),
    db.from('company_channel_autoreply').select(DIAGNOSTIC_COLUMNS.companyAutoReply).eq('company_id', companyId),
    db.from('company_autoreply_price').select(DIAGNOSTIC_COLUMNS.lightPrices).eq('company_id', companyId),
    db.from('feature_tests').select(DIAGNOSTIC_COLUMNS.featureTicks).eq('company_id', companyId),
    db.from('channel_autoreply_worker_heartbeat').select(DIAGNOSTIC_COLUMNS.heartbeat).maybeSingle(),
    db.from('inbox_notify_heartbeat').select(DIAGNOSTIC_COLUMNS.heartbeat).maybeSingle(),
    db.from('ai_jobs').select(DIAGNOSTIC_COLUMNS.aiJobs).eq('company_id', companyId).order('created_at', { ascending: false }).limit(DIAGNOSTIC_LIMITS.aiJobs),
    db.from('ai_calls').select(DIAGNOSTIC_COLUMNS.aiErrors).eq('company_id', companyId).not('error', 'is', null).order('created_at', { ascending: false }).limit(DIAGNOSTIC_LIMITS.aiErrors),
    db.from('channel_autoreply_jobs').select(DIAGNOSTIC_COLUMNS.autoreplyJobs).eq('company_id', companyId).order('created_at', { ascending: false }).limit(DIAGNOSTIC_LIMITS.autoreplyJobs),
    db.from('messages').select(DIAGNOSTIC_COLUMNS.deliveryErrors).eq('company_id', companyId).not('delivery_error', 'is', null).order('created_at', { ascending: false }).limit(DIAGNOSTIC_LIMITS.deliveryErrors),
  ]);
  if (company.error) throw new Error(supportDenyMessage('read_failed'));
  const companyRow = company.data as { id: string; whatsapp_auto_reply: boolean | null; settings: Json } | null;
  if (!companyRow || companyRow.id !== companyId) throw new Error(supportDenyMessage('no_company'));

  const channelRows = list<{ company_id: string } & { type: string; phone_number_id: string | null; created_at: string; updated_at: string }>('channels', channels as Result, companyId, missing);
  const emailRows = list<{ company_id: string } & { email: string | null; provider: string | null; status: string | null; watch_address: string | null; last_event_at: string | null; created_at: string; updated_at: string }>('email_connections', email as Result, companyId, missing);
  const requestRows = list<{ company_id: string } & { status: string; failure_reason: string | null; phone_e164: string | null; display_name: string | null; updated_at: string }>('whatsapp_requests', requests as Result, companyId, missing);
  const autoRows = list<{ company_id: string } & { channel: string; mode: string | null; wait_minutes: number | null; lead_minutes: number | null; quiet_from: number | null; quiet_to: number | null; updated_at: string }>('company_channel_autoreply', autoReply as Result, companyId, missing);
  const priceRows = list<{ company_id: string } & { channel: string; light_prices: boolean; updated_at: string }>('company_autoreply_price', lightPrices as Result, companyId, missing);
  const tickRows = list<{ company_id: string } & { flag: string }>('feature_tests', ticks as Result, companyId, missing);
  const jobRows = list<{ company_id: string } & { id: string; thread_id: string; state: string; interpret: boolean | null; created_at: string; updated_at: string }>('ai_jobs', jobs as Result, companyId, missing, false);
  const callRows = list<{ company_id: string } & { step: string; model: string | null; prompt_version: string | null; error: string | null; duration_ms: number | null; input_tokens: number | null; output_tokens: number | null; created_at: string }>('ai_calls', calls as Result, companyId, missing);
  const autoJobRows = list<{ company_id: string } & { thread_id: string; status: string; attempts: number | null; last_error: string | null; due_at: string | null; expires_at: string | null; updated_at: string }>('channel_autoreply_jobs', autoJobs as Result, companyId, missing);
  const failedRows = list<{ company_id: string } & { thread_id: string; channel: string | null; delivery_status: string | null; delivery_error: string | null; created_at: string }>('messages', failed as Result, companyId, missing, false);

  const workerLastRunAt = heartbeat(autoBeat as Result);
  const settings = Array.isArray(companyRow.settings) && companyRow.settings.every(v => typeof v === 'boolean') ? companyRow.settings as boolean[] : null;
  const truncated = ([
    ['aiJobs', jobRows.length, DIAGNOSTIC_LIMITS.aiJobs],
    ['aiErrors', callRows.length, DIAGNOSTIC_LIMITS.aiErrors],
    ['autoreplyJobs', autoJobRows.length, DIAGNOSTIC_LIMITS.autoreplyJobs],
    ['deliveryErrors', failedRows.length, DIAGNOSTIC_LIMITS.deliveryErrors],
  ] as const).filter(([, n, max]) => n >= max).map(([key]) => key);

  return {
    readAt: at.toISOString(),
    sending: { whatsappSendConfigured: Boolean(env['N8N_WA_SEND_URL']?.trim()) },
    channels: channelRows.map(c => ({ type: c.type, number: maskTail(c.phone_number_id), createdAt: c.created_at, updatedAt: c.updated_at })),
    email: emailRows.map(e => ({
      provider: e.provider, status: e.status, email: e.email, watchAddress: e.watch_address,
      lastEventAt: e.last_event_at, createdAt: e.created_at, updatedAt: e.updated_at,
    })),
    whatsappRequests: requestRows.map(r => ({
      status: r.status, failureReason: redactDiagnostic(r.failure_reason), phone: maskTail(r.phone_e164),
      displayName: r.display_name, updatedAt: r.updated_at,
    })),
    autoReply: {
      companyWhatsappAutoReply: companyRow.whatsapp_auto_reply,
      moduleChannels: parseChannelAutoReplyFlag(env['CHANNEL_AUTOREPLY']),
      workerLastRunAt,
      workerLive: heartbeatLive(workerLastRunAt, at.getTime()),
      channelSettings: autoRows.map(r => ({
        channel: r.channel, mode: r.mode, waitMinutes: r.wait_minutes, leadMinutes: r.lead_minutes,
        quietFrom: r.quiet_from, quietTo: r.quiet_to, updatedAt: r.updated_at,
      })),
      lightPrices: priceRows.map(r => ({ channel: r.channel, on: r.light_prices === true, updatedAt: r.updated_at })),
    },
    inboxNotifyLastRunAt: heartbeat(notifyBeat as Result),
    documentSettings: settings,
    features: companyFeatures(env, new Set(tickRows.map(t => t.flag))),
    aiJobs: jobRows.map(aiJob(at.getTime())),
    aiErrors: callRows.map(c => ({
      step: c.step, model: c.model, promptVersion: c.prompt_version, error: redactDiagnostic(c.error), durationMs: c.duration_ms,
      tokens: c.input_tokens === null && c.output_tokens === null ? null : (c.input_tokens ?? 0) + (c.output_tokens ?? 0),
      createdAt: c.created_at,
    })),
    autoreplyJobs: autoJobRows.map(autoreplyJob),
    deliveryErrors: failedRows.map(m => ({
      threadId: m.thread_id, channel: m.channel, status: m.delivery_status, error: redactDiagnostic(m.delivery_error), createdAt: m.created_at,
    })),
    missing,
    truncated,
  };
}

/** One conversation's diagnostics, only when the thread belongs to the company. */
export async function readThreadDiagnostics(db: AdminDb, companyId: string, threadId: string, now = () => new Date()): Promise<ThreadDiagnostics> {
  const at = now();
  const missing: string[] = [];
  const thread = await db.from('threads').select(DIAGNOSTIC_COLUMNS.thread).eq('id', threadId).eq('company_id', companyId).maybeSingle();
  if (thread.error) throw new Error(supportDenyMessage('read_failed'));
  const t = thread.data as {
    id: string; company_id: string; channel: string; status: string; autopilot: boolean | null; whatsapp_auto_override: boolean | null;
    interpretation: Json | null; suggested_merge_thread_id: string | null; last_message_at: string | null;
  } | null;
  if (!t || t.id !== threadId || t.company_id !== companyId) throw new Error(supportDenyMessage('not_found'));

  const scoped = (table: string, columns: string) => db.from(table).select(columns).eq('company_id', companyId).eq('thread_id', threadId);
  const channel = diagnosticChannel(t.channel);
  const [drafts, safety, hold, quotes, sent, jobs, autoJobs, override, messages, audit, notices, price] = await Promise.all([
    scoped('drafts', DIAGNOSTIC_COLUMNS.drafts).order('updated_at', { ascending: false }).limit(DIAGNOSTIC_LIMITS.drafts),
    scoped('draft_reply_safety', DIAGNOSTIC_COLUMNS.replySafety),
    scoped('draft_person_holds', DIAGNOSTIC_COLUMNS.personHold).maybeSingle(),
    scoped('quotes', DIAGNOSTIC_COLUMNS.quotes).order('created_at', { ascending: false }).limit(DIAGNOSTIC_LIMITS.quoteVersions),
    scoped('sent_quotes', DIAGNOSTIC_COLUMNS.sentQuotes).order('created_at', { ascending: false }).limit(DIAGNOSTIC_LIMITS.sentQuotes),
    scoped('ai_jobs', DIAGNOSTIC_COLUMNS.aiJobs).order('created_at', { ascending: false }).limit(DIAGNOSTIC_LIMITS.aiJobs),
    scoped('channel_autoreply_jobs', DIAGNOSTIC_COLUMNS.autoreplyJobs).order('created_at', { ascending: false }).limit(DIAGNOSTIC_LIMITS.autoreplyJobs),
    scoped('channel_autoreply_thread_overrides', DIAGNOSTIC_COLUMNS.threadOverride).maybeSingle(),
    scoped('messages', DIAGNOSTIC_COLUMNS.messages).order('created_at', { ascending: false }).limit(DIAGNOSTIC_LIMITS.threadMessages),
    db.from('audit_log').select(DIAGNOSTIC_COLUMNS.audit).eq('company_id', companyId).eq('after->>thread_id', threadId).order('created_at', { ascending: false }).limit(DIAGNOSTIC_LIMITS.threadAudit),
    scoped('inbox_notices', DIAGNOSTIC_COLUMNS.notices).order('created_at', { ascending: false }).limit(DIAGNOSTIC_LIMITS.threadNotices),
    channel
      ? db.from('company_autoreply_price').select(DIAGNOSTIC_COLUMNS.lightPrices).eq('company_id', companyId).eq('channel', channel).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  const one = <T extends { company_id: string; thread_id?: string }>(name: string, result: Result): T | null => {
    if (result.error) {
      if (MISSING.has(result.error.code ?? '')) { missing.push(name); return null; }
      console.error('[support] diagnostics read failed', name, result.error.code ?? 'unknown');
      throw new Error(supportDenyMessage('read_failed'));
    }
    const row = result.data as T | null;
    return row && row.company_id === companyId && (row.thread_id === undefined || row.thread_id === threadId) ? row : null;
  };
  const inThread = <T extends { company_id: string; thread_id: string }>(name: string, result: Result, optional = true) =>
    list<T>(name, result, companyId, missing, optional).filter(row => row.thread_id === threadId);

  type DraftRow = { id: string; company_id: string; thread_id: string; channel: string | null; text: string | null; attachments: Json; edited: boolean | null; needs_review: boolean | null; warnings: Json; variant: string | null; updated_at: string; estim_reply_safety_kind: string | null };
  const draftRows = inThread<DraftRow>('drafts', drafts as Result, false);
  const safetyRows = inThread<{ company_id: string; thread_id: string; draft_id: string; kind: string; policy_version: number; verified_at: string }>('draft_reply_safety', safety as Result);
  const lightRow = one<{ company_id: string; light_prices: boolean }>('company_autoreply_price', price as Result);
  const lightPrices = lightRow?.light_prices === true;

  // The rule the automatic send paths apply, with the same inputs they pass (light prices for the thread's channel and
  // the verified kind that is still valid for the draft's current text). Pure; a failure only hides the answer.
  const reasons = await Promise.all(draftRows.map(async d => {
    try {
      const r = await db.rpc('estim_autoreply_block_reason', {
        p_interpretation: t.interpretation ?? {}, p_draft_text: d.text ?? '', p_draft_attachments: d.attachments ?? [],
        p_light_prices: lightPrices, p_safe_kind: d.estim_reply_safety_kind ?? null,
      });
      if (r.error) return { known: false as const };
      return { known: true as const, reason: typeof r.data === 'string' ? r.data : null };
    } catch {
      return { known: false as const };
    }
  }));

  const holdRow = one<{ company_id: string; thread_id: string; by_person: boolean; held_at: string; person_text: string; warnings: Json; ai_text: string | null; ai_warnings: Json; ai_at: string | null }>('draft_person_holds', hold as Result);
  const overrideRow = one<{ company_id: string; thread_id: string; enabled: boolean }>('channel_autoreply_thread_overrides', override as Result);
  const quoteRows = inThread<{ id: string; company_id: string; thread_id: string; nr: string | null; version: number | null; status: string | null; lines: Json; owners: number | null; add_on: boolean | null; prisform: string | null; created_at: string }>('quotes', quotes as Result, false);
  const sentRows = inThread<{ company_id: string; thread_id: string; quote_nr: string; quote_version: number; prisform: string | null; decision: string | null; decided_at: string | null; decided_choice: Json; decided_reason: string | null; opened_at: string | null; expires_at: string | null; superseded_at: string | null; created_at: string }>('sent_quotes', sent as Result);
  const jobRows = inThread<{ id: string; company_id: string; thread_id: string; state: string; interpret: boolean | null; created_at: string; updated_at: string }>('ai_jobs', jobs as Result, false);
  const autoJobRows = inThread<{ company_id: string; thread_id: string; status: string; attempts: number | null; last_error: string | null; due_at: string | null; expires_at: string | null; updated_at: string }>('channel_autoreply_jobs', autoJobs as Result);
  const messageRows = inThread<{ id: string; company_id: string; thread_id: string; from: string; channel: string | null; delivery_status: string | null; delivery_error: string | null; approved_by: string | null; sent_at: string | null; created_at: string }>('messages', messages as Result, false);
  const auditRows = list<{ id: string; company_id: string; created_at: string; event: string; actor_name: string | null; approved_name: string | null }>('audit_log', audit as Result, companyId, missing, false);
  const noticeRows = inThread<{ company_id: string; thread_id: string; kind: string; created_at: string }>('inbox_notices', notices as Result);

  const truncated = ([
    ['messages', messageRows.length, DIAGNOSTIC_LIMITS.threadMessages],
    ['audit', auditRows.length, DIAGNOSTIC_LIMITS.threadAudit],
    ['quoteVersions', quoteRows.length, DIAGNOSTIC_LIMITS.quoteVersions],
    ['aiJobs', jobRows.length, DIAGNOSTIC_LIMITS.aiJobs],
  ] as const).filter(([, n, max]) => n >= max).map(([key]) => key);

  return {
    readAt: at.toISOString(),
    thread: {
      id: t.id, channel: t.channel, status: t.status, autopilot: t.autopilot, whatsappAutoOverride: t.whatsapp_auto_override,
      moduleOverride: overrideRow ? overrideRow.enabled : null, suggestedMerge: Boolean(t.suggested_merge_thread_id), lastMessageAt: t.last_message_at,
    },
    interpretation: t.interpretation,
    drafts: draftRows.map((d, i) => {
      const record = safetyRows.find(s => s.draft_id === d.id) ?? null;
      const reason = reasons[i]!;
      return {
        id: d.id, channel: d.channel, text: d.text, edited: d.edited, needsReview: d.needs_review, warnings: d.warnings,
        attachmentCount: Array.isArray(d.attachments) ? d.attachments.length : 0, variant: d.variant, updatedAt: d.updated_at,
        safetyKind: d.estim_reply_safety_kind ?? null,
        safetyRecord: record ? { kind: record.kind, policyVersion: record.policy_version, verifiedAt: record.verified_at } : null,
        blockReason: reason.known ? reason.reason : null,
        blockText: reason.known ? blockReasonText(reason.reason) : null,
        holdReasons: draftHoldReasons({ edited: d.edited, needsReview: d.needs_review, text: d.text }),
      };
    }),
    lightPrices,
    personHold: holdRow ? {
      byPerson: holdRow.by_person, heldAt: holdRow.held_at, personText: holdRow.person_text, warnings: holdRow.warnings,
      aiText: holdRow.ai_text, aiWarnings: holdRow.ai_warnings, aiAt: holdRow.ai_at,
    } : null,
    quoteVersions: quoteRows.map(q => ({
      id: q.id, nr: q.nr, version: q.version, status: q.status, lines: q.lines, owners: q.owners, addOn: q.add_on, prisform: q.prisform, createdAt: q.created_at,
    })),
    sentQuotes: sentRows.map(s => ({
      quoteNr: s.quote_nr, quoteVersion: s.quote_version, prisform: s.prisform, decision: s.decision, decidedAt: s.decided_at,
      decidedChoice: s.decided_choice, decidedReason: s.decided_reason, openedAt: s.opened_at, expiresAt: s.expires_at,
      supersededAt: s.superseded_at, createdAt: s.created_at,
    })),
    aiJobs: jobRows.map(aiJob(at.getTime())),
    autoreplyJobs: autoJobRows.map(autoreplyJob),
    messages: messageRows.map(m => ({
      id: m.id, from: m.from, channel: m.channel, status: m.delivery_status, error: redactDiagnostic(m.delivery_error),
      approvedByPerson: m.approved_by !== null, createdAt: m.created_at, sentAt: m.sent_at,
    })).reverse(),
    audit: auditRows.map(a => ({ id: a.id, createdAt: a.created_at, event: a.event, actorName: a.actor_name, approvedName: a.approved_name })),
    notices: noticeRows.map(n => ({ kind: n.kind, createdAt: n.created_at })),
    missing,
    truncated,
  };
}
