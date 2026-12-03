# MergeOne

MergeOne relie le lecteur de plans, le moteur de métré, l’assistant IA via
WebMCP et l’éditeur de devis pour que le chiffreur puisse établir rapidement
un prix HT, retrouver la source des quantités et valider celles qu’il retient.

An analysis request ends with findings. Deliver changes through a reviewed PR
with all required checks green and confirm its merge into protected `main`.
Repository delivery rules take precedence over a skill's defaults.
This repository is public. Use fictional fixtures and keep customer documents,
local settings and unpublished evidence out of Git and PRs.

## Actions requiring the owner's go

Get the requesting owner's explicit agreement before deploying, activating a
production feature, merging someone else's PR outside the task, changing
membership, roles, collaborators or keys, widening access to existing data,
deleting or overwriting shared data, or dropping a column or table. Apply a
reviewed migration after merge without a separate migration approval. Check
what its SQL does against these same boundaries.

## Runtime and workspaces

Shared Supabase serves production. Run writing campaigns on owned stacks.
A shared test requires an explicit request and the designated account and
tenant « ARMY TesterArmy QA ». Shared ad hoc SQL writes require approval for
the specific statement.

When the owner asks to start the development server, run
`npm run supabase:local -- start` and then
`npm run dev:chatgpt -- --supabase=local --port 3001`. On local Supabase the
launcher turns on the free features, the assistant included, and lists every
feature with its variable when it starts.
Use the requested port if specified. Report the localhost URL and the private
login file path for the local test accounts.

Use production Supabase only when the owner explicitly requests production for
that launch. Run `MERGEONE_ASSISTANT=1 npm run dev:prod:full -- --port 4200`
or use the requested port.
Get scope-specific approval for new providers, spending, or access changes.

## UI components and web standards

Prefer `src/components/ui` (shadcn on UI SDK) over raw HTML primitives or
`src/components/ui-legacy` whenever a matching component exists (dialogs,
sheets, popovers, tooltips, menus, comboboxes, tabs, buttons, form controls,
`NativeSelect`). Do not add new `src/components/ui-legacy` imports or legacy
`.btn-*`/`.form-*` classes. Before using a UI SDK part or prop, read
`node_modules/@ui-sdk/react/docs/components/<name>.md`; its popups open in the
top layer, so they take no `z-index` and whatever is appended to `<body>`
shows under them. Our wrappers render a popup into `<body>`, and one declared
in another popup's content into that content
(`src/components/ui/popup-container.tsx`); a tooltip is in the page from the
start, hidden, where it is declared or in the container of the popup around it.
For patterns outside `src/components/ui` (such as
`<details>` disclosures, layout, CSS animations, scrollbars, performance and
platform APIs), follow Modern Web Guidance. Keep `src/styles/tokens.css` as
the color token source (`shadcn-bridge.css` is alias-only) and keep
`src/styles/estimate-frozen.css` outside `@layer`.

## Iteration and verification

Use Storage Guard's `clone_deps.sh` first for new worktrees, and seed
`.next/cache/{eslint,typecheck,verify-pr-node-compile,audit}` from an up-to-date
checkout when available (`eslint`, `verify-pr-node-compile`, and `audit` transfer
across worktrees; `typecheck` binds to `cwd`) so fresh worktrees avoid cold-cache
penalties. Enable the local pre-push hook once per clone with
`git config core.hooksPath .githooks`.

Follow the three-tier verification loop:

1. **Tier 1 — Fast inner loop (`npm run verify:fast`)**: default feedback and
   pre-push sanity gate (~5–15 s warm). Runs four parallel lanes without hiding
   any red check: offline static guards (`supabase:migrations:git-guard`,
   `check:repository-hygiene`, `check:database-types`, `check:architecture`,
   `validate-openapi`), TS7 `typecheck` (running `next typegen` first when
   `src/app/**` or `next.config.*` changed), changed-file ESLint
   (`.next/cache/eslint/.eslintcache-fast`), and `vitest run --changed <base> --passWithNoTests`
   (falling back to `vitest related` on global triggers such as `package.json` or
   `vitest*.config.*`). Accepts `--base <ref>` (default `origin/main`) and `--verbose`.
2. **Tier 2 — Full local parity (`npm run verify:pr`)**: run before pushing
   cross-cutting or high-risk changes, or when diagnosing CI. Pass
   `-- --with-build` when changing Next.js routes, config, or bundling (runs
   `verify:production` after the parallel lanes). Locally, `audit:signatures`
   reuses a 24 h content-addressed receipt at
   `.next/cache/audit/signatures-verified.json` (force fresh with `-- --fresh` or
   `MERGEONE_AUDIT_SIGNATURES_FRESH=1`) and `audit:dependencies` matches CI PR
   scope (blocking only when dependency trigger files changed vs `origin/main`;
   override with `DEPENDENCY_AUDIT_STRICT=1`, `-- --strict-audit`, or
   `DEPENDENCY_AUDIT_ONLINE=1`). `npm run check:release` runs
   `node scripts/check-quality.mjs --strict-audit` (`DEPENDENCY_AUDIT_STRICT=1`
   and `MERGEONE_AUDIT_SIGNATURES_FRESH=1`) followed by `verify:production`.
3. **Tier 3 — Affected E2E / SQL and CI**: reuse the development server for UI
   edits or an owned TesterArmy dev loop for repeated journeys, and use
   `mergeone-verification` to choose affected TesterArmy or `db:ci:local` checks.
   GitHub `quality-gate` runs the PR checks; never push speculative commits to
   "test in CI".

## Tests

A test must turn red when the behavior it names breaks: before committing a new
test, break the production line it protects and watch it fail.
Assert the outcome (returned value, persisted row, request sent with its arguments),
not a constant, a static sentence, or what a mock was told to return. A fake
database must check the table and the filters it receives.
Add no snapshot, no structural pgTAP assertion (`has_table`, `has_column`) and no
second test of a branch another test already covers with the same input.
Wait on a condition, never on a fixed delay; flush the editor with Ctrl+S instead
of waiting for its 60 s automatic save unless that save is the subject.
A test that no command or workflow runs is deleted or wired in the same PR.

## Review and delivery

Require independent read-only review for money, authorization, migrations,
concurrency, public contracts and cross-module implementation changes.
Start required review alongside final local checks and batch all review fixes
before the first push. Keep `git config core.hooksPath .githooks` enabled so
`scripts/pre-push.mjs` validates `git diff --check`, changed-file ESLint,
`check:repository-hygiene`, conditional `supabase:migrations:git-guard`, and
conditional `typecheck` in a clean snapshot before any commit leaves the
workstation. Use `mergeone-delivery` when the change is ready for PR delivery.

Do not sit idle polling green CI runs: enable auto-merge
(`gh pr merge --auto --squash` for standalone PRs, or `gh stack` with stacked
auto-merge for dependent PRs) once reviewed and threads are resolved, and react
to check notifications.

When a run fails on an unchanged commit, rerun only its failed jobs
(`gh run rerun <run-id> --failed`); their dependents, such as the final
`quality-gate` job, rerun with them. A new commit runs every job again.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
