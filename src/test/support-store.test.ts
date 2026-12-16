// Admin Support Mode in the customer's own workspace: what a save from a customer page becomes
// (src/lib/support/support-store.ts). Only company details and price-list items reach the audited support functions,
// each changed field with the value the admin saw; everything else is refused before any request. Synthetic.
import { describe, expect, it } from 'vitest';
import { planSupportMutation, SUPPORT_NOT_OFFERED_TEXT, SUPPORT_OWN_NAME_TEXT, SUPPORT_READ_ONLY_TEXT } from '@/lib/support/support-store';
import type { RealMutation } from '@/lib/real.schemas';
import type { WorkspaceData } from '@/lib/real.functions';

const M1 = '00000000-0000-4000-8000-0000000000b1';
const T1 = '00000000-0000-4000-8000-0000000000a1';
const data = {
  company: { id: 'c1', name: 'Kund AB', signature: 'Hälsningar', reply_to_email: null, hourly_rate_ex_vat: 650, travel_fee: 450, settings: [true, true, false, true, true, true, true] },
  profile: { display_name: 'Daniel' },
  moments: [{ id: M1, company_id: 'c1', name: 'Byta uttag', unit: 'st', hours_per_unit: 0.5, material_per_unit_ex_vat: 120, role: 'elektriker', rot_eligible: true, active: true }],
} as unknown as WorkspaceData;
const company = { name: 'Kund AB', signature: 'Hälsningar', reply_to_email: '', hourly_rate_ex_vat: 650, travel_fee: 450, settings: [true, true, false, true, true, true, true] };
const moment = { name: 'Byta uttag', unit: 'st', hours_per_unit: 0.5, material_per_unit_ex_vat: 120, role: 'elektriker', rot_eligible: true, active: true };

describe('support mutation plan', () => {
  it('adds a price item with every field and no "from"', () => {
    const plan = planSupportMutation({ kind: 'moment', moment: { ...moment, name: ' Dra kabel ', hours_per_unit: 1 } }, data, true);
    expect(plan).toEqual({ kind: 'moment', momentId: null, changes: {
      name: { to: 'Dra kabel' }, unit: { to: 'st' }, hours_per_unit: { to: 1 }, material_per_unit_ex_vat: { to: 120 },
      role: { to: 'elektriker' }, rot_eligible: { to: true }, active: { to: true },
    } });
  });

  it('changes a price item with only the changed fields and the values the admin saw', () => {
    expect(planSupportMutation({ kind: 'moment', moment: { ...moment, id: M1, material_per_unit_ex_vat: 150, active: false } }, data, true))
      .toEqual({ kind: 'moment', momentId: M1, changes: { material_per_unit_ex_vat: { from: 120, to: 150 }, active: { from: true, to: false } } });
    expect(planSupportMutation({ kind: 'moment', moment: { ...moment, id: M1 } }, data, true)).toEqual({ kind: 'nothing' });
  });

  it('refuses a price item the admin is not looking at', () => {
    expect(planSupportMutation({ kind: 'moment', moment: { ...moment, id: T1 } }, data, true)).toEqual({ kind: 'refuse', message: SUPPORT_NOT_OFFERED_TEXT });
  });

  it('saves only changed company details, never the document switches', () => {
    expect(planSupportMutation({ kind: 'company', company }, data, true)).toEqual({ kind: 'nothing' });
    expect(planSupportMutation({ kind: 'company', company: { ...company, settings: [false, false, false, false, false, false, false] } }, data, true)).toEqual({ kind: 'nothing' });
    expect(planSupportMutation({ kind: 'company', company: { ...company, hourly_rate_ex_vat: 700, reply_to_email: 'a@b.se' } }, data, true))
      .toEqual({ kind: 'company', changes: { reply_to_email: { from: null, to: 'a@b.se' }, hourly_rate_ex_vat: { from: 650, to: 700 } } });
  });

  it('is read-only while SUPPORT_ADMIN is off for the company', () => {
    expect(planSupportMutation({ kind: 'company', company: { ...company, name: 'Nytt' } }, data, false)).toEqual({ kind: 'refuse', message: SUPPORT_READ_ONLY_TEXT });
    expect(planSupportMutation({ kind: 'moment', moment }, data, false)).toEqual({ kind: 'refuse', message: SUPPORT_READ_ONLY_TEXT });
    expect(planSupportMutation({ kind: 'company', company }, data, false)).toEqual({ kind: 'nothing' });
  });

  it('leaves the admin\'s own name alone', () => {
    expect(planSupportMutation({ kind: 'profile', display_name: 'Daniel' }, data, true)).toEqual({ kind: 'nothing' });
    expect(planSupportMutation({ kind: 'profile', display_name: 'Annan' }, data, true)).toEqual({ kind: 'refuse', message: SUPPORT_OWN_NAME_TEXT });
  });

  it('refuses everything that sends, approves, drafts, changes a conversation or an owner-only setting', () => {
    const quote = { nr: '1001', owners: 1 as const, addOn: false, prisform: 'fast' as const, lines: [] };
    const others: RealMutation[] = [
      { kind: 'approve', id: T1 },
      { kind: 'draft', id: T1, draft: { text: 'Hej', v: 'std', ch: 'email', att: [], edited: true } },
      { kind: 'quote', id: T1, quote },
      { kind: 'thread', id: T1, read: true } as RealMutation,
      { kind: 'won', id: T1, won: true },
      { kind: 'split', id: T1, message: M1 },
      { kind: 'merge', keep: T1, drop: M1 },
      { kind: 'whatsapp-auto', enabled: true },
      { kind: 'request', request: { name: 'A', text: 'B', email: '', phone: '', address: '', place: '', job: 'C', channel: 'email' } },
      { kind: 'onboard', company, moments: [] } as unknown as RealMutation,
      { kind: 'approve-email-sender', id: T1 } as RealMutation,
      { kind: 'merge-email-thread', sourceId: T1, targetId: M1 } as RealMutation,
    ];
    for (const input of others) expect(planSupportMutation(input, data, true), input.kind).toEqual({ kind: 'refuse', message: SUPPORT_NOT_OFFERED_TEXT });
  });

  it('refuses when no company is loaded', () => {
    expect(planSupportMutation({ kind: 'moment', moment }, null, true)).toEqual({ kind: 'refuse', message: SUPPORT_NOT_OFFERED_TEXT });
  });
});
