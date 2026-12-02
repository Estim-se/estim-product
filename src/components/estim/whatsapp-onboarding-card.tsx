// WhatsApp onboarding card on Kanaler (server flag WHATSAPP_ONBOARDING). Replaces the old card only when the flag is on.
import { useState } from 'react';
import { useServerFn } from '@tanstack/react-start';
import { cancelWhatsAppRequest, requestWhatsApp } from '@/lib/whatsapp-onboarding.functions';
import { FAILURE_TEXT, cardState, normalizePhone, type WhatsAppStatus } from '@/lib/whatsapp-onboarding';
import { SUPPORT } from '@/lib/no-company';
import { Icon } from './icon';

type Enabled = Extract<WhatsAppStatus, { enabled: true }>;

export function WhatsAppOnboardingCard({ status, isOwner, onChanged }: { status: Enabled; isOwner: boolean; onChanged: () => Promise<void> | void }) {
  const state = cardState(status);
  const [form, setForm] = useState(false);
  const [phone, setPhone] = useState('+46 ');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useServerFn(requestWhatsApp);
  const cancel = useServerFn(cancelWhatsAppRequest);
  const r = status.request;

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await work(); setForm(false); await onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Något gick fel. Försök igen.'); }
    finally { setBusy(false); }
  };

  const pill = form ? <span className="wa-onb-pill">Inte ansluten</span>
    : state === 'connected' ? <span className="wa-onb-pill wa-onb-pill-dark">Ansluten</span>
    : state === 'pending' ? <span className="wa-onb-pill">Förbereds</span>
    : state === 'failed' ? <span className="wa-onb-pill wa-onb-pill-risk">Kunde inte anslutas</span>
    : <span className="wa-onb-pill">Inte ansluten</span>;

  const details = r && <dl className="wa-onb-tile wa-onb-details">
    <dt>Nummer</dt><dd>{r.phone}</dd>
    <dt>Visningsnamn</dt><dd>{r.displayName}</dd>
  </dl>;

  let body;
  if (form) {
    const normalized = normalizePhone(phone);
    const trimmed = name.trim();
    body = isOwner ? <form className="wa-onb-form" onSubmit={e => { e.preventDefault(); if (normalized && trimmed) void run(() => request({ data: { phone: normalized, displayName: trimmed } })); }}>
      <label className="wa-onb-field">Telefonnummer<input type="tel" autoComplete="tel" value={phone} onChange={e => setPhone(e.target.value)} required /></label>
      <label className="wa-onb-field">Visningsnamn<input value={name} maxLength={60} onChange={e => setName(e.target.value)} required aria-describedby="wa-onb-name-help" /></label>
      <p id="wa-onb-name-help" className="wa-onb-muted">Det kunderna ser i WhatsApp. Meta granskar namnet.</p>
      <div className="wa-onb-actions">
        <button type="button" className="wa-onb-btn" onClick={() => { setForm(false); setError(''); }}>Avbryt</button>
        <button type="submit" className="wa-onb-btn wa-onb-btn-primary" disabled={busy || !normalized || !trimmed}>{busy ? 'Skickar…' : 'Skicka förfrågan'}</button>
      </div>
    </form> : <>
      <p>Be företagets ägare ansluta WhatsApp.</p>
      <div className="wa-onb-actions"><button type="button" className="wa-onb-btn" onClick={() => setForm(false)}>Stäng</button></div>
    </>;
  } else if (state === 'pending' && r) {
    body = <>
      <p>Tack! Vi kontaktar dig inom kort, oftast samma dag, för att slutföra anslutningen. Ha telefonen nära till hands: Meta skickar en verifieringskod via SMS som vi behöver av dig. Det behövs bara den här första gången.</p>
      {details}
      {isOwner && <div className="wa-onb-actions"><button type="button" className="wa-onb-btn" disabled={busy} onClick={() => void run(() => cancel({ data: { id: r.id } }))}>{busy ? 'Avbryter…' : 'Avbryt förfrågan'}</button></div>}
      <div className="wa-onb-tile">
        <h4>Så fungerar anslutningen</h4>
        <ol><li>Du skickar nummer och visningsnamn.</li><li>Vi kontaktar dig och lägger upp numret. Du ger oss koden från SMS:et.</li><li>Kortet visar Ansluten. Kunderna skriver som vanligt via WhatsApp, och estim förbereder svaren i Inkorg.</li></ol>
      </div>
    </>;
  } else if (state === 'connected') {
    body = <>
      {details}
      <p>Kunderna skriver som vanligt via WhatsApp, och estim förbereder svaren i Inkorg. Ni behöver inte göra något extra.</p>
      <p className="wa-onb-muted">Vill du byta nummer eller koppla från? <a href={`mailto:${SUPPORT.email}`}>Kontakta oss.</a></p>
    </>;
  } else if (state === 'failed') {
    const f = FAILURE_TEXT[r?.failureReason ?? 'other'];
    body = <>
      <div className="wa-onb-risk" role="alert">{f.title}</div>
      <p>{f.text}</p>
      <div className="wa-onb-actions">
        <button type="button" className="wa-onb-btn wa-onb-btn-primary" onClick={() => setForm(true)}>Försök igen</button>
        <a className="wa-onb-btn" href={`mailto:${SUPPORT.email}`}>Kontakta oss</a>
      </div>
    </>;
  } else {
    body = <>
      <p>Kunder kan skriva till er på WhatsApp precis som vanligt. estim förbereder svaren och du godkänner innan något skickas. Numret behöver verifieras via Meta bara när det ansluts första gången. Då kontaktar vi dig och hjälper till med verifieringen.</p>
      <div className="wa-onb-tile">
        <h4>Det här behövs</h4>
        <ol><li>Ett nummer som kan ta emot SMS eller samtal.</li><li>Numret används inte i WhatsApp-appen. Annars måste det tas bort där först, och chatthistoriken följer inte med.</li><li>Ett visningsnamn, det kunderna ser.</li></ol>
      </div>
      <p className="wa-onb-muted">Vill ni fortsätta använda WhatsApp-appen på ert nummer? Använd ett separat nummer för estim.</p>
      <div className="wa-onb-actions"><button type="button" className="wa-onb-btn wa-onb-btn-primary wa-onb-wide" onClick={() => setForm(true)}>Anslut WhatsApp</button></div>
    </>;
  }

  return <section className="card chcard wa-onb">
    <div className="top"><span className="chi"><Icon name="wa" /></span><div className="grow"><h3>WhatsApp</h3></div>{pill}</div>
    {body}
    {error && <p className="wa-onb-error" role="status">{error}</p>}
  </section>;
}
