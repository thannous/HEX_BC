#!/bin/sh
set -eu
cd "$(dirname "$0")"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
java_dir=../android/app/src/main/java/fr/mergeone/mobile

case "${1:-all}" in
    android|ios|all) ;;
    *) echo "Usage: sh mobile/checks/run.sh [android|ios|all]" >&2; exit 2 ;;
esac
if [ "${1:-all}" != ios ]; then
    javac --release 17 -encoding UTF-8 -d "$scratch" "$java_dir/Workspace.java" "$java_dir/Lengths.java" \
        "$java_dir/Origin.java" "$java_dir/Reading.java" Checks.java
    java -cp "$scratch" fr.mergeone.mobile.Checks
fi
if [ "${1:-all}" != android ]; then
    swiftc ../ios/MergeOne/Workspace.swift ../ios/MergeOne/Lengths.swift ../ios/MergeOne/Reading.swift main.swift -o "$scratch/checks"
    "$scratch/checks"
fi
