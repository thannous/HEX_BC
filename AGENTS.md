# MergeOne

MergeOne relie le lecteur de plans, le moteur de métré, l’assistant IA via
WebMCP et l’éditeur de devis pour que le chiffreur puisse établir rapidement
un prix HT, retrouver la source des quantités et valider celles qu’il retient.

An analysis request ends with findings. Deliver changes through a reviewed PR
with all required checks green and confirm its merge into protected `main`.
Repository delivery rules take precedence over a skill's defaults.
This repository is public. Use fictional fixtures and keep customer documents,
local settings and unpublished evidence out of Git and PRs.

When an instruction here contradicts the code, or the environment costs you
time (stale dependencies, a missing credential or skill, a check that fails
without your change), say so in your final report and in the PR's « Remaining
failures » line instead of working around it silently: this file and the
tooling are corrected from those reports.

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
For an authorized shared test, save the access file from the owner's private MergeOne Drive folder as `.private/shared-qa-credentials.json`, ignored by Git, with owner-only permissions.

When the owner asks to start the development server, run
`npm run supabase:local -- start` and then
`npm run dev:chatgpt -- --supabase=local --port 3001`, on the requested port
when one is given. Report the localhost URL and the path of the private login
file for the local test accounts.

Every local launch uses the local stack; only the hosted application reaches
production Supabase. When the owner asks for the local production build, run
`npm run supabase:local -- start` and then `npm run serve:local -- --port 3001`;
behind the HTTPS proxy add `--origin https://<name>[:<port>]`, and `--quick-login`
for the test accounts there.

## Review and delivery

Require independent read-only review for money, authorization, migrations,
concurrency, public contracts and cross-module implementation changes.
Open work PRs as drafts on the first push (`gh pr create --draft`). Keep
iterations in draft. Start required review alongside final local checks, batch
the fixes, then run `gh pr ready` on the final revision. For PRs targeting
`main`, this starts the six required checks.

Size local checks to the change. For a small UI change (wording, layout, one
screen's behaviour), run typecheck, lint and the touched modules' unit tests,
update affected journeys by reading them, and let PR CI run the journeys. Do not
run `e2e:army:ci` or `verify:pr` locally for it; reproduce a CI failure locally
only with the failing journey files. When a UI change alters what a page shows
by default (landing section, navigation, visible-by-default content), commit it,
then run once before the push the journey files `select-journeys` picks for it:

```sh
files=$(node scripts/tester-army/select-journeys.ts --event pull_request --base origin/main --head HEAD |
  jq -r '[.files[], .fullOnly.files[]] - ["e2e/army/critical/auth.setup.e2e.ts"] | unique | join(",")')
npm run e2e:army:ci -- full --files "$files"
```

When it picks every journey (a shared path), run only those the change can alter.

Group one round of the owner's remarks into one PR.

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

Interface text is written in French only (multi-language UI and the 15-catalog
CI check are disabled).

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
