import { describe, expect, it } from 'vitest';
import { companyRemoval, isSessionRecovery } from '@/lib/auth-events';
import { REMOVED_NOTICE, SIGNED_OUT_NOTICE, setSignOutNotice, takeSignOutNotice } from '@/lib/auth-notice';

describe('isSessionRecovery', () => {
  it('treats SIGNED_IN for the loaded user as a tab-focus recovery', () => {
    expect(isSessionRecovery('SIGNED_IN', 'u1', 'u1')).toBe(true);
  });
  it('keeps real sign-ins, account switches and other events', () => {
    expect(isSessionRecovery('SIGNED_IN', 'u1', null)).toBe(false);
    expect(isSessionRecovery('SIGNED_IN', 'u2', 'u1')).toBe(false);
    expect(isSessionRecovery('SIGNED_IN', undefined, 'u1')).toBe(false);
    expect(isSessionRecovery('USER_UPDATED', 'u1', 'u1')).toBe(false);
    expect(isSessionRecovery('SIGNED_OUT', 'u1', 'u1')).toBe(false);
  });
});

describe('companyRemoval (P9)', () => {
  it('signs out a user whose company disappeared between two reads', () => {
    const first = companyRemoval('u1', 'u1', null, true, false);
    expect(first).toEqual({ removed: false, companyUser: 'u1' });
    expect(companyRemoval('u1', 'u1', first.companyUser, false, false)).toEqual({ removed: true, companyUser: null });
  });
  it('keeps platform admins signed in', () => {
    expect(companyRemoval('u1', 'u1', 'u1', false, true)).toEqual({ removed: false, companyUser: null });
  });
  it('never signs out a user who never had a company in this tab', () => {
    expect(companyRemoval('u1', 'u1', null, false, false)).toEqual({ removed: false, companyUser: null });
  });
  it("ignores reads across an account switch, such as opening another account's invitation link", () => {
    // The new account (u2) has no company yet; the earlier company belonged to u1.
    expect(companyRemoval('u2', 'u2', 'u1', false, false)).toEqual({ removed: false, companyUser: 'u1' });
    // A read that started for u1 but finished after the switch to u2 is not evaluated.
    expect(companyRemoval('u1', 'u2', 'u1', true, false)).toEqual({ removed: false, companyUser: 'u1' });
    expect(companyRemoval(null, 'u1', 'u1', false, false)).toEqual({ removed: false, companyUser: 'u1' });
  });
});

describe('sign-out notice', () => {
  it("is shown once and only with the app's own texts", () => {
    setSignOutNotice(REMOVED_NOTICE);
    expect(takeSignOutNotice()).toBe(REMOVED_NOTICE);
    expect(takeSignOutNotice()).toBe('');
    setSignOutNotice(SIGNED_OUT_NOTICE);
    expect(takeSignOutNotice()).toBe(SIGNED_OUT_NOTICE);
    setSignOutNotice('<b>anything</b>');
    expect(takeSignOutNotice()).toBe('');
  });
  it('survives blocked storage', () => {
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => {} } as unknown as Storage;
    expect(() => setSignOutNotice(REMOVED_NOTICE, blocked)).not.toThrow();
    expect(takeSignOutNotice(blocked)).toBe('');
  });
});
