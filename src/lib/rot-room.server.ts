// Server side of ROT_ROOM (parts per thread channel, off by default; rules in src/lib/rot-room.ts and
// supabase/functions/_shared/rot-room.ts, SQL in docs/channels/rot-room.sql). Every entry point that may carry more
// than two owners or a room checks the flag for the thread's company and channel here first. While the flag is off
// nothing is read (no live part and TEST_COMPANY off), and a failed read counts as off.
import { featurePartsForCompany, threadChannel } from '../../supabase/functions/_shared/feature-flag';
import { ROT_ROOM_FLAG } from '../../supabase/functions/_shared/rot-room';
import { FEATURE_OFF_MESSAGE } from './test-company-rules';

type Env = Record<string, string | undefined>;
type ThreadReader = {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        eq: (column: string, value: string) => { maybeSingle: () => PromiseLike<{ data: unknown; error: unknown }> };
      };
    };
  };
};

/** Whether the flag covers a channel ("wa" is WhatsApp) in one company. No read while no part is left to the page. */
export async function rotRoomForChannel(db: unknown, companyId: string, storedChannel: unknown, env: Env = process.env): Promise<boolean> {
  const channel = threadChannel(storedChannel);
  if (!channel || !companyId) return false;
  const parts = await featurePartsForCompany((key) => env[key], db, companyId, ROT_ROOM_FLAG);
  return parts.includes(channel);
}

/** Whether the flag covers one thread: the flag's parts for the company first, then the thread's channel. */
export async function rotRoomForThread(db: unknown, companyId: string, threadId: string, env: Env = process.env): Promise<boolean> {
  if (!companyId || !threadId) return false;
  const parts = await featurePartsForCompany((key) => env[key], db, companyId, ROT_ROOM_FLAG);
  if (!parts.length) return false;
  try {
    const thread = await (db as ThreadReader).from('threads').select('channel').eq('id', threadId).eq('company_id', companyId).maybeSingle();
    if (thread.error || !thread.data) return false;
    const channel = threadChannel((thread.data as { channel?: unknown }).channel);
    return Boolean(channel && parts.includes(channel));
  } catch {
    return false;
  }
}

/** Refuses (the same message as every flag that is off) unless the flag covers the thread. */
export async function requireRotRoomForThread(db: unknown, companyId: string, threadId: string, env: Env = process.env): Promise<void> {
  if (!(await rotRoomForThread(db, companyId, threadId, env))) throw new Error(FEATURE_OFF_MESSAGE);
}
