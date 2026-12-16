// Admin Support Mode in the customer's own workspace: what a save from one of the customer's pages becomes while a
// platform admin has the company open. Browser-safe and pure: no server imports, no database access.
//
// The customer's pages save through workspace.mutate (RealMutation). In support mode only two kinds are allowed, and
// both go through the audited support gateway (support.functions.ts -> docs/access/support-admin-changes.sql):
// company details and price-list items, the things every member of the company may change. Everything else is
// refused here before any request is made: sending and approving, drafts, quotes, conversations, new requests,
// automatic replies and every other owner-only setting. The server refuses them as well (the guard in
// support-session.ts lets no customer-side server function through).
import type { RealMutation } from '../real.schemas';
import type { WorkspaceData } from '../real.functions';
import { COMPANY_FIELDS, MOMENT_FIELDS, diffChanges, type Changes, type CompanyField, type MomentField } from './support-admin-rules';
import type { Json } from '@/integrations/supabase/types';

/** What loadSupportCustomer answers: the workspace and which support operations are on for the company. */
export interface SupportCustomer {
  workspace: WorkspaceData;
  /** SUPPORT_ADMIN is on for the company: company details, prices and documents can be changed. */
  changes: boolean;
  /** SUPPORT_INTEGRATIONS is on for the company: the channel help is shown. */
  channels: boolean;
}

export const SUPPORT_READ_ONLY_TEXT = 'Supportläget är i läsläge för det här företaget. Ändringar är inte påslagna.';
export const SUPPORT_NOT_OFFERED_TEXT = 'Det här går inte att göra i supportläget. Inget har ändrats eller skickats.';
export const SUPPORT_OWN_NAME_TEXT = 'Ditt eget visningsnamn ändras inte i supportläget.';
export const SUPPORT_NO_SEND_TEXT = 'I supportläget skickas inget till kunder.';

export type SupportMutationPlan =
  | { kind: 'nothing' }
  | { kind: 'company'; changes: Changes<CompanyField> }
  | { kind: 'moment'; momentId: string | null; changes: Changes<MomentField> }
  | { kind: 'refuse'; message: string };

type Moment = Record<MomentField, Json> & { id: string };

/**
 * The plan for one save. `data` is the workspace the admin is looking at: every changed field carries the value seen
 * there ("from"), so the database refuses the change when the customer changed it meanwhile.
 */
export function planSupportMutation(input: RealMutation, data: WorkspaceData | null, changesOn: boolean): SupportMutationPlan {
  const company = data?.company;
  if (!company) return { kind: 'refuse', message: SUPPORT_NOT_OFFERED_TEXT };
  switch (input.kind) {
    case 'profile':
      // The settings form saves the display name with every save; it is the admin's own name and stays as it is.
      return input.display_name.trim() === (data.profile?.display_name ?? '').trim()
        ? { kind: 'nothing' }
        : { kind: 'refuse', message: SUPPORT_OWN_NAME_TEXT };
    case 'company': {
      // The document switches (settings) are the owner's: never sent, and the database function cannot change them.
      const loaded: Record<CompanyField, Json> = {
        name: company.name, signature: company.signature, reply_to_email: company.reply_to_email ?? null,
        hourly_rate_ex_vat: company.hourly_rate_ex_vat, travel_fee: company.travel_fee,
      };
      const edited: Record<CompanyField, Json> = {
        name: input.company.name.trim(), signature: input.company.signature,
        // The form shows a missing address as an empty field; that is not a change.
        reply_to_email: (input.company.reply_to_email ?? '').trim() || null,
        hourly_rate_ex_vat: input.company.hourly_rate_ex_vat, travel_fee: input.company.travel_fee,
      };
      const changes = diffChanges(loaded, edited, COMPANY_FIELDS);
      if (!Object.keys(changes).length) return { kind: 'nothing' };
      return changesOn ? { kind: 'company', changes } : { kind: 'refuse', message: SUPPORT_READ_ONLY_TEXT };
    }
    case 'moment': {
      if (!changesOn) return { kind: 'refuse', message: SUPPORT_READ_ONLY_TEXT };
      const { id, ...moment } = input.moment;
      const edited = { ...moment, name: moment.name.trim(), unit: moment.unit.trim() } as Record<MomentField, Json>;
      if (!id) return { kind: 'moment', momentId: null, changes: Object.fromEntries(MOMENT_FIELDS.map(field => [field, { to: edited[field] }])) as Changes<MomentField> };
      const loaded = (data.moments as unknown as Moment[]).find(m => m.id === id);
      if (!loaded) return { kind: 'refuse', message: SUPPORT_NOT_OFFERED_TEXT };
      const changes = diffChanges(loaded, edited, MOMENT_FIELDS);
      return Object.keys(changes).length ? { kind: 'moment', momentId: id, changes } : { kind: 'nothing' };
    }
    default:
      return { kind: 'refuse', message: SUPPORT_NOT_OFFERED_TEXT };
  }
}
