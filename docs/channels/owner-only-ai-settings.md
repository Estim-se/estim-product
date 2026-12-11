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

## Proposed change, part 2: app (not written yet)

The database part is complete on its own; the app part makes the refusal visible instead of an error after the click.

- `src/lib/channel-autoreply.ts`: `canSetThreadAutoReply` returns `isOwner` (today: off for anyone, on for an owner
  or while the company mode is not off). `channel-autoreply-toggle.tsx` already uses it to disable the switch.
- `src/lib/real.functions.ts`, `mutateWorkspace`:
  - `whatsapp-auto` and `thread` with `autopilot`: read the caller's role under their own access and refuse with
    `AUTO_REPLY_TEXTS.askOwner` before writing;
  - `company`: for a non-owner, refuse when `settings[3]` or `settings[7]` differs from the stored value, otherwise
    leave `settings` out of the update.
- Screens: disable the two document switches, the older WhatsApp button and the older per-conversation switch for
  non-owners, with the existing "ask an owner" text. Demo mode is unchanged.
- No Edge Function, n8n flow, Meta or mail change. No new flag: this is a permission correction, not a feature.

## Tests

- Now, opt-in (`bun run test:channel-proposals`, CI step "Channel proposal SQL tests"):
  `docs/channels/tests/owner-only-ai-settings-sql.test.ts`, 27 checks on PGlite with production's grants and
  policies: the gap before, each refusal after, what employees keep, the server and trusted functions, tenant
  isolation, a deactivated company, the production checksum, rollback and re-apply.
- With the app part: update `src/test/channel-autoreply.test.ts`, `channel-autoreply-thread.test.ts` and
  `channel-autoreply-toggle.test.tsx` for the new rule; add server tests for the three `mutateWorkspace` cases.
- After applying: move the SQL test to `src/test/` and run the WhatsApp, e-mail and auto-reply suites.

## Rollout and rollback

1. Review this file, the SQL and its rollback.
2. Compare the checksum in the SQL header with production, apply the SQL, run the check at its end.
3. Merge and publish the app part. Either order is safe.

Rollback: run the rollback file. It removes the triggers and helper and restores `estim_set_thread_autoreply`
byte for byte (checked in the test). The app part works with and without the database part.

## Regression risks

- Employees can no longer pause automatic replies on a conversation; today they can switch it off. This follows
  the confirmed model. In production one company has an employee (Bygg Demo AB, one person).
- Until the app part is published, an employee who flips a document switch and saves the company form gets the
  general "Kunde inte spara" message, and the other parts of that save may already be stored.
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
