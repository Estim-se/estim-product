import { useEffect, useState, type ReactNode } from 'react';
import { useServerFn } from '@tanstack/react-start';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { accountStatus } from '@/lib/account-status.functions';
import { Logo } from './logo';
import { Icon } from './icon';
import { AuthDecor } from './auth-decor';
import { useWorkspace } from './workspace-provider';
import { SUPPORT, accountDeletionText, accountInitials, type AccountDeletion, type AccountStatus } from '@/lib/no-company';
import { formatSwedishDate } from '@/lib/retention-rules';

export type NoCompanyVariant = { kind: 'removed'; deletion?: AccountDeletion } | { kind: 'inactive'; companyName: string | null };

/**
 * Asks the server why the signed-in person has no company (flag VITE_NO_COMPANY_PAGE) and shows the matching page;
 * anything else, a member whose read merely failed included, gets the app as today.
 */
export function AccountStatusGate({ children }: { children: ReactNode }) {
  const check = useServerFn(accountStatus);
  const [status, setStatus] = useState<AccountStatus | 'unknown' | null>(null);
  useEffect(() => {
    let alive = true;
    check().then(result => { if (alive) setStatus(result); }, () => { if (alive) setStatus('unknown'); });
    return () => { alive = false; };
    // Asked once per mount; the shell mounts the gate again when the workspace changes its mind.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (status === null) return null;
  if (status !== 'unknown' && status.state === 'none') return <NoCompanyPage variant={status.deletion ? { kind: 'removed', deletion: status.deletion } : { kind: 'removed' }} />;
  if (status !== 'unknown' && status.state === 'inactive') return <NoCompanyPage variant={{ kind: 'inactive', companyName: status.companyName }} />;
  return children;
}

function Contact({ children }: { children: ReactNode }) {
  return <div className="nc-contact">
    <p>{children}</p>
    <div className="nc-contact-links">
      <a href={`tel:${SUPPORT.phone}`}><Icon name="phone" />{SUPPORT.phoneLabel}</a>
      <a href={`mailto:${SUPPORT.email}`}><Icon name="mail" />{SUPPORT.email}</a>
    </div>
  </div>;
}

// Shown instead of the app for a signed-in person without an active company. It explains why and how to go on; it
// reads nothing but the person's own address and changes no company data.
export function NoCompanyPage({ variant = { kind: 'removed' } }: { variant?: NoCompanyVariant }) {
  const workspace = useWorkspace();
  const [email, setEmail] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void supabase.auth.getUser().then(({ data }) => { if (active) setEmail(data.user?.email ?? null); }, () => {});
    return () => { active = false; };
  }, []);

  async function signOut() {
    setBusy(true);
    try { await workspace.signOut(); } finally { setBusy(false); }
  }

  const inactive = variant.kind === 'inactive';
  return <main className="account-page auth-shell no-company">
    <AuthDecor />
    <div className="auth-card">
      <Logo />
      <div className="nc-badge" aria-hidden="true"><Icon name={inactive ? 'lock' : 'inbox'} /></div>
      <div className="nc-head">
        {inactive
          ? <><h1>Företagets konto är avstängt</h1><p className="muted">{variant.companyName ? <b>{variant.companyName}</b> : 'Företaget'} har inte längre tillgång till estim.</p></>
          : <><h1>Du är inte med i något företag</h1><p className="muted">Den här sidan visas när du inte är kopplad till ett företag.</p></>}
      </div>
      {email && <div className="nc-account"><span className="nc-avatar" aria-hidden="true">{accountInitials(email)}</span><div><span>Inloggad som</span><b>{email}</b></div></div>}
      {!inactive && <ol className="nc-steps" aria-label="Så kommer du tillbaka">
        <li><span className="nc-step" aria-hidden="true">1</span><div><b>Vänta på en inbjudan</b><p>När någon bjuder in dig till ett företag får du ett mejl{email ? <> till <b>{email}</b></> : null}.</p></div></li>
        <li><span className="nc-step" aria-hidden="true">2</span><div><b>Klicka på länken i mejlet</b><p>Logga in med det här kontot, så kommer du direkt till företagets inkorg.</p></div></li>
      </ol>}
      {variant.kind === 'removed' && variant.deletion && <p className="muted small nc-deletion">{accountDeletionText(variant.deletion, iso => formatSwedishDate(new Date(iso)))}</p>}
      {inactive
        ? <Contact>Hör av dig till oss om du har frågor om företagets konto.</Contact>
        : <Contact>Har du startat ett eget företag eller börjat på ett nytt? Hör av dig, så hjälper vi dig att koppla det till estim.</Contact>}
      <div className="nc-secondary">
        <Button variant="prototype" className="btn btn-ghost" type="button" disabled={busy} onClick={() => workspace.setMode('demo')}><Icon name="play" />Visa demoföretag</Button>
        <Button variant="prototype" className="btn btn-ghost" type="button" disabled={busy} onClick={() => void signOut()}><Icon name="back" />{busy ? 'Loggar ut…' : 'Logga ut'}</Button>
      </div>
    </div>
  </main>;
}
