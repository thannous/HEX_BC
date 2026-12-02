---
name: mergeone-verification
description: Choose final checks for a MergeOne change or release.
---

Use the [verification guide](../../../e2e/README.md#choisir-le-contrôle) to match
checks to the change, following the three-tier loop:

- **Tier 1 (`npm run verify:fast`)**: default inner-loop and pre-push sanity
  gate (parallel offline static guards, conditional `next typegen` + TS7
  `typecheck`, changed-file ESLint, and `vitest run --changed` with `vitest related`
  fallback on global config triggers). Pass `--base <ref>` (default `origin/main`)
  or `--verbose` when needed.
- **Tier 2 (`npm run verify:pr`)**: full local parity gate before pushing
  cross-cutting/high-risk changes or diagnosing CI; add `-- --with-build` when
  changing Next.js routes, `next.config.*`, or bundling (runs `verify:production`).
  Locally, `audit:signatures` reuses a 24 h receipt in
  `.next/cache/audit/signatures-verified.json` (`-- --fresh` or
  `MERGEONE_AUDIT_SIGNATURES_FRESH=1` forces re-verification) and
  `audit:dependencies` blocks only when dependency files changed vs `origin/main`
  (`DEPENDENCY_AUDIT_STRICT=1` or `-- --strict-audit` enforces blocking;
  `DEPENDENCY_AUDIT_ONLINE=1` runs live non-blocking). `npm run check:release`
  runs `check-quality.mjs --strict-audit` followed by `verify:production`.
- **Worktrees**: bootstrap dependencies with `clone_deps.sh` and seed
  `.next/cache/{eslint,typecheck,verify-pr-node-compile,audit}` when available
  (`eslint`, `verify-pr-node-compile`, and `audit` transfer across worktrees;
  `typecheck` binds to `cwd`).
- For documentation, check content, links and `git diff --check`.
- For app behavior, choose the affected TesterArmy journeys. `npm run e2e:army:reach`
  can help find relevant suites. Check the user-visible or persisted result.
- For local SQL and RLS checks, use `npm run db:ci:local`. For performance changes,
  measure representative data against the relevant [SQL](../../../docs/testing/large-estimate-statement-budget.md)
  or [browser](../../../docs/testing/tester-army-performance.md) budget.

Record the tested revision, environment and outcome using the [evidence guide](../../../e2e/README.md#lire-une-preuve).
