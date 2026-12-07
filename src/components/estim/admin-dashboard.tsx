// Platform administration Dashboard: KPI overview, Hem-style scrolling jump bar, incoming cases,
// ongoing onboardings, pending deletions, companies needing attention, and recent activity.
import { Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import type { ManagementInput } from '@/lib/access-rules';
import type { buildAdminDashboard } from '@/lib/admin-dashboard';
import { GDPR_WARNING } from '@/lib/retention-rules';
import { FAILURE_TEXT } from '@/lib/whatsapp-onboarding';
import { Icon } from './icon';
import { WhatsAppRequestCard, type useWhatsAppAdmin } from './whatsapp-admin';

type DashboardModel = ReturnType<typeof buildAdminDashboard>;
type Act = (input: ManagementInput) => Promise<boolean>;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const day = (iso: string) => new Date(iso).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short', year: 'numeric' });
const dateTime = (iso: string) => new Date(iso).toLocaleString('sv-SE', { dateStyle: 'medium', timeStyle: 'short' });
const providerLabel = (p: string) => (p === 'google' ? 'Google' : p === 'imap' ? 'Annan leverantör' : 'Microsoft 365');

export function AdminDashboard({
  totals,
  wa,
  dashboard,
  onboardingActive,
  busy,
  message,
  act,
}: {
  totals: { alla: number; aktiva: number; avaktiverade: number };
  wa: ReturnType<typeof useWhatsAppAdmin>;
  dashboard: DashboardModel;
  onboardingActive: boolean;
  busy: boolean;
  message: string;
  act: Act;
}) {
  const showCases = Boolean(wa.data) || dashboard.openCasesTotal > 0;
  const showOnboardings = dashboard.onboardings.length > 0;
  const showDeletions = dashboard.deletions.companies.length > 0 || dashboard.deletions.retention.enabled;
  const showAttention = dashboard.attention.total > 0;
  const showEvents = dashboard.recentEvents.length > 0;

  function disconnectMailbox(companyId: string, companyName: string) {
    if (window.confirm(`Koppla från e-posten för ${companyName}? Inga nya mejl tas emot förrän någon ansluter igen.`)) {
      void act({ kind: 'disconnect-email', companyId });
    }
  }

  return <div className="admin-dashboard">
    <header className="admin-dash-head">
      <h1>Dashboard</h1>
      <p className="small muted">{count(totals.aktiva, 'aktivt företag', 'aktiva företag')} av {totals.alla}.</p>
    </header>

    <nav className="admin-dash-jump" aria-label="Hoppa till">
      {showCases && <a href="#admin-dash-arenden-heading">Inkomna ärenden{dashboard.openCasesTotal > 0 && <b>{dashboard.openCasesTotal}</b>}</a>}
      {showOnboardings && <a href="#admin-dash-onboarding-heading">Onboardings <b>{dashboard.onboardings.length}</b></a>}
      {showDeletions && <a href="#admin-dash-radering-heading">Raderingar{dashboard.deletions.total > 0 && <b>{dashboard.deletions.total}</b>}</a>}
      {showAttention && <a href="#admin-dash-uppsikt-heading">Att se över <b>{dashboard.attention.total}</b></a>}
      {showEvents && <a href="#admin-dash-handelser-heading">Händelser <b>{dashboard.recentEvents.length}</b></a>}
      <a href="#admin-dash-companies" className="admin-jump-companies">Företag <b>{totals.alla}</b></a>
    </nav>

    <div className="admin-dash-kpis" aria-label="Översikt">
      <div className="admin-kpi">
        <span className="admin-kpi-label">Aktiva företag</span>
        <b className="admin-kpi-value">{totals.aktiva}</b>
        <span className="admin-kpi-sub">av {totals.alla} totalt</span>
      </div>
      <a href={showCases ? '#admin-dash-arenden-heading' : undefined} className={`admin-kpi${dashboard.openCasesTotal > 0 ? ' is-alert' : ''}`}>
        <span className="admin-kpi-label">Inkomna ärenden</span>
        <b className="admin-kpi-value">{dashboard.openCasesTotal}</b>
        <span className="admin-kpi-sub">{dashboard.openCasesTotal > 0 ? 'Kräver åtgärd' : 'Allt hanterat'}</span>
      </a>
      <a href={showOnboardings ? '#admin-dash-onboarding-heading' : undefined} className="admin-kpi">
        <span className="admin-kpi-label">Pågående onboardings</span>
        <b className="admin-kpi-value">{dashboard.onboardings.length}</b>
        <span className="admin-kpi-sub">{dashboard.dueFollowUps > 0 ? `${count(dashboard.dueFollowUps, 'uppföljning', 'uppföljningar')} nu` : 'Inga förfallna'}</span>
      </a>
      <a href={showDeletions ? '#admin-dash-radering-heading' : undefined} className={`admin-kpi${dashboard.deletions.gdprWarning ? ' is-warn' : ''}`}>
        <span className="admin-kpi-label">Pågående raderingar</span>
        <b className="admin-kpi-value">{dashboard.deletions.total}</b>
        <span className="admin-kpi-sub">
          {dashboard.deletions.gdprWarning
            ? 'Radering avstängd'
            : dashboard.deletions.retention.enabled
              ? `${count(dashboard.deletions.retention.waiting.accounts, 'konto', 'konton')} utan företag`
              : `${count(dashboard.deletions.companies.length, 'företag', 'företag')} i kö`}
        </span>
      </a>
    </div>

    {message && <p role="status" className="team-message">{message}</p>}

    {showCases && <section className="admin-dash-section" aria-labelledby="admin-dash-arenden-heading">
      <div className="admin-wa-head">
        <h2 id="admin-dash-arenden-heading">Inkomna ärenden</h2>
        {dashboard.openCasesTotal > 0 && <span className="admin-tab-n">{dashboard.openCasesTotal}</span>}
      </div>
      {wa.message && <p role="status" className="team-message mt8">{wa.message}</p>}
      {dashboard.openCasesTotal > 0 ? <ul className="admin-case-list">
        {(wa.data?.requests ?? []).map(r => (
          <WhatsAppRequestCard key={`wa-${r.id}`} request={r} busy={wa.busy} act={wa.act} />
        ))}
        {dashboard.deactivatedWithMailbox.map(item => (
          <li key={`mailbox-${item.companyId}`} className="card admin-case-card">
            <div className="admin-case-top">
              <span className="admin-case-kind"><Icon name="mail" /><span>E-post – Kvar efter avaktivering</span></span>
              <span className="chip chip-pink">Avaktiverat</span>
            </div>
            <div className="admin-case-meta">
              <Link to="/admin" search={{ foretag: item.companyId }} className="admin-case-company">{item.companyName}</Link>
              <p className="small muted">{item.text}</p>
            </div>
            <div className="row wrap mt12">
              <Button variant="prototype" className="btn btn-primary btn-sm" disabled={busy} onClick={() => disconnectMailbox(item.companyId, item.companyName)}>Koppla från e-post</Button>
              <Button asChild variant="prototype" className="btn btn-ghost btn-sm"><Link to="/admin" search={{ foretag: item.companyId }}>Öppna företag</Link></Button>
            </div>
          </li>
        ))}
        {dashboard.expiredEmails.map(item => (
          <li key={`expired-mail-${item.companyId}`} className="card admin-case-card">
            <div className="admin-case-top">
              <span className="admin-case-kind"><Icon name="mail" /><span>E-post – Koppling har gått ut</span></span>
              <span className="chip chip-pink">Har gått ut</span>
            </div>
            <div className="admin-case-meta">
              <Link to="/admin" search={{ foretag: item.companyId }} className="admin-case-company">{item.companyName}</Link>
              <p className="small">{item.email} · {providerLabel(item.provider)}</p>
              <p className="small muted">Ägaren behöver ansluta brevlådan igen under Kanaler.</p>
            </div>
            <div className="row wrap mt12">
              <Button asChild variant="prototype" className="btn btn-ghost btn-sm"><Link to="/admin" search={{ foretag: item.companyId }}>Öppna företag</Link></Button>
            </div>
          </li>
        ))}
        {dashboard.failedWhatsApp.map(item => (
          <li key={`wa-failed-${item.id}`} className="card admin-case-card">
            <div className="admin-case-top">
              <span className="admin-case-kind"><Icon name="wa" /><span>WhatsApp – Misslyckad anslutning</span></span>
              <span className="chip chip-pink">Misslyckad</span>
            </div>
            <div className="admin-case-meta">
              <Link to="/admin" search={{ foretag: item.companyId }} className="admin-case-company">{item.companyName}</Link>
              <p className="small">{item.phone} · {item.displayName}</p>
              <p className="small muted">{FAILURE_TEXT[item.failureReason ?? 'other'].title} · {dateTime(item.createdAt)}</p>
            </div>
            <div className="row wrap mt12">
              <Button asChild variant="prototype" className="btn btn-ghost btn-sm"><Link to="/admin" search={{ foretag: item.companyId }}>Öppna företag</Link></Button>
            </div>
          </li>
        ))}
      </ul> : <p className="small muted mt8">Inga inkomna ärenden just nu.</p>}
    </section>}

    {showOnboardings && <section className="admin-dash-section" aria-labelledby="admin-dash-onboarding-heading">
      <div className="admin-wa-head">
        <h2 id="admin-dash-onboarding-heading">Pågående onboardings</h2>
        <span className="admin-tab-n">{dashboard.onboardings.length}</span>
      </div>
      <ul className="admin-dash-list mt12">
        {dashboard.onboardings.map(item => (
          <li key={item.companyId} className="card admin-dash-row">
            <div className="admin-dash-row-main">
              <div className="row wrap gap-2">
                <Link to="/admin" search={{ foretag: item.companyId }} className="admin-case-company">{item.companyName}</Link>
                <span className="chip chip-line">{item.statusLabel}</span>
                {item.followUpState === 'overdue' && <span className="chip chip-pink">Försenad uppföljning · {item.followUpAt}</span>}
                {item.followUpState === 'today' && <span className="chip admin-case-chip"><span className="dot amber" aria-hidden="true" />Uppföljning idag</span>}
                {item.followUpState === 'upcoming' && <span className="chip chip-line">Uppföljning {item.followUpAt}</span>}
              </div>
              {(item.contactName || item.contactPhone || item.methodLabel) && (
                <p className="small muted">{[item.contactName, item.contactPhone, item.methodLabel].filter(Boolean).join(' · ')}</p>
              )}
            </div>
            <div className="admin-dash-row-actions">
              {onboardingActive
                ? <Button asChild variant="prototype" className="btn btn-primary btn-sm"><Link to="/admin" search={{ visa: 'nytt', foretag: item.companyId }}>Fortsätt onboarding</Link></Button>
                : <Button asChild variant="prototype" className="btn btn-ghost btn-sm"><Link to="/admin" search={{ foretag: item.companyId }}>Öppna</Link></Button>}
            </div>
          </li>
        ))}
      </ul>
    </section>}

    {showDeletions && <section className="admin-dash-section" aria-labelledby="admin-dash-radering-heading">
      <div className="admin-dash-sec-head">
        <div className="admin-wa-head">
          <h2 id="admin-dash-radering-heading">Pågående raderingar</h2>
          {dashboard.deletions.total > 0 && <span className="admin-tab-n">{dashboard.deletions.total}</span>}
        </div>
        <Link to="/admin" search={{ visa: 'radering' }} className="link small">Inställningar</Link>
      </div>
      {dashboard.deletions.gdprWarning && <p className="price-warn small mt12" role="note">{GDPR_WARNING}</p>}
      <div className="card mt12 admin-dash-stack">
        {dashboard.deletions.retention.enabled && dashboard.deletions.retention.accounts && (
          <div className="admin-dash-item">
            <div className="admin-dash-row-main">
              <b>Konton utan företag</b>
              <p className="small muted">
                {count(dashboard.deletions.retention.waiting.accounts, 'konto väntar', 'konton väntar')} på varning eller radering · Automatisk radering: {dashboard.deletions.retention.accountDeletionEnabled ? 'På' : 'Avstängd'}
              </p>
            </div>
            <Link to="/admin" search={{ visa: 'radering' }} className="btn btn-ghost btn-sm">Hantera</Link>
          </div>
        )}
        {dashboard.deletions.companies.map(item => (
          <div key={item.companyId} className="admin-dash-item">
            <div className="admin-dash-row-main">
              <Link to="/admin" search={{ foretag: item.companyId }} className="admin-case-company">{item.companyName}</Link>
              <p className="small muted">{item.deletionText}</p>
            </div>
            <Link to="/admin" search={{ foretag: item.companyId }} className="btn btn-ghost btn-sm">Öppna</Link>
          </div>
        ))}
        {dashboard.deletions.companies.length === 0 && !(dashboard.deletions.retention.enabled && dashboard.deletions.retention.accounts) && (
          <p className="small muted">Inga pågående raderingar just nu.</p>
        )}
      </div>
    </section>}

    {showAttention && <section className="admin-dash-section" aria-labelledby="admin-dash-uppsikt-heading">
      <div className="admin-wa-head">
        <h2 id="admin-dash-uppsikt-heading">Företag att se över</h2>
        <span className="admin-tab-n">{dashboard.attention.total}</span>
      </div>
      <div className="card mt12 admin-dash-stack">
        {dashboard.attention.noMembers.map(item => (
          <div key={`nomem-${item.companyId}`} className="admin-dash-item">
            <div className="admin-dash-row-main">
              <div className="row wrap gap-2">
                <Link to="/admin" search={{ foretag: item.companyId }} className="admin-case-company">{item.companyName}</Link>
                <span className="chip admin-case-chip">Inga medlemmar</span>
              </div>
              <p className="small muted">
                {item.pendingInvites > 0
                  ? `${count(item.pendingInvites, 'inbjudan väntar', 'inbjudningar väntar')} på svar.`
                  : item.expiredInvites > 0
                    ? `${count(item.expiredInvites, 'utgången inbjudan', 'utgångna inbjudningar')} – skicka en ny.`
                    : 'Ingen inbjudan skickad ännu.'}
              </p>
            </div>
            <Link to="/admin" search={{ foretag: item.companyId }} className="btn btn-ghost btn-sm">Öppna</Link>
          </div>
        ))}
        {dashboard.attention.expiredInvites.map(item => (
          <div key={`expinv-${item.companyId}`} className="admin-dash-item">
            <div className="admin-dash-row-main">
              <div className="row wrap gap-2">
                <Link to="/admin" search={{ foretag: item.companyId }} className="admin-case-company">{item.companyName}</Link>
                <span className="chip chip-line">Utgången inbjudan</span>
              </div>
              <p className="small muted">{count(item.expiredCount, 'inbjudan', 'inbjudningar')} har gått ut ({item.emails.slice(0, 2).join(', ')}{item.emails.length > 2 ? '…' : ''}).</p>
            </div>
            <Link to="/admin" search={{ foretag: item.companyId }} className="btn btn-ghost btn-sm">Öppna</Link>
          </div>
        ))}
        {dashboard.attention.inactive.map(item => (
          <div key={`inactive-${item.companyId}`} className="admin-dash-item">
            <div className="admin-dash-row-main">
              <div className="row wrap gap-2">
                <Link to="/admin" search={{ foretag: item.companyId }} className="admin-case-company">{item.companyName}</Link>
                <span className="chip chip-line">Inaktivt {item.daysInactive} d</span>
              </div>
              <p className="small muted">Senast aktiv {day(item.activity)}.</p>
            </div>
            <Link to="/admin" search={{ foretag: item.companyId }} className="btn btn-ghost btn-sm">Öppna</Link>
          </div>
        ))}
      </div>
    </section>}

    {showEvents && <section className="admin-dash-section" aria-labelledby="admin-dash-handelser-heading">
      <div className="admin-wa-head">
        <h2 id="admin-dash-handelser-heading">Senaste händelser</h2>
      </div>
      <div className="card mt12">
        <ol className="admin-events">
          {dashboard.recentEvents.map(ev => (
            <li key={ev.id}>
              <time dateTime={ev.createdAt}>{dateTime(ev.createdAt)}</time>
              <span className="admin-event-body">
                <Link to="/admin" search={{ foretag: ev.companyId }} className="admin-event-company">{ev.companyName}</Link>
                {' · '}
                {ev.event}
                {ev.actorName ? <span className="muted"> av {ev.actorName}</span> : null}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </section>}

    <div className="admin-empty admin-dash-hint">
      <Icon name="building" />
      <h2>Välj ett företag</h2>
      <p>Där ser du medlemmar, inbjudningar och händelser, och kan aktivera eller avaktivera företaget.</p>
    </div>
  </div>;
}
