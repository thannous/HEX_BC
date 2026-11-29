# Shared Supabase receipt for catalogue migrations · 29 November 2026

Three reviewed catalogue migrations were applied to shared Supabase in file timestamp order. The production environment configuration and the existing migration history identified the target. All 419 migration files on `origin/main` at `4703532bfe0fb364ce45ee8ff349a3d8af4e8d99` matched the manifest. The shared history covered 416 of those files, including two recorded in fragments. The three files below were the only pending migrations. [Migration manifest](../../supabase/migrations.manifest.json) · [Shared database runbook](../../supabase/README.md#appliquer-sur-une-base-partagée)

| Migration | Recorded UTC | Remote version | Stored SQL bytes | SHA-256 |
| --- | --- | --- | ---: | --- |
| [Reference naming abbreviations](../../supabase/migrations/20261126230300_catalogue_reference_naming_abbreviations.sql) ([#679](https://github.com/thannous/HEX_BC/pull/679)) | 19:29:48 | `20261129192948` | 3,650 | `0c8710cd12e8321193163923b3f3f91452f0f2c9f6117f2343ff8ad5f62dfbcf` |
| [Supply type as catalogue family](../../supabase/migrations/20261127120151_catalogue_family_is_supply_type.sql) ([#695](https://github.com/thannous/HEX_BC/pull/695)) | 19:30:23 | `20261129193023` | 19,140 | `c2c8c1a919ddde832383eebf28e17348d9a1d01b0b954bfdf1792818b152a29c` |
| [Undo validation lock](../../supabase/migrations/20261129173454_catalogue_undo_validation_lock.sql) ([#724](https://github.com/thannous/HEX_BC/pull/724)) | 19:31:16 | `20261129193116` | 6,872 | `ed3e6e404381ac6f77c3545b1fc2b396dccb408a186f81cc80b05dcf4656e9b2` |

Each migration was submitted through the Supabase migration tool using its complete Git file and filename stem. Each history row stored one SQL element with the same length and SHA-256 as the Git file and manifest. History went from 471 entries at 19:29:33 UTC to 474 at 19:32:05 UTC. The original 471 entries had the same SHA-256 before and after, `4805b94bf1d7335ffcecb317bf4ca9413da19382b261036e2072d41d73e01aaa`, computed over the version-ordered JSONB array of `[version, name, statements]`.

## Installed catalogue objects

- **Reference naming.** `public.set_tenant_product_reference_naming(uuid, jsonb)` matched the file's body, signature, security mode and empty `search_path`. The column comment matched the file. `authenticated` retained `EXECUTE`, and `PUBLIC` and `anon` lacked it.
- **Pagination.** The only `public.catalogue_products_page` signature had 12 arguments. It retained the original 11 names and types and appended `p_supply_type_ids uuid[] DEFAULT '{}'::uuid[]`. An `EXPLAIN` without `ANALYZE`, with the original 11 arguments supplied by name and `WHERE false`, resolved successfully and produced a `Result` node with a false one-time filter. The query read no tenant rows. The function body matched the file, and `authenticated` had `EXECUTE` while `PUBLIC` and `anon` lacked it. The updated `public.create_supplier_catalog_price(jsonb)` body and execution privileges also matched the file.
- **Undo validation.** `private.refuse_validation_during_catalogue_import_undo()` matched the file's body, signature, `SECURITY DEFINER` and empty `search_path`. `PUBLIC`, `anon` and `authenticated` lacked `EXECUTE`. The enabled `AFTER UPDATE` statement trigger on `public.products` matched the file, including both transition tables. The three comment literals matched, and the existing `public.validate_draft_products(uuid[])` definition was identical before and after.

The count of `public.catalogue_import_batches` rows with `undo_started_at IS NOT NULL AND undone_at IS NULL` was **0** at 19:31:09.770671 UTC, immediately before applying #724. It was **0** again at 19:32:05.466762 UTC.

## Security advisors and verification scope

The security advisor totals were the same before and after application.

| Security advisor | Before | After |
| --- | ---: | ---: |
| RLS enabled without a policy | 42 | 42 |
| Authenticated role can execute a `SECURITY DEFINER` function | 124 | 124 |
| Leaked password protection | 1 | 1 |

The migration tool made the only shared writes. Verification used read-only SQL and the security advisors. The pagination check verified PostgreSQL argument resolution. A live PostgREST call, production-mode run, and application deployment were outside this operation.
