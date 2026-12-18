import { useEffect, useState } from 'react';
import { useServerFn } from '@tanstack/react-start';
import { Button } from '@/components/ui/button';
import type { Thread } from '@/data/inbox';
import { chooseDraftHold } from '@/lib/person-draft.functions';
import { holdFor, holdPart, personDraftBox, personDraftKeepOn, type HoldChoice, type PersonDraftInfo } from '@/lib/person-draft';
import { warningLines } from '@/lib/warning-text';
import { featurePartVisible } from '@/lib/feature-flag';
import { Icon } from './icon';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';

/** Everything the box says (Swedish, no en dash), kept here so a test can check the wording rules. */
export const PERSON_DRAFT_TEXT = {
  region: 'Ditt sparade utkast',
  suggestion: 'Nytt meddelande från kunden. AI har ett nytt förslag.',
  suggestionNote: 'Din text ligger kvar i utkastet tills du väljer.',
  kept: 'Nytt meddelande från kunden. Ditt utkast är kvar.',
  keptNote: 'AI:n fick inget nytt förslag:',
  undo: 'Nytt utkast genererat.',
  undoAi: 'Din tidigare text är sparad:',
  undoEmpty: 'Utkastet är tomt.',
  show: 'Visa förslaget',
  hide: 'Dölj förslaget',
  useAi: 'Använd AI:s text',
  /** LOOK_FIXES part suggestion_buttons (plan item 30): the new name, and the three buttons look the same. */
  useAiReply: 'Använd AI:s svar',
  keepMine: 'Behåll min text',
  showMine: 'Visa min text',
  hideMine: 'Dölj min text',
  takeBack: 'Ta tillbaka min text',
  keepAi: 'Behåll AI:s text',
  failed: 'Valet kunde inte sparas. Försök igen.',
} as const;

/**
 * The kept draft (flag PERSON_DRAFT_KEEP, per thread channel): shown above the draft while a person's text is held
 * for the newest customer message (src/lib/person-draft.ts decides).
 * - The AI wrote a new suggestion: "Visa förslaget", "Använd AI:s text" and "Behåll min text".
 * - No suggestion came (the price box or the price choice waited): the draft stayed, and the warnings say why.
 * - The person's text is not in the draft (the job failed or has not put it back): "Ta tillbaka min text".
 * Each choice goes through estim_draft_hold_choose and nothing is ever sent. Renders nothing with the flag off.
 */
export function PersonDraftBox({ thread, compact = false }: { thread: Thread; compact?: boolean }) {
  const workspace = useWorkspace();
  const { state } = useEstim();
  const choose = useServerFn(chooseDraftHold);
  const draft = state.drafts[thread.id];
  const part = holdPart(thread.ch);
  const info: PersonDraftInfo | null = part !== null && personDraftKeepOn(workspace, thread.ch)
    ? personDraftBox(true, holdFor(workspace.data?.draftHolds, thread.id), draft, thread.msgs)
    : null;
  const [shown, setShown] = useState<'mine' | 'suggestion' | null>(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const key = info ? `${info.kind}\u0000${info.personText}\u0000${info.suggestion ?? ''}` : '';
  // Another conversation, or another hold: a fresh box.
  useEffect(() => { setShown(null); setError(''); }, [thread.id, key]);
  if (!info || !part) return null;

  const T = PERSON_DRAFT_TEXT;
  // LOOK_FIXES part suggestion_buttons: every button in the row gets the same look; off, today's mix.
  const equal = featurePartVisible(workspace, 'LOOK_FIXES', 'suggestion_buttons');
  const main = equal ? 'btn btn-ghost btn-sm' : 'btn btn-primary btn-sm';
  const mineInDraft = info.kind !== 'undo';
  const hasText = Boolean(draft?.text.trim());
  const busy = working || Boolean(draft?.busy);
  const pick = (keep: HoldChoice) => {
    if (busy) return;
    setWorking(true); setError('');
    void workspace.realStore.chooseHold(thread.id, () => choose({ data: { threadId: thread.id, channel: part, keep } }))
      .catch(() => setError(T.failed))
      .finally(() => setWorking(false));
  };
  const toggle = (which: 'mine' | 'suggestion') => setShown((s) => (s === which ? null : which));
  const title = info.kind === 'suggestion' ? T.suggestion : info.kind === 'kept' ? T.kept : hasText ? T.undo : 'Din tidigare text är sparad.';
  const note = info.kind === 'suggestion' ? T.suggestionNote : info.kind === 'kept' ? T.keptNote : hasText ? T.undoAi : T.undoEmpty;
  const warnings = (list: readonly string[]) => <ul className="xs person-draft-warn">{warningLines(list).map((w) => <li key={w}>{w}</li>)}</ul>;

  return <section className={`price-gap person-draft${compact ? ' price-gap-compact' : ''}`} aria-label={T.region} aria-busy={busy}>
    <div className="price-gap-head"><Icon name="warn" /><span><b>{title}</b><span className="xs muted">{note}</span></span></div>
    {info.kind === 'kept' && warnings(info.warnings)}
    {shown === 'mine' && <p className="person-draft-text">{info.personText}</p>}
    {shown === 'suggestion' && info.suggestion && <>
      <p className="person-draft-text">{info.suggestion}</p>
      {info.warnings.length > 0 && warnings(info.warnings)}
    </>}
    {error && <p className="small price-gap-error" role="alert">{error}</p>}
    <div className="price-gap-foot">
      {!mineInDraft && <>
        <Button variant="prototype" className="btn btn-ghost btn-sm" aria-expanded={shown === 'mine'} disabled={busy} onClick={() => toggle('mine')}>{shown === 'mine' ? T.hideMine : T.showMine}</Button>
        <Button variant="prototype" className={main} disabled={busy} onClick={() => pick('person')}>{T.takeBack}</Button>
      </>}
      {info.suggestion && <>
        <Button variant="prototype" className="btn btn-ghost btn-sm" aria-expanded={shown === 'suggestion'} disabled={busy} onClick={() => toggle('suggestion')}>{shown === 'suggestion' ? T.hide : T.show}</Button>
        <Button variant="prototype" className={main} disabled={busy} onClick={() => pick('ai')}>{equal ? T.useAiReply : T.useAi}</Button>
      </>}
      {(mineInDraft || hasText) && <Button variant="prototype" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => pick('discard')}>{mineInDraft ? T.keepMine : T.keepAi}</Button>}
      {working && <span className="spin" role="status" aria-label="Arbetar" />}
    </div>
  </section>;
}
