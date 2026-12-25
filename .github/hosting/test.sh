#!/usr/bin/env bash
# Exercise the publishing checks without a remote, credentials or a network.
set -euo pipefail
scripts=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
export RUNNER_TEMP=$PWD GIT_CONFIG_GLOBAL=/dev/null
git init -q
git config user.name Fixture
git config user.email fixture@example.invalid
git commit -qm fixture --allow-empty
git update-ref refs/remotes/origin/main HEAD
git tag web-v1.9.9
git tag -a web-v1.10.0 -m fixture
git tag web-v2.0.0-rc.1
git tag terminal-v3.0.0
export GITHUB_SHA
GITHUB_SHA=$(git rev-parse HEAD)

mkdir staged
for file in index.html fireplace.jpg LICENSE-APACHE LICENSE-MIT private; do
  echo "$file" > "staged/$file"
done
stage() {
  export GITHUB_REF="refs/tags/$1"
  printf '%s\n%s\n' "$1" "$GITHUB_SHA" > staged/SOURCE.txt
  (cd staged && sha256sum --text index.html LICENSE-APACHE LICENSE-MIT fireplace.jpg SOURCE.txt > SHA256SUMS)
}
reject() {
  if bash "$scripts/prepare.sh" staged > log 2>&1 || [[ -e public ]]; then
    echo "Expected rejection of $1" >&2
    exit 1
  fi
}
stage web-v1.9.9
reject "a superseded release"
export GITHUB_REF=refs/tags/web-v1.10.0
reject "a valid ZIP for another tag"
stage web-v1.10.0
echo damaged >> staged/index.html
reject "a changed page"
echo index.html > staged/index.html
echo damaged >> staged/fireplace.jpg
reject "a changed link preview"
echo fireplace.jpg > staged/fireplace.jpg
bash "$scripts/prepare.sh" staged
cmp staged/SOURCE.txt public/version.txt
printf '%s\n' public/{LICENSE-APACHE.txt,LICENSE-MIT.txt,fireplace.jpg,index.html,version.txt} |
  diff -u - <(find public -type f | LC_ALL=C sort)

# Main gets its own tab title, link preview and content fingerprint. Keep
# the app bytes untouched and unrelated files out of the Pages artifact.
mkdir -p web/dist
cp staged/LICENSE-* .
cp staged/fireplace.jpg web/
cp staged/private web/dist/
cat > web/dist/index.html <<'HTML'
<html data-version="web-v1.10.0+1234567890abcdef" data-commit="abc123456789">
<head><title>TT Fireplace</title>
<meta property="og:title" content="TT Fireplace">
<meta property="og:url" content="https://fire.ttasks.app/">
<meta property="og:image" content="https://fire.ttasks.app/fireplace.jpg">
<style></style></head><body>https://fire.ttasks.app/</body></html>
HTML
node "$scripts/preview.mjs" preview
diff -u <(cd public && ls -1) <(cd preview && ls -1A)
grep -Fq '<title>TT Fireplace Preview</title>' preview/index.html
grep -Fq 'name="robots" content="noindex"' preview/index.html
grep -Fq 'property="og:image" content="https://tumbletoad.github.io/ttfp/fireplace.jpg"' preview/index.html
grep -Fq 'data-commit="abc123456789"' preview/index.html
grep -Fq 'data-preview data-version=' preview/index.html
diff -u <(tail -1 web/dist/index.html) <(tail -1 preview/index.html)
hash=$(sed 's/data-version="[^"]*" data-commit="[^"]*"/data-version="__VERSION__" data-commit="__COMMIT__"/' preview/index.html | sha256sum)
grep -Fq "web-v1.10.0+${hash:0:16}" preview/index.html
printf 'web-v1.10.0+%s\nabc123456789\n' "${hash:0:16}" | cmp - preview/version.txt
grep -Fq '<title>TT Fireplace</title>' web/dist/index.html
if grep -Fq 'data-preview' web/dist/index.html; then exit 1; fi
if node "$scripts/preview.mjs" web/dist 2>log; then
  echo "Accepted a nonempty Pages directory" >&2
  exit 1
fi

# A successful upload alone does not tell us which version would serve visitors.
version=11111111-2222-4333-8444-555555555555
old=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee
echo '{"type":"wrangler-session"}' > upload.jsonl
printf '{"type":"deploy","worker_name":"ttfireplace","version_id":"%s"}\n' "$version" >> upload.jsonl
check_active() {
  echo "$1" > active.json
  node "$scripts/check-active.mjs" upload.jsonl active.json
}
check_active "{\"versions\":[{\"version_id\":\"$version\",\"percentage\":100}]}"
for state in "{\"versions\":[{\"version_id\":\"$old\",\"percentage\":100}]}" \
             "{\"versions\":[{\"version_id\":\"$version\",\"percentage\":50},{\"version_id\":\"$old\",\"percentage\":50}]}" \
             '{"versions":[]}'; do
  if check_active "$state" > log 2>&1 || ! grep -q 'Leave the domain detached' log; then
    echo "Expected rejection of $state" >&2
    exit 1
  fi
done

# The first request sees the old version. Serve the prepared files thereafter.
sleep() { :; }
curl() {
  local url=${!#} type=text/plain
  [[ $url == https://fire.ttasks.app/* ]] || return 1
  local file=${url#https://fire.ttasks.app}
  if [[ $file == / ]]; then file+=index.html; type=text/html; fi
  if [[ $file == /fireplace.jpg ]]; then type=${preview_type:-image/jpeg}; fi
  echo "$url" >> requests
  if [[ ! -e live ]]; then echo stale > live; else cp "public$file" live || return 1; fi
  echo "200 $type; charset=utf-8"
}
(source "$scripts/verify.sh" staged) 2>log || { cat log >&2; exit 1; }
diff -u - requests <<'EXPECTED'
https://fire.ttasks.app/
https://fire.ttasks.app/
https://fire.ttasks.app/fireplace.jpg
https://fire.ttasks.app/version.txt
https://fire.ttasks.app/LICENSE-APACHE.txt
https://fire.ttasks.app/LICENSE-MIT.txt
EXPECTED
if (preview_type=text/html; source "$scripts/verify.sh" staged) 2>log; then
  echo "Accepted HTML instead of a preview image" >&2
  exit 1
fi
: > requests
echo stale > public/version.txt
if (source "$scripts/verify.sh" staged) 2>log; then
  echo "Accepted a stale version notice" >&2
  exit 1
fi
cp staged/SOURCE.txt public/version.txt
echo damaged >> public/LICENSE-MIT.txt
if (source "$scripts/verify.sh" staged) 2>log; then
  echo "Accepted a mismatched live license" >&2
  exit 1
fi
[[ $(grep -Fxc https://fire.ttasks.app/LICENSE-MIT.txt requests) == 6 ]]
echo "Web hosting checks passed."
