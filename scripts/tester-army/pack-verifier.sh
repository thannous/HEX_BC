#!/usr/bin/env bash
# Stage only inputs to the native evidence verifier. No working tree files,
# npm modules, installed actions, Git metadata or previous results.
set -euo pipefail
out="${1:?expected destination}"
[[ "$(git rev-parse HEAD)" == "$GITHUB_SHA" ]]
node_path=$(node -p 'process.execPath')
node_root=$(dirname "$(dirname "$node_path")")
[[ -f "$node_root/LICENSE" && -x "$node_root/bin/node" ]]
[[ "$(node -p 'process.versions.node')" == "$(git show HEAD:.nvmrc)" ]]
sources=(.nvmrc package.json scripts/tester-army e2e/army .github/actions/aggregate-calc-v3)
git ls-tree -r HEAD -- "${sources[@]}" | awk '$1 != "100644" && $1 != "100755" { exit 1 }'
git archive --format=tar --output="$out/verifier.tar" HEAD -- "${sources[@]}"
tar -rf "$out/verifier.tar" -C "$node_root" bin/node LICENSE
zstd -q -1 -T2 "$out/verifier.tar" -o "$out/verifier.tar.zst"
digest=$(sha256sum "$out/verifier.tar.zst")
echo "receipt=$GITHUB_RUN_ID/$GITHUB_RUN_ATTEMPT/$GITHUB_SHA/$RUNNER_OS/$RUNNER_ARCH/${digest%% *}" >> "$GITHUB_OUTPUT"
