import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { featurePartVisible, featureVisible } from '@/lib/feature-flag';
import { List } from 'lucide-react';
import { consumeOpenFromHem, onOpenFromHem } from './open-from-hem';
import { inboxChannels } from './inbox-channels';
import demo from '@/data/demo.json';
import { channelIcon, filterThreads, type Thread } from '@/data/inbox';
import { waitingForPerson } from '@/lib/hem';
import { customerKeyOf, latestActivityOrder } from '@/lib/inbox-layout';
import { collapsedCount, nextDraftCompact, visibleRecent } from '@/lib/inbox-thread-view';
import { telHref } from '@/lib/real-presentation';
import { formatFullSwedishDateTime } from '@/lib/format-time';
import { calc, kr } from '@/lib/quote';
import { threadUiStatus } from '@/lib/ui-status';
import { AUTO_REPLY_TEXTS } from '@/lib/channel-autoreply';
import { isOwnerRole } from '@/lib/owner-ai-settings';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { AppShell } from '../app-shell';
import { Icon } from '../icon';
import { ONGOING_TEXT, craftsmanSteps, ongoingItems, ongoingOn } from '@/lib/ongoing';
import { canUseAiDraft } from '@/lib/can-use-ai-draft';
import { jobAskVisible } from '@/lib/job-bank';
import { priceGapVisible } from '@/lib/price-gap';
import { caseTitle } from '@/lib/case-conversations';
import { OngoingList } from '../ongoing-list';
import { useHistoryArrived, useLoadOlderOnScroll, useOlderMessagesStart, useShowAfter, useThreadHistory } from '../thread-history-hook';
import { useEstim } from '../store-provider';
import { scrollPane, scrollPort, scrolledDown, useOnScroll, useStayAtPaneEnd } from '../scroll-pane';
import { useWorkspace } from '../workspace-provider';
import { Message } from '../message';
import { Composer } from '../composer';
import { ArrowDown, UserRound } from 'lucide-react';
import { StatusCard } from '../status-card';
import { ContextPanel } from '../context-panel';
import { ConfirmDialog } from '../confirm-dialog';
import { CustomerHub } from '../customer-hub';
import { NewRequest, type RequestPrefill } from '../new-request';
import { SamtalCallPane } from '../samtal-inbox';
import { pendingCallThreads, SAMTAL_ITEM, useSamtalCalls } from '../samtal-inbox-data';
import { Avatar, Btn, Pill, Sheet } from './index';
import { activeInList, casesCover, conversationCard, conversationEntries, conversationKey, WON_OPEN_TEXT, wonStaysOpen, type ConversationMessage } from '@/lib/case-conversations';
import { useNewUi } from '@/lib/new-ui';
import { CaseChoiceBoxes, caseChoiceInRow, CaseHistories, CaseLabels, CaseMessageMenu, CaseQuotes, ReplyingTo, replyingInBoxOn, caseTags, useCaseConversation } from '../case-conversation';

const chLabel = (ch: string) => (demo.channels as Record<string, string[]>)[ch]?.[0] ?? ch;

export function InboxV2() {
  const { state, actions } = useEstim();
  const { threads, sel: selected, filter } = state;
  const workspace = useWorkspace(), real = workspace.mode === 'real';
  const waitingList = useMemo(() => waitingForPerson(threads, state.drafts), [threads, state.drafts]);
  const waiting = waitingList.length;
  const current = threads.find(t => t.id === selected);
  const [newRequest, setNewRequest] = useState<false | { prefill?: RequestPrefill }>(false);
  const [mobileThread, setMobileThread] = useState(() => consumeOpenFromHem() && Boolean(current));
  const [viewingHubKey, setViewingHubKey] = useState<string | null>(null);
  const [callsOnly, setCallsOnly] = useState(false);
  // Vunna is a view of this inbox only; the shared filter value stays as the existing look knows it.
  const [wonOnly, setWonOnly] = useState(false);
  const [callSel, setCallSel] = useState<string | null>(null);
  // The search can ask for a conversation while the inbox is already on screen.
  useEffect(() => onOpenFromHem(() => { setCallSel(null); setViewingHubKey(null); setMobileThread(true); }), []);

  // Same ordering as the existing inbox.
  const orderedThreads = useMemo(() => {
    if (!real) return threads;
    const activity = new Map(workspace.data?.threads.map(t => [t.id, Math.max(Date.parse(t.last_message_at), Date.parse(t.updated_at))]));
    workspace.data?.drafts.forEach(d => activity.set(d.thread_id, Math.max(activity.get(d.thread_id) ?? 0, Date.parse(d.updated_at))));
    return latestActivityOrder(threads, activity);
  }, [real, threads, workspace.data?.threads, workspace.data?.drafts]);
  const samtalCalls = useSamtalCalls();
  const callItems = useMemo(() => (real ? pendingCallThreads(samtalCalls) : []), [real, samtalCalls]);

  const groups = useMemo(() => {
    const all = [...callItems, ...orderedThreads];
    // Won jobs live under Vunna and are left out of the active lists.
    // CASES: a won case with something unread (a question after the win) stays in the active lists; without cases no
    // thread carries a conversation and this is today's rule.
    // "Väntar på dig" also lists what the number counts under CASES (a draft on a won case, a pending case choice).
    const active = new Set(filterThreads(all, filter).filter(activeInList).map(t => t.id));
    if (filter === 'mig') for (const t of waitingList) active.add(t.id);
    const list = callsOnly ? all.filter(t => t.id.startsWith(SAMTAL_ITEM)) : wonOnly ? filterThreads(all, 'vunna') : all.filter(t => active.has(t.id));
    const byCustomer = new Map<string, Thread[]>();
    for (const t of all) { const k = customerKeyOf(t); byCustomer.set(k, [...(byCustomer.get(k) ?? []), t]); }
    // CASES: one card per conversation; its lead case (the one waiting for you, else the newest), its title and the
    // number of the customer's conversations. Null for a thread without a conversation: today's card.
    const seen = new Map<string, { key: string; primary: Thread; all: Thread[]; title?: string; count?: number }>();
    for (const t of list) {
      const k = customerKeyOf(t);
      if (seen.has(k)) continue;
      const mine = byCustomer.get(k) ?? [t];
      const card = conversationCard(t, mine, all);
      seen.set(k, card ? { key: k, primary: card.lead, all: mine, title: card.title, count: card.conversations } : { key: k, primary: t, all: mine });
    }
    return [...seen.values()];
  }, [callItems, orderedThreads, filter, callsOnly, wonOnly, waitingList]);

  // Customers in "Alla", shown as a quiet number beside the filter.
  const allCount = useMemo(() => new Set([...callItems, ...orderedThreads].filter(t => t.status !== 'vunnen').map(customerKeyOf)).size, [callItems, orderedThreads]);

  const currentKey = current ? customerKeyOf(current) : '';
  // CASES: the overview lists one entry per conversation (its lead case, with the conversation's title); without cases
  // conversationEntries returns the threads as they are.
  const customerThreads = useMemo(() => currentKey ? conversationEntries(orderedThreads.filter(t => customerKeyOf(t) === currentKey)) : [], [orderedThreads, currentKey]);
  const showingHub = Boolean(viewingHubKey) && customerThreads.length > 1;

  // Same select as the existing inbox: the hub only points at the customer.
  function select(id: string, customerKey?: string, isMulti?: boolean) {
    if (id.startsWith(SAMTAL_ITEM)) { setCallSel(id); setViewingHubKey(null); setMobileThread(true); return; }
    setCallSel(null);
    if (isMulti && customerKey) actions.update(s => { s.sel = id; });
    else actions.select(id);
    setViewingHubKey(isMulti && customerKey ? customerKey : null);
    setMobileThread(true);
  }

  const filterBtn = (on: boolean, label: React.ReactNode, onClick: () => void) =>
    <button type="button" className={`v2-ib-filter${on ? ' on' : ''}`} aria-pressed={on} onClick={onClick}>{label}</button>;

  return <AppShell waiting={waiting} onReset={actions.reset}>
    <div className={`v2-ib v2-fill${mobileThread ? ' v2-ib-open' : ''}`}>
      <section className="v2-ib-list" aria-label="Inkorg">
        {/* From 1280px the heading and the filters stay while the requests scroll below them (v2.css). */}
        <div className="v2-ib-list-head">
          <div className="v2-ib-head">
            <h1>Inkorg</h1>
            <Btn variant="primary" icon="plus" onClick={() => { if (real) setNewRequest({}); else actions.simNew(); }}>{real ? 'Ny förfrågan' : 'Simulera ny förfrågan'}</Btn>
          </div>
          <div className="v2-ib-filters" aria-label="Filtrera inkorgen">
            {filterBtn(!callsOnly && !wonOnly && filter === 'mig', <><span className="v2-count" aria-hidden="true">{waiting}</span><span className="sr-only">{waiting} </span>Väntar på dig</>, () => { setCallsOnly(false); setWonOnly(false); actions.update(s => { s.filter = 'mig'; }); })}
            {filterBtn(!callsOnly && !wonOnly && filter === 'alla', <>Alla<span className="v2-ib-filter-num" aria-hidden="true">{allCount}</span></>, () => { setCallsOnly(false); setWonOnly(false); actions.update(s => { s.filter = 'alla'; }); })}
            {filterBtn(wonOnly, 'Vunna', () => { setCallsOnly(false); setWonOnly(true); })}
            {callItems.length > 0 && filterBtn(callsOnly, 'Samtal', () => { setWonOnly(false); setCallsOnly(true); })}
          </div>
        </div>
        <div className="v2-ib-cards v2-scroll" role="region" aria-label="Förfrågningar" tabIndex={0}>
          {groups.map(g => {
            const t = g.primary, st = threadUiStatus(t.status), on = g.all.some(x => x.id === (callSel ?? selected));
            const count = g.count ?? g.all.length;
            return <button type="button" key={g.key} data-testid="inbox-card" className={`v2-ib-card${on ? ' on' : ''}`} aria-pressed={on} aria-label={t.name}
              onClick={() => select(t.id, g.key, count > 1)}>
              <span className="v2-ib-card-identity">
                <Avatar name={t.name} />
                <span className="v2-ib-card-channels">
                  {inboxChannels(g.all).map(ch => <span key={ch} title={chLabel(ch)}><Icon name={channelIcon(ch)} /><span className="sr-only">{chLabel(ch)}</span></span>)}
                </span>
              </span>
              <span className="v2-ib-card-body">
                <span className="v2-ib-card-top"><b className="truncate">{t.name}</b><span className="v2-ib-time">{!t.read && <span className="v2-ib-dot" aria-label="Oläst" />}{t.lastMessageAt ? <time dateTime={t.lastMessageAt} title={formatFullSwedishDateTime(t.lastMessageAt)}>{t.time}</time> : t.time}</span></span>
                <span className="v2-ib-card-job truncate">{g.title ?? t.job}</span>
                <span className="v2-ib-card-meta"><Pill tone={st.tone}>{st.label}</Pill>{count > 1 && <span className="v2-ib-many" title={`${count} konversationer`}><List aria-hidden="true" /><span>{count}</span><span className="v2-ib-many-label"> konversationer</span></span>}</span>
              </span>
            </button>;
          })}
          {groups.length === 0 && <p className="v2-ib-empty">Inget här just nu.</p>}
        </div>
      </section>

      <section className="v2-ib-thread" aria-label="Öppen konversation">
        {callSel ? <div className="v2-card v2-scroll"><MobileBack onBack={() => { setMobileThread(false); setCallSel(null); }} /><SamtalCallPane id={callSel} onDone={id => { setCallSel(null); if (id) actions.select(id); }} /></div>
          : current && showingHub ? <div className="v2-card v2-ib-hubcard v2-scroll">
            <MobileBack onBack={() => { setMobileThread(false); setViewingHubKey(null); }} />
            <CustomerHub customerName={current.name} customerInitials={current.ini} customerPlace={current.place} threads={customerThreads} allThreads={orderedThreads} selectedThreadId={current.id} real={real}
              onSelectThread={id => { actions.select(id); setViewingHubKey(null); }}
              onNewConversation={() => {
                if (!real) { actions.simNew(); return; }
                const known = (v: string) => (v === '—' ? '' : v);
                const channel = current.ch === 'wa' || current.ch === 'sms' || current.ch === 'form' ? current.ch : current.ch === 'samtal' ? 'sms' : 'email';
                setNewRequest({ prefill: { name: current.name, email: known(current.email), phone: known(current.phone), address: known(current.addr), place: current.place, channel } });
              }} />
          </div>
          : current ? <ThreadV2 key={current.case?.conversation ? conversationKey(current) : current.id} thread={current} onBack={() => { if (customerThreads.length > 1) { setViewingHubKey(currentKey); return; } setMobileThread(false); setViewingHubKey(null); }} />
          : null}
      </section>
    </div>
    {real && newRequest && <NewRequest prefill={newRequest.prefill} onClose={() => setNewRequest(false)} />}
  </AppShell>;
}

// Same breakpoint as the Inkorg two-column layout in v2.css (1280px).
const MOBILE_QUERY = '(max-width: 1279px)';
function useInboxMobile() {
  return useSyncExternalStore(
    cb => { const m = window.matchMedia(MOBILE_QUERY); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb); },
    () => window.matchMedia(MOBILE_QUERY).matches,
    () => false);
}

function MobileBack({ onBack }: { onBack: () => void }) {
  return <button type="button" className="v2-ib-back" onClick={onBack}><Icon name="back" />Inkorg</button>;
}

/** Where the name goes in the folded header on phones; null is a row of its own. */
type NameRow = 'inkorg' | 'arrow' | null;

/**
 * Phones: on the row of the actions, after "Inkorg", while the name fits there (v2.css, .v2-ib-band-one-row); after
 * the arrow alone while dropping the word is what makes it fit (.v2-ib-band-arrow). That row is the back button, the
 * name, the handle, the room left in between and the actions: four gaps. Without a layout (tests) every measure is
 * zero, and then the name keeps a row of its own.
 */
function nameRow(band: HTMLElement | null): NameRow {
  const back = band?.querySelector<HTMLElement>('.v2-ib-back');
  const word = band?.querySelector<HTMLElement>('.v2-ib-back-word');
  const name = band?.querySelector<HTMLElement>('.v2-ib-name');
  const handle = band?.querySelector<HTMLElement>('.v2-ib-band-handle');
  const actions = band?.querySelector<HTMLElement>('.v2-ib-band-actions');
  if (!band || !back || !word || !name || !actions) return null;
  const style = getComputedStyle(band), button = getComputedStyle(back);
  const room = band.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  // The arrow, which is always shown; the grid stretches the button over the room of its column, so not its box.
  const arrow = (back.querySelector('svg')?.getBoundingClientRect().width ?? 0) + parseFloat(button.paddingLeft) + parseFloat(button.paddingRight);
  if (!(arrow > 0 && room > 0)) return null;
  // The name as wide as its text is: its row stretches it over its room, and can cut it short.
  const parts = [...name.children].filter((part): part is HTMLElement => part instanceof HTMLElement && part.offsetWidth > 0);
  const whole = parts.reduce((sum, part) => sum + part.scrollWidth, 0) + (parts.length - 1) * (parseFloat(getComputedStyle(name).columnGap) || 0);
  const rest = whole + (handle?.offsetWidth ?? 0) + actions.offsetWidth + 4 * (parseFloat(style.columnGap) || 0);
  if (arrow + (parseFloat(button.columnGap) || 0) + word.scrollWidth + rest <= room) return 'inkorg';
  return arrow + rest <= room ? 'arrow' : null;
}

export function ThreadV2({ thread: t, onBack }: { thread: Thread; onBack: () => void }) {
  const { state, actions } = useEstim();
  const newUi = useNewUi();
  const workspace = useWorkspace(), real = workspace.mode === 'real';
  const tel = real ? telHref(t.phone) : null;
  const isWon = t.status === 'vunnen';
  const [confirmWon, setConfirmWon] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [splitKey, setSplitKey] = useState<string | null>(null);
  const showAll = useRef<HTMLButtonElement>(null);
  const mobile = useInboxMobile();
  // CASES (src/components/estim/case-conversation.tsx): the messages of every case of the conversation in time order,
  // and the draft of the case that answers (rt). Null while off for this thread: everything below is today's.
  const conv = useCaseConversation(t);
  const msgs = useMemo(() => (conv ? conv.messages.map(e => e.message) : t.msgs), [conv, t.msgs]);
  const entryOf = useMemo(() => new Map<unknown, ConversationMessage>(conv?.messages.map(e => [e.message, e]) ?? []), [conv]);
  const rt = conv?.drafting ?? t;
  // Remembered once per opened thread (the component is keyed by thread id). LAZY_INBOX: taken in the render that first
  // has the read history, so its older messages start folded like today and are never shown unfolded before that.
  const historyLoaded = useThreadHistory(t.id);
  const countAtOpen = useRef(msgs.length);
  const countTaken = useRef(historyLoaded);
  if (!countTaken.current && historyLoaded) {
    countTaken.current = true;
    countAtOpen.current = msgs.length;
  }
  // Scrolling up to the oldest shown message reveals the folded ones, then (LAZY_INBOX) reads the page before them.
  // While older messages are not read, the conversation starts at the oldest read one.
  const start = useOlderMessagesStart(t.id);
  const shown = start ? msgs.filter(m => (m.sentAt ?? '') >= start) : msgs;
  const step = visibleRecent(mobile);
  const [revealed, setRevealed] = useState(0);
  const hidden = Math.max(0, collapsedCount(shown, countAtOpen.current, step) - revealed);
  const loadingOlder = Boolean(workspace.threadHistoryInfo?.(t.id).loadingOlder);
  const loadOlder = workspace.loadOlderMessages;
  const showOlder = useCallback(async () => {
    if (hidden > 0) setRevealed(r => r + step);
    else if (start && loadOlder) await loadOlder(t.id);
  }, [hidden, step, start, loadOlder, t.id]);
  const list = useRef<HTMLDivElement>(null);
  // A slow read (network) says so above the oldest shown message, where the messages will appear.
  const slowOpen = useShowAfter(!historyLoaded);
  const slowOlder = useShowAfter(loadingOlder);
  const olderSentinel = useLoadOlderOnScroll({ enabled: (hidden > 0 || Boolean(start)) && !loadingOlder, more: showOlder, list, deps: `${hidden}:${shown.length}` });
  const draft = state.drafts[rt.id];
  // A hand-written message after a sent reply also opens the composer; the AI only drafts for incoming messages.
  // A won job always shows its status card, also when a draft was edited or written by hand. CASES: a won case is not
  // locked, so its draft (a question after the win) opens the composer too.
  const openWon = wonStaysOpen(workspace, rt);
  const pending = (rt.status !== 'vunnen' || openWon) && Boolean(draft && (['svar', 'oppnad'].includes(rt.status) || draft.manual || draft.edited || (openWon && draft.text.trim())));
  const [newText, setNewText] = useState('');
  const [farUp, setFarUp] = useState(false);

  // The reply panel sits in the flow right under the newest message; opening lands at its bottom edge.
  const panel = useRef<HTMLDivElement>(null);
  const toBottom = useCallback(() => panel.current?.scrollIntoView({ block: 'end' }), []);
  useLayoutEffect(() => { toBottom(); const f = requestAnimationFrame(toBottom); return () => cancelAnimationFrame(f); }, [toBottom]);
  // A draft that arrives while you are at the bottom keeps you there.
  const [draftCompact, setDraftCompact] = useState(false);
  const atBottom = useRef(true);
  // In a pane (1280px and up) the end stays in view while the content above it gets its final size.
  useStayAtPaneEnd(panel, atBottom, toBottom);
  useEffect(() => { if (pending && atBottom.current) requestAnimationFrame(toBottom); }, [pending, toBottom]);
  // LAZY_INBOX: the newest messages can arrive after opening; land at the bottom again then, unless the person has
  // left it meanwhile.
  useHistoryArrived(historyLoaded, () => { if (atBottom.current) toBottom(); });
  // The draft folds into a bottom bar only after scrolling well away from it, and unfolds once it is back in view.
  // Measured against what shows the panel: the page, or the conversation's own box from 1280px (v2.css).
  const measure = useCallback(() => {
    const el = panel.current;
    if (!el) return;
    const port = scrollPort(el), height = port.bottom - port.top;
    const rect = el.getBoundingClientRect();
    const below = rect.top - port.bottom;
    atBottom.current = rect.bottom <= port.bottom + 24;
    setDraftCompact(c => nextDraftCompact(c, below, height));
    setFarUp(below > height * 1.5);
  }, []);
  useOnScroll(measure);

  // Opening the quote from inside the sheet closes the sheet first.
  useEffect(() => { if (sheet && state.drawer) setSheet(false); }, [sheet, state.drawer]);

  const contact = [t.phone, t.email].filter(v => v && v !== '—');
  const openAsks = t.asks.filter(a => !a[1]).map(a => String(a[0]));
  // ONGOING_LIST: "Pågående" instead of "Öppna frågor" (open asks plus promises and visits from sent replies); off or
  // unread ticks: today's row.
  const ongoing = real && ongoingOn(workspace, t.ch) && Boolean(workspace.data?.ongoingClosed);
  // What only the craftsman can do next: the names the boxes above the draft ask about, and new jobs to place.
  const stepDraft = real && canUseAiDraft(rt.msgs) ? state.drafts[rt.id] : undefined;
  const stepJobAsk = stepDraft ? jobAskVisible(workspace, rt.ch, stepDraft) : [];
  const ongoingSteps = ongoing ? craftsmanSteps({
    jobAsk: stepJobAsk,
    missing: stepDraft && !stepJobAsk.length ? priceGapVisible(workspace.data?.priceGapChannels, rt.ch, stepDraft) : [],
    newJobs: conv ? conv.cases.filter(c => c.case?.conversation?.choice?.state === 'vantar').map(caseTitle) : [],
  }) : [];
  const ongoingShown = ongoing && ongoingItems({ asks: openAsks, msgs, steps: ongoingSteps, closed: workspace.data?.ongoingClosed?.closed ?? [] }).length > 0;
  // CASES: each case's quote instead of the open thread's line (CaseQuotes).
  const quoteLine = !conv && t.q ? `Offertutkast #${t.q.nr}, ${kr(calc(t.q).betala)} efter ROT` : null;
  const caseQuotes = Boolean(conv?.cases.some(c => c.q));
  const atts = draft?.att ?? [];

  // Mobile: the header sticks; once scrolled it shrinks to the name and a handle shows the rest.
  const [compact, setCompact] = useState(false);
  const [bandOpen, setBandOpen] = useState(false);
  const band = useRef<HTMLElement>(null);
  const fullBand = useRef(0);
  const [bandGap, setBandGap] = useState(0);
  // Phones: in the folded header the name shares the row of "Inkorg" and the actions while it fits between them, with
  // the handle after it, so the header is one row. If only the arrow of "Inkorg" makes it fit, the word is left out;
  // without room at all (a long name, the phone button) the name keeps its own row.
  const [beside, setBeside] = useState<NameRow>(null);
  const rowOfName = useCallback(() => nameRow(band.current), []);
  useLayoutEffect(() => { setBeside(rowOfName()); }, [rowOfName, compact, bandOpen]);
  // Measured before the browser paints, and again on a scroll or a resize (a web font can still change the name's width).
  useOnScroll(useCallback(() => setBeside(rowOfName()), [rowOfName]));
  const folded = compact && !bandOpen;
  // Keep the full header's height in the flow when it shrinks, so the messages never jump. In a pane the header is
  // outside what scrolls and nothing below it moves, so there is nothing to keep.
  useLayoutEffect(() => {
    const el = band.current;
    if (!el) return;
    if (!folded) { fullBand.current = el.offsetHeight; setBandGap(0); return; }
    if (scrollPane(list.current)) { setBandGap(0); return; }
    setBandGap(Math.max(0, fullBand.current - el.offsetHeight));
  }, [folded, beside]);
  // The scroll position of what shows the conversation, never of the element that happened to scroll (a list, a text field).
  useOnScroll(useCallback(() => {
    // Hysteresis: the header shrinking moves the page, so one threshold would flicker.
    // Shrink only once the whole full header has scrolled past; grow back near the top.
    const top = scrolledDown(panel.current);
    setCompact(c => (c ? top > 24 : top > (fullBand.current || 160) + 24));
  }, []));
  useEffect(() => { setCompact(false); setBandOpen(false); }, [t.id]);

  return <article className={`v2-ib-detail${featureVisible(workspace, 'INBOX_READABLE') ? ' conv-readable' : ''}`}>
    <header ref={band} className={`v2-ib-band${folded ? ' v2-ib-band-compact' : ''}${folded && beside ? ' v2-ib-band-one-row' : ''}${folded && beside === 'arrow' ? ' v2-ib-band-arrow' : ''}`}>
      <button type="button" className="v2-ib-back" onClick={onBack}><Icon name="back" /><span className="v2-ib-back-word">Inkorg</span></button>
      <div className="v2-ib-band-title min-w-0">
        <h2 className="v2-ib-name"><Avatar name={t.name || '?'} /><span className="min-w-0 truncate">{t.name}</span></h2>
        <div className="v2-ib-band-more">
          {t.job && <p className="v2-ib-band-job">{t.job}</p>}
          <p className="v2-ib-band-sub"><Icon name={channelIcon(t.ch)} />{chLabel(t.ch)} · {t.lastMessageAt ? <time dateTime={t.lastMessageAt} title={formatFullSwedishDateTime(t.lastMessageAt)}>{t.time}</time> : t.time}</p>
        </div>
      </div>
      {compact && <button type="button" className="v2-ib-band-handle" aria-expanded={bandOpen} aria-label={bandOpen ? 'Minimera rubriken' : 'Visa hela rubriken'} onClick={() => setBandOpen(o => !o)}><span className={`v2-ib-band-chev${bandOpen ? ' up' : ''}`} aria-hidden="true"><Icon name="chev" /></span></button>}
      <div className="v2-ib-band-actions">
        {real ? tel && <a className="v2-btn v2-btn-tonal v2-btn-icon" href={tel} aria-label="Ring"><Icon name="phone" /></a>
          : <Btn variant="tonal" icon="phone" aria-label="Ring" onClick={() => actions.toast(`Ringer ${t.phone !== '—' ? t.phone : '(inget nummer)'} (simulerat)`)} />}
        {t.q ? <Btn variant="tonal" className="v2-ib-quote" onClick={() => actions.openDrawer(t.id)}>Offert</Btn>
          : real && <Btn variant="tonal" className="v2-ib-quote" icon="plus" aria-label="Skapa offert" onClick={() => void workspace.realStore.createQuote(t.id)}>Offert</Btn>}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Btn variant="tonal" className="v2-ib-info v2-btn-icon" aria-label="Information om kund och jobb" title="Kundinformation"><UserRound aria-hidden="true" /><span className="v2-ib-info-i" aria-hidden="true">i</span></Btn></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="ui-v2 v2-menu">
            <DropdownMenuItem onSelect={() => document.getElementById(`kj-${t.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>Kund och jobb</DropdownMenuItem>
            {(quoteLine || caseQuotes || atts.length > 0) && <DropdownMenuItem onSelect={() => document.getElementById(`fd-${t.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>Förberett för dig</DropdownMenuItem>}
            <DropdownMenuItem onSelect={() => setSheet(true)}>Visa all information</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Btn variant="tonal" icon="more" aria-label="Mer" className="v2-ib-menu" /></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="ui-v2 v2-menu">
            <DropdownMenuCheckboxItem checked={t.autopilot} disabled={real && (t.ch !== 'wa' || !isOwnerRole(workspace.data?.role))} title={real && !isOwnerRole(workspace.data?.role) ? AUTO_REPLY_TEXTS.askOwner : undefined} onSelect={e => e.preventDefault()} onCheckedChange={() => actions.toggleAuto(t.id)}>AI svarar själv</DropdownMenuCheckboxItem>
            <DropdownMenuItem onSelect={() => setConfirmWon(true)}>{isWon ? 'Återställ vunnet jobb' : 'Markera vunnen'}</DropdownMenuItem>
            {real && (t.suggestedMergeThreadId || t.customerId) && <DropdownMenuItem onSelect={() => setSheet(true)}>Slå ihop</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
    {bandGap > 0 && <div aria-hidden="true" style={{ height: bandGap }} />}

    <div className={`v2-ib-stack v2-scroll${featurePartVisible(workspace, 'LOOK_FIXES', 'top_cards') ? ' v2-ib-stack-fit' : ''}`}>
      {conv && <><CaseHistories view={conv} openId={t.id} /><CaseLabels view={conv} threads={state.threads} /></>}
      <section className="v2-card v2-ib-sum" aria-labelledby={`kj-${t.id}`}>
        <div className="v2-ib-sum-head">
          <h3 id={`kj-${t.id}`} className="v2-ib-sum-title">{t.job || 'Kund och jobb'}</h3>
          <button ref={showAll} type="button" className="v2-ib-link" onClick={() => setSheet(true)}>Visa allt<Icon name="chev" /></button>
        </div>
        <dl className="v2-ib-facts">
          <dt><Icon name="user" />Kund</dt><dd><Avatar name={t.name || '?'} />{t.name}</dd>
          {contact.length > 0 && <><dt><Icon name="phone" />Kontakt</dt><dd>{contact.join(', ')}</dd></>}
          {t.addr && t.addr !== '—' && <><dt><Icon name="home" />Adress</dt><dd>{t.addr}</dd></>}
          {ongoing ? ongoingShown && <><dt><Icon name="check" />{ONGOING_TEXT.title}</dt><dd><OngoingList channel={t.ch} asks={openAsks} msgs={msgs} steps={ongoingSteps} /></dd></> : openAsks.length > 0 && <><dt><Icon name="check" />Öppna frågor</dt><dd><ul className="v2-ib-asks">{openAsks.map((a, i) => <li key={i}><span className="v2-ib-ring" aria-hidden="true" />{a}</li>)}</ul></dd></>}
        </dl>
      </section>

      {(quoteLine || caseQuotes || atts.length > 0) && <section className="v2-ib-prep" aria-labelledby={`fd-${t.id}`}>
        <h3 id={`fd-${t.id}`} className="v2-ib-prep-title">Förberett för dig</h3>
        <ul className="v2-ib-prepared">
          {quoteLine && <li><span className="v2-ib-tick"><Icon name="check" /></span>{quoteLine}</li>}
          {atts.map((a, i) => <li key={`${a}-${i}`}><span className="v2-ib-tick"><Icon name="clip" /></span>{a}</li>)}
        </ul>
        {conv && <CaseQuotes view={conv} />}
        {t.q && !conv && <Btn variant="primary" icon="offert" onClick={() => actions.openDrawer(t.id)}>Visa offertutkast</Btn>}
      </section>}

      <section className="v2-ib-conv" aria-label="Meddelanden">
        <div ref={olderSentinel} className="v2-ib-older" aria-hidden="true" />
        {(slowOpen || slowOlder) && <p className="v2-ib-more" role="status">{slowOpen ? 'Hämtar meddelanden…' : 'Hämtar tidigare meddelanden…'}</p>}
        <div className="conv" ref={list}>
          {shown.map((m, i) => {
            if (i < hidden) return null;
            // CASES: the case the message is stored in, its tags and the three-dots menu instead of "Flytta till nytt ärende".
            const e = conv ? entryOf.get(m) : undefined;
            if (conv && e) return <Message key={m.id ?? `i:${i}`} message={m} thread={e.thread} caseMenu={<CaseMessageMenu view={conv} entry={e} />} caseTags={caseTags(conv, e)} />;
            return <Message key={m.id ?? `i:${i}`} message={m} thread={t}
              onSplit={(i > 0 || Boolean(start)) && m.from === 'kund' && t.status !== 'analys' ? () => setSplitKey(m.id ?? `i:${i}`) : undefined} />;
          })}
        </div>
      </section>

      {/* With a draft open the choice sits in the draft's button row (DraftTools). */}
      {conv && <>{!caseChoiceInRow({ newUi, real, replyBox: pending }) && <CaseChoiceBoxes view={conv} />}{!(pending && replyingInBoxOn(workspace, newUi)) && <ReplyingTo view={conv} />}</>}
      <div ref={panel} className={`v2-ib-reply${pending ? ' v2-ib-reply-dark' : ''}`}>
        {pending ? <Composer thread={rt} /> : <StatusCard thread={rt} />}
      </div>
      {!draft && rt.status !== 'analys' && <div className="v2-ib-new">
        <textarea className="v2-ib-new-input" aria-label="Nytt meddelande" placeholder="Skriv ett nytt meddelande…" rows={2} value={newText}
          onChange={e => { const v = e.target.value; setNewText(v); if (v.trim()) { actions.startDraft(rt.id, rt.ch === 'sms' || rt.ch === 'wa' ? rt.ch : 'email', v); setNewText(''); } }} />
      </div>}
      {farUp && !(pending && draftCompact) && <button type="button" className="v2-ib-tobottom" aria-label="Till senaste meddelandet" title="Till senaste meddelandet" onClick={() => panel.current?.scrollIntoView({ block: 'end', behavior: 'smooth' })}><ArrowDown aria-hidden="true" /></button>}
      {pending && draftCompact && <button type="button" className="v2-ib-draftbar" onClick={() => panel.current?.scrollIntoView({ block: 'end', behavior: 'smooth' })}>
        <span className="v2-ib-draftbar-icon"><Icon name="spark" /></span>
        <span className="min-w-0"><b>Svarsutkast</b><span className="v2-ib-draftbar-peek truncate">{draft?.text.trim() || (draft?.own && featureVisible(workspace, 'OWN_DRAFT_NO_LABEL') ? '' : 'Väntar på dig')}</span><svg className="v2-ib-draftbar-down" viewBox="0 0 40 8" aria-hidden="true"><path d="M3 1.5 L20 6.5 L37 1.5" /></svg></span>
      </button>}
    </div>

    <Sheet open={sheet} onOpenChange={open => { setSheet(open); if (!open) requestAnimationFrame(() => showAll.current?.focus()); }} title="Kund och jobb">
      <ContextPanel thread={t} />
    </Sheet>
    <ConfirmDialog open={confirmWon} onOpenChange={setConfirmWon}
      title={isWon ? 'Återställ jobbet?' : 'Markera jobbet som vunnet?'}
      description={isWon ? 'Jobbet flyttas tillbaka till inkorgen bland aktiva ärenden.' : casesCover(workspace, t) ? WON_OPEN_TEXT : 'Jobbet flyttas till Vunna. Nya meddelanden från kunden startar en separat konversation.'}
      confirmLabel={isWon ? 'Återställ' : 'Markera vunnen'} onConfirm={() => actions.markWon(t.id)} />
    <ConfirmDialog open={splitKey !== null} onOpenChange={open => { if (!open) setSplitKey(null); }}
      title="Flytta till nytt ärende?"
      description="Meddelandet och allt som kommit efter det flyttas till ett nytt ärende för samma kund. AI:n läser det nya ärendet, och offerten stannar kvar i det här."
      confirmLabel="Flytta" onConfirm={() => { if (splitKey) actions.splitThread(t.id, splitKey); setSplitKey(null); }} />
  </article>;
}
