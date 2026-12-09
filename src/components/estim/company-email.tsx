type CompanyEmailConnection = { email: string; provider: string; status: string };

const statuses: Record<string, string> = { active: 'Ansluten', expired: 'Har gått ut', revoked: 'Frånkopplad' };
const providers: Record<string, string> = { google: 'Google', microsoft: 'Microsoft 365', imap: 'Annan e-postleverantör' };

/** Read-only mailbox information for the selected company, not the admin's own mailbox. */
export function CompanyEmail({ connections }: { connections: CompanyEmailConnection[] | null }) {
  return <section className="mt12" aria-label="E-post">
    <h3>E-post</h3>
    {connections === null ? <p className="small mt8" role="alert">Kunde inte läsa e-poststatus.</p>
      : connections.length ? <ul className="col gap-3 mt8 list-none p-0">{connections.map(connection => <li key={connection.email} className="row wrap gap-3">
        <span className="min-w-0 break-all">{connection.email}</span>
        <span className="chip chip-line">{providers[connection.provider] ?? connection.provider}</span>
        <span className={`chip ${connection.status === 'active' ? 'chip-sage' : connection.status === 'expired' ? 'chip-pink' : 'chip-line'}`}>{statuses[connection.status] ?? 'Okänd status'}</span>
      </li>)}</ul> : <p className="small muted mt8">Ingen e-post ansluten.</p>}
  </section>;
}