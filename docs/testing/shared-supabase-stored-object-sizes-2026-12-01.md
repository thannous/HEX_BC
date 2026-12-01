# Shared Supabase receipt for stored object sizes

On 1 December 2026, the Supabase connector applied one reviewed migration to the shared production project `bon_de_commande` in `eu-central-1`. The source was `origin/main` at `4c51e283880bf3a691b9eb853330fa6dcdc68048`. [Merged PR #806](https://github.com/thannous/HEX_BC/pull/806)

| Migration | Local version | Remote version | Recorded UTC | SQL bytes |
| --- | --- | --- | --- | ---: |
| [Stored object sizes](../../supabase/migrations/20261201093704_stored_object_sizes.sql) | `20261201093704` | `20261201100519` | 2026-12-01T10:05:19Z | 1521 |

The connector used the full filename stem and the exact Git file. The call ran from 2026-12-01T10:05:14.027Z to 2026-12-01T10:05:19.262Z and returned `{"success":true}`. The Git file, manifest and single stored SQL statement have SHA-256 `f2aac4fa123f9b12164f79480491a655fffb62fcb07d214b021f1e3366458feb`.

## Boundary and preflight

The transaction creates `public.stored_object_sizes(text, text[])` and its comment. It revokes privileges on the new function from `PUBLIC` and `anon` and grants `EXECUTE` to `authenticated` and `service_role`. It drops nothing, changes no table, policy, index, role or existing grant, and writes no application rows. With `SECURITY INVOKER`, the caller reads only the `storage.objects` rows its existing privileges and RLS treatment permit. `authenticated` remains subject to RLS, and `service_role` has its existing RLS bypass.

- The project was `ACTIVE_HEALTHY`. The target name was absent from the 485-entry history, and no function by that name existed in `public`. The preflight reconciled the 432 repository migrations with the previous receipt and the current history.
- Both Storage versioning columns, `archived_at` and `is_delete_marker`, and `idx_objects_current_version` were present. RLS was enabled on `storage.objects`, and `has_table_privilege` returned true for `SELECT` for both roles.
- At 2026-12-01T10:05:05.355151Z, there were 6 other client sessions, 0 other active sessions and 0 active statements older than five seconds.
- The 15-minute window from 2026-12-01T09:49:59.265Z to 2026-12-01T10:04:59.265Z contained 295 Data API requests, 0 Data API 5xx responses and 0 PostgREST log events. It contained 0 `PGRST002` and 0 `PGRST003` messages.

The other pending current migration was `20261201083015_postgrest_schema_cache_load_timeout.sql`. The earlier attempt was refused with SQLSTATE `42501` for reserved roles. It remained absent and was left for the owner. The older source file without a full-file history record was `20260305_ux2_007_link_dpgf_to_project.sql`.

## Post-checks

- History increased to 486 entries with the prior 485 name and version pairs unchanged. The one stored statement matches all 1,521 bytes and the SHA-256 of the Git file.
- The catalog shows one `SECURITY INVOKER`, `STABLE` function with an empty `search_path`. `PUBLIC` and `anon` lack `EXECUTE`. The owner `postgres`, `authenticated` and `service_role` have `EXECUTE`.
- The SQL smoke call as `postgres` with a synthetic missing object returned zero rows without error.
- Security advisors returned 172 findings before and 172 after the apply, with zero findings for the new function.
- PostgREST logged 1 completed cache load after the apply. The schema query took 1588.7 ms and the cache load took 10.3 ms. It completed at 2026-12-01T10:05:21.184252Z.
- In the five minutes after the apply, logs showed 0 `PGRST002` messages, 0 `PGRST003` messages and 0 Data API 5xx responses across 98 requests. The five minutes after the cache load showed 0 `PGRST002` messages, 0 `PGRST003` messages and 0 Data API 5xx responses across 98 requests.

The connector project metadata did not expose a Storage service version. Live PostgREST calls under member and service role JWTs, parity with Storage on an existing object, and the application request mix were outside this verification.

[Machine-readable receipt](./shared-supabase-stored-object-sizes-2026-12-01.json) · [Shared migration index](./shared-supabase-applications.json)
