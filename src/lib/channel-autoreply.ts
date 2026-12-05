// Channel auto-reply (server flag CHANNEL_AUTOREPLY lists the channels, e.g. "email"): browser-safe types, texts and the pure
// decision rules shared by the settings screen, the Inbox toggle and the sending worker.

export type AutoReplyChannel = 'whatsapp' | 'email';
export type AutoReplyMode = 'off' | 'always' | 'deadline';

export interface ChannelAutoReplySetting {
  channel: AutoReplyChannel;
  mode: AutoReplyMode;
  leadMinutes: number | null;
  waitMinutes: number | null;
}

/** channels: the channels the module handles now; the others keep their existing settings. */
export type ChannelAutoReplyStatus = { enabled: false } | { enabled: true; channels: AutoReplyChannel[]; settings: ChannelAutoReplySetting[] };

export const WHATSAPP_WINDOW_MINUTES = 24 * 60;
export const DEFAULT_LEAD_MINUTES = 120;
export const LEAD_LIMITS = { min: 60, max: 180 } as const;
export const DEFAULT_WAIT_MINUTES = 120;
export const WAIT_LIMITS = { min: 15, max: 10080 } as const;

export const AUTO_REPLY_TEXTS = {
  whatsapp: {
    heading: 'WhatsApp',
    always: 'AI svarar på alla',
    deadline: 'AI svarar innan WhatsApps svarsfönster går ut',
    info: (lead: number) => `Om ingen har svarat manuellt skickar AI:n ett svar ${formatHours(lead)} innan WhatsApps 24-timmarsfönster stängs.`,
    toggle: 'AI svarar själv på WhatsApp-meddelanden',
    toggleInfo: 'AI:n skickar sitt svar utan att du godkänner det först. Du kan stänga av det för en enskild konversation i inkorgen.',
    wait: 'Vänta in ett manuellt svar först',
    waitOff: 'AI:n svarar direkt.',
    waitBefore: 'Svarar',
    waitAfter: 'tim innan 24-timmarsfönstret stänger',
    timeLabel: 'Timmar innan fönstret stängs',
  },
  email: {
    heading: 'Mejl',
    always: 'AI svarar på alla',
    deadline: 'AI svarar om ingen svarat inom',
    info: (wait: number) => `Om ingen har svarat manuellt inom ${formatHours(wait)} skickar AI:n ett svar. Mejl från avsändare som inte kan verifieras blir alltid ett utkast som någon måste godkänna.`,
    toggle: 'AI svarar själv på mejl',
    toggleInfo: 'AI:n skickar sitt svar utan att du godkänner det först. Mejl från avsändare som inte kan verifieras skickas aldrig automatiskt; de blir utkast som du godkänner.',
    wait: 'Vänta in ett manuellt svar först',
    waitOff: 'AI:n svarar direkt.',
    waitBefore: 'Om ingen har svarat inom',
    waitAfter: 'min',
    timeLabel: 'Minuter utan svar',
  },
  off: 'Av',
  askOwner: 'Be ägaren slå på autosvar i inställningarna',
} as const;

export function formatHours(minutes: number): string {
  if (minutes % 60 !== 0) return `${minutes} min`;
  const h = minutes / 60;
  return h === 1 ? '1 timme' : `${h} timmar`;
}

export function defaultSetting(channel: AutoReplyChannel): ChannelAutoReplySetting {
  return { channel, mode: 'off', leadMinutes: channel === 'whatsapp' ? DEFAULT_LEAD_MINUTES : null, waitMinutes: channel === 'email' ? DEFAULT_WAIT_MINUTES : null };
}

export function settingFor(settings: ChannelAutoReplySetting[], channel: AutoReplyChannel): ChannelAutoReplySetting {
  return settings.find(s => s.channel === channel) ?? defaultSetting(channel);
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));
export const clampLead = (v: number | null | undefined) => clamp(v ?? DEFAULT_LEAD_MINUTES, LEAD_LIMITS.min, LEAD_LIMITS.max);
export const clampWait = (v: number | null | undefined) => clamp(v ?? DEFAULT_WAIT_MINUTES, WAIT_LIMITS.min, WAIT_LIMITS.max);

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
  | { action: 'draft'; reason: 'off' | 'unverified-sender' }
  | { action: 'cancel'; reason: 'replied' | 'window-closed' | 'invalid-context' };

const addMin = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);

/** Decides whether an AI reply may go out now. Order matters: the email sender check can never be overridden. */
export function decideAutoSend(i: AutoSendInput): AutoSendDecision {
  // Malformed dates or a cross-channel setting must never accidentally fall through to immediate delivery.
  if (i.setting.channel !== i.channel || !Number.isFinite(i.lastCustomerAt.getTime()) ||
      !Number.isFinite(i.now.getTime()) || i.lastCustomerAt > i.now) return { action: 'cancel', reason: 'invalid-context' };
  if (i.repliedSinceCustomer) return { action: 'cancel', reason: 'replied' };
  if (i.channel === 'email' && i.senderVerified !== true) return { action: 'draft', reason: 'unverified-sender' };
  const windowCloses = addMin(i.lastCustomerAt, WHATSAPP_WINDOW_MINUTES);
  if (i.channel === 'whatsapp' && i.now >= windowCloses) return { action: 'cancel', reason: 'window-closed' };
  const mode = effectiveAutoReplyMode(i.setting, i.threadOverride);
  if (mode === 'off') return { action: 'draft', reason: 'off' };
  if (mode === 'always') return { action: 'send' };
  const due = i.channel === 'whatsapp'
    ? addMin(windowCloses, -clampLead(i.setting.leadMinutes))
    : addMin(i.lastCustomerAt, clampWait(i.setting.waitMinutes));
  return i.now >= due ? { action: 'send' } : { action: 'hold', dueAt: due };
}
