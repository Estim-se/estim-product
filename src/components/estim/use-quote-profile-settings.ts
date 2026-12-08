import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { getQuoteProfileSettings, saveQuoteProfileSettings } from '@/lib/quote-settings.functions';
import type { QuoteProfileSettings } from '@/lib/quote-delivery-flag';

const EMPTY: QuoteProfileSettings = {
  org_nr: null,
  phone: null,
  address: null,
  validity_days: 30,
  terms_text: null,
};

function keyOf(p: QuoteProfileSettings): string {
  return JSON.stringify({
    org_nr: (p.org_nr ?? '').trim(),
    phone: (p.phone ?? '').trim(),
    address: (p.address ?? '').trim(),
    validity_days: p.validity_days,
    terms_text: (p.terms_text ?? '').trim(),
  });
}

export function useQuoteProfileSettings(companyId: string | undefined, enabled: boolean, isOwner: boolean) {
  const read = useServerFn(getQuoteProfileSettings);
  const write = useServerFn(saveQuoteProfileSettings);
  const query = useQuery({
    queryKey: ['quote-profile-settings', companyId],
    queryFn: () => read(),
    enabled: enabled && Boolean(companyId),
    retry: false,
    staleTime: 30_000,
  });
  const serverProfile = query.data?.profile ?? EMPTY;
  const [draft, setDraft] = useState<QuoteProfileSettings>(serverProfile);
  const [baseline, setBaseline] = useState<string>(keyOf(serverProfile));

  useEffect(() => {
    if (!query.data?.enabled) return;
    setDraft(query.data.profile);
    setBaseline(keyOf(query.data.profile));
  }, [query.data?.enabled, query.data?.profile]);

  const featureOn = query.data?.enabled === true;
  const dirty = featureOn && isOwner && keyOf(draft) !== baseline;

  async function save() {
    if (!dirty) return;
    const res = await write({ data: draft });
    setDraft(res.profile);
    setBaseline(keyOf(res.profile));
    await query.refetch();
  }

  return {
    enabled: featureOn,
    draft,
    setDraft,
    dirty,
    save,
  };
}
