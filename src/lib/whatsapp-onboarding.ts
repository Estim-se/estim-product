// WhatsApp onboarding (server flag WHATSAPP_ONBOARDING, off unless set to 1): browser-safe helpers for the Kanaler card.

export type WhatsAppRequestStatus = 'requested' | 'in_progress' | 'connected' | 'failed' | 'cancelled';
export type WhatsAppFailureReason = 'number_in_whatsapp_app' | 'code_not_received' | 'display_name_rejected' | 'other';

export type WhatsAppStatus =
  | { enabled: false }
  | {
      enabled: true;
      connected: boolean;
      request: null | {
        id: string;
        status: WhatsAppRequestStatus;
        phone: string;
        displayName: string;
        failureReason: WhatsAppFailureReason | null;
      };
    };

export type CardState = 'not_connected' | 'pending' | 'connected' | 'failed';

/** A WhatsApp channel row wins; otherwise the latest request decides. Cancelled counts as not connected. */
export function cardState(status: Extract<WhatsAppStatus, { enabled: true }>): CardState {
  if (status.connected) return 'connected';
  const s = status.request?.status;
  if (s === 'requested' || s === 'in_progress') return 'pending';
  if (s === 'failed') return 'failed';
  return 'not_connected';
}

/** "+46701234567" -> "+46 70*** ** 67"; other countries keep the code and the last two digits. */
export function maskPhone(e164: string): string {
  const p = e164.replace(/[^\d+]/g, '');
  if (p.startsWith('+46') && p.length >= 8) return `+46 ${p.slice(3, 5)}*** ** ${p.slice(-2)}`;
  return `${p.slice(0, 3)} *** ${p.slice(-2)}`;
}

/** Turns typed input such as "+46 070-123 45 67" into E.164, or null when it cannot be one. */
export function normalizePhone(input: string): string | null {
  let p = input.replace(/[\s\-().]/g, '');
  if (p.startsWith('00')) p = `+${p.slice(2)}`;
  if (p.startsWith('0')) p = `+46${p.slice(1)}`;
  p = p.replace(/^\+460/, '+46');
  return /^\+[1-9]\d{7,14}$/.test(p) ? p : null;
}

export const FAILURE_TEXT: Record<WhatsAppFailureReason, { title: string; text: string }> = {
  number_in_whatsapp_app: { title: 'Numret används redan i WhatsApp-appen.', text: 'Ta bort WhatsApp-kontot på telefonen först, eller anslut ett annat nummer. Hör av dig om du behöver hjälp.' },
  code_not_received: { title: 'Koden från Meta kom inte fram.', text: 'Kontrollera att numret kan ta emot SMS eller samtal och försök igen.' },
  display_name_rejected: { title: 'Meta godkände inte visningsnamnet.', text: 'Välj ett namn som tydligt hör ihop med ert företag och försök igen.' },
  other: { title: 'Anslutningen kunde inte slutföras.', text: 'Hör av dig så hjälper vi dig vidare.' },
};

/** Maps the database function's error codes to Swedish; anything else gets a generic text. */
export function requestErrorText(message: string | undefined): string {
  if (message?.includes('not_owner')) return 'Be företagets ägare ansluta WhatsApp.';
  if (message?.includes('invalid_phone')) return 'Ange numret med landsnummer, till exempel +46 70 123 45 67.';
  if (message?.includes('invalid_display_name')) return 'Visningsnamnet ska vara 1–60 tecken.';
  if (message?.includes('open_request_exists')) return 'Det finns redan en förfrågan.';
  if (message?.includes('not_open')) return 'Förfrågan kan inte längre avbrytas.';
  return 'Något gick fel. Försök igen.';
}
