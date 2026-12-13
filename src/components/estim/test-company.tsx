// Test companies and the admin page "Tester" (main switch TEST_COMPANY, off by default). ManagementPage and the two
// shells mount these only when the workspace says the switch is on, so nothing changes while it is off.
import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { Link, useNavigate } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { createTestCompany, loadFeatureTests, setFeatureTest, type FeatureTestsPanel } from '@/lib/test-company.functions';
import { FEATURE_SORTS, FEATURE_STATE_TEXT, LIVE_INFO, NO_TEST_COMPANY_MESSAGE, featureSections, type FeatureSort } from '@/lib/test-company-rules';
import { useWorkspace } from './workspace-provider';
import { Icon } from './icon';
import { Loading } from './v2/scope';

export { TestCompanyChip } from './test-company-chip';

/** For a platform admin without a company: creates a test company with them as owner, then opens Kanaler. */
export function CreateTestCompany() {
  const workspace = useWorkspace();
  const navigate = useNavigate();
  const create = useServerFn(createTestCompany);
  const [name, setName] = useState(''), [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [done, setDone] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setMessage('');
    try {
      const result = await create({ data: { name } });
      await workspace.refresh();
      if (result.notice) { setDone(true); setMessage(result.notice); return; }
      void navigate({ to: '/kanaler' });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Testföretaget kunde inte skapas.');
    } finally { setBusy(false); }
  }
  return <form className="admin-create" onSubmit={e => void submit(e)}>
    <h1>Nytt testföretag</h1>
    <p className="muted">Du blir ägare direkt, utan inbjudan. Funktioner som testas syns bara i testföretag. Koppla e-post eller WhatsApp under Kanaler när företaget är skapat: svar skickas på riktigt, som i alla företag.</p>
    <label className="field">Företagsnamn<input className="input" required maxLength={200} value={name} onChange={e => setName(e.target.value)} disabled={done} /></label>
    <div className="row wrap">
      {done ? <Button asChild variant="prototype" className="btn btn-primary"><Link to="/kanaler">Till Kanaler</Link></Button>
        : <Button variant="prototype" className="btn btn-primary" disabled={busy} type="submit"><Icon name="plus" />{busy ? 'Skapar…' : 'Skapa testföretag'}</Button>}
      {message && <span role="status">{message}</span>}
    </div>
  </form>;
}

/** The admin page "Tester": tick which listed implementations are on in the admin's own test company. */
export function FeatureTestsPage() {
  const read = useServerFn(loadFeatureTests), write = useServerFn(setFeatureTest);
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['feature-tests'], queryFn: () => read(), staleTime: 30_000, retry: false });
  const [sort, setSort] = useState<FeatureSort>('nyast'), [term, setTerm] = useState(''), [error, setError] = useState('');
  const tick = useMutation({
    mutationFn: (input: { name: string; on: boolean }) => write({ data: input }),
    // Optimistic: the box changes at once and goes back if the save fails.
    onMutate: async input => {
      setError('');
      await client.cancelQueries({ queryKey: ['feature-tests'] });
      const before = client.getQueryData<FeatureTestsPanel>(['feature-tests']);
      if (before?.enabled) {
        const next: FeatureTestsPanel = { ...before, rows: before.rows.map(r => r.name === input.name ? { ...r, state: input.on ? 'ticked' : 'unticked' } : r) };
        client.setQueryData(['feature-tests'], next);
      }
      return { before };
    },
    onError: (e, _input, ctx) => { if (ctx?.before) client.setQueryData(['feature-tests'], ctx.before); setError(e instanceof Error ? e.message : 'Bocken kunde inte sparas.'); },
    onSettled: () => void client.invalidateQueries({ queryKey: ['feature-tests'] }),
  });
  const rows = useMemo(() => query.data?.enabled ? query.data.rows : [], [query.data]);
  const sections = useMemo(() => featureSections(rows, sort, term), [rows, sort, term]);
  if (query.isPending) return <Loading label="Läser testerna…" className="mt24" />;
  if (query.error) return <div className="admin-empty"><h2>Tester</h2><p role="alert">{query.error instanceof Error ? query.error.message : 'Testerna kunde inte läsas.'}</p></div>;
  if (!query.data?.enabled) return <div className="admin-empty"><h2>Tester</h2><p>Testföretag är inte påslaget i den här miljön.</p></div>;
  const panel = query.data;
  const ticked = rows.filter(r => r.state === 'ticked').length;
  return <section className="feature-tests" aria-labelledby="feature-tests-heading">
    <h1 id="feature-tests-heading">Tester</h1>
    {panel.company
      ? <p className="muted">Bockarna gäller ditt testföretag <b>{panel.company.name}</b>: {ticked === 1 ? '1 funktion är på' : `${ticked} funktioner är på`} där. Bocka i det som ska testas just nu.</p>
      : !panel.sqlMissing && <p className="flag" role="note">{NO_TEST_COMPANY_MESSAGE}</p>}
    <p className="price-warn small mt12" role="note">{LIVE_INFO}</p>
    {panel.sqlMissing && <p className="flag mt12" role="alert">Tabellen för bockarna finns inte i databasen ännu (docs/access/test-companies.sql). Inget kan bockas i förrän den är tillämpad.</p>}
    <div className="row wrap mt16">
      <label className="admin-search"><Icon name="search" /><span className="sr-only">Sök test</span><input className="input" type="search" placeholder="Sök namn, beskrivning eller grupp" value={term} onChange={e => setTerm(e.target.value)} /></label>
      <label className="field">Sortera<select className="input sm" value={sort} onChange={e => setSort(e.target.value as FeatureSort)}>{FEATURE_SORTS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
    </div>
    {error && <p className="flag mt12" role="alert">{error}</p>}
    {!rows.length && <p className="muted mt16">Inga funktioner har testläge ännu. En ny implementation läggs i FEATURE_FLAGS (supabase/functions/_shared/feature-flag.ts) och syns då här.</p>}
    {rows.length > 0 && !sections.length && <p className="muted mt16">Inga tester matchar sökningen.</p>}
    <div className="feature-test-list mt16">
      {sections.map(section => {
        const list = <ul className="team-list">{section.rows.map(row => {
          const locked = row.state === 'live' || row.state === 'off';
          return <li className="team-row" key={row.name}>
            <label className="row wrap min-w-0">
              <input type="checkbox" checked={row.state === 'live' || row.state === 'ticked'} disabled={locked || tick.isPending || panel.sqlMissing || !panel.company}
                onChange={e => tick.mutate({ name: row.name, on: e.target.checked })} />
              <span className="team-who"><b>{row.label}</b><span className="muted small"><code>{row.name}</code> · tillagd {row.added}</span></span>
            </label>
            <span className={`chip ${row.state === 'live' ? 'chip-sage' : row.state === 'ticked' ? 'chip-ink' : 'chip-line'}`}>{FEATURE_STATE_TEXT[row.state]}</span>
          </li>;
        })}</ul>;
        if (!section.group) return <div key={section.rows[0]!.name}>{list}</div>;
        return <details key={`g:${section.group}`} open className="feature-test-group">
          <summary><b>{section.group}</b> <span className="muted small">{section.rows.length === 1 ? '1 flagga' : `${section.rows.length} flaggor`}</span></summary>
          {list}
        </details>;
      })}
    </div>
  </section>;
}
