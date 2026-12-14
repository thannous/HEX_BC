#!/usr/bin/env bash
# A non-cone checkout sets core.sparseCheckout in the local config. A
# subsequent checkout disables it in worktree config, then drops that
# override before checking out the same SHA, re-enabling the old rules.
set -euo pipefail

[[ -n ${GITHUB_WORKSPACE:-} && "$GITHUB_WORKSPACE" -ef . ]]
[[ ${GITHUB_SHA:-} =~ ^[0-9a-f]{40}$ && "$(git rev-parse --verify HEAD)" == "$GITHUB_SHA" ]]
export GIT_TERMINAL_PROMPT=0 GIT_ALLOW_PROTOCOL=https GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
git -c credential.helper= -c http.extraHeader= -c core.hooksPath=/dev/null sparse-checkout disable
git ls-files -t | awk '!/^H / { bad = 1 } END { exit !NR || bad }'
git diff --quiet --no-ext-diff "$GITHUB_SHA" --
[[ "$(git rev-parse --verify HEAD)" == "$GITHUB_SHA" ]]
