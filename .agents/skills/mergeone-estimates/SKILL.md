---
name: mergeone-estimates
description: Change estimate calculations, lifecycle, DPGF imports or takeoff in MergeOne.
---

Use the [calculation rules](../../../docs/metier/regles-de-calcul.md) and
[estimate lifecycle](../../../docs/metier/cycle-de-vie.md) for the affected
operation. Preserve integer cents, basis points and the rounding steps of the
version's engine. New estimates use engine 3 unless tenant policy selects 2.
Duplication keeps the source engine. Check snapshot freshness at approval and
issuance. Preserve issued or sealed amounts and their snapshots. Rollbacks on
v3 data must support v3 creation and snapshots.

For [DPGF imports](../../../docs/domaines/README.md#affaire-pièces-et-import),
keep raw rows, mappings and unified confirmation connected. Preserve CSV, XLS,
XLSX and PDF compatibility and provenance. On v3, normalize imported line hours
to the per-unit contract.

For takeoff, use the guides for [preparation](../../../docs/metier/preparation-metre.md)
and [measurement rules](../../../docs/metier/regles-metre.md). Preserve saved
scope, source provenance and the revision checked at confirmation. For changes
to workers, Storage, portal tokens or email side effects, verify the relevant
[server authorization and resource checks](../../../docs/domaines/securite-multi-tenant.md#documents-portail-et-effets-externes).
