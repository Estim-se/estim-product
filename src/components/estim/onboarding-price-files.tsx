// Inställningar > Priser: price files from an applied onboarding (flag ONBOARDING_V2) stay listed until reviewed.
// 'Granska' opens the existing PriceImport with the stored file preloaded; nothing reaches the price list until
// 'Spara prislista', after which the file is marked handled.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { Button } from '@/components/ui/button';
import { listOnboardingPriceFiles, markOnboardingPriceFilesHandled, removeOnboardingPriceFile } from '@/lib/onboarding.functions';
import { PriceImport, type StoredPriceFile } from './price-import';
import { useWorkspace } from './workspace-provider';

export const ONBOARDING_PRICE_FILES_KEY = 'onboarding-price-files';

export function OnboardingPrices() {
  const workspace = useWorkspace();
  const client = useQueryClient();
  const company = workspace.data?.company?.id;
  const list = useServerFn(listOnboardingPriceFiles), mark = useServerFn(markOnboardingPriceFilesHandled), remove = useServerFn(removeOnboardingPriceFile);
  const files = useQuery({ queryKey: [ONBOARDING_PRICE_FILES_KEY, company], queryFn: () => list(), enabled: workspace.mode === 'real' && Boolean(company), staleTime: 60_000, retry: false });
  const [review, setReview] = useState<StoredPriceFile | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const staged = files.data ?? [];

  async function saved(reviewed: StoredPriceFile[]) {
    await mark({ data: { ids: reviewed.map(f => f.id) } });
    setReview(null);
    await client.invalidateQueries({ queryKey: [ONBOARDING_PRICE_FILES_KEY] });
  }

  async function removeFile(id: string) {
    setRemovingId(id); setError('');
    try {
      await remove({ data: { fileId: id } });
      if (review?.id === id) setReview(null);
      await client.invalidateQueries({ queryKey: [ONBOARDING_PRICE_FILES_KEY] });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Filen kunde inte tas bort.');
    } finally {
      setRemovingId(null);
    }
  }

  return <>
    {staged.length > 0 && <section className="card" data-testid="onboarding-price-files">
      <h3>Prisfiler från uppstarten</h3>
      <div className="sub">estim tog emot de här filerna när kontot sattes upp. Granska priserna innan de hamnar i prislistan.</div>
      {error && <p role="alert" className="mt8">{error}</p>}
      <ul className="price-files mt12">{staged.map(f => <li key={f.id} className="row between small">
        <span className="price-file-name">{f.file_name}</span>
        <span className="row gap-2">
          <Button variant="prototype" type="button" className="btn btn-ghost btn-sm" disabled={review?.id === f.id || removingId === f.id} onClick={() => setReview({ id: f.id, name: f.file_name, path: f.path })}>Granska</Button>
          <Button variant="prototype" type="button" className="btn btn-ghost btn-sm" aria-label={`Ta bort ${f.file_name}`} disabled={removingId === f.id} onClick={() => void removeFile(f.id)}>Ta bort</Button>
        </span>
      </li>)}</ul>
    </section>}
    <PriceImport preload={review} onSaved={saved} />
  </>;
}
