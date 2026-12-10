// Onboarding (flag ONBOARDING_V2). Admin helpers take the service-role client only after requirePlatformAdmin passed
// on the user's own client; customer reads and step saves run under the user's RLS. Staged values go live only
// upon approval (customer approval or recorded phone approval).
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Json } from '@/integrations/supabase/types';
import { quietHours } from '../../supabase/functions/_shared/channel-autoreply-timing';
import { readAccess } from './access.server';
import { clampWaitFor, type AutoReplyChannel } from './channel-autoreply';
import {
  adminCanEdit, customerCanApprove, dedupeMoments, newUploadId, onboardingBucket, onboardingFileError, onboardingPath, parseStep,
  realTypeAllowed, sniffType, uploadIssuedAt, MARKABLE_STEP_KEYS, ONBOARDING_MAX_BYTES, STEP_SCHEMAS, UPLOAD_ID, UPLOAD_TTL_MS,
  type FileKind, type MarkableStepKey, type OnboardingStatus, type StepKey,
} from './onboarding';
import { maskPhone } from './whatsapp-onboarding';
import { cleanInviteeName, firstOwnerName, OWNER_NAME_MISSING } from './invitee-name';
import { inviteeNamesEnabled } from './invitee-name.server';
import { applyStagedLightPrices } from './autoreply-price.server';
import { quoteDeliveryEnabled } from './quote-delivery-flag.server';
import { onboardingQuoteProfileSchema } from './onboarding-quote-profile';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any>;
type Env = Record<string, string | undefined>;
export type Invite = (cid: string, email: string, role: 'ägare' | 'användare', previousId?: string, newCompany?: boolean, inviteeName?: string | null) => Promise<void>;

export const onboardingEnabled = (env: Env = process.env) => env['ONBOARDING_V2'] === '1';
export function requireOnboarding(env: Env = process.env) {
  if (!onboardingEnabled(env)) throw new Error('Onboarding är inte aktiverad.');
}

export async function requirePlatformAdmin(userDb: Db, userId: string) {
  const access = await readAccess(userDb, userId);
  if (!access.platform) throw new Error('Du saknar behörighet.');
}

/** The caller's company when they are its owner (role rows read under RLS). */
export async function requireOwner(userDb: Db, userId: string): Promise<string> {
  const access = await readAccess(userDb, userId);
  if (!access.membership || access.membership.role !== 'ägare') throw new Error('Bara ägaren kan göra det här.');
  return access.membership.company_id as string;
}

async function audit(admin: Db, companyId: string, actor: string, event: string, after: unknown) {
  const saved = await admin.from('audit_log').insert({ company_id: companyId, user_id: actor, event, after });
  if (saved.error) throw new Error('Händelsen kunde inte sparas.');
}

interface Row { company_id: string; status: OnboardingStatus; draft: Record<string, unknown>; steps: Record<string, unknown>; dismissed_at: string | null }

async function readRow(db: Db, companyId: string): Promise<Row> {
  const row = await db.from('company_onboarding').select('company_id,status,draft,steps,dismissed_at').eq('company_id', companyId).maybeSingle();
  if (row.error) throw new Error('Kunde inte läsa onboardingen.');
  if (!row.data) throw new Error('Onboardingen finns inte.');
  return row.data as Row;
}
async function editableRow(admin: Db, companyId: string) {
  const row = await readRow(admin, companyId);
  if (!adminCanEdit(row.status)) throw new Error('Onboardingen är redan tillämpad och kan inte ändras.');
  return row;
}

// ---------- Admin ----------

type TeamMember = { email: string; role: 'ägare' | 'användare'; name?: string | undefined };
export interface StartInput { companyName: string; owner: { email: string; name?: string | undefined }; members: TeamMember[] }
type CreateCompany = (name: string, ownerEmail: string) => Promise<string>;

/** Creates the company (shared manageAccess creation) and its staged onboarding; invitations wait in draft.team. */
/** With INVITEE_NAMES on, an admin-prepared team needs the owner's name (employees' invitations name the owner). */
function requireOwnerName(team: unknown, env: Env = process.env) {
  if (!inviteeNamesEnabled(env) || !Array.isArray(team) || !team.some((m: { role?: unknown }) => m?.role === 'ägare')) return;
  if (!firstOwnerName(team)) throw new Error(OWNER_NAME_MISSING);
}

export async function startOnboarding(admin: Db, actor: string, input: StartInput, createCompany: CreateCompany) {
  // Checked before the company is created, so a missing name never leaves an empty company.
  requireOwnerName([{ ...input.owner, role: 'ägare' }]);
  const companyId = await createCompany(input.companyName, input.owner.email);
  // A typed name (flag INVITEE_NAMES) travels with the person; a blank one is left out.
  const named = (m: TeamMember): TeamMember => { const name = cleanInviteeName(m.name); return { email: m.email.toLowerCase(), role: m.role, ...(name ? { name } : {}) }; };
  const team = [named({ ...input.owner, role: 'ägare' }), ...input.members.map(named)];
  const unique = team.filter((m, i) => team.findIndex(o => o.email === m.email) === i);
  const created = await admin.from('company_onboarding').insert({ company_id: companyId, status: 'draft', draft: { team: unique }, steps: {}, prepared_by: actor });
  if (created.error) throw new Error('Företaget skapades, men onboardingen kunde inte sparas.');
  const extra = await admin.from('company_onboarding_admin').insert({ company_id: companyId });
  if (extra.error) throw new Error('Företaget skapades, men adminuppgifterna kunde inte sparas.');
  await audit(admin, companyId, actor, 'Onboarding påbörjad', { team: unique });
  return { companyId };
}

/** Names already in the company's catalog (read with whichever client the caller is allowed to use). */
async function catalogNames(db: Db, companyId: string): Promise<string[]> {
  const rows = await db.from('moments').select('name').eq('company_id', companyId);
  if (rows.error) throw new Error('Kunde inte läsa arbetsmomenten.');
  return (rows.data ?? []).map((r: { name: string }) => r.name);
}
async function withoutDuplicateMoments(db: Db, companyId: string, step: StepKey, values: unknown) {
  if (step !== 'moments') return values;
  return dedupeMoments(values as { name: string }[], await catalogNames(db, companyId));
}

export async function adminSaveStep(admin: Db, actor: string, companyId: string, step: unknown, values: unknown) {
  const parsed = parseStep(step, values);
  if (parsed.step === 'team') requireOwnerName(parsed.values);
  const row = await editableRow(admin, companyId);
  parsed.values = await withoutDuplicateMoments(admin, companyId, parsed.step, parsed.values);
  const now = new Date().toISOString();
  const draft = { ...row.draft, [parsed.step]: parsed.values };
  const steps = { ...row.steps, [parsed.step]: { status: 'prepared', updated_by: actor, updated_at: now } };
  const saved = await admin.from('company_onboarding').update({ draft, steps, updated_at: now }).eq('company_id', companyId).neq('status', 'applied').select('company_id');
  if (saved.error || !saved.data?.length) throw new Error('Steget kunde inte sparas.');
  await audit(admin, companyId, actor, 'Onboarding förberedd', { step: parsed.step });
  await cleanupUnregistered(admin, companyId);
}

/** Marks an admin step as 'prepared' (e.g. Dokument/Kanaler with Spara och fortsätt) or 'skipped' (Hoppa över).
 * Skipping never downgrades a step that is already prepared or confirmed. */
export async function adminMarkStep(admin: Db, actor: string, companyId: string, step: MarkableStepKey, status: 'prepared' | 'skipped') {
  if (!(MARKABLE_STEP_KEYS as readonly string[]).includes(step)) throw new Error('Okänt steg.');
  const row = await editableRow(admin, companyId);
  const existing = (row.steps[step] as { status?: string } | undefined)?.status;
  if (status === 'skipped' && (existing === 'prepared' || existing === 'confirmed')) return;
  const now = new Date().toISOString();
  const steps = { ...row.steps, [step]: { status, updated_by: actor, updated_at: now } };
  const saved = await admin.from('company_onboarding').update({ steps, updated_at: now }).eq('company_id', companyId).neq('status', 'applied').select('company_id');
  if (saved.error || !saved.data?.length) throw new Error('Steget kunde inte sparas.');
  await audit(admin, companyId, actor, status === 'skipped' ? 'Onboarding steg hoppat över' : 'Onboarding förberedd', { step });
}

export interface AdminValues { internal_notes?: string | undefined; contact_name?: string | null | undefined; contact_phone?: string | null | undefined; preferred_method?: 'self' | 'phone' | 'admin_does_all' | null | undefined; follow_up_at?: string | null | undefined }
/** Internal admin fields stay editable at any time, also after applying; only the customer-facing draft is locked. */
export async function adminSaveAdmin(admin: Db, actor: string, companyId: string, values: AdminValues) {
  await readRow(admin, companyId);
  const saved = await admin.from('company_onboarding_admin').upsert({ company_id: companyId, ...values, updated_at: new Date().toISOString() }, { onConflict: 'company_id' });
  if (saved.error) throw new Error('Adminuppgifterna kunde inte sparas.');
  await audit(admin, companyId, actor, 'Onboarding adminuppgifter sparade', { fields: Object.keys(values) });
}

export interface ConfirmInput { kind: FileKind; uploadId: string; fileName: string; docType?: string | null | undefined }
export interface UploadInput { kind: FileKind; fileName: string; type: string; size: number; docType?: string | null | undefined }
async function openCustomerRow(admin: Db, companyId: string) {
  const row = await readRow(admin, companyId);
  if (!customerCanApprove(row.status)) throw new Error('Onboardingen är inte öppen för ändringar.');
  return row;
}

/** Shared signed-upload preparation; caller enforces admin or owner status check first. */
async function prepareUploadForCompany(admin: Db, companyId: string, input: UploadInput, now = Date.now()) {
  const problem = onboardingFileError(input.kind, input, input.docType);
  if (problem) throw new Error(problem);
  const uploadId = newUploadId(now);
  const path = onboardingPath(companyId, uploadId, input.fileName);
  const bucket = onboardingBucket(input.kind);
  // Storage signed upload links have a fixed lifetime; the 10-minute window is enforced on confirmation via the
  // issue time inside the upload id, and unconfirmed objects are removed by cleanupUnregistered.
  const signed = await admin.storage.from(bucket).createSignedUploadUrl(path);
  if (signed.error || !signed.data) throw new Error('Uppladdningen kunde inte förberedas.');
  return { uploadId, path, token: signed.data.token as string, bucket, expiresAt: new Date(now + UPLOAD_TTL_MS).toISOString() };
}

/** Shared upload confirmation after checking bucket, path, age, size and real file type. */
async function confirmUploadForCompany(admin: Db, actor: string, companyId: string, input: ConfirmInput, now = Date.now()) {
  if (!UPLOAD_ID.test(input.uploadId)) throw new Error('Ogiltig fil.');
  const bucket = onboardingBucket(input.kind);
  const path = onboardingPath(companyId, input.uploadId, input.fileName);
  const folder = `${companyId}/onboarding`, name = path.slice(folder.length + 1);
  const listed = await admin.storage.from(bucket).list(folder, { search: name, limit: 100 });
  const object = listed.data?.find((o: { name: string }) => o.name === name) as { metadata?: { size?: number } } | undefined;
  if (listed.error || !object) throw new Error('Filen hittades inte.');
  const refuse = async (message: string): Promise<never> => { await admin.storage.from(bucket).remove([path]); throw new Error(message); };
  if (now - uploadIssuedAt(input.uploadId) > UPLOAD_TTL_MS) await refuse('Uppladdningen har gått ut. Ladda upp filen igen.');
  const size = Number(object.metadata?.size ?? 0);
  if (!(size > 0) || size > ONBOARDING_MAX_BYTES) await refuse('Filen är större än 10 MB.');
  const downloaded = await admin.storage.from(bucket).download(path);
  if (downloaded.error || !downloaded.data) await refuse('Filen kunde inte läsas.');
  const bytes = new Uint8Array(await (downloaded.data as Blob).arrayBuffer());
  if (bytes.byteLength > ONBOARDING_MAX_BYTES) await refuse('Filen är större än 10 MB.');
  const real = sniffType(bytes.subarray(0, 16));
  if (!realTypeAllowed(input.kind, real)) await refuse('Filtypen stöds inte.');
  const problem = onboardingFileError(input.kind, { type: real as string, size: bytes.byteLength }, input.docType);
  if (problem) await refuse(problem);
  const saved = await admin.from('company_onboarding_files').insert({
    company_id: companyId, kind: input.kind, storage_path: path, file_name: input.fileName.slice(0, 200),
    doc_type: input.kind === 'document' ? input.docType : null, status: 'staged', uploaded_by: actor,
  });
  if (saved.error) await refuse('Filen kunde inte sparas.');
  await audit(admin, companyId, actor, 'Onboarding fil uppladdad', { kind: input.kind, file_name: input.fileName.slice(0, 200) });
}

/** Shared staged-file removal (marks row 'removed' and deletes object from private storage). */
async function removeUploadForCompany(admin: Db, actor: string, companyId: string, fileId: string) {
  const found = await admin.from('company_onboarding_files').select('id,kind,storage_path,file_name')
    .eq('id', fileId).eq('company_id', companyId).eq('status', 'staged').maybeSingle();
  if (found.error) throw new Error('Filen kunde inte tas bort.');
  if (!found.data) throw new Error('Filen hittades inte.');
  const file = found.data as { id: string; kind: FileKind; storage_path: string; file_name: string };
  const updated = await admin.from('company_onboarding_files').update({ status: 'removed' })
    .eq('id', fileId).eq('company_id', companyId).eq('status', 'staged').select('id');
  if (updated.error || !updated.data?.length) throw new Error('Filen kunde inte tas bort.');
  await admin.storage.from(onboardingBucket(file.kind)).remove([file.storage_path]);
  await audit(admin, companyId, actor, 'Onboarding fil borttagen', { kind: file.kind, file_name: file.file_name });
}

/** A signed upload URL into the kind's private bucket; the server chooses <company_id>/onboarding/<id>-<name>. */
export async function adminPrepareUpload(admin: Db, companyId: string, input: UploadInput, now = Date.now()) {
  const problem = onboardingFileError(input.kind, input, input.docType);
  if (problem) throw new Error(problem);
  await editableRow(admin, companyId);
  return prepareUploadForCompany(admin, companyId, input, now);
}

/** Registers an upload after checking the stored object in that bucket and path: real type, size and age. */
export async function adminConfirmUpload(admin: Db, actor: string, companyId: string, input: ConfirmInput, now = Date.now()) {
  if (!UPLOAD_ID.test(input.uploadId)) throw new Error('Ogiltig fil.');
  await editableRow(admin, companyId);
  return confirmUploadForCompany(admin, actor, companyId, input, now);
}

/** Removes a staged onboarding file (marks the row 'removed' and deletes its object from private storage). */
export async function adminRemoveUpload(admin: Db, actor: string, companyId: string, fileId: string) {
  await editableRow(admin, companyId);
  return removeUploadForCompany(admin, actor, companyId, fileId);
}

/** Removes objects under <company_id>/onboarding/ that were never registered (step save, wizard close and open). */
export async function cleanupUnregistered(admin: Db, companyId: string) {
  const registered = await admin.from('company_onboarding_files').select('storage_path').eq('company_id', companyId).neq('status', 'removed');
  if (registered.error) throw new Error('Kunde inte läsa onboardingfilerna.');
  const known = new Set((registered.data ?? []).map((r: { storage_path: string }) => r.storage_path));
  const folder = `${companyId}/onboarding`;
  for (const bucket of [...new Set((['logo', 'document', 'price_file'] as FileKind[]).map(onboardingBucket))]) {
    const listed = await admin.storage.from(bucket).list(folder, { limit: 1000 });
    if (listed.error) continue;
    const stray = (listed.data ?? []).map((o: { name: string }) => `${folder}/${o.name}`).filter((p: string) => !known.has(p));
    if (stray.length) await admin.storage.from(bucket).remove(stray);
  }
}

/** The WhatsApp step: an M1 connection request, connected later with the admin action "Koppla nummer". */
export async function adminRequestWhatsApp(admin: Db, actor: string, companyId: string, phone: string, displayName: string) {
  // Same validation as estim_request_whatsapp.
  const p = phone.trim(), n = displayName.trim();
  if (!/^\+[1-9][0-9]{7,14}$/.test(p)) throw new Error('Ange numret i formatet +46701234567.');
  if (n.length < 1 || n.length > 60) throw new Error('Visningsnamnet ska vara 1–60 tecken.');
  phone = p; displayName = n;
  await readRow(admin, companyId);
  const open = await admin.from('whatsapp_requests').select('id').eq('company_id', companyId).in('status', ['requested', 'in_progress']).limit(1);
  if (open.error) throw new Error('Kunde inte läsa WhatsApp-förfrågningarna.');
  if (open.data?.length) throw new Error('Det finns redan en öppen WhatsApp-förfrågan.');
  const saved = await admin.from('whatsapp_requests').insert({ company_id: companyId, phone_e164: phone, display_name: displayName, status: 'requested', requested_by: actor });
  if (saved.error) throw new Error(saved.error.code === '23505' ? 'Det finns redan en öppen WhatsApp-förfrågan.' : 'WhatsApp-förfrågan kunde inte sparas.');
  await audit(admin, companyId, actor, 'WhatsApp begärd', { company_id: companyId, admin_user_id: actor, phone: maskPhone(phone), display_name: displayName });
}

export interface InvitationResult { sent: string[]; failed: { email: string; error: string }[] }

function readInvitations(steps: Record<string, unknown>): InvitationResult {
  const r = (steps['_invitations'] ?? {}) as { sent?: string[]; failed?: InvitationResult['failed'] };
  return { sent: Array.isArray(r.sent) ? r.sent : [], failed: Array.isArray(r.failed) ? r.failed : [] };
}

/** Whether the company already has an owner; a failed read counts as yes, so nobody is wrongly welcomed. */
async function hasOwner(admin: Db, companyId: string): Promise<boolean> {
  const owners = await admin.from('company_members').select('user_id').eq('company_id', companyId).eq('role', 'ägare').limit(1);
  return Boolean(owners.error) || Boolean(owners.data?.length);
}

/** The owner named in onboarding invitations an admin sends: the owner who approved, else the company's first owner,
 * read from role rows (company_members role 'ägare'), never from request input. With INVITEE_NAMES on and no owner
 * name yet, the name the admin typed for the owner in draft.team; otherwise null, and the mail falls back to
 * "Du har blivit inbjuden". */
export async function onboardingInviterName(admin: Db, companyId: string, env: Env = process.env): Promise<string | null> {
  const [owners, row] = await Promise.all([
    admin.from('company_members').select('user_id').eq('company_id', companyId).eq('role', 'ägare').order('created_at', { ascending: true }),
    admin.from('company_onboarding').select('approved_by,draft').eq('company_id', companyId).maybeSingle(),
  ]);
  const onboarding = row.error ? null : (row.data as { approved_by?: string | null; draft?: Record<string, unknown> } | null);
  // INVITEE_NAMES: until an owner has an account with a name, the name the admin typed for the owner is used.
  const typed = inviteeNamesEnabled(env) ? firstOwnerName(onboarding?.draft?.['team']) : null;
  if (owners.error) return typed;
  const ids = (owners.data ?? []).map((o: { user_id: string }) => o.user_id);
  const approver = onboarding?.approved_by ?? null;
  const candidates = [...new Set([approver && ids.includes(approver) ? approver : null, ids[0]].filter((id): id is string => Boolean(id)))];
  if (!candidates.length) return typed;
  const profiles = await admin.from('profiles').select('id,display_name').in('id', candidates);
  if (profiles.error) return typed;
  for (const id of candidates) {
    const name = (profiles.data ?? []).find((p: { id: string }) => p.id === id)?.display_name?.trim();
    if (name) return name;
  }
  return typed;
}

/** Sends draft.team invitations not yet sent (optionally limited to specific roles) and records sent and failed
 * addresses in steps._invitations, so a retry or later approval never sends twice. */
async function sendTeamInvitations(
  admin: Db, companyId: string, row: Row, invite: Invite, roles?: ('ägare' | 'användare')[],
): Promise<InvitationResult> {
  const team = Array.isArray(row.draft['team']) ? row.draft['team'] as TeamMember[] : [];
  const targets = roles ? team.filter(m => roles.includes(m.role)) : team;
  const record = (row.steps['_invitations'] ?? {}) as { sent?: string[] };
  const sent = new Set(record.sent ?? []);
  const failed: InvitationResult['failed'] = [];
  // Only the owner the company is created for (the first owner in draft.team, while the company has no owner yet) is
  // welcomed to a new company; everyone else added in the team step is invited by the owner.
  const firstOwner = team.find(m => m.role === 'ägare')?.email;
  const welcome = firstOwner && !sent.has(firstOwner) && !(await hasOwner(admin, companyId)) ? firstOwner : null;
  for (const member of targets) {
    if (sent.has(member.email)) continue;
    try { await invite(companyId, member.email, member.role, undefined, member.email === welcome, member.name ?? null); sent.add(member.email); }
    catch (e) { failed.push({ email: member.email, error: e instanceof Error ? e.message : 'En inbjudan kunde inte skickas.' }); }
  }
  const steps = { ...row.steps, _invitations: { sent: [...sent], failed, updated_at: new Date().toISOString() } };
  const saved = await admin.from('company_onboarding').update({ steps }).eq('company_id', companyId);
  if (saved.error) throw new Error('Inbjudningarna skickades, men kunde inte noteras.');
  return { sent: targets.map(m => m.email).filter(e => sent.has(e)), failed };
}

/** Admin paths: same sending, but the first failure is raised to the admin wizard. */
async function sendPendingInvitations(admin: Db, companyId: string, row: Row, invite: Invite, roles?: ('ägare' | 'användare')[]) {
  const result = await sendTeamInvitations(admin, companyId, row, invite, roles);
  if (result.failed.length) throw new Error(result.failed[0]!.error);
  return result;
}

/** Hands the setup to the owner for approval and invites owners from draft.team (other members wait until approval). */
export async function adminSendToCustomer(admin: Db, actor: string, companyId: string, invite: Invite) {
  await editableRow(admin, companyId);
  const saved = await admin.from('company_onboarding').update({ status: 'ready_for_customer', finish_mode: 'customer_approves', updated_at: new Date().toISOString() })
    .eq('company_id', companyId).neq('status', 'applied').select('company_id');
  if (saved.error || !saved.data?.length) throw new Error('Onboardingen kunde inte skickas till kunden.');
  const result = await sendPendingInvitations(admin, companyId, await readRow(admin, companyId), invite, ['ägare']);
  await audit(admin, companyId, actor, 'Onboarding skickad till kund', { invited: result.sent });
  return result;
}

const missingAutoReplySql = (code: string | undefined) => code === 'PGRST202' || code === 'PGRST204' || code === '42883' || code === '42703' || code === '42P01' || code === 'PGRST205';

/** Applies staged per-channel AI auto-reply settings after estim_apply_onboarding succeeds.
 * Leaves companies.whatsapp_auto_reply and company_channel_autoreply untouched if draft.ai has no channel entries. */
async function applyStagedAutoReply(admin: Db, companyId: string, approver: string, draft: Record<string, unknown>) {
  const parsed = STEP_SCHEMAS.ai.safeParse(draft['ai']);
  if (!parsed.success) return;
  const ai = parsed.data;
  for (const channel of ['whatsapp', 'email'] as AutoReplyChannel[]) {
    const cfg = ai[channel];
    if (!cfg) continue;
    const quiet = quietHours(cfg.quiet_from, cfg.quiet_to);
    const wait = cfg.mode === 'deadline' ? clampWaitFor(channel, cfg.wait_minutes) : null;
    const full = await admin.from('company_channel_autoreply').upsert(
      { company_id: companyId, channel, mode: cfg.mode, lead_minutes: null, wait_minutes: wait, quiet_from: quiet?.from ?? null, quiet_to: quiet?.to ?? null, updated_by: approver },
      { onConflict: 'company_id,channel' },
    );
    if (full.error && missingAutoReplySql(full.error.code)) {
      // Fallback when timing columns or table are not yet migrated.
      if (channel === 'email' && !quiet) {
        const basic = await admin.from('company_channel_autoreply').upsert(
          { company_id: companyId, channel, mode: cfg.mode, lead_minutes: null, wait_minutes: wait, updated_by: approver },
          { onConflict: 'company_id,channel' },
        );
        if (basic.error && !missingAutoReplySql(basic.error.code)) throw new Error('AI-inställningarna kunde inte tillämpas.');
      }
    } else if (full.error) {
      throw new Error('AI-inställningarna kunde inte tillämpas.');
    }
    if (channel === 'whatsapp') {
      const wa = await admin.from('companies').update({ whatsapp_auto_reply: cfg.mode !== 'off' }).eq('id', companyId);
      if (wa.error) throw new Error('AI-inställningarna kunde inte tillämpas.');
    }
  }
}

/** Before applying: draft.moments loses names already in the catalog or repeated in the draft. */
async function removeDuplicateMoments(admin: Db, companyId: string, row: Row) {
  const moments = row.draft['moments'];
  if (!Array.isArray(moments)) return;
  const kept = dedupeMoments(moments as { name: string }[], await catalogNames(admin, companyId));
  if (kept.length === moments.length) return;
  const saved = await admin.from('company_onboarding').update({ draft: { ...row.draft, moments: kept } }).eq('company_id', companyId).neq('status', 'applied').select('company_id');
  if (saved.error || !saved.data?.length) throw new Error('Arbetsmomenten kunde inte kontrolleras.');
}

/** Optional quote details stay in the existing draft until approval; no sending or SQL changes. */
async function applyStagedQuoteProfile(admin: Db, companyId: string, draft: Record<string, unknown>) {
  if (!quoteDeliveryEnabled()) return;
  const company = STEP_SCHEMAS.company.safeParse(draft['company']);
  if (!company.success || !company.data.quote_profile) return;
  const profile = onboardingQuoteProfileSchema.parse(company.data.quote_profile);
  const saved = await admin.from('company_quote_settings').upsert({ company_id: companyId, ...profile }, { onConflict: 'company_id' });
  if (saved.error) throw new Error('Offertuppgifterna kunde inte tillämpas. Kontakta estim.');
}

export async function adminApplyOnPhone(admin: Db, actor: string, companyId: string, note: string, invite: Invite) {
  if (!note.trim()) throw new Error('Skriv vem som godkände och när.');
  const row = await readRow(admin, companyId);
  if (row.status === 'draft' || row.status === 'applied') throw new Error('Onboardingen kan inte godkännas nu.');
  await removeDuplicateMoments(admin, companyId, row);
  const applied = await admin.rpc('estim_apply_onboarding', { company: companyId, approver: actor, mode: 'approved_on_phone', note: note.trim() });
  if (applied.error) throw new Error('Onboardingen kunde inte tillämpas.');
  const after = await readRow(admin, companyId);
  await applyStagedQuoteProfile(admin, companyId, after.draft);
  await applyStagedAutoReply(admin, companyId, actor, after.draft);
  await applyStagedLightPrices(admin, companyId, actor, after.draft);
  return sendPendingInvitations(admin, companyId, after, invite);
}

/** Retry after an applied onboarding: sends only the draft.team invitations not yet recorded as sent. */
export async function adminResendInvitations(admin: Db, companyId: string, invite: Invite) {
  const row = await readRow(admin, companyId);
  if (row.status !== 'applied') throw new Error('Inbjudningarna skickas när onboardingen är tillämpad.');
  await sendPendingInvitations(admin, companyId, row, invite);
}

export interface AdminOnboarding {
  companyId: string; companyName: string; status: OnboardingStatus; draft: Json; steps: Json;
  admin: { internal_notes: string; contact_name: string | null; contact_phone: string | null; preferred_method: 'self' | 'phone' | 'admin_does_all' | null; follow_up_at: string | null };
  files: { id: string; kind: FileKind; file_name: string; doc_type: string | null; status: string }[];
  whatsapp: { status: string; phone: string; displayName: string } | null;
  invitations: InvitationResult;
}
/** The whole staged onboarding for the admin wizard (admin table included; never shown to customers). */
export async function adminGetOnboarding(admin: Db, companyId: string): Promise<AdminOnboarding> {
  const [row, company, extra, files, wa] = await Promise.all([
    readRow(admin, companyId),
    admin.from('companies').select('name').eq('id', companyId).maybeSingle(),
    admin.from('company_onboarding_admin').select('internal_notes,contact_name,contact_phone,preferred_method,follow_up_at').eq('company_id', companyId).maybeSingle(),
    admin.from('company_onboarding_files').select('id,kind,file_name,doc_type,status').eq('company_id', companyId).neq('status', 'removed').order('created_at'),
    admin.from('whatsapp_requests').select('status,phone_e164,display_name').eq('company_id', companyId).order('created_at', { ascending: false }).limit(1),
  ]);
  if (company.error || extra.error || files.error || wa.error) throw new Error('Kunde inte läsa onboardingen.');
  const e = (extra.data ?? {}) as Partial<AdminOnboarding['admin']>;
  const w = (wa.data ?? [])[0] as { status: string; phone_e164: string; display_name: string } | undefined;
  return {
    companyId, companyName: (company.data as { name?: string } | null)?.name ?? '', status: row.status, draft: row.draft as Json, steps: row.steps as Json,
    admin: { internal_notes: e.internal_notes ?? '', contact_name: e.contact_name ?? null, contact_phone: e.contact_phone ?? null, preferred_method: e.preferred_method ?? null, follow_up_at: e.follow_up_at ?? null },
    files: (files.data ?? []) as AdminOnboarding['files'],
    whatsapp: w ? { status: w.status, phone: maskPhone(w.phone_e164), displayName: w.display_name } : null,
    invitations: readInvitations(row.steps),
  };
}
/** Onboarding status per company, for 'Fortsätt onboarding' in the company list. */
export async function adminListOnboardings(admin: Db): Promise<{ companyId: string; status: OnboardingStatus }[]> {
  const rows = await admin.from('company_onboarding').select('company_id,status');
  if (rows.error) throw new Error('Kunde inte läsa onboardingarna.');
  return (rows.data ?? []).map((r: { company_id: string; status: OnboardingStatus }) => ({ companyId: r.company_id, status: r.status }));
}

// ---------- Customer ----------

export interface CustomerOnboarding {
  status: OnboardingStatus; draft: Json; steps: Json; dismissed: boolean; finishMode: string | null;
  files: { id: string; kind: FileKind; file_name: string; doc_type: string | null; status: string }[];
  invitations: InvitationResult;
}

/** The owner's onboarding under RLS; never the admin table. */
export async function getOnboarding(userDb: Db, companyId: string): Promise<CustomerOnboarding | null> {
  const [row, files] = await Promise.all([
    userDb.from('company_onboarding').select('status,draft,steps,dismissed_at,finish_mode').eq('company_id', companyId).maybeSingle(),
    userDb.from('company_onboarding_files').select('id,kind,file_name,doc_type,status').eq('company_id', companyId).neq('status', 'removed').order('created_at'),
  ]);
  if (row.error || files.error) throw new Error('Kunde inte läsa onboardingen.');
  if (!row.data) return null;
  const { _invitations: record, ...steps } = (row.data.steps ?? {}) as Record<string, unknown>;
  const r = (record ?? {}) as { sent?: string[]; failed?: InvitationResult['failed'] };
  const invitations: InvitationResult = { sent: Array.isArray(r.sent) ? r.sent : [], failed: Array.isArray(r.failed) ? r.failed : [] };
  return { invitations, status: row.data.status, draft: row.data.draft as Json, steps: steps as Json, dismissed: Boolean(row.data.dismissed_at), finishMode: (row.data as { finish_mode?: string | null }).finish_mode ?? null, files: files.data ?? [] };
}

export async function saveOnboardingStep(userDb: Db, companyId: string, step: unknown, values: unknown) {
  const parsed = parseStep(step, values);
  const clean = await withoutDuplicateMoments(userDb, companyId, parsed.step, parsed.values);
  const saved = await userDb.rpc('estim_update_onboarding_step', { step: parsed.step as StepKey, values: clean as Json });
  if (saved.error) throw new Error(saved.error.message.includes('not_owner') ? 'Bara ägaren kan göra det här.' : 'Steget kunde inte sparas.');
}

export async function dismissOnboarding(userDb: Db) {
  const saved = await userDb.rpc('estim_dismiss_onboarding');
  if (saved.error) throw new Error('Kunde inte dölja onboardingen.');
}

export async function resumeOnboarding(admin: Db, companyId: string) {
  const saved = await admin.from('company_onboarding').update({ dismissed_at: null, updated_at: new Date().toISOString() }).eq('company_id', companyId).select('company_id');
  if (saved.error || !saved.data?.length) throw new Error('Kunde inte visa onboardingen igen.');
}

/** Customer approval; after applying, staged AI auto-reply settings are written and remaining team people are invited. */
export async function approveOnboarding(admin: Db, userId: string, companyId: string, invite: Invite): Promise<InvitationResult> {
  const row = await readRow(admin, companyId);
  if (!customerCanApprove(row.status)) throw new Error('Onboardingen kan inte godkännas nu.');
  await removeDuplicateMoments(admin, companyId, row);
  const applied = await admin.rpc('estim_apply_onboarding', { company: companyId, approver: userId, mode: 'customer_approves', note: null });
  if (applied.error) throw new Error('Onboardingen kunde inte tillämpas.');
  const after = await readRow(admin, companyId);
  await applyStagedQuoteProfile(admin, companyId, after.draft);
  await applyStagedAutoReply(admin, companyId, userId, after.draft);
  await applyStagedLightPrices(admin, companyId, userId, after.draft);
  return sendTeamInvitations(admin, companyId, after, invite);
}

/** 'Försök igen' on the owner's final screen: only the not yet sent invitations of the own company. */
export async function ownerResendInvitations(admin: Db, companyId: string, invite: Invite): Promise<InvitationResult> {
  const row = await readRow(admin, companyId);
  if (row.status !== 'applied') throw new Error('Inbjudningarna skickas när onboardingen är tillämpad.');
  return sendTeamInvitations(admin, companyId, row, invite);
}

/** Owner uploads/removals during /kom-igang (own company from RLS role row; only while onboarding is open). */
export async function ownerPrepareUpload(admin: Db, companyId: string, input: UploadInput, now = Date.now()) {
  const problem = onboardingFileError(input.kind, input, input.docType);
  if (problem) throw new Error(problem);
  await openCustomerRow(admin, companyId);
  return prepareUploadForCompany(admin, companyId, input, now);
}

export async function ownerConfirmUpload(admin: Db, actor: string, companyId: string, input: ConfirmInput, now = Date.now()) {
  if (!UPLOAD_ID.test(input.uploadId)) throw new Error('Ogiltig fil.');
  await openCustomerRow(admin, companyId);
  return confirmUploadForCompany(admin, actor, companyId, input, now);
}

export async function ownerRemoveUpload(admin: Db, actor: string, companyId: string, fileId: string) {
  await openCustomerRow(admin, companyId);
  return removeUploadForCompany(admin, actor, companyId, fileId);
}

// ---------- Staged price files (after applying) ----------

export interface StagedPriceFile { id: string; file_name: string; path: string }
/** Price files from an applied onboarding, not yet reviewed; read under the member's RLS (own company only). */
export async function listStagedPriceFiles(userDb: Db, companyId: string): Promise<StagedPriceFile[]> {
  const row = await userDb.from('company_onboarding').select('status').eq('company_id', companyId).maybeSingle();
  if (row.error) throw new Error('Kunde inte läsa prisfilerna.');
  if (row.data?.status !== 'applied') return [];
  const files = await userDb.from('company_onboarding_files').select('id,file_name,storage_path').eq('company_id', companyId).eq('kind', 'price_file').eq('status', 'staged').order('created_at');
  if (files.error) throw new Error('Kunde inte läsa prisfilerna.');
  return (files.data ?? []).map((f: { id: string; file_name: string; storage_path: string }) => ({ id: f.id, file_name: f.file_name, path: f.storage_path }));
}

/** After 'Spara prislista': marks the own company's staged price files as handled (status applied). */
export async function markPriceFilesHandled(userDb: Db, admin: Db, actor: string, companyId: string, ids: string[]) {
  const own = new Set((await listStagedPriceFiles(userDb, companyId)).map(f => f.id));
  const handled = ids.filter(id => own.has(id));
  if (!handled.length) return { handled: 0 };
  const saved = await admin.from('company_onboarding_files').update({ status: 'applied' }).eq('company_id', companyId).eq('kind', 'price_file').eq('status', 'staged').in('id', handled);
  if (saved.error) throw new Error('Prisfilen kunde inte markeras som granskad.');
  await audit(admin, companyId, actor, 'Prisfil från uppstarten granskad', { file_ids: handled });
  return { handled: handled.length };
}

/** Removes a staged onboarding price file under Inställningar > Priser (own company only, after applying). */
export async function removeStagedPriceFile(userDb: Db, admin: Db, actor: string, companyId: string, fileId: string) {
  const match = (await listStagedPriceFiles(userDb, companyId)).find(f => f.id === fileId);
  if (!match) throw new Error('Filen hittades inte.');
  const saved = await admin.from('company_onboarding_files').update({ status: 'removed' })
    .eq('company_id', companyId).eq('id', fileId).eq('kind', 'price_file').eq('status', 'staged').select('id');
  if (saved.error || !saved.data?.length) throw new Error('Prisfilen kunde inte tas bort.');
  await admin.storage.from(onboardingBucket('price_file')).remove([match.path]);
  await audit(admin, companyId, actor, 'Prisfil från uppstarten borttagen', { file_name: match.file_name });
}
