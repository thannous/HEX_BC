#!/usr/bin/env bash
# An optional fast path for internal PRs. A missing, late or different
# release leaves setup-node fully responsible for the toolchain.
set -euo pipefail
version=26.12.1
digest=78014adc1cd831841572f1c308e148bf4251a9c22edcc963e7193bfca5dfdf74
dir=${NODE_RELEASE:-}
# Only an atomically published tree in the private job directory is
# eligible. An incomplete extraction falls back to setup-node.
[[ -n "$dir" && -f "$dir/runtime/.verified" && "$(<.nvmrc)" == "$version" ]] || exit 0
cd "$dir" || exit 0
[[ "$(<runtime/.verified)" == "$digest" ]] || exit 0
printf '%s  release.tar.gz\n' "$digest" | sha256sum -c - >/dev/null 2>&1 || exit 0
[[ -x runtime/bin/npm && -x runtime/bin/node && -f runtime/LICENSE ]] || exit 0
[[ "$(runtime/bin/node -p 'process.versions.node')" == "$version" ]] || exit 0
echo "$dir/runtime/bin" >> "$GITHUB_PATH"
echo "ready=true" >> "$GITHUB_OUTPUT"
