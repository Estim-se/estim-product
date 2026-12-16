// Admin Support Mode in the customer's own workspace: the few places where a customer page cannot be used as it is,
// because the page talks to the server under the signed-in person's own company (the document library, the channel
// cards). There the support gateway's own audited panels are shown inside the customer's page instead. Loaded only in
// support mode (React.lazy from the pages), so a company's own people load nothing of this.
import { useState } from 'react';
import { useWorkspace } from '../workspace-context';
import { useEstim } from '../store-provider';
import { TopHeader } from '../top-header';
import { Card } from '../v2/layout';
import { Loading } from '../v2/scope';
import { DocumentsEditor, SupportAdminNotice, SupportChanges } from './support-admin';
import { CompanyDiagnosticsPanel, ThreadDiagnosticsPanel } from './support-diagnostics';
import { IntegrationsView } from './support-integrations';
import { useSupportAdmin } from './use-support-admin';
import { useSupportIntegrations } from './use-support-integrations';

/** Inställningar → Dokument: add a document and change its name, type and description, through the gateway. */
export function SupportDocuments() {
  const workspace = useWorkspace();
  const support = workspace.support;
  const admin = useSupportAdmin(support?.companyId ?? '', Boolean(support?.changes), support?.refused ?? (() => {}));
  if (!support) return null;
  if (!support.changes) {
    const library = workspace.data && 'documentLibrary' in workspace.data ? workspace.data.documentLibrary : [];
    return <Card><h3>Dokument</h3><p className="small muted mt8">Supportläget är i läsläge för det här företaget.</p>
      {library.length ? <ul className="small mt12" aria-label="Dokument">{library.map(d => <li key={d.id}>{d.name}</li>)}</ul> : <p className="small muted mt12">Inga dokument.</p>}</Card>;
  }
  if (!admin) return <Loading label="Läser dokument…" />;
  return <Card><SupportAdminNotice admin={admin} /><DocumentsEditor companyId={support.companyId} admin={admin} /></Card>;
}

/** Kanaler: the customer's channels as the gateway reads them, and the steps support may take (audited). */
export function SupportChannels() {
  const support = useWorkspace().support;
  const integrations = useSupportIntegrations(support?.companyId ?? '', Boolean(support?.channels), support?.refused ?? (() => {}));
  if (!support) return null;
  return <>
    <TopHeader title={`Kanaler · ${support.companyName}`} subtitle="Kundens kanaler i supportläget. Brevlådan ansluts av kundens ägare; stegen här loggas och skickar inget till kunder." />
    {!support.channels ? <Card><p className="small">Kanalhjälpen är inte påslagen för det här företaget.</p></Card>
      : integrations.data ? <IntegrationsView data={integrations.data} companyId={support.companyId} onRefused={support.refused} />
        : integrations.failed ? <Card><p className="small" role="alert">Kanalerna kunde inte läsas.</p></Card> : <Loading label="Läser kanaler…" shape="page" />}
  </>;
}

/** The support tools page (/supportverktyg): diagnostics for the company and one conversation, and the change log. */
export function SupportTools() {
  const support = useWorkspace().support;
  const threads = useEstim().state?.threads ?? [];
  const [threadId, setThreadId] = useState('');
  const admin = useSupportAdmin(support?.companyId ?? '', Boolean(support?.changes), support?.refused ?? (() => {}));
  if (!support) return null;
  const chosen = threads.some(t => t.id === threadId) ? threadId : '';
  return <>
    <TopHeader title={`Diagnostik · ${support.companyName}`} subtitle="Varför något ser ut som det gör hos kunden. Läser bara; inget ändras eller skickas." />
    <div className="col settings-column">
      <CompanyDiagnosticsPanel companyId={support.companyId} />
      <Card>
        <label className="field">Konversation
          <select className="input" value={chosen} onChange={e => setThreadId(e.target.value)}>
            <option value="">Välj en konversation</option>
            {threads.map(t => <option key={t.id} value={t.id}>{t.name}{t.job ? ` · ${t.job}` : ''}</option>)}
          </select>
        </label>
        {chosen && <div className="mt12"><ThreadDiagnosticsPanel companyId={support.companyId} threadId={chosen} /></div>}
      </Card>
      {admin && <SupportChanges admin={admin} />}
    </div>
  </>;
}
