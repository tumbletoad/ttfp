#!/usr/bin/env bash
set -euo pipefail

check_site() {
  local file url type status
  for file in index.html fireplace.jpg SOURCE.txt LICENSE-APACHE LICENSE-MIT; do
    url=https://fire.ttasks.app/
    case "$file" in
      index.html) type=text/html ;;
      fireplace.jpg) url+="$file"; type=image/jpeg ;;
      SOURCE.txt) url+="version.txt"; type=text/plain ;;
      *) url+="$file.txt"; type=text/plain ;;
    esac
    status=$(curl --silent --show-error --max-time 10 --output "$RUNNER_TEMP/live" \
      --write-out '%{http_code} %{content_type}' "$url") || return 1
    if [[ ${status%%;*} != "200 $type" ]] || ! cmp -s "$RUNNER_TEMP/live" "$1/$file"; then
      echo "$url (HTTP $status) does not match the staged $file." >&2
      return 1
    fi
  done
}

# Edge locations can still serve the previous version just after deployment.
for attempt in {1..6}; do
  if check_site "$1"; then exit 0; fi
  if (( attempt < 6 )); then sleep 5; fi
done
exit 1
