# Owner-only AI settings (proposal, not applied)

Status: proposed on 11 Dec 2026. Nothing here is applied, deployed or published.

## Permission model (confirmed by the team, 11 Dec 2026)

- Every active company member edits company details, prices, hourly rate, travel fee and the price catalog.
- Only owners change "AI får bifoga dokument ur biblioteket" (WhatsApp and e-mail).
- Only owners enable, disable or configure automatic replies, company-wide and per conversation.
- Every active member keeps editing, approving and manually sending replies.
- Role management is unchanged.

## The gaps (read from production and main `f75c70f`)

| Setting | Stored in | Who can write it today | Enforced by |
|---|---|---|---|
| Documents, WhatsApp | `companies.settings[3]` | any member | column grant + `company_update` (company only) |
| Documents, e-mail | `companies.settings[7]` (follows `[3]` until chosen) | any member | same |
| Older WhatsApp automatic reply | `companies.whatsapp_auto_reply` | any member | same |
| Older per-conversation choice | `threads.whatsapp_auto_override`, `threads.autopilot` | any member | table grant + `threads_company` (company only) |
| Module per-conversation choice | `channel_autoreply_thread_overrides` | any member may switch off, and on while the company mode is not off | `estim_set_thread_autoreply` |
| Module company settings | `company_channel_autoreply` | owner only (already) | `estim_save_channel_autoreply` |
| Light prices | `company_autoreply_price` | owner only (already) | `estim_save_channel_autoreply_price` |

Paths that write them:

- Screen: `company-form.tsx` (document switches, sent with the whole company save), `company-auto-reply.tsx`
  (older WhatsApp button), `thread-header.tsx` and `v2/inbox-v2.tsx` (older per-conversation switch through
  `actions.toggleAuto`), `channel-autoreply-toggle.tsx` (module switch).
- Server: `mutateWorkspace` in `src/lib/real.functions.ts` (`company`, `whatsapp-auto`, `thread`),
  `src/lib/company-auto-reply.ts`, `src/lib/channel-autoreply-thread.server.ts`. All use the caller's own access;
  none checks the role except `canSetThreadAutoReply`, which only stops an employee switching on while the company
  mode is off.
- Database: the grants and policies above. A member can also write the fields directly, without the app.
- Server-only writers, not affected: `estim_apply_onboarding` and `applyAiAutoReply` (service role),
  `estim_split_thread` (copies the source conversation's choice).

Who reads them (none is changed): `estim_prepare_auto_send`, `_estim_channel_autoreply_build_snapshot`,
`write-reply`, `email-send`, `_shared/document-delivery.ts`, `_shared/document-policy.ts`, the document triggers.

## Proposed change, part 1: database

`docs/channels/owner-only-ai-settings.sql`, undo in `docs/channels/owner-only-ai-settings-rollback.sql`.

1. `estim_is_company_owner(uuid)`: true when the signed-in person is an owner of that company and it is their
   active company (`my_company()`). Members may call it; visitors may not.
2. Trigger on `companies` (`BEFORE UPDATE OF settings, whatsapp_auto_reply`): refuses with `not_owner` (42501) when
   `whatsapp_auto_reply`, `settings[3]` or `settings[7]` changes and the statement runs directly as a signed-in
   person who is not an owner.
3. Trigger on `threads` (`BEFORE INSERT OR UPDATE OF autopilot, whatsapp_auto_override`): the same rule for the two
   conversation fields; a new conversation may only start with the defaults unless an owner or the server creates it.
4. `estim_set_thread_autoreply`: one rule changed, every change (on, off, back to the company setting) needs an owner.

Why triggers and not revoked grants: nothing a code path writes today is taken away, the company form can keep
sending the whole settings list (unchanged values pass), the server and the trusted functions are untouched, and
owners keep using the existing saves. No table, column, grant, policy or stored value changes.

## Part 2: app (written, not published)

The database part is complete on its own; the app part makes the refusal visible instead of an error after the click.
Rules live in `src/lib/owner-ai-settings.ts` (browser-safe) and `src/lib/owner-ai-settings.server.ts`.

- The role is always read on the server from the caller's own `company_members` row for their active company
  (`callerIsOwner`), under the caller's access. No request carries a role; a failed read is never "owner".
- `mutateWorkspace` (`src/lib/real.functions.ts`):
  - `company`: every member saves name, signature, e-mail on quotes, hourly rate, travel fee and the other
    settings positions. For a non-owner the stored values of positions 3 and 7 are read just before the write and
    kept (`preserveOwnerOnlySettings`), so the rest of the save goes through and a form opened before an owner
    changed a switch cannot change it back. If an owner changes a switch between that read and the write, the
    database refuses once and the save is tried once more with the new stored values.
  - `whatsapp-auto` and `thread` with `autopilot`: `assertOwner` runs before anything is written, so marking read or
    a status change in the same request is never stored alone. Read and status stay every member's.
- `canSetThreadAutoReply` returns `isOwner`: on, off and back are an owner's choice. No employee emergency stop.
- Error 42501 from an owner-only write becomes `AUTO_REPLY_TEXTS.askOwner` (`saveFailure`, `companySettingFailure`,
  `saveThreadAutoReply`, `saveCompanyDetails`); other failures keep the general message.
- Screens, real companies only (demo mode unchanged): the two document switches in the settings form show the
  stored value and are disabled for non-owners; the older WhatsApp button, the older per-conversation switch in both
  inbox versions (`thread-header.tsx`, `v2/inbox-v2.tsx`) and the module switch are disabled with the ask-an-owner
  text. The real store refuses before the optimistic flip and still rolls back when the server refuses.
- The settings form's other saves were checked, not changed: `channelDraft.save`, `lightPrices.save` and
  `quoteProfile.save` write nothing for a non-owner (their drafts cannot change), so an employee's save is company
  details, prices and catalog only and "Uppgifterna är sparade." is true.
- No Edge Function, n8n flow, Meta or mail change. No new flag: this is a permission correction, not a feature.

## Tests

- Now, opt-in (`bun run test:channel-proposals`, CI step "Channel proposal SQL tests"):
  `docs/channels/tests/owner-only-ai-settings-sql.test.ts`, 27 checks on PGlite with production's grants and
  policies: the gap before, each refusal after, what employees keep, the server and trusted functions, tenant
  isolation, a deactivated company, the production checksum, rollback and re-apply.
- App part, in the default suite: `src/test/owner-ai-settings.test.ts` (the pure rule, the role read, company
  saves for owner and employee, stale forms, the retry, 42501, tenant filters, the order of checks in
  `mutateWorkspace`), `src/test/owner-ai-settings-form.test.tsx` (settings form and older WhatsApp button as owner
  and employee), and updated `channel-autoreply.test.ts`, `channel-autoreply-thread.test.ts`,
  `channel-autoreply-toggle.test.tsx`, `real-store.test.ts`, `inbox-v2.test.tsx`.
- After applying: move the SQL test to `src/test/` and run the WhatsApp, e-mail and auto-reply suites.

## Rollout and rollback

1. Review this file, the SQL and its rollback.
2. Compare the checksum in the SQL header with production, apply the SQL, run the check at its end.
3. Publish the app part. Either order is safe; database first is preferred, so the rule is enforced before the
   screens change.

Rollback: run the rollback file. It removes the triggers and helper and restores `estim_set_thread_autoreply`
byte for byte (checked in the test). The app part works with and without the database part.

## Regression risks

- Employees can no longer pause automatic replies on a conversation; today they can switch it off. This follows
  the confirmed model. In production one company has an employee (Bygg Demo AB, one person).
- If the database part is applied before the app part is published, an employee who flips a document switch and
  saves the company form gets the general "Kunde inte spara" message, and the other parts of that save may already
  be stored. Publishing the app part removes this.
- The triggers check only statements that run directly as a signed-in person. A future SECURITY DEFINER function
  that writes these fields must make its own owner check.
- The document switches are positions 3 and 7 of a list. A change of that layout must change the trigger with it.
- Companies without an owner cannot change these settings themselves; a platform admin or the server still can.
- The older and the module fields stay two stores. `estim_prepare_auto_send` and the module snapshot keep reading
  them as today, so no automatic reply is decided differently.

## Not part of this proposal

The review flags on drafts (`needs_review`, `warnings`, `edited`), which any member can still write directly
(findings `00e511d2b9cda33a` and `1355825fa52b9972_0d280448`), need their own proposal: members must keep editing
the draft text, so the fix is different from this one.
