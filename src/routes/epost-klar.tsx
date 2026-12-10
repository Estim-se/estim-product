import { useEffect, useRef, useState } from 'react';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { PrototypePageShell } from '@/components/estim/prototype-page-shell';
import { TopHeader } from '@/components/estim/top-header';
import { StatePage, Working } from '@/components/estim/v2/scope';
import { useNewUi } from '@/lib/new-ui';
import { finishEmailConnect, readConnectReturn } from '@/lib/email-client';
import { takeConnectOrigin } from '@/lib/email-connect-origin';

// Landing page after the mailbox login at Google/Microsoft. A top-level path on purpose: /kanaler has no <Outlet/>,
// so a child route under it would never render.
export const Route = createFileRoute('/epost-klar')({
  head: () => ({ meta: [
    { title: 'estim · Anslut e-post' },
    { name: 'description', content: 'Slutför anslutningen av din brevlåda till estim.' },
    { property: 'og:title', content: 'estim · Anslut e-post' },
    { property: 'og:description', content: 'Slutför anslutningen av din brevlåda till estim.' },
    { property: 'og:type', content: 'website' },
    { name: 'twitter:card', content: 'summary_large_image' },
  ] }),
  component: () => <PrototypePageShell><EmailDone /></PrototypePageShell>,
});

const CONNECTING = 'Kopplar din brevlåda…';

function EmailDone() {
  const navigate = useNavigate();
  const newUi = useNewUi();
  const [message, setMessage] = useState(CONNECTING);
  const started = useRef(false);
  // True when the login was started in the onboarding: the person goes back there instead of to Kanaler.
  const [fromOnboarding, setFromOnboarding] = useState(false);

  useEffect(() => {
    if (started.current) return; // React strict mode runs effects twice; the code is single-use
    started.current = true;
    const back = readConnectReturn(window.location.search);
    let origin: ReturnType<typeof takeConnectOrigin> = null;
    try { origin = takeConnectOrigin(window.sessionStorage, Date.now()); } catch { /* storage blocked: Kanaler as before */ }
    const onboarding = origin === 'onboarding';
    setFromOnboarding(onboarding);
    const place = onboarding ? 'uppstarten' : 'Kanaler';
    window.history.replaceState(null, '', window.location.pathname); // never leave the one-time code in the address bar or history
    if (back.kind === 'error') {
      setMessage(back.alreadyConnected
        ? 'Den här brevlådan är redan kopplad till estim. Syns den inte under Kanaler, koppla från den där eller kontakta support.'
        : back.restricted
          ? 'Den här brevlådan kunde inte anslutas. Kontakta support@estim.se så hjälper vi dig.'
          : `Anslutningen avbröts. Försök igen från ${place}.`);
      return;
    }
    let alive = true;
    const done = (email: string) => {
      setMessage(onboarding ? `Klart! ${email} är ansluten. Du kommer strax tillbaka till uppstarten.` : `Klart! ${email} är ansluten.`);
      setTimeout(() => void (onboarding ? navigate({ to: '/kom-igang', search: { steg: 'channels' } }) : navigate({ to: '/kanaler' })), 1500);
    };
    const fail = (e: unknown) => { if (alive) setMessage(e instanceof Error ? e.message : 'Något gick fel. Försök igen.'); };
    if (back.kind === 'nylas') {
      finishEmailConnect(back.state, back.code).then(r => { if ('email' in r) done(r.email); }).catch(fail);
      return () => { alive = false; };
    }
    // Unipile confirms the account to our server on its own; ask until it has (about a minute at most).
    const deadline = Date.now() + 60_000;
    const poll = (): void => {
      finishEmailConnect(back.state).then(r => {
        if (!alive) return;
        if ('email' in r) { done(r.email); return; }
        if (Date.now() > deadline) { setMessage(`Anslutningen tar längre tid än vanligt. Titta på ${place} om en stund.`); return; }
        setTimeout(poll, 2000);
      }).catch(fail);
    };
    poll();
    return () => { alive = false; };
  }, [navigate]);

  // New look: a centred card with its own heading; the old look keeps the page header.
  return <StatePage card>{newUi ? <h1>E-post</h1> : <TopHeader title="E-post" subtitle="Ansluter din brevlåda." />}{message === CONNECTING ? <div className="mt24"><Working label={message} /></div> : <p className="mt24" role="status">{message}</p>}{fromOnboarding && <p className="mt12"><Link to="/kom-igang" search={{ steg: 'channels' }} className="btn btn-ghost">Tillbaka till uppstarten</Link></p>}</StatePage>;
}
