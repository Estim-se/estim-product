// Admin onboarding wizard (flags ONBOARDING_V2 and VITE_NEW_UI). Every write goes through the admin onboarding
// server functions; nothing here goes live until the customer approves or the admin records a phone approval.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { supabase } from '@/integrations/supabase/client';
import {
  adminApplyApprovedOnPhone, adminCleanupOnboardingUploads, adminGetOnboarding, adminMarkOnboardingStep, adminPrepareOnboardingUpload,
  adminRemoveOnboardingFile, adminRequestOnboardingWhatsApp, adminSaveOnboardingAdmin, adminSaveOnboardingStep, adminSendToCustomer,
  adminStartOnboarding, adminUploadOnboardingFile,
} from '@/lib/onboarding.functions';
import { autoReplyFromDraft, autoReplyToDraft, type MarkableStepKey } from '@/lib/onboarding';
import { stepState, wizardSteps, type StepState, type WizardStepId } from '@/lib/onboarding-wizard';
import { anbudVisible } from '@/lib/anbud-flag';
import { useWorkspace } from './workspace-provider';
import { electricianMoments } from '@/data/electrician-moments';
import { DOC_TYPES } from '@/lib/documents';
import * as Dialog from '@radix-ui/react-dialog';
import { Btn, Card, Progress, Sheet, Tile } from './v2';
import { ChannelAutoReplyRows } from './channel-autoreply-settings';
import { LightPriceRow } from './autoreply-price-row';
import { useLightPriceOffers } from './use-autoreply-price-settings';
import { lightPricesFromDraft, priceKindsFromDraft, priceKindsToDraft, type PriceKind } from '@/lib/autoreply-price';
import { STATUS_TEXT, useWhatsAppAdmin } from './whatsapp-admin';
import type { WhatsAppRequestStatus } from '@/lib/whatsapp-onboarding';
import { useInviteeNames } from './use-invitee-names';
import { INVITEE_NAME_HINT, OWNER_NAME_HINT, OWNER_NAME_MISSING } from '@/lib/invitee-name';
import { OnboardingQuoteFields } from './onboarding-quote-fields';
import { Skeleton } from './v2/scope';
import { useOnboardingQuoteEnabled } from './use-onboarding-quote-enabled';
import { onboardingQuoteProfile, parseOnboardingQuoteProfile } from '@/lib/onboarding-quote-profile';

type Role = 'ägare' | 'användare';
type Person = { email: string; role: Role; name?: string };
type Moment = { name: string; unit: string; hours_per_unit: number; material_per_unit_ex_vat: number };
type Loaded = Awaited<ReturnType<typeof adminGetOnboarding>>;
type Kind = 'logo' | 'document' | 'price_file';

const num = (v: string) => { const n = Number(v.replace(',', '.').replace(/\s|kr/g, '')); return Number.isFinite(n) ? n : 0; };
const rec = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const time = () => new Date().toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return <label className="v2-ob-field"><span className="v2-ob-label">{label}</span>{children}{hint && <span className="v2-ob-hint">{hint}</span>}</label>;
}

function StepMark({ index, state, current }: { index: number; state: StepState; current: boolean }) {
  const done = !current && (state === 'Förberett' || state === 'Bekräftat av kunden');
  return <span className="v2-ob-mark" data-on={current || done} aria-hidden="true">{done ? '✓' : index + 1}</span>;
}

/** A navigation held back by the router until the admin answers the unsaved-changes question. */
export interface HeldNavigation { proceed: () => void; reset: () => void }

/** The wizard; without companyId step 1 creates the company (no invitations are sent until the last step).
 * Edits count as unsaved until 'Spara och fortsätt'; leaving the step asks first (no autosave). */
export function OnboardingAdminWizard({ companyId: initialId, onClose, onDirtyChange, held }: {
  companyId?: string | undefined; onClose: () => void; onDirtyChange?: (dirty: boolean) => void; held?: HeldNavigation | null;
}) {
  const [companyId, setCompanyId] = useState(initialId);
  const get = useServerFn(adminGetOnboarding), cleanup = useServerFn(adminCleanupOnboardingUploads);
  const mark = useServerFn(adminMarkOnboardingStep);
  const sendToCustomer = useServerFn(adminSendToCustomer), approveOnPhone = useServerFn(adminApplyApprovedOnPhone);
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['onboarding-admin', companyId], queryFn: () => get({ data: { companyId: companyId! } }), enabled: Boolean(companyId), retry: false });
  const [index, setIndex] = useState(0), [busy, setBusy] = useState(false), [error, setError] = useState(''), [saved, setSaved] = useState('');
  const [doneMode, setDoneMode] = useState<'customer' | 'phone'>('customer'), [doneNote, setDoneNote] = useState('');
  const [doneResult, setDoneResult] = useState<null | { kind: 'customer' | 'phone'; sent: string[] }>(null);
  const save = useRef<() => Promise<void>>(async () => undefined);
  const [dirty, setDirtyState] = useState(false), [stepKey, setStepKey] = useState(0);
  const [ask, setAsk] = useState<null | { go: (saved?: boolean) => void; cancel?: () => void }>(null);
  const setDirty = (v: boolean) => { setDirtyState(v); onDirtyChange?.(v); };
  // Closing or reloading the tab uses the browser's own prompt.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const heldRef = useRef(held); heldRef.current = held;
  const isHeld = Boolean(held);
  useEffect(() => {
    if (isHeld) setAsk({ go: () => heldRef.current?.proceed(), cancel: () => heldRef.current?.reset() });
  }, [isHeld]);
  /** Runs a step change at once when nothing is unsaved, otherwise asks first. */
  const leave = (go: (saved?: boolean) => void) => { if (dirty) setAsk({ go }); else go(false); };
  const discardAnd = (go: (saved?: boolean) => void) => { setDirty(false); setStepKey(k => k + 1); go(false); };

  // Uploads that were never registered are removed when the wizard opens and closes.
  useEffect(() => {
    if (!companyId) return;
    void cleanup({ data: { companyId } }).catch(() => undefined);
    return () => { void cleanup({ data: { companyId } }).catch(() => undefined); };
  }, [companyId, cleanup]);

  const data = query.data;
  const steps = rec(data?.steps);
  const extra = { files: data?.files ?? [], whatsapp: data?.whatsapp ?? null };
  // The optional Anbud step and its summary line are shown only when the server flag ANBUD_ENABLED is on.
  const anbud = anbudVisible(useWorkspace());
  const shownSteps = wizardSteps(anbud);
  const step = shownSteps[index]!;
  const applied = data?.status === 'applied';

  async function run(fn: () => Promise<void>, advance: boolean) {
    setBusy(true); setError('');
    try {
      await fn();
      setSaved(time());
      if (companyId) await client.invalidateQueries({ queryKey: ['onboarding-admin'] });
      if (advance) setIndex(i => Math.min(shownSteps.length - 1, i + 1));
      return true;
    } catch (e) { setError(e instanceof Error ? e.message : 'Det gick inte att spara.'); return false; }
    finally { setBusy(false); }
  }
  const refresh = () => client.invalidateQueries({ queryKey: ['onboarding-admin'] });

  const title = data?.companyName ? `Nytt företag: ${data.companyName}` : 'Nytt företag';
  const loading = Boolean(companyId) && query.isPending;
  const markDirty = () => setDirty(true);
  const markStep = (key: MarkableStepKey, status: 'prepared' | 'skipped') =>
    mark({ data: { companyId: companyId!, step: key, status } }).then(() => undefined);

  const skipStep = () => {
    const currentState = stepState(step, steps, extra);
    const shouldMarkSkipped = !applied && Boolean(companyId) && Boolean(step.key) && currentState === 'Inte påbörjat';
    leave(wasSaved => {
      if (!wasSaved && shouldMarkSkipped && step.key) {
        void run(() => markStep(step.key!, 'skipped'), true);
      } else {
        setIndex(i => i + 1);
      }
    });
  };

  const sentToCustomer = data?.status === 'ready_for_customer' || data?.status === 'in_progress' || doneResult?.kind === 'customer';
  const canSubmitDone = doneMode === 'customer' || doneNote.trim().length > 0;
  const submitDone = () => void run(async () => {
    if (doneMode === 'customer') {
      const res = await sendToCustomer({ data: { companyId: companyId! } });
      setDoneResult({ kind: 'customer', sent: res?.sent ?? [] });
    } else {
      const res = await approveOnPhone({ data: { companyId: companyId!, note: doneNote.trim() } });
      setDoneResult({ kind: 'phone', sent: res?.sent ?? [] });
    }
    setDirty(false);
  }, false);

  const stepProps = {
    data, busy, applied, companyId, setCompanyId,
    register: (fn: () => Promise<void>) => { save.current = fn; },
    refresh, run, anbud, markDirty, markStep,
    doneMode, setDoneMode, doneNote, setDoneNote, doneResult, sentToCustomer,
  };

  return <div className="ui-v2 v2-ob" data-testid="onboarding-wizard">
    <header className="v2-ob-top">
      <span className="v2-ob-crumb"><span className="v2-ob-crumb-muted">Administration</span><span aria-hidden="true">/</span><b className="truncate">{title}</b></span>
      <span className="v2-ob-top-actions">{saved && <span className="v2-ob-saved">Sparat {saved}</span>}<Btn variant="dark" disabled={busy} onClick={() => { void (async () => { if (!applied && companyId && await run(async () => { await save.current(); setDirty(false); }, false)) onClose(); else if (!companyId || applied) onClose(); })(); }}>Spara och stäng</Btn></span>
    </header>
    <div className="v2-ob-mobile-progress"><Progress done={index + 1} total={shownSteps.length} label={`Steg ${index + 1} av ${shownSteps.length}`} /></div>
    <div className="v2-ob-body">
      <Card as="div" className="v2-ob-steps">
        <nav aria-label="Steg"><ol>{shownSteps.map((s, i) => {
          const state = stepState(s, steps, extra), current = i === index;
          return <li key={s.id}><button type="button" className="v2-ob-step" aria-current={current ? 'step' : undefined} disabled={!companyId && i > 0} onClick={() => leave(() => setIndex(i))}>
            <StepMark index={i} state={state} current={current} />
            <span className="min-w-0"><b>{s.title}</b><small>{current && state === 'Inte påbörjat' ? 'Pågår' : state}</small></span>
          </button></li>;
        })}</ol></nav>
      </Card>
      <Card as="article" className="v2-ob-main" aria-labelledby="ob-step-title">
        <p className="v2-ob-count">Steg {index + 1} av {shownSteps.length}</p>
        <h1 id="ob-step-title">{step.title}</h1>
        <p className="v2-ob-lead">{step.lead}</p>
        {step.adminOnly && <p className="v2-ob-internal" role="note">Visas aldrig för kunden</p>}
        {applied && step.id !== 'internal' && step.id !== 'channels' && <p className="v2-ob-warn" role="note">Onboardingen är tillämpad. Bara uppgifterna under Endast för estim kan ändras.</p>}
        {error && <p className="v2-ob-error" role="alert">{error}</p>}
        <div>
          {loading ? <Skeleton label="Läser onboardingen…" shape="form" /> : <div className="v2-ob-content" key={`${index}-${stepKey}`}
            onChange={e => { const t = e.target as HTMLInputElement; if (t.type !== 'file') setDirty(true); }}>
            <StepBody id={step.id} {...stepProps} />
          </div>}
        </div>
        {step.id !== 'done' && <footer className="v2-ob-foot">
          <Btn variant="tonal" disabled={index === 0 || busy} onClick={() => leave(() => setIndex(i => Math.max(0, i - 1)))}>Tillbaka</Btn>
          <span className="v2-ob-foot-right">
            <Btn variant="tonal" disabled={busy || !companyId} onClick={skipStep}>Hoppa över</Btn>
            <Btn variant="primary" disabled={busy || loading} onClick={() => void run(async () => { await save.current(); setDirty(false); }, true)}>Spara och fortsätt</Btn>
          </span>
        </footer>}
        {step.id === 'done' && <footer className="v2-ob-foot">
          <Btn variant="tonal" disabled={busy} onClick={() => setIndex(i => i - 1)}>Tillbaka</Btn>
          <span className="v2-ob-foot-right">
            {(applied || (doneMode === 'customer' && sentToCustomer)) ? (
              <Btn variant="primary" disabled={busy} onClick={onClose}>Stäng</Btn>
            ) : (
              <Btn variant="primary" disabled={busy || !canSubmitDone || !companyId} onClick={submitDone}>
                {doneMode === 'customer' ? 'Skicka till kunden' : 'Skicka inbjudningar'}
              </Btn>
            )}
          </span>
        </footer>}
      </Card>
    </div>
    <Dialog.Root open={Boolean(ask)} onOpenChange={open => { if (!open) { ask?.cancel?.(); setAsk(null); } }}>
      <Dialog.Portal>
        <Dialog.Overlay className="ui-v2 v2-sheet-overlay" />
        <Dialog.Content className="ui-v2 v2-ob-confirm" aria-describedby={undefined}>
          <Dialog.Title>Du har ändringar som inte är sparade</Dialog.Title>
          <div className="v2-ob-confirm-actions">
            <Btn variant="primary" disabled={busy} onClick={() => { const a = ask!; void run(async () => { await save.current(); setDirty(false); }, false).then(ok => { if (ok) { setAsk(null); a.go(true); } }); }}>Spara</Btn>
            <Btn variant="tonal" disabled={busy} onClick={() => { const a = ask!; setAsk(null); discardAnd(a.go); }}>Släng ändringarna</Btn>
            <Btn variant="tonal" disabled={busy} onClick={() => { ask?.cancel?.(); setAsk(null); }}>Avbryt</Btn>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </div>;
}

interface StepProps {
  data: Loaded | undefined; busy: boolean; applied: boolean; companyId: string | undefined;
  setCompanyId: (id: string) => void; register: (fn: () => Promise<void>) => void; refresh: () => Promise<void>;
  run: (fn: () => Promise<void>, advance: boolean) => Promise<boolean>;
  anbud: boolean;
  markDirty: () => void;
  markStep: (key: MarkableStepKey, status: 'prepared' | 'skipped') => Promise<void>;
  doneMode: 'customer' | 'phone';
  setDoneMode: (mode: 'customer' | 'phone') => void;
  doneNote: string;
  setDoneNote: (note: string) => void;
  doneResult: null | { kind: 'customer' | 'phone'; sent: string[] };
  sentToCustomer: boolean;
}

function StepBody(props: StepProps & { id: WizardStepId }) {
  switch (props.id) {
    case 'people': return <PeopleStep {...props} />;
    case 'company': return <CompanyStep {...props} />;
    case 'prices': return <PricesStep {...props} />;
    case 'documents': return <DocumentsStep {...props} />;
    case 'channels': return <ChannelsStep {...props} />;
    case 'ai': return <AiStep {...props} />;
    case 'tender': return <TenderStep {...props} />;
    case 'internal': return <InternalStep {...props} />;
    case 'done': return <DoneStep {...props} />;
  }
}

function useSaveStep(companyId: string | undefined) {
  const saveStep = useServerFn(adminSaveOnboardingStep);
  return (step: string, values: unknown) => saveStep({ data: { companyId: companyId!, step, values } }).then(() => undefined);
}

function PeopleStep({ data, companyId, setCompanyId, register, applied }: StepProps) {
  const start = useServerFn(adminStartOnboarding), saveStep = useSaveStep(companyId);
  const withNames = useInviteeNames();
  const team = (rec(data?.draft)['team'] as Person[] | undefined) ?? [];
  const [name, setName] = useState(data?.companyName ?? '');
  const [owner, setOwner] = useState(team.find(m => m.role === 'ägare')?.email ?? '');
  const [ownerName, setOwnerName] = useState(team.find(m => m.role === 'ägare')?.name ?? '');
  const [members, setMembers] = useState<Person[]>(team.filter((m, i) => !(m.role === 'ägare' && i === team.findIndex(o => o.role === 'ägare'))));
  register(async () => {
    // A typed name (flag INVITEE_NAMES) is filled in when the person creates the account; blank names are left out.
    const person = (m: Person): Person => ({ email: m.email, role: m.role, ...(withNames && m.name?.trim() ? { name: m.name.trim() } : {}) });
    const extra = members.filter(m => m.email.trim()).map(person);
    const ownerEntry = person({ email: owner, role: 'ägare', name: ownerName });
    const validEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());
    if (!validEmail(owner)) throw new Error('Ange en giltig e-postadress för ägaren.');
    // Employees' invitations name the owner, also before the owner has an account (flag INVITEE_NAMES).
    if (withNames && !applied && !ownerName.trim()) throw new Error(OWNER_NAME_MISSING);
    const bad = members.findIndex(m => m.email.trim() && !validEmail(m.email));
    if (bad >= 0) throw new Error(`Ange en giltig e-postadress för person ${bad + 1}.`);
    if (!companyId) {
      const created = await start({ data: { companyName: name, owner: { email: owner, ...(ownerEntry.name ? { name: ownerEntry.name } : {}) }, members: extra } });
      setCompanyId(created.companyId);
      return;
    }
    if (applied) return;
    await saveStep('team', [ownerEntry, ...extra]);
  });
  return <>
    <Field label="Företagsnamn" {...(companyId ? { hint: 'Namnet ändras under företaget i administrationen.' } : {})}><input className="v2-input" required maxLength={120} value={name} disabled={Boolean(companyId)} onChange={e => setName(e.target.value)} /></Field>
    <Field label="Ägarens e-post"><input className="v2-input" type="email" maxLength={254} value={owner} disabled={applied} onChange={e => setOwner(e.target.value)} /></Field>
    {withNames && <Field label="Ägarens namn" hint={OWNER_NAME_HINT}><input className="v2-input" aria-required="true" maxLength={100} value={ownerName} disabled={applied} autoComplete="off" onChange={e => setOwnerName(e.target.value)} /></Field>}
    <div className="v2-ob-field"><span className="v2-ob-label">Fler i företaget</span>
      <div className="v2-tiles">{members.map((m, i) => <Tile key={i} className={withNames ? 'v2-ob-row has-name' : 'v2-ob-row'}>
        {withNames && <input className="v2-input" aria-label={`Namn för person ${i + 1} (valfritt)`} placeholder="Namn (valfritt)" maxLength={100} autoComplete="off" value={m.name ?? ''} disabled={applied} onChange={e => setMembers(ms => ms.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />}
        <input className="v2-input" type="email" aria-label={`E-post för person ${i + 1}`} placeholder="namn@foretag.se" value={m.email} disabled={applied} onChange={e => setMembers(ms => ms.map((x, j) => j === i ? { ...x, email: e.target.value } : x))} />
        <select className="v2-input v2-ob-role" aria-label={`Roll för person ${i + 1}`} value={m.role} disabled={applied} onChange={e => setMembers(ms => ms.map((x, j) => j === i ? { ...x, role: e.target.value as Role } : x))}><option value="användare">Användare</option><option value="ägare">Ägare</option></select>
        <Btn variant="tonal" icon="x" aria-label={`Ta bort person ${i + 1}`} disabled={applied} onClick={() => setMembers(ms => ms.filter((_, j) => j !== i))} />
      </Tile>)}</div>
      {withNames && members.length > 0 && <span className="v2-ob-hint">{INVITEE_NAME_HINT}</span>}
      <div><Btn variant="tonal" disabled={applied} onClick={() => setMembers(ms => [...ms, { email: '', role: 'användare' }])}>Lägg till person</Btn></div>
    </div>
    <p className="v2-ob-hint">Inbjudningarna skickas först i sista steget.</p>
  </>;
}

/** Signed upload straight to private storage, then the server checks and registers the stored file. */
function useUpload(companyId: string | undefined, refresh: () => Promise<void>) {
  const prepare = useServerFn(adminPrepareOnboardingUpload), confirm = useServerFn(adminUploadOnboardingFile);
  return async (kind: Kind, file: File, docType?: string) => {
    const base = { companyId: companyId!, kind, fileName: file.name.slice(0, 200), ...(docType ? { docType: docType as 'fskatt' } : {}) };
    const p = await prepare({ data: { ...base, type: file.type, size: file.size } });
    const up = await supabase.storage.from(p.bucket).uploadToSignedUrl(p.path, p.token, file, { contentType: file.type });
    if (up.error) throw new Error('Filen kunde inte laddas upp.');
    await confirm({ data: { ...base, uploadId: p.uploadId } });
    await refresh();
  };
}

/** Removes a staged onboarding file and refreshes the wizard query. */
function useRemoveFile(companyId: string | undefined, refresh: () => Promise<void>) {
  const remove = useServerFn(adminRemoveOnboardingFile);
  return async (fileId: string) => {
    await remove({ data: { companyId: companyId!, fileId } });
    await refresh();
  };
}

function UploadButton({ label, accept, disabled, onFile }: { label: string; accept: string; disabled: boolean; onFile: (f: File) => Promise<boolean> }) {
  const ref = useRef<HTMLInputElement>(null);
  return <>
    <input ref={ref} type="file" accept={accept} className="sr-only" tabIndex={-1} aria-hidden="true" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void onFile(f); }} />
    <Btn variant="tonal" disabled={disabled} onClick={() => ref.current?.click()}>{label}</Btn>
  </>;
}

function FileChips({ files, disabled, onRemove }: { files: { id: string; file_name: string }[]; disabled?: boolean; onRemove?: (id: string) => void }) {
  if (!files.length) return null;
  return <ul className="v2-ob-chips">{files.map(f => <li key={f.id}>
    <span>{f.file_name}</span>
    {onRemove && <button type="button" className="v2-ob-chip-remove" aria-label={`Ta bort ${f.file_name}`} disabled={disabled} onClick={() => onRemove(f.id)}>×</button>}
  </li>)}</ul>;
}

function CompanyStep({ data, companyId, register, applied, busy, refresh, run }: StepProps) {
  const saveStep = useSaveStep(companyId), upload = useUpload(companyId, refresh), removeFile = useRemoveFile(companyId, refresh);
  const d = rec(rec(data?.draft)['company']);
  const [signature, setSignature] = useState(String(d['signature'] ?? '')), [reply, setReply] = useState(String(d['reply_to_email'] ?? ''));
  const quoteEnabled = useOnboardingQuoteEnabled();
  const [profile, setProfile] = useState(() => onboardingQuoteProfile(d['quote_profile']));
  register(async () => { if (!applied) await saveStep('company', { signature, reply_to_email: reply.trim(), ...(quoteEnabled ? { quote_profile: parseOnboardingQuoteProfile(profile) } : d['quote_profile'] ? { quote_profile: d['quote_profile'] } : {}) }); });
  return <>
    <Field label="Signatur"><textarea className="v2-input v2-ob-text" maxLength={2000} rows={4} value={signature} disabled={applied} onChange={e => setSignature(e.target.value)} /></Field>
    <div className="v2-ob-field"><span className="v2-ob-label">Logga</span>
      <FileChips files={(data?.files ?? []).filter(f => f.kind === 'logo')} disabled={busy} {...(!applied ? { onRemove: (id: string) => void run(() => removeFile(id), false) } : {})} />
      <div><UploadButton label="Ladda upp logga" accept="image/png,image/jpeg,image/webp" disabled={busy || applied} onFile={f => run(() => upload('logo', f), false)} /></div>
    </div>
    <section className="v2-ob-channel" aria-label="Offertuppgifter">
      <h2>Offertuppgifter (valfritt)</h2>
      <Field label="E-post på offerter" hint="Lämnas fältet tomt används den kopplade brevlådan."><input className="v2-input" type="email" maxLength={254} value={reply} disabled={applied} onChange={e => setReply(e.target.value)} /></Field>
      {quoteEnabled && <OnboardingQuoteFields value={profile} onChange={setProfile} disabled={applied} />}
    </section>
  </>;
}

function PricesStep({ data, companyId, register, applied, busy, refresh, run, markDirty }: StepProps) {
  const saveStep = useSaveStep(companyId), upload = useUpload(companyId, refresh), removeFile = useRemoveFile(companyId, refresh);
  const draft = rec(data?.draft), p = rec(draft['prices']);
  const [rate, setRate] = useState(String(p['hourly_rate_ex_vat'] ?? '')), [travel, setTravel] = useState(String(p['travel_fee'] ?? ''));
  const [moments, setMoments] = useState<Moment[]>((draft['moments'] as Moment[] | undefined) ?? []);
  const [all, setAll] = useState(false);
  register(async () => {
    if (applied) return;
    await saveStep('prices', { hourly_rate_ex_vat: num(rate), travel_fee: num(travel) });
    await saveStep('moments', moments.filter(m => m.name.trim()).map(m => ({ ...m, name: m.name.trim(), unit: m.unit.trim() || 'st' })));
  });
  const line = (m: Moment) => `${String(m.hours_per_unit).replace('.', ',')} h, ${m.material_per_unit_ex_vat} kr material`;
  const edit = (i: number, patch: Partial<Moment>) => { markDirty(); setMoments(ms => ms.map((m, j) => j === i ? { ...m, ...patch } : m)); };
  const addBlank = () => { markDirty(); setMoments(ms => [...ms, { name: '', unit: 'st', hours_per_unit: 0, material_per_unit_ex_vat: 0 }]); };
  const removeAt = (i: number) => { markDirty(); setMoments(ms => ms.filter((_, j) => j !== i)); };
  const existingNames = new Set(moments.map(m => m.name.trim().toLowerCase()));
  const missingDefaults = electricianMoments.filter(m => !existingNames.has(m.name.trim().toLowerCase()));
  const addDefaults = () => {
    if (!missingDefaults.length) return;
    markDirty();
    setMoments(ms => [...ms, ...missingDefaults.map(({ name, unit, hours_per_unit, material_per_unit_ex_vat }) => ({ name, unit, hours_per_unit, material_per_unit_ex_vat }))]);
  };
  return <>
    <div className="v2-ob-pair">
      <Field label="Timpris exkl. moms"><input className="v2-input" inputMode="decimal" value={rate} disabled={applied} onChange={e => setRate(e.target.value)} /></Field>
      <Field label="Framkörning"><input className="v2-input" inputMode="decimal" value={travel} disabled={applied} onChange={e => setTravel(e.target.value)} /></Field>
    </div>
    <div className="v2-ob-field"><span className="v2-ob-label">Arbetsmoment</span>
      {moments.length > 0
        ? <div className="v2-tiles">{moments.slice(0, 2).map((m, i) => <Tile key={i} className="v2-ob-line"><span>{m.name || 'Nytt moment'}</span><span className="v2-ob-muted">{line(m)}</span></Tile>)}</div>
        : <p className="v2-ob-muted">Inga arbetsmoment tillagda.</p>}
      <div className="v2-ob-actions">
        {moments.length > 0
          ? <Btn variant="tonal" onClick={() => setAll(true)}>{applied ? `Visa alla ${moments.length}` : `Visa och ändra alla ${moments.length}`}</Btn>
          : !applied && <Btn variant="tonal" onClick={() => { addBlank(); setAll(true); }}>Lägg till moment</Btn>}
        {!applied && missingDefaults.length > 0 && <Btn variant="tonal" onClick={addDefaults}>Lägg till standardmoment</Btn>}
      </div>
    </div>
    <Sheet open={all} onOpenChange={setAll} title="Arbetsmoment" description="Ändringar sparas med Spara och fortsätt.">
      <div className="v2-tiles">{moments.map((m, i) => <Tile key={i} className="v2-ob-moment">
        <input className="v2-input" aria-label={`Namn moment ${i + 1}`} value={m.name} disabled={applied} onChange={e => edit(i, { name: e.target.value })} />
        <input className="v2-input" aria-label={`Timmar moment ${i + 1}`} inputMode="decimal" value={m.hours_per_unit} disabled={applied} onChange={e => edit(i, { hours_per_unit: num(e.target.value) })} />
        <input className="v2-input" aria-label={`Material moment ${i + 1}`} inputMode="decimal" value={m.material_per_unit_ex_vat} disabled={applied} onChange={e => edit(i, { material_per_unit_ex_vat: num(e.target.value) })} />
        <Btn variant="tonal" icon="x" aria-label={`Ta bort moment ${i + 1}`} disabled={applied} onClick={() => removeAt(i)} />
      </Tile>)}</div>
      {!applied && <div className="v2-ob-actions">
        <Btn variant="tonal" onClick={addBlank}>Lägg till moment</Btn>
        {missingDefaults.length > 0 && <Btn variant="tonal" onClick={addDefaults}>Lägg till standardmoment</Btn>}
      </div>}
    </Sheet>
    <div className="v2-ob-field"><span className="v2-ob-label">Gamla fakturor och offerter</span>
      <FileChips files={(data?.files ?? []).filter(f => f.kind === 'price_file')} disabled={busy} {...(!applied ? { onRemove: (id: string) => void run(() => removeFile(id), false) } : {})} />
      <div><UploadButton label="Ladda upp filer" accept="application/pdf,image/png,image/jpeg" disabled={busy || applied} onFile={f => run(() => upload('price_file', f), false)} /></div>
      <span className="v2-ob-hint">Kunden granskar priserna från filerna efter start. Inget hamnar i prislistan förrän de godkänt.</span>
    </div>
  </>;
}

function DocumentsStep({ data, companyId, register, applied, busy, refresh, run, markStep }: StepProps) {
  const upload = useUpload(companyId, refresh), removeFile = useRemoveFile(companyId, refresh);
  const [type, setType] = useState('fskatt');
  register(async () => { if (!applied && companyId) await markStep('documents', 'prepared'); });
  const docs = (data?.files ?? []).filter(f => f.kind === 'document');
  const label = (id: string | null) => DOC_TYPES.find(d => d.id === id)?.label ?? 'Dokument';
  return <>
    {docs.length > 0 && <div className="v2-tiles">{docs.map(f => <Tile key={f.id} className="v2-ob-doc-row">
      <span className="truncate">{f.file_name}</span>
      <span className="v2-ob-muted">{label(f.doc_type)}</span>
      {!applied && <Btn variant="tonal" icon="x" aria-label={`Ta bort ${f.file_name}`} disabled={busy} onClick={() => void run(() => removeFile(f.id), false)} />}
    </Tile>)}</div>}
    <div className="v2-ob-pair">
      <Field label="Typ"><select className="v2-input" value={type} disabled={applied} onChange={e => setType(e.target.value)}>{DOC_TYPES.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}</select></Field>
    </div>
    <div><UploadButton label="Ladda upp dokument" accept="application/pdf,image/png,image/jpeg,image/webp" disabled={busy || applied} onFile={f => run(() => upload('document', f, type), false)} /></div>
  </>;
}

function ChannelsStep({ data, companyId, register, applied, busy, refresh, run, markStep }: StepProps) {
  const request = useServerFn(adminRequestOnboardingWhatsApp);
  const wa = useWhatsAppAdmin(companyId ? [companyId] : [], Boolean(companyId));
  const [phone, setPhone] = useState(''), [name, setName] = useState(data?.companyName ?? ''), [phoneNumberId, setPhoneNumberId] = useState('');
  const open = data?.whatsapp && (data.whatsapp.status === 'requested' || data.whatsapp.status === 'in_progress');
  const waRow = wa.data?.companies.find(c => c.companyId === companyId) ?? null;
  const waStatus = waRow?.phoneNumberId
    ? `Ansluten · phone_number_id ${waRow.phoneNumberId}`
    : data?.whatsapp
      ? (STATUS_TEXT[data.whatsapp.status as WhatsAppRequestStatus] ?? data.whatsapp.status)
      : waRow?.requestStatus
        ? STATUS_TEXT[waRow.requestStatus]
        : 'Inte ansluten';
  register(async () => { if (!applied && companyId) await markStep('channels', 'prepared'); });
  async function connectManual(event: FormEvent) {
    event.preventDefault();
    if (!companyId || !phoneNumberId.trim()) return;
    if (await wa.act({ kind: 'connect', companyId, phoneNumberId: phoneNumberId.trim() })) setPhoneNumberId('');
  }
  return <>
    <section className="v2-ob-channel" aria-label="E-post">
      <div className="v2-ob-channel-head">
        <h2>E-post</h2>
        <span className="v2-ob-muted">Ansluts av ägaren när de loggar in</span>
      </div>
    </section>
    <section className="v2-ob-channel" aria-label="WhatsApp">
      <div className="v2-ob-channel-head">
        <h2>WhatsApp</h2>
        <span className="v2-ob-muted">{waStatus}</span>
      </div>
      {data?.whatsapp && <div className="v2-ob-muted">{data.whatsapp.phone} · {data.whatsapp.displayName}</div>}
      {!open && <div className="v2-ob-channel-block">
        <h3>Begär nytt nummer</h3>
        <div className="v2-ob-pair">
          <Field label="Nummer" hint="Till exempel +46701234567"><input className="v2-input" inputMode="tel" maxLength={16} value={phone} onChange={e => setPhone(e.target.value.trim())} /></Field>
          <Field label="Visningsnamn"><input className="v2-input" maxLength={60} value={name} onChange={e => setName(e.target.value)} /></Field>
        </div>
        <div><Btn variant="tonal" disabled={busy || !phone || !name.trim()} onClick={() => void run(async () => { await request({ data: { companyId: companyId!, phone, displayName: name.trim() } }); setPhone(''); await refresh(); }, false)}>Begär WhatsApp</Btn></div>
      </div>}
      {waRow && <div className="v2-ob-channel-block">
        <h3>Koppla nummer manuellt</h3>
        <form className="v2-ob-wa-connect" onSubmit={e => void connectManual(e)}>
          <Field label="phone_number_id"><input className="v2-input" inputMode="numeric" pattern="\d{1,100}" required maxLength={100} value={phoneNumberId} onChange={e => setPhoneNumberId(e.target.value.replace(/\D/g, ''))} /></Field>
          <Btn variant="dark" type="submit" disabled={wa.busy}>Koppla nummer</Btn>
        </form>
        {wa.message && <p role="status" className="v2-ob-muted">{wa.message}</p>}
      </div>}
    </section>
  </>;
}

function AiStep({ data, companyId, register, applied, markDirty }: StepProps) {
  const saveStep = useSaveStep(companyId);
  const aiDraft = rec(rec(data?.draft)['ai']);
  const [send, setSend] = useState(Boolean(aiDraft['send_documents']));
  const [whatsapp, setWhatsapp] = useState(() => autoReplyFromDraft('whatsapp', aiDraft['whatsapp']));
  const [email, setEmail] = useState(() => autoReplyFromDraft('email', aiDraft['email']));
  // Light prices (flag AUTOREPLY_LIGHT_PRICES): staged with the step and written when the onboarding is applied.
  const { offer: offerPrices, kinds: offerKinds } = useLightPriceOffers();
  const [prices, setPrices] = useState(() => lightPricesFromDraft(aiDraft['light_prices']));
  const [kinds, setKinds] = useState(() => priceKindsFromDraft(aiDraft['price_kinds']));
  const kindProps = (c: 'whatsapp' | 'email') => offerKinds ? { kind: kinds[c], onKind: (key: keyof PriceKind) => { markDirty(); setKinds(k => ({ ...k, [c]: { ...k[c], [key]: !k[c][key] } })); } } : {};
  register(async () => {
    if (!applied) {
      await saveStep('ai', {
        send_documents: send,
        whatsapp: autoReplyToDraft(whatsapp),
        email: autoReplyToDraft(email),
        ...(offerPrices ? { light_prices: prices } : {}),
        ...(offerPrices && offerKinds ? { price_kinds: priceKindsToDraft(kinds) } : {}),
      });
    }
  });
  return <>
    <div className="v2-tiles">
      <Tile className="v2-ob-line"><label className="v2-ob-check"><input type="checkbox" checked={send} disabled={applied} onChange={e => setSend(e.target.checked)} /><span>AI får bifoga dokument ur biblioteket (WhatsApp och mejl)</span></label><span className="v2-ob-muted">Kan ställas in per kanal senare</span></Tile>
    </div>
    <section className="v2-ob-autoreply" aria-label="AI svarar själv på WhatsApp">
      <h2>WhatsApp</h2>
      <ChannelAutoReplyRows setting={whatsapp} isOwner={!applied} onChange={next => { markDirty(); setWhatsapp(next); }} />
      {offerPrices && whatsapp.mode !== 'off' && <LightPriceRow channel="whatsapp" {...kindProps('whatsapp')} checked={prices.whatsapp} disabled={applied} onToggle={() => { markDirty(); setPrices(p => ({ ...p, whatsapp: !p.whatsapp })); }} />}
    </section>
    <section className="v2-ob-autoreply" aria-label="AI svarar själv på mejl">
      <h2>Mejl</h2>
      <ChannelAutoReplyRows setting={email} isOwner={!applied} onChange={next => { markDirty(); setEmail(next); }} />
      {offerPrices && email.mode !== 'off' && <LightPriceRow channel="email" {...kindProps('email')} checked={prices.email} disabled={applied} onToggle={() => { markDirty(); setPrices(p => ({ ...p, email: !p.email })); }} />}
    </section>
    <p className="v2-ob-hint">Inställningarna sparas som utkast och aktiveras först när onboardingen godkänns.</p>
  </>;
}

const TENDER_FIELDS: [string, string][] = [['hourly_rate', 'Timpris'], ['material_markup', 'Materialpåslag (%)'], ['list_discount', 'Listrabatt (%)'], ['establishment', 'Etablering (kr)'], ['contingency', 'Oförutsett (%)']];
function TenderStep({ data, companyId, register, applied }: StepProps) {
  const saveStep = useSaveStep(companyId);
  const t = rec(rec(data?.draft)['tender']);
  const [values, setValues] = useState<Record<string, string>>(Object.fromEntries(TENDER_FIELDS.map(([k]) => [k, t[k] === undefined ? '' : String(t[k])])));
  register(async () => { if (!applied && Object.values(values).some(v => v.trim())) await saveStep('tender', Object.fromEntries(TENDER_FIELDS.map(([k]) => [k, num(values[k] ?? '')]))); });
  return <div className="v2-ob-pair">{TENDER_FIELDS.map(([k, label]) => <Field key={k} label={label}><input className="v2-input" inputMode="decimal" value={values[k]} disabled={applied} onChange={e => setValues(v => ({ ...v, [k]: e.target.value }))} /></Field>)}</div>;
}

function InternalStep({ data, companyId, register }: StepProps) {
  const saveAdmin = useServerFn(adminSaveOnboardingAdmin);
  const a = data?.admin;
  const [notes, setNotes] = useState(a?.internal_notes ?? ''), [name, setName] = useState(a?.contact_name ?? ''), [phone, setPhone] = useState(a?.contact_phone ?? '');
  const [method, setMethod] = useState<string>(a?.preferred_method ?? ''), [follow, setFollow] = useState(a?.follow_up_at ?? '');
  register(async () => {
    await saveAdmin({ data: { companyId: companyId!, values: { internal_notes: notes, contact_name: name.trim() || null, contact_phone: phone.trim() || null, preferred_method: (method || null) as 'self' | null, follow_up_at: follow || null } } });
  });
  return <>
    <Field label="Interna anteckningar"><textarea className="v2-input v2-ob-text" rows={4} maxLength={5000} value={notes} onChange={e => setNotes(e.target.value)} /></Field>
    <div className="v2-ob-pair">
      <Field label="Kontaktperson"><input className="v2-input" maxLength={120} value={name} onChange={e => setName(e.target.value)} /></Field>
      <Field label="Telefon"><input className="v2-input" inputMode="tel" maxLength={40} value={phone} onChange={e => setPhone(e.target.value)} /></Field>
      <Field label="Önskat sätt"><select className="v2-input" value={method} onChange={e => setMethod(e.target.value)}><option value="">Inte valt</option><option value="self">Själv</option><option value="phone">Via telefon</option><option value="admin_does_all">estim gör allt</option></select></Field>
      <Field label="Följ upp"><input className="v2-input" type="date" value={follow} onChange={e => setFollow(e.target.value)} /></Field>
    </div>
  </>;
}

function DoneStep({ data, applied, anbud, register, doneMode, setDoneMode, doneNote, setDoneNote, doneResult, sentToCustomer }: StepProps) {
  register(async () => undefined);
  const draft = rec(data?.draft), steps = rec(data?.steps), files = data?.files ?? [];
  const team = (draft['team'] as { email?: string; role: Role }[] | undefined) ?? [];
  const users = team.filter(m => m.role === 'användare').length, owners = team.filter(m => m.role === 'ägare').length;
  const moments = (draft['moments'] as unknown[] | undefined)?.length ?? 0, priceFiles = files.filter(f => f.kind === 'price_file').length;
  const docCount = files.filter(f => f.kind === 'document').length;
  const ok = (key: string) => ['prepared', 'confirmed'].includes(String(rec(steps[key])['status']));
  const docsSkipped = rec(steps['documents'])['status'] === 'skipped' && docCount === 0;
  const summary: [boolean, string][] = [
    [ok('team'), `Företag, ${owners === 1 ? 'ägare' : `${owners} ägare`} och ${users} ${users === 1 ? 'användare' : 'användare'}`],
    [ok('company'), files.some(f => f.kind === 'logo') ? 'Signatur, offertmejl och logga' : 'Signatur och offertmejl'],
    [ok('prices'), `Priser, ${moments} arbetsmoment och ${priceFiles} ${priceFiles === 1 ? 'fil' : 'filer'} att granska`],
    [ok('documents') || docCount > 0, docsSkipped ? 'Dokument hoppades över' : `${docCount} dokument`],
    [Boolean(data?.whatsapp), data?.whatsapp ? `WhatsApp ${STATUS_TEXT[data.whatsapp.status as WhatsAppRequestStatus]?.toLowerCase() ?? ''}` : 'WhatsApp inte begärt'],
    [ok('ai'), 'Vad estim får göra'],
    ...(anbud ? [[ok('tender'), ok('tender') ? 'Anbudsinställningar' : 'Anbud hoppades över'] as [boolean, string]] : []),
    [false, 'E-post ansluts av kunden'],
  ];
  const invited = doneResult?.sent.length
    ? doneResult.sent
    : (data?.invitations?.sent ?? []);
  if (applied) {
    return <div className="v2-ob-success" role="status">
      <b>Onboardingen är klar och tillämpad</b>
      <span>{invited.length > 0 ? `Inbjudningsmejl skickat till ${invited.join(', ')}. ` : ''}Uppgifterna under Endast för estim kan fortfarande ändras.</span>
    </div>;
  }
  return <>
    {sentToCustomer && <div className="v2-ob-success" role="status">
      <b>Skickat till kunden – onboardingen är klar från er sida</b>
      <span>{invited.length > 0
        ? `Inbjudningsmejl har skickats till ${invited.join(', ')}. Ägaren ser allt förifyllt när hen loggar in och godkänner uppsättningen.`
        : 'Uppsättningen är redo för kunden. Ägaren ser allt förifyllt när hen loggar in och godkänner uppsättningen.'}</span>
    </div>}
    <ul className="v2-ob-summary">{summary.map(([done, text]) => <li key={text}><span className="v2-ob-dot" data-on={done} aria-hidden="true">{done ? '✓' : '!'}</span>{text}</li>)}</ul>
    <div className="v2-ob-modes" role="radiogroup" aria-label="Hur uppsättningen blir aktiv">
      <button type="button" role="radio" aria-checked={doneMode === 'customer'} className="v2-ob-mode" onClick={() => setDoneMode('customer')}><b>Skicka till kunden för godkännande</b><span>Ägaren får ett inbjudningsmejl, ser allt förifyllt när hen loggar in, kan ändra och godkänner sist.</span></button>
      <button type="button" role="radio" aria-checked={doneMode === 'phone'} className="v2-ob-mode" onClick={() => setDoneMode('phone')}><b>Kunden har godkänt i telefon</b><span>Allt blir aktivt direkt. Kräver en anteckning om vem som godkände och när.</span></button>
    </div>
    {doneMode === 'phone' && <Field label="Vem godkände och när"><input className="v2-input" maxLength={1000} value={doneNote} onChange={e => setDoneNote(e.target.value)} /></Field>}
  </>;
}
