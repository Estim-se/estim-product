// Customer onboarding wizard (flags ONBOARDING_V2 and VITE_NEW_UI), mobile first. The owner reviews what estim
// prepared; 'Stämmer, nästa' confirms a step through saveOnboardingStep and only 'Godkänn och starta' applies it.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { supabase } from '@/integrations/supabase/client';
import {
  approveOnboarding, dismissOnboarding, prepareOnboardingUpload, removeOnboardingFile,
  resendOnboardingInvitations, saveOnboardingStep, uploadOnboardingFile,
} from '@/lib/onboarding.functions';
import { autoReplyFromDraft, autoReplyToDraft, type FileKind } from '@/lib/onboarding';
import { getWhatsAppStatus } from '@/lib/whatsapp-onboarding.functions';
import { getEmailConnection } from '@/lib/email-client';
import { CUSTOMER_STEPS, customerOnboardingOpen, startStepIndex, type CustomerStepId } from '@/lib/onboarding-customer';
import { electricianMoments } from '@/data/electrician-moments';
import { DOC_TYPES } from '@/lib/documents';
import { ChannelAutoReplyRows } from '../channel-autoreply-settings';
import { LightPriceRow } from '../autoreply-price-row';
import { useLightPriceOffers } from '../use-autoreply-price-settings';
import { lightPricesFromDraft, priceKindsFromDraft, priceKindsToDraft, type PriceKind } from '@/lib/autoreply-price';
import { STATUS_TEXT } from '../whatsapp-admin';
import { WhatsAppOnboardingCard } from '../whatsapp-onboarding-card';
import { EmailChannelCard } from '../email-channel-card';
import { useWorkspace } from '../workspace-provider';
import { Btn, Card, Progress, Sheet, Tile } from './index';
import { CUSTOMER_ONBOARDING_KEY, useCustomerOnboarding } from './use-customer-onboarding';
import { useInviteeNames } from '../use-invitee-names';
import { INVITEE_NAME_HINT } from '@/lib/invitee-name';
import { OnboardingQuoteFields } from '../onboarding-quote-fields';
import { Skeleton } from './scope';
import { useOnboardingQuoteEnabled } from '../use-onboarding-quote-enabled';
import { onboardingQuoteProfile, parseOnboardingQuoteProfile } from '@/lib/onboarding-quote-profile';

type Role = 'ägare' | 'användare';
type Moment = { name: string; unit: string; hours_per_unit: number; material_per_unit_ex_vat: number; [k: string]: unknown };
type Onboarding = NonNullable<ReturnType<typeof useCustomerOnboarding>['onboarding']>;

const rec = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const num = (v: string) => {
  const s = v.replace(',', '.').replace(/\s|kr/g, '');
  if (!s) return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
};
const kr = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? `${v.toLocaleString('sv-SE')} kr` : 'Inte ifyllt');
const validEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

/** A prepared value with 'Ändra' that turns into a field in place. */
function Value({ label, value, children, editing, onEdit, action = 'Ändra' }: { label: string; value: ReactNode; children?: ReactNode; editing?: boolean; onEdit?: () => void; action?: string }) {
  return <Tile className="v2-co-value">
    <div className="min-w-0"><span className="v2-co-label">{label}</span>{editing ? children : <b className="v2-co-text">{value}</b>}</div>
    {onEdit && !editing && <Btn variant="tonal" onClick={onEdit} aria-label={`${action} ${label.toLowerCase()}`}>{action}</Btn>}
  </Tile>;
}

/** startStep: the step asked for in the address (?steg=channels after the mailbox login). */
export function CustomerOnboardingPage({ startStep }: { startStep?: CustomerStepId } = {}) {
  const { enabled, onboarding, loading } = useCustomerOnboarding();
  const workspace = useWorkspace();
  const navigate = useNavigate();
  const toHem = useCallback(() => void navigate({ to: '/' }), [navigate]);
  if (!enabled || workspace.data?.role !== 'ägare') return <div className="v2-page"><Card><p>Det finns ingen uppstart att göra.</p><Link to="/" className="v2-hem-link">Till Hem</Link></Card></div>;
  if (loading) return <div className="v2-page"><Skeleton label="Läser…" shape="page" /></div>;
  if (!onboarding) return <div className="v2-page"><Card><p>Det finns ingen uppstart att göra.</p><Link to="/" className="v2-hem-link">Till Hem</Link></Card></div>;
  if (onboarding.status === 'applied' && onboarding.finishMode === 'customer_approves' && onboarding.invitations?.failed.length) return <InvitationsResult initial={onboarding.invitations} onDone={toHem} />;
  if (onboarding.status === 'applied') return <AppliedSummary onboarding={onboarding} onDone={toHem} />;
  if (!customerOnboardingOpen(onboarding.status)) return <div className="v2-page"><Card><p>estim förbereder fortfarande ert konto.</p></Card></div>;
  return <Wizard onboarding={onboarding} onLeave={toHem} {...(startStep ? { startStep } : {})} />;
}

function useChannelStatus() {
  const client = useQueryClient();
  const wa = useServerFn(getWhatsAppStatus);
  const email = useQuery({ queryKey: ['onboarding-email'], queryFn: () => getEmailConnection(), retry: false, staleTime: 30_000 });
  const whatsapp = useQuery({ queryKey: ['onboarding-whatsapp'], queryFn: () => wa(), retry: false, staleTime: 30_000 });
  const w = whatsapp.data && whatsapp.data.enabled ? whatsapp.data : null;
  return {
    emailConnected: email.data?.status === 'active',
    whatsappStatus: w,
    whatsappText: !w ? 'WhatsApp inte begärt' : w.connected ? 'WhatsApp ansluten' : w.request ? `WhatsApp ${STATUS_TEXT[w.request.status].toLowerCase()}` : 'WhatsApp inte begärt',
    whatsappConnected: Boolean(w?.connected),
    whatsappRequest: w?.request ?? null,
    refreshWhatsApp: () => client.invalidateQueries({ queryKey: ['onboarding-whatsapp'] }),
  };
}

function UploadButton({ label, accept, disabled, onFile }: { label: string; accept: string; disabled: boolean; onFile: (f: File) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return <>
    <input ref={ref} type="file" accept={accept} className="sr-only" tabIndex={-1} aria-hidden="true" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} />
    <Btn variant="tonal" disabled={disabled} onClick={() => ref.current?.click()}>{label}</Btn>
  </>;
}

function FileChips({ files, disabled, onRemove }: { files: { id: string; file_name: string }[]; disabled: boolean; onRemove: (id: string) => void }) {
  if (!files.length) return null;
  return <ul className="v2-ob-chips">{files.map(f => <li key={f.id}>
    <span>{f.file_name}</span>
    <button type="button" className="v2-ob-chip-remove" aria-label={`Ta bort ${f.file_name}`} disabled={disabled} onClick={() => onRemove(f.id)}>×</button>
  </li>)}</ul>;
}

type Invitations = Onboarding['invitations'];

/** The owner's final screen after 'Godkänn och starta': who was invited, and 'Försök igen' for failed invitations. */
function InvitationsResult({ initial, onDone }: { initial: Invitations; onDone: () => void }) {
  const client = useQueryClient();
  const resend = useServerFn(resendOnboardingInvitations);
  const [result, setResult] = useState(initial);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function retry() {
    setBusy(true); setError('');
    try { setResult(await resend()); }
    catch (e) { setError(e instanceof Error ? e.message : 'Det gick inte att skicka.'); }
    finally { setBusy(false); }
  }
  return <div className="v2-co" data-testid="onboarding-invitations">
    <header className="v2-co-head"><h1>Nu är ni igång</h1></header>
    <div className="v2-co-body">
      <Card><p>Företaget, priserna och reglerna är aktiva.</p></Card>
      {error && <p className="v2-ob-error" role="alert">{error}</p>}
      {result.sent.length > 0 && <Card><h2 className="v2-co-h2">Inbjudna</h2><div className="v2-tiles">{result.sent.map(e => <Tile key={e} className="v2-co-value"><span className="v2-co-text">{e}</span><span className="v2-co-muted">Inbjudan skickad</span></Tile>)}</div></Card>}
      {result.failed.length > 0 && <Card><h2 className="v2-co-h2">Kunde inte bjudas in</h2><div className="v2-tiles">{result.failed.map(f => <Tile key={f.email} className="v2-co-value"><div className="min-w-0"><span className="v2-co-text">{f.email}</span><span className="v2-co-muted">{f.error}</span></div></Tile>)}</div>
        <div className="v2-co-actions"><Btn variant="tonal" disabled={busy} onClick={() => void retry()}>Försök igen</Btn></div></Card>}
      <Btn variant="primary" disabled={busy} onClick={() => void client.invalidateQueries({ queryKey: [CUSTOMER_ONBOARDING_KEY] }).finally(onDone)}>Till Hem</Btn>
    </div>
  </div>;
}

/** Applied by estim on the phone: a short summary with what is left for the owner. */
function AppliedSummary({ onboarding, onDone }: { onboarding: Onboarding; onDone: () => void }) {
  const client = useQueryClient();
  const dismiss = useServerFn(dismissOnboarding);
  const channels = useChannelStatus();
  const [busy, setBusy] = useState(false);
  const show = onboarding.finishMode === 'approved_on_phone' && !onboarding.dismissed;
  useEffect(() => { if (!show) onDone(); }, [show, onDone]);
  if (!show) return null;
  return <div className="v2-co">
    <header className="v2-co-head"><h1>Allt är uppsatt av estim</h1></header>
    <div className="v2-co-body">
      <Card><p>Företaget, priserna och reglerna är aktiva. Du har godkänt uppsättningen i telefon.</p></Card>
      {!channels.emailConnected && <Card><div className="v2-tiles"><Tile className="v2-co-value"><span className="v2-co-text">E-post inte ansluten</span><Link to="/kanaler" className="v2-btn v2-btn-tonal">Anslut</Link></Tile></div></Card>}
      <Btn variant="primary" disabled={busy} onClick={() => { setBusy(true); void dismiss().catch(() => undefined).then(() => client.invalidateQueries({ queryKey: [CUSTOMER_ONBOARDING_KEY] })).finally(onDone); }}>Ser bra ut</Btn>
    </div>
  </div>;
}

function Wizard({ onboarding, onLeave, startStep }: { onboarding: Onboarding; onLeave: () => void; startStep?: CustomerStepId }) {
  const client = useQueryClient();
  const save = useServerFn(saveOnboardingStep), dismiss = useServerFn(dismissOnboarding), approve = useServerFn(approveOnboarding);
  const prepareUpload = useServerFn(prepareOnboardingUpload), confirmUpload = useServerFn(uploadOnboardingFile), removeFileFn = useServerFn(removeOnboardingFile);
  const steps = rec(onboarding.steps);
  const [index, setIndex] = useState(() => startStepIndex(steps, startStep));
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const pending = useRef<() => Promise<void>>(async () => undefined);
  const approving = useRef(false);
  const [invited, setInvited] = useState<Invitations | null>(null);
  const step = CUSTOMER_STEPS[index]!;
  const channels = useChannelStatus();
  useEffect(() => { window.scrollTo?.(0, 0); }, [index]);
  useEffect(() => {
    if (step.id === 'review') {
      void client.invalidateQueries({ queryKey: ['onboarding-email'] });
      void client.invalidateQueries({ queryKey: ['onboarding-whatsapp'] });
    }
  }, [step.id, client]);

  async function run(fn: () => Promise<void>) {
    setBusy(true); setError('');
    try { await fn(); return true; } catch (e) { setError(e instanceof Error ? e.message : 'Det gick inte att spara.'); return false; } finally { setBusy(false); }
  }
  const refresh = () => client.invalidateQueries({ queryKey: [CUSTOMER_ONBOARDING_KEY] });
  const uploadFile = (kind: FileKind, file: File, docType?: string) => void run(async () => {
    const base = { kind, fileName: file.name.slice(0, 200), ...(docType ? { docType: docType as 'fskatt' } : {}) };
    const p = await prepareUpload({ data: { ...base, type: file.type, size: file.size } });
    const up = await supabase.storage.from(p.bucket).uploadToSignedUrl(p.path, p.token, file, { contentType: file.type });
    if (up.error) throw new Error('Filen kunde inte laddas upp.');
    await confirmUpload({ data: { ...base, uploadId: p.uploadId } });
    await refresh();
  });
  const removeFile = (fileId: string) => void run(async () => {
    await removeFileFn({ data: { fileId } });
    await refresh();
  });
  const next = () => void run(async () => {
    await pending.current();
    await client.invalidateQueries({ queryKey: [CUSTOMER_ONBOARDING_KEY] });
    setIndex(i => Math.min(CUSTOMER_STEPS.length - 1, i + 1));
  });
  const later = () => void run(async () => { await dismiss(); await client.invalidateQueries({ queryKey: [CUSTOMER_ONBOARDING_KEY] }); onLeave(); });
  const start = () => void run(async () => {
    if (approving.current) return;
    approving.current = true;
    let result: Invitations;
    try { result = await approve(); } catch (e) { approving.current = false; throw e; }
    // The list is refreshed when the owner leaves the result screen, so it stays visible until then.
    setInvited(result);
  });
  const saveStep = (key: string, values: unknown) => save({ data: { step: key, values } }).then(() => undefined);
  const register = (fn: () => Promise<void>) => { pending.current = fn; };
  const goTo = (id: CustomerStepId) => setIndex(CUSTOMER_STEPS.findIndex(s => s.id === id));
  if (invited) return <InvitationsResult initial={invited} onDone={onLeave} />;

  return <div className="v2-co" data-testid="customer-onboarding">
    <header className="v2-co-head">
      <div className="v2-co-head-row"><span className="v2-co-count">Steg {index + 1} av {CUSTOMER_STEPS.length}</span><Btn variant="dark" disabled={busy} onClick={later}>Gör klart senare</Btn></div>
      <Progress done={index + 1} total={CUSTOMER_STEPS.length} label={`Steg ${index + 1} av ${CUSTOMER_STEPS.length}`} />
      <h1>{step.title}</h1>
    </header>
    <div className="v2-co-body">
      {error && <p className="v2-ob-error" role="alert">{error}</p>}
      <StepView key={step.id} id={step.id} onboarding={onboarding} busy={busy} register={register} saveStep={saveStep} uploadFile={uploadFile} removeFile={removeFile} channels={channels} goTo={goTo} />
    </div>
    <footer className="v2-co-foot">
      <Btn variant="tonal" disabled={busy || index === 0} onClick={() => setIndex(i => Math.max(0, i - 1))}>Tillbaka</Btn>
      {step.id === 'review'
        ? <Btn variant="primary" disabled={busy} onClick={start}>Godkänn och starta</Btn>
        : <Btn variant="primary" disabled={busy} onClick={next}>{index === 0 ? 'Sätt igång' : 'Stämmer, nästa'}</Btn>}
    </footer>
  </div>;
}

interface ViewProps {
  onboarding: Onboarding; busy: boolean; register: (fn: () => Promise<void>) => void; saveStep: (key: string, values: unknown) => Promise<void>;
  uploadFile: (kind: FileKind, file: File, docType?: string) => void;
  removeFile: (fileId: string) => void;
  channels: ReturnType<typeof useChannelStatus>; goTo: (id: CustomerStepId) => void;
}

function StepView(props: ViewProps & { id: CustomerStepId }) {
  props.register(async () => undefined);
  switch (props.id) {
    case 'welcome': return <Welcome />;
    case 'company': return <CompanyView {...props} />;
    case 'team': return <TeamView {...props} />;
    case 'prices': return <PricesView {...props} />;
    case 'documents': return <DocumentsView {...props} />;
    case 'channels': return <ChannelsView {...props} />;
    case 'ai': return <AiView {...props} />;
    case 'review': return <Review {...props} />;
  }
}

function Welcome() {
  const workspace = useWorkspace();
  const first = workspace.data?.profile?.display_name?.trim().split(/\s+/)[0];
  return <Card>
    <h2 className="v2-co-h2">{first ? `Välkommen ${first}!` : 'Välkommen!'}</h2>
    <p className="v2-co-big">Gå igenom stegen och ändra felaktigheter eller gör tillägg.</p>
    <p className="v2-co-muted">Det tar ungefär 5 minuter. Inget blir aktivt förrän du godkänner.</p>
  </Card>;
}

function CompanyView({ onboarding, busy, register, saveStep, uploadFile, removeFile }: ViewProps) {
  const workspace = useWorkspace();
  const d = rec(rec(onboarding.draft)['company']);
  const [signature, setSignature] = useState(String(d['signature'] ?? '')), [reply, setReply] = useState(String(d['reply_to_email'] ?? ''));
  const quoteEnabled = useOnboardingQuoteEnabled();
  const [profile, setProfile] = useState(() => onboardingQuoteProfile(d['quote_profile']));
  const [edit, setEdit] = useState<string | null>(null);
  register(async () => {
    const trimmed = reply.trim();
    if (trimmed && !validEmail(trimmed)) throw new Error('Ange en giltig e-postadress för offerter.');
    await saveStep('company', { signature, reply_to_email: trimmed, ...(quoteEnabled ? { quote_profile: parseOnboardingQuoteProfile(profile) } : d['quote_profile'] ? { quote_profile: d['quote_profile'] } : {}) });
  });
  const logos = onboarding.files.filter(f => f.kind === 'logo');
  return <><Card><div className="v2-tiles">
    <Value label="Företagsnamn" value={workspace.data?.company?.name ?? ''} />
    <Value label="Signatur" value={signature || 'Inte ifylld'} editing={edit === 'signature'} onEdit={() => setEdit('signature')}><textarea className="v2-input v2-ob-text" aria-label="Signatur" rows={4} maxLength={2000} value={signature} onChange={e => setSignature(e.target.value)} /></Value>
    <Tile className="v2-co-files-tile">
      <span className="v2-co-label">Logga</span>
      {logos.length > 0
        ? <FileChips files={logos} disabled={busy} onRemove={removeFile} />
        : <b className="v2-co-text">Ingen logga</b>}
      <div><UploadButton label="Ladda upp logga" accept="image/png,image/jpeg,image/webp" disabled={busy} onFile={f => uploadFile('logo', f)} /></div>
    </Tile>
  </div></Card>
    <Card><h2 className="v2-co-h2">Offertuppgifter (valfritt)</h2>
      <div className="v2-tiles"><Value label="E-post på offerter" value={reply || 'Inte ifyllt'} editing={edit === 'reply'} onEdit={() => setEdit('reply')}><input className="v2-input" aria-label="E-post på offerter" type="email" maxLength={254} value={reply} onChange={e => setReply(e.target.value)} /></Value></div>
      {quoteEnabled && <OnboardingQuoteFields value={profile} onChange={setProfile} disabled={busy} />}
    </Card>
  </>;
}

type Person = { email: string; role: Role; name?: string };

function TeamView({ onboarding, register, saveStep }: ViewProps) {
  const withNames = useInviteeNames();
  const [team, setTeam] = useState<Person[]>((rec(onboarding.draft)['team'] as Person[] | undefined) ?? []);
  const [edit, setEdit] = useState<number | null>(null);
  register(async () => {
    const nonEmpty = team.filter(m => m.email.trim());
    const bad = nonEmpty.find(m => !validEmail(m.email));
    if (bad) throw new Error(`Ange en giltig e-postadress (${bad.email.trim()}).`);
    // A typed name (flag INVITEE_NAMES) is filled in when the person creates the account; blank names are left out.
    await saveStep('team', nonEmpty.map(m => ({ email: m.email.trim(), role: m.role, ...(withNames && m.name?.trim() ? { name: m.name.trim() } : {}) })));
  });
  return <Card><div className="v2-tiles">
    {team.map((m, i) => <Value key={i} label={m.role === 'ägare' ? 'Ägare' : 'Användare'} value={(withNames && m.name?.trim() ? `${m.name.trim()} · ` : '') + (m.email || 'Ny person')} editing={edit === i} onEdit={() => setEdit(i)}>
      <div className="v2-co-edit">
        {withNames && <input className="v2-input" aria-label={`Namn för ${m.email || 'ny person'} (valfritt)`} placeholder="Namn (valfritt)" maxLength={100} autoComplete="off" value={m.name ?? ''} onChange={e => setTeam(t => t.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />}
        <input className="v2-input" aria-label={`E-post för ${m.email || 'ny person'}`} type="email" placeholder="namn@foretag.se" value={m.email} onChange={e => setTeam(t => t.map((x, j) => j === i ? { ...x, email: e.target.value } : x))} />
        <select className="v2-input" aria-label={`Roll för ${m.email || 'ny person'}`} value={m.role} onChange={e => setTeam(t => t.map((x, j) => j === i ? { ...x, role: e.target.value as Role } : x))}><option value="användare">Användare</option><option value="ägare">Ägare</option></select>
        {team.length > 1 && <div><Btn variant="tonal" onClick={() => { setTeam(t => t.filter((_, j) => j !== i)); setEdit(null); }}>Ta bort</Btn></div>}
      </div>
    </Value>)}
    {!team.length && <p className="v2-co-muted">Inga fler personer är förberedda.</p>}
  </div>
  <div className="v2-co-actions"><Btn variant="tonal" onClick={() => { setTeam(t => [...t, { email: '', role: 'användare' }]); setEdit(team.length); }}>Lägg till person</Btn></div>
  <p className="v2-co-muted">Nya personer får ett inbjudningsmejl när du godkänner.</p>
  {withNames && <p className="v2-co-muted">{INVITEE_NAME_HINT}</p>}
  </Card>;
}

function PricesView({ onboarding, busy, register, saveStep, uploadFile, removeFile }: ViewProps) {
  const draft = rec(onboarding.draft), p = rec(draft['prices']);
  const [rate, setRate] = useState(p['hourly_rate_ex_vat'] === undefined ? '' : String(p['hourly_rate_ex_vat']));
  const [travel, setTravel] = useState(p['travel_fee'] === undefined ? '' : String(p['travel_fee']));
  const [moments, setMoments] = useState<Moment[]>((draft['moments'] as Moment[] | undefined) ?? []);
  const [edit, setEdit] = useState<string | null>(null), [all, setAll] = useState(false), [touched, setTouched] = useState(false);
  register(async () => {
    const r = num(rate), t = num(travel);
    if (!(r >= 0) || !(t >= 0)) throw new Error('Fyll i timpris och framkörning.');
    await saveStep('prices', { hourly_rate_ex_vat: r, travel_fee: t });
    if (touched || draft['moments']) await saveStep('moments', moments.filter(m => m.name.trim()).map(({ name, unit, hours_per_unit, material_per_unit_ex_vat }) => ({ name: name.trim(), unit: unit || 'st', hours_per_unit, material_per_unit_ex_vat })));
  });
  const files = onboarding.files.filter(f => f.kind === 'price_file');
  const editM = (i: number, patch: Partial<Moment>) => { setTouched(true); setMoments(ms => ms.map((m, j) => j === i ? { ...m, ...patch } : m)); };
  const addBlank = () => { setTouched(true); setMoments(ms => [...ms, { name: '', unit: 'st', hours_per_unit: 0, material_per_unit_ex_vat: 0 }]); };
  const existingNames = new Set(moments.map(m => m.name.trim().toLowerCase()));
  const missingDefaults = electricianMoments.filter(m => !existingNames.has(m.name.trim().toLowerCase()));
  const addDefaults = () => {
    if (!missingDefaults.length) return;
    setTouched(true);
    setMoments(ms => [...ms, ...missingDefaults.map(({ name, unit, hours_per_unit, material_per_unit_ex_vat }) => ({ name, unit, hours_per_unit, material_per_unit_ex_vat }))]);
  };
  return <>
    <Card><div className="v2-tiles">
      <Value label="Timpris exkl. moms" value={kr(num(rate))} editing={edit === 'rate'} onEdit={() => setEdit('rate')}><input className="v2-input" aria-label="Timpris exkl. moms" inputMode="decimal" value={rate} onChange={e => setRate(e.target.value)} /></Value>
      <Value label="Framkörning" value={kr(num(travel))} editing={edit === 'travel'} onEdit={() => setEdit('travel')}><input className="v2-input" aria-label="Framkörning" inputMode="decimal" value={travel} onChange={e => setTravel(e.target.value)} /></Value>
      <Value label="Arbetsmoment" value={moments.length ? `${moments.length} st, till exempel ${moments[0]!.name.toLowerCase()}` : 'Inga förberedda'} action={moments.length ? 'Visa' : 'Lägg till'} onEdit={() => setAll(true)} />
    </div></Card>
    <Sheet open={all} onOpenChange={setAll} title="Arbetsmoment" description="Ändra det som inte stämmer. Sparas med Stämmer, nästa.">
      {moments.length === 0 && <p className="v2-co-muted">Inga arbetsmoment tillagda ännu.</p>}
      <div className="v2-tiles">{moments.map((m, i) => <Tile key={i} className="v2-ob-moment">
        <input className="v2-input" aria-label={`Namn moment ${i + 1}`} value={m.name} onChange={e => editM(i, { name: e.target.value })} />
        <input className="v2-input" aria-label={`Timmar moment ${i + 1}`} inputMode="decimal" value={m.hours_per_unit} onChange={e => editM(i, { hours_per_unit: Number(e.target.value.replace(',', '.')) || 0 })} />
        <input className="v2-input" aria-label={`Material moment ${i + 1}`} inputMode="decimal" value={m.material_per_unit_ex_vat} onChange={e => editM(i, { material_per_unit_ex_vat: Number(e.target.value.replace(',', '.')) || 0 })} />
        <Btn variant="tonal" icon="x" aria-label={`Ta bort moment ${i + 1}`} onClick={() => { setTouched(true); setMoments(ms => ms.filter((_, j) => j !== i)); }} />
      </Tile>)}</div>
      <div className="v2-co-actions">
        <Btn variant="tonal" onClick={addBlank}>Lägg till moment</Btn>
        {missingDefaults.length > 0 && <Btn variant="tonal" onClick={addDefaults}>Lägg till standardmoment</Btn>}
      </div>
    </Sheet>
    <Card>
      <h2 className="v2-co-h2">{files.length > 0 ? `${files.length} ${files.length === 1 ? 'fil' : 'filer'} att granska` : 'Gamla fakturor och offerter'}</h2>
      <div className="v2-co-files-body">
        <FileChips files={files} disabled={busy} onRemove={removeFile} />
        <div><UploadButton label="Ladda upp filer" accept="application/pdf,image/png,image/jpeg" disabled={busy} onFile={f => uploadFile('price_file', f)} /></div>
        <p className="v2-co-muted">Efter start kan du granska priserna från filerna under Inställningar, Priser. Inget hamnar i prislistan utan ditt ja.</p>
      </div>
    </Card>
  </>;
}

function DocumentsView({ onboarding, busy, uploadFile, removeFile }: ViewProps) {
  const [type, setType] = useState('fskatt');
  const docs = onboarding.files.filter(f => f.kind === 'document');
  const label = (id: string | null) => DOC_TYPES.find(d => d.id === id)?.label ?? 'Dokument';
  return <Card>
    <div className="v2-co-files-body">
      {docs.length > 0
        ? <div className="v2-tiles">{docs.map(f => <Tile key={f.id} className="v2-ob-doc-row">
            <span className="truncate">{f.file_name}</span>
            <span className="v2-ob-muted">{label(f.doc_type)}</span>
            <Btn variant="tonal" icon="x" aria-label={`Ta bort ${f.file_name}`} disabled={busy} onClick={() => removeFile(f.id)} />
          </Tile>)}</div>
        : <p className="v2-co-muted">Lägg till F-skatt, försäkring eller certifikat som estim kan skicka till kunder. Du kan också lägga till dem i inställningarna efter start.</p>}
      <div className="v2-co-doc-upload">
        <label className="v2-ob-field"><span className="v2-ob-label">Dokumenttyp</span><select className="v2-input" value={type} disabled={busy} onChange={e => setType(e.target.value)}>{DOC_TYPES.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}</select></label>
        <div><UploadButton label="Ladda upp dokument" accept="application/pdf,image/png,image/jpeg,image/webp" disabled={busy} onFile={f => uploadFile('document', f, type)} /></div>
      </div>
    </div>
  </Card>;
}

function ChannelsView({ channels }: ViewProps) {
  return <>
    <div className="v2-restyle"><EmailChannelCard isOwner returnTo="onboarding" /></div>
    {channels.whatsappStatus
      ? <div className="v2-restyle"><WhatsAppOnboardingCard status={channels.whatsappStatus} isOwner onChanged={channels.refreshWhatsApp} /></div>
      : <Card><div className="v2-tiles"><Tile className="v2-co-channel-row">
          <b className="v2-co-text">WhatsApp</b>
          <span className="v2-co-muted">{channels.whatsappRequest ? `${channels.whatsappRequest.phone} · ${channels.whatsappText.replace(/^WhatsApp /, '')}` : 'Inte begärt'}</span>
        </Tile></div></Card>}
  </>;
}

function AiView({ onboarding, register, saveStep, channels }: ViewProps) {
  const aiDraft = rec(rec(onboarding.draft)['ai']);
  const showWhatsApp = channels.whatsappConnected || Boolean(channels.whatsappRequest);
  const [send, setSend] = useState(Boolean(aiDraft['send_documents']));
  const [whatsapp, setWhatsapp] = useState(() => autoReplyFromDraft('whatsapp', aiDraft['whatsapp']));
  const [email, setEmail] = useState(() => autoReplyFromDraft('email', aiDraft['email']));
  // Light prices (flag AUTOREPLY_LIGHT_PRICES): staged with the step and written when the owner approves.
  const { offer: offerPrices, kinds: offerKinds } = useLightPriceOffers();
  const [prices, setPrices] = useState(() => lightPricesFromDraft(aiDraft['light_prices']));
  const [kinds, setKinds] = useState(() => priceKindsFromDraft(aiDraft['price_kinds']));
  const kindProps = (c: 'whatsapp' | 'email') => offerKinds ? { kind: kinds[c], onKind: (key: keyof PriceKind) => { setKinds(k => ({ ...k, [c]: { ...k[c], [key]: !k[c][key] } })); } } : {};
  register(() => saveStep('ai', {
    send_documents: send,
    ...(showWhatsApp ? { whatsapp: autoReplyToDraft(whatsapp) } : {}),
    email: autoReplyToDraft(email),
    ...(offerPrices ? { light_prices: showWhatsApp ? prices : { email: prices.email } } : {}),
    ...(offerPrices && offerKinds ? { price_kinds: priceKindsToDraft(kinds, showWhatsApp ? ['whatsapp', 'email'] : ['email']) } : {}),
  }));
  return <>
    <Card><div className="v2-tiles">
      <Tile className="v2-co-value"><label className="v2-ob-check"><input type="checkbox" checked={send} onChange={e => setSend(e.target.checked)} /><span>AI får bifoga dokument ur biblioteket (WhatsApp och mejl)</span></label><span className="v2-co-muted">Du kan ställa in det per kanal senare</span></Tile>
    </div></Card>
    {showWhatsApp && <Card><section className="v2-ob-autoreply" aria-label="AI svarar själv på WhatsApp">
      <h2 className="v2-co-h2">WhatsApp</h2>
      <ChannelAutoReplyRows setting={whatsapp} isOwner onChange={setWhatsapp} />
      {offerPrices && whatsapp.mode !== 'off' && <LightPriceRow channel="whatsapp" {...kindProps('whatsapp')} checked={prices.whatsapp} disabled={false} onToggle={() => setPrices(p => ({ ...p, whatsapp: !p.whatsapp }))} />}
    </section></Card>}
    <Card><section className="v2-ob-autoreply" aria-label="AI svarar själv på mejl">
      <h2 className="v2-co-h2">Mejl</h2>
      <ChannelAutoReplyRows setting={email} isOwner onChange={setEmail} />
      {offerPrices && email.mode !== 'off' && <LightPriceRow channel="email" {...kindProps('email')} checked={prices.email} disabled={false} onToggle={() => setPrices(p => ({ ...p, email: !p.email }))} />}
    </section></Card>
    <p className="v2-co-muted">Inställningarna aktiveras först när du godkänner. Du kan ändra dem när som helst under Inställningar → AI-inställningar.</p>
  </>;
}

function Review({ onboarding, channels, goTo }: ViewProps) {
  const steps = rec(onboarding.steps);
  const ok = (k: string) => (rec(steps[k])['status'] === 'confirmed');
  const rows: [boolean, string, CustomerStepId, string][] = [
    [ok('company') && ok('team'), 'Företaget och team', ok('company') ? 'team' : 'company', 'Gå till steget'],
    [ok('prices'), 'Priser och dokument', 'prices', 'Gå till steget'],
    [ok('ai'), 'Vad estim får göra', 'ai', 'Gå till steget'],
    [channels.whatsappConnected, channels.whatsappText, 'channels', 'Visa'],
    [channels.emailConnected, channels.emailConnected ? 'E-post ansluten' : 'E-post inte ansluten', 'channels', 'Anslut'],
  ];
  return <>
    <Card><div className="v2-tiles">{rows.map(([done, text, id, action]) => <Tile key={text} className="v2-co-value">
      <span className="v2-co-check"><span className="v2-ob-dot" data-on={done} aria-hidden="true">{done ? '✓' : '!'}</span>{text}</span>
      {!done && <Btn variant="tonal" aria-label={`${action}: ${text}`} onClick={() => goTo(id)}>{action}</Btn>}
    </Tile>)}</div></Card>
    <p className="v2-co-muted">Du kan ansluta e-posten senare. Allt kan ändras i inställningarna efter start.</p>
  </>;
}
