import { z } from 'zod';
import type { QuoteProfileSettings } from './quote-delivery-flag';

const text = (max: number) => z.string().trim().max(max).nullable().transform(v => v || null);
export const onboardingQuoteProfileSchema = z.object({
  org_nr: text(30), phone: text(40), address: text(300),
  validity_days: z.number().int().min(1).max(365), terms_text: text(2000),
}).strict();

export function parseOnboardingQuoteProfile(raw: unknown): QuoteProfileSettings {
  const parsed = onboardingQuoteProfileSchema.safeParse(raw);
  if (!parsed.success) {
    const invalidValidity = parsed.error.issues.some(issue => issue.path[0] === 'validity_days');
    throw new Error(invalidValidity
      ? 'Ange giltighetstid som ett heltal mellan 1 och 365 dagar.'
      : 'Kontrollera offertuppgifterna och försök igen.');
  }
  return parsed.data;
}

export function onboardingQuoteProfile(raw: unknown): QuoteProfileSettings {
  const parsed = onboardingQuoteProfileSchema.safeParse(raw);
  return parsed.success ? parsed.data : { org_nr: null, phone: null, address: null, validity_days: 30, terms_text: null };
}