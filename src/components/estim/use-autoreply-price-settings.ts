import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { getAutoReplyPrice, getAutoReplyPriceAvailable, saveAutoReplyPrice } from '@/lib/autoreply-price.functions';
import type { AutoReplyChannel } from '@/lib/channel-autoreply';
import { changedLightPriceChannels, NO_LIGHT_PRICES, type LightPrices } from '@/lib/autoreply-price';

interface Draft { companyId: string; original: LightPrices; values: LightPrices }

/** Company-form-owned draft of light prices (flag AUTOREPLY_LIGHT_PRICES): only the form's save button persists it. */
export function useAutoReplyPriceSettings(companyId: string | undefined, enabled: boolean, isOwner: boolean) {
  const read = useServerFn(getAutoReplyPrice);
  const write = useServerFn(saveAutoReplyPrice);
  const query = useQuery({ queryKey: ['autoreply-price', companyId], queryFn: () => read(), enabled: enabled && Boolean(companyId), retry: false, staleTime: 30_000 });
  const [draft, setDraft] = useState<Draft | null>(null);
  const available = query.data?.enabled === true && Boolean(companyId);
  const original = query.data?.enabled === true ? query.data.lightPrices : NO_LIGHT_PRICES;
  const current = available && draft?.companyId === companyId ? draft : null;
  const values = current?.values ?? original;
  const changed = current ? changedLightPriceChannels(current.original, current.values) : [];

  const toggle = (channel: AutoReplyChannel) => {
    if (!available || !companyId || !isOwner) return;
    setDraft(previous => {
      const model = previous?.companyId === companyId ? previous : { companyId, original, values: original };
      return { ...model, values: { ...model.values, [channel]: !model.values[channel] } };
    });
  };

  async function save() {
    if (!available || !current || !changed.length) return;
    if (!isOwner) throw new Error('Bara ägaren kan ändra AI-inställningarna.');
    for (const channel of changed) {
      const result = await write({ data: { channel, lightPrices: current.values[channel] } });
      setDraft(previous => previous?.companyId === current.companyId
        ? { ...previous, original: { ...previous.original, [channel]: result.lightPrices } } : previous);
    }
    await query.refetch();
    setDraft(previous => previous?.companyId === current.companyId && changedLightPriceChannels(previous.original, previous.values).length === 0 ? null : previous);
  }

  return { enabled: available, values, toggle, save, dirty: available && isOwner && changed.length > 0 };
}

/** For both onboarding wizards: whether to offer light prices (flag on and the SQL applied); off on any failure. */
export function useLightPriceOffer(): boolean {
  const read = useServerFn(getAutoReplyPriceAvailable);
  const query = useQuery({ queryKey: ['autoreply-price-available'], queryFn: () => read(), retry: false, staleTime: 60_000 });
  return query.data?.enabled === true;
}
