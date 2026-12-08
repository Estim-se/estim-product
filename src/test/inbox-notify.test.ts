import { describe, expect, it } from 'vitest';
import { GIVE_UP_MS, SETTLE_MS, decideThread, noticeCopy, noticeText, type ThreadFacts } from '@/lib/inbox-notify';
import { inboxNotifyEnabled } from '@/lib/inbox-notify-flag.server';

const NOW = Date.parse('2026-12-08T10:00:00Z');
const facts = (over: Partial<ThreadFacts> = {}): ThreadFacts => ({
  oldestAt: NOW - 3 * 60_000,
  newestAt: NOW - 3 * 60_000,
  job: { state: 'done', updatedAt: NOW - 2 * 60_000 },
  draftText: 'Hej! Här kommer ett förslag.',
  needsReview: false,
  notifiedSince: false,
  answeredSince: false,
  ...over,
});

describe('inbox notify flag', () => {
  it('is off unless INBOX_NOTIFY=true', () => {
    expect(inboxNotifyEnabled({})).toBe(false);
    expect(inboxNotifyEnabled({ INBOX_NOTIFY: '1' })).toBe(false);
    expect(inboxNotifyEnabled({ INBOX_NOTIFY: ' True ' })).toBe(true);
  });
});

describe('decideThread', () => {
  it('gives a draft notice when the AI finished with a draft', () => {
    expect(decideThread(facts(), NOW)).toBe('draft');
  });

  it('gives no_draft when the AI failed, or finished without text', () => {
    expect(decideThread(facts({ job: { state: 'failed', updatedAt: NOW - SETTLE_MS } }), NOW)).toBe('no_draft');
    expect(decideThread(facts({ draftText: '  ' }), NOW)).toBe('no_draft');
  });

  it('gives review for an unverified or quarantined sender, even with a finished draft', () => {
    expect(decideThread(facts({ needsReview: true }), NOW)).toBe('review');
    expect(decideThread(facts({ needsReview: true, job: { state: 'failed', updatedAt: NOW - SETTLE_MS } }), NOW)).toBe('review');
  });

  it('waits while the AI job runs, and right after it finished', () => {
    expect(decideThread(facts({ newestAt: NOW - 4 * 60_000, job: { state: 'running', updatedAt: NOW - 10_000 } }), NOW)).toBeNull();
    expect(decideThread(facts({ job: { state: 'done', updatedAt: NOW - SETTLE_MS + 1 } }), NOW)).toBeNull();
    expect(decideThread(facts({ newestAt: NOW - 60_000, job: null }), NOW)).toBeNull();
  });

  it('gives up waiting after 10 minutes: a still running or missing job is no_draft', () => {
    expect(decideThread(facts({ newestAt: NOW - GIVE_UP_MS, job: { state: 'running', updatedAt: NOW } }), NOW)).toBe('no_draft');
    expect(decideThread(facts({ newestAt: NOW - GIVE_UP_MS, job: null }), NOW)).toBe('no_draft');
  });

  it('sends nothing when the email pipeline already notified or someone already answered', () => {
    expect(decideThread(facts({ notifiedSince: true, needsReview: true }), NOW)).toBe('covered');
    expect(decideThread(facts({ answeredSince: true, job: { state: 'running', updatedAt: NOW } }), NOW)).toBe('answered');
  });
});

describe('noticeCopy', () => {
  const url = 'https://app.estim.se/';

  it('words each kind on its own and links to Inkorgen', () => {
    const draft = noticeCopy([{ kind: 'draft', channel: 'wa' }], 'Hjo Installation', url);
    expect(draft.subject).toBe('Nytt svarsutkast väntar på dig');
    expect(draft.paragraphs[0]).toContain('via WhatsApp');
    expect(draft.button.url).toBe('https://app.estim.se/inkorg');

    const none = noticeCopy([{ kind: 'no_draft', channel: 'email' }], 'Hjo Installation', url);
    expect(none.subject).toBe('Nytt meddelande – inget utkast kunde skapas');
    expect(none.paragraphs.join(' ')).toContain('Gå in i Inkorgen');
    expect(none.button.label).toBe('Öppna Inkorgen');

    const review = noticeCopy([{ kind: 'review', channel: 'email' }], 'Hjo Installation', url);
    expect(review.subject).toBe('Nytt meddelande att granska i estim');
    expect(review.paragraphs[0]).toContain('avsändaren kunde inte verifieras');
  });

  it('summarises several threads with counts per kind', () => {
    const copy = noticeCopy([
      { kind: 'draft', channel: 'email' }, { kind: 'no_draft', channel: 'wa' }, { kind: 'review', channel: 'email' },
    ], 'Hjo Installation', url);
    expect(copy.subject).toBe('3 nya meddelanden i estim');
    expect(copy.paragraphs).toContain('1 utkast att godkänna · 1 utan utkast · 1 att granska');
  });

  it('keeps company names from breaking the bold markers or the plain text', () => {
    const copy = noticeCopy([{ kind: 'draft', channel: 'form' }], 'Bygg **AB**\r\nBcc', url);
    expect(copy.paragraphs[0]).toContain('**Bygg AB Bcc**');
    expect(noticeText(copy)).not.toContain('**');
    expect(noticeCopy([{ kind: 'draft', channel: 'email' }], '', url).paragraphs[0]).toContain('**ditt företag**');
  });
});
