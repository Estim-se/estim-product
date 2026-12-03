import { useQuery } from '@tanstack/react-query';
import { markOpenFromHem } from './open-from-hem';
import { Link, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { deadlineText } from '@/lib/tender-review';
import { listTenders } from '@/lib/tenders.functions';
import type { Tender } from '@/lib/tenders';
import demo from '@/data/demo.json';
import { channelIcon, type Thread } from '@/data/inbox';
import { canSendDraft } from '@/lib/can-send-draft';
import { waHoursLeft } from '@/lib/channel-rules';
import { pendingDraftThreads, quoteDraftThreads, unreadThreads } from '@/lib/hem';
import { calc, kr } from '@/lib/quote';
import { Icon } from '../icon';
import { WaWindowNote } from '../wa-window-note';
import { useEstim } from '../store-provider';
import { useWorkspace } from '../workspace-provider';
import { Avatar, Btn, EmptyState, Pill, Progress } from './controls';
import { useTenderReview } from './tenders-v2';
import { Section } from './layout';
import { useEffect, useRef, useState } from 'react';
import { useConfirmSend } from '../use-confirm-send';
import { resumeOnboarding } from '@/lib/onboarding.functions';
import { customerOnboardingOpen } from '@/lib/onboarding-customer';
import { OnboardingHemCard } from './onboarding-hem-card';
import { useCustomerOnboarding } from './use-customer-onboarding';

const channelName = (ch: string) => demo.channels[ch as keyof typeof demo.channels]?.[0] ?? ch;

/** Hem (flag VITE_NEW_UI): what waits for the person. Sending happens only on a click of "Skicka". */
export function HemPage() {
  const { state, actions } = useEstim();
  const workspace = useWorkspace();
  const real = workspace.mode === 'real';
  const navigate = useNavigate();
  const pending = pendingDraftThreads(state.threads, state.drafts);
  const unread = unreadThreads(state.threads);
  const quotes = quoteDraftThreads(state.threads, state.drafts);
  const company = workspace.data?.company?.id;
  const list = useServerFn(listTenders);
  // Same query key as the Anbud page, so the list is shared from cache.
  const tenders = useQuery({ queryKey: ['tenders', company], queryFn: () => list(), enabled: real && !!company });
  const tenderRows = real ? tenders.data ?? [] : [];
  const firstName = real ? workspace.data?.profile?.display_name?.trim().split(/\s+/)[0] : undefined;
  const open = (id: string) => { actions.select(id); markOpenFromHem(); void navigate({ to: '/inkorg' }); };
  const { onboarding, refetch } = useCustomerOnboarding();
  const openOnboarding = onboarding && customerOnboardingOpen(onboarding.status) ? onboarding : null;
  const resume = useServerFn(resumeOnboarding);
  const [resuming, setResuming] = useState(false);
  // Only one Granska panel open at a time; opening another closes the previous.
  const [reviewing, setReviewing] = useState<string | null>(null);
  // "Granska offertutkast": open the quote on the side and, when it belongs to a reply waiting here, open that message on Hem too.
  const reviewQuote = (id: string) => { if (pending.some(p => p.id === id)) setReviewing(id); actions.openDrawer(id); };
  // Right after login the owner lands in the wizard, unless they chose 'Gör klart senare'.
  useEffect(() => { if (openOnboarding && !openOnboarding.dismissed) void navigate({ to: '/kom-igang' }); }, [openOnboarding, navigate]);
  async function continueOnboarding() {
    setResuming(true);
    try { if (openOnboarding?.dismissed) { await resume(); await refetch(); } await navigate({ to: '/kom-igang' }); }
    finally { setResuming(false); }
  }
  const empty = !pending.length && !unread.length && !quotes.length && !tenderRows.length;
  const summary = [pending.length ? `${pending.length} väntar på ditt ja` : '', unread.length ? `${unread.length} ${unread.length === 1 ? 'ny förfrågan' : 'nya förfrågningar'}` : ''].filter(Boolean).join(', ');

  return <div className="v2-page v2-hem">
    <header className="v2-page-head">
      <div className="min-w-0"><h1>{firstName ? `Hej ${firstName}!` : 'Hej!'}</h1>{summary && <p className="v2-page-sub">{summary}</p>}</div>
    </header>
    {!empty && <nav className="v2-hem-jump" aria-label="Hoppa till">
      {pending.length > 0 && <a href="#hem-approve-heading">Väntar <b>{pending.length}</b></a>}
      {unread.length > 0 && <a href="#hem-new-heading">Nya <b>{unread.length}</b></a>}
      {quotes.length > 0 && <a href="#hem-quotes-heading">Offertutkast <b>{quotes.length}</b></a>}
      {tenderRows.length > 0 && <a href="#hem-tenders-heading">Anbud <b>{tenderRows.length}</b></a>}
    </nav>}
    <div className="v2-page-body">
      {openOnboarding && <OnboardingHemCard steps={openOnboarding.steps} busy={resuming} onContinue={() => void continueOnboarding()} />}
      {empty ? <EmptyState title="Allt är besvarat. Nya förfrågningar hamnar här." /> : <div className="v2-hem-grid">
        <div className="v2-hem-main">
          {pending.length > 0 && <section className="v2-hem-approve" aria-labelledby="hem-approve-heading">
            <div className="v2-hem-approve-head">
              <h2 id="hem-approve-heading" className="v2-hem-approve-title">Väntar på ditt ja <span className="v2-hem-approve-count"><span className="sr-only">: </span>{pending.length}</span></h2>
              <p className="v2-hem-approve-sub"><span className="v2-hem-approve-mark" aria-hidden="true"><Icon name="spark" /></span>{pending.length} {pending.length === 1 ? 'utkast förberett' : 'utkast förberedda'} för dig att granska.</p>
            </div>
            <div className="v2-hem-approve-list">{pending.map(t => <PendingItem key={t.id} thread={t} real={real} expanded={reviewing === t.id} onToggle={() => setReviewing(r => r === t.id ? null : t.id)} onReview={() => open(t.id)} onSend={() => actions.send(t.id)} />)}</div>
            <Link to="/inkorg" className="v2-hem-approve-foot"><Icon name="edit" />Visa alla utkast<Icon name="chev" /></Link>
          </section>}
        </div>
        <div className="v2-hem-side">
          {unread.length > 0 && <Section id="hem-new" label={unread.length === 1 ? 'Ny förfrågan' : 'Nya förfrågningar'} count={unread.length} action={<Link to="/inkorg" className="v2-hem-link">Visa alla</Link>}>
            {unread.slice(0, 5).map(t => <button key={t.id} type="button" className="v2-tile v2-hem-row" onClick={() => open(t.id)}>
              <Avatar name={t.name || '?'} />
              <span className="min-w-0"><b className="truncate">{t.job || t.name}</b><span className="v2-hem-muted truncate">{t.name}, {channelName(t.ch).toLowerCase()}</span></span>
              <span className="v2-hem-muted">{t.time}</span>
            </button>)}
          </Section>}
          {quotes.length > 0 && <Section id="hem-quotes" label="Granska offertutkast" count={quotes.length} action={<Link to="/offerter" className="v2-hem-link">Visa alla</Link>}>
            {quotes.slice(0, 5).map(t => <button type="button" key={t.id} className="v2-tile v2-hem-row v2-hem-row-plain" aria-label={`Granska offertutkast till ${t.name}`} onClick={() => reviewQuote(t.id)}>
                <span className="min-w-0"><b className="truncate">{t.job || t.name}</b><span className="v2-hem-muted truncate">{t.name}{t.q ? ` · Offert #${t.q.nr}` : ''} · {t.q ? kr(calc(t.q).betala) : ''}</span></span>
                <span className="v2-hem-muted shrink-0 ml-auto" aria-hidden="true"><Icon name="chev" /></span>
              </button>)}
          </Section>}
          {tenderRows.length > 0 && <Section id="hem-tenders" label="Anbud" count={tenderRows.length} action={<Link to="/anbud" className="v2-hem-link">Visa alla</Link>}>
            {tenderRows.slice(0, 3).map(t => <TenderItem key={t.id} tender={t} company={company} />)}
          </Section>}
        </div>
      </div>}
    </div>
  </div>;
}

function PendingItem({ thread: t, real, expanded, onToggle, onReview, onSend }: { thread: Thread; real: boolean; expanded: boolean; onToggle: () => void; onReview: () => void; onSend: () => void }) {
  const { state, actions } = useEstim();
  const d = state.drafts[t.id];
  const gate = canSendDraft(t, d, real);
  const withQuote = Boolean(t.q && d?.att.some(a => a.startsWith('Offert')));
  const panelId = `hem-review-${t.id}`;
  const hoursLeft = real && (d?.ch ?? t.ch) === 'wa' ? waHoursLeft(t.waLast) : null;
  const totals = withQuote && t.q ? calc(t.q) : null;
  const lastIn = [...t.msgs].reverse().find(m => m.from === 'kund');
  const [view, setView] = useState<'reply' | 'received'>('reply');
  const [editing, setEditing] = useState(false);
  const confirm = useConfirmSend(onSend);
  const editor = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (editing && view === 'reply') editor.current?.focus(); }, [editing, view]);
  const panel = useRef<HTMLDivElement>(null);
  // On opening, bring the review panel to the middle of the screen (phones above all).
  useEffect(() => {
    if (!expanded) { setView('reply'); setEditing(false); return; }
    const el = panel.current;
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [expanded]);
  const contact = [t.email, t.phone].filter(v => v && v !== '—').join(' · ');
  return <article className="v2-hem-item">
    <Avatar name={t.name || '?'} />
    <div className="v2-hem-item-body">
      <div className="v2-hem-item-line">
        <h3 className="v2-hem-item-title">{withQuote ? `Offert till ${t.name}` : `Svara ${t.name}`}</h3>
        {!(real && (d?.ch ?? t.ch) === 'sms') && <Pill icon={channelIcon(d?.ch ?? t.ch)}>{channelName(d?.ch ?? t.ch)}</Pill>}{withQuote && t.q && <Pill>Offert #{t.q.nr}</Pill>}{hoursLeft !== null && <Pill icon="warn" tone="warn">Svara inom {hoursLeft < 1 ? '1 h' : `${hoursLeft} h`}</Pill>}
      </div>
      {gate.note && <div className="v2-hem-wa-note"><WaWindowNote /></div>}
      {t.job && <p className="v2-hem-item-sum">{t.job}</p>}
    </div>
    <div className="v2-hem-actions">
      <Btn variant="tonal" onClick={onToggle} aria-expanded={expanded} aria-controls={panelId} aria-label={`Granska ${t.name}`}>{expanded ? 'Dölj' : 'Granska'}<span className={`v2-hem-chev${expanded ? ' up' : ''}`} aria-hidden="true"><Icon name="chev" /></span></Btn>
      <Btn variant="primary" className="confirm-send" onClick={confirm.onClick} onBlur={confirm.reset} disabled={!gate.ok || Boolean(d?.sending)} aria-label={`${confirm.armed ? 'Skicka' : 'Godkänn'} till ${t.name}`}>{d?.sending ? 'Skickar…' : confirm.label}</Btn>
    </div>
    {expanded && <div id={panelId} ref={panel} className="v2-hem-review">
      <div className="v2-hem-review-head">
      <div className="v2-hem-review-who">
        <b>{t.name}</b>
        {contact && <span>{contact}</span>}
        {t.addr && t.addr !== '—' && <span>{t.addr}</span>}
        {lastIn && <span className="v2-hem-review-recv"><Icon name={channelIcon(lastIn.ch ?? t.ch)} />Mottaget {receivedAt(lastIn)}</span>}
      </div>
      <Btn variant="tonal" icon={editing ? 'check' : 'edit'} aria-label={editing ? `Avsluta redigering till ${t.name}` : `Redigera svarsutkast till ${t.name}`} title={editing ? 'Klar' : 'Redigera svarsutkast'} disabled={!d || Boolean(d.busy)} onClick={() => { setView('reply'); setEditing(e => !e); }} />
      </div>
      {lastIn && <button type="button" className="v2-hem-review-tabs" aria-label={view === 'reply' ? 'Visa mottaget' : 'Visa svarsutkast'} onClick={() => setView(v => v === 'reply' ? 'received' : 'reply')}>
        <span data-on={view === 'received'}>Mottaget</span><span data-on={view === 'reply'}>Svarsutkast</span>
      </button>}
      {view === 'received' && lastIn ? <>
        <p className="v2-hem-review-label">Senast mottaget från {t.name}</p>
        <p className="v2-hem-review-text">{lastIn.text?.trim() || 'Inget innehåll.'}</p>
      </> : <>
      <p className="v2-hem-review-label">Meddelande som skickas</p>
      {editing && d ? <textarea ref={editor} className="v2-hem-review-editor" aria-label={`Svarsutkast till ${t.name}`} value={d.text} rows={6} disabled={Boolean(d.busy)} onChange={e => actions.editDraft(t.id, e.target.value)} /> : <p className="v2-hem-review-text">{d?.text?.trim() || 'Inget utkast ännu.'}</p>}
      {d?.att.length ? <><p className="v2-hem-review-label">Bilagor</p><ul className="v2-hem-review-att">{d.att.map(a => <li key={a}>{a}</li>)}</ul></> : null}
      {totals && <dl className="v2-hem-review-sum">
        <div><dt>Totalt inkl. moms</dt><dd>{kr(totals.inkl)}</dd></div>
        {totals.av > 0 && <div><dt>ROT-avdrag</dt><dd>−{kr(totals.av)}</dd></div>}<div><dt>Att betala</dt><dd>{kr(totals.betala)}</dd></div>
      </dl>}
      {d?.warn?.length ? <ul className="v2-hem-review-warn">{d.warn.map(w => <li key={w}><Icon name="warn" />{w}</li>)}</ul> : null}
      </>}
      {d && !(real && d.ch === 'sms') && <p className="v2-hem-review-recv v2-hem-muted m-0 text-sm"><Icon name={channelIcon(d.ch)} />Skickas via {d.ch === 'email' ? 'e-post' : channelName(d.ch)}</p>}
      <div className="v2-hem-review-actions">
        {t.q && <Btn variant="tonal" icon="offert" onClick={() => actions.openDrawer(t.id)}>Granska offertutkast</Btn>}
        <Btn variant="tonal" onClick={onReview}>Öppna<Icon name="chev" /></Btn>
        <Btn variant="primary" className="confirm-send" onClick={confirm.onClick} onBlur={confirm.reset} disabled={!gate.ok || Boolean(d?.sending)} aria-label={`${confirm.armed ? 'Skicka' : 'Godkänn'} till ${t.name} (granskat)`}>{d?.sending ? 'Skickar…' : confirm.label}</Btn>
      </div>
    </div>}
    {real && t.deliveryError && <p className="v2-hem-error" role="alert"><Icon name="warn" />{t.deliveryError}</p>}
  </article>;
}

/** One tender with M4's five review steps; reads only, through the Anbud page's shared queries. */
function TenderItem({ tender, company }: { tender: Tender; company: string | undefined }) {
  const r = useTenderReview(tender, company, true);
  const { done, total, next } = r.progress;
  return <Link to="/anbud" search={{ anbud: tender.id }} className="v2-tile v2-hem-tender">
    <span className="v2-hem-tender-head"><b className="truncate">{tender.name}</b>{r.deadline && <span className="v2-hem-muted shrink-0">{deadlineText(r.deadline.days)}</span>}</span>
    <Progress done={done} total={total} label={`${tender.name}: ${done} av ${total} steg`} />
    <span className="v2-hem-muted">{tender.status === 'analyzing' ? 'estim läser underlaget' : next ? `${done} av ${total} steg · Nästa: ${next.label}` : 'Klar att lämna'}</span>
  </Link>;
}

const RECV_FMT = new Intl.DateTimeFormat('sv-SE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
/** Full date and time when known (real mode), otherwise the stored clock time. */
function receivedAt(m: { time: string; sentAt?: string }): string {
  const d = m.sentAt ? new Date(m.sentAt) : null;
  return d && !Number.isNaN(d.getTime()) ? RECV_FMT.format(d) : m.time;
}
