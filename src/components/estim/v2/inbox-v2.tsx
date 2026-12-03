import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { List } from 'lucide-react';
import { consumeOpenFromHem } from './open-from-hem';
import demo from '@/data/demo.json';
import { channelIcon, filterThreads, waitingThreads, type Thread } from '@/data/inbox';
import { customerKeyOf, latestActivityOrder } from '@/lib/inbox-layout';
import { telHref } from '@/lib/real-presentation';
import { calc, kr } from '@/lib/quote';
import { threadUiStatus } from '@/lib/ui-status';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { AppShell } from '../app-shell';
import { Icon } from '../icon';
import { useEstim } from '../store-provider';
import { useWorkspace } from '../workspace-provider';
import { Message } from '../message';
import { Composer } from '../composer';
import { StatusCard } from '../status-card';
import { ContextPanel } from '../context-panel';
import { ConfirmDialog } from '../confirm-dialog';
import { CustomerHub } from '../customer-hub';
import { NewRequest, type RequestPrefill } from '../new-request';
import { SamtalCallPane } from '../samtal-inbox';
import { pendingCallThreads, SAMTAL_ITEM, useSamtalCalls } from '../samtal-inbox-data';
import { Avatar, Btn, Pill, Sheet } from './index';

const chLabel = (ch: string) => (demo.channels as Record<string, string[]>)[ch]?.[0] ?? ch;

/** The last three messages (as the thread was when opened) always show; older ones start collapsed. */
export const VISIBLE_RECENT = 3;
export function collapsedCount(msgs: Pick<Thread['msgs'][number], 'from'>[], countAtOpen: number) {
  return Math.max(0, Math.min(countAtOpen, msgs.length) - VISIBLE_RECENT);
}

export function InboxV2() {
  const { state, actions } = useEstim();
  const { threads, sel: selected, filter } = state;
  const workspace = useWorkspace(), real = workspace.mode === 'real';
  const waiting = waitingThreads(threads).length;
  const current = threads.find(t => t.id === selected);
  const [newRequest, setNewRequest] = useState<false | { prefill?: RequestPrefill }>(false);
  const [mobileThread, setMobileThread] = useState(() => consumeOpenFromHem() && Boolean(current));
  const [viewingHubKey, setViewingHubKey] = useState<string | null>(null);
  const [callsOnly, setCallsOnly] = useState(false);
  const [callSel, setCallSel] = useState<string | null>(null);

  // Same ordering as the existing inbox.
  const orderedThreads = useMemo(() => {
    if (!real) return threads;
    const activity = new Map(workspace.data?.threads.map(t => [t.id, Math.max(Date.parse(t.last_message_at), Date.parse(t.updated_at))]));
    workspace.data?.drafts.forEach(d => activity.set(d.thread_id, Math.max(activity.get(d.thread_id) ?? 0, Date.parse(d.updated_at))));
    return latestActivityOrder(threads, activity);
  }, [real, threads, workspace.data?.threads, workspace.data?.drafts]);
  const samtalCalls = useSamtalCalls();
  const callItems = real ? pendingCallThreads(samtalCalls) : [];
  const all = [...callItems, ...orderedThreads];

  const groups = useMemo(() => {
    const list = callsOnly ? all.filter(t => t.id.startsWith(SAMTAL_ITEM)) : filterThreads(all, filter);
    const byCustomer = new Map<string, Thread[]>();
    for (const t of all) { const k = customerKeyOf(t); byCustomer.set(k, [...(byCustomer.get(k) ?? []), t]); }
    const seen = new Map<string, { key: string; primary: Thread; all: Thread[] }>();
    for (const t of list) { const k = customerKeyOf(t); if (!seen.has(k)) seen.set(k, { key: k, primary: t, all: byCustomer.get(k) ?? [t] }); }
    return [...seen.values()];
  }, [all, filter, callsOnly]);

  const currentKey = current ? customerKeyOf(current) : '';
  const customerThreads = useMemo(() => currentKey ? orderedThreads.filter(t => customerKeyOf(t) === currentKey) : [], [orderedThreads, currentKey]);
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
    <div className={`v2-ib${mobileThread ? ' v2-ib-open' : ''}`}>
      <section className="v2-ib-list" aria-label="Inkorg">
        <div className="v2-ib-head">
          <h1>Inkorg</h1>
          <Btn variant="primary" icon="plus" onClick={() => { if (real) setNewRequest({}); else actions.simNew(); }}>{real ? 'Ny förfrågan' : 'Simulera ny förfrågan'}</Btn>
        </div>
        <div className="v2-ib-filters" aria-label="Filtrera inkorgen">
          {filterBtn(!callsOnly && filter === 'mig', <><span className="v2-count" aria-hidden="true">{waiting}</span><span className="sr-only">{waiting} </span>Väntar på dig</>, () => { setCallsOnly(false); actions.update(s => { s.filter = 'mig'; }); })}
          {filterBtn(!callsOnly && filter === 'alla', 'Alla', () => { setCallsOnly(false); actions.update(s => { s.filter = 'alla'; }); })}
          {callItems.length > 0 && filterBtn(callsOnly, 'Samtal', () => setCallsOnly(true))}
        </div>
        <div className="v2-ib-cards" role="region" aria-label="Förfrågningar" tabIndex={0}>
          {groups.map(g => {
            const t = g.primary, st = threadUiStatus(t.status), on = g.all.some(x => x.id === (callSel ?? selected));
            return <button type="button" key={g.key} data-testid="inbox-card" className={`v2-ib-card${on ? ' on' : ''}`} aria-pressed={on} aria-label={t.name}
              onClick={() => select(t.id, g.key, g.all.length > 1)}>
              <span className="v2-ib-card-identity">
                <Avatar name={t.name} />
                <span className="v2-ib-card-channels">
                  {[...new Set(g.all.flatMap(x => [x.ch, ...x.msgs.flatMap(m => m.ch ? [m.ch] : [])]))].map(ch => <span key={ch} title={chLabel(ch)}><Icon name={channelIcon(ch)} /><span className="sr-only">{chLabel(ch)}</span></span>)}
                </span>
              </span>
              <span className="v2-ib-card-body">
                <span className="v2-ib-card-top"><b className="truncate">{t.name}</b><span className="v2-ib-time">{!t.read && <span className="v2-ib-dot" aria-label="Oläst" />}{t.time}</span></span>
                <span className="v2-ib-card-job truncate">{t.job}</span>
                <span className="v2-ib-card-meta"><Pill tone={st.tone}>{st.label}</Pill>{g.all.length > 1 && <span className="v2-ib-many" title={`${g.all.length} konversationer`}><List aria-hidden="true" /><span>{g.all.length}</span><span className="v2-ib-many-label"> konversationer</span></span>}</span>
              </span>
            </button>;
          })}
          {groups.length === 0 && <p className="v2-ib-empty">Inget här just nu.</p>}
        </div>
      </section>

      <section className="v2-ib-thread" aria-label="Öppen konversation">
        {callSel ? <div className="v2-card"><MobileBack onBack={() => { setMobileThread(false); setCallSel(null); }} /><SamtalCallPane id={callSel} onDone={id => { setCallSel(null); if (id) actions.select(id); }} /></div>
          : current && showingHub ? <div className="v2-card v2-ib-hubcard">
            <MobileBack onBack={() => { setMobileThread(false); setViewingHubKey(null); }} />
            <CustomerHub customerName={current.name} customerInitials={current.ini} customerPlace={current.place} threads={customerThreads} selectedThreadId={current.id} real={real}
              onSelectThread={id => { actions.select(id); setViewingHubKey(null); }}
              onNewConversation={() => {
                if (!real) { actions.simNew(); return; }
                const known = (v: string) => (v === '—' ? '' : v);
                const channel = current.ch === 'wa' || current.ch === 'sms' || current.ch === 'form' ? current.ch : current.ch === 'samtal' ? 'sms' : 'email';
                setNewRequest({ prefill: { name: current.name, email: known(current.email), phone: known(current.phone), address: known(current.addr), place: current.place, channel } });
              }} />
          </div>
          : current ? <ThreadV2 key={current.id} thread={current} onBack={() => { if (customerThreads.length > 1) { setViewingHubKey(currentKey); return; } setMobileThread(false); setViewingHubKey(null); }} />
          : null}
      </section>
    </div>
    {real && newRequest && <NewRequest prefill={newRequest.prefill} onClose={() => setNewRequest(false)} />}
  </AppShell>;
}

function MobileBack({ onBack }: { onBack: () => void }) {
  return <button type="button" className="v2-ib-back" onClick={onBack}><Icon name="back" />Inkorg</button>;
}

export function ThreadV2({ thread: t, onBack }: { thread: Thread; onBack: () => void }) {
  const { state, actions } = useEstim();
  const workspace = useWorkspace(), real = workspace.mode === 'real';
  const tel = real ? telHref(t.phone) : null;
  const isWon = t.status === 'vunnen';
  const [confirmWon, setConfirmWon] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [splitKey, setSplitKey] = useState<string | null>(null);
  const showAll = useRef<HTMLButtonElement>(null);
  // Open at the newest message so the latest exchange and the draft are in view.
  const convEnd = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { convEnd.current?.lastElementChild?.scrollIntoView({ block: 'end' }); }, []);
  // Remembered once per opened thread (the component is keyed by thread id).
  const [countAtOpen] = useState(t.msgs.length);
  const hidden = expanded ? 0 : collapsedCount(t.msgs, countAtOpen);
  const draft = state.drafts[t.id];
  const pending = Boolean(draft && ['svar', 'oppnad'].includes(t.status));

  // Opening the quote from inside the sheet closes the sheet first.
  useEffect(() => { if (sheet && state.drawer) setSheet(false); }, [sheet, state.drawer]);

  const contact = [t.phone, t.email].filter(v => v && v !== '—');
  const openAsks = t.asks.filter(a => !a[1]).map(a => String(a[0]));
  const quoteLine = t.q ? `Offertutkast #${t.q.nr}, ${kr(calc(t.q).betala)} efter ROT` : null;
  const atts = draft?.att ?? [];

  // Mobile: the header sticks; once scrolled it shrinks to the name and a handle shows the rest.
  const [compact, setCompact] = useState(false);
  const [bandOpen, setBandOpen] = useState(false);
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onScroll = (e: Event) => {
      const el = e.target;
      const top = el instanceof HTMLElement ? el.scrollTop : window.scrollY;
      // Hysteresis: the header shrinking moves the page, so one threshold would flicker.
      setCompact(c => c ? top > 8 : top > 96);
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', onScroll, { capture: true });
  }, []);
  useEffect(() => { setCompact(false); setBandOpen(false); }, [t.id]);

  // Mobile: keep the reply panel above the on-screen keyboard and leave room for it below the conversation.
  const panel = useRef<HTMLDivElement>(null);
  const [panelH, setPanelH] = useState(0);
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setPanelH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [pending]);
  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    const el = panel.current;
    if (!vv || !el) return;
    const place = () => { el.style.setProperty('--v2-kb', `${Math.max(0, window.innerHeight - vv.height - vv.offsetTop)}px`); };
    place();
    vv.addEventListener('resize', place); vv.addEventListener('scroll', place);
    return () => { vv.removeEventListener('resize', place); vv.removeEventListener('scroll', place); };
  }, [pending]);

  return <article className="v2-ib-detail" style={{ ['--v2-panel-h' as string]: `${panelH}px` }}>
    <header className={`v2-ib-band${compact && !bandOpen ? ' v2-ib-band-compact' : ''}`}>
      <button type="button" className="v2-ib-back" onClick={onBack}><Icon name="back" />Inkorg</button>
      <div className="v2-ib-band-title min-w-0">
        <h2 className="v2-ib-name"><Avatar name={t.name || '?'} /><span className="min-w-0 truncate">{t.name}</span></h2>
        <div className="v2-ib-band-more">
          {t.job && <p className="v2-ib-band-job">{t.job}</p>}
          <p className="v2-ib-band-sub"><Icon name={channelIcon(t.ch)} />{chLabel(t.ch)}, {t.time}</p>
        </div>
      </div>
      {compact && <button type="button" className="v2-ib-band-handle" aria-expanded={bandOpen} aria-label={bandOpen ? 'Minimera rubriken' : 'Visa hela rubriken'} onClick={() => setBandOpen(o => !o)}><span className={`v2-ib-band-chev${bandOpen ? ' up' : ''}`} aria-hidden="true"><Icon name="chev" /></span></button>}
      <div className="v2-ib-band-actions">
        {real ? tel && <a className="v2-btn v2-btn-tonal v2-btn-icon" href={tel} aria-label="Ring"><Icon name="phone" /></a>
          : <Btn variant="tonal" icon="phone" aria-label="Ring" onClick={() => actions.toast(`Ringer ${t.phone !== '—' ? t.phone : '(inget nummer)'} (simulerat)`)} />}
        {t.q ? <Btn variant="tonal" className="v2-ib-quote" onClick={() => actions.openDrawer(t.id)}>Offert</Btn>
          : real && <Btn variant="tonal" className="v2-ib-quote" icon="plus" aria-label="Skapa offert" onClick={() => void workspace.realStore.createQuote(t.id)}>Offert</Btn>}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Btn variant="tonal" icon="more" aria-label="Mer" className="v2-ib-menu" /></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="ui-v2 v2-menu">
            <DropdownMenuCheckboxItem checked={t.autopilot} disabled={real && t.ch !== 'wa'} onSelect={e => e.preventDefault()} onCheckedChange={() => actions.toggleAuto(t.id)}>AI svarar själv</DropdownMenuCheckboxItem>
            <DropdownMenuItem onSelect={() => setConfirmWon(true)}>{isWon ? 'Återställ vunnet jobb' : 'Markera vunnen'}</DropdownMenuItem>
            {real && (t.suggestedMergeThreadId || t.customerId) && <DropdownMenuItem onSelect={() => setSheet(true)}>Slå ihop</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>

    <div className="v2-ib-stack">
      <section className="v2-card" aria-labelledby={`kj-${t.id}`}>
        <h3 id={`kj-${t.id}`} className="v2-card-title">Kund och jobb</h3>
        <dl className="v2-ib-facts">
          <dt>Kund</dt><dd>{t.name}</dd>
          {contact.length > 0 && <><dt>Kontakt</dt><dd>{contact.join(', ')}</dd></>}
          {t.addr && t.addr !== '—' && <><dt>Adress</dt><dd>{t.addr}</dd></>}
          <dt>Ärende</dt><dd>{t.job}</dd>
          {openAsks.length > 0 && <><dt>Öppna frågor</dt><dd><ul className="v2-ib-asks">{openAsks.map((a, i) => <li key={i}>{a}</li>)}</ul></dd></>}
        </dl>
        <button ref={showAll} type="button" className="v2-ib-row" onClick={() => setSheet(true)}>Visa allt<Icon name="chev" /></button>
      </section>

      {(quoteLine || atts.length > 0) && <section className="v2-card" aria-labelledby={`fd-${t.id}`}>
        <h3 id={`fd-${t.id}`} className="v2-card-title">Förberett för dig</h3>
        <ul className="v2-ib-prepared">
          {quoteLine && <li><span className="v2-ib-tick"><Icon name="check" /></span>{quoteLine}</li>}
          {atts.map((a, i) => <li key={`${a}-${i}`}><span className="v2-ib-tick"><Icon name="clip" /></span>{a}</li>)}
        </ul>
        {t.q && <Btn variant="tonal" onClick={() => actions.openDrawer(t.id)}>Visa offertutkast</Btn>}
      </section>}

      <section className="v2-ib-conv" aria-label="Meddelanden">
        {hidden > 0 && <button type="button" className="v2-ib-more" onClick={() => setExpanded(true)}>{hidden === 1 ? 'Visa 1 tidigare meddelande' : `Visa ${hidden} tidigare meddelanden`}</button>}
        <div className="conv" ref={convEnd}>
          {t.msgs.map((m, i) => i < hidden ? null : <Message key={i} message={m} thread={t}
            onSplit={i > 0 && m.from === 'kund' && t.status !== 'analys' ? () => setSplitKey(m.id ?? `i:${i}`) : undefined} />)}
        </div>
      </section>

      <div ref={panel} className={`v2-ib-reply${pending ? ' v2-ib-reply-dark' : ''}`}>
        {pending ? <Composer thread={t} /> : <StatusCard thread={t} />}
      </div>
    </div>

    <Sheet open={sheet} onOpenChange={open => { setSheet(open); if (!open) requestAnimationFrame(() => showAll.current?.focus()); }} title="Kund och jobb">
      <ContextPanel thread={t} />
    </Sheet>
    <ConfirmDialog open={confirmWon} onOpenChange={setConfirmWon}
      title={isWon ? 'Återställ jobbet?' : 'Markera jobbet som vunnet?'}
      description={isWon ? 'Jobbet flyttas tillbaka till inkorgen bland aktiva ärenden.' : 'Jobbet flyttas till Vunna. Nya meddelanden från kunden startar en separat konversation.'}
      confirmLabel={isWon ? 'Återställ' : 'Markera vunnen'} onConfirm={() => actions.markWon(t.id)} />
    <ConfirmDialog open={splitKey !== null} onOpenChange={open => { if (!open) setSplitKey(null); }}
      title="Flytta till nytt ärende?"
      description="Meddelandet och allt som kommit efter det flyttas till ett nytt ärende för samma kund. AI:n läser det nya ärendet, och offerten stannar kvar i det här."
      confirmLabel="Flytta" onConfirm={() => { if (splitKey) actions.splitThread(t.id, splitKey); setSplitKey(null); }} />
  </article>;
}
