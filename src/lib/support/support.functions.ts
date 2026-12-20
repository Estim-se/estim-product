// Admin Support Mode (flags SUPPORT_MODE and, for changes, SUPPORT_ADMIN; both off by default): the only server
// functions the support view calls. Each one runs the gate in support-gate.server.ts (session, platform admin, flag for
// the target company, active company, access record) before anything else. Reads go through
// support-snapshot.server.ts and, for diagnostics (phase 2), support-diagnostics.server.ts; changes (phase 3) also
// need SUPPORT_ADMIN for the company and go only through the explicitly authorized database functions behind
// support-admin.server.ts. Nothing here queues a job, calls the AI or sends a message; the customer workspace's own
// functions (loadWorkspace, mutateWorkspace and the rest) are never called for a support view.
import { createServerFn } from '@tanstack/react-start';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from '../input-limits';
import {
  SUPPORT_FLAG,
  parseCompanyId,
  parseCompanyIds,
  parseThreadRequest,
  supportDenyMessage,
  supportFlagPossible,
  type SupportAction,
  type SupportSnapshot,
  type SupportThreadView,
} from './support-rules';
import { supportEnv } from './support-preview';
import type { SupportGateDeps } from './support-gate.server';
import { parseWhatsAppAction, type SupportIntegrations, type SupportWhatsAppAction } from './support-integrations-rules';
import {
  COMPANY_FIELDS,
  DOCUMENT_FIELDS,
  MOMENT_FIELDS,
  SUPPORT_ADMIN_FLAG,
  parseChanges,
  parseConfirmRequest,
  parseId,
  parseUploadRequest,
  supportAdminPossible,
  type Changes,
  type CompanyField,
  type DocumentConfirmRequest,
  type DocumentField,
  type DocumentUploadRequest,
  type MomentField,
  type SupportAdminData,
} from './support-admin-rules';
import type { CompanyDiagnostics, ThreadDiagnostics } from './support-diagnostics-rules';
import type { SupportCustomer } from './support-store';

type Context = { supabase: SupportGateDeps['userDb']; userId: string };

/**
 * The settings this request is decided from: process.env, except that SUPPORT_MODE_PREVIEW turns support mode on in
 * a development build serving this project's preview host (support-preview.ts). The build mode is fixed at build
 * time; the host comes from the request's own URL, never from a forwarded header. When the host cannot be read,
 * nothing is overridden.
 */
async function requestEnv(): Promise<Record<string, string | undefined>> {
  let hostname: string | null = null;
  try {
    const { getRequest } = await import('@tanstack/react-start/server');
    hostname = new URL(getRequest().url).hostname;
  } catch {
    hostname = null;
  }
  return supportEnv(process.env, { mode: import.meta.env.MODE, hostname });
}

async function gate(context: Context, companyId: string, action: SupportAction, threadId: string | null = null) {
  const env = await requestEnv();
  const [{ openSupportGate }, { readAccess }, { featureForCompany }] = await Promise.all([
    import('./support-gate.server'),
    import('../access.server'),
    import('../test-company.server'),
  ]);
  return openSupportGate({
    userDb: context.supabase,
    userId: context.userId,
    loadAdminDb: async () => {
      const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
      return supabaseAdmin as unknown as import('@supabase/supabase-js').SupabaseClient;
    },
    readAccess,
    featureForCompany,
    env,
  }, companyId, action, threadId);
}

/** Opens or refreshes the customer view of one company. */
export const loadSupportWorkspace = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyId: string; refresh?: boolean }) => {
    assertBoundedInput(input);
    return { ...parseCompanyId(input), refresh: input?.refresh === true };
  })
  .handler(async ({ context, data }): Promise<SupportSnapshot> => {
    const { adminDb } = await gate(context, data.companyId, data.refresh ? 'refresh' : 'open');
    const { readSupportSnapshot } = await import('./support-snapshot.server');
    return readSupportSnapshot(adminDb, data.companyId);
  });

/**
 * The customer's own workspace for one company (src/components/estim/support/support-provider.tsx): the shape the
 * customer's pages read, for the gated company only, plus which support operations are on for it. The first read of a
 * visit records 'open', later ones 'refresh'.
 */
export const loadSupportCustomer = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyId: string; refresh?: boolean }) => {
    assertBoundedInput(input);
    return { ...parseCompanyId(input), refresh: input?.refresh === true };
  })
  .handler(async ({ context, data }): Promise<SupportCustomer> => {
    const { adminDb } = await gate(context, data.companyId, data.refresh ? 'refresh' : 'open');
    const [{ readSupportCustomerWorkspace }, { featureForCompany }, { supportIntegrationsPossible, SUPPORT_INTEGRATIONS_FLAG }] = await Promise.all([
      import('./support-customer.server'),
      import('../test-company.server'),
      import('./support-integrations-rules'),
    ]);
    const [workspace, changes, channels] = await Promise.all([
      readSupportCustomerWorkspace(adminDb, data.companyId, context.userId),
      supportAdminPossible(process.env) ? featureForCompany(adminDb, data.companyId, SUPPORT_ADMIN_FLAG) : false,
      supportIntegrationsPossible(process.env) ? featureForCompany(adminDb, data.companyId, SUPPORT_INTEGRATIONS_FLAG) : false,
    ]);
    return { workspace, changes, channels };
  });

/** One conversation's messages in the customer view. */
export const loadSupportThread = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyId: string; threadId: string }) => { assertBoundedInput(input); return parseThreadRequest(input); })
  .handler(async ({ context, data }): Promise<SupportThreadView> => {
    const { adminDb } = await gate(context, data.companyId, 'thread', data.threadId);
    const { readSupportThread } = await import('./support-snapshot.server');
    return readSupportThread(adminDb, data.companyId, data.threadId);
  });

/**
 * Phase 2: the company's diagnostics (channel status, automatic replies, AI jobs and errors, delivery errors). Same
 * gate as a refresh; read only (support-diagnostics.server.ts), no credentials, nothing queued or sent.
 */
export const loadSupportDiagnostics = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyId: string }) => { assertBoundedInput(input); return parseCompanyId(input); })
  .handler(async ({ context, data }): Promise<CompanyDiagnostics> => {
    const { adminDb } = await gate(context, data.companyId, 'refresh');
    const { readCompanyDiagnostics } = await import('./support-diagnostics.server');
    return readCompanyDiagnostics(adminDb, data.companyId, process.env);
  });

/** Phase 2: why one conversation's reply and quote look the way they do. Same gate as opening the conversation. */
export const loadSupportThreadDiagnostics = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyId: string; threadId: string }) => { assertBoundedInput(input); return parseThreadRequest(input); })
  .handler(async ({ context, data }): Promise<ThreadDiagnostics> => {
    const { adminDb } = await gate(context, data.companyId, 'thread', data.threadId);
    const { readThreadDiagnostics } = await import('./support-diagnostics.server');
    return readThreadDiagnostics(adminDb, data.companyId, data.threadId);
  });

/**
 * The open view asks this every SUPPORT_CHECK_MS (and when the window gets focus): the whole gate, no company data.
 * A refusal closes the view, so a revoked session, a removed admin role, the flag turned off or a deactivated company
 * hides the data within seconds instead of at the next full read.
 */
export const checkSupportAccess = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyId: string }) => { assertBoundedInput(input); return parseCompanyId(input); })
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    await gate(context, data.companyId, 'refresh');
    return { ok: true };
  });

/** Records that the admin left the customer view. Refusals are harmless: the browser clears its data either way. */
export const endSupportSession = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyId: string }) => { assertBoundedInput(input); return parseCompanyId(input); })
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    await gate(context, data.companyId, 'exit');
    return { ok: true };
  });

/**
 * Which of the given companies the admin may open in support mode, for the "Öppna kundvy" menu item. Answers an empty
 * list without any read while the flag is off; records nothing (opening the view does).
 */
export const supportAvailability = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyIds: string[] }) => { assertBoundedInput(input); return parseCompanyIds(input); })
  .handler(async ({ context, data }): Promise<{ companyIds: string[] }> => {
    const env = await requestEnv();
    if (!supportFlagPossible(env) || data.companyIds.length === 0) return { companyIds: [] };
    const { readAccess } = await import('../access.server');
    const access = await readAccess(context.supabase, context.userId);
    if (!access.platform) return { companyIds: [] };
    const [{ supabaseAdmin }, { featurePerCompany }] = await Promise.all([
      import('@/integrations/supabase/client.server'),
      import('../test-company.server'),
    ]);
    const on = await featurePerCompany(supabaseAdmin, data.companyIds, SUPPORT_FLAG, env);
    const ids = data.companyIds.filter(id => on.get(id) === true);
    if (!ids.length) return { companyIds: [] };
    const active = await supabaseAdmin.from('companies').select('id').in('id', ids).eq('active', true);
    if (active.error) return { companyIds: [] };
    return { companyIds: (active.data ?? []).map(row => row.id) };
  });

// ---- Phase 3 (flag SUPPORT_ADMIN, off by default): changes from the customer view ---------------------------
// Each call passes the support gate (as a 'refresh') and then SUPPORT_ADMIN for the target company, and changes data
// only through the explicitly authorized database functions (support-admin.server.ts,
// docs/access/support-admin-changes.sql). Nothing is sent and no AI job is queued.

async function adminGate(context: Context, companyId: string) {
  if (!supportFlagPossible(process.env)) throw new Error(supportDenyMessage('flag_off'));
  if (!supportAdminPossible(process.env)) throw new Error(supportDenyMessage('admin_off'));
  const opened = await gate(context, companyId, 'refresh');
  const { featureForCompany } = await import('../test-company.server');
  if (!(await featureForCompany(opened.adminDb, companyId, SUPPORT_ADMIN_FLAG))) throw new Error(supportDenyMessage('admin_off'));
  return opened;
}

/** What the editors show: company details, price list, documents, the AI's document switches and recent changes. */
export const loadSupportAdmin = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyId: string }) => { assertBoundedInput(input); return parseCompanyId(input); })
  .handler(async ({ context, data }): Promise<SupportAdminData & { ready: boolean }> => {
    const { adminDb } = await adminGate(context, data.companyId);
    const { readSupportAdmin } = await import('./support-admin.server');
    return readSupportAdmin(adminDb, data.companyId, context.userId);
  });

export const supportSaveCompany = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyId: string; changes: Changes<CompanyField> }) => {
    assertBoundedInput(input);
    return { ...parseCompanyId(input), changes: parseChanges(input?.changes, COMPANY_FIELDS) };
  })
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    const { adminDb } = await adminGate(context, data.companyId);
    const { saveSupportCompany } = await import('./support-admin.server');
    await saveSupportCompany(adminDb, context.userId, data.companyId, data.changes);
    return { ok: true };
  });

export const supportSaveMoment = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyId: string; momentId: string | null; changes: Changes<MomentField> }) => {
    assertBoundedInput(input);
    const momentId = input?.momentId === null ? null : parseId(input?.momentId);
    return { ...parseCompanyId(input), momentId, changes: parseChanges(input?.changes, MOMENT_FIELDS, momentId === null) };
  })
  .handler(async ({ context, data }): Promise<{ ok: true; id: string }> => {
    const { adminDb } = await adminGate(context, data.companyId);
    const { saveSupportMoment } = await import('./support-admin.server');
    return { ok: true, id: await saveSupportMoment(adminDb, context.userId, data.companyId, data.momentId, data.changes) };
  });

export const supportPrepareDocument = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyId: string } & DocumentUploadRequest) => {
    assertBoundedInput(input);
    return { ...parseCompanyId(input), upload: parseUploadRequest(input) };
  })
  .handler(async ({ context, data }): Promise<{ uploadId: string; signedUrl: string; expiresAt: string }> => {
    const { adminDb } = await adminGate(context, data.companyId);
    const { prepareSupportDocument } = await import('./support-admin.server');
    return prepareSupportDocument(adminDb, data.companyId, data.upload);
  });

export const supportConfirmDocument = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyId: string } & DocumentConfirmRequest) => {
    assertBoundedInput(input);
    return { ...parseCompanyId(input), confirm: parseConfirmRequest(input) };
  })
  .handler(async ({ context, data }): Promise<{ ok: true; id: string }> => {
    const { adminDb } = await adminGate(context, data.companyId);
    const { confirmSupportDocument } = await import('./support-admin.server');
    return { ok: true, id: await confirmSupportDocument(adminDb, context.userId, data.companyId, data.confirm) };
  });

export const supportUpdateDocument = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyId: string; documentId: string; changes: Changes<DocumentField> }) => {
    assertBoundedInput(input);
    return { ...parseCompanyId(input), documentId: parseId(input?.documentId), changes: parseChanges(input?.changes, DOCUMENT_FIELDS) };
  })
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    const { adminDb } = await adminGate(context, data.companyId);
    const { updateSupportDocument } = await import('./support-admin.server');
    await updateSupportDocument(adminDb, context.userId, data.companyId, data.documentId, data.changes);
    return { ok: true };
  });

// Phase 4 (flag SUPPORT_INTEGRATIONS, off by default, on top of SUPPORT_MODE): the "Kanaler" tab. Both functions
// pass the whole support gate first, then SUPPORT_INTEGRATIONS for the target company. Email stays read-only: its
// connection is the customer owner's own OAuth sign-in. The WhatsApp actions reuse src/lib/whatsapp-admin.server.ts
// (flag WHATSAPP_ONBOARDING), scoped to the gated company; they change the company's channel row or request status
// and write that mechanism's audit event, and never send a message or queue a job.
async function integrationsGate(context: Context, companyId: string) {
  const { supportIntegrationsPossible, SUPPORT_INTEGRATIONS_FLAG } = await import('./support-integrations-rules');
  if (!supportIntegrationsPossible(process.env)) throw new Error(supportDenyMessage('integrations_off'));
  const { adminDb } = await gate(context, companyId, 'refresh');
  const { featureForCompany } = await import('../test-company.server');
  if (!(await featureForCompany(adminDb, companyId, SUPPORT_INTEGRATIONS_FLAG, process.env))) throw new Error(supportDenyMessage('integrations_off'));
  return adminDb;
}

/** The "Kanaler" tab: WhatsApp requests and number (last four digits), email status, owners, onboarding. */
export const loadSupportIntegrations = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyId: string }) => { assertBoundedInput(input); return parseCompanyId(input); })
  .handler(async ({ context, data }): Promise<SupportIntegrations> => {
    const adminDb = await integrationsGate(context, data.companyId);
    const [{ readSupportIntegrations }, { whatsAppOnboardingOn }] = await Promise.all([
      import('./support-integrations.server'),
      import('./support-integrations-rules'),
    ]);
    return readSupportIntegrations(adminDb, data.companyId, whatsAppOnboardingOn(process.env));
  });

/** One WhatsApp connection step for the gated company, through the existing platform-admin mechanism. */
export const supportManageWhatsApp = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: { companyId: string; action: SupportWhatsAppAction }) => {
    assertBoundedInput(input);
    return { ...parseCompanyId(input), action: parseWhatsAppAction(input) };
  })
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    if (process.env['WHATSAPP_ONBOARDING'] !== '1') throw new Error(supportDenyMessage('wa_off'));
    const adminDb = await integrationsGate(context, data.companyId);
    const [{ runSupportWhatsApp }, mechanism] = await Promise.all([
      import('./support-integrations.server'),
      import('../whatsapp-admin.server'),
    ]);
    await runSupportWhatsApp(adminDb, mechanism, context.userId, data.companyId, data.action, process.env);
    return { ok: true };
  });
