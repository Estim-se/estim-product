// Label shown when a WhatsApp draft is outside the 24-hour window; tapping it explains why and links to AI settings.
import { Link } from '@tanstack/react-router';
import { Icon } from './icon';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';

export function WaWindowNote({ compact = false }: { compact?: boolean }) {
  return <Popover>
    <PopoverTrigger asChild><Button variant="prototype" type="button" className={compact ? 'wa-window-info' : 'wa-window-label'} aria-label="Information om WhatsApps 24-timmarsfönster"><Icon name="info" />{!compact && 'Utanför 24-timmarsfönstret'}</Button></PopoverTrigger>
    <PopoverContent className="wa-window-pop" align="start">
      <p><b>WhatsApps 24-timmarsfönster</b></p>
      <p>estim kan bara skicka fria svar inom 24 timmar efter kundens senaste WhatsApp-meddelande. Ett svar från er öppnar inte ett nytt fönster.</p>
      <p>Autosvar kan hjälpa er att svara i tid och minska risken att missa fönstret. Slå på det under <Link to="/installningar" search={{ del: 'ai' }} className="wa-window-link">Inställningar → AI → automatiska WhatsApp-svar</Link>.</p>
      <p>Inställningen skickar AI-svar automatiskt. Den öppnar inte ett fönster som redan gått ut.</p>
    </PopoverContent>
  </Popover>;
}
