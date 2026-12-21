import { DraftTools } from '../draft-tools';
import { useQuery } from '@tanstack/react-query';
import { markOpenFromHem } from './open-from-hem';
import { Link, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { fetchHemTenders } from '@/lib/hem-tenders';
import demo from '@/data/demo.json';
import { channelIcon, type Thread } from '@/data/inbox';
import { canSendDraft } from '@/lib/can-send-draft';
import { MOBILE_BREAKPOINT } from '@/hooks/use-mobile';
import { GENERIC_WARNING, warningLines } from '@/lib/warning-text';
import { sendWithWarningsOn } from '@/lib/send-with-warnings';
import { waHoursLeft } from '@/lib/channel-rules';
import { isRowTap, pendingDraftThreads, quoteDraftThreads, ROW_TAP_IGNORE, unreadThreads } from '@/lib/hem';
import { calc, kr } from '@/lib/quote';
import { formatFullSwedishDateTime, formatSwedishTimestamp } from '@/lib/format-time';
import { Icon } from '../icon';
import { WaWindowNote, SendHelp } from '../wa-window-note';
import { DraftAttachments } from '../draft-attachments';
import { useEstim } from '../store-provider';
import { useWorkspace } from '../workspace-provider';
import { Avatar, Btn, EmptyState, Pill } from './controls';
import { anbudVisible } from '@/lib/anbud-flag';
import { Section, StatStrip } from './layout';
import { PROCEED_TEXT, hemProceed, proceedHemOn } from '@/lib/proceed-card';
import { NewRequest } from '../new-request';
import { quoteMetaFromData, quoteSummary } from '@/lib/quotes-overview';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { ConfirmDialog } from '../confirm-dialog';
import { Composer } from '../composer';
import { AttachedQuoteCard, attachedQuoteTitle } from './attached-quote-card';
import { priceBeforeJobOn } from '@/lib/price-before-job';
import { featurePartVisible } from '@/lib/feature-flag';
import { DraftOpenedPointer } from './draft-opened-pointer';
import { resumeOnboarding } from '@/lib/onboarding.functions';
import { customerOnboardingOpen } from '@/lib/onboarding-customer';
import { OnboardingHemCard } from './onboarding-hem-card';
import { useCustomerOnboarding } from './use-customer-onboarding';
import { canUseAiDraft } from '@/lib/can-use-ai-draft';
import { priceGapVisible, withoutPriceGap } from '@/lib/price-gap';
import { PriceGapBox } from '../price-gap-box';
import { JobBankBox } from '../job-bank-box';
import { jobAskVisible, withoutJobAsk } from '@/lib/job-bank';
import { priceChoiceVisible, withoutPriceChoice } from '@/lib/price-choice';
import { PriceChoiceBox } from '../price-choice-box';
import { PortalChoiceBox } from '../portal-choice-box';
import { caseTitle, casesCover, conversationTitle, hasWaitingChoice, withoutCaseChoiceWait } from '@/lib/case-conversations';
import { caseLabel } from '@/lib/thread-cases';
import { CaseHistories, CaseLabels, ReplyingTo, replyingInBoxOn, useCaseConversation } from '../case-conversation';

// Anbud cards are downloaded only when ANBUD_ENABLED is on and there are tenders to show.
const HemTenderItem = lazy(() => import('./hem-tenders').then(m => ({ default: m.HemTenderItem })));

const channelName = (ch: string) => demo.channels[ch as keyof typeof demo.channels]?.[0] ?? ch;

/** Hem (flag VITE_NEW_UI): what waits for the person. Sending happens only on a click of "Skicka". */
export function HemPage() {
  const { state, actions } = useEstim();
  const workspace = useWorkspace();
  const real = workspace.mode === 'real';
  const navigate = useNavigate();
  const pending = pendingDraftThreads(state.threads, state.drafts);
  const unread = unreadThreads(state.threads);
  const quotes = quoteDraftThreads(state.threads);
  const company = workspace.data?.company?.id;
  // Server flag ANBUD_ENABLED (off by default): off means no tender read and no Anbud section, link or count.
  const anbud = anbudVisible(workspace);
  // Same query key as the Anbud page, so the list is shared from cache.
  const tenders = useQuery({ queryKey: ['tenders', company], queryFn: fetchHemTenders, enabled: real && !!company && anbud });
  const tenderRows = real && anbud ? tenders.data ?? [] : [];
  const firstName = real ? workspace.data?.profile?.display_name?.trim().split(/\s+/)[0] : undefined;
  const open = (id: string) => { actions.select(id); markOpenFromHem(); void navigate({ to: '/inkorg' }); };
  const { onboarding, refetch } = useCustomerOnboarding();
  const openOnboarding = onboarding && customerOnboardingOpen(onboarding.status) ? onboarding : null;
  const resume = useServerFn(resumeOnboarding);
  const [resuming, setResuming] = useState(false);
  // Only one Granska panel open at a time; opening another closes the previous.
  const [reviewing, setReviewing] = useState<string | null>(null);
  const pendingIds = useMemo(() => new Set(pending.map(p => p.id)), [pending]);
  // "Granska offertutkast": open the quote on the side and, when it belongs to a reply waiting here, open that message on Hem too.
  const reviewQuote = (id: string) => {
    const target = state.threads.find(x => x.id === id);
    const match = pending.find(p => p.id === id || (Boolean(p.case?.conversation && target?.case?.conversation) && p.case!.conversation!.id === target!.case!.conversation!.id));
    if (match) setReviewing(match.id);
    actions.openDrawer(id);
  };
  // Right after login the owner lands in the wizard, unless they chose 'Gör klart senare'.
  useEffect(() => { if (openOnboarding && !openOnboarding.dismissed) void navigate({ to: '/kom-igang' }); }, [openOnboarding, navigate]);
  async function continueOnboarding() {
    setResuming(true);
    try { if (openOnboarding?.dismissed) { await resume(); await refetch(); } await navigate({ to: '/kom-igang' }); }
    finally { setResuming(false); }
  }
  // IP-H (PROCEED_CARD part 'hem'): customers who chose "Gå vidare" in the portal and have not had a new version.
  const proceeds = real ? state.threads.flatMap(t => {
    if (!proceedHemOn(workspace, t.ch)) return [];
    const p = hemProceed(t);
    return p ? [{ t, p }] : [];
  }) : [];
  const empty = !pending.length && !unread.length && !quotes.length && !tenderRows.length && !proceeds.length;
  // Key figures: read-only sums of what the lists below already show.
  const meta = useMemo(() => (real && workspace.data?.messages && workspace.data.audit ? quoteMetaFromData(workspace.data) : new Map()), [real, workspace.data]);
  const summary = quoteSummary(state.threads, meta);
  // Same figures as Offerter and the menu: every quote that is still a draft.
  const draftQuotes = quotes;
  const draftTotal = draftQuotes.reduce((sum, t) => sum + calc(t.q).betala, 0);
  const perChannel = new Map<string, number>();
  for (const t of pending) { const ch = state.drafts[t.id]?.ch ?? t.ch; perChannel.set(ch, (perChannel.get(ch) ?? 0) + 1); }
  const channelSplit = [...perChannel].map(([ch, n]) => `${n} ${ch === 'email' ? 'e-post' : channelName(ch)}`).join(' · ');
  const offers = (n: number) => `${n} ${n === 1 ? 'offert' : 'offerter'}`;
  const waitingParts = [pending.length ? `${pending.length} svar` : '', draftQuotes.length ? offers(draftQuotes.length) : ''].filter(Boolean);
  const waitingLine = waitingParts.length
    ? `${waitingParts.join(' och ')} väntar på din granskning. Inget skickas utan ditt ja.`
    : 'Inget väntar på dig just nu. Inget skickas utan ditt ja.';
  const [newRequest, setNewRequest] = useState(false);
  const startRequest = () => { if (real) setNewRequest(true); else { actions.simNew(); void navigate({ to: '/inkorg' }); } };

  return <div className="v2-page v2-hem">
    <header className="v2-page-head">
      <div className="min-w-0"><h1>{firstName ? `Hej ${firstName}!` : 'Hej!'}</h1><p className="v2-page-sub">{waitingLine}</p></div>
      <div className="v2-page-actions"><Btn variant="primary" className="v2-new-quote" icon="plus" onClick={startRequest}>Ny förfrågan</Btn></div>
    </header>
    {!empty && <nav className="v2-hem-jump" aria-label="Hoppa till">
      {pending.length > 0 && <a href="#hem-approve-heading">Svarsutkast <b>{pending.length}</b></a>}
      {proceeds.length > 0 && <a href="#hem-proceed-heading">{PROCEED_TEXT.hemTitle} <b>{proceeds.length}</b></a>}
      {unread.length > 0 && <a href="#hem-new-heading">Nya <b>{unread.length}</b></a>}
      {quotes.length > 0 && <a href="#hem-quotes-heading">Offertutkast <b>{quotes.length}</b></a>}
      {tenderRows.length > 0 && <a href="#hem-tenders-heading">Anbud <b>{tenderRows.length}</b></a>}
    </nav>}
    <div className="v2-page-body">
      <StatStrip label="Läget just nu" items={[
        { label: 'Svar att godkänna', value: pending.length, sub: channelSplit || 'Inga just nu' },
        { label: 'Offertutkast att granska', value: kr(draftTotal), sub: `${draftQuotes.length} utkast` },
        { label: 'Skickade, väntar på svar', value: kr(summary.openTotal), sub: offers(summary.openCount) },
        { label: `Vunnet i ${summary.month}`, value: kr(summary.wonTotal), sub: offers(summary.wonCount) },
      ]} />
      {openOnboarding && <OnboardingHemCard steps={openOnboarding.steps} busy={resuming} onContinue={() => void continueOnboarding()} />}
      {empty ? <EmptyState title="Allt är besvarat. Nya förfrågningar hamnar här." /> : <div className="v2-hem-grid">
        <div className="v2-hem-main">
          {pending.length > 0 && <section className="v2-hem-approve" aria-labelledby="hem-approve-heading">
            <div className="v2-section-head">
              <h2 id="hem-approve-heading" className="v2-section-title"><span className="v2-count" aria-hidden="true">{pending.length}</span><span className="truncate"><span className="sr-only">{pending.length} </span>Svarsutkast</span></h2>
              <Link to="/inkorg" className="v2-hem-link">Visa alla</Link>
            </div>
            <div className="v2-hem-approve-list">{pending.map(t => <PendingItem key={t.id} thread={t} real={real} expanded={reviewing === t.id} onToggle={() => setReviewing(r => r === t.id ? null : t.id)} onOpen={open} onSelectReview={id => { if (pendingIds.has(id)) setReviewing(id); }} onSend={id => actions.send(id)} />)}</div>
          </section>}
        </div>
        <div className="v2-hem-side">
          {proceeds.length > 0 && <Section id="hem-proceed" label={PROCEED_TEXT.hemTitle} count={proceeds.length}>
            {proceeds.slice(0, 5).map(({ t, p }) => <button key={t.id} type="button" className="v2-tile v2-hem-row" aria-label={`${PROCEED_TEXT.hemOpen}: ${p.name}`} onClick={() => open(t.id)}>
              <Avatar name={p.name || '?'} />
              <span className="min-w-0"><b className="truncate">{p.nr ? PROCEED_TEXT.heading(p.name, p.nr) : p.name}</b>
                {p.cardName && <span className="v2-hem-muted truncate">{PROCEED_TEXT.hemCard(p.cardName)}</span>}
                {p.message && <span className="v2-hem-muted v2-hem-proceed-msg">{PROCEED_TEXT.message} {p.message}</span>}</span>
              <span className="v2-hem-muted whitespace-nowrap tabular-nums">{p.at ? <time dateTime={p.at} title={formatFullSwedishDateTime(p.at)}>{formatSwedishTimestamp(p.at)}</time> : t.time}</span>
            </button>)}
          </Section>}
          {unread.length > 0 && <Section id="hem-new" label={unread.length === 1 ? 'Ny förfrågan' : 'Nya förfrågningar'} count={unread.length} action={<Link to="/inkorg" className="v2-hem-link">Visa alla</Link>}>
            {unread.slice(0, 5).map(t => <button key={t.id} type="button" className="v2-tile v2-hem-row" onClick={() => open(t.id)}>
              <Avatar name={t.name || '?'} />
              <span className="min-w-0"><b className="truncate">{t.job || t.name}</b><span className="v2-hem-muted truncate">{t.name}, {channelName(t.ch).toLowerCase()}</span></span>
              <span className="v2-hem-muted whitespace-nowrap tabular-nums">{t.lastMessageAt ? <time dateTime={t.lastMessageAt} title={formatFullSwedishDateTime(t.lastMessageAt)}>{t.time}</time> : t.time}</span>
            </button>)}
          </Section>}
          {quotes.length > 0 && <Section id="hem-quotes" label="Offertutkast" count={quotes.length} action={<Link to="/offerter" className="v2-hem-link">Visa alla</Link>}>
            {quotes.slice(0, 5).map(t => {
              const link = casesCover(workspace, t) ? caseLabel(t, state.threads) : null;
              return <button type="button" key={t.id} className="v2-tile v2-hem-row v2-hem-row-plain" aria-label={`Granska offertutkast till ${t.name}`} onClick={() => reviewQuote(t.id)}>
                <span className="min-w-0"><b className="truncate">{casesCover(workspace, t) ? caseTitle(t) : (t.job || t.name)}</b><span className="v2-hem-muted truncate">{t.name}{t.q ? ` · #${t.q.nr}` : ''}{link ? ` · ${link.text}` : ''}</span></span>
                <span className="v2-hem-row-amount shrink-0 ml-auto">{t.q ? kr(calc(t.q).betala) : ''}<span aria-hidden="true"><Icon name="chev" /></span></span>
              </button>;
            })}
          </Section>}
          {tenderRows.length > 0 && <Section id="hem-tenders" label="Anbud" count={tenderRows.length} action={<Link to="/anbud" className="v2-hem-link">Visa alla</Link>}>
            <Suspense fallback={null}>{tenderRows.slice(0, 3).map(t => <HemTenderItem key={t.id} tender={t} company={company} />)}</Suspense>
          </Section>}
        </div>
      </div>}
    </div>
    {real && newRequest && <NewRequest onClose={() => setNewRequest(false)} />}
  </div>;
}

/**
 * Whether Hem is shown at a phone's width (the app's mobile breakpoint). The width is read before the first paint, so
 * on a phone the send button asks for confirmation from the first frame and never sends with one tap by mistake.
 */
function useHemMobile() {
  const [mobile, setMobile] = useState(false);
  useLayoutEffect(() => {
    const update = () => setMobile(window.innerWidth < MOBILE_BREAKPOINT);
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return mobile;
}

function PendingItem({ thread: t, real, expanded, onToggle, onOpen, onSelectReview, onSend }: { thread: Thread; real: boolean; expanded: boolean; onToggle: () => void; onOpen: (id: string) => void; onSelectReview: (id: string) => void; onSend: (id: string) => void }) {
  const { state, actions } = useEstim();
  const workspace = useWorkspace();
  // CASES: when covered, group the conversation's cases, show CaseLabels/CaseChoiceBoxes and act on the answering case.
  const conv = useCaseConversation(t, workspace);
  const rt = conv?.drafting ?? t;
  const d = state.drafts[rt.id];
  const convMsgs = useMemo(() => (conv ? conv.messages.map(e => e.message) : rt.msgs), [conv, rt.msgs]);
  // SEND_WITH_WARNINGS: with the part on for the conversation's channel, a draft that waits for review does not lock the button.
  const reviewedMaySend = real && sendWithWarningsOn(workspace, rt.ch);
  const gate = canSendDraft(rt, d, real, reviewedMaySend);
  // Price box (PRICE_GAP_BOX): empty with the flag off, so the review is unchanged.
  // Job bank (JOB_BANK): empty with the flag off; it comes before the price box.
  const jobAsk = real && canUseAiDraft(convMsgs) ? jobAskVisible(workspace, rt.ch, d) : [];
  const gap = real && canUseAiDraft(convMsgs) && !jobAsk.length ? priceGapVisible(workspace.data?.priceGapChannels, rt.ch, d) : [];
  // Price choice (QUOTE_KEEP_EDITS): empty with the flag off.
  const choice = real && canUseAiDraft(convMsgs) && !gap.length ? priceChoiceVisible(workspace.data?.quoteKeepEditsChannels, rt.ch, d) : [];
  const choiceWait = Boolean(conv && hasWaitingChoice(conv.cases));
  const rawWarn = jobAsk.length ? withoutJobAsk(d?.warn) : gap.length ? withoutPriceGap(d?.warn) : choice.length ? withoutPriceChoice(d?.warn) : d?.warn ?? [];
  // Shown to the person in plain Swedish (src/lib/warning-text.ts); the saved texts stay as they are. A draft held for
  // review always says why, also when only the question list's notices were left.
  const shownWarn = warningLines(choiceWait ? withoutCaseChoiceWait(rawWarn) : rawWarn);
  const warn = shownWarn.length || !(real && d?.review && !d.edited) ? shownWarn : [GENERIC_WARNING];
  const warnLines = warn;
  const quoteAttIndex = d?.att.findIndex(a => a.startsWith('Offert')) ?? -1;
  const withQuote = Boolean(rt.q && quoteAttIndex >= 0);
  const otherAtts = (d?.att ?? []).map((label, index) => ({ label, index })).filter(({ index }) => !(withQuote && index === quoteAttIndex));
  const draftDocIds = real && (d?.ch === 'wa' || d?.ch === 'email') ? workspace.data?.drafts?.find(row => row.thread_id === rt.id)?.document_ids : null;
  const waDocs = Array.isArray(draftDocIds)
    ? (draftDocIds as string[]).map(id => ({ id, name: workspace.data?.documentLibrary?.find(doc => doc.id === id)?.name ?? 'Dokument borttaget' }))
    : [];
  const panelId = `hem-review-${t.id}`;
  const hoursLeft = real && (d?.ch ?? rt.ch) === 'wa' ? waHoursLeft(rt.waLast) : null;
  const aiBusy = Boolean(real && d?.busy && !d?.sending);
  const lastIn = [...convMsgs].reverse().find(m => m.from === 'kund');
  const caseLink = conv ? caseLabel(rt, state.threads) : null;
  const summaryJob = conv ? conversationTitle(conv.cases, rt) : t.job;
  const [view, setView] = useState<'reply' | 'received'>('reply');
  const [editing, setEditing] = useState(false);
  // Plan item 3: "Skicka" sends with one tap on the computer. In the mobile view the row's button sits where the draft
  // may not have been read yet, so it first asks with the app's confirmation; nothing is sent until its Skicka.
  const isMobile = useHemMobile();
  const [confirmSend, setConfirmSend] = useState(false);
  const sendTapped = () => { if (isMobile) setConfirmSend(true); else onSend(rt.id); };
  const startEditing = () => { setView('reply'); setEditing(true); };
  // PRICE_BEFORE_NEW_JOB: while the price box or "Gör ni detta?" waits, the reply is not edited here either (as the inbox's locked bottom row).
  const priceLocks = (jobAsk.length > 0 || gap.length > 0) && priceBeforeJobOn(workspace, rt.ch);
  // LOOK_FIXES part estimate_label: an estimate is called "Prisuppskattning #…" wherever this row names the attached quote.
  const quoteName = rt.q ? attachedQuoteTitle(`Offert #${rt.q.nr}`, rt.q.prisform, featurePartVisible(workspace, 'LOOK_FIXES', 'estimate_label')) : '';
  // A tap anywhere on the row opens or closes the review, like Granska/Dölj. Swipes and scrolls (the press moved),
  // text selection, the row's own controls, the open review and portalled menus are left alone.
  const pressStart = useRef<{ x: number; y: number } | null>(null);
  function onRowClick(e: ReactMouseEvent<HTMLElement>) {
    const start = pressStart.current;
    pressStart.current = null;
    const target = e.target as Element;
    if (!e.currentTarget.contains(target) || target.closest(ROW_TAP_IGNORE)) return;
    if (!isRowTap(start, { x: e.clientX, y: e.clientY }, window.getSelection()?.toString() ?? '')) return;
    onToggle();
  }
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (editing && view === 'reply') panel.current?.querySelector('textarea')?.focus(); }, [editing, view]);
  const located = expanded && (state.drawer === rt.id || Boolean(conv?.cases.some(c => c.id === state.drawer)));
  // On opening, bring the review panel to the middle of the screen (phones above all).
  useEffect(() => {
    if (!expanded) { setView('reply'); setEditing(false); return; }
    const el = panel.current;
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [expanded]);
  const contact = [rt.email, rt.phone].filter(v => v && v !== '—').join(' · ');
  // While editing, only Klar remains, inside the edit box beside the channel choice; Skicka, Offertutkast and Inkorgen
  // return after Klar (the quote opens from its card meanwhile).
  const inEditor = editing && view === 'reply' && Boolean(d);
  const showDraftLabel = gap.length === 0 && choice.length === 0 && !(choiceWait && !d?.text?.trim() && !aiBusy);
  const decision = <div className="v2-hem-review-decision">
    <Btn variant="tonal" className={`v2-hem-review-edit${editing ? ' is-done' : ''}`} {...(editing ? { icon: 'check' } : {})} aria-label={editing ? `Avsluta redigering till ${rt.name}` : `Redigera svarsutkast till ${rt.name}`} title={editing ? 'Klar' : 'Redigera svarsutkast'} disabled={!d || Boolean(d.busy) || (!editing && priceLocks)} onClick={() => editing ? setEditing(false) : startEditing()}><span className="v2-hem-edit-label">{editing ? 'Klar' : 'Redigera'}</span></Btn>
    {!editing && <SendHelp whatsapp={Boolean(gate.note) && !d?.busy && !d?.sending} reason={!gate.ok ? gate.reason : undefined}><Btn variant="primary" className="confirm-send" onClick={sendTapped} disabled={!gate.ok || Boolean(d?.sending)} aria-label={`Skicka till ${rt.name} (granskat)`}>{d?.sending ? 'Skickar…' : 'Skicka'}</Btn></SendHelp>}
  </div>;
  return <article className={`v2-hem-item${expanded ? ' is-open' : ''}`} onPointerDown={e => { pressStart.current = { x: e.clientX, y: e.clientY }; }} onClick={onRowClick}>
    <Avatar name={rt.name || '?'} />
    <div className="v2-hem-item-body">
      <div className="v2-hem-item-line">
        <h3 className="v2-hem-item-title">{withQuote ? `Offert till ${rt.name}` : `Svara ${rt.name}`}</h3>
        {!(real && (d?.ch ?? rt.ch) === 'sms') && <Pill icon={channelIcon(d?.ch ?? rt.ch)}>{channelName(d?.ch ?? rt.ch)}</Pill>}{withQuote && rt.q && <Pill>{quoteName}</Pill>}{caseLink && <Pill>{caseLink.text}</Pill>}{gap.length > 0 && <Pill icon="warn" tone="warn">Pris saknas</Pill>}{choiceWait && <Pill icon="warn" tone="warn">Nytt jobb</Pill>}{hoursLeft !== null && <Pill icon="warn" tone="warn">Svara inom {hoursLeft < 1 ? '1 h' : `${hoursLeft} h`}</Pill>}
      </div>
      {gate.note && <div className="v2-hem-wa-note"><WaWindowNote /></div>}
      {summaryJob && <p className="v2-hem-item-sum">{summaryJob}</p>}
    </div>
    <div className="v2-hem-actions">
      <Btn variant="tonal" onClick={onToggle} aria-expanded={expanded} aria-controls={panelId} aria-label={`Granska ${rt.name}`}>{expanded ? 'Dölj' : 'Granska'}<span className={`v2-hem-chev${expanded ? ' up' : ''}`} aria-hidden="true"><Icon name="chev" /></span></Btn>
      <SendHelp whatsapp={Boolean(gate.note) && !d?.busy && !d?.sending} reason={!gate.ok ? gate.reason : undefined}><Btn variant="primary" className="confirm-send" onClick={sendTapped} disabled={!gate.ok || Boolean(d?.sending)} aria-label={`Skicka till ${rt.name}`}>{d?.sending ? 'Skickar…' : 'Skicka'}</Btn></SendHelp>
    </div>
    {expanded && <div id={panelId} ref={panel} className={`v2-hem-review${located ? ' v2-hem-review-located' : ''}`}>
      {conv && <><CaseHistories view={conv} openId={rt.id} /><CaseLabels view={conv} threads={state.threads} onSelectCase={onOpen} /></>}
      <div className="v2-hem-review-who">
        <b>{rt.name}</b>
        {contact && <span>{contact}</span>}
        {rt.addr && rt.addr !== '—' && <span>{rt.addr}</span>}
        {lastIn && <span className="v2-hem-review-recv"><Icon name={channelIcon(lastIn.ch ?? rt.ch)} />Mottaget {lastIn.sentAt ? <time dateTime={lastIn.sentAt} title={formatFullSwedishDateTime(lastIn.sentAt)}>{receivedAt(lastIn)}</time> : receivedAt(lastIn)}</span>}
      </div>
      {(lastIn || (d && !editing)) && <div className="v2-hem-review-tabrow">
        {lastIn && <button type="button" className="v2-hem-review-tabs" aria-label={view === 'reply' ? 'Visa mottaget' : 'Visa svarsutkast'} onClick={() => setView(v => v === 'reply' ? 'received' : 'reply')}>
          <span data-on={view === 'received'}>Mottaget</span><span data-on={view === 'reply'}>Svarsutkast</span>
        </button>}
        {d && !editing && <Btn variant="tonal" icon="edit" className="v2-hem-review-pencil" aria-label={`Redigera svaret till ${rt.name}`} title="Redigera svarsutkast" disabled={Boolean(d.busy) || priceLocks} onClick={startEditing} />}
      </div>}
      {view === 'received' && lastIn ? <>
        <p className="v2-hem-review-label">Senast mottaget från {rt.name}</p>
        <p className="v2-hem-review-text">{lastIn.text?.trim() || 'Inget innehåll.'}</p>
      </> : <>
      {editing && d ? <div className="v2-ib-reply v2-ib-reply-dark v2-hem-composer"><Composer thread={rt} embedded footer={decision} /></div> : <>
      {conv && (replyingInBoxOn(workspace, true) ? <div className="case-replying-strong"><ReplyingTo view={conv} /></div> : <ReplyingTo view={conv} />)}
      {real && <PortalChoiceBox thread={rt} />}
      {real && <DraftTools thread={rt} priceWaits={jobAsk.length > 0 || gap.length > 0} warnings={warnLines} onSelectCase={onSelectReview} />}
      {showDraftLabel && <p className="v2-hem-review-label">Meddelande som skickas</p>}
      {aiBusy && gap.length === 0 && choice.length === 0 && <p className="v2-hem-review-busy" role="status"><span className="spin" aria-hidden="true" /><span>AI uppdaterar svarsutkastet…</span></p>}
      {jobAsk.length > 0 ? <JobBankBox threadId={rt.id} names={jobAsk} busy={Boolean(d?.busy)} /> : gap.length > 0 ? <PriceGapBox threadId={rt.id} names={gap} busy={Boolean(d?.busy)} channel={rt.ch} /> : choice.length > 0 ? <PriceChoiceBox threadId={rt.id} names={choice} busy={Boolean(d?.busy)} /> : (d?.text?.trim() || (!aiBusy && !choiceWait)) && <p className={`v2-hem-review-text${aiBusy ? ' is-busy' : ''}`}>{d?.text?.trim() || 'Inget utkast ännu.'}</p>}
      {withQuote && rt.q && d && <AttachedQuoteCard label={d.att[quoteAttIndex]!} quote={rt.q} onOpen={() => actions.openDrawer(rt.id)} />}
      {(otherAtts.length > 0 || waDocs.length > 0) && <div className="v2-hem-review-atts">
        <p className="v2-hem-review-label">Bilagor</p>
        <div className="v2-hem-review-pills">
          {otherAtts.map(({ label, index }) => <span className="v2-hem-review-pill" key={`${label}-${index}`}>
            <Icon name={label.startsWith('Offert') ? 'offert' : 'clip'} />
            <span className="truncate">{label}</span>
          </span>)}
          {waDocs.map(doc => <span className="v2-hem-review-pill" key={doc.id}>
            <Icon name="clip" />
            <span className="truncate">{doc.name}</span>
          </span>)}
        </div>
      </div>}
      {real && d && <DraftAttachments threadId={rt.id} channel={d.ch} look="hem" readOnly />}
      </>}
      </>}
      {!inEditor && <div className="v2-hem-review-foot">
        {d && !(real && d.ch === 'sms') && <p className="v2-hem-review-recv v2-hem-muted m-0 text-sm"><Icon name={channelIcon(d.ch)} />Skickas via {d.ch === 'email' ? 'e-post' : channelName(d.ch)}{withQuote && rt.q ? ` med ${quoteName}` : ''}</p>}
        <div className="v2-hem-review-actions">
          <div className="v2-hem-review-nav">
            {rt.q && <Btn variant="tonal" icon="offert" onClick={() => actions.openDrawer(rt.id)}>Offertutkast</Btn>}
            <Btn variant="tonal" icon="inbox" onClick={() => onOpen(rt.id)}>Inkorgen</Btn>
          </div>
          {decision}
        </div>
      </div>}
    </div>}
    {located && <DraftOpenedPointer target={panel} />}
    {real && (rt.deliveryError ?? t.deliveryError) && <p className="v2-hem-error" role="alert"><Icon name="warn" />{rt.deliveryError ?? t.deliveryError}</p>}
    <ConfirmDialog open={confirmSend} onOpenChange={setConfirmSend} title={`Skicka svaret till ${rt.name}?`}
      description="Vill du läsa igenom svaret först? Välj Avbryt och tryck på Granska." confirmLabel="Skicka"
      onConfirm={() => { setConfirmSend(false); onSend(rt.id); }} />
  </article>;
}

/** Full relative date and time when known (real mode), otherwise the stored clock time. */
function receivedAt(m: { time: string; sentAt?: string }): string {
  return formatSwedishTimestamp(m.sentAt, undefined, { lowercase: true }) || m.time;
}
