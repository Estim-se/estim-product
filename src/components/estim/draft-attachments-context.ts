// Shared by the composer's Bifoga menu and the attachment panel (draft-attachments.tsx); kept apart from the
// components so fast refresh keeps working.
import { createContext, useContext, type ReactNode } from 'react';

export interface DraftAttachMenu {
  /** True once the flag and SQL are on for this draft's channel. */
  active: boolean;
  /** No more attachments fit, a choice is pending, or the draft is busy. */
  full: boolean;
  /** The menu shows the library list instead of its first level. */
  libraryView: boolean;
  /** Menu items for the first level: Dokument (opens the library list in the same menu) and Filhanterare. */
  startItems: ReactNode;
  /** Menu items for the library list, with a way back. */
  libraryItems: ReactNode;
  /** Call from the menu's onOpenChange: a closed menu opens at its first level again. */
  onMenuOpenChange: (open: boolean) => void;
}

export interface DraftAttachmentsState extends DraftAttachMenu { panel: (look: 'composer' | 'hem', button?: ReactNode, readOnly?: boolean) => ReactNode }
export const DraftAttachmentsContext = createContext<DraftAttachmentsState | null>(null);

/** The composer's Bifoga menu items, or null while manual attachments are off. */
export function useDraftAttachMenu(): DraftAttachMenu | null {
  const state = useContext(DraftAttachmentsContext);
  return state?.active ? state : null;
}

