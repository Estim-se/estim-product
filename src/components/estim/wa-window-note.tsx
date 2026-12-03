// Label shown when a WhatsApp draft is outside the 24-hour window; tapping it explains why and links to AI settings.
import { Link } from '@tanstack/react-router';
import { Icon } from './icon';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

export function WaWindowNote() {
  return <Popover>
    <PopoverTrigger asChild><button type="button" className="wa-window-label"><Icon name="info" />Utanför 24-timmarsfönstret</button></PopoverTrigger>
    <PopoverContent className="wa-window-pop" align="start">
      <p>estim kan inte skicka via WhatsApp 24 timmar efter inkommet meddelande.</p>
      <p>Svara kunden direkt i WhatsApp Business-appen.</p>
      <p>Du kan ställa in automatiskt AI-svar i <Link to="/installningar" search={{ del: 'ai' }} className="wa-window-link">inställningar</Link>.</p>
    </PopoverContent>
  </Popover>;
}
