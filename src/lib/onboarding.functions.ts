// Onboarding server functions (flag ONBOARDING_V2, off by default). Admin functions check the platform role under
// the user's RLS before the service-role client is loaded; customer functions are for the company owner only.
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import type { Json } from '@/integrations/supabase/types';
import { assertBoundedInput } from './input-limits';
import { MARKABLE_STEP_KEYS } from './onboarding';
import { inviteeNameField } from './invitee-name';

const uuid = z.string().uuid();
const email = z.string().trim().toLowerCase().email().max(254);
const role = z.enum(['ägare', 'användare']);
const kind = z.enum(['logo', 'document', 'price_file']);
const upload = z.object({ companyId: uuid, kind, fileName: z.string().trim().min(1).max(200), type: z.string().max(100), size: z.number().int().min(0), docType: z.enum(['forsakring', 'fskatt', 'certifikat', 'ovrigt']).nullable().optional() });
const parse = <T extends z.ZodTypeAny>(schema: T) => (v: unknown): z.infer<T> => { assertBoundedInput(v); return schema.parse(v); };

/** Only the boolean reaches the browser. */
export const getOnboardingFlag = createServerFn({ method: 'POST' }).handler(async () => {
  const { onboardingEnabled } = await import('./onboarding.server');
  const { quoteDeliveryEnabled } = await import('./quote-delivery-flag.server');
  return { enabled: onboardingEnabled(), quoteProfileEnabled: onboardingEnabled() && quoteDeliveryEnabled() };
});

/** Invitations an admin sends for an onboarding read as coming from the company's owner (role rows, never input). */
const ownerNamed = (s: typeof import('./onboarding.server'), admin: never) => (cid: string) => s.onboardingInviterName(admin, cid);

async function adminContext(context: { supabase: never; userId: string }) {
  const s = await import('./onboarding.server');
  s.requireOnboarding();
  await s.requirePlatformAdmin(context.supabase, context.userId);
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  return { s, admin: supabaseAdmin as never };
}

/** The existing invitation sender, bound to this admin and request origin (same checks as manageAccess). */
async function inviter(admin: never, actorId: string, membershipCompanyId: string | null = null, inviterName?: (cid: string) => Promise<string | null>) {
  const { getRequestHeader, getRequest } = await import('@tanstack/react-start/server');
  const origin = getRequestHeader('origin');
  if (!origin || origin !== new URL(getRequest().url).origin) throw new Error('Ogiltig avsändare.');
  const configured = (process.env['APP_URL'] ?? '').trim();
  const redirectOrigin = /^https:\/\/[^\s/]+$/i.test(configured.replace(/\/+$/, '')) ? new URL(configured).origin : origin;
  const { companyInviter } = await import('./company-setup.server');
  const db = admin as Parameters<typeof companyInviter>[0];
  const audit = async (cid: string, event: string, after: Json) => {
    const saved = await db.from('audit_log').insert({ company_id: cid, user_id: actorId, event, after });
    if (saved.error) throw new Error('Kunde inte spara händelsen.');
  };
  return { db, audit, invite: companyInviter(db, { actorId, membershipCompanyId, redirectOrigin, audit, inviterName }) };
}

export const adminStartOnboarding = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({ companyName: z.string().trim().min(1).max(120), owner: z.object({ email, name: inviteeNameField.optional() }), members: z.array(z.object({ email, role, name: inviteeNameField.optional() })).max(50) })))
  .handler(async ({ context, data }) => {
    const { s, admin } = await adminContext(context as never);
    const { db, audit } = await inviter(admin, context.userId);
    const { createCompanyRecord } = await import('./company-setup.server');
    return s.startOnboarding(admin, context.userId, data, (name, owner) => createCompanyRecord(db, context.userId, name, owner, audit, { seedMoments: false }));
  });

export const adminSaveOnboardingStep = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({ companyId: uuid, step: z.string().max(20), values: z.unknown() })))
  .handler(async ({ context, data }) => {
    const { s, admin } = await adminContext(context as never);
    await s.adminSaveStep(admin, context.userId, data.companyId, data.step, data.values);
    return { ok: true };
  });

export const adminMarkOnboardingStep = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({ companyId: uuid, step: z.enum(MARKABLE_STEP_KEYS), status: z.enum(['prepared', 'skipped']) })))
  .handler(async ({ context, data }) => {
    const { s, admin } = await adminContext(context as never);
    await s.adminMarkStep(admin, context.userId, data.companyId, data.step, data.status);
    return { ok: true };
  });

export const adminSaveOnboardingAdmin = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({
    companyId: uuid,
    values: z.object({
      internal_notes: z.string().max(5000).optional(), contact_name: z.string().trim().max(120).nullable().optional(),
      contact_phone: z.string().trim().max(40).nullable().optional(), preferred_method: z.enum(['self', 'phone', 'admin_does_all']).nullable().optional(),
      follow_up_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    }).strict(),
  })))
  .handler(async ({ context, data }) => {
    const { s, admin } = await adminContext(context as never);
    await s.adminSaveAdmin(admin, context.userId, data.companyId, data.values);
    return { ok: true };
  });

/** Upload, step 1: a signed URL so the file goes straight to private storage (server requests are size-bounded). */
export const adminPrepareOnboardingUpload = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(upload))
  .handler(async ({ context, data }) => {
    const { s, admin } = await adminContext(context as never);
    return s.adminPrepareUpload(admin, data.companyId, data);
  });

/** Upload, step 2: checks the stored object and records it as staged. */
export const adminUploadOnboardingFile = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({ companyId: uuid, kind, uploadId: z.string().max(36), fileName: z.string().trim().min(1).max(200), docType: upload.shape.docType }).strict()))
  .handler(async ({ context, data }) => {
    const { s, admin } = await adminContext(context as never);
    await s.adminConfirmUpload(admin, context.userId, data.companyId, data);
    return { ok: true };
  });

/** Removes a staged onboarding file before applying. */
export const adminRemoveOnboardingFile = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({ companyId: uuid, fileId: uuid }).strict()))
  .handler(async ({ context, data }) => {
    const { s, admin } = await adminContext(context as never);
    await s.adminRemoveUpload(admin, context.userId, data.companyId, data.fileId);
    return { ok: true };
  });

export const adminRequestOnboardingWhatsApp = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({ companyId: uuid, phone: z.string().trim().regex(/^\+[1-9]\d{7,14}$/), displayName: z.string().trim().min(1).max(60) })))
  .handler(async ({ context, data }) => {
    const { s, admin } = await adminContext(context as never);
    await s.adminRequestWhatsApp(admin, context.userId, data.companyId, data.phone, data.displayName);
    return { ok: true };
  });

/** Wizard open/close: removes uploads that were never registered. */
export const adminCleanupOnboardingUploads = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({ companyId: uuid })))
  .handler(async ({ context, data }) => {
    const { s, admin } = await adminContext(context as never);
    await s.cleanupUnregistered(admin, data.companyId);
    return { ok: true };
  });

export const adminGetOnboarding = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({ companyId: uuid })))
  .handler(async ({ context, data }) => {
    const { s, admin } = await adminContext(context as never);
    return s.adminGetOnboarding(admin, data.companyId);
  });

export const adminListOnboardings = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { s, admin } = await adminContext(context as never);
    return s.adminListOnboardings(admin);
  });

export const adminSendToCustomer = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({ companyId: uuid })))
  .handler(async ({ context, data }) => {
    const { s, admin } = await adminContext(context as never);
    const { invite } = await inviter(admin, context.userId, null, ownerNamed(s, admin));
    const result = await s.adminSendToCustomer(admin, context.userId, data.companyId, invite);
    return { ok: true, sent: result.sent };
  });

export const adminApplyApprovedOnPhone = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({ companyId: uuid, note: z.string().trim().min(1).max(1000) })))
  .handler(async ({ context, data }) => {
    const { s, admin } = await adminContext(context as never);
    const { invite } = await inviter(admin, context.userId, null, ownerNamed(s, admin));
    const result = await s.adminApplyOnPhone(admin, context.userId, data.companyId, data.note, invite);
    return { ok: true, sent: result.sent };
  });

export const adminResendOnboardingInvitations = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({ companyId: uuid })))
  .handler(async ({ context, data }) => {
    const { s, admin } = await adminContext(context as never);
    const { invite } = await inviter(admin, context.userId, null, ownerNamed(s, admin));
    await s.adminResendInvitations(admin, data.companyId, invite);
    return { ok: true };
  });

async function ownerContext(context: { supabase: never; userId: string }) {
  const s = await import('./onboarding.server');
  s.requireOnboarding();
  const companyId = await s.requireOwner(context.supabase, context.userId);
  return { s, companyId };
}

export const getOnboarding = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { s, companyId } = await ownerContext(context as never);
    return s.getOnboarding(context.supabase as never, companyId);
  });

export const saveOnboardingStep = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({ step: z.string().max(20), values: z.unknown() })))
  .handler(async ({ context, data }) => {
    const { s, companyId } = await ownerContext(context as never);
    await s.saveOnboardingStep(context.supabase as never, companyId, data.step, data.values);
    return { ok: true };
  });

export const dismissOnboarding = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { s } = await ownerContext(context as never);
    await s.dismissOnboarding(context.supabase as never);
    return { ok: true };
  });

export const resumeOnboarding = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { s, companyId } = await ownerContext(context as never);
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    await s.resumeOnboarding(supabaseAdmin as never, companyId);
    return { ok: true };
  });

export const approveOnboarding = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { s, companyId } = await ownerContext(context as never);
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    // The owner invites only into the own company (taken from the role row, never from input), with the roles the
    // team step allows, through the same inviter as manageAccess and phone approval.
    const { invite } = await inviter(supabaseAdmin as never, context.userId, companyId);
    return s.approveOnboarding(supabaseAdmin as never, context.userId, companyId, invite);
  });

const ownerUpload = z.object({ kind, fileName: z.string().trim().min(1).max(200), type: z.string().max(100), size: z.number().int().min(0), docType: upload.shape.docType }).strict();

/** 'Försök igen' on the owner's final screen: resends only the invitations not yet recorded as sent. */
export const resendOnboardingInvitations = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { s, companyId } = await ownerContext(context as never);
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    const { invite } = await inviter(supabaseAdmin as never, context.userId, companyId);
    return s.ownerResendInvitations(supabaseAdmin as never, companyId, invite);
  });

export const prepareOnboardingUpload = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(ownerUpload))
  .handler(async ({ context, data }) => {
    const { s, companyId } = await ownerContext(context as never);
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    return s.ownerPrepareUpload(supabaseAdmin as never, companyId, data);
  });

export const uploadOnboardingFile = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({ kind, uploadId: z.string().max(36), fileName: z.string().trim().min(1).max(200), docType: upload.shape.docType }).strict()))
  .handler(async ({ context, data }) => {
    const { s, companyId } = await ownerContext(context as never);
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    await s.ownerConfirmUpload(supabaseAdmin as never, context.userId, companyId, data);
    return { ok: true };
  });

export const removeOnboardingFile = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({ fileId: uuid }).strict()))
  .handler(async ({ context, data }) => {
    const { s, companyId } = await ownerContext(context as never);
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    await s.ownerRemoveUpload(supabaseAdmin as never, context.userId, companyId, data.fileId);
    return { ok: true };
  });

/** Any member of the company: the applied onboarding's price files not yet reviewed; empty while the flag is off. */
async function memberContext(context: { supabase: never; userId: string }) {
  const s = await import('./onboarding.server');
  if (!s.onboardingEnabled()) return null;
  const { readAccess } = await import('./access.server');
  const access = await readAccess(context.supabase, context.userId);
  if (!access.membership) throw new Error('Du saknar behörighet.');
  return { s, companyId: access.membership.company_id as string };
}

export const listOnboardingPriceFiles = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const m = await memberContext(context as never);
    return m ? m.s.listStagedPriceFiles(context.supabase as never, m.companyId) : [];
  });

export const markOnboardingPriceFilesHandled = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({ ids: z.array(uuid).min(1).max(20) })))
  .handler(async ({ context, data }) => {
    const m = await memberContext(context as never);
    if (!m) return { handled: 0 };
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    return m.s.markPriceFilesHandled(context.supabase as never, supabaseAdmin as never, context.userId, m.companyId, data.ids);
  });

export const removeOnboardingPriceFile = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator(parse(z.object({ fileId: uuid }).strict()))
  .handler(async ({ context, data }) => {
    const m = await memberContext(context as never);
    if (!m) return { ok: false };
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    await m.s.removeStagedPriceFile(context.supabase as never, supabaseAdmin as never, context.userId, m.companyId, data.fileId);
    return { ok: true };
  });
