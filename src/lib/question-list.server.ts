// Server read for the box "Frågor till kunden" (flag QUESTION_LIST, parts email and whatsapp). loadWorkspace calls it
// only while the flag is on for at least one channel here, so with the flag off nothing extra is read. The raw
// interpretation never leaves the server: only its question_list, parsed defensively, for threads in those channels.
import { threadChannel, type FeatureChannel } from '../../supabase/functions/_shared/feature-flag';
import { readQuestionList } from '../../supabase/functions/_shared/question-list';
import type { QuestionLists } from './question-list-box';

type ListRow = { id: string; channel: unknown; question_list: unknown };
type Reader = {
  from: (table: 'threads') => {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        not: (column: string, operator: string, value: null) => PromiseLike<{ data: unknown; error: unknown }>;
      };
    };
  };
};

export const QUESTION_LIST_COLUMNS = 'id,channel,question_list:interpretation->question_list';

/** Per thread id the list with at least one question, only for threads whose channel is in `channels`. Null on failure. */
export async function readQuestionLists(db: unknown, companyId: string, channels: readonly FeatureChannel[]): Promise<QuestionLists | null> {
  if (!channels.length) return null;
  try {
    const result = await (db as Reader)
      .from('threads')
      .select(QUESTION_LIST_COLUMNS)
      .eq('company_id', companyId)
      .not('interpretation->question_list', 'is', null);
    if (result.error) return null;
    const lists: QuestionLists = {};
    for (const row of (result.data ?? []) as ListRow[]) {
      const channel = threadChannel(row.channel);
      if (!channel || !channels.includes(channel)) continue;
      const list = readQuestionList(row.question_list);
      if (list.items.length) lists[row.id] = list;
    }
    return lists;
  } catch {
    return null;
  }
}
