import { describe, expect, it } from 'vitest';
import {
  DAY_MS, accountWarningMail, companyDeletionText, companyWarningMail, deletionDate, disconnectReason, dueWarningDay,
  mailboxStatusText, parseRetentionSettings, parseWarningDays, plainText, warningDaysProblem,
} from '@/lib/retention-rules';
import { accountDeletionText } from '@/lib/no-company';
import { formSettings } from '@/components/estim/retention-settings';

const NOW = Date.parse('2027-03-01T08:00:00Z');
const daysAgo = (d: number) => new Date(NOW - d * DAY_MS).toISOString();
const WARN = [14, 9, 4, 3, 2, 1];

describe('warning days', () => {
  it('follows the database rule: 1-10 days, 1-365, before the deletion, one at least a week ahead', () => {
    expect(warningDaysProblem(WARN, 90)).toBeNull();
    expect(warningDaysProblem([], 90)).toMatch(/mellan 1 och 10/);
    expect(warningDaysProblem([11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1], 90)).toMatch(/mellan 1 och 10/);
    expect(warningDaysProblem([3, 2, 1], 90)).toMatch(/7 dagar/);
    expect(warningDaysProblem([90, 7], 90)).toMatch(/före raderingsdagen/);
    expect(warningDaysProblem([7, 0], 90)).toMatch(/mellan 1 och 365/);
  });
  it('reads "14, 9 4" as numbers, largest first, and refuses anything else', () => {
    expect(parseWarningDays('4, 14 9,9')).toEqual([14, 9, 4]);
    expect(parseWarningDays('14, nio')).toBeNull();
    expect(parseWarningDays('')).toBeNull();
  });
  it('validates the whole form on the server', () => {
    const ok = { accountDays: 90, companyDays: 90, accountWarningDays: WARN, companyWarningDays: [30, 7], accountDeletionEnabled: false, companyDeletionEnabled: true };
    expect(parseRetentionSettings(ok)).toEqual(ok);
    expect(() => parseRetentionSettings({ ...ok, accountDays: 29 })).toThrow();
    expect(() => parseRetentionSettings({ ...ok, companyWarningDays: [3] })).toThrow(/7 dagar/);
    expect(() => parseRetentionSettings({ ...ok, extra: 1 })).toThrow();
  });
  it('turns the admin form into settings or a Swedish problem', () => {
    const form = { accountDays: '90', companyDays: '120', accountWarnings: '14, 9, 4, 3, 2, 1', companyWarnings: '30, 7', accountOn: true, companyOn: false };
    expect(formSettings(form)).toEqual({ accountDays: 90, companyDays: 120, accountWarningDays: WARN, companyWarningDays: [30, 7], accountDeletionEnabled: true, companyDeletionEnabled: false });
    expect(formSettings({ ...form, accountDays: '10' })).toMatch(/mellan 30 och 3650/);
    expect(formSettings({ ...form, companyWarnings: 'snart' })).toMatch(/siffror/);
  });
});

describe('when to warn and delete', () => {
  it('sends the latest due warning once, never two within 20 hours', () => {
    const base = { deleteAfterDays: 90, warningDays: WARN, lastWarningDay: null, lastWarnedAt: null, now: NOW };
    expect(dueWarningDay({ ...base, day: 75 })).toBeNull();
    expect(dueWarningDay({ ...base, day: 76 })).toBe(76);
    expect(dueWarningDay({ ...base, day: 84 })).toBe(81); // a missed run sends only the latest, not 76 and 81
    expect(dueWarningDay({ ...base, day: 84, lastWarningDay: 81 })).toBeNull();
    expect(dueWarningDay({ ...base, day: 88, lastWarningDay: 87 })).toBe(88);
    expect(dueWarningDay({ ...base, day: 88, lastWarningDay: 87, lastWarnedAt: new Date(NOW - 3_600_000).toISOString() })).toBeNull();
  });
  it('deletes at the set day, but never before the full notice after the first warning', () => {
    expect(deletionDate({ since: daysAgo(80), deleteAfterDays: 90, warningDays: WARN, firstWarnedAt: daysAgo(4), now: NOW }).toISOString()).toBe(daysAgo(-10));
    // Switched on late: the account is past 90 days but nobody was warned, so it gets 14 days from now.
    expect(deletionDate({ since: daysAgo(200), deleteAfterDays: 90, warningDays: WARN, firstWarnedAt: null, now: NOW }).toISOString()).toBe(daysAgo(-14));
  });
});

describe('mails and texts', () => {
  it('warns an account with the date and how to keep it or delete it sooner', () => {
    const mail = accountWarningMail(new Date('2027-03-15T10:00:00Z'));
    expect(mail.subject).toBe('Ditt estim-konto raderas den 15 mars 2027');
    expect(plainText(mail.paragraphs)).toContain('raderas det automatiskt den 15 mars 2027');
    expect(plainText(mail.paragraphs)).toContain('inbjuden till ett företag');
    expect(plainText(mail.paragraphs)).not.toContain('**');
  });
  it('warns a company\'s members that the company and their accounts go, without breaking on the name', () => {
    const mail = companyWarningMail('**Bygg** AB', new Date('2027-03-15T10:00:00Z'));
    expect(mail.subject).toBe('Bygg AB raderas från estim den 15 mars 2027');
    expect(mail.paragraphs[0]).toContain('**Bygg AB**');
    expect(mail.paragraphs.join(' ')).toContain('Ditt konto raderas samtidigt');
  });
  it('says on the no-company page when the account goes', () => {
    expect(accountDeletionText({ date: '2027-03-15T10:00:00Z', days: 90 }, () => '15 mars 2027')).toBe('Kontot raderas automatiskt den 15 mars 2027, om du inte blir inbjuden till ett företag innan dess. Vill du att det raderas tidigare, mejla support@estim.se.');
    expect(accountDeletionText({ date: null, days: 90 }, () => '')).toContain('efter 90 dagar utan företag');
  });
  it('explains a failed disconnect and a company that will not be deleted', () => {
    expect([disconnectReason(null, false), disconnectReason(null), disconnectReason(401), disconnectReason(502), disconnectReason(500), disconnectReason(404), disconnectReason(418)])
      .toEqual(['config', 'unreachable', 'key', 'provider', 'database', 'missing', 'unknown']);
    expect(mailboxStatusText({ failures: 7, lastReason: 'provider', stopped: true })).toBe('E-posten kunde inte kopplas från efter 7 försök. Senaste orsak: Leverantören (Nylas eller Unipile) bekräftade inte frånkopplingen. Åtgärda felet och klicka på Koppla från e-post.');
    expect(mailboxStatusText({ failures: 2, lastReason: 'unreachable', stopped: false })).toContain('2 av 7 misslyckade');
    expect(companyDeletionText('samtal', null)).toBe('Raderas inte: företaget har Samtal-data.');
    expect(companyDeletionText('email', null)).toBe('Raderas inte förrän e-posten är frånkopplad.');
    expect(companyDeletionText('paused', null)).toBe('Radering av företag är avstängd.');
    expect(companyDeletionText('not_due', new Date('2027-03-15T10:00:00Z'))).toBe('Raderas tidigast 15 mars 2027.');
  });
});
