// Admin Support Mode, phase 4 (SUPPORT_INTEGRATIONS): the "Kanaler" tab of the support view. Reads (use-support-integrations.ts) and acts only
// through src/lib/support/support.functions.ts. WhatsApp steps reuse the existing platform-admin mechanism for this
// company only; email and onboarding are read-only (the mailbox is always connected by the customer owner's own
// sign-in). Data lives under the 'support-integrations' query key (gcTime 0) and is removed with the other support keys.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { supportManageWhatsApp } from '@/lib/support/support.functions';
import { SUPPORT_DENY_TEXT, supportDenyCode, supportErrorText } from '@/lib/support/support-rules';
import { LOCAL_REFUSALS } from './use-support-integrations';
import {
  EMAIL_PROVIDER_TEXT,
  EMAIL_STATUS_TEXT,
  ONBOARDING_STATUS_TEXT,
  OPEN_REQUEST,
  STEP_STATE_TEXT,
  STEP_TEXT,
  WA_REASON_TEXT,
  WA_STATUS_TEXT,
  emailGuidance,
  supportIntegrationsKey,
  type SupportIntegrations,
  type SupportWhatsAppAction,
  type SupportWhatsAppRequest,
} from '@/lib/support/support-integrations-rules';
import type { WhatsAppFailureReason } from '@/lib/whatsapp-onboarding';
import { Card, Section } from '../v2/layout';
import { Btn, Pill } from '../v2/controls';

const when = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleString('sv-SE', { dateStyle: 'medium', timeStyle: 'short' }) : '–';
export function IntegrationsView({ data, companyId, onRefused }: { data: SupportIntegrations; companyId: string; onRefused: (error: unknown) => void }) {
  return <div style={{ display: 'grid', gap: 12 }}>
    <WhatsAppCard data={data} companyId={companyId} onRefused={onRefused} />
    <EmailCard data={data} />
    <OnboardingCard data={data} />
  </div>;
}

function useWhatsAppAction(companyId: string, onRefused: (error: unknown) => void) {
  const run = useServerFn(supportManageWhatsApp);
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (action: SupportWhatsAppAction) => {
    setBusy(true); setError(null);
    try {
      await run({ data: { companyId, action } });
      await queryClient.invalidateQueries({ queryKey: supportIntegrationsKey(companyId) });
      return true;
    } catch (e) {
      const code = supportDenyCode(e);
      if (code && !LOCAL_REFUSALS.has(code)) onRefused(e);
      else setError(code ? supportErrorText(e) : SUPPORT_DENY_TEXT.wa_failed);
      return false;
    } finally { setBusy(false); }
  };
  return { act, busy, error };
}

function WhatsAppCard({ data, companyId, onRefused }: { data: SupportIntegrations; companyId: string; onRefused: (error: unknown) => void }) {
  const wa = data.whatsapp;
  const { act, busy, error } = useWhatsAppAction(companyId, onRefused);
  const open = wa.requests.filter(r => OPEN_REQUEST.includes(r.status));
  return <Card>
    <Section id="support-wa" label="WhatsApp">
      <p className="small">{wa.connected ? <>Ansluten · phone_number_id slutar på {wa.numberTail ?? '–'}</> : 'Inte ansluten'}</p>
      {!wa.actions && <p className="muted small mt8">WhatsApp-anslutning är inte aktiverad, så inget kan ändras här.</p>}
      {wa.requests.length > 0 && <ul className="small mt8" aria-label="WhatsApp-förfrågningar">
        {wa.requests.map(r => <RequestRow key={r.id} request={r} actions={wa.actions} busy={busy} act={act} />)}
      </ul>}
      {wa.actions && <ConnectForm connected={wa.connected} openRequestId={open[0]?.id ?? null} busy={busy} act={act} />}
      {error && <p className="small mt8" role="alert">{error}</p>}
      <p className="muted small mt8">Ändringarna loggas i företagets händelser med ditt namn. Inget meddelande skickas.</p>
    </Section>
  </Card>;
}

type Act = (action: SupportWhatsAppAction) => Promise<boolean>;

function RequestRow({ request, actions, busy, act }: { request: SupportWhatsAppRequest; actions: boolean; busy: boolean; act: Act }) {
  const [panel, setPanel] = useState<null | 'fail' | 'cancel'>(null);
  const [reason, setReason] = useState<WhatsAppFailureReason>('other');
  const [note, setNote] = useState('');
  const isOpen = OPEN_REQUEST.includes(request.status);
  const submit = async () => {
    const n = note.trim() || undefined;
    const ok = await act(panel === 'fail'
      ? { kind: 'failed', requestId: request.id, reason, ...(n ? { note: n } : {}) }
      : { kind: 'cancelled', requestId: request.id, ...(n ? { note: n } : {}) });
    if (ok) { setPanel(null); setNote(''); }
  };
  return <li className="mt8">
    <strong>{request.phone}</strong> · {request.displayName} · <Pill tone={isOpen ? 'wait' : request.status === 'failed' ? 'risk' : request.status === 'connected' ? 'ok' : 'wait'} grey={request.status === 'cancelled'}>{WA_STATUS_TEXT[request.status]}</Pill> · {when(request.createdAt)}
    {request.failureReason && <div className="muted">Orsak: {WA_REASON_TEXT[request.failureReason]}</div>}
    {actions && isOpen && <div className="row wrap gap-3 mt8">
      {request.status === 'requested' && <Btn disabled={busy} onClick={() => void act({ kind: 'in_progress', requestId: request.id })}>Markera som pågår</Btn>}
      <Btn disabled={busy} onClick={() => setPanel(panel === 'fail' ? null : 'fail')}>Misslyckades</Btn>
      <Btn disabled={busy} onClick={() => setPanel(panel === 'cancel' ? null : 'cancel')}>Avsluta förfrågan</Btn>
    </div>}
    {panel && <div className="col gap-3 mt8">
      {panel === 'fail' && <label className="field"><span>Orsak (visas för kunden)</span>
        <select className="input sm" value={reason} disabled={busy} onChange={e => setReason(e.target.value as WhatsAppFailureReason)}>
          {(Object.keys(WA_REASON_TEXT) as WhatsAppFailureReason[]).map(key => <option key={key} value={key}>{WA_REASON_TEXT[key]}</option>)}
        </select></label>}
      <label className="field"><span>Notering för övriga admins (valfri)</span><input className="input sm" maxLength={200} value={note} disabled={busy} onChange={e => setNote(e.target.value)} /></label>
      <div className="row gap-3"><Btn variant="dark" disabled={busy} onClick={() => void submit()}>{panel === 'fail' ? 'Spara som misslyckad' : 'Avsluta förfrågan'}</Btn><Btn disabled={busy} onClick={() => setPanel(null)}>Avbryt</Btn></div>
    </div>}
  </li>;
}

function ConnectForm({ connected, openRequestId, busy, act }: { connected: boolean; openRequestId: string | null; busy: boolean; act: Act }) {
  const [value, setValue] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const valid = /^\d{1,100}$/.test(value);
  const submit = async () => {
    if (await act({ kind: 'connect', phoneNumberId: value, ...(openRequestId ? { requestId: openRequestId } : {}) })) { setValue(''); setConfirmed(false); }
  };
  return <form className="col gap-3 mt12" aria-label={connected ? 'Byt WhatsApp-nummer' : 'Anslut WhatsApp-nummer'} onSubmit={e => { e.preventDefault(); if (valid && confirmed) void submit(); }}>
    <label className="field"><span>{connected ? 'Nytt phone_number_id' : 'phone_number_id'}</span>
      <input className="input" inputMode="numeric" maxLength={100} value={value} disabled={busy} onChange={e => setValue(e.target.value.replace(/\D/g, ''))} /></label>
    <label className="row gap-3 small"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />
      <span>{connected ? 'Jag förstår att inkommande WhatsApp-meddelanden till det nya numret går till det här företaget, och att det gamla numret slutar komma hit.' : 'Jag förstår att inkommande WhatsApp-meddelanden till numret går till det här företaget.'}</span></label>
    <div><Btn variant="dark" type="submit" disabled={busy || !valid || !confirmed}>{connected ? 'Byt nummer' : 'Anslut nummer'}</Btn></div>
  </form>;
}

function EmailCard({ data }: { data: SupportIntegrations }) {
  return <Card>
    <Section id="support-email" label="E-post">
      {data.email.length ? <ul className="small" aria-label="E-postanslutningar">
        {data.email.map(c => <li key={c.email}>
          <strong>{c.email}</strong> · {EMAIL_PROVIDER_TEXT[c.provider] ?? c.provider} · <Pill tone={c.status === 'active' ? 'ok' : c.status === 'expired' ? 'risk' : 'wait'} grey={c.status !== 'active' && c.status !== 'expired'}>{EMAIL_STATUS_TEXT[c.status] ?? 'Okänd status'}</Pill>
          <div className="muted">Senaste händelse: {when(c.lastEventAt)}{c.watchAddress ? ` · Bevakad adress: ${c.watchAddress}` : ''}</div>
        </li>)}
      </ul> : <p className="small">Ingen e-post ansluten.</p>}
      <p className="small mt8">{emailGuidance(data.email)}</p>
      <OwnerList data={data} />
      <p className="muted small mt8">Supportläget kan inte ansluta eller koppla från e-post: inloggningen hos e-postleverantören görs alltid av företagets ägare.</p>
    </Section>
  </Card>;
}

function OwnerList({ data }: { data: SupportIntegrations }) {
  if (!data.owners.length) return <p className="small mt8">Företaget har ingen ägare ännu{data.invitations.some(i => i.role === 'ägare') ? ' (en inbjudan väntar)' : ''}.</p>;
  return <div className="small mt8"><span className="muted">Ägare att kontakta:</span>
    <ul aria-label="Ägare">{data.owners.map((o, i) => <li key={i}>{o.name || '–'} · {o.email || '–'}</li>)}</ul>
  </div>;
}

function OnboardingCard({ data }: { data: SupportIntegrations }) {
  const onb = data.onboarding;
  return <Card>
    <Section id="support-onboarding" label="Onboarding">
      {onb ? <>
        <p className="small">{ONBOARDING_STATUS_TEXT[onb.status] ?? onb.status} · uppdaterad {when(onb.updatedAt)}</p>
        {onb.steps.length > 0 && <ul className="small mt8" aria-label="Steg">{onb.steps.map(s => <li key={s.step}>{STEP_TEXT[s.step] ?? s.step}: {STEP_STATE_TEXT[s.state]}</li>)}</ul>}
      </> : <p className="small">Ingen onboarding för det här företaget.</p>}
      {data.invitations.length > 0 && <div className="small mt8"><span className="muted">Väntande inbjudningar:</span>
        <ul aria-label="Väntande inbjudningar">{data.invitations.map((inv, i) => <li key={i}>{inv.email} · {inv.role} · gäller till {when(inv.expiresAt)}</li>)}</ul>
      </div>}
      <p className="muted small mt8">Onboardingen fortsätts och inbjudningar skickas från Administration, som i dag.</p>
    </Section>
  </Card>;
}
