---
name: mergeone-delivery
description: Prepare, review, stack or merge MergeOne PRs, diagnose red CI, or hand off multi-session work.
---

Branch from current `origin/main` and fetch before committing. Integrate main
into a standalone PR for a GitHub-reported conflict, a migration restamp or a
landed change the branch needs. Run `git diff --cached --check`. Use an
English Conventional Commit with the Linear ID when available. For a public API
change, update the [OpenAPI source](../../../src/lib/openapi/) and [generated
contract](../../../openapi.json) together.

Use the [review criteria in AGENTS.md](../../../AGENTS.md#review-and-delivery).
Give a required independent reviewer the stable diff, contract, consumers and
actual check results. Allow one full reading and one recheck of fixes. Block
for data loss or corruption, wider rights, changed amounts or failure of the
requested outcome. Name a follow-up PR for other findings. After round two the
delivering agent records the decision and reason.

Open a ready PR with the [PR template](../../../.github/pull_request_template.md).
Push once per finished task or review round so CI can run during review.
Enable automatic squash merge once review clears, or immediately when
independent review is optional. Confirm required checks and the final merge in
GitHub. Use the [red CI runbook](../../../docs/testing/tester-army-ci.md#check-rouge-sur-une-pull-request)
and [retry rules](../../../docs/testing/tester-army-ci.md#tentative-unique-et-quarantaine)
to diagnose failures on the PR's current revision. Fix regressions your merge
causes in the [post-merge campaigns](../../../docs/testing/tester-army-ci.md#campagnes-de-main-après-un-push).

Send independent changes to main separately. For dependent changes, follow
the [stack runbook](../../../docs/testing/tester-army-ci.md#pull-requests-empilées)
for the migration layer, immediate-base reviews, required checks and top-of-stack
merge. Use the stack extension's atomic, lease-checked push after reconciling
collaborators' work. Other force pushes and deleting work outside main require
the owner's agreement.

For multi-session work, resume from `STATE.md` in the canonical task outputs.
Update it with current status and dated owner decisions. Append events to the log.
