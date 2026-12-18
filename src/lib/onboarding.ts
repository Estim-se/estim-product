// Two-sided company onboarding (server flag ONBOARDING_V2, off unless set to 1): browser-safe step schemas and
// file rules shared by the admin and customer server functions and their UI.
import { z } from 'zod';
import { inviteeNameField } from './invitee-name';
import { quietHours } from '../../supabase/functions/_shared/channel-autoreply-timing';
import { WAIT_LIMITS, WHATSAPP_WAIT_LIMITS, type AutoReplyChannel, type ChannelAutoReplySetting } from './channel-autoreply';
import { companyLogoError } from './company-logo';
import { DOC_TYPES, documentFileError } from './documents';
import { fileProblem } from './price-import';
import { onboardingQuoteProfileSchema } from './onboarding-quote-profile';

export const STEP_KEYS = ['company', 'prices', 'moments', 'ai', 'tender', 'team'] as const;
export type StepKey = typeof STEP_KEYS[number];
export const MARKABLE_STEP_KEYS = ['team', 'company', 'prices', 'documents', 'channels', 'ai', 'tender'] as const;
export type MarkableStepKey = typeof MARKABLE_STEP_KEYS[number];
export type OnboardingStatus = 'draft' | 'ready_for_customer' | 'in_progress' | 'approved' | 'applied';
export type FileKind = 'logo' | 'document' | 'price_file';

const amount = (max: number) => z.number().finite().min(0).max(max);
const email = z.string().trim().toLowerCase().email().max(254);

const autoReplyChannelSchema = (maxWait: number) => z.object({
  mode: z.enum(['off', 'always', 'deadline']),
  wait_minutes: z.number().int().min(15).max(maxWait).nullable().optional(),
  quiet_from: z.number().int().min(0).max(1439).nullable().optional(),
  quiet_to: z.number().int().min(0).max(1439).nullable().optional(),
}).strict().refine(v => {
  const hasFrom = v.quiet_from != null, hasTo = v.quiet_to != null;
  if (!hasFrom && !hasTo) return true;
  if (hasFrom !== hasTo) return false;
  return quietHours(v.quiet_from, v.quiet_to) !== null;
}, 'Ogiltiga tysta tider.');

export type OnboardingAutoReplyDraft = z.infer<ReturnType<typeof autoReplyChannelSchema>>;

export function autoReplyFromDraft(channel: AutoReplyChannel, raw: unknown): ChannelAutoReplySetting {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  const mode = r?.['mode'] === 'always' || r?.['mode'] === 'deadline' ? r['mode'] : 'off';
  const waitMinutes = typeof r?.['wait_minutes'] === 'number' && Number.isFinite(r['wait_minutes']) ? r['wait_minutes'] : 120;
  const quiet = quietHours(
    typeof r?.['quiet_from'] === 'number' ? r['quiet_from'] : null,
    typeof r?.['quiet_to'] === 'number' ? r['quiet_to'] : null,
  );
  return { channel, mode, leadMinutes: null, waitMinutes, quietFrom: quiet?.from ?? null, quietTo: quiet?.to ?? null };
}

export function autoReplyToDraft(setting: ChannelAutoReplySetting): OnboardingAutoReplyDraft {
  const quiet = quietHours(setting.quietFrom, setting.quietTo);
  return {
    mode: setting.mode,
    wait_minutes: setting.mode === 'deadline' ? (setting.waitMinutes ?? 120) : null,
    quiet_from: quiet?.from ?? null,
    quiet_to: quiet?.to ?? null,
  };
}

export const STEP_SCHEMAS = {
  company: z.object({ signature: z.string().max(2000), reply_to_email: z.union([email, z.literal('')]), quote_profile: onboardingQuoteProfileSchema.optional() }).strict(),
  prices: z.object({ hourly_rate_ex_vat: amount(100000), travel_fee: amount(100000) }).strict(),
  moments: z.array(z.object({
    name: z.string().trim().min(1).max(120),
    unit: z.string().trim().min(1).max(20),
    hours_per_unit: amount(1000),
    material_per_unit_ex_vat: amount(1000000),
    role: z.string().trim().min(1).max(40).optional(),
    rot_eligible: z.boolean().optional(),
  }).strict()).max(200),
  ai: z.object({
    send_documents: z.boolean(),
    whatsapp: autoReplyChannelSchema(WHATSAPP_WAIT_LIMITS.max).optional(),
    email: autoReplyChannelSchema(WAIT_LIMITS.max).optional(),
    // Light prices per channel (flag AUTOREPLY_LIGHT_PRICES); optional, so drafts saved before it still parse.
    light_prices: z.object({ whatsapp: z.boolean().optional(), email: z.boolean().optional() }).strict().optional(),
    // The two choices under it (docs/channels/autoreply-price-kinds.sql); optional, so older drafts still parse.
    price_kinds: z.object({
      whatsapp: z.object({ list_prices: z.boolean(), estimates: z.boolean() }).strict().optional(),
      email: z.object({ list_prices: z.boolean(), estimates: z.boolean() }).strict().optional(),
    }).strict().optional(),
  }).strict(),
  tender: z.object({
    hourly_rate: amount(100000), material_markup: amount(1000), list_discount: amount(100),
    establishment: amount(10000000), contingency: amount(1000),
  }).strict(),
  // name: typed for the invitation (flag INVITEE_NAMES); optional, so drafts saved before it still parse.
  team: z.array(z.object({ email, role: z.enum(['ägare', 'användare']), name: inviteeNameField.optional() }).strict()).max(50),
} satisfies Record<StepKey, z.ZodTypeAny>;

export type StepValues<K extends StepKey> = z.infer<typeof STEP_SCHEMAS[K]>;

/** Validates one step's values; throws a Swedish error for an unknown step or invalid values. */
export function parseStep(step: unknown, values: unknown): { step: StepKey; values: unknown } {
  if (typeof step !== 'string' || !(STEP_KEYS as readonly string[]).includes(step)) throw new Error('Okänt steg.');
  const parsed = STEP_SCHEMAS[step as StepKey].safeParse(values);
  if (!parsed.success) throw new Error('Kontrollera uppgifterna i steget.');
  return { step: step as StepKey, values: parsed.data };
}

/** Admins may prepare until the values have been applied. */
export const adminCanEdit = (status: OnboardingStatus) => status !== 'applied';
/** The customer approves only after the admin has handed the setup over. */
export const customerCanApprove = (status: OnboardingStatus) => status === 'ready_for_customer' || status === 'in_progress';

const BUCKETS: Record<FileKind, string> = { logo: 'company-logos', document: 'company-documents', price_file: 'price-files' };
export const onboardingBucket = (kind: FileKind) => BUCKETS[kind];

/** Same type and size limits as the existing logo, document and price-file uploads. */
export function onboardingFileError(kind: FileKind, file: { type: string; size: number }, docType?: string | null): string | null {
  if (file.size <= 0) return 'Filen är tom.';
  if (file.size > ONBOARDING_MAX_BYTES) return 'Filen är större än 10 MB.';
  if (kind === 'logo') return companyLogoError(file);
  if (kind === 'price_file') return fileProblem(file);
  if (!docType || !DOC_TYPES.some(d => d.id === docType)) return 'Välj dokumenttyp.';
  return documentFileError(file);
}

/** Server-chosen name part: no path separators or unusual characters, at most 80 characters. */
export function sanitiseFileName(name: string) {
  return name.normalize('NFKD').replace(/[^\w.-]+/g, '_').replace(/^\.+/, '').slice(-80) || 'fil';
}
/** <company_id>/onboarding/<upload id>-<sanitised file name>; the browser never sends a path. */
export function onboardingPath(companyId: string, uploadId: string, fileName: string) {
  return `${companyId}/onboarding/${uploadId}-${sanitiseFileName(fileName)}`;
}
export const UPLOAD_ID = /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
/** UUIDv7: its first 48 bits are the issue time, so the server can refuse uploads confirmed after the window. */
export function newUploadId(now = Date.now()) {
  const b = crypto.getRandomValues(new Uint8Array(16));
  const t = now.toString(16).padStart(12, '0');
  for (let i = 0; i < 6; i++) b[i] = parseInt(t.slice(i * 2, i * 2 + 2), 16);
  b[6] = (b[6]! & 0x0f) | 0x70; b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
export const uploadIssuedAt = (id: string) => parseInt(id.replaceAll('-', '').slice(0, 12), 16);
/** Signed upload links and confirmations are accepted for 10 minutes. */
export const UPLOAD_TTL_MS = 10 * 60 * 1000;
export const ONBOARDING_MAX_BYTES = 10 * 1024 * 1024;

/** Real file type from the first bytes (PDF, PNG, JPEG, WebP), or null. */
export function sniffType(bytes: Uint8Array): string | null {
  const at = (i: number, ...v: number[]) => v.every((x, j) => bytes[i + j] === x);
  if (at(0, 0x25, 0x50, 0x44, 0x46)) return 'application/pdf';
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return null;
}
const REAL_TYPES: Record<FileKind, string[]> = {
  logo: ['image/png', 'image/jpeg', 'image/webp'],
  document: ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'],
  price_file: ['application/pdf', 'image/png', 'image/jpeg'], // the price import's types
};
export const realTypeAllowed = (kind: FileKind, type: string | null) => type !== null && REAL_TYPES[kind].includes(type);

const momentKey = (name: string) => name.trim().toLowerCase();
/** Drops draft moments whose name (trimmed, case-insensitive) is already in the catalog or earlier in the draft. */
export function dedupeMoments<T extends { name: string }>(draft: T[], existing: string[]): T[] {
  const seen = new Set(existing.map(momentKey));
  return draft.filter(m => { const k = momentKey(m.name); if (seen.has(k)) return false; seen.add(k); return true; });
}
