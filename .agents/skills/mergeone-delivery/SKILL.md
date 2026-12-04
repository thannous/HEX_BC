---
name: mergeone-delivery
description: Prepare or follow a MergeOne pull request, or diagnose its CI.
---

- Review, checks and merge follow the [repository rules](../../../AGENTS.md#review-and-delivery).
  Dependent PRs use `gh stack` with `includeStack: true`, per the
  [stacked PR guide](../../../docs/testing/tester-army-ci.md#pull-requests-empilées).
- For a failing check, use the [CI runbook](../../../docs/testing/tester-army-ci.md#check-rouge-sur-une-pull-request)
  to tell a regression from an environment issue or a failure inherited from `main`.
