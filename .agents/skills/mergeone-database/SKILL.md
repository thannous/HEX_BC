---
name: mergeone-database
description: Change MergeOne schema, RLS or tenant access, or apply a reviewed migration.
---

- Use the [migration guide](../../../supabase/README.md#ajouter-une-migration-et-régénérer-les-types)
  for ordering, the manifest and generated types. Restamp only unapplied migrations.
- Follow the [tenant security guide](../../../docs/domaines/securite-multi-tenant.md).
  Scope company-owned reads and writes to the active company, including related
  records. When checking company isolation, use a member of two companies.
- For a shared migration, see the [application runbook](../../../supabase/README.md#appliquer-sur-une-base-partagée)
  and [repository approval rules](../../../AGENTS.md#actions-requiring-the-owners-go).
