// Pure send gate shared by the Composer and the Hem page, so both disable "Skicka" in exactly the same cases.
import type { Thread } from '@/data/inbox';
import type { Draft } from './estim-store';

export type SendGate = { ok: boolean; note: string; reason?: string | undefined };

/** Short explanation shown when hovering a disabled send button. */
function blockReason(thread: Pick<Thread, 'pendingSender' | 'waWin'>, draft: Draft, reviewedMaySend: boolean): string {
  if (draft.sending) return 'Skickar…';
  if (draft.busy) return 'Vänta tills AI:n har skrivit klart.';
  if (draft.ch === 'wa' && !thread.waWin) return 'Avstängd: mer än 24 timmar sedan kunden skrev i WhatsApp. Svara i WhatsApp Business-appen eller vänta tills kunden skriver igen.';
  if (thread.pendingSender && draft.ch === 'email') return 'Avstängd: godkänn avsändaren till höger först.';
  if (draft.ch === 'sms') return 'Avstängd: SMS-utskick är inte kopplat. Välj WhatsApp eller e-post.';
  if (draft.review && !draft.edited && !reviewedMaySend) return 'Avstängd: ändra texten enligt varningen innan du skickar.';
  if (!draft.text.trim()) return 'Avstängd: skriv ett meddelande först.';
  return '';
}

/**
 * Whether a person may press send for this draft. In real mode it is blocked while busy, while an email sender
 * awaits approval, for SMS (not connected), when a review warning is unedited, for empty text, and for WhatsApp
 * outside the 24-hour window (delivery refuses it too; the button must not invite a failing send).
 *
 * `reviewedMaySend` (flag SEND_WITH_WARNINGS for the thread's channel, src/lib/send-with-warnings.ts): a draft that
 * waits for review no longer locks the button, because a person approves the reply by sending it. Every other case is
 * the same, and nothing here changes what the AI may send by itself.
 */
export function canSendDraft(thread: Pick<Thread, 'pendingSender' | 'waWin'>, draft: Draft | undefined, real: boolean, reviewedMaySend = false): SendGate {
  if (!draft) return { ok: false, note: '' };
  const note = real && draft.ch === 'wa' && !thread.waWin ? 'Utanför 24 h: estim kan inte skicka via WhatsApp förrän kunden skriver igen. Svara kunden direkt i WhatsApp Business-appen.' : '';
  if (!real) return { ok: true, note };
  const needsSenderApproval = Boolean(thread.pendingSender) && draft.ch === 'email';
  const waitsForReview = Boolean(draft.review) && !draft.edited && !reviewedMaySend;
  const blocked = Boolean(draft.busy) || needsSenderApproval || draft.ch === 'sms' || Boolean(note) || waitsForReview || !draft.text.trim();
  return { ok: !blocked, note, reason: blocked ? blockReason(thread, draft, reviewedMaySend) : undefined };
}
