import { lazy, Suspense, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { OnboardingPrices } from './onboarding-price-files';
import { JobBankSettings } from './job-bank-settings';
import { DOCS, settings } from '@/data/prototype-pages';
import { Icon } from './icon';
import { SettingToggle } from './setting-toggle';
import { TopHeader } from './top-header';
import { useEstimActions } from './store-provider';
import { useWorkspace } from './workspace-provider';
import { CompanyForm } from './company-form';
import { SECTIONS, type SettingsSection } from './settings-sections';
import { AuditHistory } from './audit-history';
import { TeamSettings } from './management-page';
import { DocumentLibrary } from './document-library';
import demo from '@/data/demo.json';
import { useNewUi } from '@/lib/new-ui';

// Admin Support Mode: the document library talks to the database as the signed-in person's own company, so a support
// visit shows the support gateway's audited editor in its place. Loaded only then.
const SupportDocuments = lazy(() => import('./support/support-pages').then(m => ({ default: m.SupportDocuments })));

/** The company name is its own element so narrow screens can leave it out (styles.css, .title-detail). */
function pageTitle(company: string) {
  return <>Inställningar<span className="title-detail"> för {company}</span></>;
}

/** The section index on the left (a row of chips on narrow screens) and the open section's heading. */
function SectionLayout({ visible, section, onSelect, children }: { visible: SettingsSection[]; section: SettingsSection; onSelect: (key: SettingsSection) => void; children: ReactNode }) {
  const list = SECTIONS.filter(s => visible.includes(s.key));
  const current = list.find(s => s.key === section) ?? list[0];
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = list[(list.findIndex(s => s.key === section) + step + list.length) % list.length];
    if (!next) return;
    onSelect(next.key);
    document.getElementById(`settings-tab-${next.key}`)?.focus();
  }
  return <div className="org">
    <div className="org-index" role="tablist" aria-label="Företagets inställningar" aria-orientation="vertical" onKeyDown={onKeyDown}>
      {list.map(s => <Button key={s.key} type="button" variant="prototype" role="tab" id={`settings-tab-${s.key}`} aria-controls={`settings-panel-${s.key}`} aria-selected={s.key === section} tabIndex={s.key === section ? 0 : -1} className="org-tab" onClick={() => onSelect(s.key)}><Icon name={s.icon} /><b>{s.label}</b><small>{s.about}</small></Button>)}
    </div>
    <div className="org-content">
      {current && <div className="org-head"><h2>{current.label}</h2><p>{current.about}.</p></div>}
      {children}
    </div>
  </div>;
}

export function SettingsPage() {
  const actions = useEstimActions();
  const workspace = useWorkspace();
  const navigate = useNavigate();
  const { del } = useSearch({ from: '/installningar' });
  const [saveTarget, setSaveTarget] = useState<HTMLDivElement | null>(null);
  const real = workspace.mode === 'real';
  const newUi = useNewUi();
  const owner = real && workspace.data?.role === 'ägare' && Boolean(workspace.data.company);
  const visible: SettingsSection[] = real ? ['Företag', ...(owner ? ['Team' as const] : []), 'Priser', 'Dokument', 'AI', 'Händelser'] : ['Företag', 'Priser', 'Dokument', 'AI'];
  const asked = SECTIONS.find(s => s.slug === del)?.key;
  const section: SettingsSection = asked && visible.includes(asked) ? asked : 'Företag';
  // The open section lives in the address (?del=priser), so a reload or a link from elsewhere lands on it.
  const select = (key: SettingsSection) => void navigate({ to: '/installningar', search: { del: SECTIONS.find(s => s.key === key)?.slug ?? 'foretag' }, replace: true });

  if (real) {
    const company = workspace.data?.company;
    return <><TopHeader title={pageTitle(company?.name || 'Företaget')} />
      <SectionLayout visible={visible} section={section} onSelect={select}>
        <div className="col settings-column settings-content">
          {/* Keep editable fields mounted across sections so unsaved values survive switching. */}
          {!workspace.support && <div hidden={section !== 'Priser'}><OnboardingPrices /><JobBankSettings /></div>}
          <CompanyForm v2={newUi} activeSection={section} onSectionChange={select} saveTarget={saveTarget} key={`${company?.id}:${workspace.data?.moments.map(m => m.updated_at).join()}`} />
          <div hidden={section !== 'Dokument'} role="tabpanel" id="settings-panel-Dokument" aria-labelledby="settings-tab-Dokument">{workspace.support ? <Suspense fallback={null}><SupportDocuments /></Suspense> : <DocumentLibrary enabled={section === 'Dokument'} />}</div>
          {owner && company && <div hidden={section !== 'Team'} role="tabpanel" id="settings-panel-Team" aria-labelledby="settings-tab-Team"><TeamSettings companyId={company.id} enabled={section === 'Team'} /></div>}
          <div hidden={section !== 'Händelser'} role="tabpanel" id="settings-panel-Händelser" aria-labelledby="settings-tab-Händelser"><AuditHistory /></div>
          <div ref={setSaveTarget} className="settings-save-slot" />
        </div>
      </SectionLayout>
    </>;
  }

  return <><TopHeader title={pageTitle(demo.company.name)} />
    <SectionLayout visible={visible} section={section} onSelect={select}>
      <div className="col settings-column settings-content">
        <div hidden={section !== 'Företag'} role="tabpanel" id="settings-panel-Företag" aria-labelledby="settings-tab-Företag" className="col settings-column">
          <div className="card"><h3>Ton och avsändare</h3><div className="kv"><div><span>Tilltal</span><span>Du, kort och personligt</span></div><div><span>Signatur</span><span>Volt Vision</span></div><div><span>Svarar från</span><span>info@voltvision.se, 08-123 45 67</span></div></div><div className="flag ok"><Icon name="spark" /><span>AI:n har lärt sig er ton från 120 tidigare mejl och SMS.</span></div></div>
          <div className="card"><h3>När kunden säger ja</h3><div className="kv"><div><span>Brief till</span><span>Ansvarig elektriker (SMS)</span></div><div><span>PDF till</span><span>order@voltvision.se</span></div></div><div className="xs muted mt8">Mejla till ert affärssystem, er bokföring eller bara er egen inkorg.</div></div>
        </div>
        <div hidden={section !== 'Priser'} role="tabpanel" id="settings-panel-Priser" aria-labelledby="settings-tab-Priser" className="card"><h3>Priser AI:n räknar med</h3><div className="kv"><div><span>Timpris</span><span>650 kr exkl. moms</span></div><div><span>Framkörning</span><span>450 kr</span></div><div><span>Underlag</span><span>38 gamla offerter och fakturor</span></div></div><Button variant="prototype" className="btn btn-ghost btn-sm mt12" onClick={() => actions.toast('Ladda upp fler offerter (simulerat)')}><Icon name="plus" />Ladda upp fler offerter</Button></div>
        <div hidden={section !== 'AI'} role="tabpanel" id="settings-panel-AI" aria-labelledby="settings-tab-AI" className="card"><h3>Det här får AI:n göra själv</h3><div className="sub">Allt annat blir ett utkast som du godkänner.</div><div className="mt8">{settings.map((s, i) => <SettingToggle key={s.label} index={i} />)}</div></div>
        <div hidden={section !== 'Dokument'} role="tabpanel" id="settings-panel-Dokument" aria-labelledby="settings-tab-Dokument" className="card"><h3>Dokument AI:n får bifoga</h3><div className="sub">Föreningar och kunder frågar ofta efter samma papper.</div><div className="col mt12 settings-docs">{DOCS.map(d => <div key={d} className="row between settings-doc"><span className="row small"><Icon name="doc" />{d}</span><span className="xs muted">Uppdaterad okt</span></div>)}</div><Button variant="prototype" className="btn btn-ghost btn-sm mt12" onClick={() => actions.toast('Ladda upp dokument (simulerat)')}><Icon name="plus" />Lägg till dokument</Button></div>
      </div>
    </SectionLayout>
  </>;
}
