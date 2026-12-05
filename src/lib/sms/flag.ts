// Standalone SMS (phase 1) is its own module behind the server flag SMS_STANDALONE (off unless set to 1) and a
// mandatory pilot allowlist SMS_PILOT_COMPANY_IDS: with the flag on and an empty list, no company is active.
// Actual delivery stays blocked in phase 1 whatever the flags say: there is no provider adapter yet.
export type SmsEnv = Readonly<Record<string, string | undefined>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const serverEnv = (): SmsEnv => process.env;

export function smsEnabled(env: SmsEnv = serverEnv()): boolean {
  return env['SMS_STANDALONE'] === '1';
}

export function smsPilotCompanies(env: SmsEnv = serverEnv()): Set<string> {
  return new Set((env['SMS_PILOT_COMPANY_IDS'] ?? '').split(',').map(id => id.trim().toLowerCase()).filter(id => UUID.test(id)));
}

export function smsActiveFor(companyId: string | null | undefined, env: SmsEnv = serverEnv()): boolean {
  return !!companyId && smsEnabled(env) && smsPilotCompanies(env).has(companyId.toLowerCase());
}

// Phase 1: never deliver. Turning this on is a code change with its own review, made together with a real provider.
export const SMS_DELIVERY_ENABLED = false as const;
