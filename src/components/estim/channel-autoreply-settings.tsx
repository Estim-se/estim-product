// AI settings per channel (flag CHANNEL_AUTOREPLY): one choice for each channel the module handles. Owners edit; others read.
import { Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { AUTO_REPLY_TEXTS, clampLead, clampWait, LEAD_LIMITS, WAIT_LIMITS, settingFor, type AutoReplyChannel, type AutoReplyMode, type ChannelAutoReplySetting } from '@/lib/channel-autoreply';

function InfoTip({ text }: { text: string }) {
  return <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon" aria-label="Mer info" className="h-7 w-7 shrink-0 text-muted-foreground"><Info className="h-4 w-4" /></Button></TooltipTrigger><TooltipContent className="max-w-xs">{text}</TooltipContent></Tooltip>;
}

function ChannelBlock({ setting, isOwner, busy, onChange }: { setting: ChannelAutoReplySetting; isOwner: boolean; busy: boolean; onChange: (setting: ChannelAutoReplySetting) => void }) {
  const t = AUTO_REPLY_TEXTS[setting.channel];
  const minutes = setting.channel === 'whatsapp' ? clampLead(setting.leadMinutes) : clampWait(setting.waitMinutes);
  const limits = setting.channel === 'whatsapp' ? LEAD_LIMITS : WAIT_LIMITS;
  function apply(mode: AutoReplyMode, m = minutes) {
    if (!isOwner || busy) return;
    onChange({ channel: setting.channel, mode, leadMinutes: setting.channel === 'whatsapp' ? m : null, waitMinutes: setting.channel === 'email' ? m : null });
  }
  const name = `autoreply-${setting.channel}`;
  const disabled = busy || !isOwner;
  const option = (mode: AutoReplyMode, label: string, extra?: React.ReactNode) =>
    <div className="flex items-start gap-3 border-b border-border py-3 last:border-0"><input id={`${name}-${mode}`} className="mt-1 shrink-0" type="radio" name={name} checked={setting.mode === mode} disabled={disabled} onChange={() => apply(mode)} /><div className="flex min-w-0 flex-1 flex-wrap items-center gap-2"><label htmlFor={`${name}-${mode}`} className="min-w-0 cursor-pointer font-semibold text-foreground">{label}</label>{extra}</div></div>;
  const timeInput = <span className="inline-flex items-center gap-1"><input type="number" aria-label={setting.channel === 'whatsapp' ? 'Timmar innan fönstret stängs' : 'Minuter utan svar'} className="w-20 rounded border border-input px-2 py-0.5" min={setting.channel === 'whatsapp' ? 1 : limits.min} max={setting.channel === 'whatsapp' ? 3 : limits.max} step={setting.channel === 'whatsapp' ? 1 : 15} value={setting.channel === 'whatsapp' ? minutes / 60 : minutes} disabled={disabled}
    onChange={e => apply(setting.mode, setting.channel === 'whatsapp' ? clampLead(Number(e.target.value) * 60) : clampWait(Number(e.target.value)))} /><span className="small">{setting.channel === 'whatsapp' ? 'tim' : 'min'}</span></span>;
  return <fieldset className="mt8"><legend><h4>{t.heading}</h4></legend>
    {option('always', t.always)}
    {option('deadline', t.deadline, <>{setting.channel === 'email' && timeInput}<InfoTip text={t.info(minutes)} />{setting.channel === 'whatsapp' && setting.mode === 'deadline' && timeInput}</>)}
    {option('off', AUTO_REPLY_TEXTS.off)}
  </fieldset>;
}

export function ChannelAutoReplySettings({ settings, channels = ['whatsapp', 'email'], isOwner, busy = false, onChange }: { settings: ChannelAutoReplySetting[]; channels?: AutoReplyChannel[]; isOwner: boolean; busy?: boolean; onChange: (setting: ChannelAutoReplySetting) => void }) {
  return <TooltipProvider>
    {!isOwner && <p className="small muted">Bara ägaren kan ändra de här inställningarna.</p>}
    {channels.map(c => { const s = settingFor(settings, c); return <ChannelBlock key={c} setting={s} isOwner={isOwner} busy={busy} onChange={onChange} />; })}
  </TooltipProvider>;
}
