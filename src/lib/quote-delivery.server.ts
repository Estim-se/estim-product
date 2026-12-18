// Server-side quote snapshot creation, PDF upload and DB recording on human-approved sends (M2, QUOTE_DELIVERY).
// Fail-closed: if PDF creation, upload or DB recording fails, the caller must not deliver the reply.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { calc, type Quote } from './quote';
import {
  hasAttachedQuote,
  type QuoteProfileSettings,
  type QuoteSnapshotLine,
  type SentQuoteSnapshot,
} from './quote-delivery-flag';
import { generateQuotePdf } from './quote-pdf-server';
import { caseParentQuoteNr } from './thread-cases.server';
import { featurePartsForCompany } from './test-company.server';
import { chosenJobName } from './quote-job-name';
import { personJobName } from './quote-job-name.server';
import { threadChannel } from '../../supabase/functions/_shared/feature-flag';

export const QUOTE_PDF_BUCKET = 'quote-pdfs';
const DEFAULT_VALIDITY_DAYS = 30;
const missingTable = (code: unknown) => code === '42P01' || code === 'PGRST205';

type UntypedAdmin = {
  from: (table: string) => {
    select: (cols: string) => {
      eq: (col: string, val: unknown) => {
        maybeSingle: () => Promise<{ data: Record<string, unknown> | null; error: { code?: string; message?: string } | null }>;
      };
    };
  };
  rpc: (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
};

export interface PrepareSentQuoteResult {
  ok: true;
  skipped?: boolean;
  sentQuoteId?: string;
  pdfPath?: string;
  token?: string;
  prisform?: 'fast' | 'ungefar';
}

export interface PrepareSentQuoteFailure {
  ok: false;
  error: string;
}

function normaliseLines(raw: unknown): QuoteSnapshotLine[] {
  if (!Array.isArray(raw)) return [];
  const out: QuoteSnapshotLine[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const typ = r['typ'] === 'arbete' || r['typ'] === 'material' || r['typ'] === 'ovrigt' || r['typ'] === 'resa' ? r['typ'] : 'ovrigt';
    const q = typeof r['q'] === 'number' && Number.isFinite(r['q']) ? r['q'] : Number(r['q'] ?? 0);
    const p = typeof r['p'] === 'number' && Number.isFinite(r['p']) ? r['p'] : Number(r['p'] ?? 0);
    out.push({
      t: String(r['t'] ?? '').trim() || 'Rad',
      typ,
      q: Number.isFinite(q) ? q : 0,
      u: String(r['u'] ?? 'st').trim() || 'st',
      p: Number.isFinite(p) ? p : 0,
      rot: Boolean(r['rot']),
      ...(r['opt'] ? { opt: true } : {}),
    });
  }
  return out;
}

async function loadCompanyLogo(admin: SupabaseClient, companyId: string): Promise<{ bytes: Uint8Array; contentType: string | null } | null> {
  const branding = await admin.from('company_branding').select('logo_path').eq('company_id', companyId).maybeSingle();
  const path = branding.data?.logo_path;
  if (!path || !path.startsWith(`${companyId}/`)) return null;
  const downloaded = await admin.storage.from('company-logos').download(path);
  if (downloaded.error || !downloaded.data) return null;
  const buf = new Uint8Array(await downloaded.data.arrayBuffer());
  if (buf.byteLength === 0 || buf.byteLength > 2 * 1024 * 1024) return null;
  return { bytes: buf, contentType: downloaded.data.type || null };
}

/**
 * Generates an immutable quote PDF snapshot, uploads it to quote-pdfs and records it via estim_record_sent_quote.
 * Only called for human-approved sends (sendMessage after estim_prepare_send) when QUOTE_DELIVERY=true.
 */
export async function prepareSentQuoteDelivery(
  admin: SupabaseClient,
  input: { companyId: string; threadId: string; messageId: string; attachments: unknown; channel: string },
  env: Record<string, string | undefined> = process.env,
): Promise<PrepareSentQuoteResult | PrepareSentQuoteFailure> {
  if (!hasAttachedQuote(input.attachments) || (input.channel !== 'email' && input.channel !== 'wa')) {
    return { ok: true, skipped: true };
  }
  const fail = (error = 'Offert-PDF:en kunde inte skapas. Svaret skickades inte.'): PrepareSentQuoteFailure => ({ ok: false, error });

  const untyped = admin as unknown as UntypedAdmin;
  const [threadRes, quoteRes, companyRes, profileRes, emailConnRes, parentQuoteNr] = await Promise.all([
    admin.from('threads').select('id,job,place,customer_id').eq('id', input.threadId).eq('company_id', input.companyId).maybeSingle(),
    admin.from('quotes').select('id,nr,version,owners,add_on,prisform,lines').eq('thread_id', input.threadId).eq('company_id', input.companyId).order('version', { ascending: false }).limit(1).maybeSingle(),
    admin.from('companies').select('id,name,reply_to_email').eq('id', input.companyId).maybeSingle(),
    untyped.from('company_quote_settings').select('org_nr,phone,address,validity_days,terms_text').eq('company_id', input.companyId).maybeSingle(),
    admin.from('email_connections').select('email,status').eq('company_id', input.companyId).maybeSingle(),
    caseParentQuoteNr(admin, input.companyId, input.threadId, input.channel, env),
  ]);

  if (threadRes.error || !threadRes.data || quoteRes.error || !quoteRes.data || companyRes.error || !companyRes.data) {
    return fail('Offertunderlaget kunde inte läsas. Svaret skickades inte.');
  }
  // QUOTE_JOB_NAME (off by default): "Uppdrag" is the job this quote is about, not the conversation's first subject.
  // Off, or a failed read: today's threads.job and no extra read.
  let job: string = threadRes.data.job;
  const part = threadChannel(input.channel);
  if (part && (await featurePartsForCompany(admin, input.companyId, 'QUOTE_JOB_NAME', env).catch(() => [] as string[])).includes(part)) {
    const title = await (admin as unknown as SupabaseClient).from('threads').select('job_title:interpretation->>job_title').eq('id', input.threadId).eq('company_id', input.companyId).maybeSingle();
    // A name a person gave in the quote drawer wins (docs/channels/quote-job-name.sql; none without the table).
    job = chosenJobName(await personJobName(admin, input.companyId, input.threadId), title.error ? null : (title.data as { job_title?: unknown } | null)?.job_title, job);
  }
  if (profileRes.error && !missingTable(profileRes.error.code)) {
    return fail('Företagets offertprofil kunde inte läsas. Svaret skickades inte.');
  }

  const customerRes = await admin
    .from('customers')
    .select('name,email,phone,address,place')
    .eq('id', threadRes.data.customer_id)
    .eq('company_id', input.companyId)
    .maybeSingle();
  if (customerRes.error || !customerRes.data) {
    return fail('Kunduppgifterna kunde inte läsas. Svaret skickades inte.');
  }

  const profileData = profileRes.data as Partial<QuoteProfileSettings> | null;
  const validityDays =
    typeof profileData?.validity_days === 'number' && profileData.validity_days >= 1 && profileData.validity_days <= 365
      ? Math.round(profileData.validity_days)
      : DEFAULT_VALIDITY_DAYS;

  const lines = normaliseLines(quoteRes.data.lines);
  const prisform: 'fast' | 'ungefar' = quoteRes.data.prisform === 'fast' ? 'fast' : 'ungefar';
  const owners = quoteRes.data.owners === 2 ? 2 : 1;
  const addOn = Boolean(quoteRes.data.add_on);
  const calcInput: Quote = { nr: quoteRes.data.nr, owners, addOn, prisform, lines };
  const c = calc(calcInput);

  const issued = new Date();
  const expires = new Date(issued.getTime() + validityDays * 86_400_000);
  const mailboxEmail = emailConnRes.data?.status === 'active' ? emailConnRes.data.email : null;

  const snapshot: SentQuoteSnapshot = {
    version: 1,
    quote_nr: quoteRes.data.nr,
    quote_version: quoteRes.data.version,
    ...(parentQuoteNr ? { parent_quote_nr: parentQuoteNr } : {}),
    prisform,
    owners,
    add_on: addOn,
    issued_at: issued.toISOString(),
    expires_at: expires.toISOString(),
    job,
    company: {
      name: companyRes.data.name,
      email: companyRes.data.reply_to_email || mailboxEmail || null,
      org_nr: typeof profileData?.org_nr === 'string' && profileData.org_nr.trim() ? profileData.org_nr.trim() : null,
      phone: typeof profileData?.phone === 'string' && profileData.phone.trim() ? profileData.phone.trim() : null,
      address: typeof profileData?.address === 'string' && profileData.address.trim() ? profileData.address.trim() : null,
      terms_text: typeof profileData?.terms_text === 'string' && profileData.terms_text.trim() ? profileData.terms_text.trim() : null,
    },
    customer: {
      name: customerRes.data.name,
      email: customerRes.data.email || null,
      phone: customerRes.data.phone || null,
      address: customerRes.data.address || null,
      place: customerRes.data.place || threadRes.data.place || null,
    },
    lines,
    totals: {
      exkl: c.exkl,
      moms: c.moms,
      inkl: c.inkl,
      arb: c.arb,
      mat: c.mat,
      av: c.av,
      betala: c.betala,
    },
  };

  let pdf: { bytes: Uint8Array; sha256: string };
  try {
    const logo = await loadCompanyLogo(admin, input.companyId).catch(() => null);
    pdf = await generateQuotePdf(snapshot, logo ? { logoBytes: logo.bytes, logoContentType: logo.contentType } : {});
  } catch {
    return fail();
  }

  const pdfPath = `${input.companyId}/${input.threadId}/${randomUUID()}.pdf`;
  const upload = await admin.storage
    .from(QUOTE_PDF_BUCKET)
    .upload(pdfPath, pdf.bytes, { contentType: 'application/pdf', upsert: false });
  if (upload.error) return fail('Offert-PDF:en kunde inte sparas. Svaret skickades inte.');

  const token = randomBytes(32).toString('hex');
  const tokenHash = createHash('sha256').update(token).digest('hex');

  const recorded = await untyped.rpc('estim_record_sent_quote', {
    p_company_id: input.companyId,
    p_thread_id: input.threadId,
    p_message_id: input.messageId,
    p_quote_id: quoteRes.data.id,
    p_quote_nr: quoteRes.data.nr,
    p_quote_version: quoteRes.data.version,
    p_prisform: prisform,
    p_snapshot: snapshot,
    p_pdf_path: pdfPath,
    p_pdf_sha256: pdf.sha256,
    p_token_hash: tokenHash,
    p_expires_at: expires.toISOString(),
  });
  if (recorded.error) {
    await admin.storage.from(QUOTE_PDF_BUCKET).remove([pdfPath]).catch(() => {});
    return fail('Offerten kunde inte registreras för utskick. Svaret skickades inte.');
  }
  const row = recorded.data as { id?: string } | null;
  return { ok: true, ...(row?.id ? { sentQuoteId: row.id } : {}), pdfPath, token, prisform };
}

/** Daily retention cleanup for orphan quote PDFs in quote-pdfs (service_role). */
export async function cleanQuotePdfs(admin: SupabaseClient): Promise<number> {
  const untyped = admin as unknown as UntypedAdmin;
  const res = await untyped.rpc('estim_quote_pdf_cleanup', { p_orphan_hours: 24, p_limit: 500 });
  if (res.error) {
    if (missingTable(res.error.code) || res.error.code === '42883') return 0;
    throw new Error('quote_pdf_cleanup_failed');
  }
  const paths = ((res.data ?? []) as { path?: unknown }[])
    .map((r) => (typeof r.path === 'string' ? r.path : ''))
    .filter(Boolean);
  if (paths.length === 0) return 0;
  const removed = await admin.storage.from(QUOTE_PDF_BUCKET).remove(paths);
  if (removed.error) throw new Error('quote_pdf_remove_failed');
  return paths.length;
}
