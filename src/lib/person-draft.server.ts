// Server side of the waiting draft (flag PERSON_DRAFT_KEEP, parts email and whatsapp; docs/feature-flags.md, SQL
// docs/channels/person-draft-keep.sql). Every entry point checks the flag part first: off refuses before any read.
// A missing table or function (SQL not applied yet) means off: no holds, and "missing" for the actions, so the browser
// keeps today's behaviour.
import { requireFeaturePart, viewChannels, type FeaturesView } from './test-company.server';
import type { DraftHoldRow, HoldChoice } from './person-draft';
import type { FeatureChannel } from '../../supabase/functions/_shared/feature-flag';
import type { SupabaseClient } from '@supabase/supabase-js';

type Env = Record<string, string | undefined>;
type Db = SupabaseClient;

const MISSING = new Set(['42P01', 'PGRST205', '42883', 'PGRST202']);
const HOLD_COLUMNS = 'thread_id,person_text,by_person,held_at,ai_text,ai_warnings,ai_at';

/** The holds for loadWorkspace: only while PERSON_DRAFT_KEEP is on for a channel here; a failed read means none.
 * The rows are shaped here (a warning that is not a string is dropped) so the workspace stays serialisable. */
export async function readDraftHolds(db: unknown, companyId: string, features: FeaturesView | null, env: Env = process.env): Promise<DraftHoldRow[]> {
  if (!viewChannels(features, 'PERSON_DRAFT_KEEP', env).length) return [];
  try {
    const res = await (db as Db).from('draft_person_holds').select(HOLD_COLUMNS).eq('company_id', companyId);
    if (res.error) {
      if (!MISSING.has(res.error.code ?? '')) console.error('[person-draft] holds read failed', res.error.code ?? 'unknown');
      return [];
    }
    return (Array.isArray(res.data) ? res.data as DraftHoldRow[] : []).flatMap((h) => typeof h?.thread_id === 'string'
      ? [{ ...h, ai_warnings: Array.isArray(h.ai_warnings) ? h.ai_warnings.filter((w): w is string => typeof w === 'string') : [] }]
      : []);
  } catch {
    return [];
  }
}

export interface HoldInput { threadId: string; channel: FeatureChannel }
export type HoldOutcome = { ok: true } | { ok: false; reason: string };

/** The thread must be the caller's (RLS) and on the channel whose part was checked. */
async function threadOnChannel(db: Db, threadId: string, channel: FeatureChannel): Promise<boolean> {
  const row = await db.from('threads').select('channel').eq('id', threadId).maybeSingle();
  if (row.error || !row.data) return false;
  const stored = (row.data as { channel?: unknown }).channel;
  return (stored === 'wa' ? 'whatsapp' : stored) === channel;
}

async function call(db: Db, name: string, args: Record<string, unknown>): Promise<HoldOutcome> {
  const res = await db.rpc(name, args);
  if (res.error) return { ok: false, reason: MISSING.has(res.error.code ?? '') ? 'missing' : 'failed' };
  const out = res.data as { ok?: unknown; reason?: unknown } | null;
  return out?.ok === true ? { ok: true } : { ok: false, reason: typeof out?.reason === 'string' ? out.reason : 'failed' };
}

/** "Använd AI:s text" ('ai'), "Behåll min text" ('discard') or "Ta tillbaka min text" ('person'). */
export async function chooseDraftHoldFor(db: unknown, input: HoldInput & { keep: HoldChoice }, env: Env = process.env): Promise<HoldOutcome> {
  await requireFeaturePart(db, 'PERSON_DRAFT_KEEP', input.channel, env);
  if (!(await threadOnChannel(db as Db, input.threadId, input.channel))) return { ok: false, reason: 'invalid' };
  return call(db as Db, 'estim_draft_hold_choose', { tid: input.threadId, keep: input.keep });
}

/** Before "Försök igen" on a person's text: hold it so it can be taken back. */
export async function keepDraftHoldFor(db: unknown, input: HoldInput, env: Env = process.env): Promise<HoldOutcome> {
  await requireFeaturePart(db, 'PERSON_DRAFT_KEEP', input.channel, env);
  if (!(await threadOnChannel(db as Db, input.threadId, input.channel))) return { ok: false, reason: 'invalid' };
  return call(db as Db, 'estim_draft_hold_keep', { tid: input.threadId });
}
