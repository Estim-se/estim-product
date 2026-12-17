// One switch per channel: may an automatic reply carry a light price (flag AUTOREPLY_LIGHT_PRICES)? Shown under the
// channel's auto-reply settings, in the settings form and in both onboarding wizards. Saving is the caller's job.
// With docs/channels/autoreply-price-kinds.sql applied the caller passes `kind`: the switch is then the heading of
// two choices (prices from the price list, an estimate with its quote), shown indented while it is on.
import { Button } from '@/components/ui/button';
import type { AutoReplyChannel } from '@/lib/channel-autoreply';
import { LIGHT_PRICE_TEXTS, PRICE_KIND_TEXTS, type PriceKind } from '@/lib/autoreply-price';
import { useContext } from 'react';
import { InfoNote } from './info-note';
import { WorkspaceContext } from './workspace-context';
import { featurePartVisible } from '@/lib/feature-flag';

const KIND_KEYS: readonly (keyof PriceKind)[] = ['listPrices', 'estimates'];

export function LightPriceRow({ channel, checked, disabled, onToggle, kind, onKind }: {
  channel: AutoReplyChannel; checked: boolean; disabled: boolean; onToggle: () => void;
  kind?: PriceKind; onKind?: (key: keyof PriceKind) => void;
}) {
  const t = LIGHT_PRICE_TEXTS;
  // LOOK_FIXES part settings_indent: shown only under an auto-reply switch that is on, so it is indented like its siblings.
  const sub = featurePartVisible(useContext(WorkspaceContext), 'LOOK_FIXES', 'settings_indent');
  return <>
    <div className={sub ? 'kop kop-sub' : 'kop'}>
      <div className="grow"><div className="flex items-center gap-2"><b>{t.toggle}</b><InfoNote align="start" label={`Mer om ${t.toggle.toLowerCase()}`}><p>{kind ? PRICE_KIND_TEXTS.info : t.info}</p></InfoNote></div></div>
      <Button type="button" variant="prototype" role="switch" aria-label={t.label(channel)} aria-checked={checked} disabled={disabled}
        className={`toggle ${checked ? 'on' : ''}`} onClick={onToggle} />
    </div>
    {kind && onKind && checked && KIND_KEYS.map(key => {
      const k = PRICE_KIND_TEXTS[key];
      // Always one step in from the heading switch: these exist only while it is on.
      return <div key={key} className={sub ? 'kop kop-sub2' : 'kop kop-sub'}>
        <div className="grow"><div className="flex items-center gap-2"><b>{k.toggle}</b><InfoNote align="start" label={`Mer om ${k.toggle.toLowerCase()}`}><p>{k.info}</p></InfoNote></div></div>
        <Button type="button" variant="prototype" role="switch" aria-label={PRICE_KIND_TEXTS.label(key, channel)} aria-checked={kind[key]} disabled={disabled}
          className={`toggle ${kind[key] ? 'on' : ''}`} onClick={() => onKind(key)} />
      </div>;
    })}
  </>;
}
