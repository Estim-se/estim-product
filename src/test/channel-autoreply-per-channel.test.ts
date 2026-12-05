import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const admin = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client.server', () => ({ supabaseAdmin: admin }));

import { autoReplyChannelOfThread, channelAutoReplyWorkerLive, parseChannelAutoReplyFlag } from '../../supabase/functions/_shared/channel-autoreply-flag';
import { activeChannelAutoReplyChannels, resetChannelAutoReplyLiveCache, threadUsesChannelAutoReply } from '@/lib/channel-autoreply-flag.server';
import { createChannelAutoReplyRunnerPort, type ChannelAutoReplyRuntime } from '@/lib/channel-autoreply-runtime';
import { runChannelAutoReply } from '@/lib/channel-autoreply-runner';
import { runConfiguredChannelAutoReplies } from '@/lib/channel-autoreply-worker.server';

const id = '10000000-0000-4000-8000-000000000001';
const companyId = '20000000-0000-4000-8000-000000000001';
const threadId = '30000000-0000-4000-8000-000000000001';
const triggerMessageId = '40000000-0000-4000-8000-000000000001';
const lease = '50000000-0000-4000-8000-000000000001';
const messageId = '60000000-0000-4000-8000-000000000001';
const reservation = '70000000-0000-4000-8000-000000000001';
const job = { id, companyId, threadId, triggerMessageId };
const CAPS = { version: 1, atomicSend: true, senderVerification: true, threadPermissions: true, documentReservations: true };

function threadDb(channel: string | null, error: unknown = null) {
  const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: channel === null ? null : { channel }, error }) };
  return { from: vi.fn(() => chain) };
}

beforeEach(() => { resetChannelAutoReplyLiveCache(); admin.rpc.mockReset(); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('CHANNEL_AUTOREPLY channel list', () => {
  it.each([
    [undefined, []], ['', []], ['0', []], ['true', []],
    ['email', ['email']], [' Email ', ['email']], ['whatsapp', ['whatsapp']],
    ['email,whatsapp', ['whatsapp', 'email']], ['whatsapp, email', ['whatsapp', 'email']], ['1', ['whatsapp', 'email']],
    ['email,sms', ['email']],
  ])('%j lists %j', (value, expected) => {
    expect(parseChannelAutoReplyFlag(value)).toEqual(expected);
  });
  it('maps stored thread channels to module channels', () => {
    expect(autoReplyChannelOfThread('wa')).toBe('whatsapp');
    expect(autoReplyChannelOfThread('email')).toBe('email');
    expect(autoReplyChannelOfThread('sms')).toBeNull();
    expect(autoReplyChannelOfThread(undefined)).toBeNull();
  });
});

describe('scheduled worker liveness', () => {
  it('is live only when the database answers true', async () => {
    expect(await channelAutoReplyWorkerLive(async () => ({ data: true, error: null }))).toBe(true);
    expect(await channelAutoReplyWorkerLive(async () => ({ data: false, error: null }))).toBe(false);
    expect(await channelAutoReplyWorkerLive(async () => ({ data: 'true', error: null }))).toBe(false);
  });
  it('counts missing SQL or a failed call as not live', async () => {
    expect(await channelAutoReplyWorkerLive(async () => ({ data: null, error: { code: '42883' } }))).toBe(false);
    expect(await channelAutoReplyWorkerLive(async () => { throw new Error('network'); })).toBe(false);
  });
});

describe('active channels on the app server', () => {
  it('makes no database call when the flag lists no channel', async () => {
    vi.stubEnv('CHANNEL_AUTOREPLY', '');
    expect(await activeChannelAutoReplyChannels()).toEqual([]);
    expect(admin.rpc).not.toHaveBeenCalled();
  });
  it('a listed channel stays inactive until the scheduled worker has run', async () => {
    vi.stubEnv('CHANNEL_AUTOREPLY', 'email');
    admin.rpc.mockResolvedValue({ data: false, error: null });
    expect(await activeChannelAutoReplyChannels()).toEqual([]);
    expect(admin.rpc).toHaveBeenCalledWith('estim_channel_autoreply_worker_live', {});
  });
  it('email only: email is active and WhatsApp keeps the existing controls', async () => {
    vi.stubEnv('CHANNEL_AUTOREPLY', 'email');
    admin.rpc.mockResolvedValue({ data: true, error: null });
    expect(await activeChannelAutoReplyChannels()).toEqual(['email']);
    expect(await threadUsesChannelAutoReply(threadDb('email') as never, threadId, companyId)).toBe(true);
    expect(await threadUsesChannelAutoReply(threadDb('wa') as never, threadId, companyId)).toBe(false);
  });
  it('caches liveness briefly instead of asking on every poll', async () => {
    vi.stubEnv('CHANNEL_AUTOREPLY', 'email');
    admin.rpc.mockResolvedValue({ data: true, error: null });
    await activeChannelAutoReplyChannels(); await activeChannelAutoReplyChannels();
    expect(admin.rpc).toHaveBeenCalledTimes(1);
  });
  it('refuses to guess when the conversation cannot be read', async () => {
    vi.stubEnv('CHANNEL_AUTOREPLY', 'email');
    admin.rpc.mockResolvedValue({ data: true, error: null });
    await expect(threadUsesChannelAutoReply(threadDb(null, { code: 'x' }) as never, threadId, companyId)).rejects.toThrow();
  });
});

describe('worker channel gate', () => {
  it('aborts a reserved WhatsApp job when only email is listed and keeps the draft', async () => {
    const responses: Record<string, unknown> = {
      estim_channel_autoreply_claim: { job, lease },
      estim_channel_autoreply_snapshot: { job, channel: 'whatsapp', setting: { channel: 'whatsapp', mode: 'always', leadMinutes: 120, waitMinutes: null },
        threadOverride: null, latestCustomerMessageId: triggerMessageId, lastCustomerAt: '2026-12-04T05:00:00Z',
        repliedSinceCustomer: false, draftSafe: true, senderEvidence: null },
      estim_channel_autoreply_prepare_send: { action: 'reserved', messageId, companyId, threadId, triggerMessageId, channel: 'whatsapp', reservation },
      estim_channel_autoreply_begin_dispatch: true,
    };
    const call = vi.fn(async (name: string, _args: Record<string, unknown>) => responses[name] ?? null);
    const runtime = { enabled: () => true, channelEnabled: (c: 'whatsapp' | 'email') => c === 'email', now: () => new Date('2026-12-04T06:00:00Z'),
      rpc: { call }, deliver: vi.fn<ChannelAutoReplyRuntime['deliver']>(async () => ({ sent: true, providerId: 'p' })) } satisfies ChannelAutoReplyRuntime;
    await runChannelAutoReply(job, createChannelAutoReplyRunnerPort(runtime));
    expect(call).toHaveBeenCalledWith('estim_channel_autoreply_abort_send', { p_job_id: id, p_lease: lease, p_reservation: reservation });
    expect(call).not.toHaveBeenCalledWith('estim_channel_autoreply_begin_dispatch', expect.anything());
    expect(runtime.deliver).not.toHaveBeenCalled();
  });
});

describe('worker heartbeat', () => {
  function workerDb(responses: Record<string, unknown>) {
    const rpc = vi.fn(async (name: string) => name in responses ? { data: responses[name], error: null } : { data: null, error: { code: '42883' } });
    return { db: { rpc } as never, rpc };
  }
  it('records the heartbeat after a run against ready runtime SQL', async () => {
    vi.stubEnv('CHANNEL_AUTOREPLY', 'email');
    const { db, rpc } = workerDb({ estim_channel_autoreply_capabilities: CAPS, estim_channel_autoreply_due: [], estim_channel_autoreply_heartbeat: null });
    const result = await runConfiguredChannelAutoReplies(db);
    expect(result).toMatchObject({ enabled: true, ready: true, processed: 0 });
    expect(rpc).toHaveBeenCalledWith('estim_channel_autoreply_heartbeat', {});
  });
  it('records no heartbeat when the runtime SQL is missing, so new jobs keep the existing path', async () => {
    vi.stubEnv('CHANNEL_AUTOREPLY', 'email');
    const { db, rpc } = workerDb({});
    const result = await runConfiguredChannelAutoReplies(db);
    expect(result.ready).toBe(false);
    expect(rpc).not.toHaveBeenCalledWith('estim_channel_autoreply_heartbeat', expect.anything());
  });
  it('does nothing when the flag lists no channel', async () => {
    vi.stubEnv('CHANNEL_AUTOREPLY', '0');
    const { db, rpc } = workerDb({ estim_channel_autoreply_capabilities: CAPS });
    const result = await runConfiguredChannelAutoReplies(db);
    expect(result.enabled).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
});
