// LAZY_INBOX: a view that shows a conversation's whole history (thread view, quote conversation, drawer history)
// marks it open, so the workspace reads its messages, quote versions and events and keeps them current while open.
// A no-op outside lazy mode, in demo mode and without a workspace provider (isolated component tests).
import { useContext, useEffect } from 'react';
import { WorkspaceContext } from './workspace-context';

/** Marks the conversation open while mounted; true once its full history is in the workspace. */
export function useThreadHistory(threadId: string | null | undefined): boolean {
  const workspace = useContext(WorkspaceContext);
  const open = workspace?.openThreadHistory;
  const real = workspace?.mode === 'real';
  useEffect(() => {
    if (!threadId || !real || !open) return;
    return open(threadId);
  }, [threadId, real, open]);
  return !threadId || !real || !workspace?.threadHistoryLoaded || workspace.threadHistoryLoaded(threadId);
}
