/**
 * Cheap workspace poll (flag VITE_WORKSPACE_VERSION, off by default).
 *
 * Before a scheduled full workspace read, the browser asks the database for one short fingerprint
 * (public.estim_workspace_version(), SECURITY INVOKER, so it runs under the caller's RLS) and skips the full
 * read when the fingerprint equals the one taken before the last successful read. Anything unexpected
 * ("session-invalid", "no-company", an error, a missing function) falls back to the full read, so with the flag off
 * or the SQL missing the behaviour equals the plain poll. Explicit refreshes and realtime refreshes never pass
 * through this gate.
 */

/** A full read still runs at least this often, as a safety net for data the fingerprint does not cover. */
export const WORKSPACE_VERSION_MAX_SKIP_MS = 5 * 60_000;

export function workspaceVersionEnabled(flag: string | undefined): boolean {
  return flag === "true";
}

/** Only a real md5 fingerprint may skip a read; the function's sentinel values and anything else load. */
export function usableVersion(value: unknown): string | null {
  return typeof value === "string" && /^[0-9a-f]{32}$/.test(value) ? value : null;
}

/** Minimal shape of the authenticated browser client this needs; the function is not in the generated types. */
export type VersionRpcClient = {
  rpc: (fn: never) => PromiseLike<{ data: unknown; error: unknown }>;
};

/** Reads the fingerprint under the user's own session; null on any error or unusable value. */
export async function readWorkspaceVersion(client: VersionRpcClient): Promise<string | null> {
  try {
    const { data, error } = await client.rpc("estim_workspace_version" as never);
    if (error) return null;
    return usableVersion(data);
  } catch {
    return null;
  }
}

export type VersionPollResult = "loaded" | "skipped" | "failed";

/**
 * Gate for scheduled polls. `load` resolves true when the full read succeeded. The fingerprint is taken before the
 * read and remembered only after a successful read, so a change that lands during the read causes one extra read
 * on the next poll, never a missed one. `scope` identifies the signed-in identity; a different scope always loads.
 */
export function createWorkspaceVersionGate(opts: {
  fetchVersion: () => Promise<string | null>;
  now?: () => number;
  maxSkipMs?: number;
}) {
  const now = opts.now ?? Date.now;
  const maxSkipMs = opts.maxSkipMs ?? WORKSPACE_VERSION_MAX_SKIP_MS;
  let last: { version: string; scope: string; at: number } | null = null;
  // A poll still waiting for its version or read is shared, so a slow request never overlaps the next tick.
  let inflight: Promise<VersionPollResult> | null = null;
  async function run(scope: string, load: () => Promise<boolean>): Promise<VersionPollResult> {
    let version: string | null = null;
    try {
      version = usableVersion(await opts.fetchVersion());
    } catch {
      version = null;
    }
    if (
      version !== null &&
      last !== null &&
      last.version === version &&
      last.scope === scope &&
      now() - last.at < maxSkipMs
    ) {
      return "skipped";
    }
    const started = now();
    let ok = false;
    try {
      ok = await load();
    } finally {
      last = ok && version !== null ? { version, scope, at: started } : null;
    }
    return ok ? "loaded" : "failed";
  }
  return {
    poll(scope: string, load: () => Promise<boolean>): Promise<VersionPollResult> {
      if (inflight) return inflight;
      const current = run(scope, load).finally(() => {
        if (inflight === current) inflight = null;
      });
      inflight = current;
      return current;
    },
    reset() {
      last = null;
    },
  };
}

export type WorkspaceVersionGate = ReturnType<typeof createWorkspaceVersionGate>;

/**
 * One scheduled poll. With the flag off it is exactly the plain full read (no version request at all); with it on
 * the gate decides, and `onSkip` runs when the full read was skipped.
 */
export async function scheduledWorkspacePoll(opts: {
  enabled: boolean;
  gate: WorkspaceVersionGate;
  scope: string;
  load: () => Promise<boolean>;
  onSkip?: () => void;
}): Promise<VersionPollResult> {
  if (!opts.enabled) return (await opts.load()) ? "loaded" : "failed";
  const result = await opts.gate.poll(opts.scope, opts.load);
  if (result === "skipped") opts.onSkip?.();
  return result;
}
