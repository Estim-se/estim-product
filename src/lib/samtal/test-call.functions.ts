// estim Samtal test mode (Testsamtal): register a manually entered customer call, or a Ring estim voice note (pasted
// text or an uploaded recording), through the real entry points, and run the real worker once. Offered to signed-in
// members of a pilot company (SAMTAL_PILOT_COMPANY_IDS). Nothing is sent to anyone: replies in Samtal threads are
// blocked from external delivery (test-mode.ts), and approvals only save.
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertBoundedInput } from '../input-limits';
import { asSamtal } from '@/lib/samtal/db-types';
import { samtalEnabled } from './flag';
import { SAMTAL_TEST_MAX_TEXT, SAMTAL_TEST_PROVIDER, samtalTestAllowed, transcriptSegments } from './test-mode';
import { SAMTAL_AUDIO_TYPES } from './call';

// Voice notes entered in the app use their own provider id; the identity is the signed-in employee (app_session).
export const RING_APP_PROVIDER = 'estim_app';
// An uploaded recording for a demonstration or test (the bucket itself allows 50 MB).
export const RING_TEST_MAX_AUDIO_BYTES = 20 * 1024 * 1024;

const schema = z.object({
  number_id: z.string().uuid(),
  customer_phone: z.string().trim().max(40),
  transcript: z.string().min(1).max(SAMTAL_TEST_MAX_TEXT),
}).strict();
const ringTextSchema = z.object({ transcript: z.string().min(1).max(SAMTAL_TEST_MAX_TEXT) }).strict();

// The user's own membership row (RLS), then the pilot configuration. Never an email or a hard-coded company.
async function access(context: { supabase: unknown; userId: string }) {
  const db = asSamtal(context.supabase);
  const m = await db.from('company_members').select('company_id').eq('user_id', context.userId).maybeSingle();
  const companyId = m.data?.company_id ?? null;
  return { db, allowed: samtalEnabled() && samtalTestAllowed(companyId), companyId, userId: context.userId };
}

// The real worker, once, restricted to pilot companies. Shared AI jobs start only through the existing handoff.
async function runWorkerOnce() {
  const { supabaseAdmin } = await import('@/lib/samtal/admin.server');
  const { samtalCompanyAllowed } = await import('@/lib/samtal/test-mode');
  const { runSamtalJobs } = await import('./process.server');
  const { selectSpeechToText } = await import('./stt-config.server');
  const { gatewaySamtalAi } = await import('./ai.server');
  const { gatewayRingAi } = await import('./ring/ai.server');
  const { gatewayAssignmentAi } = await import('./a10/assignment-ai.server');
  const { samtalInboxStep } = await import('./inbox.server');
  return runSamtalJobs(supabaseAdmin, { stt: selectSpeechToText(), ai: gatewaySamtalAi(), inbox: samtalInboxStep(), ringAi: gatewayRingAi(), assignmentAi: gatewayAssignmentAi(), companyAllowed: samtalCompanyAllowed });
}

export const getSamtalTestAccess = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const a = await access(context);
    if (!a.allowed) return { allowed: false as const, numbers: [], sttReady: false };
    const n = await a.db.from('samtal_numbers').select('id, user_id, active').eq('company_id', a.companyId!).eq('active', true);
    const ids = (n.data ?? []).map(r => r.user_id);
    const p = ids.length ? await a.db.from('profiles').select('id, display_name').in('id', ids) : { data: [] };
    const names = new Map((p.data ?? []).map(r => [r.id, r.display_name]));
    const { speechToTextReadiness } = await import('./stt-config.server');
    return { allowed: true as const, numbers: (n.data ?? []).map(r => ({ id: r.id, name: names.get(r.user_id) ?? 'Anställd' })), sttReady: speechToTextReadiness().ready };
  });

export const submitSamtalTestCall = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => { assertBoundedInput(raw); return schema.parse(raw); })
  .handler(async ({ data, context }) => {
    const a = await access(context);
    if (!a.allowed) throw new Error('Testsamtal är inte tillgängligt för ditt konto.');
    // The receiving number is read under the user's RLS, so it can only be one of the company's own numbers.
    const num = await a.db.from('samtal_numbers').select('phone_e164').eq('id', data.number_id).eq('company_id', a.companyId!).eq('active', true).maybeSingle();
    if (num.error || !num.data) throw new Error('Numret hittades inte.');
    const segments = transcriptSegments(data.transcript);
    if (!segments.length) throw new Error('Klistra in samtalet.');
    const { standardCall } = await import('./call');
    const id = `test-${crypto.randomUUID()}`;
    const ended = new Date(), started = new Date(ended.getTime() - segments.length * 6000);
    let call;
    try {
      call = standardCall({
        provider: SAMTAL_TEST_PROVIDER, provider_call_id: id, to_phone: num.data.phone_e164, from_phone: data.customer_phone || null,
        started_at: started.toISOString(), ended_at: ended.toISOString(),
        transcript: { provider: SAMTAL_TEST_PROVIDER, provider_call_id: id, complete: true, language: 'sv', model: 'manuell', segments },
      });
    } catch { throw new Error('Kontrollera telefonnumret.'); }
    const { supabaseAdmin } = await import('@/lib/samtal/admin.server');
    const { ingestCall } = await import('./ingest.server');
    const adapter = { id: SAMTAL_TEST_PROVIDER, receive: async () => ({ calls: [], rejected: [] }), openAudio: async () => { throw new Error('audio_unavailable'); } };
    const r = await ingestCall(supabaseAdmin, adapter, call);
    if (r.status !== 'registered') return { status: r.status, processed: [] as string[] };
    const run = await runWorkerOnce();
    return { status: r.status, callId: r.callId, processed: run.results };
  });

const RING_REFUSED: Record<string, string> = {
  disabled: 'estim Samtal är inte aktiverat.', backpressure: 'Många anteckningar väntar redan. Försök igen om en stund.', retry: 'Försök igen om en stund.',
  duplicate: 'Anteckningen är redan mottagen.', no_content: 'Anteckningen saknar innehåll.', not_member: 'Du hör inte till företaget.',
};
const ringAnswer = async (r: { status: string; reason?: string; callId?: string }) => {
  if (r.status !== 'registered') return { status: r.status, message: RING_REFUSED[r.reason ?? r.status] ?? 'Röstanteckningen togs inte emot.', processed: [] as string[] };
  const run = await runWorkerOnce();
  return { status: r.status, callId: r.callId, message: null, processed: run.results };
};

// Ring estim – röstanteckning, pasted text: one line per passage, through the real ingestRingNote.
export const submitRingTestNote = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => { assertBoundedInput(raw); return ringTextSchema.parse(raw); })
  .handler(async ({ data, context }) => {
    const a = await access(context);
    if (!a.allowed) throw new Error('Testsamtal är inte tillgängligt för ditt konto.');
    const segments = transcriptSegments(data.transcript);
    if (!segments.length) throw new Error('Klistra in röstanteckningen.');
    const id = `app-${crypto.randomUUID()}`, ended = new Date(), started = new Date(ended.getTime() - segments.length * 6000);
    const { supabaseAdmin } = await import('@/lib/samtal/admin.server');
    const { ingestRingNote } = await import('./ring/ingest.server');
    const r = await ingestRingNote(supabaseAdmin, {
      provider: RING_APP_PROVIDER, provider_call_id: id, account_ref: '', account_verified: false,
      identity: { kind: 'app_session', user_id: a.userId, company_id: a.companyId! },
      started_at: started.toISOString(), ended_at: ended.toISOString(), duration_seconds: segments.length * 6,
      transcript: { provider: RING_APP_PROVIDER, provider_call_id: id, complete: true, language: 'sv', model: 'manuell', segments },
    });
    return ringAnswer(r as { status: string; reason?: string; callId?: string });
  });

// Ring estim – röstanteckning, uploaded recording: private storage through the same entry point; transcribed by the
// configured speech-to-text service. Without one the upload is refused with a clear message (nothing synthetic).
export const submitRingTestAudio = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((raw: unknown) => {
    if (!(raw instanceof FormData)) throw new Error('Välj en ljudfil.');
    const file = raw.get('file');
    if (!(file instanceof Blob) || file.size === 0) throw new Error('Välj en ljudfil.');
    if (file.size > RING_TEST_MAX_AUDIO_BYTES) throw new Error('Ljudfilen är större än 20 MB.');
    const name = file instanceof File ? file.name : '';
    const extension = (name.split('.').pop() ?? '').toLowerCase();
    if (!SAMTAL_AUDIO_TYPES[extension]) throw new Error('Filtypen stöds inte. Använd mp3, m4a, mp4, wav, ogg, webm, flac eller aac.');
    return { file, extension };
  })
  .handler(async ({ data, context }) => {
    const a = await access(context);
    if (!a.allowed) throw new Error('Testsamtal är inte tillgängligt för ditt konto.');
    const { speechToTextReadiness } = await import('./stt-config.server');
    if (!speechToTextReadiness().ready) throw new Error('Tal till text är inte konfigurerat (BERGET_API_KEY saknas). Klistra in röstanteckningen som text i stället.');
    const bytes = new Uint8Array(await data.file.arrayBuffer());
    const id = `app-${crypto.randomUUID()}`, now = new Date();
    const { supabaseAdmin } = await import('@/lib/samtal/admin.server');
    const { ingestRingNote } = await import('./ring/ingest.server');
    const r = await ingestRingNote(supabaseAdmin, {
      provider: RING_APP_PROVIDER, provider_call_id: id, account_ref: '', account_verified: false,
      identity: { kind: 'app_session', user_id: a.userId, company_id: a.companyId! },
      started_at: now.toISOString(), ended_at: null, duration_seconds: null,
      audio: { extension: data.extension, open: async () => ({ bytes, contentType: SAMTAL_AUDIO_TYPES[data.extension]!, extension: data.extension }) },
    });
    return ringAnswer(r as { status: string; reason?: string; callId?: string });
  });
