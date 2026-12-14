// Server-side orchestration for /offert/$token (M3, flag QUOTE_PORTAL, off by default).
// Uses service-role RPCs (docs/quotes/quote-delivery.sql), generates the accepted receipt PDF, triggers
// confirmation mail from the company's connected mailbox, and notifies company members via Resend.
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { cardMailHtml, cardMailText } from './email-card';
import { isResendEnabled, sendResendSystemEmail, type SystemEmailInput } from './resend.server';
import { quotePdfFileName, type SentQuoteSnapshot } from './quote-delivery-flag';
import { QUOTE_PDF_BUCKET } from './quote-delivery.server';
import { generateQuotePdf } from './quote-pdf-server';
import {
  computePortalTotals,
  PORTAL_TOKEN_RE,
  sanitizePortalLookup,
  type PortalChoice,
  type PortalDecision,
  type PortalQuoteView,
} from './quote-portal';
import { portalAppUrl } from './quote-portal-flag.server';
import { decidePortalQuote } from './portal-choice.server';
import { needsRotRoom, rotRoomFits } from './rot-room';
import { rotRoomForThread } from './rot-room.server';
import { parseRotPeople, parseRotRoom, snapshotHasRotRoom } from '../../supabase/functions/_shared/rot-room';

type Env = Record<string, string | undefined>;

type DynamicAdmin = {
  from: (table: string) => {
    update: (vals: Record<string, unknown>) => {
      eq: (col: string, val: unknown) => {
        eq: (col: string, val: unknown) => Promise<{ error: { code?: string; message?: string } | null }>;
      };
    };
  };
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
};

export interface PortalDeps {
  fetcher?: typeof fetch;
  sendNotice?: (mail: SystemEmailInput, env: Env) => Promise<unknown>;
  now?: () => Date;
}

export function hashPortalToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function hashClientIp(ip: string | null | undefined): string | null {
  const clean = (ip ?? '').trim();
  if (!clean) return null;
  return createHash('sha256').update(clean).digest('hex');
}

async function loadCompanyLogo(admin: SupabaseClient, companyId: string) {
  const branding = await admin.from('company_branding').select('logo_path').eq('company_id', companyId).maybeSingle();
  const path = branding.data?.logo_path;
  if (!path || !path.startsWith(`${companyId}/`)) return null;
  const downloaded = await admin.storage.from('company-logos').download(path);
  if (downloaded.error || !downloaded.data) return null;
  const bytes = new Uint8Array(await downloaded.data.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > 2 * 1024 * 1024) return null;
  return { bytes, contentType: downloaded.data.type || null };
}

async function lookupWithThread(
  admin: SupabaseClient,
  token: string,
  opts: { markOpened?: boolean },
): Promise<{ status: 'invalid' } | { status: 'ok'; view: PortalQuoteView; companyId: string; threadId: string }> {
  if (!PORTAL_TOKEN_RE.test(token)) return { status: 'invalid' };
  const hash = hashPortalToken(token);
  const dyn = admin as unknown as DynamicAdmin;
  const res = await dyn.rpc('estim_quote_portal_lookup', { p_token_hash: hash });
  if (res.error) return { status: 'invalid' };
  const parsed = sanitizePortalLookup(res.data);
  if (parsed.status === 'invalid') return parsed;
  if (opts.markOpened && parsed.view.status === 'open') {
    try {
      await dyn.rpc('estim_quote_portal_mark_opened', { p_token_hash: hash });
    } catch {
      // Opening the quote must not depend on recording that it was opened.
    }
  }
  const raw = res.data as Record<string, unknown>;
  return {
    ...parsed,
    companyId: typeof raw['company_id'] === 'string' ? raw['company_id'] : '',
    threadId: typeof raw['thread_id'] === 'string' ? raw['thread_id'] : '',
  };
}

export async function lookupPortalQuote(
  admin: SupabaseClient,
  token: string,
  opts: { markOpened?: boolean } = {},
): Promise<{ status: 'invalid' } | { status: 'ok'; view: PortalQuoteView }> {
  const found = await lookupWithThread(admin, token, opts);
  return found.status === 'ok' ? { status: 'ok', view: found.view } : found;
}

/**
 * The portal page's read: the view, and whether ROT_ROOM covers the quote's thread (company and channel), so the page
 * offers 1-20 people with a room per person instead of today's 1 or 2 owners. The ids never reach the browser.
 */
export async function lookupPortalQuoteForPage(
  admin: SupabaseClient,
  token: string,
  env: Env = process.env,
): Promise<{ status: 'invalid' } | { status: 'ok'; view: PortalQuoteView; rotRoom: boolean }> {
  const found = await lookupWithThread(admin, token, { markOpened: true });
  if (found.status === 'invalid') return found;
  return { status: 'ok', view: found.view, rotRoom: await rotRoomForThread(admin, found.companyId, found.threadId, env) };
}

export async function downloadPortalQuotePdf(
  admin: SupabaseClient,
  token: string,
): Promise<{ ok: true; bytes: Uint8Array; filename: string } | { ok: false; status: number }> {
  if (!PORTAL_TOKEN_RE.test(token)) return { ok: false, status: 404 };
  const hash = hashPortalToken(token);
  const dyn = admin as unknown as DynamicAdmin;
  const res = await dyn.rpc('estim_quote_portal_lookup', { p_token_hash: hash });
  if (res.error || !res.data || typeof res.data !== 'object') return { ok: false, status: 404 };
  const r = res.data as Record<string, unknown>;
  if (r['status'] === 'invalid') return { ok: false, status: 404 };
  const acceptedPath = typeof r['accepted_pdf_path'] === 'string' && r['accepted_pdf_path'] ? r['accepted_pdf_path'] : null;
  const pdfPath = acceptedPath || (typeof r['pdf_path'] === 'string' ? r['pdf_path'] : '');
  const companyId = typeof r['company_id'] === 'string' ? r['company_id'] : '';
  if (!pdfPath || !companyId || !pdfPath.startsWith(`${companyId}/`) || pdfPath.includes('..')) {
    return { ok: false, status: 404 };
  }
  const downloaded = await admin.storage.from(QUOTE_PDF_BUCKET).download(pdfPath);
  if (downloaded.error || !downloaded.data) return { ok: false, status: 404 };
  const bytes = new Uint8Array(await downloaded.data.arrayBuffer());
  const quoteNr = typeof r['quote_nr'] === 'string' ? r['quote_nr'] : 'utkast';
  const prisform: 'fast' | 'ungefar' = r['prisform'] === 'fast' ? 'fast' : 'ungefar';
  const baseName = quotePdfFileName(quoteNr, prisform);
  const filename = acceptedPath ? baseName.replace(/\.pdf$/i, '-godkand.pdf') : baseName;
  return { ok: true, bytes, filename };
}

async function notifyCompanyDecision(
  admin: SupabaseClient,
  info: {
    companyId: string;
    threadId: string;
    sentQuoteId: string;
    decision: PortalDecision;
    quoteNr: string;
    prisform: 'fast' | 'ungefar';
    customerName: string;
    job: string;
    reason: string | null;
    totalText: string;
  },
  env: Env,
  sendNotice: (mail: SystemEmailInput, e: Env) => Promise<unknown>,
) {
  if (!isResendEnabled(env)) return;
  const [companyRes, membersRes] = await Promise.all([
    admin.from('companies').select('name').eq('id', info.companyId).maybeSingle(),
    admin.from('company_members').select('user_id').eq('company_id', info.companyId).limit(20),
  ]);
  const userIds = (membersRes.data ?? []).map((m) => m.user_id).filter(Boolean);
  if (userIds.length === 0) return;
  const emails: string[] = [];
  for (const uid of userIds) {
    try {
      const u = await admin.auth.admin.getUserById(uid);
      const email = u.data.user?.email?.trim().toLowerCase();
      if (email && !emails.includes(email)) emails.push(email);
    } catch {
      // Keep notifying other members.
    }
  }
  if (emails.length === 0) return;

  const appUrl = portalAppUrl(env);
  const url = `${appUrl}/inkorg?konversation=${encodeURIComponent(info.threadId)}`;
  const heading =
    info.decision === 'accepted'
      ? `Offert #${info.quoteNr} godkänd`
      : info.decision === 'proceeded'
        ? `Kunden vill gå vidare (#${info.quoteNr})`
        : `${info.prisform === 'fast' ? 'Offert' : 'Prisuppskattning'} #${info.quoteNr} avböjd`;
  const pill =
    info.decision === 'accepted'
      ? { text: 'Godkänd offert', tone: 'green' as const }
      : info.decision === 'proceeded'
        ? { text: 'Vill gå vidare', tone: 'amber' as const }
        : { text: 'Avböjd', tone: 'red' as const };
  const intro =
    info.decision === 'accepted'
      ? [`**${info.customerName}** har godkänt Offert #${info.quoteNr}. Ärendet har markerats som vunnet i inkorgen.`]
      : info.decision === 'proceeded'
        ? [`**${info.customerName}** vill gå vidare med prisuppskattning #${info.quoteNr} (ej slutgiltig). Öppna ärendet för att boka platsbesök eller skicka slutgiltig offert.`]
        : [`**${info.customerName}** har avböjt ${info.prisform === 'fast' ? 'Offert' : 'prisuppskattning'} #${info.quoteNr}.`];

  const rows: [string, string][] = [
    ['Kund', info.customerName],
    ['Uppdrag', info.job || '—'],
    ['Belopp', info.totalText],
  ];
  const sections = [
    { kind: 'rows' as const, rows },
    ...(info.reason ? [{ kind: 'quote' as const, label: 'Kommentar från kunden', text: info.reason }] : []),
  ];
  const card = {
    preheader: `${heading} — ${info.customerName}`,
    pill,
    heading,
    intro,
    sections,
    button: { label: 'Öppna i inkorgen', url },
    footer: [companyRes.data?.name ? `Notis till ${companyRes.data.name} från estim.` : 'Notis från estim.'],
    appUrl,
  };
  const html = cardMailHtml(card);
  const text = cardMailText(card);
  for (const to of emails) {
    await sendNotice(
      {
        to,
        subject: `${heading} · ${info.customerName}`,
        html,
        text,
        idempotencyKey: `quote-decision:${info.sentQuoteId}:${info.decision}:${to}`,
      },
      env,
    ).catch(() => {});
  }
}

async function sendCompanyConfirmationEmail(
  sentQuoteId: string,
  env: Env,
  fetcher: typeof fetch,
): Promise<boolean> {
  const base = (env['SUPABASE_URL'] ?? '').trim().replace(/\/+$/, '');
  const key = (env['INTERNAL_FUNCTION_KEY'] ?? '').trim();
  if (!base || !key) return false;
  try {
    const target = `${base}/functions/v1/email-send`;
    if (new URL(target).protocol !== 'https:') return false;
    const res = await fetcher(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-internal-key': key },
      body: JSON.stringify({ quote_confirmation_id: sentQuoteId }),
      signal: AbortSignal.timeout(25_000),
      redirect: 'manual',
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    return res.ok && json?.ok === true;
  } catch {
    return false;
  }
}

export async function submitPortalDecision(
  admin: SupabaseClient,
  input: {
    token: string;
    decision: PortalDecision;
    name?: string | null;
    choice?: PortalChoice | null;
    reason?: string | null;
    ip?: string | null;
  },
  env: Env = process.env,
  deps: PortalDeps = {},
): Promise<{ ok: true; decision: PortalDecision; view: PortalQuoteView } | { ok: false; reason: string }> {
  if (!PORTAL_TOKEN_RE.test(input.token)) return { ok: false, reason: 'invalid' };
  const hash = hashPortalToken(input.token);
  const dyn = admin as unknown as DynamicAdmin;
  const before = await dyn.rpc('estim_quote_portal_lookup', { p_token_hash: hash });
  if (before.error || !before.data || typeof before.data !== 'object') return { ok: false, reason: 'invalid' };
  const beforeRow = before.data as Record<string, unknown>;
  const rawSnapshot = beforeRow['snapshot'] as SentQuoteSnapshot | undefined;
  const thread = {
    companyId: typeof beforeRow['company_id'] === 'string' ? beforeRow['company_id'] : '',
    threadId: typeof beforeRow['thread_id'] === 'string' ? beforeRow['thread_id'] : '',
  };

  // ROT_ROOM (off by default): more than two owners or a room only while the flag covers the thread, and a room must
  // have one amount per person. Refused before anything is saved; today's choice (1 or 2 owners) reads nothing.
  const roomChoice = Boolean(input.choice && needsRotRoom(input.choice));
  if (input.choice && roomChoice) {
    if (input.choice.rotRoom !== undefined && !rotRoomFits(input.choice.owners, input.choice.rotRoom)) {
      return { ok: false, reason: 'invalid_choice' };
    }
    if (!(await rotRoomForThread(admin, thread.companyId, thread.threadId, env))) return { ok: false, reason: 'invalid_choice' };
  }

  // PORTAL_CHOICE_VERSION (off by default): with the flag on for the thread's company and channel the choice also
  // becomes a quote version (estim_quote_portal_decide_v2); off, or without that SQL, today's call. Same answer.
  const decided = await decidePortalQuote(
    dyn,
    thread,
    {
      p_token_hash: hash,
      p_decision: input.decision,
      p_name: input.name ?? null,
      p_choice: input.choice ?? null,
      p_reason: input.reason ?? null,
      p_ip_hash: hashClientIp(input.ip),
    },
    env,
  );
  if (decided.error || !decided.data || typeof decided.data !== 'object') {
    return { ok: false, reason: 'decision_failed' };
  }
  const d = decided.data as Record<string, unknown>;
  if (d['ok'] !== true) {
    return { ok: false, reason: String(d['reason'] ?? 'invalid') };
  }

  const sentQuoteId = String(d['id'] ?? '');
  const companyId = String(d['company_id'] ?? '');
  const threadId = String(d['thread_id'] ?? '');
  const quoteNr = String(d['quote_nr'] ?? '');
  const prisform: 'fast' | 'ungefar' = d['prisform'] === 'fast' ? 'fast' : 'ungefar';
  const decidedAt = (deps.now ?? (() => new Date()))().toISOString();
  // ROT_ROOM: a quote sent with the flag on (the snapshot has rot_room) or a choice with a room uses the same rule as
  // estim_quote_portal_decide_v2: the chosen room, else the sent room while the owners are unchanged, else 50 000 each.
  const roomQuote = roomChoice || Boolean(rawSnapshot && snapshotHasRotRoom(rawSnapshot));
  const finalChoice: PortalChoice = roomQuote ? roomFinalChoice(input.choice, rawSnapshot) : {
    addOn: input.choice?.addOn ?? Boolean(rawSnapshot?.add_on),
    owners: input.choice?.owners === 2 ? 2 : rawSnapshot?.owners === 2 ? 2 : 1,
  };

  let totalText = '—';
  if (rawSnapshot) {
    const calcResult = computePortalTotals(rawSnapshot.lines, prisform, finalChoice);
    totalText = `${Math.round(calcResult.betala).toLocaleString('sv-SE')} kr ${calcResult.av > 0 ? 'efter ROT' : 'inkl. moms'}`;

    // For accepted final quotes: build & store the accepted receipt PDF and send confirmation from company mailbox.
    if (input.decision === 'accepted' && sentQuoteId && companyId && threadId) {
      const updatedSnapshot: SentQuoteSnapshot = {
        ...rawSnapshot,
        add_on: finalChoice.addOn,
        owners: finalChoice.owners,
        ...(roomQuote ? { rot_room: finalChoice.rotRoom ?? null } : {}),
        totals: {
          exkl: calcResult.exkl,
          moms: calcResult.moms,
          inkl: calcResult.inkl,
          arb: calcResult.arb,
          mat: calcResult.mat,
          av: calcResult.av,
          betala: calcResult.betala,
        },
      };
      try {
        const logo = await loadCompanyLogo(admin, companyId).catch(() => null);
        const receipt = await generateQuotePdf(updatedSnapshot, {
          ...(logo ? { logoBytes: logo.bytes, logoContentType: logo.contentType } : {}),
          approval: { name: (input.name ?? rawSnapshot.customer.name).trim(), decidedAt },
        });
        const acceptedPath = `${companyId}/${threadId}/accepted-${sentQuoteId}.pdf`;
        const up = await admin.storage
          .from(QUOTE_PDF_BUCKET)
          .upload(acceptedPath, receipt.bytes, { contentType: 'application/pdf', upsert: true });
        if (!up.error) {
          await dyn
            .from('sent_quotes')
            .update({ accepted_pdf_path: acceptedPath, updated_at: decidedAt })
            .eq('id', sentQuoteId)
            .eq('company_id', companyId);
        }
      } catch {
        // Decision is already durably saved; fallback to original PDF if receipt generation fails.
      }
      await sendCompanyConfirmationEmail(sentQuoteId, env, deps.fetcher ?? fetch);
    }

    await notifyCompanyDecision(
      admin,
      {
        companyId,
        threadId,
        sentQuoteId,
        decision: input.decision,
        quoteNr,
        prisform,
        customerName: (input.name ?? rawSnapshot.customer.name).trim() || rawSnapshot.customer.name,
        job: rawSnapshot.job,
        reason: input.reason?.trim() || null,
        totalText,
      },
      env,
      deps.sendNotice ?? sendResendSystemEmail,
    );
  }

  const after = await lookupPortalQuote(admin, input.token, { markOpened: false });
  if (after.status === 'invalid') return { ok: false, reason: 'lookup_failed' };
  return { ok: true, decision: input.decision, view: after.view };
}

/** ROT_ROOM: the customer's final choice for the receipt and the notice, as estim_quote_portal_decide_v2 writes it. */
function roomFinalChoice(choice: PortalChoice | null | undefined, snapshot: SentQuoteSnapshot | undefined): PortalChoice {
  const sentOwners = parseRotPeople(snapshot?.owners) ?? 1;
  const owners = choice?.owners ?? sentOwners;
  const sentRoom = owners === sentOwners ? parseRotRoom(snapshot?.rot_room) : null;
  const room = choice?.rotRoom ?? (sentRoom && sentRoom.length === owners ? sentRoom : null);
  return { addOn: choice?.addOn ?? Boolean(snapshot?.add_on), owners, ...(room ? { rotRoom: room } : {}) };
}
