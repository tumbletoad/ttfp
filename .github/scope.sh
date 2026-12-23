#!/usr/bin/env bash
# No outputs means run everything. Narrow only a known PR merge, merge group
# or single push to main. Tags always get the edition's complete checks.
set -eu
[[ ${GITHUB_REF:-} != refs/tags/* && -n ${BASE:-} ]] || exit 0
parent=$(git rev-parse --verify -q HEAD^) || exit 0
[[ $parent == "$BASE" ]] || exit 0
roots=$(git diff-tree --name-only --no-renames --ignore-submodules=none "$BASE" HEAD --) || exit 0
[[ -n $roots ]] || exit 0

skip_web=true
skip_rust=true
skip_bench=true
while IFS= read -r path; do
  case "$path" in
    web|terminal|bench|docs)
      [[ -d "$path" && ! -L "$path" ]] || exit 0
      case "$path" in
        web) skip_web=false ;;
        terminal) skip_rust=false; skip_bench=false ;;
        bench) skip_bench=false ;;
      esac ;;
    README.md|AGENTS.md|CLAUDE.md|VISION.md) [[ -f "$path" && ! -L "$path" ]] || exit 0 ;;
    *) exit 0 ;;
  esac
done <<< "$roots"

echo "skip_web=$skip_web" >> "$GITHUB_OUTPUT"
echo "skip_rust=$skip_rust" >> "$GITHUB_OUTPUT"
echo "skip_bench=$skip_bench" >> "$GITHUB_OUTPUT"
echo "Skip Web $skip_web, Rust $skip_rust, benchmarks $skip_bench."
