import { describe, expect, it } from 'vitest';
import { brandedEmailHtml } from '../../supabase/functions/_shared/notify-layout';
import { chooseInvitationView, classifySendError, inspectFromLookup, inviteEmailContent, inviteIdempotencyKey, parseAcceptNew, parseAcceptSignedIn, parseInviteToken, readLookup, type InspectResult } from '@/lib/invite-rules';

const pending = (over: Partial<Extract<InspectResult, { status: 'pending' }>> = {}): InspectResult => ({ status: 'pending', email: 'b@example.com', companyName: 'Bygg AB', inviterName: 'Anna', account: 'none', platform: false, ...over });
const row = { status: 'pending', id: 'i1', company_id: 'c1', email: 'B@Example.com', role: 'användare', company_name: 'Bygg AB', inviter_name: 'Anna', account: 'password', platform: false, user_id: 'u1', membership: 'none' };

describe('readLookup', () => {
  it('reads a complete row and lower-cases the address', () => {
    expect(readLookup(row)).toMatchObject({ status: 'pending', id: 'i1', email: 'b@example.com', account: 'password', membership: 'none', platform: false });
  });
  it('treats anything unexpected as invalid', () => {
    for (const value of [null, 'x', {}, { status: 'weird' }, { ...row, account: 'admin' }, { ...row, membership: undefined }, { ...row, id: 1 }]) {
      expect(readLookup(value)).toEqual({ status: 'invalid' });
    }
  });
});

describe('inspectFromLookup', () => {
  it('reports membership before anything else and never a user id', () => {
    expect(inspectFromLookup(readLookup({ ...row, status: 'accepted', membership: 'this' }))).toEqual({ status: 'member', companyName: 'Bygg AB', email: 'b@example.com' });
    expect(inspectFromLookup(readLookup({ ...row, membership: 'other' }))).toEqual({ status: 'other_company', email: 'b@example.com' });
    expect(JSON.stringify(inspectFromLookup(readLookup(row)))).not.toContain('u1');
  });
  it('turns accepted, revoked, expired and inactive into invalid with the inviter name', () => {
    for (const status of ['accepted', 'revoked', 'expired', 'inactive']) {
      expect(inspectFromLookup(readLookup({ ...row, status }))).toEqual({ status: 'invalid', inviterName: 'Anna' });
    }
  });
  it('says "already a member" only for a pending or accepted invitation', () => {
    for (const status of ['revoked', 'expired', 'inactive']) expect(inspectFromLookup(readLookup({ ...row, status, membership: 'this' })).status).toBe('invalid');
    expect(inspectFromLookup(readLookup({ ...row, membership: 'this' })).status).toBe('member');
  });
});

describe('chooseInvitationView', () => {
  it('shows a wrong signed-in account before any form, also on an already used link', () => {
    expect(chooseInvitationView(pending(), 'a@example.com')).toEqual({ view: 'wrong_account', current: 'a@example.com', invited: 'b@example.com' });
    expect(chooseInvitationView({ status: 'member', companyName: 'Bygg AB', email: 'b@example.com' }, 'a@example.com').view).toBe('wrong_account');
    expect(chooseInvitationView({ status: 'other_company', email: 'b@example.com' }, 'a@example.com').view).toBe('wrong_account');
  });
  it('picks each of the remaining views', () => {
    expect(chooseInvitationView({ status: 'disabled' }, null)).toEqual({ view: 'disabled' });
    expect(chooseInvitationView({ status: 'invalid', inviterName: 'Anna' }, 'a@example.com')).toEqual({ view: 'invalid', inviterName: 'Anna' });
    expect(chooseInvitationView({ status: 'member', companyName: 'Bygg AB', email: 'b@example.com' }, null).view).toBe('member');
    expect(chooseInvitationView({ status: 'other_company', email: 'b@example.com' }, null).view).toBe('other_company');
    expect(chooseInvitationView(pending({ account: 'passwordless' }), 'b@example.com')).toEqual({ view: 'signed_in', companyName: 'Bygg AB' });
    expect(chooseInvitationView(pending({ account: 'none' }), null).view).toBe('new_account');
    expect(chooseInvitationView(pending({ account: 'unconfirmed' }), null).view).toBe('new_account');
    expect(chooseInvitationView(pending({ account: 'passwordless' }), null).view).toBe('passwordless');
    expect(chooseInvitationView(pending({ account: 'password' }), null)).toEqual({ view: 'existing', companyName: 'Bygg AB', email: 'b@example.com', signedIn: false });
  });
  it('asks a signed-in account with a password for that password, so a password chosen by someone else never joins', () => {
    expect(chooseInvitationView(pending({ account: 'password' }), 'B@Example.com')).toEqual({ view: 'existing', companyName: 'Bygg AB', email: 'b@example.com', signedIn: true });
  });
  it('never offers the new-account form to a platform admin', () => {
    expect(chooseInvitationView(pending({ account: 'unconfirmed', platform: true }), null).view).toBe('passwordless');
    expect(chooseInvitationView(pending({ account: 'password', platform: true }), null).view).toBe('existing');
  });
});

describe('sending rules', () => {
  it('builds a stable idempotency key per invitation and token', () => {
    expect(inviteIdempotencyKey('0b6e', 'abcdef0123456789ffff')).toBe('invite:0b6e:abcdef0123456789');
  });
  it('revokes only when the provider surely did not send', () => {
    for (const m of ['resend_disabled', 'resend_not_configured', 'resend_invalid_to', 'resend_400', 'resend_422', 'resend_429']) expect(classifySendError(new Error(m)), m).toBe('not_sent');
    for (const m of ['resend_409', 'resend_500', 'resend_503', 'resend_no_id', 'The operation was aborted due to timeout', 'fetch failed']) expect(classifySendError(new Error(m)), m).toBe('unknown');
    expect(classifySendError('weird')).toBe('unknown');
  });
});

describe('invitation mail', () => {
  const link = 'https://app.estim.se/inbjudan?token=' + 'a'.repeat(64);
  it('names the inviter and company, links our own token and escapes names', () => {
    const content = inviteEmailContent({ inviterName: '<b>Eve</b>', companyName: 'Bygg & El <AB>', link });
    expect(content.subject).toBe('Inbjudan till Bygg & El <AB> i estim');
    const html = brandedEmailHtml({ preheader: content.preheader, iconEntity: '&#9993;&#65038;', heading: content.heading, paragraphs: content.paragraphs, button: content.button, footer: content.footer, appUrl: 'https://app.estim.se' });
    expect(html).toContain('&lt;b&gt;Eve&lt;/b&gt; har bjudit in dig till <b>Bygg &amp; El &lt;AB&gt;</b> i estim.');
    expect(html).not.toContain('<b>Eve</b>');
    expect(html).toContain(`href="${link}"`);
    expect(content.text).toContain(link);
  });
  it('welcomes the first owner of a new company without naming anyone', () => {
    const content = inviteEmailContent({ inviterName: 'Admin', companyName: 'Nya Bygg AB', link, newCompany: true });
    expect(content.heading).toBe('Välkommen till estim');
    expect(content.paragraphs[0]).toBe('**Nya Bygg AB** har lagts upp i estim, och du är inbjuden som ägare.');
    expect(content.text).not.toContain('Admin');
  });
  it('works without an inviter name and strips control characters', () => {
    const content = inviteEmailContent({ inviterName: '  ', companyName: 'Bygg\r\nAB', link });
    expect(content.paragraphs[0]).toBe('Du har blivit inbjuden till **Bygg AB** i estim.');
    expect(content.subject).not.toMatch(/[\r\n]/);
  });
});

describe('input', () => {
  it('accepts only a 64-hex token and bounded names and passwords', () => {
    expect(() => parseInviteToken({ token: 'x'.repeat(64) })).toThrow();
    expect(parseInviteToken({ token: 'A'.repeat(64) }).token).toBe('A'.repeat(64));
    expect(() => parseAcceptNew({ token: 'a'.repeat(64), name: ' ', password: '1234567890' })).toThrow();
    expect(() => parseAcceptNew({ token: 'a'.repeat(64), name: 'Maja', password: 'short' })).toThrow();
    expect(() => parseAcceptSignedIn({ token: 'a'.repeat(64) })).toThrow();
    expect(parseAcceptSignedIn({ token: 'a'.repeat(64), name: ' Maja ', password: '1234567890' })).toEqual({ token: 'a'.repeat(64), name: 'Maja', password: '1234567890' });
  });
});
