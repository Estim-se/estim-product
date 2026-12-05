import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { WORKSPACE_AUDIT_COLUMNS, WORKSPACE_THREAD_COLUMNS, slimAudit } from '@/lib/workspace-columns';
import { quoteMetaFromData } from '@/lib/quotes-overview';

/** Column names of a table's Row type in the generated Supabase types. */
function rowColumns(table: string): string[] {
  const types = readFileSync('src/integrations/supabase/types.ts', 'utf8');
  const start = types.indexOf(`      ${table}: {\n        Row: {`.replace(/\n/g, types.includes('\r\n') ? '\r\n' : '\n'));
  expect(start).toBeGreaterThan(-1);
  const body = types.slice(start, types.indexOf('        }', types.indexOf('Row: {', start)));
  return [...body.matchAll(/^ {10}(\w+)\??:/gm)].map(m => m[1]!);
}

describe('loadWorkspace columns', () => {
  it('reads every thread column except the raw AI interpretation', () => {
    const selected = WORKSPACE_THREAD_COLUMNS.split(',');
    const expected = rowColumns('threads').filter(c => c !== 'interpretation');
    expect(expected.length).toBeGreaterThan(10);
    expect([...selected].sort()).toEqual([...expected].sort());
  });

  it('reads only the audit fields the event lists show, plus the thread id', () => {
    expect(WORKSPACE_AUDIT_COLUMNS).not.toMatch(/(^|,)(before|after)(,|$)/);
    expect(WORKSPACE_AUDIT_COLUMNS.split(',')).toEqual(['id', 'created_at', 'event', 'actor_name', 'approved_name', 'thread_id:after->>thread_id']);
  });

  it('keeps audit events linked to their thread for timelines and the quote overview', () => {
    const audit = slimAudit([
      { id: 'a1', created_at: '2026-12-01T10:00:00Z', event: 'Jobb markerat som vunnet', actor_name: 'Anna', approved_name: '', thread_id: 't1' },
      { id: 'a2', created_at: '2026-12-01T11:00:00Z', event: 'Prislista sparad', actor_name: 'Anna', approved_name: '', thread_id: null },
    ]);
    expect(audit).toEqual([
      { id: 'a1', created_at: '2026-12-01T10:00:00Z', event: 'Jobb markerat som vunnet', actor_name: 'Anna', approved_name: '', after: { thread_id: 't1' } },
      { id: 'a2', created_at: '2026-12-01T11:00:00Z', event: 'Prislista sparad', actor_name: 'Anna', approved_name: '', after: null },
    ]);
    expect(quoteMetaFromData({ messages: [], audit }).get('t1')).toEqual({ wonAt: '2026-12-01T10:00:00Z' });
  });
});
