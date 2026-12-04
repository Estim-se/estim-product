// Company-specific SMS eligibility and sender routing. The company is decided only by its own enrolled sender number
// (the `to` of an incoming SMS) and only when exactly one active channel has it. The customer's number never decides
// anything: the same customer may text several companies.
import { smsActiveFor, smsEnabled, type SmsEnv } from './flag';
import { inboundSmsSchema, type InboundSms } from './contracts';

// One row per company SMS channel, read by the server from the existing channels table (type 'sms').
export type SmsChannel = { company_id: string; sender: string; active: boolean };

export type InboundDecision =
  | { accept: true; companyId: string; message: InboundSms }
  | { accept: false; reason: 'disabled' | 'invalid' | 'unknown_sender' | 'ambiguous_sender' | 'company_not_allowed' };

// Backend activation guard for incoming SMS: nothing is accepted unless the flag is on, the payload is valid, exactly
// one active channel has the sender number and that company is on the pilot allowlist.
export function routeInboundSms(raw: unknown, channels: readonly SmsChannel[], env?: SmsEnv): InboundDecision {
  if (!smsEnabled(env)) return { accept: false, reason: 'disabled' };
  const parsed = inboundSmsSchema.safeParse(raw);
  if (!parsed.success) return { accept: false, reason: 'invalid' };
  const owners = new Set(channels.filter(c => c.active && c.sender === parsed.data.to).map(c => c.company_id));
  if (owners.size === 0) return { accept: false, reason: 'unknown_sender' };
  if (owners.size > 1) return { accept: false, reason: 'ambiguous_sender' };
  const [companyId] = [...owners] as [string];
  if (!smsActiveFor(companyId, env)) return { accept: false, reason: 'company_not_allowed' };
  return { accept: true, companyId, message: parsed.data };
}

// The company's own sender number, or null when it has none or more than one (never another company's number).
export function smsSenderFor(companyId: string, channels: readonly SmsChannel[]): string | null {
  const own = [...new Set(channels.filter(c => c.active && c.company_id === companyId).map(c => c.sender))];
  return own.length === 1 ? own[0]! : null;
}

// A company may use standalone SMS only when it is active in the pilot and has exactly one sender number of its own
// that no other company also uses.
export function smsChannelEligible(companyId: string, channels: readonly SmsChannel[], env?: SmsEnv): boolean {
  const sender = smsSenderFor(companyId, channels);
  return smsActiveFor(companyId, env) && !!sender && channels.every(c => !c.active || c.sender !== sender || c.company_id === companyId);
}
