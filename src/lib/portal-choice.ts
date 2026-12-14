// The customer's portal choice as a quote version (flag PORTAL_CHOICE_VERSION, parts per thread channel, off by
// default; SQL in docs/channels/portal-choice-version.sql). Pure and browser-safe: the rules for the box above the
// draft ("Kunden godkände #1002 v3 … medan du ändrade"), the checked quote save's answer and its refusal text.
// The server reads the rows (src/lib/portal-choice.server.ts); nothing here reads or writes.
import { threadChannel } from '../../supabase/functions/_shared/feature-flag';
import { parseRotPeople, parseRotRoom } from '../../supabase/functions/_shared/rot-room';
import { featurePartVisible } from './feature-flag';

export const PORTAL_CHOICE_FLAG = 'PORTAL_CHOICE_VERSION' as const;

/** The sent_quotes columns loadWorkspace reads while the flag is on somewhere in the company. */
export const PORTAL_CHOICE_COLUMNS = 'thread_id,quote_nr,quote_version,decision,decided_at,decided_choice,created_at' as const;

/** PostgREST "function not found" and Postgres "undefined function": the SQL is not applied, use today's function. */
const MISSING_FUNCTION = new Set(['PGRST202', '42883']);
export function missingFunction(error: { code?: string | null } | null | undefined): boolean {
  return Boolean(error && MISSING_FUNCTION.has(error.code ?? ''));
}

export type PortalChoiceRow = {
  thread_id: string;
  quote_nr: string;
  quote_version: number;
  decision: string;
  decided_at: string | null;
  decided_choice: unknown;
  created_at: string;
};

/** The customer's choice in the portal. Owners are 1 or 2 unless ROT_ROOM was on for the thread: then 1-20 people
 * and, when the customer gave one, each person's remaining room (rotRoom, one amount per person). */
export type CustomerChoice = { owners: number; addOn: boolean; rotRoom?: number[] };

/** Per conversation: the newest decision time of any sent version (the base a checked save sends), and the latest
 * sent version (latest created_at) with its decision. */
export type PortalDecisionSummary = {
  threadId: string;
  decidedAt: string | null;
  latest: { nr: string; version: number; decision: string; decidedAt: string | null; choice: CustomerChoice | null } | null;
};

/** decided_choice as stored by the portal ({ owners, addOn } and, with ROT_ROOM, rotRoom); anything else is no
 * choice. A room that does not fit the owners is left out. */
export function parseCustomerChoice(raw: unknown): CustomerChoice | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const owners = parseRotPeople(r['owners']);
  if (owners === null || typeof r['addOn'] !== 'boolean') return null;
  const room = parseRotRoom(r['rotRoom']);
  return room && room.length === owners ? { owners, addOn: r['addOn'], rotRoom: room } : { owners, addOn: r['addOn'] };
}

const sameRoom = (a: readonly number[], b: readonly number[] | null | undefined) =>
  Array.isArray(b) && a.length === b.length && a.every((n, i) => n === b[i]);

const time = (value: string | null | undefined): number => {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
};

/** One summary per conversation from every sent version of the company (any order; a tie keeps the first seen). */
export function portalDecisionSummaries(rows: ReadonlyArray<PortalChoiceRow>): PortalDecisionSummary[] {
  const decided = new Map<string, string>();
  const latest = new Map<string, PortalChoiceRow>();
  for (const row of rows) {
    if (row.decided_at && time(row.decided_at) > time(decided.get(row.thread_id))) decided.set(row.thread_id, row.decided_at);
    const prev = latest.get(row.thread_id);
    if (!prev || time(row.created_at) > time(prev.created_at)) latest.set(row.thread_id, row);
  }
  return [...latest.values()].map(row => ({
    threadId: row.thread_id,
    decidedAt: decided.get(row.thread_id) ?? null,
    latest: {
      nr: row.quote_nr,
      version: row.quote_version,
      decision: row.decision,
      decidedAt: row.decided_at,
      choice: parseCustomerChoice(row.decided_choice),
    },
  }));
}

/** The newest decision time the workspace knows for a conversation (server timestamps, never the browser clock). */
export function newestDecidedAt(summaries: ReadonlyArray<PortalDecisionSummary> | null | undefined, threadId: string): string | null {
  return summaries?.find(s => s.threadId === threadId)?.decidedAt ?? null;
}

type WithParts = {
  features?: { on: string[]; parts?: Record<string, string[]>; testCompany: boolean; testCompanies: boolean } | undefined;
  portalChoices?: ReadonlyArray<PortalDecisionSummary> | null;
} | null | undefined;

/**
 * Whether the flag covers a conversation in the browser: its channel is one of the flag's parts here and the server
 * could read the decisions (portalChoices is null after a failed read, so the save and the box stay as today).
 */
export function portalChoiceOn(data: WithParts, storedChannel: unknown): boolean {
  const part = threadChannel(storedChannel);
  return Boolean(part && featurePartVisible({ data: data ?? null }, PORTAL_CHOICE_FLAG, part) && Array.isArray(data?.portalChoices));
}

/** What the box above the draft shows. `key` names this one decision, so "Behåll mina ändringar" hides only it. */
export type PortalChoiceBoxInfo = {
  threadId: string;
  nr: string;
  sentVersion: number;
  latestVersion: number;
  decision: 'accepted' | 'proceeded';
  decidedAt: string;
  choice: CustomerChoice;
  key: string;
};

/**
 * The box shows when the latest sent version was accepted or proceeded with a choice, the latest saved version of the
 * same quote is newer than the sent one, and its owners or add-on differ from the customer's choice. When the choice
 * was written as a version (no conflict), that version matches the choice and the box stays hidden.
 */
export function portalChoiceBox(
  summary: PortalDecisionSummary | undefined,
  latestQuote: { nr: string; version: number; owners: number; add_on: boolean; rot_room?: number[] | null } | undefined,
): PortalChoiceBoxInfo | null {
  const sent = summary?.latest;
  if (!summary || !sent || !latestQuote || !sent.choice || !sent.decidedAt) return null;
  if (sent.decision !== 'accepted' && sent.decision !== 'proceeded') return null;
  if (latestQuote.nr !== sent.nr || latestQuote.version <= sent.version) return null;
  // ROT_ROOM: a choice with a room also differs when the saved version has another room.
  const roomSame = !sent.choice.rotRoom || sameRoom(sent.choice.rotRoom, latestQuote.rot_room);
  if (latestQuote.owners === sent.choice.owners && latestQuote.add_on === sent.choice.addOn && roomSame) return null;
  return {
    threadId: summary.threadId,
    nr: sent.nr,
    sentVersion: sent.version,
    latestVersion: latestQuote.version,
    decision: sent.decision,
    decidedAt: sent.decidedAt,
    choice: sent.choice,
    key: `${summary.threadId}:${sent.nr}:${sent.version}:${sent.decidedAt}`,
  };
}

const ownersText = (owners: number) => (owners === 1 ? '1 ROT-person' : `${owners} ROT-personer`);
const addOnText = (addOn: boolean) => (addOn ? 'tillvalet' : 'utan tillvalet');

/** "Kunden godkände #1002 v3 med 2 ROT-personer och tillvalet medan du ändrade." */
export function portalChoiceText(info: Pick<PortalChoiceBoxInfo, 'nr' | 'sentVersion' | 'decision' | 'choice'>): string {
  const verb = info.decision === 'accepted' ? 'godkände' : 'gick vidare med';
  const extra = info.choice.addOn ? `och ${addOnText(true)}` : addOnText(false);
  return `Kunden ${verb} #${info.nr} v${info.sentVersion} med ${ownersText(info.choice.owners)} ${extra} medan du ändrade.`;
}

/** The note that the newer version is not approved by the customer's decision. */
export function portalChoiceNote(info: Pick<PortalChoiceBoxInfo, 'sentVersion' | 'latestVersion' | 'decision'>): string {
  const approved = info.decision === 'accepted' ? 'godkänt' : 'gått vidare med';
  return `Kunden har ${approved} v${info.sentVersion}. Version ${info.latestVersion} med dina ändringar är inte godkänd förrän den har skickats och godkänts igen.`;
}

// ---- The checked save (estim_quote_save_checked) ----

/** Why a checked save saved nothing. Retryable: reload the workspace and save again. */
export type QuoteSaveRefusal = {
  reason: 'newer_version' | 'customer_decided';
  latestVersion?: number | null;
  decision?: string;
  quoteNr?: string;
  quoteVersion?: number;
  choice?: CustomerChoice | null;
};

/** The base a checked save sends: the version the drawer opened from and the newest decision it knew of. */
export type QuoteSaveBase = { version: number | null; decidedAt: string | null };

/** estim_quote_save_checked's answer; null when it is neither a save nor a known refusal. */
export function parseCheckedSave(raw: unknown): { ok: true } | { ok: false; refusal: QuoteSaveRefusal } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r['ok'] === true) return { ok: true };
  if (r['ok'] !== false) return null;
  if (r['reason'] === 'newer_version') {
    return { ok: false, refusal: { reason: 'newer_version', latestVersion: typeof r['latest_version'] === 'number' ? r['latest_version'] : null } };
  }
  if (r['reason'] === 'customer_decided') {
    return {
      ok: false,
      refusal: {
        reason: 'customer_decided',
        ...(typeof r['decision'] === 'string' ? { decision: r['decision'] } : {}),
        ...(typeof r['quote_nr'] === 'string' ? { quoteNr: r['quote_nr'] } : {}),
        ...(typeof r['quote_version'] === 'number' ? { quoteVersion: r['quote_version'] } : {}),
        choice: parseCustomerChoice(r['choice']),
      },
    };
  }
  return null;
}

/** A refusal as the server function returns it inside its result (`{ id, refused }`), or null. */
export function refusalOf(out: unknown): QuoteSaveRefusal | null {
  if (!out || typeof out !== 'object' || Array.isArray(out)) return null;
  const refused = (out as Record<string, unknown>)['refused'];
  if (!refused || typeof refused !== 'object') return null;
  const reason = (refused as Record<string, unknown>)['reason'];
  return reason === 'newer_version' || reason === 'customer_decided' ? (refused as QuoteSaveRefusal) : null;
}

/** What the drawer and the box say when a checked save was refused. Nothing was saved. */
export function refusalText(refusal: QuoteSaveRefusal): string {
  if (refusal.reason === 'newer_version') {
    const version = refusal.latestVersion ? ` (version ${refusal.latestVersion})` : '';
    return `Offerten har sparats i en nyare version${version} sedan du började ändra. Inget sparades.`;
  }
  const what = refusal.quoteNr ? ` #${refusal.quoteNr}${refusal.quoteVersion ? ` v${refusal.quoteVersion}` : ''}` : ' offerten';
  const verb = refusal.decision === 'declined' ? 'avböjt' : refusal.decision === 'proceeded' ? 'gått vidare med' : 'godkänt';
  const choice = refusal.choice && refusal.decision !== 'declined'
    ? ` med ${ownersText(refusal.choice.owners)} ${refusal.choice.addOn ? 'och tillvalet' : 'utan tillvalet'}`
    : '';
  return `Kunden har ${verb}${what}${choice} medan du ändrade. Inget sparades.`;
}

// ---- "Behåll mina ändringar": hides the box for one decision in this browser ----

const KEPT_PREFIX = 'estim:portal-choice-kept:';

export function keptPortalChoice(key: string, storage: Pick<Storage, 'getItem'> | null = safeStorage()): boolean {
  try {
    return storage?.getItem(KEPT_PREFIX + key) === '1';
  } catch {
    return false;
  }
}

export function keepPortalChoice(key: string, storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
  try {
    storage?.setItem(KEPT_PREFIX + key, '1');
  } catch {
    // Private mode or a full store: the box is hidden for this visit only.
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}
