import { useContext, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { Button } from '@/components/ui/button';
import { featurePartVisible } from '@/lib/feature-flag';
import { JOB_BANK_TEXT as T, jobBankStatus, type JobChoice } from '@/lib/job-bank';
import { deleteJobBank, listJobBank, saveJobBank } from '@/lib/job-bank.functions';
import { WorkspaceContext } from './workspace-context';

const KEY = ['job-bank'];
const CHOICES: JobChoice[] = ['ja', 'inte_nu', 'aldrig'];
const FILTERS = ['alla', ...CHOICES] as const;
const STATUS: Record<JobChoice, string> = { ja: 'Gör vi', inte_nu: 'Inte just nu', aldrig: 'Gör vi inte' };

/**
 * Inställningar → Priser, "Jobb ni gör och inte gör" (flag JOB_BANK): the company's job bank, to look through (all, or one
 * answer at a time), add to, change the answer of (Gör vi / Inte just nu / Gör vi inte) and remove from. Renders nothing while the flag is off for every channel, and nothing is read then.
 */
export function JobBankSettings() {
  const workspace = useContext(WorkspaceContext);
  const on = workspace?.mode === 'real' && (featurePartVisible(workspace, 'JOB_BANK', 'email') || featurePartVisible(workspace, 'JOB_BANK', 'whatsapp'));
  return on ? <JobBankList /> : null;
}

function JobBankList() {
  const list = useServerFn(listJobBank), save = useServerFn(saveJobBank), remove = useServerFn(deleteJobBank);
  const client = useQueryClient();
  const bank = useQuery({ queryKey: KEY, queryFn: () => list(), staleTime: 60_000 });
  const [name, setName] = useState('');
  const [choice, setChoice] = useState<JobChoice>('ja');
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('alla');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (work: () => Promise<{ ok: boolean }>) => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      if (!(await work()).ok) setError(T.failed);
      await client.invalidateQueries({ queryKey: KEY });
    } catch { setError(T.failed); } finally { setBusy(false); }
  };
  const rows = bank.data?.ok ? bank.data.rows : [];
  const now = Date.now();
  const count = (c: JobChoice) => rows.filter(r => jobBankStatus(r) === c).length;
  const shown = filter === 'alla' ? rows : rows.filter(r => jobBankStatus(r) === filter);
  const answer = (n: string, c: JobChoice) => ({ name: n, does: c === 'ja', ...(c === 'inte_nu' ? { notNow: true } : {}) });
  return <section className="card" aria-labelledby="job-bank-title">
    <h3 id="job-bank-title">Jobb ni gör och inte gör</h3>
    <p className="small muted">AI:n läser listan när en kund frågar om arbete som saknas i prislistan. Arbeten i prislistan behöver inte stå här. Står ett jobb inte i listan frågar AI:n er först. Står det som nej tackar AI:n nej utan att fråga.</p>
    {bank.isLoading && <p className="small muted" role="status">Hämtar…</p>}
    {bank.data && !bank.data.ok && <p className="small" role="alert">{bank.data.reason === 'missing' ? T.missing : 'Kunde inte hämta listan.'}</p>}
    {bank.data?.ok && rows.length === 0 && <p className="small muted">Inga jobb sparade ännu.</p>}
    {rows.length > 0 && <div className="job-bank-filter" role="group" aria-label="Visa">
      {FILTERS.map(f => <button key={f} type="button" className="job-bank-chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>
        {f === 'alla' ? 'Alla' : STATUS[f]} ({f === 'alla' ? rows.length : count(f)})
      </button>)}
    </div>}
    {rows.length > 0 && shown.length === 0 && <p className="small muted">Inga jobb med det svaret.</p>}
    {shown.length > 0 && <ul className="job-bank-list">
      {shown.map(r => { const status = jobBankStatus(r); return <li key={r.id}>
        <span>{r.name}{status === 'inte_nu' && <span className="small muted job-bank-note">{r.ask_again_at && Date.parse(r.ask_again_at) > now ? `Frågas igen efter ${new Date(r.ask_again_at).toLocaleDateString('sv-SE')}` : 'Frågas igen nästa gång'}</span>}</span>
        <select className="input sm" aria-label={`Svar för ${r.name}`} value={status} disabled={busy}
          onChange={e => { const c = e.target.value as JobChoice; void run(() => save({ data: { answers: [answer(r.name, c)], source: 'manuell' } })); }}>
          {CHOICES.map(c => <option key={c} value={c}>{STATUS[c]}</option>)}
        </select>
        <Button variant="prototype" type="button" className="btn btn-ghost btn-sm" disabled={busy} aria-label={`Ta bort ${r.name}`} onClick={() => void run(() => remove({ data: { id: r.id } }))}>Ta bort</Button>
      </li>; })}
    </ul>}
    <form className="job-bank-add mt8" onSubmit={e => { e.preventDefault(); const n = name.trim(); if (n) void run(async () => { const out = await save({ data: { answers: [answer(n, choice)], source: 'manuell' } }); if (out.ok) setName(''); return out; }); }}>
      <input className="input sm" aria-label="Nytt jobb" placeholder="Till exempel Laddbox" maxLength={200} value={name} disabled={busy} onChange={e => setName(e.target.value)} />
      <select className="input sm" aria-label="Svar för nytt jobb" value={choice} disabled={busy} onChange={e => setChoice(e.target.value as JobChoice)}>
        {CHOICES.map(c => <option key={c} value={c}>{STATUS[c]}</option>)}
      </select>
      <Button variant="prototype" type="submit" className="btn btn-primary btn-sm" disabled={busy || !name.trim()}>Lägg till</Button>
    </form>
    {error && <p className="small price-gap-error" role="alert">{error}</p>}
  </section>;
}
