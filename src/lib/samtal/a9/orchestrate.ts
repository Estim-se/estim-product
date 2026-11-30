// A9 dependency-injected orchestration. The real lookup persists its own candidate IDs before consulting AI.
// No fake quote sink, no provider calls or shared inbox writes. Integration remains opt-in and unapplied.
import { corroboratedByAssignments, decideAssignment, decideCustomer, type Assignment, type AssignmentDecision, type Customer, type CustomerDecision, type Facts, type Segment } from './matching';
export type Lease = { call: string; company: string; job: string; token: string };
export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
export type AssignmentAi = (input: { facts: Facts; assignments: Assignment[]; segments: Segment[] }) => Promise<unknown>;
// A saved match answers 'repeat' with its stored state on a retry; the worker continues from that state.
export function continueFrom<T extends { status: string }>(saved: T): T {
  const state = (saved as { state?: unknown }).state;
  return saved.status === 'repeat' && typeof state === 'string' ? { ...saved, status: state } : saved;
}
export async function prepareMatching(rpc: Rpc, lease: Lease, f: Facts, segments: Segment[], ai: AssignmentAi) {
  const args = { p_call: lease.call, p_company: lease.company, p_job: lease.job, p_token: lease.token };
  const lookup = await rpc('samtal_a9_candidates', { ...args, p_name: f.name, p_phone: f.phone, p_address: f.address });
  if (lookup.error) throw new Error('matching_read_failed');
  const r = lookup.data as { status: string; customers: Customer[]; customer_truncated: boolean } | null;
  if (r?.status !== 'ok') return { status: 'stopped' };
  let customer = decideCustomer(lease.company, f, r.customers, r.customer_truncated);
  let assignment: AssignmentDecision | null = null;
  // A unique name without other identity: the candidate's own open assignments may corroborate it (assignment context).
  const nameOnly = customer.state === 'ambiguous' && customer.reason === 'name_only' && customer.alternatives.length === 1 ? customer.alternatives[0]! : null;
  const candidate = customer.customer_id ?? nameOnly;
  if (candidate) {
    const found = await rpc('samtal_a9_assignments', { ...args, p_customer: candidate });
    if (found.error) throw new Error('assignments_read_failed');
    const a = found.data as { status: string; assignments: Assignment[]; truncated: boolean } | null;
    if (a?.status !== 'ok') return { status: 'stopped' };
    if (nameOnly) {
      if (a.truncated || !corroboratedByAssignments(f, a.assignments)) {
        const saved = await rpc('samtal_a9_save', { ...args, p_customer: customer, p_assignment: null });
        if (saved.error) throw new Error('matching_write_failed');
        console.info('[samtal-a9-hold]', JSON.stringify({ customer: 'name_only', assignment: null }));
        return saved.data as { status: string; customer?: CustomerDecision; assignment?: AssignmentDecision };
      }
      customer = { state: 'matched', customer_id: nameOnly, alternatives: [], reason: 'name_and_assignment' };
    }
    const live = await rpc('samtal_safety_live', args);
    if (live.error || live.data !== true) return { status: 'stopped' };
    // Do not initialize an AI provider here. The approved worker injects one later.
    const raw = await ai({ facts: f, assignments: a.assignments, segments });
    assignment = decideAssignment(lease.company, candidate, f, a.assignments, raw, segments, a.truncated);
  }
  // Structural reason codes only (no personal data), so a held call can be explained.
  if (assignment?.state === 'ambiguous' || customer.state === 'ambiguous' || customer.state === 'insufficient') console.info('[samtal-a9-hold]', JSON.stringify({ customer: customer.reason, assignment: assignment?.reason ?? null }));
  const saved = await rpc('samtal_a9_save', { ...args, p_customer: customer, p_assignment: assignment });
  if (saved.error) throw new Error('matching_write_failed');
  return saved.data as { status: string; customer?: CustomerDecision; assignment?: AssignmentDecision };
}
