---
name: mergeone-database
description: Change MergeOne schema, RLS or tenant authorization, or apply and verify shared migrations.
---

Ordered migrations define the schema. Use the [migration and type generation
runbook](../../../supabase/README.md#ajouter-une-migration-et-régénérer-les-types)
for timestamps, the manifest and generated types. Restamp only unapplied
migrations. Add compatible schema before switching callers in a later release.
If two changes replace the same SQL function, merge the first before starting
the second from main.

Follow the [tenant security guide](../../../docs/domaines/securite-multi-tenant.md)
for membership, active tenant, resource scope and privileged clients. For
company-scoped lists and lookups, resolve the active company on the server and
apply that scope to every read, including related records. Exercise isolation
with an actor who belongs to both companies and cover missing active context
when the operation requires one. For company-owned references, check the
tenant on both sides, including direct database writes. When adding a second
foreign key between the same tables, check PostgREST embeds for ambiguity.

After a reviewed migration reaches main, use the [shared application
runbook](../../../supabase/README.md#appliquer-sur-une-base-partagée) for the
target, remote history, exact SQL and verification. Check the [owner approval
boundaries](../../../AGENTS.md#actions-requiring-the-owners-go) before running
the SQL. Record the application and checks actually performed in the
[shared application index](../../../docs/testing/shared-supabase-applications.json).
