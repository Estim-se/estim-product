// Cases, the WhatsApp adapter (flag CASES, part `whatsapp`, off by default; rules in
// supabase/functions/_shared/case-routing.ts, reads and records in case-store.ts, shared with the email adapter).
// The conversation is the customer's WhatsApp chat: every WhatsApp thread of that customer. The incoming payload has
// no quoted-reply context id (n8n sends channel, phone_number_id, customer fields, text, provider_message_id and
// sent_at only), so the signal is the chat itself: its current case is the one estim_receive would join (the newest
// open thread), else the latest one, and the classifier chooses among the chat's open and won cases.
//
// With the part off (or any other channel) the message goes to estim_receive with exactly today's arguments and
// nothing else is read or called. A missing table or function, an unreadable chat or a refused case write also falls
// back to estim_receive, so a message is never lost to the routing.
import { featurePartsForCompany } from '../../supabase/functions/_shared/feature-flag';
import { type CasePlan, type CaseSignals, classifierCases, conversationCases, planCase } from '../../supabase/functions/_shared/case-routing';
import { CASE_CLASSIFY_TOOL, CASE_CLASSIFY_VERSION, classifyCase, type ToolCall } from '../../supabase/functions/_shared/case-classify';
import { CASE_THREAD_COLUMNS, caseSqlMissing, type CaseThreadRow, loadCases, loadLatestCompanyMessage, recordCasePlan } from '../../supabase/functions/_shared/case-store';
import { normalizePhone } from './customer-links';

type Env = Record<string, string | undefined>;
type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the app's typed client and the tests' fake share this module
type Db = any;

/** The validated incoming message (src/lib/channel-rules.ts parseIncoming). */
export interface IncomingMessage {
  channel: 'wa' | 'email' | 'sms';
  phone_number_id: string;
  customer_phone?: string | undefined;
  customer_email?: string | undefined;
  customer_name?: string | undefined;
  text: string;
  provider_message_id: string;
  sent_at?: string | undefined;
}

export interface ReceiveResult {
  /** The receive function's answer, as estim_receive gives it ({ id, job_id, duplicate }). */
  saved: RpcResult;
  /** AI jobs queued for the other cases the message concerns; the route starts them after the main job. */
  linkedJobs: string[];
  /** Stored in a won case (keep_status): a failed AI start must leave it 'vunnen'. */
  keepWon: boolean;
}

const today = async (db: Db, companyId: string, input: IncomingMessage): Promise<ReceiveResult> =>
  ({ saved: await db.rpc('estim_receive', { cid: companyId, payload: input }), linkedJobs: [], keepWon: false });

/** The model call for the classifier: Lovable's AI gateway (LOVABLE_API_KEY, server-only), else Anthropic. */
export function caseClassifyCall(env: Env = process.env, request: typeof fetch = fetch): ToolCall {
  return async (opts) => {
    const lovable = env['LOVABLE_API_KEY'];
    const key = lovable || env['ANTHROPIC_API_KEY'];
    if (!key) throw new Error('ai_not_configured');
    const configured = (opts.model ?? env['ANTHROPIC_MODEL_FAST'] ?? 'claude-haiku-5-5').replace(/^anthropic\//, '');
    const gateway = Boolean(lovable);
    const started = Date.now();
    const response = await request(gateway ? 'https://ai.gateway.lovable.dev/v1/messages' : 'https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: gateway
        ? { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Lovable-AIG-SDK': 'fetch' }
        : { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({
        model: gateway ? `anthropic/${configured}` : configured, max_tokens: opts.maxTokens, system: opts.system,
        messages: opts.messages, tools: [opts.tool], tool_choice: { type: 'tool', name: opts.tool.name },
      }),
    });
    if (!response.ok) throw new Error(`ai_http_${response.status}`);
    const body = await response.json().catch(() => null) as
      | { model?: string; usage?: { input_tokens?: number; output_tokens?: number }; content?: { type: string; name?: string; input?: unknown }[] }
      | null;
    const tool = body?.content?.find(c => c.type === 'tool_use' && c.name === CASE_CLASSIFY_TOOL.name);
    if (!tool) throw new Error('ai_invalid_output');
    return { data: tool.input, model: body?.model ?? configured, inputTokens: body?.usage?.input_tokens ?? 0, outputTokens: body?.usage?.output_tokens ?? 0, durationMs: Date.now() - started };
  };
}

/** The same daily AI budget as the mail pipeline (AI_ENABLED, AI_DAILY_CAP per company); a failed count is no budget. */
async function aiBudget(db: Db, companyId: string, env: Env): Promise<boolean> {
  if (env['AI_ENABLED'] === 'false') return false;
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const used = await db.from('ai_calls').select('id', { count: 'exact', head: true }).eq('company_id', companyId).gte('created_at', since);
  if (used.error) return false;
  const cap = Number(env['AI_DAILY_CAP']);
  return (used.count ?? 0) < (Number.isFinite(cap) && cap > 0 ? cap : 150);
}

type ChatRow = CaseThreadRow & { created_at: string | null };

/** The customer estim_receive would pick (oldest with the same normalised phone) and their WhatsApp threads. */
async function loadChat(db: Db, companyId: string, phone: string): Promise<{ customer: string | null; rows: ChatRow[] } | null> {
  const digits = normalizePhone(phone);
  if (!digits) return null;
  // Any spacing or prefix between the digits; code then compares the normalised numbers as estim_norm_phone does.
  const pattern = `%${digits.slice(-9).split('').join('%')}%`;
  const customers = await db.from('customers').select('id,phone,created_at').eq('company_id', companyId).ilike('phone', pattern).limit(20);
  if (customers.error) return null;
  const same = ((customers.data ?? []) as { id: string; phone: string | null; created_at: string | null }[])
    .filter(c => normalizePhone(c.phone) === digits)
    .sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''));
  const customer = same[0]?.id ?? null;
  if (!customer) return { customer: null, rows: [] };
  const threads = await db.from('threads').select(`${CASE_THREAD_COLUMNS},created_at`).eq('company_id', companyId).eq('channel', 'wa')
    .eq('customer_id', customer).order('last_message_at', { ascending: false }).limit(30);
  if (threads.error) return null;
  return { customer, rows: (threads.data ?? []) as ChatRow[] };
}

const isOpen = (status: string): boolean => status !== 'vunnen' && status !== 'stangd';

/** The chat's current case: the newest open thread (the one estim_receive joins), else the latest thread. */
export function chatAnchor(rows: readonly ChatRow[]): string | null {
  const open = rows.filter(r => isOpen(r.status)).sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
  return open[0]?.id ?? rows[0]?.id ?? null;
}

/** The classifier call in the ai_calls log, under the sorting step and without message content. */
async function logClassify(db: Db, companyId: string, log: Awaited<ReturnType<typeof classifyCase>>['log'], cases: number): Promise<void> {
  const res = await db.from('ai_calls').insert({
    company_id: companyId, step: 'triage-email', model: log.model ?? null, prompt_version: CASE_CLASSIFY_VERSION,
    input: { cases, channel: 'wa' }, output: { accepted: log.accepted, entries: log.entries ?? 0, rejected: log.rejected ?? 0 },
    error: log.error ?? null, duration_ms: log.durationMs ?? null, input_tokens: log.inputTokens ?? null, output_tokens: log.outputTokens ?? null,
  });
  if (res.error) console.error('[receive-message] could not log case classification');
}

/**
 * Receives one incoming channel message. Only a WhatsApp message with CASES' `whatsapp` part on for the company is
 * routed to its case; everything else is estim_receive with today's arguments.
 */
export async function receiveIncoming(db: Db, companyId: string, input: IncomingMessage, env: Env = process.env, call?: ToolCall): Promise<ReceiveResult> {
  if (input.channel !== 'wa' || !input.customer_phone || input.customer_email) return today(db, companyId, input);
  const parts = await featurePartsForCompany(name => env[name], db, companyId, 'CASES');
  if (!parts.includes('whatsapp')) return today(db, companyId, input);

  const routed = await routeWhatsApp(db, companyId, input, env, call).catch(() => null);
  if (!routed) return today(db, companyId, input);
  return storeWhatsApp(db, companyId, input, routed.plan, routed.rows);
}

/** Reads the chat, asks the classifier when it can change the route, then the rules. null: today's path. */
async function routeWhatsApp(db: Db, companyId: string, input: IncomingMessage, env: Env, call?: ToolCall): Promise<{ plan: CasePlan; rows: ChatRow[] } | null> {
  const chat = await loadChat(db, companyId, input.customer_phone ?? '');
  if (!chat) return null;
  const anchor = chatAnchor(chat.rows);
  const signals: CaseSignals = anchor ? { caseId: anchor, chat: true } : {};
  const load = await loadCases(db, companyId, chat.rows, { channel: 'wa', signals });
  if (load === 'retry' || load === 'missing') return null;
  const shown = classifierCases(signals, load.cases, load.conversations);
  const convIds = conversationCases(signals, load.cases, load.conversations).map(c => c.id);
  const latestCompany = shown.length && convIds.length
    ? await loadLatestCompanyMessage(db, companyId, convIds, load.conversations)
    : null;
  let result: Awaited<ReturnType<typeof classifyCase>> | null = null;
  if (shown.length && (await aiBudget(db, companyId, env))) {
    result = await classifyCase(call ?? caseClassifyCall(env), { subject: '', text: input.text }, shown, undefined, latestCompany);
    await logClassify(db, companyId, result.log, shown.length);
  }
  const plan = planCase(signals, load.cases, result?.answers ?? null, {
    rejected: result?.rejected ?? 0,
    conversations: load.conversations,
    messageText: input.text,
    latestCompany,
  });
  return { plan, rows: chat.rows };
}

/** Stores the message where the plan says, then records the plan. Anything refused takes today's path. */
async function storeWhatsApp(db: Db, companyId: string, input: IncomingMessage, plan: CasePlan, rows: readonly ChatRow[]): Promise<ReceiveResult> {
  const known = rows.map(r => r.id);
  const { route } = plan;
  // The keys estim_case_receive and estim_case_receive_new read; the customer is the thread's (the anchor's).
  const payload = { channel: 'wa', text: input.text, provider_message_id: input.provider_message_id, ...(input.sent_at ? { sent_at: input.sent_at } : {}) };
  let saved: RpcResult;
  let joined = false;
  if (route.mode !== 'new') {
    saved = await db.rpc('estim_case_receive', { cid: companyId, payload, target_thread: route.target, mode: route.mode });
    if (saved.error) {
      if (!caseSqlMissing(saved.error)) console.error('[receive-message] case receive refused, stored as today');
      return today(db, companyId, input);
    }
  } else if (!rows.some(r => isOpen(r.status))) {
    // No open thread in the chat: estim_receive creates the new case, as it does today.
    saved = await db.rpc('estim_receive', { cid: companyId, payload: input });
    if (saved.error) return { saved, linkedJobs: [], keepWon: false };
  } else {
    // An open thread exists, so estim_receive would join it: the new case is made next to it, already in the anchor's
    // conversation (estim_case_receive_new, docs/channels/case-receive-new.sql; missing or refused: today's path).
    if (!plan.conversationAnchor) return today(db, companyId, input);
    saved = await db.rpc('estim_case_receive_new', { cid: companyId, payload, anchor: plan.conversationAnchor });
    if (saved.error) {
      if (!caseSqlMissing(saved.error)) console.error('[receive-message] new case refused, stored as today');
      return today(db, companyId, input);
    }
    joined = true;
  }
  const result = saved.data as { duplicate?: boolean; id?: string; job_id?: string } | null;
  if (!result || result.duplicate || !result.id) return { saved, linkedJobs: [], keepWon: false };
  // A new case must be a new thread: if the receive joined one of the chat's threads, nothing is recorded.
  if (route.mode === 'new' && known.includes(result.id)) return { saved, linkedJobs: [], keepWon: false };
  const recorded = await recordCasePlan(db, { companyId, plan, threadId: result.id, channel: 'wa', providerMessageId: input.provider_message_id, tag: 'receive-message', joined });
  // WhatsApp's route does not wait for the AI, so a linked case left without a job (recorded.notUpdated) is only logged.
  return { saved, linkedJobs: recorded.jobs, keepWon: route.mode === 'keep_status' };
}
