// Send with warnings (flag SEND_WITH_WARNINGS, parts email and whatsapp): the person's send. With the part on for the
// thread's channel the draft goes through estim_prepare_send_reviewed (docs/channels/send-with-warnings.sql), which
// lets a signed-in person approve a draft that waits for review. That function is not granted to the service role,
// and the functions that reserve an automatic send are unchanged, so the AI still never sends such a reply itself.
// With the part off, or until that SQL is applied, the send is today's: estim_prepare_send, which refuses the draft.
import { threadChannel } from '../../supabase/functions/_shared/feature-flag';
import { featurePartsForCompany } from './test-company.server';

/** What estim_prepare_send answers (as the Supabase client's own type): the new message's id, or an error. */
export type PrepareSend = { data: string; error: null } | { data: null; error: { code?: string; message: string } };
type Rpc = (name: string, args: { tid: string }) => Promise<PrepareSend>;
type Env = Record<string, string | undefined>;

/** The SQL is not applied yet: PGRST202 (no function by that name) or 42883 (undefined function). */
export function missingSendFunction(error: PrepareSend['error']): boolean {
  return Boolean(error) && (error?.code === 'PGRST202' || error?.code === '42883');
}

/**
 * Prepares a person's send of a thread's draft and answers with the new message's id, as estim_prepare_send does.
 * With SEND_WITH_WARNINGS on for the thread's channel it tries the reviewed send first and falls back to the ordinary
 * one only when that SQL is missing. With the part off it makes today's one call and no extra read.
 */
export async function preparePersonSend(db: unknown, companyId: string, threadId: string, channel: unknown, env: Env = process.env): Promise<PrepareSend> {
  const client = db as { rpc?: Rpc };
  const ordinary = () => client.rpc
    ? client.rpc('estim_prepare_send', { tid: threadId })
    : Promise.resolve({ data: null, error: { message: 'No database client' } });
  const part = threadChannel(channel);
  if (!client.rpc || part === null) return ordinary();
  const parts = await featurePartsForCompany(db, companyId, 'SEND_WITH_WARNINGS', env);
  if (!parts.includes(part)) return ordinary();
  const reviewed = await client.rpc('estim_prepare_send_reviewed', { tid: threadId });
  return missingSendFunction(reviewed.error) ? ordinary() : reviewed;
}
