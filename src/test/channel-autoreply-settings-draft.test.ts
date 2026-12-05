import { describe, expect, it } from 'vitest';
import { changedChannelAutoReplySettings, normalizedChannelAutoReplySettings } from '@/lib/channel-autoreply-settings';

describe('form-owned channel settings changes', () => {
  it('new companies inherit off for both channels without creating settings rows', () => {
    const defaults = normalizedChannelAutoReplySettings([]);
    expect(defaults.map(setting => setting.mode)).toEqual(['off', 'off']);
    expect(changedChannelAutoReplySettings([], defaults)).toEqual([]);
  });
  it('changing WhatsApp deadline mode does not include the unchanged email setting in a save', () => {
    const settings = normalizedChannelAutoReplySettings([]);
    const edited = settings.map(setting => setting.channel === 'whatsapp' ? { ...setting, mode: 'deadline' as const } : setting);
    expect(changedChannelAutoReplySettings(settings, edited)).toEqual([{ channel: 'whatsapp', mode: 'deadline', leadMinutes: null, waitMinutes: 120, quietFrom: null, quietTo: null }]);
  });
  it('a changed company email wait is included in the save', () => {
    const settings = normalizedChannelAutoReplySettings([]);
    const edited = settings.map(setting => setting.channel === 'email' ? { ...setting, waitMinutes: 180 } : setting);
    expect(changedChannelAutoReplySettings(settings, edited)).toEqual([{ channel: 'email', mode: 'off', leadMinutes: null, waitMinutes: 180, quietFrom: null, quietTo: null }]);
  });
  it('changed quiet hours are included in the save', () => {
    const settings = normalizedChannelAutoReplySettings([]);
    const edited = settings.map(setting => setting.channel === 'email' ? { ...setting, quietFrom: 1260, quietTo: 420 } : setting);
    expect(changedChannelAutoReplySettings(settings, edited).map(s => s.channel)).toEqual(['email']);
  });
});
