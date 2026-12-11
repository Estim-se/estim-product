// Re-exported from supabase/functions/_shared so the app's tests and the Edge Functions share one mail-cleaning rule.
export * from '../../supabase/functions/_shared/mail-quote';
// M2 candidate API only; the existing webhook continues to use the legacy exports above.
export * from '../../supabase/functions/_shared/mail-quote-v2';
