import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter, useNavigate, useRouterState } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { loadWorkspace, mutateWorkspace, type WorkspaceData } from "@/lib/real.functions";
import { getOlderMessages, getThreadHistory } from "@/lib/thread-history.functions";
import { mergeThreadHistory } from "@/lib/thread-history";
import { createThreadHistoryCache, type HistoryInfo } from "@/lib/thread-history-cache";
import { createRealStore } from "@/lib/real-store";
import type { RealMutation } from "@/lib/real.schemas";
import { parseMutation } from "@/lib/real.schemas";
import { WorkspaceContext } from "./workspace-context";
import { useSupportCompany } from "./support/use-support-company";
import { supportCompany } from "@/lib/support/support-session";
import { interpretRequest, writeReply } from "@/lib/ai-client";
import { sendMessage } from "@/lib/channel.functions";
import { keepDraftHold } from "@/lib/person-draft.functions";
import { companyRemoval, isSessionRecovery } from "@/lib/auth-events";
import { REMOVED_NOTICE, SIGNED_OUT_NOTICE, setSignOutNotice } from "@/lib/auth-notice";
import {
  CASES_REALTIME_TABLES,
  createRealtimeRefreshScheduler,
  pollIntervalMs,
  REALTIME_TABLES,
  realtimeLiveAfter,
  shouldSubscribeToCasesRealtime,
  shouldSubscribeToRealtime,
} from "@/lib/realtime-refresh";
import { featurePartVisible } from "@/lib/feature-flag";
import { FEATURE_FLAGS } from "../../../supabase/functions/_shared/feature-flag";
import {
  createWorkspaceVersionGate,
  readWorkspaceVersion,
  scheduledWorkspacePoll,
  workspaceVersionEnabled,
  type VersionRpcClient,
} from "@/lib/workspace-version";
export { useWorkspace } from "./workspace-context";

/**
 * Exact snapshot signature: an unchanged background poll skips the React update, and any changed field
 * (delivery status, channel number, document name, quote version) still updates the workspace.
 */
function workspaceFingerprint(d: WorkspaceData): string {
  return JSON.stringify(d);
}
/** Time-derived thread state (AI fallback after 90 s, WhatsApp 24 h window) is recomputed at least this often. */
const REHYDRATE_MS = 60_000;
/** Pending draft saves get this long to finish before sign-out continues. */
const SIGN_OUT_FLUSH_MS = 3_000;

/** Isolated child so pathname changes update document.title without re-rendering WorkspaceProvider. */
function CompanyDocumentTitle({ companyName }: { companyName: string | null }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => {
    if (!companyName) return;
    const previous = document.title;
    document.title = previous.replace(/Volt Vision(?: AB)?/g, companyName);
    const tags = Array.from(
      document.querySelectorAll<HTMLMetaElement>(
        'meta[name="description"],meta[property="og:title"],meta[property="og:description"]',
      ),
    ).filter((tag) => tag.content.includes("Volt Vision"));
    const originals = tags.map((tag) => tag.content);
    tags.forEach((tag) => {
      tag.content = tag.content.replace(/Volt Vision(?: AB)?/g, companyName);
    });
    return () => {
      document.title = previous;
      tags.forEach((tag, i) => {
        tag.content = originals[i] ?? "";
      });
    };
  }, [companyName, pathname]);
  return null;
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [realStore] = useState(createRealStore);
  const [mode, setMode] = useState<"demo" | "real">("demo");
  const [signedIn, setSignedIn] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [data, setData] = useState<WorkspaceData | null>(null);
  const identityEpoch = useRef(0);
  const lastFingerprint = useRef("");
  const hasDataRef = useRef(false);
  const lastHydrate = useRef(0);
  // Last snapshot handed to the store, so a poll skipped by the version check can still rehydrate time-derived state.
  const lastData = useRef<WorkspaceData | null>(null);
  // The user whose workspace is loaded; a SIGNED_IN event for the same user is a session recovery, not a sign-in.
  const sessionUser = useRef<string | null>(null);
  // The user whose last workspace read had a company; a later read for the same user without one means removal.
  const companyUser = useRef<string | null>(null);
  // Set by an effect below so refresh keeps its dependencies; signs a removed person out locally.
  const onRemoved = useRef<() => void>(() => {});
  const read = useServerFn(loadWorkspace);
  const readHistory = useServerFn(getThreadHistory);
  const readOlder = useServerFn(getOlderMessages);
  // LAZY_INBOX: opened conversations' histories, page by page (src/lib/thread-history-cache.ts), merged into every
  // snapshot (src/lib/thread-history.ts). A change re-reads only the open conversations' newest pages.
  const [historyTick, setHistoryTick] = useState(0);
  const republish = useRef<() => void>(() => {});
  const [historyCache] = useState(() =>
    createThreadHistoryCache(
      {
        readNewest: (threadId) => readHistory({ data: { threadId } }),
        readOlder: (threadId, before) => readOlder({ data: { threadId, before } }),
      },
      () => republish.current(),
    ),
  );
  const write = useServerFn(mutateWorkspace);
  const send = useServerFn(sendMessage);
  const holdDraft = useServerFn(keepDraftHold);
  const router = useRouter();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // Admin Support Mode: while this tab has a customer company open, the admin's own workspace is neither read nor
  // kept current (support-provider.tsx feeds the pages instead); it is read again when support mode ends.
  const supportOpen = useSupportCompany() !== null;
  const refresh = useCallback(
    async (opts?: { force?: boolean }) => {
      if (supportCompany()) return undefined;
      const epoch = identityEpoch.current;
      const readUser = sessionUser.current;
      const next = await read();
      if (epoch !== identityEpoch.current) return undefined;
      const removal = companyRemoval(
        readUser,
        sessionUser.current,
        companyUser.current,
        Boolean(next.company),
        next.platform,
      );
      companyUser.current = removal.companyUser;
      if (removal.removed) {
        onRemoved.current();
        return undefined;
      }
      setError("");
      const fp = workspaceFingerprint(next);
      if (
        !opts?.force &&
        hasDataRef.current &&
        fp === lastFingerprint.current &&
        Date.now() - lastHydrate.current < REHYDRATE_MS
      ) {
        return next;
      }
      lastFingerprint.current = fp;
      hasDataRef.current = true;
      lastHydrate.current = Date.now();
      lastData.current = next;
      const merged = mergeThreadHistory(next, historyCache.histories());
      setData(merged);
      realStore.hydrate(merged);
      // Something changed: the open conversations read their newest page again; closed ones when reopened.
      if (next.lazy) historyCache.changed(fp);
      return next;
    },
    [read, realStore, historyCache],
  );

  // A history page arrived (or a page read started/ended): publish the last snapshot with the histories merged in.
  republish.current = () => {
    setHistoryTick((n) => n + 1);
    const snapshot = lastData.current;
    if (!snapshot?.lazy) return;
    const merged = mergeThreadHistory(snapshot, historyCache.histories());
    setData(merged);
    realStore.hydrate(merged);
  };
  const openThreadHistory = useCallback(
    (threadId: string) => {
      if (!lastData.current?.lazy) return () => {};
      return historyCache.open(threadId, lastFingerprint.current);
    },
    [historyCache],
  );
  const threadHistoryInfo = useCallback(
    // historyTick changes when a page read starts or ends, which changes the answer without changing data.
    (threadId: string): HistoryInfo =>
      data?.lazy && historyTick >= 0
        ? historyCache.info(threadId)
        : { loaded: true, hasOlder: false, oldest: null, loadingOlder: false },
    [data, historyCache, historyTick],
  );
  const threadHistoryLoaded = useCallback((threadId: string) => threadHistoryInfo(threadId).loaded, [threadHistoryInfo]);
  const loadOlderMessages = useCallback((threadId: string) => historyCache.loadOlder(threadId), [historyCache]);

  const mutate = useCallback(
    async (input: RealMutation) => write({ data: parseMutation(input) }),
    [write],
  );

  // No dependency list: realStore.clear() (sign-out, logged-out start) drops the connection, and the
  // re-render that follows must reconnect it before the next sign-in writes anything.
  useEffect(() => {
    realStore.connect(mutate, async () => {
      await refresh({ force: true });
    });
    realStore.connectAi({ interpret: interpretRequest, write: writeReply });
    realStore.connectDelivery((id) => send({ data: { id } }));
    realStore.connectDraftHold((id, channel) => holdDraft({ data: { threadId: id, channel } }));
  });

  // Debounced draft edits are saved when the tab is hidden or closed.
  useEffect(() => {
    if (mode !== "real" || !signedIn) return;
    const save = () => void realStore.flush().catch(() => {});
    const onVisibility = () => {
      if (document.visibilityState === "hidden") save();
    };
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [mode, signedIn, realStore]);

  useEffect(() => {
    let alive = true;
    let generation = 0;
    function signedOutState() {
      sessionUser.current = null;
      companyUser.current = null;
      hasDataRef.current = false;
      lastData.current = null;
      lastFingerprint.current = "";
      setSignedIn(false);
      setMode("demo");
      setData(null);
      realStore.clear();
      setLoading(false);
    }
    async function resolve(initialBoot: boolean) {
      const own = ++generation;
      // Avoid blanking the whole screen on background auth refreshes once workspace data is loaded.
      if (initialBoot || !hasDataRef.current) setLoading(true);
      setError("");
      const { data: sessionData, error: authError } = await supabase.auth.getSession();
      if (!alive || generation !== own) return;
      if (!sessionData.session?.user || authError) {
        signedOutState();
        return;
      }
      sessionUser.current = sessionData.session.user.id;
      setSignedIn(true);
      setMode("real");
      try {
        await refresh({ force: initialBoot });
      } catch {
        // getSession only reads the local session; a revoked one is confirmed with the server.
        const { data: verified, error: verifyError } = await supabase.auth.getUser();
        if (!alive || generation !== own) return;
        // A network failure (AuthRetryableFetchError) keeps the session; a rejected one signs out locally.
        if (!verified.user && verifyError?.name !== "AuthRetryableFetchError") {
          signedOutState();
          void supabase.auth.signOut({ scope: "local" });
          return;
        }
        if (alive) setError("Kunde inte läsa företaget. Försök igen.");
      }
      if (alive && generation === own) setLoading(false);
    }
    void resolve(true);
    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
      if (event !== "SIGNED_IN" && event !== "SIGNED_OUT" && event !== "USER_UPDATED") return;
      // supabase-js re-emits SIGNED_IN for the same user whenever the tab regains focus. The visibility catch-up
      // poll and react-query's focus refetch already refresh then, so a second read and a full invalidate are skipped.
      if (isSessionRecovery(event, session?.user.id, sessionUser.current)) return;
      if (event === "SIGNED_OUT") {
        sessionUser.current = null;
        companyUser.current = null;
        generation++;
        identityEpoch.current++;
        historyCache.clear();
        hasDataRef.current = false;
        lastData.current = null;
        lastFingerprint.current = "";
        setSignedIn(false);
        setMode("demo");
        setData(null);
        realStore.clear();
        queryClient.clear();
      } else {
        setTimeout(() => void resolve(false), 0);
        void queryClient.invalidateQueries();
      }
      void router.invalidate();
    });
    return () => {
      alive = false;
      listener.subscription.unsubscribe();
    };
  }, [realStore, refresh, queryClient, router, historyCache]);

  // Removed from the company: clear caches and sign out on this device only, then show why on the sign-in page.
  useEffect(() => {
    onRemoved.current = () => {
      identityEpoch.current++;
      historyCache.clear();
      hasDataRef.current = false;
      lastData.current = null;
      lastFingerprint.current = "";
      setSignOutNotice(REMOVED_NOTICE);
      void (async () => {
        await queryClient.cancelQueries();
        queryClient.clear();
        await supabase.auth.signOut({ scope: "local" });
        realStore.clear();
        setData(null);
        setSignedIn(false);
        setMode("demo");
        await navigate({ to: "/auth", replace: true });
      })();
    };
  });

  // A background read answered "Logga in igen." (session ended elsewhere): confirm with the server like resolve()
  // does, and sign out locally only when the session is really gone. A network failure keeps the session.
  const confirming = useRef(false);
  const confirmSession = useCallback(async () => {
    if (confirming.current) return;
    confirming.current = true;
    try {
      const { data: local } = await supabase.auth.getSession();
      if (!local.session) return;
      const { data: verified, error: verifyError } = await supabase.auth.getUser();
      if (verified.user || verifyError?.name === "AuthRetryableFetchError") return;
      setSignOutNotice(SIGNED_OUT_NOTICE);
      // SIGNED_OUT from this call clears the workspace and caches through the listener above.
      await supabase.auth.signOut({ scope: "local" });
      await navigate({ to: "/auth", replace: true });
    } finally {
      confirming.current = false;
    }
  }, [navigate]);

  // One workspace read at a time: a realtime event during a read reruns once afterwards, so an older snapshot
  // never overwrites a newer one.
  // Resolves true when the read succeeded (the version check below remembers only successful reads).
  const reading = useRef<Promise<boolean> | null>(null);
  const readAgain = useRef(false);
  const serialRefresh = useCallback(
    (force: boolean): Promise<boolean> => {
      if (reading.current) {
        readAgain.current = true;
        return reading.current;
      }
      const run = refresh({ force })
        .then(() => true)
        .catch((e: unknown) => {
          if (e instanceof Error && e.message === "Logga in igen.") void confirmSession();
          return false;
        })
        .finally(() => {
          reading.current = null;
          if (readAgain.current) {
            readAgain.current = false;
            void serialRefresh(false);
          }
        });
      reading.current = run;
      return run;
    },
    [refresh, confirmSession],
  );

  // Realtime (flag VITE_INBOX_REALTIME, off by default) only slows polling once the channel reports SUBSCRIBED;
  // until then, and after any channel error, polling runs as below without it.
  const companyId = data?.company?.id;
  const realtimeFlag = import.meta.env["VITE_INBOX_REALTIME"];
  const [realtimeLive, setRealtimeLive] = useState(false);
  useEffect(() => {
    if (supportOpen || !shouldSubscribeToRealtime(realtimeFlag, mode, signedIn, companyId)) return;
    const scheduler = createRealtimeRefreshScheduler(() => {
      void serialRefresh(false);
    });
    const channel = supabase.channel(`workspace:${companyId}`);
    for (const table of REALTIME_TABLES) {
      channel.on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table,
          filter: table === "companies" ? `id=eq.${companyId}` : `company_id=eq.${companyId}`,
        },
        () => scheduler.schedule(),
      );
    }
    channel.subscribe((status) => setRealtimeLive((live) => realtimeLiveAfter(live, status)));
    return () => {
      setRealtimeLive(false);
      scheduler.cancel();
      void supabase.removeChannel(channel);
    };
  }, [mode, signedIn, companyId, realtimeFlag, serialRefresh, supportOpen]);

  // Cases realtime (flags VITE_INBOX_REALTIME and CASES): separate channel so the main workspace channel still
  // reaches SUBSCRIBED even before docs/realtime/cases-publication.sql is applied, and CASES off adds no channel.
  const casesRealtimeOn = FEATURE_FLAGS.CASES.parts.some((part) => featurePartVisible({ data }, "CASES", part));
  useEffect(() => {
    if (supportOpen || !shouldSubscribeToCasesRealtime(realtimeFlag, mode, signedIn, companyId, casesRealtimeOn)) return;
    const scheduler = createRealtimeRefreshScheduler(() => {
      void serialRefresh(false);
    });
    const channel = supabase.channel(`workspace-cases:${companyId}`);
    for (const table of CASES_REALTIME_TABLES) {
      channel.on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table,
          filter: `company_id=eq.${companyId}`,
        },
        () => scheduler.schedule(),
      );
    }
    channel.subscribe();
    return () => {
      scheduler.cancel();
      void supabase.removeChannel(channel);
    };
  }, [mode, signedIn, companyId, realtimeFlag, casesRealtimeOn, serialRefresh, supportOpen]);

  // Cheap poll (flag VITE_WORKSPACE_VERSION, off by default): a scheduled poll first reads the workspace
  // fingerprint under the user's own session and skips the full read when nothing changed. Explicit refreshes after
  // mutations and realtime refreshes call refresh/serialRefresh directly and always read in full.
  const versionFlag = import.meta.env["VITE_WORKSPACE_VERSION"];
  const [versionGate] = useState(() =>
    createWorkspaceVersionGate({
      fetchVersion: () => readWorkspaceVersion(supabase as unknown as VersionRpcClient),
    }),
  );
  const scheduledRefresh = useCallback(
    (force: boolean) =>
      scheduledWorkspacePoll({
        enabled: workspaceVersionEnabled(versionFlag),
        gate: versionGate,
        scope: `${identityEpoch.current}:${sessionUser.current ?? ""}`,
        load: () => serialRefresh(force),
        // Nothing changed on the server: rehydrate the last snapshot whenever the full read would have (every poll
        // while analysing, else after REHYDRATE_MS), so time-derived thread state stays as current as before.
        onSkip: () => {
          const snapshot = lastData.current;
          if (!snapshot || !hasDataRef.current) return;
          if (!force && Date.now() - lastHydrate.current < REHYDRATE_MS) return;
          lastHydrate.current = Date.now();
          realStore.hydrate(mergeThreadHistory(snapshot, historyCache.histories()));
        },
      }),
    [versionFlag, versionGate, serialRefresh, realStore, historyCache],
  );

  // Poll while visible (4 s during AI analysis, 10 s idle). A hidden tab keeps polling every 30 s so unread counts
  // still update, and catches up at once when it becomes visible again. With live realtime, polling is a slow
  // safety net (5 s / 30 s) and a hidden tab relies on events.
  const analysing = useSyncAnalysing(realStore);
  useEffect(() => {
    if (mode !== "real" || !signedIn || supportOpen) return;
    let lastPoll = Date.now();
    const poll = () => {
      if (reading.current) return;
      lastPoll = Date.now();
      void scheduledRefresh(analysing);
    };
    const timer = setInterval(
      () => {
        const hidden = typeof document !== "undefined" && document.visibilityState !== "visible";
        if (!hidden) poll();
        else if (!realtimeLive && Date.now() - lastPoll >= 30_000) poll();
      },
      pollIntervalMs(realtimeLive, analysing),
    );
    const onVisibility = () => {
      if (document.visibilityState === "visible") poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [mode, analysing, signedIn, realtimeLive, scheduledRefresh, supportOpen]);

  const signOut = useCallback(async () => {
    await Promise.race([
      realStore.flush().catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, SIGN_OUT_FLUSH_MS)),
    ]);
    identityEpoch.current++;
    historyCache.clear();
    hasDataRef.current = false;
    lastData.current = null;
    lastFingerprint.current = "";
    companyUser.current = null;
    await queryClient.cancelQueries();
    queryClient.clear();
    await supabase.auth.signOut();
    realStore.clear();
    setData(null);
    setSignedIn(false);
    setMode("demo");
    await navigate({ to: "/auth", replace: true });
  }, [queryClient, realStore, navigate, historyCache]);

  const value = useMemo(
    () => ({
      mode,
      setMode,
      signedIn,
      loading,
      error,
      data,
      realStore,
      refresh,
      mutate,
      signOut,
      openThreadHistory,
      threadHistoryLoaded,
      threadHistoryInfo,
      loadOlderMessages,
    }),
    [mode, signedIn, loading, error, data, realStore, refresh, mutate, signOut, openThreadHistory, threadHistoryLoaded, threadHistoryInfo, loadOlderMessages],
  );

  return (
    <WorkspaceContext.Provider value={value}>
      <CompanyDocumentTitle companyName={mode === "real" && !supportOpen ? (data?.company?.name ?? null) : null} />
      {children}
    </WorkspaceContext.Provider>
  );
}

function useSyncAnalysing(store: ReturnType<typeof createRealStore>) {
  return useSyncExternalStore(
    store.subscribe,
    () => store.getSnapshot().threads.some((t) => t.status === "analys"),
    () => false,
  );
}
