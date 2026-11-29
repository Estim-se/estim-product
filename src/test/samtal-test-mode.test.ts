import { describe, expect, it } from 'vitest';
import { samtalCompanyAllowed, samtalPilotCompanies, samtalTestAllowed, samtalTestSendBlocked, transcriptSegments } from '@/lib/samtal/test-mode';
import { samtalThreadConfirmed } from '@/lib/samtal/send-guard.server';

// Synthetic company ids only: pilot companies come from configuration, never from code.
const PILOT = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222';
const env = { SAMTAL_PILOT_COMPANY_IDS: ` ${PILOT.toUpperCase()} , not-a-uuid ` };

describe('Samtal pilot companies', () => {
  it('reads the pilot companies from configuration, ignoring malformed entries and case', () => {
    expect([...samtalPilotCompanies(env)]).toEqual([PILOT]);
    expect(samtalPilotCompanies({}).size).toBe(0);
  });
  it('offers Testsamtal and processing only to configured pilot companies', () => {
    expect(samtalTestAllowed(PILOT, env)).toBe(true);
    expect(samtalTestAllowed(OTHER, env)).toBe(false);
    expect(samtalTestAllowed(null, env)).toBe(false);
    expect(samtalCompanyAllowed(PILOT, env)).toBe(true);
    expect(samtalCompanyAllowed(OTHER, env)).toBe(false);
    // Without configuration nothing is allowed.
    expect(samtalTestAllowed(PILOT, {})).toBe(false);
  });
  it('turns pasted lines into ordered segments with speakers', () => {
    expect(transcriptSegments('Kund: Hej\n\nDaniel: Hej, vad gäller det?')).toEqual([
      { start: 0, end: 6, speaker: 'Kund', text: 'Hej' },
      { start: 6, end: 12, speaker: 'Daniel', text: 'Hej, vad gäller det?' },
    ]);
  });
});

describe('Samtal sending protection', () => {
  it('blocks external sending of every thread with a Samtal message, in every company, unless explicitly enabled', () => {
    expect(samtalTestSendBlocked(PILOT, true, env)).toBe(true);
    expect(samtalTestSendBlocked(OTHER, true, {})).toBe(true);
    expect(samtalTestSendBlocked(OTHER, false, {})).toBe(false);
    expect(samtalTestSendBlocked(PILOT, true, { SAMTAL_ALLOW_EXTERNAL_SEND: '1' })).toBe(false);
    expect(samtalTestSendBlocked(PILOT, true, { SAMTAL_ALLOW_EXTERNAL_SEND: 'yes' })).toBe(true);
  });
});

describe('Samtal send block: only threads confirmed to come from Samtal are stopped', () => {
  // A fake service client: query builder calls return itself; awaiting gives `result`, or throws when it is an Error.
  const fake = (result: unknown) => {
    const read: string[] = [];
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'limit']) q[m] = () => q;
    q['then'] = (a: (v: unknown) => unknown, b: (e: unknown) => unknown) => (result instanceof Error ? Promise.reject(result) : Promise.resolve(result)).then(a, b);
    return { client: { from(t: string) { read.push(t); return q; } } as never, read };
  };
  const T = '22222222-2222-4222-8222-222222222222';
  const blocked = async (client: never, channel: string) => samtalTestSendBlocked(PILOT, await samtalThreadConfirmed(client, PILOT, T, channel), {});

  it('a failed lookup (error or exception) sends an ordinary email or WhatsApp thread as before', async () => {
    for (const failure of [{ data: null, error: { code: '57014' } }, new Error('network')])
      for (const channel of ['email', 'wa']) {
        expect(await samtalThreadConfirmed(fake(failure).client, PILOT, T, channel)).toBe(false);
        expect(await blocked(fake(failure).client, channel)).toBe(false);
      }
  });
  it('an ordinary thread without a Samtal message is sent', async () => {
    expect(await blocked(fake({ data: [], error: null }).client, 'wa')).toBe(false);
  });
  it('a thread confirmed from Samtal is stopped: a Samtal message found, or a Samtal thread even when the lookup fails', async () => {
    expect(await blocked(fake({ data: [{ id: 'm' }], error: null }).client, 'wa')).toBe(true);
    const samtalThread = fake({ data: null, error: { code: '57014' } });
    expect(await blocked(samtalThread.client, 'samtal')).toBe(true);
    expect(samtalThread.read).toEqual([]);
    // SAMTAL_ALLOW_EXTERNAL_SEND=1 lifts the block as before.
    expect(samtalTestSendBlocked(PILOT, await samtalThreadConfirmed(fake({ data: [{ id: 'm' }], error: null }).client, PILOT, T, 'wa'), { SAMTAL_ALLOW_EXTERNAL_SEND: '1' })).toBe(false);
  });
});
