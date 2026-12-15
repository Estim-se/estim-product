// Send with warnings (flag SEND_WITH_WARNINGS, parts email and whatsapp): a draft that waits for review no longer
// locks Skicka for a person, and the person's send goes through estim_prepare_send_reviewed. The AI's paths are not
// touched. The SQL itself is checked on real PostgreSQL in docs/channels/tests/send-with-warnings-sql.test.ts.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Thread } from '../data/inbox';
import { canSendDraft } from '../lib/can-send-draft';
import { FEATURE_FLAGS, registryProblems, type FeatureInfo } from '../../supabase/functions/_shared/feature-flag';
import { SEND_WITH_WARNINGS_TEXT, sendWithWarningsOn } from '../lib/send-with-warnings';
import { missingSendFunction, preparePersonSend, type PrepareSend } from '../lib/send-with-warnings.server';

const TID = '33333333-3333-4333-8333-333333333333';
const read = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8');
type Env = Record<string, string | undefined>;
const PAGE: Env = { TEST_COMPANY: 'true', SEND_WITH_WARNINGS: 'test' };
const TICK = { company_id: 'c1', flag: 'SEND_WITH_WARNINGS_EMAIL' };

/** A database double: the tick rows the page saved and what the two send functions answer. */
function fakeDb(answer: { ticks?: unknown[]; reviewed?: PrepareSend; ordinary?: PrepareSend } = {}) {
  const rpc = vi.fn(async (name: string): Promise<PrepareSend> => name === 'estim_prepare_send_reviewed'
    ? answer.reviewed ?? { data: 'reviewed-id', error: null }
    : answer.ordinary ?? { data: 'ordinary-id', error: null });
  const in_ = vi.fn(async () => ({ data: answer.ticks ?? [], error: null }));
  const from = vi.fn(() => ({ select: () => ({ in: in_ }) }));
  return { db: { rpc, from }, rpc, from, in_ };
}
const names = (rpc: ReturnType<typeof vi.fn>) => rpc.mock.calls.map(call => call[0]);

describe('send with warnings: the flag', () => {
  it('is listed with the two channels as its parts', () => {
    expect(FEATURE_FLAGS.SEND_WITH_WARNINGS.parts).toEqual(['email', 'whatsapp']);
    expect(registryProblems(FEATURE_FLAGS as Record<string, FeatureInfo>)).toEqual([]);
  });

  it('is on for a conversation only with the part for its channel ("wa" is WhatsApp)', () => {
    const ws = (parts: Record<string, string[]> | null) => ({ data: { features: parts ? { on: [], parts, testCompany: false, testCompanies: true } : undefined } });
    expect(sendWithWarningsOn(ws({ SEND_WITH_WARNINGS: ['email'] }), 'email')).toBe(true);
    expect(sendWithWarningsOn(ws({ SEND_WITH_WARNINGS: ['email'] }), 'wa')).toBe(false);
    expect(sendWithWarningsOn(ws({ SEND_WITH_WARNINGS: ['whatsapp'] }), 'wa')).toBe(true);
    expect(sendWithWarningsOn(ws({ SEND_WITH_WARNINGS: ['whatsapp'] }), 'email')).toBe(false);
    expect(sendWithWarningsOn(ws({ SEND_WITH_WARNINGS: ['email', 'whatsapp'] }), 'form')).toBe(false);
    expect(sendWithWarningsOn(ws({ QUESTION_LIST: ['email'] }), 'email')).toBe(false);
    expect(sendWithWarningsOn(ws({}), 'email')).toBe(false);
    expect(sendWithWarningsOn(ws(null), 'email')).toBe(false);
    expect(sendWithWarningsOn(null, 'email')).toBe(false);
  });

  it('ends the lines with a reply that is not sent automatically, written for someone who never saw a lock', () => {
    expect(SEND_WITH_WARNINGS_TEXT.open).toBe('Det här svaret skickas inte automatiskt. Skicka det själv när du har kontrollerat punkterna ovan.');
    // The person decides whether to send, and nothing recalls the lock this flag lifts.
    for (const word of ['låst', 'lås', 'AI:n']) expect(SEND_WITH_WARNINGS_TEXT.open.includes(word)).toBe(false);
    expect(SEND_WITH_WARNINGS_TEXT.open).not.toContain('–');
  });
});

describe('send with warnings: the send button', () => {
  type GateThread = Pick<Thread, 'pendingSender' | 'waWin'>;
  const thread: GateThread = { pendingSender: null, waWin: true };
  const waiting = { text: 'Hej, det blir 6000 kr.', v: 'std', ch: 'email', att: [], edited: false, review: true } as never;

  it('is locked for a draft that waits for review, as today, with the part off', () => {
    expect(canSendDraft(thread, waiting, true)).toMatchObject({ ok: false, reason: 'Avstängd: ändra texten enligt varningen innan du skickar.' });
    expect(canSendDraft(thread, { ...(waiting as object), edited: true } as never, true).ok).toBe(true);
  });

  it('is free for a person with the part on; the lines stay visible', () => {
    expect(canSendDraft(thread, waiting, true, true)).toMatchObject({ ok: true, reason: undefined });
    expect(canSendDraft(thread, { ...(waiting as object), review: false } as never, true, true).ok).toBe(true);
  });

  it('keeps every other block with the part on', () => {
    const blocked = (draft: object, t: GateThread = thread) => canSendDraft(t, { ...(waiting as object), ...draft } as never, true, true);
    expect(blocked({ busy: true }).reason).toContain('Vänta tills AI:n');
    expect(blocked({ text: '  ' }).reason).toContain('skriv ett meddelande');
    expect(blocked({ ch: 'sms' }).reason).toContain('SMS');
    expect(blocked({ ch: 'wa' }, { pendingSender: null, waWin: false }).ok).toBe(false);
    expect(blocked({ ch: 'email' }, { pendingSender: { name: null, email: 'x@y.se', phone: null, source: 'unverified' }, waWin: true }).ok).toBe(false);
    expect(canSendDraft(thread, waiting, false, true).ok).toBe(true);
    expect(canSendDraft(thread, undefined, true, true).ok).toBe(false);
  });
});

describe('send with warnings: the person\'s send on the server', () => {
  it('is today\'s one call with the part off: no tick read, only estim_prepare_send', async () => {
    // Test companies off (a saved tick counts for nothing), and the emergency stop "off".
    for (const env of [{}, { TEST_COMPANY: 'true', SEND_WITH_WARNINGS: 'off' }] as Env[]) {
      const f = fakeDb({ ticks: [TICK] });
      expect(await preparePersonSend(f.db, 'c1', TID, 'email', env)).toEqual({ data: 'ordinary-id', error: null });
      expect(names(f.rpc)).toEqual(['estim_prepare_send']);
      expect(f.from).not.toHaveBeenCalled();
    }
  });

  it('reads the tick only when the page decides, and sends through estim_prepare_send_reviewed where it is ticked', async () => {
    // The page decides and this company has not ticked it: the ordinary send, which still refuses the waiting draft.
    const unticked = fakeDb({ ticks: [] });
    expect(await preparePersonSend(unticked.db, 'c1', TID, 'email', PAGE)).toEqual({ data: 'ordinary-id', error: null });
    expect(names(unticked.rpc)).toEqual(['estim_prepare_send']);
    const ticked = fakeDb({ ticks: [TICK] });
    expect(await preparePersonSend(ticked.db, 'c1', TID, 'email', PAGE)).toEqual({ data: 'reviewed-id', error: null });
    expect(names(ticked.rpc)).toEqual(['estim_prepare_send_reviewed']);
    expect(ticked.in_).toHaveBeenCalledWith('company_id', ['c1']);
    // The same company, a channel that is not ticked.
    const other = fakeDb({ ticks: [TICK] });
    expect(await preparePersonSend(other.db, 'c1', TID, 'wa', PAGE)).toEqual({ data: 'ordinary-id', error: null });
    expect(names(other.rpc)).toEqual(['estim_prepare_send']);
  });

  it('does not read a tick for live parts, or for a channel no feature handles', async () => {
    const live = fakeDb();
    expect(await preparePersonSend(live.db, 'c1', TID, 'email', { SEND_WITH_WARNINGS: 'email' })).toEqual({ data: 'reviewed-id', error: null });
    expect(live.from).not.toHaveBeenCalled();
    const form = fakeDb({ ticks: [TICK] });
    expect(await preparePersonSend(form.db, 'c1', TID, 'form', PAGE)).toEqual({ data: 'ordinary-id', error: null });
    expect(form.from).not.toHaveBeenCalled();
    expect(names(form.rpc)).toEqual(['estim_prepare_send']);
  });

  it('keeps today\'s lock until the SQL is applied: a missing function falls back to the ordinary send', async () => {
    for (const code of ['PGRST202', '42883']) {
      const f = fakeDb({ ticks: [TICK], reviewed: { data: null, error: { code, message: 'function missing' } }, ordinary: { data: null, error: { code: 'P0001', message: 'Draft required' } } });
      expect(await preparePersonSend(f.db, 'c1', TID, 'email', PAGE)).toEqual({ data: null, error: { code: 'P0001', message: 'Draft required' } });
      expect(names(f.rpc)).toEqual(['estim_prepare_send_reviewed', 'estim_prepare_send']);
      expect(missingSendFunction({ code, message: 'function missing' })).toBe(true);
    }
    expect(missingSendFunction(null)).toBe(false);
    expect(missingSendFunction({ code: 'P0001', message: 'Draft required' })).toBe(false);
  });

  it('answers with any other error of the reviewed send and does not try the ordinary one', async () => {
    const refused = { data: null, error: { code: 'P0001', message: 'Already sending' } };
    const f = fakeDb({ ticks: [TICK], reviewed: refused });
    expect(await preparePersonSend(f.db, 'c1', TID, 'email', PAGE)).toEqual(refused);
    expect(names(f.rpc)).toEqual(['estim_prepare_send_reviewed']);
  });

  it('never touches the functions that reserve an automatic send', () => {
    const server = read('src/lib/send-with-warnings.server.ts');
    const sql = read('docs/channels/send-with-warnings.sql');
    for (const text of [server, sql]) for (const name of ['estim_prepare_auto_send', 'estim_channel_autoreply_prepare_send', 'estim_autoreply_block_reason']) expect(text).not.toContain(name);
    // The person's send goes through the helper only.
    const functions = read('src/lib/channel.functions.ts');
    expect(functions).toContain('preparePersonSend(db, thread.data.company_id, data.id, thread.data.channel)');
    expect(functions).not.toContain("rpc('estim_prepare_send'");
  });
});
