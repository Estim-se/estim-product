import { describe, expect, it } from 'vitest';
import { noticeMail, type NoticeContent } from '@/lib/inbox-notify';
import { messageParagraphs } from '@/lib/message-paragraphs';
import { FEATURE_FLAGS, featureByCompany, type TableReader } from '../../supabase/functions/_shared/feature-flag';

// Display flags in test mode: INBOX_READABLE (paragraphs and a narrower draft), PRICE_BOX_COMPACT and
// PRICE_NOTICE_SHORT. Pure rules only; with the flags off nothing here is used.

describe('messageParagraphs (INBOX_READABLE)', () => {
  it('splits on blank lines and keeps single line breaks inside a paragraph', () => {
    expect(messageParagraphs('Hej!\n\nVi renoverar badrummet.\nCirka 5 kvm.\n\n\n\nHälsningar\nMaria Ek')).toEqual([
      ['Hej!'], ['Vi renoverar badrummet.', 'Cirka 5 kvm.'], ['Hälsningar', 'Maria Ek'],
    ]);
  });

  it('treats lines with only spaces as blank and drops blank edges, also with Windows line endings', () => {
    expect(messageParagraphs('\r\n  \r\nHej!\r\n   \r\nFråga  \r\n\r\n')).toEqual([['Hej!'], ['Fråga']]);
    expect(messageParagraphs('')).toEqual([]);
    expect(messageParagraphs('   ')).toEqual([]);
  });
});

const content = (over: Partial<NoticeContent>): NoticeContent => ({
  kind: 'price_gap', channel: 'email', firstContact: true, customerName: 'Maria Ek', address: 'Sjöbovägen 31', job: 'Golvvärme',
  message: { text: 'Kan ni ge ett pris?', at: 0 }, quote: null, draftText: '', check: null,
  missing: [{ name: 'Golvvärme', quantity: 5, unit: 'kvm' }], ...over,
} as NoticeContent);
const ctx = { companyName: 'Prov AB', role: 'ägare', threadUrl: 'https://app.estim.se/inkorg?konversation=t1', now: 0 };

describe('the short heading (PRICE_NOTICE_SHORT)', () => {
  it('gives the price notices a short heading only when the flag is on for the company', () => {
    expect(noticeMail(content({}), ctx).card.heading).toBe('Lägg till pris så att estim kan skriva klart svaret');
    expect(noticeMail(content({ shortHeading: true }), ctx).card.heading).toBe('Lägg till ett pris');
    expect(noticeMail(content({ kind: 'price_choice', choices: [] }), ctx).card.heading).toBe('Välj pris så att estim kan skriva klart svaret');
    expect(noticeMail(content({ kind: 'price_choice', choices: [], shortHeading: true }), ctx).card.heading).toBe('Välj ett pris');
  });

  it('keeps everything else in the mail as it was', () => {
    const before = noticeMail(content({}), ctx), after = noticeMail(content({ shortHeading: true }), ctx);
    expect({ ...after.card, heading: '' }).toEqual({ ...before.card, heading: '' });
    expect(after.subject).toBe(before.subject);
  });
});

describe('the display flags in the registry', () => {
  it('lists them as on/off flags', () => {
    for (const name of ['PRICE_BOX_COMPACT', 'PRICE_NOTICE_SHORT', 'INBOX_READABLE'] as const) expect('parts' in FEATURE_FLAGS[name]).toBe(false);
  });
});

describe('featureByCompany (one read for many companies)', () => {
  const env = (values: Record<string, string>) => (name: string) => values[name];
  function fakeDb(rows: unknown) {
    const reads: string[] = [];
    const query = { eq: () => query, in: () => query, maybeSingle: () => Promise.resolve(rows), then: (ok: (v: unknown) => unknown) => Promise.resolve(rows).then(ok) };
    return { db: { from: (table: string) => { reads.push(table); return { select: () => query }; } } as unknown as TableReader, reads };
  }

  it('answers live and off without a read', async () => {
    const { db, reads } = fakeDb({ data: [], error: null });
    expect(Object.fromEntries(await featureByCompany(env({ X: 'live' }), db, ['a', 'b'], 'X'))).toEqual({ a: true, b: true });
    expect(Object.fromEntries(await featureByCompany(env({ X: 'test' }), db, ['a'], 'X'))).toEqual({ a: false });
    expect(reads).toEqual([]);
  });

  it('turns it on only for the companies where it is chosen, and off on a failed read', async () => {
    const { db, reads } = fakeDb({ data: [{ company_id: 'a', flag: 'X' }, { company_id: 'b', flag: 'OTHER' }], error: null });
    expect(Object.fromEntries(await featureByCompany(env({ X: 'test', TEST_COMPANY: '1' }), db, ['a', 'b'], 'X'))).toEqual({ a: true, b: false });
    expect(reads).toEqual(['feature_tests']);
    expect(Object.fromEntries(await featureByCompany(env({ X: 'test', TEST_COMPANY: '1' }), fakeDb({ data: null, error: { code: 'XX000' } }).db, ['a'], 'X'))).toEqual({ a: false });
  });
});
