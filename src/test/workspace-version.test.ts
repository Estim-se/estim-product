import { describe, expect, it, vi } from 'vitest';
import {
  createWorkspaceVersionGate,
  readWorkspaceVersion,
  scheduledWorkspacePoll,
  usableVersion,
  workspaceVersionEnabled,
  WORKSPACE_VERSION_MAX_SKIP_MS,
  type VersionRpcClient,
} from '@/lib/workspace-version';

const V1 = 'a'.repeat(32);
const V2 = 'b'.repeat(32);

function gateWith(versions: Array<string | null | Error>, now = () => 0) {
  const fetchVersion = vi.fn(async () => {
    const next = versions.shift();
    if (next instanceof Error) throw next;
    return next ?? null;
  });
  return { fetchVersion, gate: createWorkspaceVersionGate({ fetchVersion, now }) };
}

describe('workspaceVersionEnabled', () => {
  it('is off unless the build flag is exactly "true"', () => {
    expect(workspaceVersionEnabled(undefined)).toBe(false);
    expect(workspaceVersionEnabled('false')).toBe(false);
    expect(workspaceVersionEnabled('1')).toBe(false);
    expect(workspaceVersionEnabled('true')).toBe(true);
  });
});

describe('scheduledWorkspacePoll', () => {
  it('flag off: every poll is the plain full read and the version is never requested', async () => {
    const { fetchVersion, gate } = gateWith([V1, V1, V1]);
    const load = vi.fn(async () => true);
    for (let i = 0; i < 3; i++) {
      expect(await scheduledWorkspacePoll({ enabled: false, gate, scope: 's', load })).toBe('loaded');
    }
    expect(load).toHaveBeenCalledTimes(3);
    expect(fetchVersion).not.toHaveBeenCalled();
  });

  it('flag on: an unchanged version skips the full read and calls onSkip', async () => {
    const { fetchVersion, gate } = gateWith([V1, V1]);
    const load = vi.fn(async () => true);
    const onSkip = vi.fn();
    expect(await scheduledWorkspacePoll({ enabled: true, gate, scope: 's', load, onSkip })).toBe('loaded');
    expect(await scheduledWorkspacePoll({ enabled: true, gate, scope: 's', load, onSkip })).toBe('skipped');
    expect(fetchVersion).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenCalledTimes(1);
    expect(onSkip).toHaveBeenCalledTimes(1);
  });
});

describe('createWorkspaceVersionGate', () => {
  it('loads when the version changed', async () => {
    const { gate } = gateWith([V1, V2, V2]);
    const load = vi.fn(async () => true);
    expect(await gate.poll('s', load)).toBe('loaded');
    expect(await gate.poll('s', load)).toBe('loaded');
    expect(await gate.poll('s', load)).toBe('skipped');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('loads when the version request errors, and does not skip on the next equal version', async () => {
    const { gate } = gateWith([V1, new Error('network'), V1, V1]);
    const load = vi.fn(async () => true);
    expect(await gate.poll('s', load)).toBe('loaded');
    expect(await gate.poll('s', load)).toBe('loaded');
    // The errored poll remembered nothing, so the next one reads in full before skipping again.
    expect(await gate.poll('s', load)).toBe('loaded');
    expect(await gate.poll('s', load)).toBe('skipped');
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('loads on session-invalid, no-company, a missing function (null) and non-hash values', async () => {
    const { gate } = gateWith(['session-invalid', 'session-invalid', 'no-company', 'no-company', null, null, 'x']);
    const load = vi.fn(async () => true);
    for (let i = 0; i < 7; i++) expect(await gate.poll('s', load)).toBe('loaded');
    expect(load).toHaveBeenCalledTimes(7);
  });

  it('does not remember a version whose full read failed', async () => {
    const { gate } = gateWith([V1, V1, V1]);
    const load = vi.fn(async () => true).mockResolvedValueOnce(false);
    expect(await gate.poll('s', load)).toBe('failed');
    expect(await gate.poll('s', load)).toBe('loaded');
    expect(await gate.poll('s', load)).toBe('skipped');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not remember a version whose full read threw', async () => {
    const { gate } = gateWith([V1, V1]);
    const load = vi.fn(async () => true).mockRejectedValueOnce(new Error('boom'));
    await expect(gate.poll('s', load)).rejects.toThrow('boom');
    expect(await gate.poll('s', load)).toBe('loaded');
  });

  it('loads for a different signed-in identity even with the same version', async () => {
    const { gate } = gateWith([V1, V1, V1]);
    const load = vi.fn(async () => true);
    expect(await gate.poll('1:user-a', load)).toBe('loaded');
    expect(await gate.poll('2:user-b', load)).toBe('loaded');
    expect(await gate.poll('2:user-b', load)).toBe('skipped');
  });

  it('reads in full at least every WORKSPACE_VERSION_MAX_SKIP_MS as a safety net', async () => {
    let t = 0;
    const { gate } = gateWith([V1, V1, V1, V1], () => t);
    const load = vi.fn(async () => true);
    expect(await gate.poll('s', load)).toBe('loaded');
    t = WORKSPACE_VERSION_MAX_SKIP_MS - 1;
    expect(await gate.poll('s', load)).toBe('skipped');
    t = WORKSPACE_VERSION_MAX_SKIP_MS;
    expect(await gate.poll('s', load)).toBe('loaded');
    expect(await gate.poll('s', load)).toBe('skipped');
  });

  it('shares a poll that is still waiting, so a slow version request never overlaps the next tick', async () => {
    let answer: (v: string) => void = () => {};
    const fetchVersion = vi.fn(() => new Promise<string>((resolve) => { answer = resolve; }));
    const gate = createWorkspaceVersionGate({ fetchVersion, now: () => 0 });
    const load = vi.fn(async () => true);
    const first = gate.poll('s', load);
    const second = gate.poll('s', load);
    answer(V1);
    expect(await first).toBe('loaded');
    expect(await second).toBe('loaded');
    expect(fetchVersion).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('reset forces the next poll to read in full', async () => {
    const { gate } = gateWith([V1, V1]);
    const load = vi.fn(async () => true);
    await gate.poll('s', load);
    gate.reset();
    expect(await gate.poll('s', load)).toBe('loaded');
  });
});

describe('readWorkspaceVersion', () => {
  const client = (result: { data: unknown; error: unknown } | Error) =>
    ({
      rpc: vi.fn(async () => {
        if (result instanceof Error) throw result;
        return result;
      }),
    }) as unknown as VersionRpcClient & { rpc: ReturnType<typeof vi.fn> };

  it('calls only estim_workspace_version and returns a usable fingerprint', async () => {
    const c = client({ data: V1, error: null });
    expect(await readWorkspaceVersion(c)).toBe(V1);
    expect(c.rpc).toHaveBeenCalledWith('estim_workspace_version');
  });

  it('returns null for an error (e.g. a missing function), a throw, or a sentinel value', async () => {
    expect(await readWorkspaceVersion(client({ data: null, error: { code: 'PGRST202' } }))).toBeNull();
    expect(await readWorkspaceVersion(client(new Error('offline')))).toBeNull();
    expect(await readWorkspaceVersion(client({ data: 'session-invalid', error: null }))).toBeNull();
    expect(await readWorkspaceVersion(client({ data: 'no-company', error: null }))).toBeNull();
  });

  it('accepts only lower-case md5 hex', () => {
    expect(usableVersion(V1)).toBe(V1);
    expect(usableVersion('A'.repeat(32))).toBeNull();
    expect(usableVersion(42)).toBeNull();
  });
});
