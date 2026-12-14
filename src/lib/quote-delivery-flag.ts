// Pure helpers and shared snapshot shape for quote delivery (M2, flag QUOTE_DELIVERY, off by default).

export interface QuoteSnapshotLine {
  t: string;
  typ: 'arbete' | 'material' | 'ovrigt' | 'resa';
  q: number;
  u: string;
  p: number;
  rot: boolean;
  opt?: boolean;
}

export interface QuoteProfileSettings {
  org_nr: string | null;
  phone: string | null;
  address: string | null;
  validity_days: number;
  terms_text: string | null;
}

export interface SentQuoteSnapshot {
  version: 1;
  quote_nr: string;
  quote_version: number;
  prisform: 'fast' | 'ungefar';
  owners: number;
  /** ROT_ROOM: present only when the quote was sent while the flag covered the thread; each person's remaining room,
   * or null for 50 000 kr each. Without the key the PDF and mail show today's texts. */
  rot_room?: number[] | null;
  add_on: boolean;
  issued_at: string;
  expires_at: string;
  job: string;
  company: {
    name: string;
    email: string | null;
    org_nr: string | null;
    phone: string | null;
    address: string | null;
    terms_text: string | null;
  };
  customer: {
    name: string;
    email: string | null;
    phone: string | null;
    address: string | null;
    place: string | null;
  };
  lines: QuoteSnapshotLine[];
  totals: {
    exkl: number;
    moms: number;
    inkl: number;
    arb: number;
    mat: number;
    av: number;
    betala: number;
  };
}

export function isQuoteDeliveryFlagOn(value: string | undefined | null): boolean {
  const normalized = (value ?? '').trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}

/** True when a draft or message attachment list contains an attached quote label ("Offert #..."). */
export function hasAttachedQuote(attachments: unknown): boolean {
  return Array.isArray(attachments) && attachments.some((a) => typeof a === 'string' && a.startsWith('Offert'));
}

/** Safe Swedish filename for an outgoing quote PDF attachment. */
export function quotePdfFileName(quoteNr: string, prisform: 'fast' | 'ungefar'): string {
  const cleanNr = quoteNr.replace(/[^A-Za-z0-9_-]/g, '') || 'utkast';
  const prefix = prisform === 'fast' ? 'Offert' : 'Prisuppskattning';
  return `${prefix}-${cleanNr}.pdf`;
}

export function quoteTypeLabel(prisform: string | null | undefined): string {
  return prisform === 'fast' ? 'Slutgiltig offert' : 'Prisuppskattning';
}
