import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import type { CalculationMatches } from '@/lib/tender-calculation';
import { getTenderCalculationMatches, getTenderCalculationSettings, matchTenderCalculation, saveTenderCalculationMatches } from '@/lib/tender-calculation.functions';

export type CalculationBindingPatch = Partial<CalculationMatches['bindings'][number]>;

/** The one way a post's binding is edited, shared by the calculation table and the step-by-step review. */
export function patchCalculationBinding(matches: CalculationMatches, post: string, patch: CalculationBindingPatch): CalculationMatches {
  const bindings = matches.bindings.some(b => b.post === post)
    ? matches.bindings.map(b => b.post === post ? { ...b, ...patch } : b)
    : [...matches.bindings, { post, type_id: null, manual_hours: null, manual_list_price: null, ...patch }];
  return { ...matches, bindings };
}

/** Saved calculation settings and bindings of one tender, with an editable draft that is saved explicitly. */
export function useTenderCalculationDraft(id: string, company: string | undefined) {
  const qc = useQueryClient(), load = useServerFn(getTenderCalculationSettings), loadMatches = useServerFn(getTenderCalculationMatches), match = useServerFn(matchTenderCalculation), save = useServerFn(saveTenderCalculationMatches);
  const settings = useQuery({ queryKey: ['tender-calculation-settings', company], queryFn: () => load() });
  const stored = useQuery({ queryKey: ['tender-calculation-matches', company, id], queryFn: () => loadMatches({ data: { id } }) });
  const [draft, setDraft] = useState<CalculationMatches | null>(null), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  useEffect(() => { setDraft(stored.data ?? null); setMessage(''); }, [stored.data, id]);
  async function act(kind: 'match' | 'save'): Promise<boolean> {
    setBusy(true); setMessage('');
    try {
      const value = kind === 'match' ? await match({ data: { id } }) : draft ? await save({ data: { id, result: draft } }) : null;
      if (value) { qc.setQueryData(['tender-calculation-matches', company, id], value); setDraft(value); setMessage(kind === 'match' ? 'Posterna är matchade.' : 'Kalkylposterna är sparade.'); return true; }
      return false;
    } catch (e) { setMessage(e instanceof Error ? e.message : 'Kalkylen kunde inte sparas.'); return false; }
    finally { setBusy(false); }
  }
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(stored.data ?? null);
  /** Saves only when the draft differs from what is stored; true when nothing is left unsaved. */
  const saveIfChanged = async () => dirty ? act('save') : true;
  const change = (post: string, patch: CalculationBindingPatch) => { if (draft) setDraft(patchCalculationBinding(draft, post, patch)); };
  return { settings, stored, draft, setDraft, busy, message, act, dirty, saveIfChanged, change };
}
