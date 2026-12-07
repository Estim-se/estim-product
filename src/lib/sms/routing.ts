// Company-specific SMS eligibility and sender routing. The company is decided only by its own enrolled sender number
// (the `to` of an incoming SMS). A sender number registered for more than one company, active or not, is shared and
// refused in both directions: it can never decide a tenant or be used to send. The customer's number never decides
// anything: the same customer may text several companies.
import { smsActiveFor, smsEnabled, type SmsEnv } from './flag';
import { inboundSmsSchema, type InboundSms } from './contracts';

// One row per company SMS sender, read by the server (proposal: sms_senders in docs/sms/sms-phase1.sql).
export type SmsChannel = { company_id: string; sender: string; active: boolean };

export type InboundDecision =
  | { accept: true; companyId: string; message: InboundSms }
  | { accept: false; reason: 'disabled' | 'invalid' | 'unknown_sender' | 'shared_sender' | 'company_not_allowed' };

const companiesWith = (sender: string, channels: readonly SmsChannel[]) => new Set(channels.filter(c => c.sender === sender).map(c => c.company_id));

// Backend activation guard for incoming SMS: nothing is accepted unless the flag is on, the payload is valid, the sender
// number belongs to exactly one company, that company's channel for it is active, and the company is in the pilot.
export function routeInboundSms(raw: unknown, channels: readonly SmsChannel[], env?: SmsEnv): InboundDecision {
  if (!smsEnabled(env)) return { accept: false, reason: 'disabled' };
  const parsed = inboundSmsSchema.safeParse(raw);
  if (!parsed.success) return { accept: false, reason: 'invalid' };
  const owners = companiesWith(parsed.data.to, channels);
  if (owners.size > 1) return { accept: false, reason: 'shared_sender' };
  const companyId = [...owners][0];
  if (!companyId || !channels.some(c => c.company_id === companyId && c.sender === parsed.data.to && c.active)) return { accept: false, reason: 'unknown_sender' };
  if (!smsActiveFor(companyId, env)) return { accept: false, reason: 'company_not_allowed' };
  return { accept: true, companyId, message: parsed.data };
}

export type SenderCheck = { sender: string } | { reason: 'no_sender' | 'several_senders' | 'shared_sender' };
// The company's own single active sender number; never another company's, never one shared with another company.
export function smsSenderCheck(companyId: string, channels: readonly SmsChannel[]): SenderCheck {
  const own = [...new Set(channels.filter(c => c.active && c.company_id === companyId).map(c => c.sender))];
  if (own.length === 0) return { reason: 'no_sender' };
  if (own.length > 1) return { reason: 'several_senders' };
  return companiesWith(own[0]!, channels).size > 1 ? { reason: 'shared_sender' } : { sender: own[0]! };
}
export const smsSenderFor = (companyId: string, channels: readonly SmsChannel[]) => {
  const check = smsSenderCheck(companyId, channels);
  return 'sender' in check ? check.sender : null;
};

// A company may use standalone SMS only when it is active in the pilot and has exactly one unshared sender of its own.
export function smsChannelEligible(companyId: string, channels: readonly SmsChannel[], env?: SmsEnv): boolean {
  return smsActiveFor(companyId, env) && smsSenderFor(companyId, channels) !== null;
}
