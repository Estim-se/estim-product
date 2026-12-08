import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { supabase } from '@/integrations/supabase/client';
import { logoutEverywhere, acceptInvitation, loadAccess, inspectInvitation } from '@/lib/access.functions';
import { MIN_PASSWORD_LENGTH, parseAccept, linkError } from '@/lib/access-rules';
import { assertBoundedInput } from '@/lib/input-limits';
import { accountNameError } from '@/lib/invitee-name';
import { Button } from '@/components/ui/button';
import { useWorkspace } from './workspace-provider';
import { Logo } from './logo';

export function PasswordPage({ invitation = false }: { invitation?: boolean }) {
  const workspace = useWorkspace(), navigate = useNavigate();
  const accept = useServerFn(acceptInvitation), logout = useServerFn(logoutEverywhere), readAccess = useServerFn(loadAccess), inspect = useServerFn(inspectInvitation);
  const [ready, setReady] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [name, setName] = useState(''), [password, setPassword] = useState(''), [repeat, setRepeat] = useState('');
  // Set when someone else is signed in than the invitation is for: the form is never shown to that account.
  const [wrongAccount, setWrongAccount] = useState<{ current: string; invited: string } | null>(null);
  useEffect(() => {
    let alive = true;
    async function resolve() {
      const query = new URLSearchParams(window.location.search), hash = new URLSearchParams(window.location.hash.slice(1));
      // A used or expired link keeps whoever was signed in before; stop here instead of showing that account's form.
      if (linkError(window.location.search, window.location.hash)) throw new Error(invitation ? 'Länken har gått ut eller redan använts. Be om en ny inbjudan.' : 'Länken har gått ut eller redan använts. Begär en ny återställningslänk.');
      // Preserve the recovery marker after Supabase consumes the fragment.
      const recovery = hash.get('type') === 'recovery' || query.get('type') === 'recovery';
      if (!invitation && !recovery && !sessionStorage.getItem('estim-recovery')) throw new Error('Öppna återställningslänken från din e-post.');
      if (recovery) sessionStorage.setItem('estim-recovery', '1');
      if (query.get('code')) {
        const exchanged = await supabase.auth.exchangeCodeForSession(query.get('code') ?? '');
        if (exchanged.error) throw new Error('Länken är ogiltig eller har gått ut.');
      }
      const tokenHash = query.get('token_hash');
      if (tokenHash) {
        const verified = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: invitation ? 'invite' : 'recovery' });
        if (verified.error) throw new Error('Länken är ogiltig eller har gått ut.');
      }
      const user = await supabase.auth.getUser();
      if (!user.data.user) throw new Error(invitation ? 'Öppna inbjudan från mejlet igen. Har länken redan använts, be om en ny inbjudan.' : 'Länken är ogiltig eller har gått ut.');
      const token = query.get('token');
      if (invitation && !token) {
        const access = await readAccess();
        if (!access.platform) throw new Error('Inbjudan saknas.');
      }
      if (invitation && token) {
        if (!/^[0-9a-f]{64}$/i.test(token)) throw new Error('Inbjudan är ogiltig, använd eller har gått ut.');
        const checked = await inspect({ data: { token } });
        if (checked.status !== 'pending') throw new Error('Inbjudan är ogiltig, använd eller har gått ut.');
        if (!checked.matches) {
          if (alive) setWrongAccount({ current: checked.currentEmail, invited: checked.invitedEmail });
          return;
        }
        // The name typed when the person was invited is filled in; they can still correct it.
        const suggested = checked.inviteeName;
        if (alive && suggested) setName(current => current || suggested);
      }
      if (alive) setReady(true);
    }
    void resolve().catch(e => { if (alive) setError(e instanceof Error ? e.message : 'Länken kunde inte öppnas.'); });
    return () => { alive = false; };
  }, [invitation]);
  // Local sign-out only: the other account stays signed in on its other devices, and the same link is opened again.
  async function signOutAndContinue() {
    setBusy(true);
    await workspace.realStore.flush().catch(() => {});
    await supabase.auth.signOut({ scope: 'local' });
    window.location.reload();
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      assertBoundedInput({ name, password, repeat });
      const missing = invitation ? accountNameError(name) : null;
      if (missing) throw new Error(missing);
      if (password.length < MIN_PASSWORD_LENGTH || password.length > 200 || password !== repeat) throw new Error('Lösenorden måste vara lika och ha minst 10 tecken.');
      const token = new URLSearchParams(window.location.search).get('token');
      if (invitation && token) await accept({ data: parseAccept({ token, name, password }) });
      else {
        const updated = await supabase.auth.updateUser({ password, ...(invitation ? { data: { display_name: name } } : {}) });
        if (updated.error) throw new Error('Lösenordet kunde inte sparas. Välj ett annat lösenord.');
        if (invitation) await workspace.mutate({ kind: 'profile', display_name: name });
        await logout();
      }
      sessionStorage.removeItem('estim-recovery');
      await workspace.signOut();
      await navigate({ to: '/auth', replace: true });
    } catch (e) { setError(e instanceof Error ? e.message : 'Kunde inte spara lösenordet.'); }
    finally { setBusy(false); }
  }
  return <main className="account-page"><Logo /><h1>{invitation ? 'Acceptera inbjudan' : 'Återställ lösenord'}</h1>{ready && <form className="account-form" onSubmit={submit}>{invitation && <label className="field">Visningsnamn<input className="input" value={name} onChange={e => setName(e.target.value)} maxLength={100} required autoComplete="name" /></label>}<label className="field">Nytt lösenord<input className="input" type="password" minLength={10} maxLength={200} value={password} onChange={e => setPassword(e.target.value)} required autoComplete="new-password" /></label><label className="field">Bekräfta lösenord<input className="input" type="password" minLength={10} maxLength={200} value={repeat} onChange={e => setRepeat(e.target.value)} required autoComplete="new-password" /></label><Button variant="prototype" className="btn btn-primary" disabled={busy} type="submit">{busy ? 'Sparar…' : invitation ? 'Acceptera och spara' : 'Spara lösenord'}</Button></form>}{wrongAccount && <div className="account-form" role="alert"><p>Du är inloggad som <b>{wrongAccount.current}</b>, men inbjudan gäller <b>{wrongAccount.invited}</b>.</p><Button variant="prototype" className="btn btn-primary" disabled={busy} type="button" onClick={() => void signOutAndContinue()}>{busy ? 'Loggar ut…' : 'Logga ut och fortsätt'}</Button></div>}{error && <p role="alert">{error}</p>}<Link to="/auth" className="link">Till inloggningen</Link></main>;
}