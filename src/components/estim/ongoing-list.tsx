import { useState } from 'react';
import { useServerFn } from '@tanstack/react-start';
import { useMutation } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { ONGOING_TEXT, ongoingItems, type OngoingGroup, type OngoingMessage } from '@/lib/ongoing';
import { closeOngoing } from '@/lib/ongoing.functions';
import { threadChannel } from '../../../supabase/functions/_shared/feature-flag';
import { useWorkspace } from './workspace-provider';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ORDER: OngoingGroup[] = ['du', 'kund', 'bokat'];

/** ONGOING_LIST: the points a conversation waits for. Read-only apart from a person's tick; nothing is sent or drafted. */
export function useOngoing(channel: string, asks: readonly string[], msgs: readonly OngoingMessage[], steps: readonly string[] = []) {
  const workspace = useWorkspace();
  const stored = workspace.data?.ongoingClosed ?? null;
  // A tick shows at once; the refreshed workspace then carries it.
  const [ticked, setTicked] = useState<string[]>([]);
  const items = ongoingItems({ asks, msgs, steps, closed: [...(stored?.closed ?? []), ...ticked] });
  const call = useServerFn(closeOngoing);
  const mutation = useMutation({ mutationFn: (input: Parameters<typeof call>[0]) => call(input) });
  const part = threadChannel(channel);
  const close = (key: string) => {
    const at = key.lastIndexOf(':');
    const messageId = key.slice(0, at), item = key.slice(at + 1);
    if (!part || !UUID.test(messageId)) return;
    mutation.mutate({ data: { messageId, item, channel: part } }, { onSuccess: async out => {
      if (!out.ok) return;
      setTicked(t => [...t, key]);
      await workspace.refresh?.();
    } });
  };
  return { items, canClose: stored?.canClose === true && Boolean(part), busy: mutation.isPending, close };
}

export function OngoingList({ channel, asks, msgs, steps = [] }: { channel: string; asks: readonly string[]; msgs: readonly OngoingMessage[]; steps?: readonly string[] }) {
  const { items, canClose, busy, close } = useOngoing(channel, asks, msgs, steps);
  if (!items.length) return null;
  return <div className="ongoing">{ORDER.map(group => {
    const rows = items.filter(i => i.group === group);
    if (!rows.length) return null;
    return <section key={group} aria-label={ONGOING_TEXT.groups[group]}>
      <p className="ongoing-group">{ONGOING_TEXT.groups[group]}</p>
      <ul className="v2-ib-asks">{rows.map((row, i) => <li key={row.key ?? `ask-${i}`}>
        {row.key && canClose
          ? <button type="button" className="ongoing-tick" disabled={busy} aria-label={ONGOING_TEXT.close(row.text)} title="Markera som klar" onClick={() => close(row.key ?? '')}><Check aria-hidden="true" /></button>
          : <span className="v2-ib-ring" aria-hidden="true" />}
        <span>{row.text}{row.maybeDone && <span className="ongoing-maybe"> · {ONGOING_TEXT.maybeDone}</span>}</span>
      </li>)}</ul>
    </section>;
  })}</div>;
}
