// AI settings for one channel the auto-reply module handles (flag CHANNEL_AUTOREPLY): a switch for automatic replies;
// when on, a wait for a manual reply first and quiet hours. Owners edit; others read. Rendered inside the channel's card.
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { AUTO_REPLY_TEXTS, clampWaitFor, DEFAULT_QUIET, minutesFromTime, timeFromMinutes, waitLimitsFor, type AutoReplyMode, type ChannelAutoReplySetting } from '@/lib/channel-autoreply';
import { quietHours } from '../../../supabase/functions/_shared/channel-autoreply-timing';
import { InfoNote } from './info-note';
import { useContext } from 'react';
import { WorkspaceContext } from './workspace-context';
import { featurePartVisible } from '@/lib/feature-flag';

function Switch({ label, checked, disabled, onToggle }: { label: string; checked: boolean; disabled: boolean; onToggle: () => void }) {
  return <Button type="button" variant="prototype" role="switch" aria-label={label} aria-checked={checked} disabled={disabled}
    className={`toggle ${checked ? 'on' : ''}`} onClick={onToggle} />;
}

function Row({ title, info, checked, disabled, onToggle, sub = false, children }: { title: string; info: ReactNode; checked: boolean; disabled: boolean; onToggle: () => void; sub?: boolean; children?: ReactNode }) {
  return <div className={sub ? 'kop kop-sub' : 'kop'}>
    <div className="grow"><div className="flex items-center gap-2"><b>{title}</b><InfoNote align="start" label={`Mer om ${title.toLowerCase()}`}><p>{info}</p></InfoNote></div>{children}</div>
    <Switch label={title} checked={checked} disabled={disabled} onToggle={onToggle} />
  </div>;
}

export function ChannelAutoReplyRows({ setting, isOwner, busy = false, onChange }: { setting: ChannelAutoReplySetting; isOwner: boolean; busy?: boolean; onChange: (setting: ChannelAutoReplySetting) => void }) {
  const t = AUTO_REPLY_TEXTS[setting.channel];
  // AUTOREPLY_NATURAL_DELAY (per channel): without a wait the reply goes out after 2-5 minutes, so the row has no text under it.
  const workspace = useContext(WorkspaceContext);
  const natural = featurePartVisible(workspace, 'AUTOREPLY_NATURAL_DELAY', setting.channel);
  // LOOK_FIXES part settings_indent: the choices that appear under the switch are indented.
  const sub = featurePartVisible(workspace, 'LOOK_FIXES', 'settings_indent');
  const q = AUTO_REPLY_TEXTS.quiet;
  const limits = waitLimitsFor(setting.channel);
  const minutes = clampWaitFor(setting.channel, setting.waitMinutes);
  const waitHours = Math.floor(minutes / 60);
  const waitMins = minutes % 60;
  const maxHours = Math.floor(limits.max / 60);
  const disabled = busy || !isOwner;
  const on = setting.mode !== 'off';
  const waiting = setting.mode === 'deadline';
  const quiet = quietHours(setting.quietFrom, setting.quietTo);
  const [capped, setCapped] = useState(false);
  const [waitDraft, setWaitDraft] = useState<{ hours?: string; minutes?: string }>({});
  // Typed times stay local until they form a valid 24h period, so an unfinished value is never saved.
  const [times, setTimes] = useState<{ from: string; to: string } | null>(null);
  const shownTimes = times ?? { from: timeFromMinutes(quiet?.from ?? DEFAULT_QUIET.from), to: timeFromMinutes(quiet?.to ?? DEFAULT_QUIET.to) };
  const fromMin = times ? minutesFromTime(times.from) : null;
  const toMin = times ? minutesFromTime(times.to) : null;
  const timeFormatInvalid = times !== null && (fromMin === null || toMin === null);
  const timeRangeInvalid = times !== null && !timeFormatInvalid && quietHours(fromMin, toMin) === null;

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
  function changeWaitPart(part: 'hours' | 'minutes', value: string) {
    if (value.trim() === '') { setWaitDraft(d => ({ ...d, [part]: '' })); return; }
    const raw = Number(value);
    if (!Number.isFinite(raw)) return;
    const clampedPart = Math.max(0, Math.floor(raw));
    const h = part === 'hours' ? clampedPart : waitDraft.hours === '' ? 0 : waitHours;
    const m = part === 'minutes' ? clampedPart : waitDraft.minutes === '' ? 0 : waitMins;
    setWaitDraft({});
    setWait(h * 60 + m);
  }
  function setTime(key: 'from' | 'to', value: string) {
    const next = { ...shownTimes, [key]: value };
    setTimes(next);
    const period = quietHours(minutesFromTime(next.from), minutesFromTime(next.to));
    if (period) save({ quietFrom: period.from, quietTo: period.to });
  }
  function normalizeTime(key: 'from' | 'to') {
    if (!times) return;
    const parsed = minutesFromTime(times[key]);
    if (parsed !== null) setTimes(prev => prev ? { ...prev, [key]: timeFromMinutes(parsed) } : prev);
  }
  function toggleQuiet() {
    setTimes(null);
    save(quiet ? { quietFrom: null, quietTo: null } : { quietFrom: DEFAULT_QUIET.from, quietTo: DEFAULT_QUIET.to });
  }

  // Same field style as the rest of the settings form (.input.sm), sized for the value.
  const hoursInput = <input type="number" inputMode="numeric" aria-label={t.hoursLabel} className="input sm autoreply-num"
    min={0} max={maxHours} step={1} value={waitDraft.hours ?? String(waitHours)} disabled={disabled}
    onChange={e => changeWaitPart('hours', e.target.value)} onBlur={() => setWaitDraft({})} />;
  const minutesInput = <input type="number" inputMode="numeric" aria-label={t.minutesLabel} className="input sm autoreply-num"
    min={0} max={59} step={1} value={waitDraft.minutes ?? String(waitMins)} disabled={disabled}
    onChange={e => changeWaitPart('minutes', e.target.value)} onBlur={() => setWaitDraft({})} />;
  // Text input enforces Swedish 24h HH:MM regardless of browser/OS locale (native type="time" shows AM/PM on en-US).
  const clockInput = (key: 'from' | 'to', label: string) => <input type="text" inputMode="numeric" autoComplete="off"
    placeholder="HH:MM" maxLength={5} aria-label={label} className="input sm autoreply-clock"
    value={shownTimes[key]} disabled={disabled} onChange={e => setTime(key, e.target.value)} onBlur={() => normalizeTime(key)} />;
  return <>
    {!isOwner && <p className="small muted">Bara ägaren kan ändra de här inställningarna.</p>}
    <Row title={t.toggle} info={t.toggleInfo} checked={on} disabled={disabled} onToggle={() => setMode(on ? 'off' : 'always')} />
    {on && <Row sub={sub} title={t.wait} info={t.info()} checked={waiting} disabled={disabled} onToggle={() => setMode(waiting ? 'always' : 'deadline')}>
      {waiting ? <span className="inline-flex flex-wrap items-center gap-1"><span>{t.waitBefore}</span><span className="inline-flex items-center gap-1 whitespace-nowrap">{hoursInput}<span>{t.waitHours}</span>{minutesInput}<span>{t.waitMinutes}</span></span></span> : !natural && <span>{t.waitOff}</span>}
      {waiting && capped && <span role="status">{t.waitMaxNote}</span>}
    </Row>}
    {on && <Row sub={sub} title={q.toggle} info={t.quietInfo} checked={Boolean(quiet)} disabled={disabled} onToggle={toggleQuiet}>
      {quiet || times
        ? <span className="inline-flex flex-wrap items-center gap-1"><span>{q.between}</span><span className="inline-flex items-center gap-1 whitespace-nowrap">{clockInput('from', q.fromLabel)}<span>{q.and}</span>{clockInput('to', q.toLabel)}</span></span>
        : <span>{q.off}</span>}
      {timeFormatInvalid && <span role="alert">{q.invalidFormat}</span>}
      {timeRangeInvalid && <span role="alert">{q.invalid}</span>}
    </Row>}
  </>;
}
