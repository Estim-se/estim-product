// Links that open one conversation in Inkorgen (/inkorg?konversation=<id>), used by the inbox notice mails. Only a
// conversation already in the signed-in person's own workspace is opened; any other id is ignored. A signed-out
// visitor is remembered for 30 minutes in this tab, so the conversation opens after logging in.
import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useEstim } from './store-provider';
import { useWorkspace } from './workspace-provider';
import { requestPriceGapFocus } from './price-gap-focus';
import { markOpenFromHem } from './v2/open-from-hem';

const KEY = 'estim:open-conversation';
const REMEMBER_MS = 30 * 60_000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function conversationIdFrom(value: unknown): string | undefined {
  return typeof value === 'string' && ID.test(value) ? value.toLowerCase() : undefined;
}

export function rememberConversationLink(id: string, now = Date.now()) {
  try { sessionStorage.setItem(KEY, JSON.stringify({ id, at: now })); } catch { /* storage off: the link just opens Inkorgen */ }
}

/** The remembered conversation, once, if it is under 30 minutes old. */
export function takeConversationLink(now = Date.now()): string | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    sessionStorage.removeItem(KEY);
    const saved = JSON.parse(raw) as { id?: unknown; at?: unknown };
    const id = conversationIdFrom(saved.id);
    return id && typeof saved.at === 'number' && now - saved.at < REMEMBER_MS ? id : null;
  } catch {
    return null;
  }
}

/**
 * Opens the linked conversation once the workspace has it, then removes the id from the address. Returns false while
 * waiting, so Inkorgen mounts with the conversation already open (on a phone too).
 */
export function useConversationLink(id: string | undefined, price = false): boolean {
  const { state, actions } = useEstim();
  const workspace = useWorkspace();
  const navigate = useNavigate();
  const [done, setDone] = useState(!id);
  const inStore = !!id && state.threads.some(t => t.id === id);
  const inData = !!id && !!workspace.data?.threads.some(t => t.id === id);
  const loaded = !workspace.loading && !!workspace.data;

  // While the session is still being read the workspace is in its start state (demo, loading): that is not a reason
  // to give up, or a link opened in a new tab (every mail link) would always land in Inkorgen without its conversation.
  const giveUp = (!workspace.loading && workspace.mode !== 'real') || !!workspace.error;

  useEffect(() => {
    if (!id || done) return;
    if (!workspace.loading && !workspace.signedIn) { if (price) requestPriceGapFocus(id); rememberConversationLink(id); setDone(true); return; }
    if (inStore) { if (price) requestPriceGapFocus(id); actions.select(id); markOpenFromHem(); }
    else if (!giveUp && (!loaded || inData)) return; // the store has not caught up with the workspace yet
    setDone(true);
    void navigate({ to: '/inkorg', search: {}, replace: true });
  }, [id, price, done, workspace.loading, workspace.signedIn, inStore, inData, loaded, giveUp, actions, navigate]);

  // Never keep Inkorgen hidden for long: after 8 seconds it opens without the conversation.
  useEffect(() => {
    if (!id || done) return;
    const timer = setTimeout(() => setDone(true), 8_000);
    return () => clearTimeout(timer);
  }, [id, done]);

  return done;
}
