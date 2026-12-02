import { describe, expect, it } from 'vitest';
import { threadUiStatus, quoteUiStatus } from '@/lib/ui-status';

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

describe('quoteUiStatus', () => {
  it('maps a draft quote', () => {
    expect(quoteUiStatus('utkast')).toEqual({ label: 'Utkast', tone: 'wait' });
  });
  it('falls back for unknown states', () => {
    expect(quoteUiStatus(undefined).tone).toBe('neutral');
  });
});
