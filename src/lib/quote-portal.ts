// Pure helpers for the public /offert/$token quote portal (M3, flag QUOTE_PORTAL, off by default).
// Privacy minimization: portal web views never receive customer email, phone, token_hash or internal drafts.
import { calc, type Quote } from './quote';
import { parseRotPeople, parseRotRoom } from '../../supabase/functions/_shared/rot-room';
import type { QuoteSnapshotLine, SentQuoteSnapshot } from './quote-delivery-flag';

export type PortalStatus = 'invalid' | 'open' | 'superseded' | 'expired' | 'accepted' | 'proceeded' | 'declined' | 'withdrawn';
export type PortalDecision = 'accepted' | 'proceeded' | 'declined';

export interface PortalChoice {
  addOn: boolean;
  /** 1 or 2; 1-20 while ROT_ROOM covers the thread. */
  owners: number;
  /** ROT_ROOM: each person's remaining room, one amount per owner. Absent means 50 000 kr each (today). */
  rotRoom?: number[];
}

export interface PortalHistoryItem {
  id: string;
  quote_nr: string;
  quote_version: number;
  prisform: 'fast' | 'ungefar';
  created_at: string;
  decision: 'pending' | PortalDecision;
  decided_at: string | null;
  totals: SentQuoteSnapshot['totals'];
  lines: QuoteSnapshotLine[];
}

export interface PortalQuoteView {
  status: Exclude<PortalStatus, 'invalid'>;
  id: string;
  quote_nr: string;
  quote_version: number;
  prisform: 'fast' | 'ungefar';
  owners: number;
  /** ROT_ROOM: the sent room per person; absent when the snapshot has none (50 000 kr each). */
  rot_room?: number[];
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
  /** Minimized customer display fields: name, address/place only (never email or phone on the public page). */
  customer: {
    name: string;
    address: string | null;
    place: string | null;
  };
  lines: QuoteSnapshotLine[];
  totals: SentQuoteSnapshot['totals'];
  decision: 'pending' | PortalDecision;
  decided_at: string | null;
  decided_name: string | null;
  decided_choice: PortalChoice | null;
  decided_reason: string | null;
  has_accepted_pdf: boolean;
  history: PortalHistoryItem[];
}

export const PORTAL_TOKEN_RE = /^[0-9a-f]{64}$/;

export function isQuotePortalFlagOn(value: string | undefined | null): boolean {
  const v = (value ?? '').trim().toLowerCase();
  return v === 'true' || v === '1';
}

export function quotePortalUrl(appUrl: string | undefined | null, token: string): string | null {
  if (!PORTAL_TOKEN_RE.test(token)) return null;
  const origin = (appUrl ?? '').trim().replace(/\/+$/, '');
  if (!/^https:\/\/[^\s/]+$/i.test(origin)) return null;
  return `${origin}/offert/${token}`;
}

export function computePortalTotals(
  lines: QuoteSnapshotLine[],
  prisform: 'fast' | 'ungefar',
  choice: PortalChoice,
) {
  const q: Quote = {
    nr: '',
    owners: choice.owners,
    ...(choice.rotRoom ? { rotRoom: choice.rotRoom } : {}),
    addOn: choice.addOn,
    prisform,
    lines,
  };
  return calc(q, choice.addOn);
}

export function hasRotEligibleWork(lines: QuoteSnapshotLine[]): boolean {
  return lines.some((l) => l.typ === 'arbete' && l.rot);
}

export function hasOptionalLines(lines: QuoteSnapshotLine[]): boolean {
  return lines.some((l) => Boolean(l.opt));
}

function parseChoice(raw: unknown): PortalChoice | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const owners = parseRotPeople(r['owners']);
  const addOn = typeof r['addOn'] === 'boolean' ? r['addOn'] : null;
  if (owners === null && addOn === null) return null;
  // ROT_ROOM: a room is kept only when it has one amount per owner.
  const room = parseRotRoom(r['rotRoom']);
  return { addOn: addOn ?? false, owners: owners ?? 1, ...(room && room.length === (owners ?? 1) ? { rotRoom: room } : {}) };
}

/** ROT_ROOM: the snapshot's room when it fits its owners, spread into the view; nothing means 50 000 kr per person. */
function snapshotRoom(snap: Partial<SentQuoteSnapshot>): { rot_room?: number[] } {
  const room = parseRotRoom(snap.rot_room);
  return room && room.length === (parseRotPeople(snap.owners) ?? 1) ? { rot_room: room } : {};
}

/** Converts raw estim_quote_portal_lookup JSONB into a privacy-minimized browser-safe PortalQuoteView. */
export function sanitizePortalLookup(raw: unknown): { status: 'invalid' } | { status: 'ok'; view: PortalQuoteView } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { status: 'invalid' };
  const r = raw as Record<string, unknown>;
  const status = r['status'];
  if (
    status !== 'open' &&
    status !== 'superseded' &&
    status !== 'expired' &&
    status !== 'accepted' &&
    status !== 'proceeded' &&
    status !== 'declined' &&
    status !== 'withdrawn'
  ) {
    return { status: 'invalid' };
  }
  const snap = r['snapshot'] as Partial<SentQuoteSnapshot> | undefined;
  if (!snap || typeof snap !== 'object' || !snap.company || !snap.customer || !Array.isArray(snap.lines) || !snap.totals) {
    return { status: 'invalid' };
  }
  const prisform: 'fast' | 'ungefar' = r['prisform'] === 'fast' ? 'fast' : 'ungefar';
  const decisionRaw = r['decision'];
  const decision: 'pending' | PortalDecision =
    decisionRaw === 'accepted' || decisionRaw === 'proceeded' || decisionRaw === 'declined' ? decisionRaw : 'pending';

  const historyRaw = Array.isArray(r['history']) ? (r['history'] as Record<string, unknown>[]) : [];
  const history: PortalHistoryItem[] = [];
  for (const h of historyRaw) {
    const hSnap = h['snapshot'] as Partial<SentQuoteSnapshot> | undefined;
    if (!hSnap || !Array.isArray(hSnap.lines) || !hSnap.totals || typeof h['id'] !== 'string') continue;
    const hDec = h['decision'];
    history.push({
      id: h['id'],
      quote_nr: String(h['quote_nr'] ?? ''),
      quote_version: Number(h['quote_version'] ?? 1),
      prisform: h['prisform'] === 'fast' ? 'fast' : 'ungefar',
      created_at: String(h['created_at'] ?? ''),
      decision: hDec === 'accepted' || hDec === 'proceeded' || hDec === 'declined' ? hDec : 'pending',
      decided_at: typeof h['decided_at'] === 'string' ? h['decided_at'] : null,
      totals: hSnap.totals,
      lines: hSnap.lines,
    });
  }

  return {
    status: 'ok',
    view: {
      status,
      id: String(r['id'] ?? ''),
      quote_nr: String(r['quote_nr'] ?? snap.quote_nr ?? ''),
      quote_version: Number(r['quote_version'] ?? snap.quote_version ?? 1),
      prisform,
      owners: parseRotPeople(snap.owners) ?? 1,
      ...snapshotRoom(snap),
      add_on: Boolean(snap.add_on),
      issued_at: String(snap.issued_at ?? r['created_at'] ?? ''),
      expires_at: String(r['expires_at'] ?? snap.expires_at ?? ''),
      job: String(snap.job ?? ''),
      company: {
        name: String(snap.company.name ?? ''),
        email: snap.company.email ?? null,
        org_nr: snap.company.org_nr ?? null,
        phone: snap.company.phone ?? null,
        address: snap.company.address ?? null,
        terms_text: snap.company.terms_text ?? null,
      },
      customer: {
        name: String(snap.customer.name ?? ''),
        address: snap.customer.address ?? null,
        place: snap.customer.place ?? null,
      },
      lines: snap.lines,
      totals: snap.totals,
      decision,
      decided_at: typeof r['decided_at'] === 'string' ? r['decided_at'] : null,
      decided_name: typeof r['decided_name'] === 'string' ? r['decided_name'] : null,
      decided_choice: parseChoice(r['decided_choice']),
      decided_reason: typeof r['decided_reason'] === 'string' ? r['decided_reason'] : null,
      has_accepted_pdf: typeof r['accepted_pdf_path'] === 'string' && r['accepted_pdf_path'].length > 0,
      history,
    },
  };
}
