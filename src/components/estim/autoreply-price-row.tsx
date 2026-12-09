// One switch per channel: may an automatic reply carry a light price (flag AUTOREPLY_LIGHT_PRICES)? Shown under the
// channel's auto-reply settings, in the settings form and in both onboarding wizards. Saving is the caller's job.
import { Button } from '@/components/ui/button';
import type { AutoReplyChannel } from '@/lib/channel-autoreply';
import { LIGHT_PRICE_TEXTS } from '@/lib/autoreply-price';
import { InfoNote } from './info-note';

export function LightPriceRow({ channel, checked, disabled, onToggle }: { channel: AutoReplyChannel; checked: boolean; disabled: boolean; onToggle: () => void }) {
  const t = LIGHT_PRICE_TEXTS;
  return <div className="kop">
    <div className="grow"><div className="flex items-center gap-2"><b>{t.toggle}</b><InfoNote align="start" label={`Mer om ${t.toggle.toLowerCase()}`}><p>{t.info}</p></InfoNote></div></div>
    <Button type="button" variant="prototype" role="switch" aria-label={t.label(channel)} aria-checked={checked} disabled={disabled}
      className={`toggle ${checked ? 'on' : ''}`} onClick={onToggle} />
  </div>;
}
