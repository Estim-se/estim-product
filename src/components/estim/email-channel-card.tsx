import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { disconnectEmail, getEmailConnection, startEmailConnect, type EmailConnection } from '@/lib/email-client';
import { rememberConnectOrigin, type ConnectOrigin } from '@/lib/email-connect-origin';
import { Icon } from './icon';
import { Loading } from './v2/scope';

// Real-mode card on the Kanaler page: connect, see status, disconnect the company mailbox.
/**
 * waitingEmail: e-mail conversations still waiting for an answer, named in the disconnect warning when given.
 * returnTo: where /epost-klar sends the person after the mailbox login; without it, Kanaler as before.
 */
export function EmailChannelCard({ isOwner, waitingEmail = 0, returnTo }: { isOwner: boolean; waitingEmail?: number; returnTo?: ConnectOrigin }) {
  const [connection, setConnection] = useState<EmailConnection | undefined>(undefined); // undefined = loading
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  // The provider the person is being sent to; the sign-in link can take a few seconds to prepare.
  const [connecting, setConnecting] = useState<'google' | 'microsoft' | null>(null);

  useEffect(() => {
    let alive = true;
    getEmailConnection().then(c => { if (alive) setConnection(c); }).catch(() => { if (alive) { setConnection(null); setError('Kunde inte läsa e-poststatus.'); } });
    return () => { alive = false; };
  }, []);

  // Back from the provider's page, the browser can restore this page from its cache with the buttons still
  // disabled; a restored page starts over.
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) { setBusy(false); setConnecting(null); } };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  async function connect(provider: 'google' | 'microsoft') {
    setBusy(true); setConnecting(provider); setError('');
    try { const { url } = await startEmailConnect(provider); rememberConnectOrigin(window.sessionStorage, returnTo ?? null, Date.now()); window.location.assign(url); }
    catch (e) { setError(e instanceof Error ? e.message : 'Något gick fel. Försök igen.'); setBusy(false); setConnecting(null); }
  }
  async function disconnect() {
    setBusy(true); setError('');
    try { await disconnectEmail(); setConnection(null); setConfirming(false); }
    catch (e) { setError(e instanceof Error ? e.message : 'Något gick fel. Försök igen.'); }
    finally { setBusy(false); }
  }

  const active = connection?.status === 'active', expired = connection?.status === 'expired';
  const providerName = connection?.provider === 'google' ? 'Google' : connection?.provider === 'imap' ? 'Annan e-postleverantör' : 'Microsoft 365';
  return <div className="card chcard">
    <div className="top"><span className="chi"><Icon name="mail" /></span><div className="grow"><h3>E-post</h3></div>
    {active && <span className="chip chip-sage"><span className="dot" />Ansluten</span>}
    {expired && <span className="chip chip-pink">Har gått ut</span>}
    {connection !== undefined && !active && !expired && <span className="chip chip-line">Inte ansluten</span>}</div>
    <p>estim läser bara mejl som skickats till den här adressen och svarar i samma mejltråd. Inget skickas utan att ni godkänner det.</p>
    {connection === undefined && <div className="mt8"><Loading label="Läser status…" className="" rows={1} /></div>}
    {active && <div className="row wrap email-conn-row"><span className="chi sm"><Icon name="mail" /></span><span className="min-w-0 break-all email-conn-address">{connection.email}</span><span className="chip chip-line email-conn-provider">{providerName}</span>{isOwner && !confirming && <Button variant="prototype" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setConfirming(true)}>Koppla från</Button>}</div>}
    {expired && <p>Anslutningen har gått ut. Anslut igen.</p>}
    {isOwner && connection !== undefined && (active
      ? (confirming
        ? <div className="price-warn col gap-3" role="group" aria-label="Bekräfta frånkoppling"><p className="break-words">Koppla från {connection.email}? Nya mejl kommer inte längre in och svar kan inte skickas. Befintliga ärenden finns kvar.</p>{waitingEmail > 0 && <p className="break-words"><b>{waitingEmail === 1 ? '1 e-postkonversation väntar på svar.' : `${waitingEmail} e-postkonversationer väntar på svar.`}</b> Svara gärna på dem innan ni kopplar från.</p>}<p className="break-words">Tänker ni ansluta en annan adress? Då kan pågående konversationer inte fortsätta i samma mejltråd, och kunder som svarar på gamla mejl skriver till {connection.email}. Ställ in vidarebefordran från {connection.email} till den nya adressen hos er e-postleverantör, så kommer deras svar in.</p><div className="row wrap"><Button variant="prototype" className="btn btn-sm chip-pink border border-foreground" disabled={busy} onClick={disconnect}>Koppla från</Button><Button variant="prototype" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setConfirming(false)}>Avbryt</Button></div></div>
        : null)
      : <div className="mt12"><div className="row wrap"><Button variant="prototype" className="btn btn-ghost" disabled={busy} aria-busy={connecting === 'google'} onClick={() => connect('google')}>{connecting === 'google' ? 'Öppnar Google…' : 'Google'}</Button><Button variant="prototype" className="btn btn-ghost" disabled={busy} aria-busy={connecting === 'microsoft'} onClick={() => connect('microsoft')}>{connecting === 'microsoft' ? 'Öppnar Microsoft…' : 'Microsoft 365'}</Button></div>{connecting && <p className="muted small mt8" role="status">Du skickas vidare till {connecting === 'google' ? 'Google' : 'Microsoft'}. Det kan ta några sekunder.</p>}</div>)}
    {!isOwner && !active && connection !== undefined && <p className="muted small mt12">Be en ägare koppla e-post.</p>}
    {error && <p className="mt12" role="alert">{error}</p>}
  </div>;
}
