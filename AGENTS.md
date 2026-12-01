# MergeOne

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
`MERGEONE_ASSISTANT=1 npm run dev:chatgpt -- --supabase=local --port 3001`.
Use the requested port if specified. Report the localhost URL and the private
login file path for the local test accounts.

Use production Supabase only when the owner explicitly requests production for
that launch. Run `MERGEONE_ASSISTANT=1 npm run dev:prod:full -- --port 4200`
or use the requested port.
Get scope-specific approval for new providers, spending, or access changes.

## UI components and web standards

Prefer `src/components/ui` (shadcn on Base UI) over raw HTML primitives or
`src/components/ui-legacy` whenever a matching component exists (dialogs,
sheets, popovers, tooltips, menus, comboboxes, tabs, buttons, form controls,
`NativeSelect`). Do not add new `src/components/ui-legacy` imports or legacy
`.btn-*`/`.form-*` classes. For patterns outside `src/components/ui` (such as
`<details>` disclosures, layout, CSS animations, scrollbars, performance and
platform APIs), follow Modern Web Guidance. Keep `src/styles/tokens.css` as
the color token source (`shadcn-bridge.css` is alias-only) and keep
`src/styles/estimate-frozen.css` outside `@layer`.

## Iteration and verification

Run focused local checks during implementation. Reuse the development
server for UI edits or an owned TesterArmy dev loop for repeated journeys.
Use Storage Guard's `clone_deps.sh` first for new worktrees.

When the change is ready, use `mergeone-verification` to choose the affected
checks. GitHub `quality-gate` runs the full PR checks. Run `npm run verify:pr`
locally when diagnosing CI or when a full local verdict is needed.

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
Start required review alongside final local checks and batch review fixes
before pushing. Use `mergeone-delivery` when the change is ready for PR delivery.

When a run fails on an unchanged commit, rerun only its failed jobs
(`gh run rerun <run-id> --failed`); their dependents, such as the final
`quality-gate` job, rerun with them. A new commit runs every job again.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
