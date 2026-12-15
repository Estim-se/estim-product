import { Suspense, lazy, useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { Link, useBlocker, useNavigate, useSearch } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { loadManagement, manageAccess, previewMemberRemoval } from '@/lib/access.functions';
import { removalConfirmText, type RemovalPreview } from '@/lib/member-removal';
import { invitationStatus, parseManagement, savedChangeMessage, type ManagementInput } from '@/lib/access-rules';
import { useWorkspace } from './workspace-provider';
import { Icon } from './icon';
import { Logo } from './logo';
import { RetentionSettingsCard } from './retention-settings';
import { CompanyWhatsApp, WhatsAppRequestsPanel, useWhatsAppAdmin } from './whatsapp-admin';
import { CompanyEmail } from './company-email';
import { adminListOnboardings, getOnboardingFlag } from '@/lib/onboarding.functions';
import { loadAdminDashboard } from '@/lib/admin-dashboard.functions';
import { buildAdminDashboard, EMPTY_DASHBOARD_HEALTH } from '@/lib/admin-dashboard';
import { useNewUi } from '@/lib/new-ui';
import { OnboardingAdminWizard } from './onboarding-admin-wizard';
import { AdminDashboard } from './admin-dashboard';
import { Loading } from './v2/scope';
import { useInviteeNames } from './use-invitee-names';
import { INVITEE_NAME_HINT } from '@/lib/invitee-name';
import { testCompaniesVisible } from '@/lib/feature-flag';
import { convertConfirmText } from '@/lib/test-company-rules';
import { TestCompanyChip } from './test-company-chip';
import { useSupportEntry } from './support/use-support-entry';

// TEST_COMPANY (off by default): the form and the page "Tester" load only when shown, so with the switch off this page
// imports exactly what it did before.
const CreateTestCompany = lazy(() => import('./test-company').then(m => ({ default: m.CreateTestCompany })));
const FeatureTestsPage = lazy(() => import('./test-company').then(m => ({ default: m.FeatureTestsPage })));

type ManagedCompany = Awaited<ReturnType<typeof loadManagement>>[number];
type Member = ManagedCompany['members'][number];
type Act = (input: ManagementInput) => Promise<boolean>;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const initials = (text: string) => text.split(/[\s@.]+/).filter(Boolean).map(part => part[0]).slice(0, 2).join('').toUpperCase();
const day = (iso: string) => new Date(iso).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short', year: 'numeric' });

// One query and one write path for both the platform view (all companies) and an owner's own team.
function useManagement(companyId: string | undefined, enabled: boolean) {
  const workspace = useWorkspace();
  const read = useServerFn(loadManagement), write = useServerFn(manageAccess), previewRemoval = useServerFn(previewMemberRemoval);
  const query = useQuery({ queryKey: ['management', companyId ?? 'platform'], queryFn: () => read({ data: companyId ? { companyId } : {} }), enabled: enabled && workspace.signedIn && workspace.mode === 'real', staleTime: 60_000, retry: false });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; kind: ManagementInput['kind'] | null; failed?: true } | null>(null);
  const setMessage = useCallback((text: string, kind: ManagementInput['kind'] | null = null) => {
    setNotice(text ? { text, kind } : null);
  }, []);
  async function act(input: ManagementInput) {
    setBusy(true); setNotice(null);
    let ok = false;
    try {
      const parsed = parseManagement(input);
      const result = await write({ data: parsed });
      const extra = result && typeof result === 'object' && 'notice' in result && typeof result.notice === 'string' ? result.notice : '';
      setNotice({ text: savedChangeMessage(parsed, extra), kind: parsed.kind });
      ok = true;
    }
    catch (error) { setNotice({ text: error instanceof Error ? error.message : 'Ändringen kunde inte sparas.', kind: input.kind, failed: true }); }
    finally { await query.refetch(); setBusy(false); }
    return ok;
  }
  // The confirmation says what else the removal does (mailbox, Samtal numbers) when MEMBER_REMOVAL_V2 is on.
  async function remove(companyId: string, member: Member) {
    const name = member.name || member.email;
    let preview: RemovalPreview;
    setBusy(true);
    try { preview = await previewRemoval({ data: { companyId, userId: member.user_id } }); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Kunde inte läsa vad borttagningen påverkar.', 'member'); setBusy(false); return; }
    setBusy(false);
    if (window.confirm(removalConfirmText(name, preview))) await act({ kind: 'member', companyId, userId: member.user_id, role: null });
  }
  const message = notice?.text ?? '';
  const inviteMessage = notice?.kind === 'invite' ? notice.text : '';
  const bannerMessage = notice && notice.kind !== 'invite' ? notice.text : '';
  // Why a permanent deletion was refused; shown as a pop-up notice so it is not missed when the dialog closes.
  const deleteError = notice?.failed && notice.kind === 'delete-company' ? notice.text : '';
  // A refused or failed change is shown as a warning, not as an ordinary confirmation line.
  const failed = Boolean(notice?.failed);
  return { workspace, query, busy, message, bannerMessage, inviteMessage, deleteError, failed, setMessage, act, remove };
}

function MembersPanel({ company, busy, inviteMessage, act, remove }: { company: ManagedCompany; busy: boolean; inviteMessage: string; act: Act; remove: (companyId: string, member: Member) => Promise<void> }) {
  return <>
    {!company.members.length && <p className="muted small">Inga medlemmar ännu.</p>}
    {company.members.length > 0 && <ul className="team-list">{company.members.map(member => <li className="team-row" key={member.user_id}>
      <span className="team-avatar" aria-hidden="true">{initials(member.name || member.email)}</span>
      <div className="team-who"><b>{member.name || member.email}</b>{member.name && <span className="muted small">{member.email}</span>}</div>
      <label className="field team-role"><span className="sr-only">Roll för {member.email}</span><select className="input sm" value={member.role} disabled={busy} onChange={e => void act({ kind: 'member', companyId: company.id, userId: member.user_id, role: e.target.value as 'ägare' | 'användare' })}><option value="ägare">Ägare</option><option value="användare">Användare</option></select></label>
      <Button variant="prototype" className="xbtn" title={`Ta bort ${member.email}`} aria-label={`Ta bort ${member.email}`} disabled={busy} onClick={() => void remove(company.id, member)}><Icon name="trash" /></Button>
    </li>)}</ul>}
    <InviteForm companyId={company.id} busy={busy || !company.active} message={inviteMessage} onInvite={act} />
  </>;
}

function InvitationsPanel({ company, busy, act }: { company: ManagedCompany; busy: boolean; act: Act }) {
  if (!company.invitations.length) return <p className="muted small">Inga inbjudningar.</p>;
  return <ul className="team-list">{company.invitations.map(invitation => {
    const status = invitationStatus(invitation);
    return <li className="team-row" key={invitation.id}>
      <span className="team-avatar is-pending" aria-hidden="true"><Icon name="mail" /></span>
      <div className="team-who"><b>{invitation.email}</b><span className="small muted">{invitation.role === 'ägare' ? 'Ägare' : 'Användare'}, gäller till {day(invitation.expires_at)}</span></div>
      <span className={`chip ${status === 'Skickad' ? 'chip-sage' : 'chip-line'}`}>{status}</span>
      {!invitation.accepted_at && !invitation.revoked_at && <div className="team-actions"><Button variant="prototype" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void act({ kind: 'resend', companyId: company.id, id: invitation.id })}>Skicka igen</Button><Button variant="prototype" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void act({ kind: 'revoke', companyId: company.id, id: invitation.id })}>Återkalla</Button></div>}
    </li>;
  })}</ul>;
}

// Owners and platform admins may both invite owners; the last-owner rule stays in the database.
function InviteForm({ companyId, busy, message, onInvite }: { companyId: string; busy: boolean; message: string; onInvite: Act }) {
  const withName = useInviteeNames();
  const hintId = useId();
  const [email, setEmail] = useState(''), [role, setRole] = useState<'ägare' | 'användare'>('användare'), [name, setName] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    // The name (flag INVITEE_NAMES) is filled in for the person when they create the account; blank means none.
    if (await onInvite({ kind: 'invite', companyId, email, role, ...(withName && name.trim() ? { name } : {}) })) { setEmail(''); setName(''); }
  }
  return <>
    <form className="team-invite" onSubmit={e => void submit(e)}><label className="field">Bjud in med e-post<input className="input" type="email" required maxLength={254} value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" placeholder="namn@foretag.se" /></label><label className="field">Roll<select className="input" value={role} onChange={e => setRole(e.target.value as 'ägare' | 'användare')}><option value="användare">Användare</option><option value="ägare">Ägare</option></select></label>{withName && <label className="field team-invite-name">Namn (valfritt)<input className="input" maxLength={100} value={name} onChange={e => setName(e.target.value)} autoComplete="off" placeholder="För- och efternamn" aria-describedby={hintId} /></label>}<Button variant="prototype" className="btn btn-primary" type="submit" disabled={busy}>Bjud in</Button>{withName && <p id={hintId} className="small muted team-invite-hint">{INVITEE_NAME_HINT}</p>}</form>
    {message && <p role="status" className="team-message mt12">{message}</p>}
  </>;
}

/** The owner's own team, shown as the Team section of the company page. Loads only once the section is opened. */
export function TeamSettings({ companyId, enabled }: { companyId: string; enabled: boolean }) {
  const { query, busy, bannerMessage, inviteMessage, act, remove } = useManagement(companyId, enabled);
  if (!enabled && !query.data) return null;
  if (query.isPending) return <Loading label="Läser teamet…" className="small muted" />;
  if (query.error) return <p className="flag" role="alert">{import.meta.env.DEV ? 'Teamet kunde inte läsas. Lokalt behöver servern SUPABASE_SERVICE_ROLE_KEY i .env.local för teamet.' : 'Teamet kunde inte läsas. Ladda om sidan och försök igen.'}</p>;
  const company = query.data?.[0];
  if (!company) return null;
  const open = company.invitations.filter(i => invitationStatus(i) === 'Skickad').length;
  return <div className="col settings-column">
    {bannerMessage && <p role="status" className="team-message">{bannerMessage}</p>}
    <section className="card"><h3>Medlemmar</h3><p className="sub">{count(company.members.length, 'person', 'personer')} har tillgång till {company.name} i estim.</p><div className="mt12"><MembersPanel company={company} busy={busy} inviteMessage={inviteMessage} act={act} remove={remove} /></div></section>
    <section className="card"><h3>Inbjudningar</h3><p className="sub">{open ? `${count(open, 'inbjudan väntar', 'inbjudningar väntar')} på svar.` : 'Inga inbjudningar väntar på svar.'}</p><div className="mt12"><InvitationsPanel company={company} busy={busy} act={act} /></div></section>
  </div>;
}

type Filter = 'alla' | 'aktiva' | 'avaktiverade';

/** Onboarding wizard availability (ONBOARDING_V2 on the server and the new look); off on any failure. */
function useOnboardingAdmin(enabled: boolean) {
  const newUi = useNewUi();
  const flag = useServerFn(getOnboardingFlag), list = useServerFn(adminListOnboardings);
  const on = useQuery({ queryKey: ['onboarding-flag'], queryFn: () => flag(), enabled: enabled && newUi, staleTime: 300_000, retry: false });
  const active = newUi && on.data?.enabled === true;
  const rows = useQuery({ queryKey: ['onboarding-admin-list'], queryFn: () => list(), enabled: enabled && active, staleTime: 30_000, retry: false });
  const listRows = rows.data ?? [];
  return { active, rows: listRows, open: new Set(listRows.filter(r => r.status !== 'applied').map(r => r.companyId)) };
}

/** Platform-admin Dashboard health signals (expired mailboxes, failed WhatsApp, onboarding follow-ups, retention). */
function useAdminDashboardHealth(enabled: boolean) {
  const workspace = useWorkspace();
  const read = useServerFn(loadAdminDashboard);
  return useQuery({
    queryKey: ['admin-dashboard-health'],
    queryFn: async () => {
      try { return await read(); }
      catch { return EMPTY_DASHBOARD_HEALTH; }
    },
    enabled: enabled && workspace.signedIn && workspace.mode === 'real',
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

/** Mounted only with the flags on, so the old page keeps its exact behaviour. */
function WizardScreen({ companyId }: { companyId?: string | undefined }) {
  const navigate = useNavigate();
  const dirty = useRef(false), closing = useRef(false);
  // In-app navigation away is held while the step has unsaved changes; the wizard asks what to do.
  const blocker = useBlocker({ shouldBlockFn: () => dirty.current && !closing.current, enableBeforeUnload: false, withResolver: true });
  const held = blocker.status === 'blocked' ? { proceed: blocker.proceed, reset: blocker.reset } : null;
  return <OnboardingAdminWizard companyId={companyId} held={held} onDirtyChange={v => { dirty.current = v; }}
    onClose={() => { closing.current = true; void navigate({ to: '/admin', search: companyId ? { foretag: companyId } : {} }); }} />;
}

/** Platform administration: a list of companies on the left, the chosen company (or a form) on the right. */
export function ManagementPage() {
  const { workspace, query, busy, message, bannerMessage, inviteMessage, deleteError, failed, setMessage, act, remove } = useManagement(undefined, true);
  const search = useSearch({ from: '/admin' });
  const [filter, setFilter] = useState<Filter>('alla'), [term, setTerm] = useState('');
  // A saved-change notice belongs to the view it was made in.
  useEffect(() => { setMessage(''); }, [search.foretag, search.visa, setMessage]);
  const waCompanyIds = (query.data ?? []).map(c => c.id).sort();
  const wa = useWhatsAppAdmin(waCompanyIds, query.isSuccess);
  const onboarding = useOnboardingAdmin(query.isSuccess);
  const health = useAdminDashboardHealth(query.isSuccess && !(onboarding.active && search.visa === 'nytt'));
  // TEST_COMPANY (off by default): the workspace says whether the switch is on; with it off none of this is shown.
  const tests = testCompaniesVisible(workspace);
  if (!workspace.signedIn) return <main className="onboarding-page"><h1>Logga in</h1><Link to="/auth" className="link mt16">Till inloggningen</Link></main>;
  if (workspace.mode !== 'real') return <main className="onboarding-page"><h1>Administration</h1><Button variant="prototype" className="btn btn-primary mt16" onClick={() => workspace.setMode('real')}>Verkligt läge</Button></main>;
  if (query.isPending) return <Loading label="Läser uppgifter…" className="mt24" />;
  // Only the permission check's own refusal means no access; any other failure (a server read, missing server
  // configuration in local development) says the page could not be read, so it is not mistaken for a role problem.
  if (query.error) {
    const denied = query.error instanceof Error && query.error.message === 'Du saknar behörighet.';
    return <main className="onboarding-page"><h1>{denied ? 'Du saknar behörighet' : 'Administrationen kunde inte läsas'}</h1>{!denied && <p className="muted mt8">{import.meta.env.DEV ? 'Lokalt behöver servern SUPABASE_SERVICE_ROLE_KEY i .env.local för den här sidan.' : 'Ladda om sidan och försök igen.'}</p>}<div className="row wrap mt16"><Link to="/" className="link">Till inkorgen</Link>{!denied && <Button variant="prototype" className="btn btn-ghost btn-sm" onClick={() => void query.refetch()}>Försök igen</Button>}</div></main>;
  }

  if (onboarding.active && search.visa === 'nytt') return <WizardScreen key={search.foretag ?? 'new'} companyId={search.foretag} />;

  const companies = [...(query.data ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'sv'));
  const totals = { alla: companies.length, aktiva: companies.filter(c => c.active).length, avaktiverade: companies.filter(c => !c.active).length };
  const needle = term.trim().toLowerCase();
  const shown = companies.filter(c => (filter === 'alla' || (filter === 'aktiva') === c.active)
    && (!needle || c.name.toLowerCase().includes(needle) || c.members.some(m => m.email.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle))));
  const activeShown = shown.filter(c => c.active);
  const deactivatedShown = shown.filter(c => !c.active);
  const selected = search.visa ? undefined : companies.find(c => c.id === search.foretag);
  const hasDetail = Boolean(search.visa || selected);
  const dashboard = buildAdminDashboard({
    companies,
    waRequests: wa.data?.requests ?? [],
    onboardingRows: onboarding.rows,
    health: health.data,
  });
  const openOnboardings = new Set([...onboarding.open, ...dashboard.onboardings.map(o => o.companyId)]);
  // A platform admin without a company may create a test company; one with a company may mark only their own.
  const canCreateTest = tests && workspace.data?.platform === true && !workspace.data.role;
  const ownCompanyId = tests && workspace.data?.platform === true ? workspace.data.company?.id ?? null : null;
  async function setTestMark(company: ManagedCompany, test: boolean) {
    if (test && !window.confirm(convertConfirmText(company))) return;
    if (!test && !window.confirm(`Ta bort testmarkeringen för ${company.name}? Funktioner som bara testas slutar synas där direkt. Inget annat ändras.`)) return;
    try {
      const { setOwnTestCompany } = await import('@/lib/test-company.functions');
      await setOwnTestCompany({ data: { companyId: company.id, test } });
      setMessage(test ? `${company.name} är nu ett testföretag.` : `${company.name} är inte längre ett testföretag.`);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Testmarkeringen kunde inte ändras.'); }
    await Promise.all([query.refetch(), workspace.refresh()]);
  }

  function renderCompany(company: ManagedCompany) {
    const openCases = dashboard.openCasesByCompany.get(company.id) ?? 0;
    const hasOnboarding = openOnboardings.has(company.id);
    return <li key={company.id}><Link to="/admin" search={{ foretag: company.id }} className="admin-company-link" aria-current={selected?.id === company.id ? 'page' : undefined}>
      <span className={`admin-co-badge${company.active ? '' : ' is-off'}`} aria-hidden="true">{initials(company.name)}</span>
      <span className="admin-co-text"><b>{company.name}</b><small>{count(company.members.length, 'medlem', 'medlemmar')}, {count(company.requests, 'förfrågan', 'förfrågningar')}</small></span>
      {(openCases > 0 || hasOnboarding || !company.active || (tests && (company.testCompany || company.pilot))) && <span className="admin-co-badges">
        {tests && company.testCompany && <TestCompanyChip />}
        {tests && company.pilot && <span className="chip chip-lime" title="En eller flera funktioner är påslagna här som pilot (syns bara för plattformsadmin)">Pilot</span>}
        {openCases > 0 && <span className="chip admin-case-chip"><span className="dot amber" aria-hidden="true" />{count(openCases, 'ärende', 'ärenden')}</span>}
        {hasOnboarding && <span className="chip chip-sage">Onboarding</span>}
        {!company.active && <span className="chip chip-pink">Avaktiverat</span>}
      </span>}
    </Link></li>;
  }

  return <main className="admin">
    <header className="admin-top">
      <Link to="/" className="admin-logo" aria-label="Till inkorgen"><Logo /></Link>
      <span className="admin-top-title">Administration</span>
      <div className="admin-top-links"><Link to="/" className="link">Till inkorgen</Link><Button variant="prototype" className="btn btn-ghost btn-sm" onClick={() => void workspace.signOut()}>Logga ut</Button></div>
    </header>
    <div className={`admin-body${hasDetail ? ' has-detail' : ''}`}>
      <aside id="admin-dash-companies" className="admin-list" aria-label="Företag">
        <div className="admin-dash-nav">
          <Link to="/admin" search={{}} className="admin-dash-link" aria-current={!hasDetail ? 'page' : undefined}>
            <Icon name="home" />
            <span>Dashboard</span>
            {dashboard.openCasesTotal > 0 && <span className="admin-dash-count" aria-label={count(dashboard.openCasesTotal, 'inkommet ärende', 'inkomna ärenden')}>{dashboard.openCasesTotal}</span>}
          </Link>
        </div>
        {/* The search box on its own row, the buttons below it (Nytt testföretag first, only while TEST_COMPANY is on). */}
        <div className="admin-list-tools">
          <label className="admin-search"><Icon name="search" /><span className="sr-only">Sök företag eller person</span><input className="input" type="search" placeholder="Sök företag eller person" value={term} onChange={e => setTerm(e.target.value)} /></label>
        </div>
        <div className="admin-list-tools admin-list-tools-more">
          {canCreateTest && <Button asChild variant="prototype" className="btn btn-ghost btn-sm"><Link to="/admin" search={{ visa: 'testforetag' }}><Icon name="plus" />Nytt testföretag</Link></Button>}
          <Button asChild variant="prototype" className="btn btn-primary btn-sm"><Link to="/admin" search={{ visa: 'nytt' }}><Icon name="plus" />Nytt företag</Link></Button>
        </div>
        <div className="admin-filter" role="group" aria-label="Visa företag">{([['alla', 'Alla'], ['aktiva', 'Aktiva'], ['avaktiverade', 'Avaktiverade']] as const).map(([key, label]) => <Button key={key} type="button" variant="prototype" className={`fchip${filter === key ? ' on' : ''}`} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}<span className="admin-filter-n">{totals[key]}</span></Button>)}</div>
        <div className="admin-companies">
          {!shown.length && <p className="admin-none small muted">{companies.length ? 'Inga företag matchar sökningen.' : 'Inga företag ännu. Skapa det första med Nytt företag.'}</p>}
          {activeShown.length > 0 && <ul className="admin-company-list" aria-label="Aktiva företag">{activeShown.map(renderCompany)}</ul>}
          {deactivatedShown.length > 0 && <section className={`admin-company-group${activeShown.length > 0 ? ' has-divider' : ''}`} aria-labelledby="admin-deactivated-heading">
            <h2 id="admin-deactivated-heading" className="admin-companies-heading">
              <span>Avaktiverade företag</span>
              <span className="admin-companies-heading-n">{deactivatedShown.length}</span>
            </h2>
            <ul className="admin-company-list">{deactivatedShown.map(renderCompany)}</ul>
          </section>}
        </div>
        {tests && <Link to="/admin" search={{ visa: 'tester' }} className="admin-foot-link" aria-current={search.visa === 'tester' ? 'page' : undefined}><Icon name="check" />Tester</Link>}
        <Link to="/admin" search={{ visa: 'radering' }} className="admin-foot-link" aria-current={search.visa === 'radering' ? 'page' : undefined}><Icon name="tid" />Radering av konton och företag</Link>
      </aside>
      <section className="admin-detail" aria-live="polite">
        {hasDetail && <Link to="/admin" search={{}} className="admin-back"><Icon name="back" />Dashboard</Link>}
        {search.visa === 'nytt' ? <CreateCompany busy={busy} message={message} act={act} />
          : search.visa === 'testforetag' || search.visa === 'tester' ? (!tests ? <div className="admin-empty"><h2>{search.visa === 'tester' ? 'Tester' : 'Nytt testföretag'}</h2><p>Testföretag är inte påslaget i den här miljön.</p></div>
            : <Suspense fallback={<Loading label="Läser…" className="mt24" />}>{search.visa === 'tester' ? <FeatureTestsPage /> : canCreateTest ? <CreateTestCompany /> : <div className="admin-empty"><h2>Nytt testföretag</h2><p>Ditt konto tillhör redan ett företag. Gör om ditt eget företag till testföretag under Åtgärder i stället.</p></div>}</Suspense>)
          : search.visa === 'radering' ? <RetentionSettingsCard fallback={<div className="admin-empty"><h2>Radering av konton och företag</h2><p>Inställningarna för radering är inte påslagna i den här miljön, eller kunde inte läsas.</p></div>} />
          : selected ? <>{onboarding.active && onboarding.open.has(selected.id) && <Button asChild variant="prototype" className="btn btn-primary btn-sm mt12"><Link to="/admin" search={{ visa: 'nytt', foretag: selected.id }}>Fortsätt onboarding</Link></Button>}<CompanyDetail key={selected.id} company={selected} busy={busy} message={bannerMessage} failed={failed} deleteError={deleteError} inviteMessage={inviteMessage} act={act} remove={remove} wa={wa} testLabel={tests && selected.testCompany === true} onTestMark={ownCompanyId === selected.id ? test => void setTestMark(selected, test) : undefined} /></>
          : <AdminDashboard totals={totals} wa={wa} dashboard={dashboard} onboardingActive={onboarding.active} busy={busy} message={bannerMessage} act={act} />}
      </section>
    </div>
  </main>;
}

function CreateCompany({ busy, message, act }: { busy: boolean; message: string; act: Act }) {
  const [name, setName] = useState(''), [email, setEmail] = useState('');
  async function create(event: FormEvent) { event.preventDefault(); if (await act({ kind: 'company', name, email })) { setName(''); setEmail(''); } }
  return <form className="admin-create" onSubmit={e => void create(e)}>
    <h1>Nytt företag</h1>
    <p className="muted">Företaget skapas direkt och ägaren får en inbjudan till sin e-post.</p>
    <label className="field">Företagsnamn<input className="input" required maxLength={200} value={name} onChange={e => setName(e.target.value)} /></label>
    <label className="field">Ägarens e-post<input className="input" type="email" required maxLength={254} value={email} onChange={e => setEmail(e.target.value)} /></label>
    <div className="row wrap"><Button variant="prototype" className="btn btn-primary" disabled={busy} type="submit"><Icon name="plus" />Skapa och bjud in</Button>{message && <span role="status">{message}</span>}</div>
  </form>;
}

type Tab = 'arenden' | 'medlemmar' | 'inbjudningar' | 'kopplingar' | 'handelser';
const DELETE_NOTICE_MS = 12_000;

function CompanyDetail({ company, busy, message, failed, deleteError, inviteMessage, act, remove, wa, testLabel = false, onTestMark }: { company: ManagedCompany; busy: boolean; message: string; failed: boolean; deleteError: string; inviteMessage: string; act: Act; remove: (companyId: string, member: Member) => Promise<void>; wa: ReturnType<typeof useWhatsAppAdmin>; testLabel?: boolean; onTestMark?: ((test: boolean) => void) | undefined }) {
  const [tab, setTab] = useState<Tab>('arenden');
  const [deleteOpen, setDeleteOpen] = useState(false), [confirmName, setConfirmName] = useState('');
  // The refusal pops up for a while; the same text stays in the message line below, so nothing is lost when it goes.
  const [noticeHidden, setNoticeHidden] = useState(false);
  useEffect(() => {
    setNoticeHidden(false);
    if (!deleteError) return;
    const timer = setTimeout(() => setNoticeHidden(true), DELETE_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [deleteError]);
  const open = company.invitations.filter(i => invitationStatus(i) === 'Skickad').length;
  const mailboxConnected = 'mailboxConnected' in company && company.mailboxConnected;
  const confirmMatches = confirmName.trim() === company.name.trim();
  // SUPPORT_MODE: "Öppna kundvy" only where the server says the flag is on (none while it is off).
  const support = useSupportEntry(company.id, company.active);
  function toggleActive() {
    if (company.active && !window.confirm(`Avaktivera ${company.name}? Ingen i företaget kommer åt estim förrän det aktiveras igen.`)) return;
    void act({ kind: 'active', companyId: company.id, active: !company.active });
  }
  function disconnect() {
    if (window.confirm(`Koppla från e-posten för ${company.name}? Inga nya mejl tas emot förrän någon ansluter igen.`)) void act({ kind: 'disconnect-email', companyId: company.id });
  }
  async function confirmDelete(event: FormEvent) {
    event.preventDefault();
    if (!confirmMatches || busy) return;
    const ok = await act({ kind: 'delete-company', companyId: company.id, confirmName: confirmName.trim() });
    if (ok) { setDeleteOpen(false); setConfirmName(''); }
    else setDeleteOpen(false);
  }
  const caseCount = wa.data?.requests.filter(r => r.companyId === company.id).length ?? 0;
  const tabs: [Tab, string, number | null][] = [['arenden', 'Inkomna ärenden', caseCount], ['medlemmar', 'Medlemmar', company.members.length], ['inbjudningar', 'Inbjudningar', open], ['kopplingar', 'Kanaler', null], ['handelser', 'Händelser', null]];
  return <article className="admin-company">
    <div className="admin-company-head">
      <div className="min-w-0">
        <h1>{company.name}</h1>
        <p className="admin-meta"><span className={`chip ${company.active ? 'chip-sage' : 'chip-pink'}`}>{company.active ? 'Aktivt' : 'Avaktiverat'}</span><span>{count(company.requests, 'förfrågan', 'förfrågningar')}</span><span>Senast aktiv {day(company.activity)}</span>{testLabel && <TestCompanyChip />}</p>
      </div>
      <DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="prototype" className="btn btn-ghost btn-sm" disabled={busy}><Icon name="more" />Åtgärder</Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {support.available && <DropdownMenuItem asChild><Link to="/kundvy/$companyId" params={{ companyId: company.id }}>Öppna kundvy</Link></DropdownMenuItem>}
          <DropdownMenuItem onSelect={toggleActive}>{company.active ? 'Avaktivera företaget' : 'Aktivera företaget'}</DropdownMenuItem>
          {!company.active && mailboxConnected && <DropdownMenuItem onSelect={disconnect}>Koppla från e-post</DropdownMenuItem>}
          {onTestMark && <DropdownMenuItem onSelect={() => onTestMark(!testLabel)}>{testLabel ? 'Ta bort testmarkering' : 'Gör till testföretag'}</DropdownMenuItem>}
          {!company.active && <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => { setConfirmName(''); setDeleteOpen(true); }}>Radera företag permanent</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    <AlertDialog.Root open={deleteOpen} onOpenChange={openState => { if (!busy) { setDeleteOpen(openState); if (!openState) setConfirmName(''); } }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="ov confirm-overlay" />
        <AlertDialog.Content className="md confirm-modal">
          <form onSubmit={e => void confirmDelete(e)}>
            <div className="md-h"><AlertDialog.Title className="overlay-heading">Radera {company.name} permanent</AlertDialog.Title></div>
            <div className="md-b">
              <AlertDialog.Description className="small muted">
                {company.name} ({count(company.members.length, 'medlem', 'medlemmar')}, {count(company.requests, 'förfrågan', 'förfrågningar')}) raderas permanent tillsammans med meddelanden, offerter, kunder och filer. Eventuell ansluten e-post kopplas från automatiskt. Medlemmarnas konton raderas om de inte tillhör eller är inbjudna till ett annat företag.
              </AlertDialog.Description>
              <label className="field mt12">Skriv {company.name} för att bekräfta<input className="input" value={confirmName} onChange={e => setConfirmName(e.target.value)} autoComplete="off" placeholder={company.name} /></label>
            </div>
            <div className="md-f">
              <AlertDialog.Cancel asChild><Button type="button" variant="prototype" className="btn btn-ghost btn-sm" disabled={busy}>Avbryt</Button></AlertDialog.Cancel>
              <Button type="submit" variant="prototype" className="btn btn-primary btn-sm" disabled={busy || !confirmMatches}>{busy ? 'Raderar…' : 'Radera permanent'}</Button>
            </div>
          </form>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
    {'mailboxText' in company && company.mailboxText && <p className="price-warn small mt12" role="note">{company.mailboxText}</p>}
    {'deletionText' in company && company.deletionText && <p className="muted small mt8">{company.deletionText}</p>}
    {message && <p role="status" className={`team-message mt12${failed ? ' team-message-warn' : ''}`}>{failed && <Icon name="warn" />}<span>{message}</span></p>}
    {deleteError && !noticeHidden && <div className="toast" role="alert"><Icon name="warn" />{deleteError}</div>}
    <div className="admin-tabs" role="tablist" aria-label={`Om ${company.name}`}>{tabs.map(([key, label, n]) => <Button key={key} type="button" variant="prototype" role="tab" id={`admin-tab-${key}`} aria-controls={`admin-panel-${key}`} aria-selected={tab === key} className={`admin-tab${tab === key ? ' on' : ''}`} onClick={() => setTab(key)}>{label}{n !== null && <span className="admin-tab-n">{n}</span>}</Button>)}</div>
    <div role="tabpanel" id={`admin-panel-${tab}`} aria-labelledby={`admin-tab-${tab}`} className="admin-panel">
      {tab === 'arenden' && (wa.data ? <WhatsAppRequestsPanel admin={wa} companyId={company.id} /> : <p className="small muted">Inga inkomna ärenden just nu.</p>)}
      {tab === 'medlemmar' && <MembersPanel company={company} busy={busy} inviteMessage={inviteMessage} act={act} remove={remove} />}
      {tab === 'inbjudningar' && <InvitationsPanel company={company} busy={busy} act={act} />}
      {tab === 'kopplingar' && <><CompanyEmail connections={company.emailConnections ?? null} /><CompanyWhatsApp companyId={company.id} admin={wa} /></>}
      {tab === 'handelser' && (company.audit.length ? <ol className="admin-events">{company.audit.map(event => <li key={event.id}><time dateTime={event.created_at}>{new Date(event.created_at).toLocaleString('sv-SE', { dateStyle: 'medium', timeStyle: 'short' })}</time><span>{event.event}{event.actor_name ? <span className="muted"> av {event.actor_name}</span> : null}</span></li>)}</ol> : <p className="muted small">Inga händelser ännu.</p>)}
    </div>
  </article>;
}
