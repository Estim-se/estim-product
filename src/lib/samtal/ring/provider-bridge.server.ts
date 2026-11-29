// estim Samtal (Ring estim): the provider-independent seam between a completed provider call and the Ring estim entry
// point. A telephony integration (Lynes or another, added after its real specification is known) delivers verified,
// normalised events through the existing provider framework (webhook security, durable event store, event folding);
// this module turns a READY folded call into a RingNote and hands it to ingestRingNote, the same entry point that
// Testsamtal uses today. There is NO public route here: no provider endpoint is exposed or enabled.
//
// What this seam does not assume (it is decided by the real integration, not invented here):
//   - whether the provider's account reference is authenticated: accountVerified must be asserted by the integration
//     from its own verified request; without it samtal_ring_resolve rejects the note as unverified;
//   - how recordings are fetched: only through recording-fetch.server.ts with the integration's policy (disabled by
//     default), or a transcript the provider delivers (validated by validateProviderTranscript).
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/samtal/db-types';
import { SAMTAL_AUDIO_TYPES } from '../call';
import { readiness, type CallState } from '../provider/events';
import { fetchRecording, type RecordingPolicy } from '../provider/recording-fetch.server';
import { ingestRingNote, type RingIngestResult, type RingNote } from './ingest.server';

export type RingProviderContext = {
  // Asserted by the integration from its own verified request only; never from payload fields alone.
  accountVerified: boolean;
  recordingPolicy: RecordingPolicy;
  recordingHeaders?: () => Promise<Record<string, string>>;
  now?: () => number;
  fetch?: typeof fetch;
};

const extensionOf = (contentType: string | undefined, url: string) => {
  const byType = Object.entries(SAMTAL_AUDIO_TYPES).find(([, type]) => type === (contentType ?? '').split(';')[0]?.trim())?.[0];
  const byName = (new URL(url).pathname.split('.').pop() ?? '').toLowerCase();
  return byType ?? (SAMTAL_AUDIO_TYPES[byName] ? byName : null);
};

// The RingNote for a folded provider call, or a structural reason why it cannot be received (yet).
export function ringNoteFromCall(state: CallState | null, ctx: RingProviderContext): { note: RingNote } | { wait: true } | { rejected: string } {
  const ready = readiness(state);
  if (ready === 'wait') return { wait: true };
  if (ready !== 'ready' || !state) return { rejected: ready };
  if (!state.account_ref) return { rejected: 'account_missing' };
  const rec = state.recording, extension = rec ? extensionOf(rec.content_type, rec.url) : null;
  if (!state.transcript && (!rec || !extension)) return { rejected: 'no_content' };
  return { note: {
    provider: state.provider, provider_call_id: state.provider_call_id,
    account_ref: state.account_ref, account_verified: ctx.accountVerified === true,
    started_at: state.started_at ?? new Date((ctx.now ?? Date.now)()).toISOString(), ended_at: state.ended_at, duration_seconds: state.duration_seconds,
    ...(state.transcript ? { transcript: state.transcript } : {}),
    audio: rec && extension ? { extension, open: async () => fetchRecording({ url: rec.url, expires_at: rec.expires_at, headers: await ctx.recordingHeaders?.() ?? {}, now: (ctx.now ?? Date.now)(), policy: ctx.recordingPolicy, fetch: ctx.fetch ?? fetch }) } : null,
  } };
}

export async function receiveRingFromProvider(db: SupabaseClient<Database>, state: CallState | null, ctx: RingProviderContext): Promise<RingIngestResult | { status: 'wait' }> {
  const r = ringNoteFromCall(state, ctx);
  if ('wait' in r) return { status: 'wait' };
  if ('rejected' in r) return { status: 'rejected', reason: r.rejected };
  return ingestRingNote(db, r.note);
}
