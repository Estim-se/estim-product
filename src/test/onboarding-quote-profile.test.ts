import { describe, expect, it } from 'vitest';
import { parseStep } from '@/lib/onboarding';
import { onboardingQuoteProfile, parseOnboardingQuoteProfile } from '@/lib/onboarding-quote-profile';

describe('onboarding quote profile', () => {
  it.each([0, 400, 30.5, NaN])('rejects invalid validity %s without accepting a profile', validity_days => {
    expect(() => parseOnboardingQuoteProfile({ org_nr: null, phone: null, address: null, validity_days, terms_text: null })).toThrow('Ange giltighetstid som ett heltal mellan 1 och 365 dagar.');
  });
  it.each([1, 30, 365])('preserves valid validity %s', validity_days => {
    expect(parseOnboardingQuoteProfile({ org_nr: null, phone: null, address: null, validity_days, terms_text: null }).validity_days).toBe(validity_days);
  });
  it('preserves all five optional quote fields in the company step', () => {
    const quote_profile = { org_nr: '556123-4567', phone: '0701234567', address: 'Testgatan 1', validity_days: 45, terms_text: 'Betalning 30 dagar' };
    expect(parseStep('company', { signature: '', reply_to_email: 'offert@firma.se', quote_profile }).values).toEqual({ signature: '', reply_to_email: 'offert@firma.se', quote_profile });
  });
  it('keeps older company steps valid without adding profile data', () => {
    expect(parseStep('company', { signature: '', reply_to_email: '' }).values).toEqual({ signature: '', reply_to_email: '' });
    expect(onboardingQuoteProfile(undefined).validity_days).toBe(30);
  });
});