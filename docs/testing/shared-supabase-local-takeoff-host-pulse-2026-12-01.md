# Shared Supabase receipt for the local takeoff host pulse

On 1 December 2026, the Supabase connector applied one reviewed migration to the shared production project `bon_de_commande` in `eu-central-1`. The source was `origin/main` at `8981995af469b1f929c62579fd7b1fc94524b55f`. [Merged PR #794](https://github.com/thannous/HEX_BC/pull/794)

| Migration | Local version | Remote version | Recorded UTC | SQL bytes |
| --- | --- | --- | --- | ---: |
| [Local takeoff host pulse](../../supabase/migrations/20261130223249_local_takeoff_host_pulse.sql) | `20261130223249` | `20261201000647` | 2026-12-01T00:06:47Z | 4489 |

The connector used the full filename stem and the exact Git file. The call ran from 2026-12-01T00:06:42.311Z to 2026-12-01T00:06:47.173Z and returned `{"success":true}`. The Git file, manifest and one stored SQL statement all have SHA-256 `12f07e5548e8afc17e9ebc615270a404b78ff9794f25d668e8de6b904d580d47`.

## Boundary and preflight

The migration creates `public.local_takeoff_host_pulse(text, text)` and changes permissions only on that new function. It grants `EXECUTE` to `service_role` and revokes it from `PUBLIC`, `anon` and `authenticated`. It drops no objects, changes no table, policy, role membership, existing grant or persistent setting, and widens no existing access. Its five-second lock timeout applies only within the migration transaction. Applying the definition writes no application rows.

- The project was `ACTIVE_HEALTHY`. The 482-entry remote history and `to_regprocedure` both showed the target was absent.
- The comparison covered 428 repository migrations, with two older files recorded in 11 remote fragments. No other current migration was pending. One legacy file had no history entry, `20260305_ux2_007_link_dpgf_to_project.sql`. Its project column, foreign key and two indexes already existed.
- At 2026-12-01T00:06:32.308361Z, six other client sessions were connected and none were active. No session had an active statement older than 10 seconds or an idle transaction older than 30 seconds.
- The log window from 2026-12-01T00:01:00.055Z to 2026-12-01T00:06:00.055Z contained 185 Data API requests, zero 5xx responses and zero messages containing `PGRST002` or `PGRST003`.

## Read-only worker diagnostic

The [PR diagnostic](https://github.com/thannous/HEX_BC/pull/794) evaluated the seven hosts recorded in the previous seven days at a one-minute horizon of 2026-12-01T00:05:46.825597Z. It used each installation UUID and its payment alias, formed by changing the first digit of the third group from `4` to `8`. Only the first eight UUID digits were returned.

| Host | `takeoff_due` | `launch_due` | `intake_due` |
| --- | --- | --- | --- |
| `23801328` | false (0 rows) | false (0 rows) | false (0 rows) |
| `56bc0cc0` | false (0 rows) | false (0 rows) | false (0 rows) |
| `5ca8287c` | false (0 rows) | false (0 rows) | false (0 rows) |
| `7538f3f9` | false (0 rows) | false (0 rows) | false (0 rows) |
| `8c04250d` | false (0 rows) | false (0 rows) | false (0 rows) |
| `ad18564d` | false (0 rows) | false (0 rows) | false (0 rows) |
| `e737ffa8` | false (0 rows) | false (0 rows) | false (0 rows) |

No rows qualified, so there were no statuses, retry counts or due states to report.

## Post-checks

- History increased to 483 entries. The previous 482 name and version pairs matched. The stored SQL byte length and SHA-256 matched the file and manifest.
- The catalog confirms that `public.local_takeoff_host_pulse(p_host_id text, p_payment_host_id text)` returns `TABLE(takeoff_due boolean, launch_due boolean, intake_due boolean)`. One SQL function is owned by `postgres`, with `prosecdef = true`, `provolatile = v` (volatile) and `proconfig = {search_path=""}`. The installed body hash matches the reviewed SQL.
- `has_function_privilege` returned true for `service_role` and false for `anon` and `authenticated`. The direct `EXECUTE` grants belong to `postgres` (owner) and `service_role`.
- Security advisors returned zero findings for the pulse before and after the migration. The post-apply check returned 171 findings across the three existing categories.
- PostgREST logged one completed cache load. The schema query took 1,103.8 ms and the cache load took 30.0 ms, completing at 2026-12-01T00:06:48.504180Z.
- The log window through 2026-12-01T00:11:49.000Z covered five minutes after the cache load. It showed 0 `PGRST002` and 0 `PGRST003` messages and 0 Data API 5xx responses across 206 requests in the observed window.

The live RPC was skipped because it would write a worker activity row. Live worker cadence and the legacy migration's historical backfill were outside the verification.

[Machine-readable receipt](./shared-supabase-local-takeoff-host-pulse-2026-12-01.json) · [Shared migration index](./shared-supabase-applications.json)
