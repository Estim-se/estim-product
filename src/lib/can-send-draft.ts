// Pure send gate shared by the Composer and the Hem page, so both disable "Skicka" in exactly the same cases.
import type { Thread } from '@/data/inbox';
import type { Draft } from './estim-store';

export type SendGate = { ok: boolean; note: string };

/**
 * Whether a person may press send for this draft. In real mode it is blocked while busy, while an email sender
 * awaits approval, for SMS (not connected), when a review warning is unedited, for empty text, and for WhatsApp
 * outside the 24-hour window (delivery refuses it too; the button must not invite a failing send).
 */
export function canSendDraft(thread: Pick<Thread, 'pendingSender' | 'waWin'>, draft: Draft | undefined, real: boolean): SendGate {
  if (!draft) return { ok: false, note: '' };
  const note = real && draft.ch === 'wa' && !thread.waWin ? 'Utanför 24 h: estim kan inte skicka via WhatsApp förrän kunden skriver igen. Svara kunden direkt i WhatsApp Business-appen.' : '';
  if (!real) return { ok: true, note };
  const needsSenderApproval = Boolean(thread.pendingSender) && draft.ch === 'email';
  const blocked = Boolean(draft.busy) || needsSenderApproval || draft.ch === 'sms' || Boolean(note) || (Boolean(draft.review) && !draft.edited) || !draft.text.trim();
  return { ok: !blocked, note };
}
