import { useState } from 'react';
import { useServerFn } from '@tanstack/react-start';
import { saveChannelAutoReply } from '@/lib/channel-autoreply.functions';
import type { ChannelAutoReplySetting, ChannelAutoReplyStatus } from '@/lib/channel-autoreply';
import { changedChannelAutoReplySettings, normalizedChannelAutoReplySettings } from '@/lib/channel-autoreply-settings';

interface DraftSettings { companyId: string; original: ChannelAutoReplySetting[]; values: ChannelAutoReplySetting[] }

/** Company-form-owned draft: edits survive tabs, and only the existing form submit persists them. */
export function useChannelAutoReplySettings(status: ChannelAutoReplyStatus | undefined, companyId: string | undefined,
  isOwner: boolean, onSaved: () => Promise<void>) {
  const persist = useServerFn(saveChannelAutoReply);
  const [draft, setDraft] = useState<DraftSettings | null>(null);
  const available = status?.enabled === true && Boolean(companyId);
  const original = normalizedChannelAutoReplySettings(status?.enabled ? status.settings : []);
  const current = available && draft?.companyId === companyId ? draft : null;
  const values = current?.values ?? original;
  const changed = current ? changedChannelAutoReplySettings(current.original, current.values) : [];
  const change = (setting: ChannelAutoReplySetting) => {
    if (!available || !companyId || !isOwner) return;
    setDraft(previous => {
      const model = previous?.companyId === companyId ? previous : { companyId, original, values: original };
      return { ...model, values: model.values.map(row => row.channel === setting.channel ? setting : row) };
    });
  };
  const save = async () => {
    if (!available || !current || !changed.length) return;
    if (!isOwner) throw new Error('Bara ägaren kan ändra AI-inställningarna.');
    for (const setting of changed) {
      const result = await persist({ data: setting });
      setDraft(previous => previous?.companyId === current.companyId ? {
        ...previous,
        original: previous.original.map(row => row.channel === setting.channel ? result.setting : row),
      } : previous);
    }
    await onSaved();
    setDraft(previous => previous?.companyId === current.companyId &&
      changedChannelAutoReplySettings(previous.original, previous.values).length === 0 ? null : previous);
  };
  return { settings: values, change, save, dirty: available && changed.length > 0 };
}