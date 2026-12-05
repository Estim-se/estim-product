// AI settings for one channel the auto-reply module handles (flag CHANNEL_AUTOREPLY): a switch for automatic replies
// and, when on, a switch to wait for a manual reply first. Owners edit; others read. Rendered inside the channel's card.
import { Button } from '@/components/ui/button';
import { AUTO_REPLY_TEXTS, clampLead, clampWait, LEAD_LIMITS, WAIT_LIMITS, type AutoReplyMode, type ChannelAutoReplySetting } from '@/lib/channel-autoreply';
import { InfoNote } from './info-note';

function Switch({ label, checked, disabled, onToggle }: { label: string; checked: boolean; disabled: boolean; onToggle: () => void }) {
  return <Button type="button" variant="prototype" role="switch" aria-label={label} aria-checked={checked} disabled={disabled}
    className={`toggle ${checked ? 'on' : ''}`} onClick={onToggle} />;
}

export function ChannelAutoReplyRows({ setting, isOwner, busy = false, onChange }: { setting: ChannelAutoReplySetting; isOwner: boolean; busy?: boolean; onChange: (setting: ChannelAutoReplySetting) => void }) {
  const t = AUTO_REPLY_TEXTS[setting.channel];
  const whatsapp = setting.channel === 'whatsapp';
  const minutes = whatsapp ? clampLead(setting.leadMinutes) : clampWait(setting.waitMinutes);
  const disabled = busy || !isOwner;
  const on = setting.mode !== 'off';
  const waiting = setting.mode === 'deadline';
  function apply(mode: AutoReplyMode, m = minutes) {
    if (disabled) return;
    onChange({ channel: setting.channel, mode, leadMinutes: whatsapp ? m : null, waitMinutes: whatsapp ? null : m });
  }
  const timeInput = <input type="number" aria-label={t.timeLabel} className="w-20 rounded border border-input px-2 py-0.5"
    min={whatsapp ? LEAD_LIMITS.min / 60 : WAIT_LIMITS.min} max={whatsapp ? LEAD_LIMITS.max / 60 : WAIT_LIMITS.max} step={whatsapp ? 1 : 15}
    value={whatsapp ? minutes / 60 : minutes} disabled={disabled}
    onChange={e => apply('deadline', whatsapp ? clampLead(Number(e.target.value) * 60) : clampWait(Number(e.target.value)))} />;
  return <>
    {!isOwner && <p className="small muted">Bara ägaren kan ändra de här inställningarna.</p>}
    <div className="kop">
      <span className="grow"><b>{t.toggle}</b></span>
      <span className="inline-flex items-center gap-2"><InfoNote label={`Mer om ${t.toggle.toLowerCase()}`}><p>{t.toggleInfo}</p></InfoNote>
        <Switch label={t.toggle} checked={on} disabled={disabled} onToggle={() => apply(on ? 'off' : 'always')} /></span>
    </div>
    {on && <div className="kop">
      <span className="grow"><b>{t.wait}</b>{waiting
        ? <span className="inline-flex flex-wrap items-center gap-1">{t.waitBefore}{timeInput}{t.waitAfter}</span>
        : <span>{t.waitOff}</span>}</span>
      <span className="inline-flex items-center gap-2"><InfoNote label={`Mer om ${t.wait.toLowerCase()}`}><p>{t.info(minutes)}</p></InfoNote>
        <Switch label={t.wait} checked={waiting} disabled={disabled} onToggle={() => apply(waiting ? 'always' : 'deadline')} /></span>
    </div>}
  </>;
}
