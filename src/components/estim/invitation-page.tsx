import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { Loading } from './v2/scope';
import { useServerFn } from '@tanstack/react-start';
import { supabase } from '@/integrations/supabase/client';
import { acceptExistingAccount, acceptNewAccount, acceptSignedIn, inspectInvitationV2, type AcceptResult } from '@/lib/invite.functions';
import { chooseInvitationView, type InvitationView } from '@/lib/invite-rules';
import { MIN_PASSWORD_LENGTH } from '@/lib/access-rules';
import { assertBoundedInput } from '@/lib/input-limits';
import { accountNameError } from '@/lib/invitee-name';
import { Button } from '@/components/ui/button';
import { useWorkspace } from './workspace-provider';
import { PasswordPage } from './password-page';
import { Logo } from './logo';

// Invitation flow v2 (flag INVITE_FLOW_V2). With the flag off the server answers "disabled" and the current page is used.
type Phase =
  | { kind: 'loading' }
  | { kind: 'legacy' }
  | { kind: 'view'; view: InvitationView }
  | { kind: 'notice'; text: string }
  | { kind: 'failed'; text: string };

const TOKEN = /^[0-9a-f]{64}$/i;
const NO_TOKEN_PROBE = '0'.repeat(64);

/** Links sent before v2 can carry #error=… once their Supabase part has expired; our token still works, so drop it. */
function dropLinkError() {
  const hash = new URLSearchParams(window.location.hash.slice(1));
  if (hash.get('error') || hash.get('error_code')) window.history.replaceState(null, '', window.location.pathname + window.location.search);
}

export function InvitationPage() {
  const workspace = useWorkspace(), navigate = useNavigate();
  const inspect = useServerFn(inspectInvitationV2), acceptNew = useServerFn(acceptNewAccount), acceptExisting = useServerFn(acceptExistingAccount), acceptSigned = useServerFn(acceptSignedIn);
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [name, setName] = useState(''), [password, setPassword] = useState(''), [repeat, setRepeat] = useState('');
  const [token] = useState(() => (typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('token') ?? ''));

  useEffect(() => {
    let alive = true;
    void (async () => {
      // Without a valid token there is nothing to accept; the server's flag decides which page says so.
      const result = await inspect({ data: { token: TOKEN.test(token) ? token : NO_TOKEN_PROBE } });
      if (!alive) return;
      if (result.status === 'disabled') { setPhase({ kind: 'legacy' }); return; }
      if (!TOKEN.test(token)) { setPhase({ kind: 'view', view: { view: 'invalid', inviterName: null } }); return; }
      dropLinkError();
      // The name typed when the person was invited is filled in; they can still correct it.
      if (result.status === 'pending' && result.inviteeName) { const suggested = result.inviteeName; setName(current => current || suggested); }
      const user = await supabase.auth.getUser();
      if (alive) setPhase({ kind: 'view', view: chooseInvitationView(result, user.data.user?.email ?? null) });
    })().catch(() => { if (alive) setPhase({ kind: 'failed', text: 'Inbjudan kunde inte kontrolleras. Ladda om sidan och försök igen.' }); });
    return () => { alive = false; };
  }, [token]);

  // Local sign-out only: other devices keep their sessions.
  async function signOutHere() {
    await workspace.realStore.flush().catch(() => {});
    await supabase.auth.signOut({ scope: 'local' });
  }

  async function finish(result: AcceptResult) {
    if (result.session) {
      const set = await supabase.auth.setSession(result.session);
      if (!set.error) {
        await workspace.refresh().catch(() => undefined);
        await navigate({ to: '/', replace: true });
        return;
      }
    }
    // Joined, but this browser has no working session: sign out here and send the person to the sign-in page.
    await signOutHere();
    setPhase({ kind: 'notice', text: result.notice ?? 'Du är med i företaget. Logga in med ditt lösenord.' });
  }

  function newPassword() {
    assertBoundedInput({ name, password, repeat });
    const missing = accountNameError(name);
    if (missing) throw new Error(missing);
    if (password.length < MIN_PASSWORD_LENGTH || password.length > 200 || password !== repeat) throw new Error('Lösenorden måste vara lika och ha minst 10 tecken.');
  }

  async function run(action: () => Promise<AcceptResult>) {
    setBusy(true); setError('');
    try { await finish(await action()); }
    catch (e) {
      const message = e instanceof Error ? e.message : 'Något gick fel. Försök igen.';
      if (message === 'Logga in igen.') { await signOutHere(); window.location.reload(); return; }
      setError(message);
    } finally { setBusy(false); }
  }

  function submit(event: FormEvent, view: InvitationView) {
    event.preventDefault();
    if (busy) return;
    if (view.view === 'new_account') void run(async () => { newPassword(); return acceptNew({ data: { token, name, password } }); });
    if (view.view === 'signed_in') void run(async () => { newPassword(); return acceptSigned({ data: { token, name, password } }); });
    if (view.view === 'existing') void run(async () => { assertBoundedInput({ password }); return acceptExisting({ data: { token, password } }); });
  }

  if (phase.kind === 'legacy') return <PasswordPage invitation />;

  const nameField = <label className="field">Ditt namn (visas för kollegor)<input className="input" value={name} onChange={e => setName(e.target.value)} maxLength={100} required autoComplete="name" /></label>;
  const passwordFields = <>
    <label className="field">Lösenord (minst {MIN_PASSWORD_LENGTH} tecken)<input className="input" type="password" minLength={MIN_PASSWORD_LENGTH} maxLength={200} value={password} onChange={e => setPassword(e.target.value)} required autoComplete="new-password" /></label>
    <label className="field">Bekräfta lösenord<input className="input" type="password" minLength={MIN_PASSWORD_LENGTH} maxLength={200} value={repeat} onChange={e => setRepeat(e.target.value)} required autoComplete="new-password" /></label>
  </>;
  const submitButton = (idle: string, working: string) => <Button variant="prototype" className="btn btn-primary" disabled={busy} type="submit">{busy ? working : idle}</Button>;

  function body(): ReactNode {
    if (phase.kind === 'loading') return <Loading label="Läser inbjudan…" className="" shape="form" />;
    if (phase.kind === 'failed') return <p role="alert">{phase.text}</p>;
    if (phase.kind === 'notice') return <p role="status">{phase.text}</p>;
    if (phase.kind !== 'view') return null;
    const view = phase.view;
    switch (view.view) {
      case 'disabled': return null;
      case 'invalid':
        return <p role="alert">Inbjudan gäller inte längre. Be {view.inviterName ?? 'den som bjöd in dig'} skicka en ny.</p>;
      case 'wrong_account':
        return <div className="account-form" role="alert"><p>Du är inloggad som <b>{view.current}</b>, men inbjudan gäller <b>{view.invited}</b>.</p><Button variant="prototype" className="btn btn-primary" disabled={busy} type="button" onClick={() => { setBusy(true); void signOutHere().finally(() => window.location.reload()); }}>{busy ? 'Loggar ut…' : 'Logga ut och fortsätt'}</Button></div>;
      case 'member':
        return <><p>Du är redan med i <b>{view.companyName}</b>.</p><Button asChild variant="prototype" className="btn btn-primary"><Link to="/">Till inkorgen</Link></Button></>;
      case 'other_company':
        return <p role="alert"><b>{view.email}</b> tillhör redan ett företag i estim. Be din administratör ta bort dig först.</p>;
      case 'passwordless':
        return <p>Kontot <b>{view.email}</b> saknar lösenord. Välj Glömt lösenord? på inloggningssidan och öppna sedan inbjudan igen.</p>;
      case 'signed_in':
        return <form className="account-form" onSubmit={e => submit(e, view)}><p>Ange ditt namn och välj lösenord för att gå med i <b>{view.companyName}</b>.</p>{nameField}{passwordFields}{submitButton(`Gå med i ${view.companyName}`, 'Går med…')}</form>;
      case 'new_account':
        return <form className="account-form" onSubmit={e => submit(e, view)}><p>Skapa konto för <b>{view.email}</b> för att ansluta:</p>{nameField}{passwordFields}{submitButton('Skapa konto och gå med', 'Skapar konto…')}</form>;
      case 'existing':
        return <form className="account-form" onSubmit={e => submit(e, view)}><p>{view.signedIn ? 'Ange ditt lösenord' : 'Logga in med ditt befintliga konto'} för att gå med i <b>{view.companyName}</b>.</p><label className="field">E-post<input className="input" type="email" value={view.email} readOnly autoComplete="username" /></label><label className="field">Lösenord<input className="input" type="password" minLength={MIN_PASSWORD_LENGTH} maxLength={200} value={password} onChange={e => setPassword(e.target.value)} required autoComplete="current-password" /></label>{submitButton(`Gå med i ${view.companyName}`, 'Går med…')}</form>;
    }
  }

  const companyName = phase.kind === 'view' && 'companyName' in phase.view ? phase.view.companyName : null;

  return <main className="account-page invitation-page"><Logo /><h1>Inbjudan{companyName ? ` till ${companyName}` : ''}</h1>{body()}{error && <p role="alert">{error}</p>}<Link to="/auth" className="link">Till inloggningen</Link></main>;
}
