import { useEffect, useRef, useState, type ReactNode } from 'react';
// Label shown when a WhatsApp draft is outside the 24-hour window; tapping it explains why and links to AI settings.
import { Link } from '@tanstack/react-router';
import { Icon } from './icon';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';

export function WaWindowNote({ compact = false }: { compact?: boolean }) {
  return <Popover>
    <PopoverTrigger asChild><Button variant="prototype" type="button" className={compact ? 'wa-window-info' : 'wa-window-label'} aria-label="Information om WhatsApps 24-timmarsfönster"><Icon name="info" />{!compact && 'Utanför 24-timmarsfönstret'}</Button></PopoverTrigger>
    <PopoverContent className="wa-window-pop" align="start">
      <WaWindowText />
    </PopoverContent>
  </Popover>;
}

function WaWindowText() {
  return <>
      <p><b>WhatsApps 24-timmarsfönster</b></p>
      <p>estim kan bara skicka fria svar inom 24 timmar efter kundens senaste WhatsApp-meddelande.</p>
      <p>Autosvar kan hjälpa er att svara i tid och minska risken att missa fönstret. Slå på det under <Link to="/installningar" search={{ del: 'ai' }} className="wa-window-link">Inställningar</Link>.</p>
  </>;
}

/** A disabled send control (the button says "Skicka", except on Hem in the mobile view) can still explain the window and offer a clickable settings link. */
export function SendHelp({ children, whatsapp, reason }: { children: ReactNode; whatsapp: boolean; reason: string | undefined }) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepOpen = () => { if (timer.current) clearTimeout(timer.current); setOpen(true); };
  const openLater = () => { if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(true), 650); };
  const closeLater = () => { if (timer.current) clearTimeout(timer.current); if (open) timer.current = setTimeout(() => setOpen(false), 180); };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  if (!whatsapp) return <span className="send-wrap" title={reason}>{children}</span>;
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><span className="send-wrap" tabIndex={0} role="button" aria-label="Varför Skicka är avstängd" onMouseEnter={openLater} onMouseLeave={closeLater} onFocus={keepOpen}>{children}</span></PopoverTrigger>
    <PopoverContent className="wa-window-pop" side="top" align="end" sideOffset={8} onMouseEnter={keepOpen} onMouseLeave={closeLater} onOpenAutoFocus={e => e.preventDefault()}><WaWindowText /></PopoverContent>
  </Popover>;
}
