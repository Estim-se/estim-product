# Samtal: verified tenant binding for every call

`samtal-tenant-binding.sql` is **prepared, not applied**. It closes audit findings F1 and F5 (2026-11-30) at the table itself, so no function, worker or direct database write can bypass it.

## What changes

**New call: accepted only from a verified source.**

| Source | Accepted when |
|---|---|
| Customer call from a provider (any, also Lynes or Telink later) | the binding made by `samtal_bind_provider_call` from a verified, enrolled provider account. An unregistered provider has none and is refused. |
| Voice note from a provider | a live Ring identity of that provider, company and employee exists, and the employee is a member |
| Testsamtal (`manuell_test`) | the number is an active number of the same company and employee |
| Ring estim in the app (`estim_app`) | the employee is a member of the company; the call has no number |

- **Inactive company:** receives nothing.
- **Fail closed:** unknown, unverified, revoked, conflicting and cross-company sources raise `provider_call_unbound` or `provider_call_tenant_mismatch`. Nothing is stored.

**Stored call: its identity is fixed.**
- **Never changes:** company, provider, provider call id or kind.
- **May become NULL:** employee and number. The foreign keys do this when a member or number is removed.

**Shared numbers:**
- A shared estim number (`samtal_shared_numbers`) can never be one of a company's numbers. This applies to an owner and to a direct write alike.
- A number a company uses can never be declared shared.

There are no table, column, policy or grant changes. The tenant still never comes from the payload, the caller ID or the AI.

## Tests

| Command | What it covers |
|---|---|
| `bun run test:samtal-proposals` | the behaviour, in `docs/samtal/tests/samtal-tenant-binding.test.ts`; opt-in, on a disposable local database |
| `bun run test` | the shape, in `src/test/samtal-tenant-binding-sql.test.ts`; default suite |

## Lovable prompt (only after approval)

> Apply `docs/samtal/samtal-tenant-binding.sql` from main as one migration, exactly as written.
>
> - Before applying, check that `public.samtal_enforce_provider_binding()` and the trigger `samtal_calls_provider_binding` exist on `public.samtal_calls`. If they don't, stop and report.
> - Do not change any table, policy, grant or other function.
> - Afterwards, report the migration file name and that both new triggers exist: `samtal_numbers_not_shared` and `samtal_shared_numbers_unassigned`.
