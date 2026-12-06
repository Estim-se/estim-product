// AI settings for one channel the auto-reply module handles (flag CHANNEL_AUTOREPLY): a switch for automatic replies;
// when on, a wait for a manual reply first and quiet hours. Owners edit; others read. Rendered inside the channel's card.
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { AUTO_REPLY_TEXTS, clampWaitFor, DEFAULT_QUIET, minutesFromTime, timeFromMinutes, waitLimitsFor, type AutoReplyMode, type ChannelAutoReplySetting } from '@/lib/channel-autoreply';
import { quietHours } from '../../../supabase/functions/_shared/channel-autoreply-timing';
import { InfoNote } from './info-note';

function Switch({ label, checked, disabled, onToggle }: { label: string; checked: boolean; disabled: boolean; onToggle: () => void }) {
  return <Button type="button" variant="prototype" role="switch" aria-label={label} aria-checked={checked} disabled={disabled}
    className={`toggle ${checked ? 'on' : ''}`} onClick={onToggle} />;
}

function Row({ title, info, checked, disabled, onToggle, children }: { title: string; info: ReactNode; checked: boolean; disabled: boolean; onToggle: () => void; children?: ReactNode }) {
  return <div className="kop">
    <div className="grow"><div className="flex items-center gap-2"><b>{title}</b><InfoNote align="start" label={`Mer om ${title.toLowerCase()}`}><p>{info}</p></InfoNote></div>{children}</div>
    <Switch label={title} checked={checked} disabled={disabled} onToggle={onToggle} />
  </div>;
}

export function ChannelAutoReplyRows({ setting, isOwner, busy = false, onChange }: { setting: ChannelAutoReplySetting; isOwner: boolean; busy?: boolean; onChange: (setting: ChannelAutoReplySetting) => void }) {
  const t = AUTO_REPLY_TEXTS[setting.channel];
  const q = AUTO_REPLY_TEXTS.quiet;
  const limits = waitLimitsFor(setting.channel);
  const minutes = clampWaitFor(setting.channel, setting.waitMinutes);
  const disabled = busy || !isOwner;
  const on = setting.mode !== 'off';
  const waiting = setting.mode === 'deadline';
  const quiet = quietHours(setting.quietFrom, setting.quietTo);
  const [capped, setCapped] = useState(false);
  // Typed times stay local until they form a valid period, so an unfinished value is never saved.
  const [times, setTimes] = useState<{ from: string; to: string } | null>(null);
  const shownTimes = times ?? { from: timeFromMinutes(quiet?.from ?? DEFAULT_QUIET.from), to: timeFromMinutes(quiet?.to ?? DEFAULT_QUIET.to) };
  const timesInvalid = times !== null && quietHours(minutesFromTime(times.from), minutesFromTime(times.to)) === null;

  function save(next: Partial<ChannelAutoReplySetting>) {
    if (disabled) return;
    onChange({ channel: setting.channel, mode: setting.mode, leadMinutes: null, waitMinutes: minutes,
      quietFrom: quiet?.from ?? null, quietTo: quiet?.to ?? null, ...next });
  }
  const setMode = (mode: AutoReplyMode) => save({ mode });
  function setWait(raw: number) {
    if (!Number.isFinite(raw)) return;
    setCapped(raw > limits.max);
    save({ mode: 'deadline', waitMinutes: clampWaitFor(setting.channel, raw) });
  }
  function setTime(key: 'from' | 'to', value: string) {
    const next = { ...shownTimes, [key]: value };
    setTimes(next);
    const period = quietHours(minutesFromTime(next.from), minutesFromTime(next.to));
    if (period) save({ quietFrom: period.from, quietTo: period.to });
  }
  function toggleQuiet() {
    setTimes(null);
    save(quiet ? { quietFrom: null, quietTo: null } : { quietFrom: DEFAULT_QUIET.from, quietTo: DEFAULT_QUIET.to });
  }

  // Same field style as the rest of the settings form (.input.sm), sized for the value.
  const waitInput = <input type="number" aria-label={t.timeLabel} className="input sm autoreply-num"
    min={limits.min} max={limits.max} step={15} value={minutes} disabled={disabled} onChange={e => setWait(Number(e.target.value))} />;
  const clockInput = (key: 'from' | 'to', label: string) => <input type="time" aria-label={label} className="input sm autoreply-clock"
    value={shownTimes[key]} disabled={disabled} onChange={e => setTime(key, e.target.value)} />;
  return <>
    {!isOwner && <p className="small muted">Bara ägaren kan ändra de här inställningarna.</p>}
    <Row title={t.toggle} info={t.toggleInfo} checked={on} disabled={disabled} onToggle={() => setMode(on ? 'off' : 'always')} />
    {on && <Row title={t.wait} info={t.info()} checked={waiting} disabled={disabled} onToggle={() => setMode(waiting ? 'always' : 'deadline')}>
      {waiting ? <span className="inline-flex flex-wrap items-center gap-1">{t.waitBefore}{waitInput}{t.waitAfter}</span> : <span>{t.waitOff}</span>}
      {waiting && capped && <span role="status">{t.waitMaxNote}</span>}
    </Row>}
    {on && <Row title={q.toggle} info={t.quietInfo} checked={Boolean(quiet)} disabled={disabled} onToggle={toggleQuiet}>
      {quiet || times
        ? <span className="inline-flex flex-wrap items-center gap-1">{q.between}{clockInput('from', q.fromLabel)}{q.and}{clockInput('to', q.toLabel)}</span>
        : <span>{q.off}</span>}
      {timesInvalid && <span role="alert">{q.invalid}</span>}
    </Row>}
  </>;
}
