import { settingFor, type ChannelAutoReplySetting } from './channel-autoreply';

export function normalizedChannelAutoReplySettings(settings: ChannelAutoReplySetting[]): ChannelAutoReplySetting[] {
  return [settingFor(settings, 'whatsapp'), settingFor(settings, 'email')].map(setting => ({ ...setting }));
}

export function changedChannelAutoReplySettings(before: ChannelAutoReplySetting[], after: ChannelAutoReplySetting[]) {
  return normalizedChannelAutoReplySettings(after).filter(setting => {
    const original = settingFor(before, setting.channel);
    return original.mode !== setting.mode || original.leadMinutes !== setting.leadMinutes || original.waitMinutes !== setting.waitMinutes ||
      (original.quietFrom ?? null) !== (setting.quietFrom ?? null) || (original.quietTo ?? null) !== (setting.quietTo ?? null);
  });
}