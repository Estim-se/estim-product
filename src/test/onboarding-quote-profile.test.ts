import { describe, expect, it } from 'vitest';
import { parseStep } from '@/lib/onboarding';
import { onboardingQuoteProfile } from '@/lib/onboarding-quote-profile';

describe('onboarding quote profile', () => {
  it('preserves all five optional quote fields in the company step', () => {
    const quote_profile = { org_nr: '556123-4567', phone: '0701234567', address: 'Testgatan 1', validity_days: 45, terms_text: 'Betalning 30 dagar' };
    expect(parseStep('company', { signature: '', reply_to_email: 'offert@firma.se', quote_profile }).values).toEqual({ signature: '', reply_to_email: 'offert@firma.se', quote_profile });
  });
  it('keeps older company steps valid without adding profile data', () => {
    expect(parseStep('company', { signature: '', reply_to_email: '' }).values).toEqual({ signature: '', reply_to_email: '' });
    expect(onboardingQuoteProfile(undefined).validity_days).toBe(30);
  });
});