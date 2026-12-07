import type { ReactNode } from 'react';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { Button } from '@/components/ui/button';
import { AUTO_REPLY_TEXTS, canSetThreadAutoReply } from '@/lib/channel-autoreply';
import { getThreadChannelAutoReply, setThreadChannelAutoReply } from '@/lib/channel-autoreply-thread.functions';
import { useWorkspace } from './workspace-provider';
import { useEstim } from './store-provider';

/** Flag-off renders the existing control; enabled mode shares server-enforced owner rules. */
export function ChannelAutoReplyToggle({ threadId, supported, fallback }: { threadId: string; supported: boolean; fallback: ReactNode }) {
  const workspace = useWorkspace();
  const { actions } = useEstim();
  const read = useServerFn(getThreadChannelAutoReply);
  const save = useServerFn(setThreadChannelAutoReply);
  const [busy, setBusy] = useState(false);
  const status = useQuery({ queryKey: ['thread-channel-autoreply', workspace.data?.company?.id, threadId], queryFn: () => read({ data: { threadId } }), enabled: workspace.mode === 'real' && supported, retry: false, staleTime: 0, refetchInterval: 30_000 });
  if (!supported || workspace.mode !== 'real' || status.data?.enabled === false) return fallback;
  const current = status.data?.enabled ? status.data : null;
  const allowed = current ? canSetThreadAutoReply(!current.active, current.mode, current.isOwner) : false;
  const toggle = async () => {
    if (!current || busy) return;
    if (!allowed) { actions.toast(AUTO_REPLY_TEXTS.askOwner); return; }
    setBusy(true);
    try {
      await save({ data: { threadId, active: !current.active } });
      await Promise.all([status.refetch(), workspace.refresh()]);
      actions.toast(current.active ? 'AI skriver utkast, du skickar' : 'Autosvar är på för konversationen.');
    } catch (error) {
      actions.toast(error instanceof Error ? error.message : 'Autosvaret kunde inte sparas.');
    } finally { setBusy(false); }
  };
  return <span className="inline-flex flex-col gap-1"><Button variant="prototype" className="apt" role="switch" aria-checked={current?.active ?? false}
    disabled={!allowed || busy || !current} aria-disabled={!allowed || busy} title={!allowed && current ? AUTO_REPLY_TEXTS.askOwner : undefined}
    onClick={() => { void toggle(); }}>
    <span className={`toggle ${current?.active ? 'on' : ''} ${!allowed ? 'opacity-50' : ''}`} />AI svarar själv
  </Button>{!allowed && current && <span className="small muted">{AUTO_REPLY_TEXTS.askOwner}</span>}</span>;
}