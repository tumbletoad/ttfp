#!/usr/bin/env bash
set -euo pipefail

# Checks for two tags can finish in either order. Never replace a newer release.
number='(0|[1-9][0-9]*)'
latest=$(git tag --merged refs/remotes/origin/main --sort=-version:refname --list 'web-v*' |
  grep -Ex "web-v$number\.$number\.$number" | sed -n '1p')
if [[ $GITHUB_REF != "refs/tags/$latest" ]]; then
  echo "Refusing to deploy $GITHUB_REF. The newest stable tag on main is $latest." >&2
  exit 1
fi

commit=$(git rev-parse HEAD)
if [[ $(git rev-parse --verify "$GITHUB_REF^{commit}") != "$commit" ||
      $(git rev-parse --verify "$GITHUB_SHA^{commit}") != "$commit" ]]; then
  echo "The tag, push and checkout must identify the same commit." >&2
  exit 1
fi
printf '%s\n%s\n' "$latest" "$commit" | cmp - "$1/SOURCE.txt"
licenses=(LICENSE-APACHE LICENSE-MIT)
(cd "$1" && sha256sum --text index.html "${licenses[@]}" fireplace.jpg SOURCE.txt | diff -u SHA256SUMS -)

mkdir public
cp "$1/index.html" "$1/fireplace.jpg" public/
cp "$1/SOURCE.txt" public/version.txt
for file in "${licenses[@]}"; do
  cp "$1/$file" "public/$file.txt"
done
