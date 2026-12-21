// Cases in one conversation, the views (#362 step 5; flag CASES, part per thread channel; rules in
// src/lib/case-conversations.ts, display decided in docs/channels/thread-cases-display.md). Used by the v2 inbox and the
// older conversation view only while conversationOn(workspace, thread) holds; otherwise nothing here renders and those
// views are today's.
import { useContext, useId, useMemo, useState } from 'react';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { useServerFn } from '@tanstack/react-start';
import type { Thread } from '@/data/inbox';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { calc, kr } from '@/lib/quote';
import {
  CASE_TEXT,
  withoutCaseChoiceWait,
  caseActionMessage,
  caseName,
  casePart,
  caseState,
  caseTargets,
  caseTitle,
  conversationOn,
  conversationView,
  type CaseActionResult,
  type CaseChoice,
  type ConversationMessage,
  type ConversationView,
} from '@/lib/case-conversations';
import { COMPLETE_CASE_TEXTS, canCompleteCase, caseLabel, completeCaseMessage, type CompleteCaseResult } from '@/lib/thread-cases';
import { featurePartVisible } from '@/lib/feature-flag';
import { priceWaitsFirst } from '@/lib/price-before-job';
import { chooseCaseFn, linkCaseMessageFn, moveCaseMessageFn, newCaseFromMessageFn } from '@/lib/case-conversations.functions';
import { completeCase } from '@/lib/thread-cases.functions';
import { ConfirmDialog } from './confirm-dialog';
import { Icon } from './icon';
import { useEstim } from './store-provider';
import { useThreadHistory } from './thread-history-hook';
import { useWorkspace } from './workspace-provider';
import { WorkspaceContext } from './workspace-context';

/**
 * The conversation t belongs to, or null while the conversation view is off for it (today's view). Reads the workspace
 * without requiring a provider, so a view rendered on its own (a component test) stays today's.
 */
export function useCaseConversation(t: Thread | undefined, workspaceOverride?: Parameters<typeof conversationOn>[0]): ConversationView | null {
  const { state } = useEstim();
  const ctx = useContext(WorkspaceContext);
  const workspace = workspaceOverride ?? ctx;
  const on = conversationOn(workspace, t);
  const threads = state.threads, drafts = state.drafts;
  return useMemo(() => (on && t && threads ? conversationView(threads, t, drafts ?? {}) : null), [on, t, threads, drafts]);
}

/** LAZY_INBOX: keeps the other cases' newest messages read while their conversation is open. */
function CaseHistory({ id }: { id: string }) {
  useThreadHistory(id);
  return null;
}
export function CaseHistories({ view, openId }: { view: ConversationView; openId: string }) {
  return <>{view.cases.filter(c => c.id !== openId).map(c => <CaseHistory key={c.id} id={c.id} />)}</>;
}

const failed: CaseActionResult = { ok: false, reason: 'failed' };

function useCaseActions(onSelectCase?: (id: string) => void) {
  const workspace = useWorkspace();
  const { actions } = useEstim();
  const selectCase = onSelectCase ?? actions.select;
  const move = useServerFn(moveCaseMessageFn);
  const link = useServerFn(linkCaseMessageFn);
  const create = useServerFn(newCaseFromMessageFn);
  const choose = useServerFn(chooseCaseFn);
  const complete = useServerFn(completeCase);
  const run = async (call: () => Promise<CaseActionResult>) => {
    const out = (await workspace.realStore.caseAction(call, o => caseActionMessage(o ?? failed))) ?? failed;
    // A new case opens; a job put in its parent's quote leaves, so its parent opens.
    if (out.ok && out.threadId && (out.action === 'new_case' || out.action === 'samma')) selectCase(out.threadId);
    return out;
  };
  return {
    move: (e: ConversationMessage, target: Thread) => {
      const channel = casePart(e.thread.ch);
      if (!channel || !e.message.id) return Promise.resolve(failed);
      return run(() => move({ data: { threadId: e.thread.id, messageId: e.message.id!, targetId: target.id, channel } }));
    },
    link: (e: ConversationMessage, target: Thread, on: boolean) => {
      const channel = casePart(e.thread.ch);
      if (!channel || !e.message.id) return Promise.resolve(failed);
      return run(() => link({ data: { threadId: e.thread.id, messageId: e.message.id!, caseId: target.id, on, channel } }));
    },
    newCase: (e: ConversationMessage) => {
      const channel = casePart(e.thread.ch);
      if (!channel || !e.message.id) return Promise.resolve(failed);
      return run(() => create({ data: { threadId: e.thread.id, messageId: e.message.id!, channel } }));
    },
    choose: (t: Thread, choice: CaseChoice) => {
      const channel = casePart(t.ch);
      if (!channel) return Promise.resolve(failed);
      return run(() => choose({ data: { threadId: t.id, choice, channel } }));
    },
    complete: async (t: Thread) => {
      const channel = casePart(t.ch);
      const none: CompleteCaseResult = { ok: false, reason: 'failed' };
      if (!channel) return none;
      return (await workspace.realStore.caseAction(() => complete({ data: { threadId: t.id, channel } }), o => completeCaseMessage(o ?? none))) ?? none;
    },
  };
}

/** The cases at the top of the conversation: job title, quote number, state, "Tillägg till #1004", and the actions. */
export function CaseLabels({ view, threads, compact = false, activeId, onSelectCase, onOpenQuote }: {
  view: ConversationView;
  threads: readonly Thread[];
  compact?: boolean;
  activeId?: string | undefined;
  onSelectCase?: ((id: string) => void) | undefined;
  onOpenQuote?: ((id: string) => void) | undefined;
}) {
  const { actions } = useEstim();
  const act = useCaseActions(onSelectCase);
  const selectCase = onSelectCase ?? actions.select;
  const openQuote = onOpenQuote ?? actions.openDrawer;
  const [completing, setCompleting] = useState<Thread | null>(null);
  return <section className={`case-labels${compact ? ' case-labels-compact' : ''}`} aria-label={CASE_TEXT.labels}>
    <ul className="case-label-list">
      {view.cases.map(c => {
        const state = caseState(c);
        const link = caseLabel(c, threads);
        const active = Boolean(activeId && c.id === activeId);
        const canSwitch = Boolean(activeId && onSelectCase && view.cases.length > 1);
        return <li key={c.id} className="case-label" data-state={state} data-active={active ? 'true' : undefined} aria-label={caseName(c)}>
          {canSwitch
            ? <button type="button" className="case-label-title-btn" aria-current={active ? 'true' : undefined} onClick={() => selectCase(c.id)}><b className="case-label-title">{caseTitle(c)}</b></button>
            : <b className="case-label-title">{caseTitle(c)}</b>}
          {c.q?.nr && <button type="button" className="case-label-quote" onClick={() => openQuote(c.id)}>{CASE_TEXT.quote(c.q.nr)}</button>}
          <span className="case-label-state">{state}</span>
          {link && (link.targetId
            ? <button type="button" className="case-label-link" onClick={() => selectCase(link.targetId!)}>{link.text}</button>
            : <span className="case-label-link">{link.text}</span>)}
          {canCompleteCase(c) && <button type="button" className="case-label-complete" onClick={() => setCompleting(c)}>{COMPLETE_CASE_TEXTS.action}</button>}
        </li>;
      })}
    </ul>
    <ConfirmDialog open={completing !== null} onOpenChange={open => { if (!open) setCompleting(null); }}
      title={COMPLETE_CASE_TEXTS.title} description={COMPLETE_CASE_TEXTS.description} confirmLabel={COMPLETE_CASE_TEXTS.action}
      onConfirm={() => { const c = completing; setCompleting(null); if (c) void act.complete(c); }} />
  </section>;
}

/** "Gäller: Elcentral #1002, Laddbox" under a customer message, while the conversation holds more than one case. */
export function caseTags(view: ConversationView, entry: ConversationMessage): string | null {
  if (view.cases.length < 2 || !entry.caseIds.length) return null;
  const names = entry.caseIds.map(id => view.cases.find(c => c.id === id)).filter((c): c is Thread => Boolean(c)).map(caseName);
  return names.length ? `${CASE_TEXT.concerns}: ${names.join(', ')}` : null;
}

type PickKind = 'move' | 'linkOn' | 'linkOff';
const PICK_TEXT: Record<PickKind, { title: string; note: string }> = {
  move: { title: CASE_TEXT.moveTitle, note: CASE_TEXT.moveNote },
  linkOn: { title: CASE_TEXT.linkOnTitle, note: CASE_TEXT.linkOnNote },
  linkOff: { title: CASE_TEXT.linkOffTitle, note: CASE_TEXT.linkOffNote },
};

/** The three dots on a customer message: move it, link it, unlink it, or make it a new case. */
export function CaseMessageMenu({ view, entry, onSelectCase }: { view: ConversationView; entry: ConversationMessage; onSelectCase?: ((id: string) => void) | undefined }) {
  const act = useCaseActions(onSelectCase);
  const [pick, setPick] = useState<PickKind | null>(null);
  const [choice, setChoice] = useState<string>('');
  const [confirmNew, setConfirmNew] = useState(false);
  const [busy, setBusy] = useState(false);
  if (entry.message.from !== 'kund' || !entry.message.id) return null;
  const targets = caseTargets(view, entry);
  const list = pick === 'move' ? targets.move : pick === 'linkOn' ? targets.linkOn : pick === 'linkOff' ? targets.linkOff : [];
  const completed = Boolean(entry.thread.case?.completedAt);
  const open = (p: PickKind) => { setChoice(''); setPick(p); };
  const save = () => {
    const target = list.find(c => c.id === choice);
    const p = pick;
    if (!target || !p || busy) return;
    setBusy(true);
    const done = p === 'move' ? act.move(entry, target) : act.link(entry, target, p === 'linkOn');
    void done.finally(() => { setBusy(false); setPick(null); });
  };
  return <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="case-msg-menu" aria-label={CASE_TEXT.menu} title={CASE_TEXT.menu}><Icon name="more" /></button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="ui-v2 v2-menu">
        {targets.move.length > 0 && !completed && <DropdownMenuItem onSelect={() => open('move')}>{CASE_TEXT.move}</DropdownMenuItem>}
        {targets.linkOn.length > 0 && <DropdownMenuItem onSelect={() => open('linkOn')}>{CASE_TEXT.linkOn}</DropdownMenuItem>}
        {targets.linkOff.length > 0 && <DropdownMenuItem onSelect={() => open('linkOff')}>{CASE_TEXT.linkOff}</DropdownMenuItem>}
        {!completed && <DropdownMenuItem onSelect={() => setConfirmNew(true)}>{CASE_TEXT.newCase}</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
    <AlertDialog.Root open={pick !== null} onOpenChange={o => { if (!o) setPick(null); }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="ov confirm-overlay" />
        <AlertDialog.Content className="md confirm-modal">
          <div className="md-h"><AlertDialog.Title className="overlay-heading">{pick ? PICK_TEXT[pick].title : ''}</AlertDialog.Title></div>
          <div className="md-b">
            <AlertDialog.Description className="small muted">{pick ? PICK_TEXT[pick].note : ''}</AlertDialog.Description>
            <div className="case-pick" role="radiogroup" aria-label={pick ? PICK_TEXT[pick].title : ''}>
              {list.map(c => <label key={c.id} className="case-pick-option">
                <input type="radio" name="case-pick" value={c.id} checked={choice === c.id} onChange={() => setChoice(c.id)} />{caseName(c)}
              </label>)}
            </div>
          </div>
          <div className="md-f confirm-actions">
            <AlertDialog.Cancel asChild><Button variant="prototype" className="btn btn-ghost btn-sm">{CASE_TEXT.cancel}</Button></AlertDialog.Cancel>
            <Button variant="prototype" className="btn btn-primary btn-sm" disabled={!choice || busy} onClick={save}><Icon name="check" />{CASE_TEXT.confirm}</Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
    <ConfirmDialog open={confirmNew} onOpenChange={setConfirmNew} title={CASE_TEXT.newCaseTitle} description={CASE_TEXT.newCaseNote}
      confirmLabel={CASE_TEXT.newCase} onConfirm={() => { setConfirmNew(false); void act.newCase(entry); }} />
  </>;
}

/**
 * "Kunden nämner ett nytt jobb: Laddbox" for a case whose choice waits ('vantar') or whose reply asks the customer
 * ('fraga'): Lägg i samma offert / Eget ärende / Fråga kunden. A refusal is shown in the box.
 */
export function CaseChoiceBoxes({ view, compact = false, inTool = false, onSelectCase }: { view: ConversationView; compact?: boolean; inTool?: boolean; onSelectCase?: ((id: string) => void) | undefined }) {
  const workspace = useWorkspace();
  const { state } = useEstim();
  const open = openCaseChoices(view);
  if (!open.length) return null;
  // PRICE_BEFORE_NEW_JOB: the price box (or "Gör ni detta?") of the conversation's draft is answered first.
  if (!inTool && priceWaitsFirst(workspace, view.drafting, state.drafts[view.drafting.id])) return null;
  // IP-H (IR 6): while the AI works on any case of the conversation the choice waits, with its reason, instead of
  // racing the running reply (a merge is refused while a job runs, and a person's own AI run has no job row).
  const aiBusy = caseConversationBusy(view, state.drafts);
  return <>{open.map(c => <CaseChoiceBox key={c.id} thread={c} compact={compact} inTool={inTool} titled={!inTool || open.length > 1} aiBusy={aiBusy} onSelectCase={onSelectCase} />)}</>;
}

/** The cases whose new-job choice is still open ('vantar' or 'fraga'). */
export function openCaseChoices(view: ConversationView): Thread[] {
  return view.cases.filter(c => c.case?.conversation?.choice && c.case.conversation.choice.state !== 'eget');
}

/**
 * IP-H (IR 6): the one rule for where an open new-job choice is presented. In the draft's button row ("Nytt jobb")
 * when the row is drawn: the new look, a real company and a shown reply box. Otherwise as a box of its own above the
 * reply. Every view asks this, so the choice is never shown twice. One case the views cannot see: the new look's reply
 * box folded by the person hides the row, so the composer then shows the box itself (composer.tsx).
 */
export function caseChoiceInRow(o: { newUi: boolean; real: boolean; replyBox: boolean }): boolean {
  return o.newUi && o.real && o.replyBox;
}

/**
 * IP-H (IR 6): the draft's "Kunden nämner ett nytt jobb: …" line repeats the choice, so it leaves the warnings whenever
 * the conversation presents an open choice (in the row or as a box, now or right after the price).
 */
export function choiceWarnings(view: ConversationView | null | undefined, warnings: readonly string[] | undefined | null): string[] {
  return view && openCaseChoices(view).length ? withoutCaseChoiceWait(warnings) : [...(warnings ?? [])];
}

/** True while the AI works on any case of the conversation (its status is "analys" or its draft is being written). */
export function caseConversationBusy(view: ConversationView, drafts: Readonly<Record<string, { busy?: boolean | undefined } | undefined>>): boolean {
  return view.cases.some(c => c.status === 'analys' || Boolean(drafts[c.id]?.busy));
}

function CaseChoiceBox({ thread: t, compact = false, inTool = false, titled = true, aiBusy = false, onSelectCase }: { thread: Thread; compact?: boolean; inTool?: boolean; titled?: boolean; aiBusy?: boolean; onSelectCase?: ((id: string) => void) | undefined }) {
  const act = useCaseActions(onSelectCase);
  const whyId = useId();
  const why = aiBusy ? { 'aria-describedby': whyId } : {};
  const [working, setBusy] = useState(false);
  const busy = working || aiBusy;
  const [error, setError] = useState('');
  const state = t.case?.conversation?.choice?.state;
  const pick = (choice: CaseChoice) => {
    if (busy) return;
    setBusy(true); setError('');
    void act.choose(t, choice).then(out => { if (!out.ok) setError(caseActionMessage(out)); }).finally(() => setBusy(false));
  };
  // In the draft's button row: the panel carries the heading, and the buttons match the other panels.
  if (inTool) return <section className="case-choice-tool" aria-label={CASE_TEXT.choiceRegion} aria-busy={busy}>
    {titled && <b>{CASE_TEXT.choiceTitle(caseTitle(t))}</b>}
    {state === 'fraga' && <p className="small muted">{CASE_TEXT.choiceAsked}</p>}
    {aiBusy && <p id={whyId} className="small muted" role="status">{CASE_TEXT.choiceBusy}</p>}
    {error && <p className="small" role="alert">{error}</p>}
    <div className="visit-actions">
      <Button type="button" className="visit-submit" disabled={busy} {...why} onClick={() => pick('samma')}>{CASE_TEXT.same}</Button>
      <Button type="button" variant="outline" disabled={busy} {...why} onClick={() => pick('eget')}>{CASE_TEXT.own}</Button>
      {state === 'vantar' && <Button type="button" variant="outline" disabled={busy} {...why} onClick={() => pick('fraga')}>{CASE_TEXT.ask}</Button>}
    </div>
  </section>;
  return <section className={`price-gap case-choice${compact ? ' price-gap-compact' : ''}`} aria-label={CASE_TEXT.choiceRegion} aria-busy={busy}>
    <div className="price-gap-head"><Icon name="warn" /><span><b>{CASE_TEXT.choiceTitle(caseTitle(t))}</b><span className="xs muted">{state === 'fraga' ? CASE_TEXT.choiceAsked : CASE_TEXT.choiceNote}</span></span></div>
    {aiBusy && <p id={whyId} className="small muted" role="status">{CASE_TEXT.choiceBusy}</p>}
    {error && <p className="small price-gap-error" role="alert">{error}</p>}
    <div className="price-gap-foot">
      <Button variant="prototype" className="btn btn-primary btn-sm" disabled={busy} {...why} onClick={() => pick('samma')}>{CASE_TEXT.same}</Button>
      <Button variant="prototype" className="btn btn-ghost btn-sm" disabled={busy} {...why} onClick={() => pick('eget')}>{CASE_TEXT.own}</Button>
      {state === 'vantar' && <Button variant="prototype" className="btn btn-ghost btn-sm" disabled={busy} {...why} onClick={() => pick('fraga')}>{CASE_TEXT.ask}</Button>}
    </div>
  </section>;
}

/** Each case's quote: "Offertutkast #1002, 12 000 kr efter ROT" with a button that opens it. */
export function CaseQuotes({ view }: { view: ConversationView }) {
  const { actions } = useEstim();
  const quoted = view.cases.filter(c => c.q);
  if (!quoted.length) return null;
  return <ul className="case-quotes">
    {quoted.map(c => <li key={c.id}>
      <span>{caseTitle(c)}: Offertutkast #{c.q!.nr}, {kr(calc(c.q!).betala)} efter ROT</span>
      <Button variant="prototype" className="btn btn-ghost btn-sm" onClick={() => actions.openDrawer(c.id)}>Visa offert #{c.q!.nr}</Button>
    </li>)}
  </ul>;
}

/** "Svarar på: Laddbox #1003" above the draft, while the conversation holds more than one case. */
/** LOOK_FIXES part replying_in_box (new look, real company): the reply box shows "Svarar på" itself, so the views leave it out. */
export function replyingInBoxOn(workspace: ReturnType<typeof useWorkspace>, newUi: boolean): boolean {
  return newUi && workspace.mode === 'real' && featurePartVisible(workspace, 'LOOK_FIXES', 'replying_in_box');
}

export function ReplyingTo({ view }: { view: ConversationView }) {
  if (view.cases.length < 2) return null;
  return <p className="small muted case-replying">{CASE_TEXT.replyingTo}: {caseName(view.drafting)}</p>;
}
