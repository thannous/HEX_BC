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
deleting or overwriting shared data, or dropping a column or table. Get
scope-specific approval for a new provider and for spending. Apply a
reviewed migration after merge without a separate migration approval. Check
what its SQL does against these same boundaries.

## Runtime and workspaces

Shared Supabase serves production. Run writing campaigns on owned stacks.
A shared test requires an explicit request and the designated account and
tenant « ARMY TesterArmy QA ». Shared ad hoc SQL writes require approval for
the specific statement.

When the owner asks to start the development server, run
`npm run supabase:local -- start` and then
`npm run dev:chatgpt -- --supabase=local --port 3001`, on the requested port
when one is given. Report the localhost URL and the path of the private login
file for the local test accounts.

Use production Supabase only when the owner explicitly requests production for
that launch: `MERGEONE_ASSISTANT=1 npm run dev:prod:full -- --port 4200`.

## Review and delivery

Require independent read-only review for money, authorization, migrations,
concurrency, public contracts and cross-module implementation changes.
Start required review alongside final local checks and batch all review fixes
before the first push.

Once reviewed and threads are resolved, enable auto-merge
(`gh pr merge --auto --squash`, or `gh stack` with stacked auto-merge for
dependent PRs) and react to check notifications instead of polling.
When a run fails on an unchanged commit, rerun only its failed jobs
(`gh run rerun <run-id> --failed`).

## UI

Before using a UI SDK part or prop, read
`node_modules/@ui-sdk/react/docs/components/<name>.md`. For patterns outside
`src/components/ui` (disclosures, layout, CSS animations, scrollbars,
performance, platform APIs), follow Modern Web Guidance.

## Verification

`npm run verify:fast` is the inner loop. Run `npm run verify:pr` before pushing
a cross-cutting or high-risk change or to diagnose CI, with `-- --with-build`
when routes, Next.js config or bundling change. For behavior a user sees,
reuse the development server or an owned TesterArmy loop on the affected
journeys. Never push a speculative commit to test in CI.

In a new worktree, get dependencies with Storage Guard's `clone_deps.sh` and
copy `.next/cache/{eslint,verify-pr-node-compile,audit}` from an up-to-date
checkout.

## Tests

A test must turn red when the behavior it names breaks: before committing a new
test, break the production line it protects and watch it fail.
Assert the outcome (returned value, persisted row, request sent with its arguments),
not a constant, a static sentence, or what a mock was told to return. A fake
database must check the table and the filters it receives.
Add no second test of a branch another test already covers with the same input.
An e2e file that no suite runs is deleted or wired in the same PR.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
