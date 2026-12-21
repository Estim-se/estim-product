import { useEffect, useState } from 'react';
import { useServerFn } from '@tanstack/react-start';
import { Button } from '@/components/ui/button';
import { JOB_BANK_TEXT as T, jobAnswers, type JobChoice } from '@/lib/job-bank';
import { saveJobBank } from '@/lib/job-bank.functions';
import { Icon } from './icon';
import { useCloseDeclinedChoice } from './close-declined-choice';
import { useWorkspace } from './workspace-provider';
import { JobPriceBox } from './job-price-box';
import { BOX_RUN_TEXT, boxRunError } from '@/lib/price-gap';
import { threadChannel } from '../../../supabase/functions/_shared/feature-flag';

const CHOICES: [JobChoice, string][] = [['ja', T.yes], ['inte_nu', T.notNow], ['aldrig', T.never]];

/**
 * "Gör ni det här jobbet?" (flag JOB_BANK): shown in place of the empty draft write-reply saved with "Gör ni detta: X",
 * before the customer gets any detail question. Every answer is saved in the company's job bank ("Inte just nu" as a no
 * for 30 days); "Inte just nu" and "Nej, aldrig" also decline the work in this conversation. The request is then run again. Nothing is sent.
 */
export function JobBankBox(props: { threadId: string; names: string[]; busy: boolean; compact?: boolean; channel?: string | undefined; /** IP-H: above a person's kept text. */ overPerson?: boolean }) {
  const workspace = useWorkspace();
  // IP-H (IR 1): where the price box also covers the channel, the question and the price are one form.
  const part = threadChannel(props.channel);
  // When the interpretation cannot be read, today's two steps: this box, and the price box after it.
  if (part && workspace.data?.priceGapChannels?.includes(part)) return <JobPriceBox {...props} fallback={<JobBankOnly {...props} />} />;
  return <JobBankOnly {...props} />;
}

function JobBankOnly({ threadId, names, busy, compact = false, overPerson = false }: { threadId: string; names: string[]; busy: boolean; compact?: boolean; overPerson?: boolean }) {
  const workspace = useWorkspace();
  const save = useServerFn(saveJobBank);
  const key = names.join('\u0000');
  const start = () => names.map(name => ({ item: name, name, choice: null as JobChoice | null }));
  const [rows, setRows] = useState(start);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setRows(start()); setError(''); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [threadId, key]);
  const locked = busy || saving;
  const ready = rows.every(r => r.choice !== null && r.name.trim());
  const change = (i: number, patch: Partial<(typeof rows)[number]>) => setRows(all => all.map((r, n) => n === i ? { ...r, ...patch } : r));

  // PRICE_BEFORE_NEW_JOB: a new job the craftsman declines needs no "Nytt jobb" choice.
  const closeChoice = useCloseDeclinedChoice();

  async function submit() {
    if (locked || !ready) return;
    setSaving(true); setError('');
    const { bank, declined } = jobAnswers(rows.map(r => ({ item: r.item, name: r.name, choice: r.choice ?? 'inte_nu' })));
    try {
      await workspace.realStore.resolvePriceGap(threadId, async () => {
        const out = await save({ data: { answers: bank, source: 'svar' } });
        if (!out.ok) throw new Error(out.reason);
        if (declined.length) await closeChoice(threadId, declined, false);
      }, declined.length ? { items: declined, all: false } : undefined);
    } catch (e) {
      setError(boxRunError(e, 'Svaret', !overPerson) ?? (e instanceof Error && e.message === 'missing' ? T.missing : T.failed));
    } finally { setSaving(false); }
  }

  return <form className={`price-gap price-gap-look job-bank${compact ? ' price-gap-compact' : ''}`} aria-label={T.heading} aria-busy={locked} onSubmit={e => { e.preventDefault(); void submit(); }}>
    <div className="price-gap-head"><Icon name="warn" /><span><b>{T.heading}</b><span className="xs muted">{T.intro}</span></span></div>
    {rows.map((r, i) => {
      const id = `jb-${threadId}-${i}`;
      return <fieldset key={r.item} className="job-bank-row" disabled={locked}>
        <legend>{r.item}</legend>
        <div className="job-bank-choice" role="radiogroup" aria-label={r.item}>
          {CHOICES.map(([value, label]) => <label key={value} className="row small"><input type="radio" name={id} checked={r.choice === value} onChange={() => change(i, { choice: value })} />{label}</label>)}
        </div>
        {r.choice !== null && <label className="field" htmlFor={`${id}-n`}>{T.saveAs}<input id={`${id}-n`} className="input sm" value={r.name} maxLength={200} onChange={e => change(i, { name: e.target.value })} /></label>}
      </fieldset>;
    })}
    <p className="xs muted job-bank-help">{T.notNowHelp}<br />{T.neverHelp}<br />{T.saveAsHelp}</p>
    {overPerson && <p className="xs muted price-gap-keeps" role="note">{BOX_RUN_TEXT.keepsText}</p>}
    {error && <p className="small price-gap-error" role="alert">{error}</p>}
    <div className="price-gap-foot">
      <Button variant="prototype" type="submit" className="btn btn-primary btn-sm" disabled={locked || !ready}>{locked ? T.working : T.submit}</Button>
      {locked && <span className="spin" role="status" aria-label="Arbetar" />}
    </div>
  </form>;
}
