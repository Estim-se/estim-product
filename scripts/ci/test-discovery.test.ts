import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import base from '../../vitest.config';
import proposals from '../../vitest.samtal-proposals.config';
import channelProposals from '../../vitest.channel-proposals.config';

describe('required and opt-in Samtal test discovery', () => {
  it('keeps the original required discovery rules', () => {
    expect(base.test?.include).toEqual(['src/**/*.{test,spec}.{ts,tsx}', 'scripts/ci/**/*.test.ts']);
  });
  it('discovers only proposal files in the opt-in configuration', () => {
    expect(proposals.test?.include).toEqual(['docs/samtal/tests/**/*.{test,spec}.{ts,tsx}']);
    expect(proposals.test?.setupFiles).toEqual(base.test?.setupFiles);
  });
  it('retains implemented workflow and security regressions in required CI', () => {
    for (const file of ['samtal-a1-a2.test.ts', 'samtal-a3-a4-ring.test.ts', 'samtal-a5-drafts.test.ts',
      'samtal-a6-integration.test.ts', 'samtal-a7-provider.test.ts', 'samtal-v2-safety.test.ts',
      'samtal-a9-sql.test.ts', 'samtal-a10-sql.test.ts', 'samtal-final-local-workflows.test.ts',
      'samtal-consecutive-calls.test.ts', 'samtal-retention.test.ts', 'samtal-a10-safety.test.ts']) {
      expect(existsSync(`src/test/${file}`), file).toBe(true);
    }
  });
  it('moves only the explicitly inventoried historical proposal suites', () => {
    for (const file of ['samtal-integration-preparation.test.ts', 'samtal-postgres-concurrency.test.ts',
      'samtal-final-a8-evidence.test.ts', 'samtal-v1-safety.test.ts']) {
      expect(existsSync(`docs/samtal/tests/${file}`), file).toBe(true);
      expect(existsSync(`src/test/${file}`), file).toBe(false);
    }
  });
  it('requires the isolation launcher in CI rather than direct Vitest or opt-in proposals', () => {
    const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
    const tests = workflow.split('      - name: Tests\n')[1]?.split('      - name: Review gate tests')[0];
    expect(tests).toContain('run: python3 scripts/run-tests-isolated.py');
    expect(tests).not.toContain('sudo -n env PATH="$PATH"');
    expect(tests).not.toContain('continue-on-error');
    expect(tests).not.toContain('--samtal-proposals');
  });
  it('runs the proposed channel SQL tests as their own CI step through the launcher, outside required discovery', () => {
    expect(channelProposals.test?.include).toEqual(['docs/channels/tests/**/*.{test,spec}.{ts,tsx}']);
    expect(channelProposals.test?.setupFiles).toEqual(base.test?.setupFiles);
    const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
    const required = workflow.split('      - name: Tests\n')[1]?.split('      - name: ')[0];
    expect(required).not.toContain('--channel-proposals');
    const step = workflow.split('      - name: Channel proposal SQL tests\n')[1]?.split('      - name: ')[0];
    expect(step).toContain('run: python3 scripts/run-tests-isolated.py --channel-proposals');
    expect(step).not.toContain('continue-on-error');
    expect(readFileSync('scripts/run-tests-isolated.py', 'utf8')).toContain('"--channel-proposals": "vitest.channel-proposals.config.ts"');
  });
});
describe('isolated runner dependencies', () => {
  it('never links the checkout node_modules directory itself, so caches stay in the copy', async () => {
    const { readFileSync } = await import('node:fs');
    const runner = readFileSync('scripts/run-tests-isolated.py', 'utf8');
    expect(runner).not.toMatch(/\(target \/ "node_modules"\)\.symlink_to/);
    expect(runner).toContain('".vite-temp"');
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
    expect(ci).toContain('No root-owned files left by the isolated tests');
  });
  it('creates the network namespace without running Vitest as root', () => {
    const runner = readFileSync('scripts/ci/isolated-tests-run.py', 'utf8');
    expect(runner).toContain('--map-current-user');
    expect(runner).toContain('setpriv');
    expect(runner).toContain('--no-new-privs');
    expect(runner).toContain('test_process_must_not_be_root');
    expect(runner).toContain('tests run as the invoking user');
    const wrapper = readFileSync('scripts/run-tests-isolated.py', 'utf8');
    expect(wrapper).toContain('scripts/ci/isolated-tests-run.py');
  });
});
