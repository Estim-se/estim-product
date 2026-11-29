import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { Logo } from './logo';
import { Icon } from './icon';
import { AuthDecor } from './auth-decor';
import { useWorkspace } from './workspace-provider';
import { RECHECK_FAILED, STILL_NO_COMPANY, accountInitials } from '@/lib/no-company';

// Shown instead of the app for a signed-in person without a company (flag VITE_NO_COMPANY_PAGE). It explains why
// and how to get back in; it reads nothing but the person's own address and changes no company data.
export function NoCompanyPage() {
  const workspace = useWorkspace();
  const [email, setEmail] = useState<string | null>(null);
  const [busy, setBusy] = useState<'check' | 'signout' | null>(null);
  const [status, setStatus] = useState('');

  useEffect(() => {
    let active = true;
    void supabase.auth.getUser().then(({ data }) => { if (active) setEmail(data.user?.email ?? null); }, () => {});
    return () => { active = false; };
  }, []);

  async function recheck() {
    setBusy('check');
    setStatus('');
    try {
      const next = await workspace.refresh();
      // A company found here replaces this page with the app on the next render.
      if (!next?.company) setStatus(STILL_NO_COMPANY);
    } catch {
      setStatus(RECHECK_FAILED);
    } finally {
      setBusy(null);
    }
  }

  async function signOut() {
    setBusy('signout');
    try { await workspace.signOut(); } finally { setBusy(null); }
  }

  const invitee = email ? <b>{email}</b> : 'ditt konto';
  return <main className="account-page auth-shell no-company">
    <AuthDecor />
    <div className="auth-card">
      <Logo />
      <div className="nc-badge" aria-hidden="true"><Icon name="inbox" /></div>
      <div className="nc-head">
        <h1>Du är inte med i något företag</h1>
        <p className="muted">Kontot är inloggat men inte kopplat till något företag i estim just nu. Det händer när en ägare har tagit bort dig, eller när en inbjudan inte har accepterats än.</p>
      </div>
      {email && <div className="nc-account"><span className="nc-avatar" aria-hidden="true">{accountInitials(email)}</span><div><span>Inloggad som</span><b>{email}</b></div></div>}
      <ol className="nc-steps" aria-label="Så kommer du tillbaka">
        <li><span className="nc-step" aria-hidden="true">1</span><div><b>Be en ägare bjuda in dig</b><p>Ägaren skickar en ny inbjudan till {invitee} från företagets inställningar.</p></div></li>
        <li><span className="nc-step" aria-hidden="true">2</span><div><b>Öppna länken i mejlet</b><p>Använd samma konto när du går med, så öppnas företagets inkorg igen.</p></div></li>
      </ol>
      <div className="nc-actions">
        <Button variant="prototype" className="btn btn-primary" type="button" disabled={busy !== null} onClick={() => void recheck()}>{busy === 'check' ? 'Kontrollerar…' : 'Kontrollera igen'}</Button>
        {status && <p role="status" className="nc-status">{status}</p>}
        <div className="nc-secondary">
          <Button variant="prototype" className="btn btn-ghost" type="button" disabled={busy !== null} onClick={() => workspace.setMode('demo')}><Icon name="play" />Visa demoläget</Button>
          <Button variant="prototype" className="btn btn-ghost" type="button" disabled={busy !== null} onClick={() => void signOut()}><Icon name="back" />{busy === 'signout' ? 'Loggar ut…' : 'Logga ut'}</Button>
        </div>
      </div>
    </div>
  </main>;
}
