// Admin Support Mode, phase 2: the diagnostics reader (src/lib/support/support-diagnostics.server.ts) and its rules
// against a fake service-role client. Every company read is filtered on the target company and checked again in code,
// no secret column is selected, error texts are redacted, numbers masked, user ids reduced to "a person", the only
// database function called is the pure estim_autoreply_block_reason and nothing is written. Synthetic; no network.
import { describe, expect, it } from 'vitest';
import { companyFeatures, readCompanyDiagnostics, readThreadDiagnostics } from '@/lib/support/support-diagnostics.server';
import {
  DIAGNOSTIC_COLUMNS,
  aiJobStuck,
  blockReasonText,
  draftHoldReasons,
  heartbeatLive,
  maskTail,
  redactDiagnostic,
} from '@/lib/support/support-diagnostics-rules';
import { supportDenyCode } from '@/lib/support/support-rules';

const TARGET = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';
const THREAD = '00000000-0000-4000-8000-0000000000a1';
const OTHER_THREAD = '00000000-0000-4000-8000-0000000000a2';
const NOW = new Date('2026-12-15T12:00:00Z');

type Call = { table: string; columns?: string; filters: [string, unknown][]; not: [string, string, unknown][] };
type Answer = { data?: unknown; error?: { code?: string } | null };
type RpcCall = { name: string; args: Record<string, unknown> };

/** A fake client: records every query and rpc; writes and storage throw. */
function fakeDb(answers: Record<string, Answer | ((call: Call) => Answer)>, rpcAnswer: (call: RpcCall) => Answer = () => ({ data: null })) {
  const calls: Call[] = [];
  const rpcs: RpcCall[] = [];
  const db = {
    from(table: string) {
      const call: Call = { table, filters: [], not: [] };
      calls.push(call);
      const result = () => {
        const a = answers[table];
        const out = typeof a === 'function' ? a(call) : a ?? { data: [], error: null };
        return { data: out.data ?? null, error: out.error ?? null };
      };
      const q: Record<string, unknown> = {
        select(columns: string) { call.columns = columns; return q; },
        eq(column: string, value: unknown) { call.filters.push([column, value]); return q; },
        not(column: string, op: string, value: unknown) { call.not.push([column, op, value]); return q; },
        order() { return q; },
        limit() { return q; },
        maybeSingle: async () => result(),
        insert() { throw new Error('write: insert'); },
        update() { throw new Error('write: update'); },
        delete() { throw new Error('write: delete'); },
        upsert() { throw new Error('write: upsert'); },
        then(resolve: (v: unknown) => void, reject: (e: unknown) => void) { return Promise.resolve(result()).then(resolve, reject); },
      };
      return q;
    },
    async rpc(name: string, args: Record<string, unknown>) {
      const call = { name, args };
      rpcs.push(call);
      const out = rpcAnswer(call);
      return { data: out.data ?? null, error: out.error ?? null };
    },
    get storage(): never { throw new Error('storage touched'); },
    get functions(): never { throw new Error('functions touched'); },
  };
  return { db: db as never, calls, rpcs };
}
const code = async (p: Promise<unknown>) => { try { await p; return 'passed'; } catch (e) { return supportDenyCode(e) ?? String(e); } };
const GLOBAL = new Set(['channel_autoreply_worker_heartbeat', 'inbox_notify_heartbeat']);
const SECRET_COLUMNS = ['grant_id', 'token_hash', 'pdf_path', 'accepted_pdf_path', 'decided_ip_hash', 'content_md5', 'input', 'output', 'request_id', 'provider_message_id', 'connected_by', 'requested_by', 'updated_by', 'user_id', 'snapshot', 'inbound_address', 'created_by'];

function expectScoped(calls: Call[]) {
  for (const call of calls) {
    const cols = (call.columns ?? '').split(',');
    for (const secret of SECRET_COLUMNS) expect(cols, `${call.table} selects ${secret}`).not.toContain(secret);
    expect(call.columns, `${call.table} selects *`).not.toContain('*');
    if (GLOBAL.has(call.table)) { expect(call.filters).toEqual([]); continue; }
    const key = call.table === 'companies' ? 'id' : 'company_id';
    expect(call.filters, `${call.table} is not filtered on the company`).toContainEqual([key, TARGET]);
  }
}

describe('diagnostic rules', () => {
  it('redacts tokens, keys, signed URLs and credentials but keeps the readable error', () => {
    const raw = 'Nylas 401 Bearer abcdefghijklmnop12345 for https://user:pass@api.example.test/v3?token=s3cr3t&x=1 api_key=sk-live-1234567890abcdef eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig grant_id: 8f2c1a9e-0000-4000-8000-123456789abc acc_AbCdEfGh1234 whsec_abcdefgh12345678 0123456789abcdefABCDEF0123456789abcdef';
    const out = redactDiagnostic(raw)!;
    expect(out).toContain('Nylas 401');
    for (const leaked of ['abcdefghijklmnop12345', 'user:pass', 's3cr3t', 'sk-live-1234567890abcdef', 'eyJhbGciOiJIUzI1NiJ9', '8f2c1a9e-0000-4000-8000-123456789abc', 'acc_AbCdEfGh1234', 'whsec_abcdefgh12345678', '0123456789abcdefABCDEF0123456789abcdef']) {
      expect(out).not.toContain(leaked);
    }
  });

  it('keeps Swedish words, record ids and short texts, and cuts long ones', () => {
    expect(redactDiagnostic('Skickningsfel: mottagaren svarade inte (skickades 3 gånger)')).toBe('Skickningsfel: mottagaren svarade inte (skickades 3 gånger)');
    expect(redactDiagnostic(`tråd ${THREAD} saknas`)).toBe(`tråd ${THREAD} saknas`);
    expect(redactDiagnostic(null)).toBeNull();
    expect(redactDiagnostic(42)).toBeNull();
    expect(redactDiagnostic('fel '.repeat(200))!.length).toBeLessThanOrEqual(401);
  });

  it('masks identifiers to their last four characters', () => {
    expect(maskTail('+46701234567')).toBe('…4567');
    expect(maskTail('123')).toBe('•••');
    expect(maskTail('')).toBeNull();
    expect(maskTail(null)).toBeNull();
  });

  it('marks queued or running AI jobs older than ten minutes as stuck', () => {
    const now = NOW.getTime();
    expect(aiJobStuck({ state: 'queued', updated_at: '2026-12-15T11:40:00Z' }, now)).toBe(true);
    expect(aiJobStuck({ state: 'running', updated_at: '2026-12-15T11:55:00Z' }, now)).toBe(false);
    expect(aiJobStuck({ state: 'done', updated_at: '2026-12-01T00:00:00Z' }, now)).toBe(false);
    expect(aiJobStuck({ state: 'queued', updated_at: 'nonsense' }, now)).toBe(false);
  });

  it('reads heartbeats and block reasons in words', () => {
    expect(heartbeatLive('2026-12-15T11:55:00Z', NOW.getTime())).toBe(true);
    expect(heartbeatLive('2026-12-15T11:40:00Z', NOW.getTime())).toBe(false);
    expect(heartbeatLive(null, NOW.getTime())).toBe(false);
    expect(blockReasonText(null)).toMatch(/Ingen spärr/);
    expect(blockReasonText('confidence')).toMatch(/inte säker nog/);
    expect(blockReasonText('price')).toMatch(/pris/);
    expect(draftHoldReasons({ edited: true, needsReview: true, text: '' })).toHaveLength(3);
    expect(draftHoldReasons({ edited: false, needsReview: false, text: 'Hej' })).toEqual([]);
  });

  it('never lists a secret column', () => {
    for (const [name, columns] of Object.entries(DIAGNOSTIC_COLUMNS)) {
      for (const secret of SECRET_COLUMNS) expect(columns.split(','), `${name} lists ${secret}`).not.toContain(secret);
    }
  });
});

describe('companyFeatures', () => {
  it('follows the flag rules: live for all, off for none, test mode only where ticked', () => {
    const env = { TEST_COMPANY: 'true', SUPPORT_MODE: 'test', INBOX_READABLE: 'live', PRICE_GAP_BOX: 'test' };
    const list = companyFeatures(env, new Set(['SUPPORT_MODE', 'PRICE_GAP_BOX_EMAIL']));
    const get = (name: string) => list.find(f => f.name === name)!;
    expect(get('SUPPORT_MODE').on).toBe(true);
    expect(get('INBOX_READABLE').on).toBe(true);
    expect(get('PRICE_GAP_BOX')).toMatchObject({ on: true, parts: ['email'] });
    expect(companyFeatures({ SUPPORT_MODE: 'test' }, new Set(['SUPPORT_MODE'])).find(f => f.name === 'SUPPORT_MODE')!.on).toBe(false);
    expect(companyFeatures({ TEST_COMPANY: 'true', SUPPORT_MODE: 'off' }, new Set(['SUPPORT_MODE'])).find(f => f.name === 'SUPPORT_MODE')!.on).toBe(false);
  });
});

const companyAnswers = (): Record<string, Answer> => ({
  companies: { data: { id: TARGET, whatsapp_auto_reply: true, settings: [true, false, true, false, false, false, false, true] } },
  channels: { data: [
    { id: 'ch1', company_id: TARGET, type: 'whatsapp', phone_number_id: '109876543210', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
    { id: 'ch2', company_id: OTHER, type: 'whatsapp', phone_number_id: '555555555555', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
  ] },
  email_connections: { data: [{ company_id: TARGET, email: 'info@kund.test', provider: 'unipile', status: 'active', watch_address: null, last_event_at: '2026-12-15T11:00:00Z', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' }] },
  whatsapp_requests: { data: [{ company_id: TARGET, status: 'failed', failure_reason: 'Meta 400 access_token=EAAB1234567890abcdef', phone_e164: '+46701234567', display_name: 'Kund AB', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-02T00:00:00Z' }] },
  company_channel_autoreply: { data: [{ company_id: TARGET, channel: 'email', mode: 'auto', wait_minutes: 5, lead_minutes: null, quiet_from: 22, quiet_to: 7, updated_at: '2026-12-01T00:00:00Z' }] },
  company_autoreply_price: { error: { code: '42P01' } },
  feature_tests: { data: [{ company_id: TARGET, flag: 'SUPPORT_MODE' }, { company_id: OTHER, flag: 'CASES_EMAIL' }] },
  channel_autoreply_worker_heartbeat: { data: { last_run_at: '2026-12-15T11:58:00Z' } },
  inbox_notify_heartbeat: { error: { code: '42P01' } },
  ai_jobs: { data: [
    { id: 'j1', company_id: TARGET, thread_id: THREAD, state: 'queued', interpret: true, created_at: '2026-12-15T11:00:00Z', updated_at: '2026-12-15T11:00:00Z' },
    { id: 'j2', company_id: OTHER, thread_id: OTHER_THREAD, state: 'failed', interpret: true, created_at: '2026-12-15T11:00:00Z', updated_at: '2026-12-15T11:00:00Z' },
  ] },
  ai_calls: { data: [{ company_id: TARGET, step: 'write-reply', model: 'claude', prompt_version: 'v9', error: 'gateway 401 Authorization: Bearer abcdefghijklmnopqrstuvwxyz', duration_ms: 1200, input_tokens: 10, output_tokens: 5, created_at: '2026-12-15T11:00:00Z' }] },
  channel_autoreply_jobs: { data: [{ company_id: TARGET, thread_id: THREAD, status: 'dead', attempts: 3, last_error: 'x-estim-secret: hunter2hunter2', due_at: null, expires_at: null, created_at: '2026-12-15T10:00:00Z', updated_at: '2026-12-15T10:00:00Z' }] },
  messages: { data: [{ company_id: TARGET, thread_id: THREAD, channel: 'email', from: 'vv', delivery_status: 'failed', delivery_error: 'Unipile 403 ?token=abc123secret', created_at: '2026-12-15T10:00:00Z' }] },
});

describe('readCompanyDiagnostics', () => {
  it('reads only the target company, without secret columns, and redacts and masks', async () => {
    const { db, calls, rpcs } = fakeDb(companyAnswers());
    const d = await readCompanyDiagnostics(db, TARGET, { TEST_COMPANY: 'true', SUPPORT_MODE: 'test', CHANNEL_AUTOREPLY: 'email', N8N_WA_SEND_URL: 'https://n8n.example.test/hook?secret=x' }, () => NOW);
    expectScoped(calls);
    expect(rpcs).toEqual([]);
    expect(d.channels).toEqual([{ type: 'whatsapp', number: '…3210', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }]);
    expect(d.whatsappRequests[0]).toMatchObject({ phone: '…4567', status: 'failed' });
    expect(d.whatsappRequests[0]!.failureReason).not.toContain('EAAB1234567890abcdef');
    expect(d.aiJobs).toHaveLength(1);
    expect(d.aiJobs[0]).toMatchObject({ id: 'j1', stuck: true });
    expect(d.aiErrors[0]!.error).not.toContain('abcdefghijklmnopqrstuvwxyz');
    expect(d.aiErrors[0]!.tokens).toBe(15);
    expect(d.autoreplyJobs[0]!.lastError).not.toContain('hunter2');
    expect(d.deliveryErrors[0]!.error).not.toContain('abc123secret');
    expect(d.autoReply).toMatchObject({ companyWhatsappAutoReply: true, moduleChannels: ['email'], workerLive: true, lightPrices: [] });
    expect(d.sending).toEqual({ whatsappSendConfigured: true });
    expect(JSON.stringify(d)).not.toContain('n8n.example.test');
    expect(d.missing).toEqual(['company_autoreply_price']);
    expect(d.inboxNotifyLastRunAt).toBeNull();
    expect(d.features.find(f => f.name === 'SUPPORT_MODE')!.on).toBe(true);
    expect(d.features.find(f => f.name === 'CASES')!.on).toBe(false);
    expect(d.documentSettings).toHaveLength(8);
    expect(JSON.stringify(d)).not.toContain(OTHER);
    // Only rows with an error are asked for.
    expect(calls.find(c => c.table === 'ai_calls')!.not).toEqual([['error', 'is', null]]);
    expect(calls.find(c => c.table === 'messages')!.not).toEqual([['delivery_error', 'is', null]]);
  });

  it('refuses another company id and a failed read of a required table', async () => {
    expect(await code(readCompanyDiagnostics(fakeDb({ ...companyAnswers(), companies: { data: { id: OTHER } } }).db, TARGET, {}, () => NOW))).toBe('no_company');
    expect(await code(readCompanyDiagnostics(fakeDb({ ...companyAnswers(), ai_jobs: { error: { code: '57014' } } }).db, TARGET, {}, () => NOW))).toBe('read_failed');
    expect(await code(readCompanyDiagnostics(fakeDb({ ...companyAnswers(), companies: { error: { code: '57014' } } }).db, TARGET, {}, () => NOW))).toBe('read_failed');
  });

  it('reports WhatsApp sending as not configured when the address is unset', async () => {
    const d = await readCompanyDiagnostics(fakeDb(companyAnswers()).db, TARGET, {}, () => NOW);
    expect(d.sending.whatsappSendConfigured).toBe(false);
    expect(d.autoReply.moduleChannels).toEqual([]);
  });
});

const threadAnswers = (): Record<string, Answer | ((call: Call) => Answer)> => ({
  threads: { data: { id: THREAD, company_id: TARGET, channel: 'wa', status: 'svar', autopilot: false, whatsapp_auto_override: null, interpretation: { confidence: 'låg' }, suggested_merge_thread_id: null, last_message_at: '2026-12-15T11:00:00Z' } },
  drafts: { data: [
    { id: 'd1', company_id: TARGET, thread_id: THREAD, channel: 'wa', text: 'Pris 4 500 kr', attachments: [{ name: 'Offert #1002' }], edited: false, needs_review: false, warnings: [], variant: null, updated_at: '2026-12-15T11:00:00Z', estim_reply_safety_kind: null },
    { id: 'd9', company_id: OTHER, thread_id: THREAD, channel: 'wa', text: 'annat företag', attachments: [], edited: false, needs_review: false, warnings: [], variant: null, updated_at: '2026-12-15T11:00:00Z', estim_reply_safety_kind: null },
  ] },
  draft_reply_safety: { data: [{ company_id: TARGET, thread_id: THREAD, draft_id: 'd1', kind: 'question', policy_version: 1, verified_at: '2026-12-15T10:00:00Z' }] },
  draft_person_holds: { data: null },
  quotes: { data: [{ id: 'q1', company_id: TARGET, thread_id: THREAD, nr: '1002', version: 2, status: 'utkast', lines: [], owners: 1, add_on: false, prisform: 'fast', created_at: '2026-12-15T10:00:00Z' }] },
  sent_quotes: { data: [] },
  ai_jobs: { data: [] },
  channel_autoreply_jobs: { error: { code: 'PGRST205' } },
  channel_autoreply_thread_overrides: { data: { company_id: TARGET, thread_id: THREAD, enabled: false } },
  messages: { data: [
    { id: 'm2', company_id: TARGET, thread_id: THREAD, from: 'ai', channel: 'wa', delivery_status: 'sent', delivery_error: null, approved_by: null, sent_at: '2026-12-15T11:00:00Z', created_at: '2026-12-15T11:00:00Z' },
    { id: 'm1', company_id: TARGET, thread_id: THREAD, from: 'vv', channel: 'wa', delivery_status: 'failed', delivery_error: 'token=abcd1234efgh', approved_by: '00000000-0000-4000-8000-000000000009', sent_at: null, created_at: '2026-12-15T10:00:00Z' },
    { id: 'mx', company_id: TARGET, thread_id: OTHER_THREAD, from: 'vv', channel: 'wa', delivery_status: 'sent', delivery_error: null, approved_by: null, sent_at: null, created_at: '2026-12-15T09:00:00Z' },
  ] },
  audit_log: { data: [{ id: 'a1', company_id: TARGET, created_at: '2026-12-15T10:00:00Z', event: 'Utkast skapat', actor_name: 'estim', approved_name: '' }] },
  inbox_notices: { data: [] },
  company_autoreply_price: { data: { company_id: TARGET, channel: 'whatsapp', light_prices: true, updated_at: '2026-12-01T00:00:00Z' } },
});

describe('readThreadDiagnostics', () => {
  it('reads one conversation of the company and asks the pure block rule with the send paths\' inputs', async () => {
    const { db, calls, rpcs } = fakeDb(threadAnswers(), () => ({ data: 'confidence' }));
    const d = await readThreadDiagnostics(db, TARGET, THREAD, () => NOW);
    expectScoped(calls);
    for (const call of calls.filter(c => !['threads', 'audit_log', 'company_autoreply_price'].includes(c.table))) {
      expect(call.filters, call.table).toContainEqual(['thread_id', THREAD]);
    }
    expect(calls.find(c => c.table === 'audit_log')!.filters).toContainEqual(['after->>thread_id', THREAD]);
    expect(calls.find(c => c.table === 'company_autoreply_price')!.filters).toContainEqual(['channel', 'whatsapp']);
    expect(rpcs).toEqual([{ name: 'estim_autoreply_block_reason', args: {
      p_interpretation: { confidence: 'låg' }, p_draft_text: 'Pris 4 500 kr', p_draft_attachments: [{ name: 'Offert #1002' }], p_light_prices: true, p_safe_kind: null,
    } }]);
    expect(d.drafts).toHaveLength(1);
    expect(d.drafts[0]).toMatchObject({ id: 'd1', blockReason: 'confidence', attachmentCount: 1, safetyKind: null, safetyRecord: { kind: 'question' } });
    expect(d.drafts[0]!.blockText).toMatch(/inte säker nog/);
    expect(d.thread).toMatchObject({ channel: 'wa', moduleOverride: false, suggestedMerge: false });
    expect(d.messages.map(m => m.id)).toEqual(['m1', 'm2']);
    expect(d.messages[0]).toMatchObject({ approvedByPerson: true });
    expect(d.messages[0]!.error).not.toContain('abcd1234efgh');
    expect(JSON.stringify(d)).not.toContain('00000000-0000-4000-8000-000000000009');
    expect(d.missing).toEqual(['channel_autoreply_jobs']);
    expect(JSON.stringify(d)).not.toContain('annat företag');
  });

  it('refuses a conversation of another company before anything else is read', async () => {
    const answers = { ...threadAnswers(), threads: { data: null } };
    const { db, calls, rpcs } = fakeDb(answers);
    expect(await code(readThreadDiagnostics(db, TARGET, OTHER_THREAD, () => NOW))).toBe('not_found');
    expect(calls.map(c => c.table)).toEqual(['threads']);
    expect(calls[0]!.filters).toEqual([['id', OTHER_THREAD], ['company_id', TARGET]]);
    expect(rpcs).toEqual([]);
    const spoofed = fakeDb({ ...threadAnswers(), threads: { data: { id: THREAD, company_id: OTHER } } });
    expect(await code(readThreadDiagnostics(spoofed.db, TARGET, THREAD, () => NOW))).toBe('not_found');
  });

  it('shows no block answer when the rule cannot be asked, and never guesses one', async () => {
    const { db } = fakeDb(threadAnswers(), () => ({ error: { code: '42883' } }));
    const d = await readThreadDiagnostics(db, TARGET, THREAD, () => NOW);
    expect(d.drafts[0]).toMatchObject({ blockReason: null, blockText: null });
  });

  it('refuses a failed read of a required table', async () => {
    expect(await code(readThreadDiagnostics(fakeDb({ ...threadAnswers(), messages: { error: { code: '57014' } } }).db, TARGET, THREAD, () => NOW))).toBe('read_failed');
  });
});
