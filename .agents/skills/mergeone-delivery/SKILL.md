---
name: mergeone-delivery
description: Prepare or follow a MergeOne pull request, or diagnose its CI.
---

- **Before the first push**: pass `npm run verify:fast` (Tier 1) — and
  `npm run verify:pr` (Tier 2; add `-- --with-build` for Next.js route, config,
  or bundling changes) for cross-cutting/high-risk changes — and batch all
  required independent review fixes locally. Never push speculative commits to
  "test in CI".
- **Pre-push hook**: enable `git config core.hooksPath .githooks` once per clone
  so `scripts/pre-push.mjs` checks `git diff --check`, changed-file ESLint,
  `check:repository-hygiene`, conditional `supabase:migrations:git-guard`, and
  conditional `typecheck` on a clean commit snapshot.
- **PR and async delivery**: use the [PR template](../../../.github/pull_request_template.md)
  to summarize the change, checks and any open issues. See
  [repository review and delivery rules](../../../AGENTS.md#review-and-delivery)
  for review and required checks. Once reviewed with threads resolved, enable
  auto-merge (`gh pr merge --auto --squash` for standalone PRs, or `gh stack`
  with stacked auto-merge `includeStack: true` per the
  [stacked PR guide](../../../docs/testing/tester-army-ci.md#pull-requests-empilées))
  and monitor checks reactively instead of polling idly.
- **Failing CI checks**: use the [CI runbook](../../../docs/testing/tester-army-ci.md#check-rouge-sur-une-pull-request)
  to diagnose a regression, an environment issue or a failure inherited from `main`.
  On an unchanged commit, rerun only failed jobs with `gh run rerun <run-id> --failed`.
