import { describe, expect, it } from 'vitest';
import { samtalCompanyAllowed, samtalPilotCompanies, samtalTestAllowed, samtalTestSendBlocked, transcriptSegments } from '@/lib/samtal/test-mode';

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
