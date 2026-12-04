---
name: mergeone-verification
description: Choose final checks for a MergeOne change or release.
---

Match checks to the change with the [verification guide](../../../e2e/README.md#choisir-le-contrôle).

- For app behavior, choose the affected TesterArmy journeys; `npm run e2e:army:reach`
  helps find the suites. Check the user-visible or persisted result.
- For SQL and RLS, use `npm run db:ci:local`. For performance changes, measure
  representative data against the relevant [SQL](../../../docs/testing/large-estimate-statement-budget.md)
  or [browser](../../../docs/testing/tester-army-performance.md) budget.

Record the tested revision, environment and outcome using the [evidence guide](../../../e2e/README.md#lire-une-preuve).
