import { describe, expect, it } from 'vitest';
import { canManageCompany, invitationStatus, parseLogin, parseAccept, INVITATION_DAYS, sessionAlreadyEnded, accessErrorMessage, ALREADY_MEMBER_MESSAGE, loginOutcome, loginAllowed, adminWithoutActiveCompany, linkError, parseInspect, memberChangeErrorMessage, PROVIDER_CALL_REMOVAL_MESSAGE, savedChangeMessage, INVITE_JUNK_HINT } from '@/lib/access-rules';
describe('R1b access rules', () => {
  it('binds owners to their own company', () => { expect(canManageCompany(false, { company_id: 'a', role: 'ägare' }, 'b')).toBe(false); expect(canManageCompany(false, { company_id: 'a', role: 'ägare' }, 'a')).toBe(true); });
  it('denies administration to company users', () => { expect(canManageCompany(false, { company_id: 'a', role: 'användare' }, 'a')).toBe(false); });
  it('permits platform administration', () => { expect(canManageCompany(true, null, 'b')).toBe(true); });
  it('requires passwords with at least ten characters', () => { expect(() => parseLogin({ email: 'a@example.com', password: '123456789' })).toThrow(); expect(parseLogin({ email: 'a@example.com', password: '1234567890' }).password).toHaveLength(10); });
  it('uses seven-day invitations', () => { expect(INVITATION_DAYS).toBe(7); });
  it('rejects an invitation at its exact expiry', () => { expect(invitationStatus({ accepted_at: null, revoked_at: null, expires_at: '2026-11-18T00:00:00Z' }, Date.parse('2026-11-18T00:00:00Z'))).toBe('Utgången'); });
  it('rejects revoked invitations', () => { expect(invitationStatus({ accepted_at: null, revoked_at: '2026-11-17', expires_at: '2026-11-25' }, Date.parse('2026-11-18'))).toBe('Återkallad'); });
  it('rejects previously accepted invitations', () => { expect(invitationStatus({ accepted_at: '2026-11-17', revoked_at: null, expires_at: '2026-11-25' })).toBe('Accepterad'); });
  it('treats an already ended session as signed out after an accepted invitation', () => {
    expect(sessionAlreadyEnded(null)).toBe(true);
    for (const status of [401, 403, 404]) expect(sessionAlreadyEnded({ status })).toBe(true);
    for (const status of [400, 429, 500, undefined]) expect(sessionAlreadyEnded({ status })).toBe(false);
  });
  it('bounds invitation inputs before validation', () => { expect(() => parseAccept({ token: 'a'.repeat(64), name: 'a'.repeat(30001), password: '1234567890' })).toThrow(); });
});

describe('access error texts', () => {
  it('translates the SQL exceptions to Swedish', () => {
    expect(accessErrorMessage({ message: 'Already a member' }, 'x')).toBe(ALREADY_MEMBER_MESSAGE);
    expect(accessErrorMessage({ message: 'Last owner' }, 'x')).toBe('Företaget måste ha minst en ägare.');
    expect(accessErrorMessage({ message: 'Not allowed' }, 'x')).toBe('Du saknar behörighet.');
    expect(accessErrorMessage({ message: 'Invalid member' }, 'x')).toBe('Personen är inte längre medlem.');
  });
  it('explains a removal stopped by a provider-bound Samtal call (#120), and only for a removal', () => {
    const stopped = { message: 'provider_call_tenant_mismatch' };
    expect(memberChangeErrorMessage(stopped, true)).toBe(PROVIDER_CALL_REMOVAL_MESSAGE);
    expect(PROVIDER_CALL_REMOVAL_MESSAGE).toContain('kan inte tas bort just nu');
    expect(memberChangeErrorMessage(stopped, false)).toBe('Ändringen kunde inte sparas.');
    expect(memberChangeErrorMessage({ message: 'Last owner' }, true)).toBe('Företaget måste ha minst en ägare.');
    expect(memberChangeErrorMessage({ message: 'boom' }, true)).toBe('Ändringen kunde inte sparas.');
  });
  it('never claims the last-owner rule for an unknown error', () => {
    for (const error of [{ message: 'duplicate key value' }, { message: '' }, {}, null, undefined]) {
      expect(accessErrorMessage(error, 'Ändringen kunde inte sparas.')).toBe('Ändringen kunde inte sparas.');
    }
  });
});

describe('login outcome', () => {
  it('reports no access only after a proven password and a completed lockout update', () => {
    expect(loginOutcome(true, true, true)).toBe('ok');
    expect(loginOutcome(true, true, false)).toBe('no_access');
    expect(loginOutcome(false, true, false)).toBe('denied');
    expect(loginOutcome(true, false, false)).toBe('denied');
    expect(loginOutcome(false, true, true)).toBe('denied');
  });
});

describe('platform admin with a deactivated company', () => {
  it('lets a platform admin sign in whatever the company state, and anyone else only with an active company', () => {
    expect(loginAllowed(true, false)).toBe(true);
    expect(loginAllowed(true, true)).toBe(true);
    expect(loginAllowed(false, true)).toBe(true);
    expect(loginAllowed(false, false)).toBe(false);
  });
  it('gives only a platform admin without an active company the administration-only workspace', () => {
    expect(adminWithoutActiveCompany(true, null)).toBe(true);
    expect(adminWithoutActiveCompany(true, 'company')).toBe(false);
    expect(adminWithoutActiveCompany(false, null)).toBe(false);
  });
});

describe('email link errors', () => {
  it('finds error or error_code in the query or the fragment', () => {
    expect(linkError('?token=abc', '#error=access_denied&error_code=otp_expired')).toBe(true);
    expect(linkError('?token=abc&error=access_denied', '')).toBe(true);
    expect(linkError('?error_code=otp_expired', '')).toBe(true);
    expect(linkError('?token=abc', '#access_token=x&type=invite')).toBe(false);
    expect(linkError('', '')).toBe(false);
  });
  it('accepts only 64 hex characters as an invitation token', () => {
    expect(parseInspect({ token: 'ab'.repeat(32) }).token).toHaveLength(64);
    expect(() => parseInspect({ token: 'g'.repeat(64) })).toThrow();
    expect(() => parseInspect({ token: 'a'.repeat(63) })).toThrow();
  });
  it('reminds the inviter about the junk folder after an invitation mail, and only then', () => {
    const cid = '11111111-1111-4111-8111-111111111111', id = '22222222-2222-4222-8222-222222222222';
    expect(savedChangeMessage({ kind: 'invite', companyId: cid, email: 'Ny@Volt.test', role: 'användare' })).toBe(`Inbjudan är skickad till ny@volt.test. ${INVITE_JUNK_HINT}`);
    expect(savedChangeMessage({ kind: 'resend', companyId: cid, id })).toBe(`Inbjudan är skickad igen. ${INVITE_JUNK_HINT}`);
    expect(savedChangeMessage({ kind: 'company', name: 'Volt El', email: 'agare@volt.test' })).toBe(`Företaget är skapat och inbjudan är skickad till agare@volt.test. ${INVITE_JUNK_HINT}`);
    expect(savedChangeMessage({ kind: 'revoke', companyId: cid, id })).toBe('Ändringen är sparad.');
    expect(savedChangeMessage({ kind: 'active', companyId: cid, active: false }, 'E-posten är frånkopplad.')).toBe('Ändringen är sparad. E-posten är frånkopplad.');
  });
});
