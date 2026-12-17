import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { getAutoReplyPrice, getAutoReplyPriceAvailable, saveAutoReplyPrice, saveAutoReplyPriceKinds } from '@/lib/autoreply-price.functions';
import type { AutoReplyChannel } from '@/lib/channel-autoreply';
import { changedLightPriceChannels, changedPriceKindChannels, NO_LIGHT_PRICES, NO_PRICE_KINDS, type LightPrices, type PriceKind, type PriceKinds } from '@/lib/autoreply-price';

interface Draft { companyId: string; original: LightPrices; values: LightPrices; kindsOriginal: PriceKinds; kinds: PriceKinds }

/** Company-form-owned draft of light prices (flag AUTOREPLY_LIGHT_PRICES): only the form's save button persists it. */
export function useAutoReplyPriceSettings(companyId: string | undefined, enabled: boolean, isOwner: boolean) {
  const read = useServerFn(getAutoReplyPrice);
  const write = useServerFn(saveAutoReplyPrice);
  const writeKinds = useServerFn(saveAutoReplyPriceKinds);
  const query = useQuery({ queryKey: ['autoreply-price', companyId], queryFn: () => read(), enabled: enabled && Boolean(companyId), retry: false, staleTime: 30_000 });
  const [draft, setDraft] = useState<Draft | null>(null);
  const available = query.data?.enabled === true && Boolean(companyId);
  const original = query.data?.enabled === true ? query.data.lightPrices : NO_LIGHT_PRICES;
  // Price kinds (docs/channels/autoreply-price-kinds.sql): offered only once the SQL is applied.
  const savedKinds = query.data?.enabled === true ? query.data.kinds : undefined;
  const kindsOriginal = savedKinds ?? NO_PRICE_KINDS;
  const current = available && draft?.companyId === companyId ? draft : null;
  const values = current?.values ?? original;
  const kinds = current?.kinds ?? kindsOriginal;
  const changed = current ? changedLightPriceChannels(current.original, current.values) : [];
  const changedKinds = current && savedKinds ? changedPriceKindChannels(current.kindsOriginal, current.kinds) : [];

  const edit = (change: (model: Draft) => Draft) => {
    if (!available || !companyId || !isOwner) return;
    setDraft(previous => change(previous?.companyId === companyId ? previous : { companyId, original, values: original, kindsOriginal, kinds: kindsOriginal }));
  };
  const toggle = (channel: AutoReplyChannel) => edit(model => ({ ...model, values: { ...model.values, [channel]: !model.values[channel] } }));
  const toggleKind = (channel: AutoReplyChannel, key: keyof PriceKind) => {
    if (!savedKinds) return;
    edit(model => ({ ...model, kinds: { ...model.kinds, [channel]: { ...model.kinds[channel], [key]: !model.kinds[channel][key] } } }));
  };

  async function save() {
    if (!available || !current || (!changed.length && !changedKinds.length)) return;
    if (!isOwner) throw new Error('Bara ägaren kan ändra AI-inställningarna.');
    for (const channel of changed) {
      const result = await write({ data: { channel, lightPrices: current.values[channel] } });
      setDraft(previous => previous?.companyId === current.companyId
        ? { ...previous, original: { ...previous.original, [channel]: result.lightPrices } } : previous);
    }
    for (const channel of changedKinds) {
      const result = await writeKinds({ data: { channel, ...current.kinds[channel] } });
      setDraft(previous => previous?.companyId === current.companyId
        ? { ...previous, kindsOriginal: { ...previous.kindsOriginal, [channel]: result.kind } } : previous);
    }
    await query.refetch();
    setDraft(previous => previous?.companyId === current.companyId
      && changedLightPriceChannels(previous.original, previous.values).length === 0
      && changedPriceKindChannels(previous.kindsOriginal, previous.kinds).length === 0 ? null : previous);
  }

  return {
    enabled: available, values, toggle, save,
    kinds: available && savedKinds ? kinds : null, toggleKind,
    dirty: available && isOwner && (changed.length > 0 || changedKinds.length > 0),
  };
}

/** For both onboarding wizards: whether to offer light prices (flag on and the SQL applied); off on any failure. */
export function useLightPriceOffer(): boolean {
  return useLightPriceOffers().offer;
}

/** As useLightPriceOffer, plus whether the two choices under it can be offered (price-kinds SQL applied). */
export function useLightPriceOffers(): { offer: boolean; kinds: boolean } {
  const read = useServerFn(getAutoReplyPriceAvailable);
  const query = useQuery({ queryKey: ['autoreply-price-available'], queryFn: () => read(), retry: false, staleTime: 60_000 });
  const offer = query.data?.enabled === true;
  return { offer, kinds: offer && query.data?.kinds === true };
}
