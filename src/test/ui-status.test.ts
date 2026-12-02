import { describe, expect, it } from 'vitest';
import { threadUiStatus, quoteUiStatus, quoteState } from '@/lib/ui-status';

describe('threadUiStatus', () => {
  it('marks a thread waiting for the user', () => {
    expect(threadUiStatus('svar')).toEqual({ label: 'Väntar på dig', tone: 'wait' });
  });
  it('maps every thread state the database allows', () => {
    for (const status of ['analys', 'svar', 'ai', 'skickad', 'oppnad', 'bokat', 'vunnen']) {
      expect(threadUiStatus(status).label).not.toBe('Okänd status');
    }
    expect(threadUiStatus('skickad')).toEqual({ label: 'Skickat', tone: 'ok' });
    expect(threadUiStatus('vunnen')).toEqual({ label: 'Vunnen', tone: 'ok' });
  });
  it('never uses risk or warning tones for ordinary states', () => {
    for (const status of ['analys', 'svar', 'ai', 'skickad', 'oppnad', 'bokat', 'vunnen']) {
      expect(['risk', 'warn']).not.toContain(threadUiStatus(status).tone);
    }
  });
  it('falls back to a neutral unknown state', () => {
    expect(threadUiStatus('något')).toEqual({ label: 'Okänd status', tone: 'neutral' });
    expect(threadUiStatus(null)).toEqual({ label: 'Okänd status', tone: 'neutral' });
  });
});

const withQuote = [{ quote: false }, { quote: true }];
const noQuote = [{ quote: false }];

describe('quoteState', () => {
  it('is won when the thread is won, even without a sent quote', () => {
    expect(quoteState({ status: 'vunnen', msgs: noQuote })).toBe('won');
  });
  it('is a draft until a message carries a quote', () => {
    expect(quoteState({ status: 'oppnad', msgs: noQuote })).toBe('draft');
    expect(quoteState({ status: 'skickad', msgs: [] })).toBe('draft');
  });
  it('is opened when the thread is opened and a quote was sent', () => {
    expect(quoteState({ status: 'oppnad', msgs: withQuote })).toBe('opened');
  });
  it('is sent otherwise', () => {
    expect(quoteState({ status: 'svar', msgs: withQuote })).toBe('sent');
  });
});

describe('quoteUiStatus', () => {
  it('uses the derived state for words', () => {
    expect(quoteUiStatus({ status: 'vunnen', msgs: noQuote }).label).toBe('Vunnen');
    expect(quoteUiStatus({ status: 'svar', msgs: noQuote })).toEqual({ label: 'Utkast', tone: 'wait' });
    expect(quoteUiStatus({ status: 'oppnad', msgs: withQuote })).toEqual({ label: 'Öppnad', tone: 'neutral' });
    expect(quoteUiStatus({ status: 'skickad', msgs: withQuote }).label).toBe('Skickad');
  });
});
