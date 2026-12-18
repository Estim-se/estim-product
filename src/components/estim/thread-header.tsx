import { useState } from 'react';
import { useOpenedLabel } from './use-opened-label';
import { decisionStatus } from '@/lib/opened-label';
import type { Thread } from '@/data/inbox';
import { threadStatus } from '@/data/inbox';
import { Button } from '@/components/ui/button';
import { Icon } from './icon';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';
import { realSentStatus, telHref } from '@/lib/real-presentation';
import { ConfirmDialog } from './confirm-dialog';
import { ChannelAutoReplyToggle } from './channel-autoreply-toggle';
import { AUTO_REPLY_TEXTS } from '@/lib/channel-autoreply';
import { isOwnerRole } from '@/lib/owner-ai-settings';
import { casesCover, WON_OPEN_TEXT } from '@/lib/case-conversations';

// Thread identity and actions live at the top of the info column so they stay reachable
// while the conversation scrolls, without taking vertical space from the messages.
export function ThreadHeader({
  thread: t,
  customerThreadsCount = 1,
  onOpenHub,
  onCreateQuote,
}: {
  thread: Thread;
  customerThreadsCount?: number;
  onOpenHub?: (() => void) | undefined;
  onCreateQuote?: (() => void) | undefined;
}) {
  const { actions } = useEstim();
  const workspace = useWorkspace(), real = workspace.mode === 'real';
  const openedLabelOn = useOpenedLabel();
  // Only an owner switches automatic replies for a conversation; demo mode is unchanged.
  const autoLocked = real && !isOwnerRole(workspace.data?.role);
  const tel = real ? telHref(t.phone) : null;
  const status = (real && openedLabelOn ? decisionStatus(t) : null) ?? (real && t.status === 'skickad' ? realSentStatus(t) : threadStatus(t));
  const [confirmOpen, setConfirmOpen] = useState(false);
  const isWon = t.status === 'vunnen';
  const hasMultiple = customerThreadsCount >= 1 && Boolean(onOpenHub);

  return (
    <>
      <div className="thread-panel">
        <div className="thread-panel-id">
          <div className="avatar">{t.ini}</div>
          <div className="grow">
            <div className="thread-panel-name"><b>{t.name}</b><span className={`chip ${status[1]}`}>{status[0]}</span></div>
            <div className="small muted">{t.job}{t.place ? ` · ${t.place}` : ''}</div>
          </div>
        </div>
        {/* One full-width action per row, same size, in a fixed order. */}
        <div className="thread-panel-actions">
          {hasMultiple && (
            <Button
              variant="prototype"
              className="btn btn-ghost btn-sm"
              onClick={onOpenHub}
              aria-label={`Visa alla ${customerThreadsCount} konversationer för ${t.name}`}
            >
              <Icon name="back" /><Icon name="chatt" />Alla ({customerThreadsCount})
            </Button>
          )}
          {real ? (
            // Real mode opens the device's dialer; without a usable number there is no Ring button.
            tel && (
              <Button asChild variant="prototype" className="btn btn-ghost btn-sm">
                <a href={tel}><Icon name="phone" />Ring</a>
              </Button>
            )
          ) : (
            <Button
              variant="prototype"
              className="btn btn-ghost btn-sm"
              onClick={() => actions.toast(`Ringer ${t.phone !== '—' ? t.phone : '(inget nummer)'} (simulerat)`)}
            >
              <Icon name="phone" />Ring
            </Button>
          )}
          <ChannelAutoReplyToggle threadId={t.id} supported={t.ch === 'wa' || t.ch === 'email'} fallback={<Button
            variant="prototype"
            className="apt"
            role="switch"
            disabled={(real && t.ch !== 'wa') || autoLocked}
            title={autoLocked ? AUTO_REPLY_TEXTS.askOwner : undefined}
            aria-checked={t.autopilot}
            onClick={() => actions.toggleAuto(t.id)}
          >
            <span className={`toggle ${t.autopilot ? 'on' : ''}`} />AI svarar själv
          </Button>} />
          <Button
            variant="prototype"
            className={`btn btn-sm ${isWon ? 'btn-lime' : 'btn-ghost'}`}
            onClick={() => setConfirmOpen(true)}
            title={isWon ? 'Klicka för att återställa till skickad' : 'Markera detta jobb som vunnet'}
          >
            <Icon name="check" />{isWon ? 'Vunnet jobb' : 'Markera vunnen'}
          </Button>
          {onCreateQuote && (
            <Button variant="prototype" className="btn btn-primary btn-sm" onClick={onCreateQuote}>
              <Icon name="offert" />Skapa offert
            </Button>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={isWon ? 'Återställ jobbet?' : 'Markera jobbet som vunnet?'}
        description={isWon
          ? 'Jobbet flyttas tillbaka till inkorgen bland aktiva ärenden.'
          : casesCover(workspace, t) ? WON_OPEN_TEXT : 'Jobbet flyttas till Vunna. Nya meddelanden från kunden startar en separat konversation.'}
        confirmLabel={isWon ? 'Återställ' : 'Markera vunnen'}
        onConfirm={() => actions.markWon(t.id)}
      />
    </>
  );
}
