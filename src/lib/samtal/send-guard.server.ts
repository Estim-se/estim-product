// estim Samtal send block: is this thread CONFIRMED to come from Samtal? Only then can samtalTestSendBlocked stop
// the external send. Confirmed means the thread was created by Samtal (thread channel 'samtal', already read under
// the user's RLS) or holds a Samtal message. If the message lookup fails, an ordinary email or WhatsApp thread is
// sent as before and only an error code is logged.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';

export async function samtalThreadConfirmed(admin: SupabaseClient<Database>, companyId: string, threadId: string, threadChannel: string | null | undefined): Promise<boolean> {
  if (threadChannel === 'samtal') return true;
  try {
    const found = await admin.from('messages').select('id').eq('thread_id', threadId).eq('company_id', companyId).eq('channel', 'samtal').limit(1);
    if (found.error) { console.error('[samtal-send-guard]', JSON.stringify({ code: 'samtal_lookup_failed' })); return false; }
    return (found.data ?? []).length > 0;
  } catch {
    console.error('[samtal-send-guard]', JSON.stringify({ code: 'samtal_lookup_failed' }));
    return false;
  }
}
