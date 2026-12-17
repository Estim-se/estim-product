// Test companies and the admin page "Tester" (main switch TEST_COMPANY, off by default). ManagementPage and the two
// shells mount these only when the workspace says the switch is on, so nothing changes while it is off.
import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { createTestCompany, loadFeatureTests, setFeatureTest, type FeatureTestsPanel } from '@/lib/test-company.functions';
import { FEATURE_FILTERS, filterFeatureRows, type FeatureFilter, FEATURE_SORTS, FEATURE_STATE_TEXT, NO_TEST_COMPANY_MESSAGE, SECRET_HELP, featureEventText, featureSections, type FeatureSort, type FeatureTestRow } from '@/lib/test-company-rules';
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

type Change = { name: string; on: boolean; companyId: string };

/** The panel as it looks right after a change, so a box or pilot changes at once and goes back if the save fails. */
function applyChange(panel: Extract<FeatureTestsPanel, { enabled: true }>, change: Change): FeatureTestsPanel {
  const own = change.companyId === panel.company?.id;
  const name = panel.companies.find(c => c.id === change.companyId)?.name ?? 'Företaget';
  return { ...panel, rows: panel.rows.map(row => {
    if (row.name !== change.name) return row;
    if (own) return row.state === 'live' || row.state === 'off' ? row : { ...row, state: change.on ? 'ticked' : 'unticked' };
    const pilots = row.pilots.filter(p => p.id !== change.companyId);
    return { ...row, pilots: change.on ? [...pilots, { id: change.companyId, name, since: new Date().toISOString() }] : pilots };
  }) };
}

/**
 * The admin page "Tester": per listed implementation, a box for the admin's own test company and the pilot companies
 * it is on for. Pilots see nothing about it but the feature itself; the history at the bottom is for admins only.
 */
export function FeatureTestsPage() {
  const search = useSearch({ from: '/admin' });
  const navigate = useNavigate({ from: '/admin' });
  const filter: FeatureFilter = FEATURE_FILTERS.find(([key]) => key === search.testkanal)?.[0] ?? 'all';
  const read = useServerFn(loadFeatureTests), write = useServerFn(setFeatureTest);
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['feature-tests'], queryFn: () => read(), staleTime: 30_000, retry: false });
  const [sort, setSort] = useState<FeatureSort>('nyast'), [term, setTerm] = useState(''), [error, setError] = useState('');
  const change = useMutation({
    mutationFn: (input: Change) => write({ data: input }),
    onMutate: async input => {
      setError('');
      await client.cancelQueries({ queryKey: ['feature-tests'] });
      const before = client.getQueryData<FeatureTestsPanel>(['feature-tests']);
      if (before?.enabled) client.setQueryData(['feature-tests'], applyChange(before, input));
      return { before };
    },
    onError: (e, _input, ctx) => { if (ctx?.before) client.setQueryData(['feature-tests'], ctx.before); setError(e instanceof Error ? e.message : 'Valet kunde inte sparas.'); },
    onSettled: () => void client.invalidateQueries({ queryKey: ['feature-tests'] }),
  });
  const rows = useMemo(() => query.data?.enabled ? query.data.rows : [], [query.data]);
  const sections = useMemo(() => featureSections(filterFeatureRows(rows, filter), sort, term), [rows, sort, term, filter]);
  if (query.isPending) return <Loading label="Läser testerna…" className="mt24" />;
  if (query.error) return <div className="admin-empty"><h2>Tester</h2><p role="alert">{query.error instanceof Error ? query.error.message : 'Testerna kunde inte läsas.'}</p></div>;
  if (!query.data?.enabled) return <div className="admin-empty"><h2>Tester</h2><p>Testföretag är inte påslaget i den här miljön.</p></div>;
  const panel = query.data;
  const ticked = rows.filter(r => r.state === 'ticked').length;
  const blocked = change.isPending || panel.sqlMissing;
  // The same layout as the dashboard: headings on the page, the rows in white cards. Flags without a group that follow
  // each other in the chosen order share one card.
  const blocks: { key: string; title: string; rows: FeatureTestRow[] }[] = [];
  for (const section of sections) {
    const last = blocks[blocks.length - 1];
    if (!section.group && last?.key.startsWith('other:')) last.rows.push(...section.rows);
    else blocks.push(section.group ? { key: `g:${section.group}`, title: section.group, rows: section.rows } : { key: `other:${section.rows[0]!.name}`, title: 'Övriga funktioner', rows: [...section.rows] });
  }
  return <div className="admin-dashboard feature-tests">
    <header className="admin-dash-head">
      <h1 id="feature-tests-heading">Tester</h1>
      {panel.company && <p className="small muted">Bockarna gäller ditt testföretag <b>{panel.company.name}</b>: {ticked === 1 ? '1 funktion är på' : `${ticked} funktioner är på`} där. Pilotföretag lägger du till per funktion.</p>}
      <div className="small muted ft-help">
        <p>{SECRET_HELP.intro}</p>
        <ul>{SECRET_HELP.values.map(([value, text]) => <li key={value}><b>{value}</b>: {text}</li>)}</ul>
        <p>{SECRET_HELP.pilots}</p>
      </div>
    </header>
    {!panel.company && !panel.sqlMissing && <p className="flag" role="note">{NO_TEST_COMPANY_MESSAGE}</p>}
    {panel.sqlMissing && <p className="flag" role="alert">Tabellen för bockarna finns inte i databasen ännu (docs/access/test-companies.sql). Inget kan väljas förrän den är tillämpad.</p>}
    {error && <p className="flag" role="alert">{error}</p>}
    {rows.length > 0 && <div className="ft-tools">
      <label className="admin-search"><Icon name="search" /><span className="sr-only">Sök test</span><input className="input" type="search" placeholder="Sök namn, beskrivning, grupp eller företag" value={term} onChange={e => setTerm(e.target.value)} /></label>
      <label className="field">Visa<select className="input sm" value={filter} onChange={e => { const value = e.target.value; void navigate({ search: prev => { const { testkanal: _filter, ...rest } = prev; return value === 'all' ? rest : { ...rest, testkanal: value }; }, replace: true }); }}>{FEATURE_FILTERS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label className="field">Sortera<select className="input sm" value={sort} onChange={e => setSort(e.target.value as FeatureSort)}>{FEATURE_SORTS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
    </div>}
    {rows.length > 0 && <p className="small muted">E-post och WhatsApp visar kanalens egna flaggor. Gemensamt för kanaler visar ändringar som gäller båda. Övrigt omfattar bland annat administration och kundportalen.</p>}
    {!rows.length && <p className="muted">Inga funktioner har testläge ännu. En ny implementation läggs i FEATURE_FLAGS (supabase/functions/_shared/feature-flag.ts) och syns då här.</p>}
    {rows.length > 0 && !sections.length && <p className="muted">Inga tester matchar sökningen och filtret.</p>}
    {blocks.map(block => <details key={block.key} className="admin-dash-section ft-section">
      <summary className="admin-wa-head">
        <h2>{block.title}</h2>
        <span className="admin-tab-n">{block.rows.length}</span>
      </summary>
      <ul className="card mt12 admin-dash-stack ft-rows">{block.rows.map(row => {
        const locked = row.state === 'live' || row.state === 'off';
        const addable = panel.companies.filter(c => !row.pilots.some(p => p.id === c.id));
        return <li className="ft-row" key={row.name}>
          <label className="ft-main">
            <input type="checkbox" checked={row.state === 'live' || row.state === 'ticked'} disabled={locked || blocked || !panel.company}
              onChange={e => panel.company && change.mutate({ name: row.name, on: e.target.checked, companyId: panel.company.id })} />
            <span className="ft-text"><b>{row.label}</b><span className="muted small"><code>{row.name}</code> · tillagd {row.added}</span></span>
          </label>
          <span className={`chip ft-state ${row.state === 'live' ? 'chip-sage' : row.state === 'ticked' ? 'chip-ink' : 'chip-line'}`}>{FEATURE_STATE_TEXT[row.state]}</span>
          <div className="ft-pilots" aria-label={`Pilotföretag för ${row.label}`}>
            <span className="muted">Pilotföretag:</span>
            {!row.pilots.length && <span className="muted">inga</span>}
            {row.pilots.map(pilot => <span key={pilot.id} className="chip chip-lime ft-pilot" title={`Sedan ${pilot.since.slice(0, 10)}`}>
              {pilot.name}
              <button type="button" aria-label={`Stäng av ${row.label} för ${pilot.name}`} disabled={blocked}
                onClick={() => change.mutate({ name: row.name, on: false, companyId: pilot.id })}>×</button>
            </span>)}
            {!locked && addable.length > 0 && <label><span className="sr-only">Lägg till pilotföretag för {row.label}</span>
              <select className="input sm ft-add" value="" disabled={blocked} onChange={e => { if (e.target.value) change.mutate({ name: row.name, on: true, companyId: e.target.value }); }}>
                <option value="">Lägg till pilotföretag…</option>
                {addable.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select></label>}
          </div>
        </li>;
      })}</ul>
    </details>)}
    {panel.events.length > 0 && <details className="admin-dash-section ft-section">
      <summary className="admin-wa-head"><h2 id="feature-tests-history">Senaste ändringar</h2></summary>
      <p className="small muted mt8">Bara plattformsadmin ser historiken. Företagen ser inget av den.</p>
      <div className="card mt12 admin-dash-stack">
        <ol className="admin-events">{panel.events.map((event, i) => <li key={`${event.at}-${i}`}>
          <time dateTime={event.at}>{new Date(event.at).toLocaleString('sv-SE', { dateStyle: 'medium', timeStyle: 'short' })}</time>
          <span>{featureEventText(event)}</span>
        </li>)}</ol>
      </div>
    </details>}
  </div>;
}
