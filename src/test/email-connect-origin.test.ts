import { describe, expect, it } from 'vitest';
import { CONNECT_ORIGIN_KEY, CONNECT_ORIGIN_TTL_MS, rememberConnectOrigin, takeConnectOrigin } from '@/lib/email-connect-origin';
import { CUSTOMER_STEPS, startStepIndex } from '@/lib/onboarding-customer';

// After the mailbox login the owner returns to where the login started: the onboarding's Kanaler step, else Kanaler.
function store() {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
}
const at = (id: string) => CUSTOMER_STEPS.findIndex(s => s.id === id);
const ok = { status: 'confirmed' };

describe('where the mailbox login was started', () => {
  it('returns to the onboarding once when the login started there', () => {
    const s = store();
    rememberConnectOrigin(s, 'onboarding', 1_000);
    expect(takeConnectOrigin(s, 2_000)).toBe('onboarding');
    expect(takeConnectOrigin(s, 2_000)).toBeNull();
  });
  it('a login started from Kanaler clears an older onboarding note', () => {
    const s = store();
    rememberConnectOrigin(s, 'onboarding', 1_000);
    rememberConnectOrigin(s, null, 1_500);
    expect(takeConnectOrigin(s, 2_000)).toBeNull();
  });
  it('ignores a note older than the 30-minute sign-in link, from the future, or malformed', () => {
    const s = store();
    rememberConnectOrigin(s, 'onboarding', 0);
    expect(takeConnectOrigin(s, CONNECT_ORIGIN_TTL_MS + 1)).toBeNull();
    rememberConnectOrigin(s, 'onboarding', 0);
    expect(takeConnectOrigin(s, CONNECT_ORIGIN_TTL_MS)).toBe('onboarding');
    rememberConnectOrigin(s, 'onboarding', 5_000);
    expect(takeConnectOrigin(s, 1_000)).toBeNull();
    for (const raw of ['{', 'null', '{"origin":"/admin","at":1}', '{"origin":"onboarding"}']) {
      s.data.set(CONNECT_ORIGIN_KEY, raw);
      expect(takeConnectOrigin(s, 2)).toBeNull();
      expect(s.data.has(CONNECT_ORIGIN_KEY)).toBe(false);
    }
  });
  it('never throws when storage is blocked', () => {
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } };
    expect(() => rememberConnectOrigin(blocked, 'onboarding', 1)).not.toThrow();
    expect(takeConnectOrigin(blocked, 1)).toBeNull();
  });
});

describe('the step the onboarding opens on', () => {
  const before = { company: ok, team: ok, prices: ok };
  it('opens on Kanaler after the mailbox login instead of one step early', () => {
    expect(startStepIndex(before)).toBe(at('documents'));
    expect(startStepIndex(before, 'channels')).toBe(at('channels'));
  });
  it('returns to Kanaler also when later steps are already confirmed', () => {
    expect(startStepIndex({ ...before, ai: ok })).toBe(at('review'));
    expect(startStepIndex({ ...before, ai: ok }, 'channels')).toBe(at('channels'));
  });
  it('never skips an unconfirmed earlier step', () => {
    expect(startStepIndex({}, 'channels')).toBe(at('welcome'));
    expect(startStepIndex({ company: ok, team: ok }, 'channels')).toBe(at('prices'));
  });
});
