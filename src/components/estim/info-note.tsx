import type { ReactNode } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { Icon } from './icon';

/** Round info button; a click or tap opens the explanation in the same popover as the WhatsApp-window note on Hem. */
export function InfoNote({ label, align = 'end', children }: { label: string; align?: 'start' | 'center' | 'end'; children: ReactNode }) {
  return <Popover>
    <PopoverTrigger asChild><Button variant="prototype" type="button" className="info-note" aria-label={label}><Icon name="info" /></Button></PopoverTrigger>
    <PopoverContent className="wa-window-pop" align={align}>{children}</PopoverContent>
  </Popover>;
}
