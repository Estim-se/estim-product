import { useEffect, useState } from 'react';
import { useServerFn } from '@tanstack/react-start';
import { useMutation } from '@tanstack/react-query';
import { format } from 'date-fns';
import { sv } from 'date-fns/locale';
import { CalendarIcon, MapPin, Plus, X } from 'lucide-react';
import type { Thread } from '@/data/inbox';
import { personVisitDraft, visitChoiceOn, visitSlotsValid, visitProposalInDraft } from '@/lib/visit-person-choice';
import { proposedVisitTimes } from '@/lib/ongoing';
import { rejectVisit } from '@/lib/visit-person-choice.functions';
import { Calendar } from '@/components/ui/calendar';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { threadChannel } from '../../../supabase/functions/_shared/feature-flag';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';

function VisitSlot({ value, index, busy, onChange, onRemove }: { value: string; index: number; busy: boolean; onChange: (value: string) => void; onRemove?: () => void }) {
  const [open, setOpen] = useState(false);
  const [datePart = '', timePart = ''] = value.split('T');
  const [hour = '', minute = ''] = timePart.split(':');
  const date = datePart ? new Date(`${datePart}T12:00`) : undefined;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return <div className="visit-slot">
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button variant="outline" className="visit-date" type="button" disabled={busy} aria-label={`Datum ${index + 1}`}><CalendarIcon />{date ? format(date, 'd MMM yyyy', { locale: sv }) : 'Välj datum'}</Button></PopoverTrigger>
      <PopoverContent className="w-auto p-0 pointer-events-auto" align="start"><Calendar mode="single" locale={sv} selected={date} disabled={{ before: today }} onSelect={day => { if (day) { onChange(`${format(day, 'yyyy-MM-dd')}T${hour}:${minute}`); setOpen(false); } }} className="pointer-events-auto" /></PopoverContent>
    </Popover>
    <div className="visit-time"><select aria-label={`Timme ${index + 1}`} value={hour} disabled={busy} onChange={e => onChange(`${datePart}T${e.target.value}:${minute}`)}><option value="">HH</option>{Array.from({ length: 24 }, (_, n) => String(n).padStart(2, '0')).map(h => <option key={h} value={h}>{h}</option>)}</select><span aria-hidden="true">:</span><select aria-label={`Minut ${index + 1}`} value={minute} disabled={busy} onChange={e => onChange(`${datePart}T${hour}:${e.target.value}`)}><option value="">MM</option>{Array.from({ length: 60 }, (_, n) => String(n).padStart(2, '0')).map(m => <option key={m} value={m}>{m}</option>)}</select></div>
    {onRemove && <Button variant="ghost" size="icon" type="button" aria-label={`Ta bort tid ${index + 1}`} disabled={busy} onClick={onRemove}><X /></Button>}
  </div>;
}

/**
 * The one way to pick visit times: a Swedish calendar without past days and a 24-hour clock. Every place that proposes
 * a site visit uses this list, so they cannot drift apart.
 */
export function VisitSlotList({ slots, busy, onChange }: { slots: readonly string[]; busy: boolean; onChange: (next: string[]) => void }) {
  const past = slots.some(s => !Number.isNaN(new Date(s).getTime()) && new Date(s).getTime() <= Date.now());
  return <>
    <div className="visit-slots">{slots.map((s, i) => <VisitSlot key={i} value={s} index={i} busy={busy} onChange={value => onChange(slots.map((v, n) => n === i ? value : v))} {...(slots.length > 1 ? { onRemove: () => onChange(slots.filter((_, n) => n !== i)) } : {})} />)}</div>
    {past && <p className="small" role="alert">Välj en tid framåt i tiden.</p>}
  </>;
}

/** Gate: nothing below (its server call needs a query client) mounts unless the box is shown. */
export function VisitPersonChoiceBox({ thread, panelHeading = false }: { thread: Thread; panelHeading?: boolean }) {
  const workspace = useWorkspace();
  const { state } = useEstim();
  if (workspace.mode !== 'real' || !visitChoiceOn(workspace, thread.ch) || !workspace.data?.visitRecommendations?.[thread.id]) return null;
  if (visitProposalInDraft(state.drafts[thread.id]?.text) && !panelHeading) return null;
  return <VisitChoice thread={thread} panelHeading={panelHeading} />;
}

function VisitChoice({ thread, panelHeading }: { thread: Thread; panelHeading: boolean }) {
  const workspace = useWorkspace();
  const { state, actions } = useEstim();
  const [slots, setSlots] = useState<string[]>(['']);
  const [problem, setProblem] = useState('');
  const [changing, setChanging] = useState(false);
  useEffect(() => { setSlots(['']); setProblem(''); setChanging(false); }, [thread.id]);
  const call = useServerFn(rejectVisit);
  const mutation = useMutation({ mutationFn: (input: Parameters<typeof call>[0]) => call(input), onSuccess: async out => {
    if (out.ok) await workspace.refresh?.();
    else setProblem(out.reason === 'missing' ? 'Nekandet kan inte sparas ännu. Funktionen behöver aktiveras från huvudprojektet.' : out.reason === 'changed' ? 'Jobbet har ändrats. Öppna ärendet igen innan du väljer.' : 'Valet kunde inte sparas. Försök igen.');
  }, onError: () => setProblem('Valet kunde inte sparas. Försök igen.') });
  const recommendation = workspace.data?.visitRecommendations?.[thread.id];
  const draft = state.drafts[thread.id];
  const proposed = visitProposalInDraft(draft?.text);
  // Outside the button row the box leaves once the proposal is in the draft, as before.
  if (workspace.mode !== 'real' || !visitChoiceOn(workspace, thread.ch) || !recommendation || proposed && !panelHeading) return null;
  // The times are read from the draft's own text, so they always match what the customer will get.
  const times = proposedVisitTimes(draft?.text ?? '') ?? [];
  const busy = Boolean(draft?.busy || draft?.sending || mutation.isPending);
  if (proposed && !changing) return <section className="visit-choice mt8" aria-label="Förslag på platsbesök">
    <p>Förslag på platsbesök ligger i utkastet.</p>
    {times.length > 0 && <ul className="visit-times" aria-label="Föreslagna tider">{times.map(t => <li key={t}>{t}</li>)}</ul>}
    <div className="visit-actions"><Button type="button" variant="outline" disabled={busy} onClick={() => { setSlots(['']); setProblem(''); setChanging(true); }}>Ändra tider</Button></div>
  </section>;
  const valid = visitSlotsValid(slots);
  const add = () => {
    if (busy) return;
    // Recheck the clock on click, not just at the last render.
    const text = personVisitDraft(thread.name.split(' ')[0] ?? '', thread.job, slots, workspace.data?.company?.signature || workspace.data?.company?.name || '', draft?.text ?? '');
    if (!text) { setProblem('Välj datum och tid framåt i tiden för varje förslag.'); return; }
    if (draft) actions.editDraft(thread.id, text);
    else actions.startDraft(thread.id, thread.ch, text);
    setChanging(false);
  };
  return <section className="visit-choice mt8" aria-label="Rekommendation om platsbesök">
    <div className="visit-heading">{!panelHeading && <MapPin aria-hidden="true" />}<div>{!panelHeading && <b>Platsbesök rekommenderas för:</b>}<p>{thread.job.replace(/^(?:re|sv|fw|fwd):\s*/i, '') || 'Gå igenom jobbets förutsättningar på plats.'}</p></div></div>
    <p className="small muted">Välj datum och tid som förslag till kunden.</p>
    <form onSubmit={e => { e.preventDefault(); add(); }}>
      <VisitSlotList slots={slots} busy={busy} onChange={next => { setProblem(''); setSlots(next); }} />
      <div className="visit-actions">
        <Button type="submit" className="visit-submit" disabled={busy || !valid}>{proposed ? 'Byt förslaget i utkastet' : 'Lägg förslaget i utkastet'}</Button>
        {slots.length < 4 && <Button type="button" variant="outline" disabled={busy} onClick={() => setSlots(all => [...all, ''])}><Plus />Lägg till en tid</Button>}
        {proposed ? <Button type="button" variant="outline" disabled={busy} onClick={() => setChanging(false)}>Avbryt</Button> : <Button type="button" variant="outline" disabled={busy || !recommendation.canReject} onClick={() => {
          const channel = threadChannel(thread.ch);
          if (channel && (channel === 'email' || channel === 'whatsapp')) mutation.mutate({ data: { threadId: thread.id, channel, scope: recommendation.scope } });
        }}>Inget platsbesök behövs</Button>}
      </div>
    </form>
    {problem && <p role="alert" className="small">{problem}</p>}
  </section>;
}
