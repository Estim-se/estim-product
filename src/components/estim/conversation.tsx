import type { Thread } from '@/data/inbox';
import { Message } from './message';
import { Composer } from './composer';
import { StatusCard } from './status-card';
import { useEstim } from './store-provider';
import { useEffect, useMemo, useRef, useState, type ReactNode, useCallback, useContext } from 'react';
import { Button } from '@/components/ui/button';
import { nearConversationBottom, SCROLL_JUMP_THRESHOLD, scrollToEdge } from '@/lib/inbox-layout';
import { ScrollJump } from './scroll-jump';
import { ConfirmDialog } from './confirm-dialog';
import { useHistoryArrived, useLoadOlderOnScroll, useOlderMessagesStart, useShowAfter, useThreadHistory } from './thread-history-hook';
import { WorkspaceContext } from './workspace-context';
import { useNewUi } from '@/lib/new-ui';
import { featureVisible } from '@/lib/feature-flag';
import { wonStaysOpen, type ConversationMessage } from '@/lib/case-conversations';
import { CaseChoiceBoxes, caseChoiceInRow, CaseHistories, CaseLabels, CaseMessageMenu, ReplyingTo, replyingInBoxOn, caseTags, useCaseConversation } from './case-conversation';

export function Conversation({ thread, contained = false, header }: { thread: Thread; contained?: boolean; header?: ReactNode }) {
  const { state, actions } = useEstim();
  const scroll = useRef<HTMLDivElement>(null);
  // LAZY_INBOX: the newest messages are read when the conversation opens, older ones when scrolled up to.
  const historyLoaded = useThreadHistory(thread.id);
  // CASES (src/components/estim/case-conversation.tsx): every case's messages in time order and the answering case's
  // draft (rt). Null while off for this thread: everything below is today's.
  const conv = useCaseConversation(thread);
  const msgs = useMemo(() => (conv ? conv.messages.map(e => e.message) : thread.msgs), [conv, thread.msgs]);
  const entryOf = useMemo(() => new Map<unknown, ConversationMessage>(conv?.messages.map(e => [e.message, e]) ?? []), [conv]);
  const rt = conv?.drafting ?? thread;
  const start = useOlderMessagesStart(thread.id);
  const shown = start ? msgs.filter(m => (m.sentAt ?? '') >= start) : msgs;
  const workspace = useContext(WorkspaceContext);
  const loadingOlder = Boolean(workspace?.threadHistoryInfo?.(thread.id).loadingOlder);
  // With the new look and a draft open, the new-job choice sits in the draft's button row.
  const newUi = useNewUi();
  const list = useRef<HTMLDivElement>(null);
  const loadOlder = workspace?.loadOlderMessages;
  const showOlder = useCallback(async () => { if (start && loadOlder) await loadOlder(thread.id); }, [start, loadOlder, thread.id]);
  const olderSentinel = useLoadOlderOnScroll({ enabled: Boolean(start) && !loadingOlder, more: showOlder, list, deps: shown.length });
  // A slow read (network) says so above the oldest shown message, where the messages will appear.
  const slowOpen = useShowAfter(!historyLoaded);
  const slowOlder = useShowAfter(loadingOlder);
  const nearBottom = useRef(true);
  const opened = useRef('');
  const [unseen, setUnseen] = useState(false);
  const [farFromBottom, setFarFromBottom] = useState(false);
  const draft = state.drafts[rt.id];
  // CASES: a won case is not locked; its draft (a question after the win) opens the composer.
  const openWon = Boolean(conv) && wonStaysOpen(workspace, rt);
  const pending = Boolean(draft && (['svar', 'oppnad'].includes(rt.status) || (openWon && (draft.text.trim() || draft.manual || draft.edited))));
  const lastMsg = msgs[msgs.length - 1];
  // The newest message decides "Nytt meddelande"; older messages read in above it never do.
  const content = `${lastMsg?.id ?? msgs.length}:${lastMsg?.text.length ?? 0}:${lastMsg?.documents?.length ?? 0}`;
  const draftContent = draft?.edited ? 'edited' : draft?.text;
  function goBottom() {
    const el = scroll.current;
    if (el) el.scrollTop = el.scrollHeight;
    nearBottom.current = true;
    setUnseen(false);
    setFarFromBottom(false);
  }
  // LAZY_INBOX: the newest messages can arrive after opening; stay at the bottom then, or offer the way down.
  useHistoryArrived(historyLoaded, () => {
    if (!contained) return;
    if (nearBottom.current) goBottom(); else setUnseen(true);
  });
  useEffect(() => {
    if (!contained) return;
    if (opened.current !== thread.id || nearBottom.current) goBottom();
    else setUnseen(true);
    opened.current = thread.id;
  }, [contained, thread.id, content, draftContent]);
  useEffect(() => {
    const el = scroll.current;
    if (!contained || !el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => { if (nearBottom.current) goBottom(); });
    observer.observe(el);
    return () => observer.disconnect();
  }, [contained]);
  // A later customer message can start a new case; real messages use their stored id, demo ones their index.
  const [splitKey, setSplitKey] = useState<string | null>(null);
  const canSplit = (i: number) => contained && (i > 0 || Boolean(start)) && shown[i]?.from === 'kund' && thread.status !== 'analys';
  const messages = <>
    <div ref={olderSentinel} aria-hidden="true" />
    {(slowOpen || slowOlder) && <p className="small muted" role="status">{slowOpen ? 'Hämtar meddelanden…' : 'Hämtar tidigare meddelanden…'}</p>}
    <div ref={list} className="msg-list">{shown.map((message, i) => {
      // CASES: the case the message is stored in, its tags and the three-dots menu instead of "Flytta till nytt ärende".
      const e = conv ? entryOf.get(message) : undefined;
      if (conv && e) return <Message key={message.id ?? `i:${i}`} message={message} thread={e.thread} caseMenu={<CaseMessageMenu view={conv} entry={e} />} caseTags={caseTags(conv, e)} />;
      return <Message key={message.id ?? `i:${i}`} message={message} thread={thread} onSplit={canSplit(i) ? () => setSplitKey(message.id ?? `i:${i}`) : undefined} />;
    })}</div>
  </>;
  const reply = conv
    ? <>{!caseChoiceInRow({ newUi, real: workspace?.mode === 'real', replyBox: pending }) && <CaseChoiceBoxes view={conv} />}{!(pending && workspace && replyingInBoxOn(workspace, newUi)) && <ReplyingTo view={conv} />}{pending ? <Composer thread={rt} /> : <StatusCard thread={rt} />}</>
    : pending ? <Composer thread={thread} /> : <StatusCard thread={thread} />;
  const labels = conv ? <><CaseHistories view={conv} openId={thread.id} /><CaseLabels view={conv} threads={state.threads} /></> : null;
  const readable = featureVisible(workspace, 'INBOX_READABLE');
  if (!contained) return <div className={`conv${readable ? ' conv-readable' : ''}`}>{labels}{messages}{reply}</div>;
  return <div className={`contained-conversation${readable ? ' conv-readable' : ''}`}>
    <div ref={scroll} className="conv message-scroll" role="region" aria-label="Meddelanden" tabIndex={0} onScroll={() => {
      const el = scroll.current;
      if (!el) return;
      nearBottom.current = nearConversationBottom(el.scrollTop, el.clientHeight, el.scrollHeight);
      if (nearBottom.current) setUnseen(false);
      setFarFromBottom(el.scrollHeight - el.scrollTop - el.clientHeight > SCROLL_JUMP_THRESHOLD);
    }}>{header}{labels}{messages}<div className="reply-dock">{pending && <div className="pending-label small b">Svarsutkast väntar</div>}{reply}</div></div>
    {unseen && <Button variant="prototype" className="btn btn-ghost btn-sm new-message" aria-label="Nytt meddelande, gå till senaste meddelandet" onClick={goBottom}>Nytt meddelande ↓</Button>}
    {!unseen && farFromBottom && <ScrollJump direction="down" label="Till slutet av konversationen" onClick={() => scrollToEdge(scroll.current, 'bottom')} />}
    <ConfirmDialog
      open={splitKey !== null}
      onOpenChange={open => { if (!open) setSplitKey(null); }}
      title="Flytta till nytt ärende?"
      description="Meddelandet och allt som kommit efter det flyttas till ett nytt ärende för samma kund. AI:n läser det nya ärendet, och offerten stannar kvar i det här."
      confirmLabel="Flytta"
      onConfirm={() => { if (splitKey) actions.splitThread(thread.id, splitKey); setSplitKey(null); }}
    />
  </div>;
}