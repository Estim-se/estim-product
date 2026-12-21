import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { kr } from '@/lib/quote';
import { BOX_RUN_TEXT, activeNamed, boxRunError, commonRole, differsFromListed, fieldValue, inactiveMatch, priceGapPayload, priceGapReady, priceGapRows, reactivateMoment, unitPricePreview, type PriceGapOff, type PriceGapRow } from '@/lib/price-gap';
import { Icon } from './icon';
import { onPriceGapFocus, takePriceGapFocus } from './price-gap-focus';
import { useWorkspace } from './workspace-provider';
import { useServerFn } from '@tanstack/react-start';
import { jobBankOn } from '@/lib/job-bank';
import { saveJobBank } from '@/lib/job-bank.functions';
import { useCloseDeclinedChoice } from './close-declined-choice';
import { declinesWholeJob } from '@/lib/price-before-job';
import { featurePartVisible, featureVisible } from '@/lib/feature-flag';
import { threadChannel } from '../../../supabase/functions/_shared/feature-flag';

/**
 * Price box (flag PRICE_GAP_BOX): shown in place of the empty draft write-reply saved with "Pris saknas: X". The
 * person gives each item hours and/or material; saving goes through estim_import_prices (the same function as the
 * price import) and then reruns interpretation and reply. Nothing is sent.
 *
 * A name that only a switched-off price-list item carries is said so, with a choice: "Slå på" (that item gets the
 * values, which can be changed, and is switched on in one update) or "Lägg till som nytt". Switched-on items are saved
 * first and new ones last in one call, so pressing save again after a failure never adds anything twice.
 */
export function PriceGapBox({ threadId, names, busy, compact = false, channel, overPerson = false }: { threadId: string; names: string[]; busy: boolean; compact?: boolean; channel?: string; /** IP-H: the box stands above a person's kept text: no reply is written. */ overPerson?: boolean }) {
  const workspace = useWorkspace();
  // PRICE_GAP_DECLINE (test mode, per channel): "Vi gör inte detta" per item and "Tacka nej till hela förfrågan".
  const part = threadChannel(channel);
  const declineOn = part !== null && featurePartVisible(workspace, 'PRICE_GAP_DECLINE', part);
  const [declined, setDeclined] = useState<Record<string, boolean>>(() => workspace.realStore?.boxValues?.get<{ declined: Record<string, boolean> }>(`price-gap\u0001${threadId}\u0001${names.join('\u0000')}`)?.declined ?? {});
  // JOB_BANK: "Vi gör inte detta" is also saved in the company's job bank (a failed save never stops the box).
  const bankOn = jobBankOn(workspace, channel);
  const saveBank = useServerFn(saveJobBank);
  // PRICE_BEFORE_NEW_JOB: a new job the craftsman declines needs no "Nytt jobb" choice.
  const closeChoice = useCloseDeclinedChoice();
  // LOOK_FIXES part price_box_text (plan item 18): "er prislista", the tip on a row of its own, and "Tacka nej till
  // förfrågan" with the same look as the main button. Off: today's texts and look.
  const newText = featurePartVisible(workspace, 'LOOK_FIXES', 'price_box_text');
  // LOOK_FIXES part price_box_switch (plan item 18): the switch "AI skriver svaret" (on at start) and the short button
  // names "Spara pris" / "Tacka nej till förfrågan". Off, only the price or the no is saved and the person writes.
  const switchOn = featurePartVisible(workspace, 'LOOK_FIXES', 'price_box_switch');
  // IP-H (IR 9): typed values are kept in the store for the visit, per thread and names, so a remount shows them again.
  const storeKey = `price-gap\u0001${threadId}\u0001${names.join('\u0000')}`;
  const values = workspace.realStore?.boxValues;
  type Saved = { rows: PriceGapRow[]; asNew: Record<string, boolean>; declined: Record<string, boolean>; aiWrites: boolean };
  const restored = values?.get<Saved>(storeKey);
  const [aiWrites, setAiWrites] = useState(restored?.aiWrites ?? true);
  const writeReply = !overPerson && (!switchOn || aiWrites);
  // IP-H: what a no means for the reply: over a person's text nothing is written and the text stays.
  const noText = overPerson ? `Nejet sparas. ${BOX_RUN_TEXT.keepsText}` : 'Nejet sparas och du skriver svaret själv. Inget skickas förrän du skickar det.';
  // IP-H: items switched on by this box: never added again as new ones on a retry.
  const switched = useRef(new Set<string>());
  // LOOK_FIXES part price_box_look: larger text and one calm group per item instead of boxes inside the box.
  const look = featurePartVisible(workspace, 'LOOK_FIXES', 'price_box_look');
  const rate = Number(workspace.data?.company?.hourly_rate_ex_vat ?? 0);
  const namesKey = names.join('\u0000');
  const moments = workspace.data?.moments;
  const off = useMemo(() => new Map(names.map(n => [n, inactiveMatch(n, moments)] as const).filter((e): e is readonly [string, PriceGapOff] => e[1] !== null)), [namesKey, moments]); // eslint-disable-line react-hooks/exhaustive-deps
  // Per item with a switched-off match: true adds a new item instead of switching the old one on.
  const [asNew, setAsNew] = useState<Record<string, boolean>>(restored?.asNew ?? {});
  const start = () => values?.get<Saved>(storeKey)?.rows ?? priceGapRows(names, null).map(r => { const o = off.get(r.name); return o ? { ...r, hours: fieldValue(o.hours), material: fieldValue(o.material), rot: o.rot } : r; });
  const [rows, setRows] = useState<PriceGapRow[]>(start);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // The saved interpretation, to tell a no to these items from a no to the whole job.
  const [interpretation, setInterpretation] = useState<unknown>(null);
  // New names (another conversation, or a rerun that left other items) start a fresh form.
  useEffect(() => { const kept = values?.get<Saved>(storeKey); setRows(start()); setAsNew(kept?.asNew ?? {}); setDeclined(kept?.declined ?? {}); setError(''); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [threadId, namesKey]);
  useEffect(() => { values?.set(storeKey, { rows, asNew, declined, aiWrites } satisfies Saved); }, [values, storeKey, rows, asNew, declined, aiWrites]);
  // The unit of each item comes from the saved interpretation, read under the person's own access; "st" until then.
  useEffect(() => {
    let live = true;
    void supabase.from('threads').select('interpretation').eq('id', threadId).maybeSingle().then(res => {
      if (!live || res.error || !res.data) return;
      setInterpretation(res.data.interpretation);
      const units = priceGapRows(names, res.data.interpretation);
      setRows(current => current.map(r => ({ ...r, unit: units.find(u => u.name === r.name)?.unit ?? r.unit })));
    });
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, namesKey]);
  const role = useMemo(() => commonRole(workspace.data?.moments), [workspace.data?.moments]);
  const locked = busy || saving;
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (locked) return;
    let frame = 0;
    let nextFrame = 0;
    // Run after the inbox's normal scroll-to-end so the first price field wins on mobile too.
    const focus = () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(nextFrame);
      frame = requestAnimationFrame(() => {
        nextFrame = requestAnimationFrame(() => {
          const input = form.current?.querySelector<HTMLInputElement>('input[inputmode="decimal"]');
          if (!input || window.location.pathname !== '/inkorg' || !takePriceGapFocus(threadId)) return;
          input.scrollIntoView({ block: 'center' });
          input.focus({ preventScroll: true });
        });
      });
    };
    const unsubscribe = onPriceGapFocus(focus);
    focus();
    return () => { unsubscribe(); cancelAnimationFrame(frame); cancelAnimationFrame(nextFrame); };
  }, [threadId, namesKey, locked]);
  const change = (i: number, patch: Partial<PriceGapRow>) => setRows(all => all.map((r, n) => n === i ? { ...r, ...patch } : r));

  const reuse = (name: string) => (asNew[name] ? undefined : off.get(name));

  // Rows still to price: every row, or with PRICE_GAP_DECLINE the ones not declined.
  const pricing = declineOn ? rows.filter(r => !declined[r.name]) : rows;
  const declinedNames = declineOn ? rows.filter(r => declined[r.name]).map(r => r.name) : [];
  const ready = pricing.length ? priceGapReady(pricing) : declinedNames.length > 0;

  // price_box_text: every item is ticked "Vi gör inte detta". One button then says what happens: a no to the whole
  // request when these are all the job's items, else a no to this work only.
  const onlyNo = newText && declinedNames.length > 0 && !pricing.length;
  const noToAll = onlyNo && declinesWholeJob(interpretation, declinedNames, false);

  async function save(all = false) {
    if (locked || (!all && !ready)) return;
    setSaving(true); setError('');
    let some = false;
    const listed: string[] = [];
    // price_box_text: a no to the request still saves the prices that were typed in, so the work is in the price list next time.
    const toSave = all ? (newText ? pricing.filter(r => priceGapReady([r])) : []) : pricing;
    const decline = declineOn && (all || declinedNames.length) ? { items: all ? rows.map(r => r.name) : declinedNames, all } : undefined;
    try {
      await workspace.realStore.resolvePriceGap(threadId, async () => {
        if (decline) await closeChoice(threadId, decline.items, decline.all);
        // "Vi gör inte detta" is remembered as work the company does not do; a plain no to the request is not.
        const never = decline ? (decline.all ? (newText ? declinedNames : []) : decline.items) : [];
        if (bankOn && never.length) await saveBank({ data: { answers: never.map(name => ({ name, does: false })), source: 'svar' } }).catch(() => null);
        const fresh: PriceGapRow[] = [];
        // Switched-on items first: each is one update by id, so repeating it after a failure changes nothing more.
        for (const r of toSave) {
          // IP-H: switched on here before, or already active under the name (an earlier save, perhaps one whose answer
          // was lost): a second item with the same name would never link. A changed price for it is said, not dropped.
          const latest = workspace.data?.moments;
          if (switched.current.has(r.name) || activeNamed(r.name, latest)) { if (differsFromListed(r, latest)) listed.push(r.name); continue; }
          const o = reuse(r.name);
          if (!o) { fresh.push(r); continue; }
          await workspace.mutate({ kind: 'moment', moment: reactivateMoment(r, o, role) });
          switched.current.add(r.name);
          some = true;
        }
        if (!fresh.length) return;
        const payload = priceGapPayload(fresh, threadId, new Date().toISOString().slice(0, 10), role);
        const res = await supabase.rpc('estim_import_prices', { payload: payload as never });
        if (res.error) throw new Error('save');
        for (const r of fresh) switched.current.add(r.name);
      }, decline, ...(switchOn ? [aiWrites] : []));
      values?.delete(storeKey);
      if (listed.length) workspace.realStore.actions?.toast?.(BOX_RUN_TEXT.alreadyListed(listed));
    } catch (e) {
      setError(boxRunError(e, 'Priserna', writeReply) ?? (some ? 'Allt sparades inte. Tryck på Spara igen, inget läggs till dubbelt.' : 'Kunde inte spara priset. Kontrollera värdena och försök igen.'));
      // A save whose answer was lost may still have gone through: read the price list again before a retry.
      await workspace.refresh?.().catch(() => undefined);
    } finally { setSaving(false); }
  }

  // PRICE_BOX_COMPACT (test mode): one tight row per item on wide screens; the phone keeps its own compact layout.
  const tight = !compact && featureVisible(workspace, 'PRICE_BOX_COMPACT');
  return <form ref={form} className={`price-gap${compact ? ' price-gap-compact' : ''}${tight ? ' price-gap-tight' : ''}${look ? ' price-gap-look' : ''}`} aria-label="Pris saknas" aria-busy={locked} onSubmit={e => { e.preventDefault(); void save(); }}>
    <div className="price-gap-head"><Icon name="warn" /><span><b>Pris saknas i prislistan</b><span className="xs muted">{newText ? `Ange pris så sparas arbetet i er prislista och AI:n räknar offerten.${declineOn ? ` Kryssa i "Vi gör inte detta" om ni inte utför arbetet${bankOn ? ', så frågar AI:n inte om det igen' : ''}.` : ''}` : <>{switchOn && !aiWrites ? 'Ange pris så räknar AI:n offerten. Du skriver svaret själv.' : 'Ange pris så räknar AI:n offerten och skriver svaret.'} Priset sparas i prislistan.</>}</span></span></div>
    {rows.map((r, i) => {
      const id = `pg-${threadId}-${i}`;
      const price = unitPricePreview(r.hours, r.material, rate);
      const o = off.get(r.name);
      const unit = reuse(r.name)?.unit ?? r.unit;
      const out = declineOn && Boolean(declined[r.name]);
      return <fieldset key={r.name} className={`price-gap-row${out ? ' price-gap-declined' : ''}`} disabled={locked}>
        <legend>{r.name}</legend>
        {declineOn && <label className="row small price-gap-decline"><input type="checkbox" checked={out} onChange={e => setDeclined(d => ({ ...d, [r.name]: e.target.checked }))} />Vi gör inte detta</label>}
        {o && <div className="price-gap-off">
          <p className="xs">Det här momentet finns i prislistan men är avstängt ({fieldValue(o.hours) || '0'} h och {kr(o.material)} material per {o.unit}).{o.others > 0 ? ' Flera avstängda moment har samma namn, det senast ändrade används.' : ''}</p>
          <div className="price-gap-choice" role="radiogroup" aria-label={`Avstängt moment: ${r.name}`}>
            <label className="row small"><input type="radio" name={`${id}-off`} checked={!asNew[r.name]} onChange={() => setAsNew(a => ({ ...a, [r.name]: false }))} />Slå på</label>
            <label className="row small"><input type="radio" name={`${id}-off`} checked={Boolean(asNew[r.name])} onChange={() => setAsNew(a => ({ ...a, [r.name]: true }))} />Lägg till som nytt</label>
          </div>
          <p className="xs muted">{asNew[r.name] ? 'Ett nytt moment läggs till. Det avstängda ligger kvar.' : 'Momentet slås på med värdena nedan. Du kan ändra dem först.'}</p>
        </div>}
        <label className="field" htmlFor={`${id}-h`}>Arbete (timmar per {unit})<input id={`${id}-h`} className="input sm" inputMode="decimal" value={r.hours} placeholder="0" disabled={out} onChange={e => change(i, { hours: e.target.value })} /></label>
        <label className="field" htmlFor={`${id}-m`}>{newText ? `Material (kr per ${unit})` : `Material (kr per ${unit}, exkl. moms)`}<input id={`${id}-m`} className="input sm" inputMode="decimal" value={r.material} placeholder="0" disabled={out} onChange={e => change(i, { material: e.target.value })} /></label>
        <label className="row small price-gap-rot"><input type="checkbox" checked={r.rot} disabled={out} onChange={e => change(i, { rot: e.target.checked })} />ROT</label>
        <p className={`xs muted price-gap-sum${newText ? ' price-gap-sum-row' : ''}`} aria-live="polite">{out ? 'Ingår inte. Svaret säger att ni inte gör detta.' : price > 0 ? <>Pris per {unit}: <b>{kr(price)}</b> exkl. moms{rate > 0 ? ` (timpris ${kr(rate)})` : ''}</> : newText ? 'Ange timmar eller material. Priser exkl. moms.' : 'Ange timmar eller material.'}</p>
      </fieldset>;
    })}
    {error && <p className="small price-gap-error" role="alert">{error}</p>}
    {overPerson && <p className="xs muted price-gap-keeps" role="note">{BOX_RUN_TEXT.keepsText}</p>}
    {switchOn && !overPerson && <label className="price-gap-switch"><input type="checkbox" role="switch" className="price-gap-toggle" checked={aiWrites} disabled={locked} onChange={e => setAiWrites(e.target.checked)} aria-describedby={`pg-${threadId}-sw`} /><span><b>AI skriver svaret</b><span id={`pg-${threadId}-sw`} className="xs muted">Inget skickas förrän du godkänner.</span></span></label>}
    <div className="price-gap-foot">
      {onlyNo
        // Nothing left to price: one button, named after what it does.
        ? <Button variant="prototype" type="button" className="btn btn-primary btn-sm" disabled={locked} onClick={() => { if (!noToAll) void save(); else if (window.confirm(`Tacka nej till förfrågan? ${writeReply ? 'AI:n skriver ett kort och vänligt nej utan pris. Inget skickas förrän du godkänner svaret.' : noText}`)) void save(true); }}>{locked ? (writeReply ? 'Sparar och skriver svar…' : 'Sparar…') : noToAll ? 'Tacka nej till förfrågan' : 'Tacka nej till detta arbete'}</Button>
        : <>
      <Button variant="prototype" type="submit" className="btn btn-primary btn-sm" disabled={locked || !ready}>{locked ? (writeReply ? 'Sparar och skriver svar…' : 'Sparar…') : switchOn || overPerson ? (declinedNames.length && !pricing.length ? 'Spara' : 'Spara pris') : declinedNames.length && !pricing.length ? 'Skriv svar' : 'Spara pris och skriv svar'}</Button>
      {declineOn && <Button variant="prototype" type="button" className={newText || switchOn ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm'} disabled={locked}
        onClick={() => { if (window.confirm(newText ? `Tacka nej till förfrågan? ${pricing.some(r => priceGapReady([r])) ? 'Priset du har angett sparas i prislistan. ' : ''}${writeReply ? 'AI:n skriver ett kort och vänligt nej utan pris. Inget skickas förrän du godkänner svaret.' : noText}` : `${switchOn ? 'Tacka nej till förfrågan' : 'Tacka nej till hela förfrågan'}? ${writeReply ? 'AI:n skriver ett kort och vänligt nej utan pris. Inget skickas förrän du godkänner svaret.' : noText}`)) void save(true); }}>{newText || switchOn ? 'Tacka nej till förfrågan' : 'Tacka nej till hela förfrågan'}</Button>}
      </>}
      {locked && <span className="spin" role="status" aria-label="Arbetar" />}
    </div>
  </form>;
}
