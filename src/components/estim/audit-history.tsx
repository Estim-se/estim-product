import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useWorkspace } from './workspace-provider';
import { getCompanyAudit } from '@/lib/thread-history.functions';
import { auditEvent } from '@/lib/real-presentation';
import { AUDIT_PERIODS, auditEventOptions, auditPersonOptions, filterAuditItems, type AuditPeriod } from '@/lib/audit-filter';

type AuditItems = NonNullable<ReturnType<typeof useWorkspace>['data']>['audit'];
const NO_ITEMS: AuditItems = [];

export function AuditHistory() {
  const { data } = useWorkspace();
  // LAZY_INBOX: the workspace read holds only the latest events, so the whole list is read when this tab opens.
  return data?.lazy ? <LazyAuditHistory companyId={data.company?.id} /> : <AuditList items={data?.audit ?? NO_ITEMS} />;
}

function LazyAuditHistory({ companyId }: { companyId: string | undefined }) {
  const readAudit = useServerFn(getCompanyAudit);
  const company = useQuery({ queryKey: ['company-audit', companyId], queryFn: () => readAudit(), staleTime: 60_000 });
  return <AuditList items={company.data ?? NO_ITEMS} />;
}

function AuditList({ items }: { items: AuditItems }) {
  const [query, setQuery] = useState('');
  const [eventFilter, setEventFilter] = useState('');
  const [personFilter, setPersonFilter] = useState('');
  const [period, setPeriod] = useState<AuditPeriod>('all');

  const events = useMemo(() => auditEventOptions(items), [items]);
  const people = useMemo(() => auditPersonOptions(items), [items]);
  const activeEvent = events.includes(eventFilter) ? eventFilter : '';
  const activePerson = people.includes(personFilter) ? personFilter : '';
  const isFiltered = Boolean(query.trim()) || Boolean(activeEvent) || Boolean(activePerson) || period !== 'all';

  const filtered = useMemo(
    () => filterAuditItems(items, { query, event: activeEvent, person: activePerson, period }),
    [items, query, activeEvent, activePerson, period],
  );
  const hasApproval = items.some(item => item.event === 'Svar godkänt');

  const clearFilters = () => { setQuery(''); setEventFilter(''); setPersonFilter(''); setPeriod('all'); };

  return <section className="card">
    <div className="row between wrap">
      <h3>Händelser</h3>
      {items.length > 0 && <span className="xs muted">{isFiltered ? `${filtered.length} av ${items.length} st` : `${items.length} st`}</span>}
    </div>
    {!items.length ? <p className="small muted mt12">Inga händelser ännu.</p> : <>
      <div className="settings-filter-bar mt12">
        <label className="field">Sök händelser<input className="input" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Händelse, person eller datum" /></label>
        <div className="audit-filter-row">
          <label className="field">Händelsetyp<select className="input" value={activeEvent} onChange={e => setEventFilter(e.target.value)}>
            <option value="">Alla händelser</option>
            {events.map(ev => <option key={ev} value={ev}>{ev}</option>)}
          </select></label>
          {people.length > 0 && <label className="field">Person<select className="input" value={activePerson} onChange={e => setPersonFilter(e.target.value)}>
            <option value="">Alla personer</option>
            {people.map(person => <option key={person} value={person}>{person}</option>)}
          </select></label>}
          <label className="field">Tidsperiod<select className="input" value={period} onChange={e => setPeriod(e.target.value as AuditPeriod)}>
            {AUDIT_PERIODS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select></label>
        </div>
        {isFiltered && <div className="row between wrap">
          <span className="xs muted">Visar {filtered.length} av {items.length} händelser</span>
          <button type="button" className="btn btn-ghost btn-xs" onClick={clearFilters}>Rensa filter</button>
        </div>}
      </div>
      {!filtered.length
        ? <p className="small muted mt12" role="status">Inga händelser matchar filtret.</p>
        : <div className="mt12 overflow-x-auto"><table className="audit-table"><thead><tr><th>Tid</th><th>Händelse</th>{hasApproval && <th>Godkänd av</th>}</tr></thead><tbody>{filtered.map(item => <tr key={item.id}><td>{new Date(item.created_at).toLocaleString('sv-SE')}</td><td>{auditEvent(item)}</td>{hasApproval && <td>{item.event === 'Svar godkänt' ? item.approved_name || '—' : '—'}</td>}</tr>)}</tbody></table></div>}
    </>}
  </section>;
}
