import type { ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Btn } from './controls';

/** Slides up from the bottom on mobile and in from the right on desktop. Radix traps focus and closes on Escape. */
export function Sheet({ open, onOpenChange, title, description, children }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: string; description?: string; children: ReactNode;
}) {
  // The portal renders outside the app shell, so the sheet carries the .ui-v2 scope itself.
  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal>
      <Dialog.Overlay className="ui-v2 v2-sheet-overlay" />
      <Dialog.Content className="ui-v2 v2-sheet" {...(description ? {} : { 'aria-describedby': undefined })}>
        <div className="v2-sheet-head">
          <Dialog.Title className="min-w-0 truncate">{title}</Dialog.Title>
          <Dialog.Close asChild><Btn variant="tonal" icon="x" aria-label="Stäng" /></Dialog.Close>
        </div>
        {description && <Dialog.Description className="v2-page-sub">{description}</Dialog.Description>}
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
