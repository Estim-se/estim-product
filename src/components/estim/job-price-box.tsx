import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useServerFn } from '@tanstack/react-start';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { kr } from '@/lib/quote';
import { JOB_BANK_TEXT, type JobChoice } from '@/lib/job-bank';
import { saveJobBank } from '@/lib/job-bank.functions';
import { JOB_PRICE_TEXT as T, jobPriceReady, jobPriceRows, jobPriceSubmit, type JobPriceRow } from '@/lib/job-price';
import { BOX_RUN_TEXT, activeNamed, boxRunError, commonRole, differsFromListed, fieldValue, inactiveMatch, priceGapPayload, reactivateMoment, unitPricePreview } from '@/lib/price-gap';
import { declinesWholeJob } from '@/lib/price-before-job';
import { featurePartVisible } from '@/lib/feature-flag';
import { threadChannel } from '../../../supabase/functions/_shared/feature-flag';
import { Icon } from './icon';
import { useCloseDeclinedChoice } from './close-declined-choice';
import { useWorkspace } from './workspace-provider';

const CHOICES: [JobChoice, string][] = [['ja', JOB_BANK_TEXT.yes], ['inte_nu', JOB_BANK_TEXT.notNow], ['aldrig', JOB_BANK_TEXT.never]];

type Saved = { rows: JobPriceRow[]; aiWrites: boolean };

/**
 * IP-H (IR 1): "Gör ni detta?" and the price in one form (JOB_BANK and PRICE_GAP_BOX both cover the channel). Per
 * item Ja / Inte just nu / Nej; Ja opens the item's price fields inline, with "Slå på" where a switched-off price-list
 * item carries the name. Items the job bank already does but that have no price are priced here too. One submit saves
 * the bank answers, then the prices, then reruns the request once (realStore.resolvePriceGap). Nothing is sent.
 * Typed values are kept in the store for the visit (IR 9), so a remount shows them again. Saving waits until the
 * interpretation is read (it decides which items need a price and whether a no is a no to the whole request); when
 * the read fails, `fallback` (today's job bank box, price box afterwards) is shown instead.
 */
export function JobPriceBox({ threadId, names, busy, compact = false, channel, fallback = null, overPerson = false }: { threadId: string; names: string[]; busy: boolean; compact?: boolean; channel?: string | undefined; fallback?: ReactNode; /** IP-H: above a person's kept text: no reply is written. */ overPerson?: boolean }) {
  const workspace = useWorkspace();
  const save = useServerFn(saveJobBank);
  const closeChoice = useCloseDeclinedChoice();
  const part = threadChannel(channel);
  // PRICE_GAP_DECLINE: a no to every item is sent as a no to the whole request only where the server takes it.
  const declineOn = part !== null && featurePartVisible(workspace, 'PRICE_GAP_DECLINE', part);
  // LOOK_FIXES price_box_switch: the switch "AI skriver svaret", as in the price box.
  const switchOn = featurePartVisible(workspace, 'LOOK_FIXES', 'price_box_switch');
  const rate = Number(workspace.data?.company?.hourly_rate_ex_vat ?? 0);
  const moments = workspace.data?.moments;
  const namesKey = names.join('\u0000');
  const storeKey = `job-price\u0001${threadId}\u0001${namesKey}`;
  const values = workspace.realStore?.boxValues;
  const [interpretation, setInterpretation] = useState<unknown>(undefined);
  // 'loading' until the first read settles; 'failed' shows the fallback.
  const [read, setRead] = useState<'loading' | 'ok' | 'failed'>('loading');
  // Items switched on by this form: never added again as new ones on a retry.
  const switched = useRef(new Set<string>());
  const restored = values?.get<Saved>(storeKey);
  const [rows, setRows] = useState<JobPriceRow[]>(() => restored?.rows ?? withOff(jobPriceRows(names, null), moments));
  const [aiWrites, setAiWrites] = useState(restored?.aiWrites ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const writeReply = !overPerson && (!switchOn || aiWrites);
  // A new thread or new names start from what was typed for them, or a fresh form.
  useEffect(() => {
    const kept = values?.get<Saved>(storeKey);
    setRows(kept?.rows ?? withOff(jobPriceRows(names, null), moments));
    setAiWrites(kept?.aiWrites ?? true);
    setError('');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeKey]);
  useEffect(() => { values?.set(storeKey, { rows, aiWrites } satisfies Saved); }, [values, storeKey, rows, aiWrites]);
  // The interpretation, read under the person's own access: units, and the items the bank already does without a price.
  useEffect(() => {
    let live = true;
    setRead('loading');
    void supabase.from('threads').select('interpretation').eq('id', threadId).maybeSingle().then(res => {
      if (!live) return;
      if (res.error || !res.data) { setRead('failed'); return; }
      const interp = res.data.interpretation;
      setInterpretation(interp);
      setRead('ok');
      const fresh = withOff(jobPriceRows(names, interp), moments);
      setRows(current => {
        const byItem = new Map(current.map(r => [r.item, r]));
        // Typed values stay; the unit and the extra rows come from the interpretation.
        return fresh.map(r => { const c = byItem.get(r.item); return c ? { ...c, unit: c.unit === 'st' ? r.unit : c.unit } : r; });
      });
    }, () => { if (live) setRead('failed'); });
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, namesKey]);
  const off = useMemo(() => new Map(rows.map(r => [r.item, inactiveMatch(r.item, moments)] as const)), [rows, moments]);
  const role = useMemo(() => commonRole(moments), [moments]);
  const locked = busy || saving || read !== 'ok';
  const ready = read === 'ok' && jobPriceReady(rows);
  const change = (i: number, patch: Partial<JobPriceRow>) => setRows(all => all.map((r, n) => (n === i ? { ...r, ...patch } : r)));

  async function submit() {
    if (locked || !ready) return;
    const { bank, declined, priced } = jobPriceSubmit(rows);
    const whole = declined.length > 0 && !priced.length && declinesWholeJob(interpretation, declined, false);
    // The short, friendly no is what the AI writes only where the server takes a no to the whole request.
    if (whole && !window.confirm(`Tacka nej till förfrågan? ${!writeReply ? 'Nejet sparas och du skriver svaret själv. Inget skickas förrän du skickar det.' : declineOn ? 'AI:n skriver ett kort och vänligt nej utan pris. Inget skickas förrän du godkänner svaret.' : 'Nejet sparas och AI:n skriver ett nytt svar. Inget skickas förrän du godkänner svaret.'}`)) return;
    setSaving(true); setError('');
    let some = false;
    const listed: string[] = [];
    try {
      await workspace.realStore.resolvePriceGap(threadId, async () => {
        // 1. The job bank answers.
        if (bank.length) {
          const out = await save({ data: { answers: bank, source: 'svar' } });
          if (!out.ok) throw new Error(out.reason === 'missing' ? 'missing' : 'save');
          some = true;
        }
        if (declined.length) await closeChoice(threadId, declined, whole);
        // 2. The prices: switched-off items first (one update each, so a retry changes nothing more), then new ones.
        const fresh: JobPriceRow[] = [];
        // An item switched on earlier (a retry after a partial save) or already active under the name is priced: a
        // second item with the same name would never link (matchCatalogByName refuses a shared name).
        const latest = workspace.data?.moments;
        for (const r of priced) {
          if (switched.current.has(r.item) || activeNamed(r.item, latest)) { if (differsFromListed(r, latest)) listed.push(r.item); continue; }
          const o = r.asNew ? null : off.get(r.item);
          if (!o) { fresh.push(r); continue; }
          await workspace.mutate({ kind: 'moment', moment: reactivateMoment(r, o, role) });
          switched.current.add(r.item);
          some = true;
        }
        if (fresh.length) {
          const payload = priceGapPayload(fresh.map(r => ({ ...r, name: r.item })), threadId, new Date().toISOString().slice(0, 10), role);
          const res = await supabase.rpc('estim_import_prices', { payload: payload as never });
          if (res.error) throw new Error('save');
          for (const r of fresh) switched.current.add(r.item);
        }
      // 3. One rerun of the request.
      }, declined.length ? { items: declined, all: whole && declineOn } : undefined, ...(switchOn ? [aiWrites] : []));
      values?.delete(storeKey);
      if (listed.length) workspace.realStore.actions?.toast?.(BOX_RUN_TEXT.alreadyListed(listed));
    } catch (e) {
      setError(boxRunError(e, 'Svaren och priserna', writeReply) ?? (e instanceof Error && e.message === 'missing' ? JOB_BANK_TEXT.missing : some ? T.partly : T.failed));
      // A save whose answer was lost may still have gone through: read the price list again before a retry.
      await workspace.refresh?.().catch(() => undefined);
    } finally { setSaving(false); }
  }

  if (read === 'failed') return <>{fallback}</>;
  return <form className={`price-gap price-gap-look job-bank job-price${compact ? ' price-gap-compact' : ''}`} aria-label={T.heading} aria-busy={locked} onSubmit={e => { e.preventDefault(); void submit(); }}>
    <div className="price-gap-head"><Icon name="warn" /><span><b>{T.heading}</b><span className="xs muted">{T.intro}</span></span></div>
    {rows.map((r, i) => {
      const id = `jp-${threadId}-${i}`;
      const o = off.get(r.item);
      const unit = (!r.asNew && o?.unit) || r.unit;
      const price = unitPricePreview(r.hours, r.material, rate);
      return <fieldset key={r.item} className="job-bank-row price-gap-row" disabled={locked}>
        <legend>{r.item}</legend>
        {r.priceOnly
          ? <><p className="xs muted">{T.priceOnly}</p>
              {declineOn && <label className="row small price-gap-decline"><input type="checkbox" checked={r.choice !== 'ja'} onChange={e => change(i, { choice: e.target.checked ? 'inte_nu' : 'ja' })} />{T.notHere}</label>}</>
          : <div className="job-bank-choice" role="radiogroup" aria-label={r.item}>
              {CHOICES.map(([value, label]) => <label key={value} className="row small"><input type="radio" name={id} checked={r.choice === value} onChange={() => change(i, { choice: value })} />{label}</label>)}
            </div>}
        {!r.priceOnly && r.choice !== null && <label className="field" htmlFor={`${id}-n`}>{JOB_BANK_TEXT.saveAs}<input id={`${id}-n`} className="input sm" value={r.bankName} maxLength={200} onChange={e => change(i, { bankName: e.target.value })} /></label>}
        {r.choice === 'ja' && <>
          {o && <div className="price-gap-off">
            <p className="xs">Det här momentet finns i prislistan men är avstängt ({fieldValue(o.hours) || '0'} h och {kr(o.material)} material per {o.unit}).</p>
            <div className="price-gap-choice" role="radiogroup" aria-label={`Avstängt moment: ${r.item}`}>
              <label className="row small"><input type="radio" name={`${id}-off`} checked={!r.asNew} onChange={() => change(i, { asNew: false })} />Slå på</label>
              <label className="row small"><input type="radio" name={`${id}-off`} checked={r.asNew} onChange={() => change(i, { asNew: true })} />Lägg till som nytt</label>
            </div>
          </div>}
          <label className="field" htmlFor={`${id}-h`}>Arbete (timmar per {unit})<input id={`${id}-h`} className="input sm" inputMode="decimal" value={r.hours} placeholder="0" onChange={e => change(i, { hours: e.target.value })} /></label>
          <label className="field" htmlFor={`${id}-m`}>Material (kr per {unit}, exkl. moms)<input id={`${id}-m`} className="input sm" inputMode="decimal" value={r.material} placeholder="0" onChange={e => change(i, { material: e.target.value })} /></label>
          <label className="row small price-gap-rot"><input type="checkbox" checked={r.rot} onChange={e => change(i, { rot: e.target.checked })} />ROT</label>
          <p className="xs muted price-gap-sum" aria-live="polite">{price > 0 ? <>Pris per {unit}: <b>{kr(price)}</b> exkl. moms{rate > 0 ? ` (timpris ${kr(rate)})` : ''}</> : T.needsPrice}</p>
        </>}
      </fieldset>;
    })}
    <p className="xs muted job-bank-help">{JOB_BANK_TEXT.notNowHelp}<br />{JOB_BANK_TEXT.neverHelp}<br />{JOB_BANK_TEXT.saveAsHelp}</p>
    {read === 'loading' && <p className="xs muted" role="status">{T.loading}</p>}
    {error && <p className="small price-gap-error" role="alert">{error}</p>}
    {overPerson && <p className="xs muted price-gap-keeps" role="note">{BOX_RUN_TEXT.keepsText}</p>}
    {switchOn && !overPerson && <label className="price-gap-switch"><input type="checkbox" role="switch" className="price-gap-toggle" checked={aiWrites} disabled={locked} onChange={e => setAiWrites(e.target.checked)} aria-describedby={`jp-${threadId}-sw`} /><span><b>AI skriver svaret</b><span id={`jp-${threadId}-sw`} className="xs muted">Inget skickas förrän du godkänner.</span></span></label>}
    <div className="price-gap-foot">
      <Button variant="prototype" type="submit" className="btn btn-primary btn-sm" disabled={locked || !ready}>{busy || saving ? (writeReply ? T.working : T.workingNoAi) : T.submit}</Button>
      {(busy || saving) && <span className="spin" role="status" aria-label="Arbetar" />}
    </div>
  </form>;
}

/** Rows with a switched-off price-list match start with that item's values, as in the price box. */
function withOff(rows: JobPriceRow[], moments: Parameters<typeof inactiveMatch>[1]): JobPriceRow[] {
  return rows.map(r => {
    const o = inactiveMatch(r.item, moments);
    return o && !r.hours && !r.material ? { ...r, hours: fieldValue(o.hours), material: fieldValue(o.material), rot: o.rot } : r;
  });
}
