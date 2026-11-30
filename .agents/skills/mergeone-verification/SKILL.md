---
name: mergeone-verification
description: Choose final checks for a MergeOne change or release.
---

Use the [verification guide](../../../e2e/README.md#choisir-le-contrôle) to match
checks to the change.

- For documentation, check content, links and `git diff --check`.
- For app behavior, choose the affected TesterArmy journeys. `npm run e2e:army:reach`
  can help find relevant suites. Check the user-visible or persisted result.
- For local SQL and RLS checks, use `npm run db:ci:local`. For performance changes,
  measure representative data against the relevant [SQL](../../../docs/testing/large-estimate-statement-budget.md)
  or [browser](../../../docs/testing/tester-army-performance.md) budget.

Record the tested revision, environment and outcome using the [evidence guide](../../../e2e/README.md#lire-une-preuve).
