// Channel auto-reply (server flag CHANNEL_AUTOREPLY lists the channels, e.g. "email"): browser-safe types, texts and the pure
// decision rules shared by the settings screen, the Inbox toggle and the sending worker.

import { dueTime, latestSendTime, planSendTime, quietHours, WHATSAPP_WAIT_MAX_MINUTES } from '../../supabase/functions/_shared/channel-autoreply-timing';

export type AutoReplyChannel = 'whatsapp' | 'email';
export type AutoReplyMode = 'off' | 'always' | 'deadline';

export interface ChannelAutoReplySetting {
  channel: AutoReplyChannel;
  mode: AutoReplyMode;
  /** Older WhatsApp timing (minutes before the window closes); used only while waitMinutes is null. */
  leadMinutes: number | null;
  /** Wait for a manual reply this long after the customer's message (WhatsApp at most 22 hours). */
  waitMinutes: number | null;
  /** Quiet hours in Swedish time, minutes after midnight; both null = off. */
  quietFrom?: number | null | undefined;
  quietTo?: number | null | undefined;
}

/** channels: the channels the module handles now; the others keep their existing settings. */
export type ChannelAutoReplyStatus = { enabled: false } | { enabled: true; channels: AutoReplyChannel[]; settings: ChannelAutoReplySetting[] };

export const WHATSAPP_WINDOW_MINUTES = 24 * 60;
export const DEFAULT_LEAD_MINUTES = 120;
export const LEAD_LIMITS = { min: 60, max: 180 } as const;
export const DEFAULT_WAIT_MINUTES = 120;
export const WAIT_LIMITS = { min: 15, max: 10080 } as const;
export const WHATSAPP_WAIT_LIMITS = { min: 15, max: WHATSAPP_WAIT_MAX_MINUTES } as const;
export const DEFAULT_QUIET = { from: 21 * 60, to: 7 * 60 } as const;
export const waitLimitsFor = (channel: AutoReplyChannel) => channel === 'whatsapp' ? WHATSAPP_WAIT_LIMITS : WAIT_LIMITS;

export const AUTO_REPLY_TEXTS = {
  whatsapp: {
    heading: 'WhatsApp',
    always: 'AI svarar på alla',
    deadline: 'AI svarar om ingen svarat inom',
    // Shown before the wait is switched on, so it never names a number of minutes.
    info: () => 'AI:n väntar först på att någon av er svarar. Har ingen svarat inom den tid du väljer skickar AI:n sitt svar. Längst 22 timmar, eftersom WhatsApp bara tillåter fria svar i 24 timmar efter kundens senaste meddelande.',
    toggle: 'AI svarar själv på WhatsApp-meddelanden',
    toggleInfo: 'AI:n skickar sitt svar utan att du godkänner det först. Du kan stänga av det för en enskild konversation i inkorgen.',
    wait: 'Vänta in ett manuellt svar först',
    waitOff: 'AI:n svarar direkt.',
    waitBefore: 'Vänta',
    waitHours: 'timmar',
    waitMinutes: 'minuter',
    hoursLabel: 'Timmar utan svar',
    minutesLabel: 'Minuter utan svar',
    waitMaxNote: 'Ändrat till 22 timmar (1320 min): WhatsApp tillåter bara fritextsvar i 24 timmar efter kundens senaste meddelande, och svaret måste hinna skickas.',
    quietInfo: 'Under de här tiderna skickar AI:n inga svar, till exempel på natten. Ett svar som blir klart då väntar och skickas när tiden är slut. Om WhatsApps 24-timmarsfönster skulle hinna stänga innan dess skickas svaret i stället strax innan tiden börjar, så att kunden ändå får svar. Tiderna är svensk tid.',
  },
  email: {
    heading: 'Mejl',
    always: 'AI svarar på alla',
    deadline: 'AI svarar om ingen svarat inom',
    info: () => 'AI:n väntar först på att någon av er svarar. Har ingen svarat inom den tid du väljer skickar AI:n sitt svar. Mejl från avsändare som inte kan verifieras blir alltid ett utkast som någon måste godkänna.',
    toggle: 'AI svarar själv på mejl',
    toggleInfo: 'AI:n skickar sitt svar utan att du godkänner det först. Mejl från avsändare som inte kan verifieras skickas aldrig automatiskt; de blir utkast som du godkänner.',
    wait: 'Vänta in ett manuellt svar först',
    waitOff: 'AI:n svarar direkt.',
    waitBefore: 'Vänta',
    waitHours: 'timmar',
    waitMinutes: 'minuter',
    hoursLabel: 'Timmar utan svar',
    minutesLabel: 'Minuter utan svar',
    waitMaxNote: 'Ändrat till högsta tillåtna väntetid, 7 dygn.',
    quietInfo: 'Under de här tiderna skickar AI:n inga svar, till exempel på natten. Ett svar som blir klart då väntar och skickas när tiden är slut. Tiderna är svensk tid.',
  },
  quiet: {
    toggle: 'Inga autosvar mellan vissa tider',
    off: 'AI:n svarar dygnet runt.',
    between: 'Tysta mellan',
    and: 'och',
    fromLabel: 'Inga autosvar från',
    toLabel: 'Inga autosvar till',
    invalid: 'Välj en period mellan 30 minuter och 12 timmar.',
    invalidFormat: 'Ange tid i 24-timmarsformat (HH:MM), t.ex. 21:00.',
  },
  off: 'Av',
  askOwner: 'Be ägaren slå på autosvar i inställningarna',
} as const;

export function defaultSetting(channel: AutoReplyChannel): ChannelAutoReplySetting {
  return { channel, mode: 'off', leadMinutes: null, waitMinutes: DEFAULT_WAIT_MINUTES, quietFrom: null, quietTo: null };
}

export function settingFor(settings: ChannelAutoReplySetting[], channel: AutoReplyChannel): ChannelAutoReplySetting {
  return settings.find(s => s.channel === channel) ?? defaultSetting(channel);
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));
export const clampLead = (v: number | null | undefined) => clamp(v ?? DEFAULT_LEAD_MINUTES, LEAD_LIMITS.min, LEAD_LIMITS.max);
export const clampWait = (v: number | null | undefined) => clamp(v ?? DEFAULT_WAIT_MINUTES, WAIT_LIMITS.min, WAIT_LIMITS.max);
export const clampWaitFor = (channel: AutoReplyChannel, v: number | null | undefined) => {
  const l = waitLimitsFor(channel);
  return clamp(v ?? DEFAULT_WAIT_MINUTES, l.min, l.max);
};
/** "21:00" <-> 1260; invalid text gives null. */
export function minutesFromTime(value: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}
export const timeFromMinutes = (v: number) => `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;

/** Per-conversation toggle: anyone may switch AI off; switching on needs company auto-reply on, or an owner. */
export function canSetThreadAutoReply(next: boolean, companyMode: AutoReplyMode, isOwner: boolean): boolean {
  if (!next) return true;
  return companyMode !== 'off' || isOwner;
}

/** An explicit on choice enables the company's selected timing, not an immediate-send bypass. */
export function effectiveAutoReplyMode(setting: ChannelAutoReplySetting, override: boolean | null): AutoReplyMode {
  if (override === false) return 'off';
  if (override === true && setting.mode === 'off') return 'always';
  return setting.mode;
}

export interface AutoSendInput {
  channel: AutoReplyChannel;
  setting: ChannelAutoReplySetting;
  /** Explicit per-conversation choice; null inherits the company setting. */
  threadOverride: boolean | null;
  lastCustomerAt: Date;
  /** Any reply (manual or AI) sent after the customer's latest message. */
  repliedSinceCustomer: boolean;
  /** Email only: result of the existing sender check. */
  senderVerified: boolean;
  now: Date;
}

export type AutoSendDecision =
  | { action: 'send' }
  | { action: 'hold'; dueAt: Date }
  | { action: 'draft'; reason: 'off' | 'unverified-sender' | 'quiet-hours' }
  | { action: 'cancel'; reason: 'replied' | 'window-closed' | 'invalid-context' };

/** Decides whether an AI reply may go out now. Order matters: the email sender check can never be overridden. */
export function decideAutoSend(i: AutoSendInput): AutoSendDecision {
  // Malformed dates or a cross-channel setting must never accidentally fall through to immediate delivery.
  if (i.setting.channel !== i.channel || !Number.isFinite(i.lastCustomerAt.getTime()) ||
      !Number.isFinite(i.now.getTime()) || i.lastCustomerAt > i.now) return { action: 'cancel', reason: 'invalid-context' };
  if (i.repliedSinceCustomer) return { action: 'cancel', reason: 'replied' };
  if (i.channel === 'email' && i.senderVerified !== true) return { action: 'draft', reason: 'unverified-sender' };
  const latest = latestSendTime(i.channel, i.lastCustomerAt);
  if (latest && i.now >= new Date(i.lastCustomerAt.getTime() + WHATSAPP_WINDOW_MINUTES * 60_000)) return { action: 'cancel', reason: 'window-closed' };
  const mode = effectiveAutoReplyMode(i.setting, i.threadOverride);
  if (mode === 'off') return { action: 'draft', reason: 'off' };
  // Shared with the Edge enqueue hook: wait, quiet hours and the WhatsApp window (_shared/channel-autoreply-timing.ts).
  const due = dueTime({ channel: i.channel, mode, lastCustomerAt: i.lastCustomerAt, now: i.now,
    waitMinutes: clampWaitFor(i.channel, i.setting.waitMinutes),
    leadMinutes: i.channel === 'whatsapp' && i.setting.waitMinutes == null ? clampLead(i.setting.leadMinutes) : null });
  const at = planSendTime({ due, now: i.now, quiet: quietHours(i.setting.quietFrom, i.setting.quietTo), latest });
  if (!at) return { action: 'draft', reason: 'quiet-hours' };
  return i.now >= at ? { action: 'send' } : { action: 'hold', dueAt: at };
}
