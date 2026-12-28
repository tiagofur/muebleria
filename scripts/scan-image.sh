#!/usr/bin/env bash
# Checks a built production image (#461).
#
#   scan-image.sh IMAGE OUTPUT_DIR
#
# Fails when Alpine already publishes a newer version of an installed package.
# What has no fix yet is only reported: nobody could act on it. OUTPUT_DIR gets
# the contents of the image (CycloneDX) and the known vulnerabilities.
set -euo pipefail

image="$1"
out="$2"
mkdir -p "$out"

# "apk update" exits with the number of repositories that did not answer.
pending="$(docker run --rm --user 0 --entrypoint sh "$image" -c '
  apk update >/dev/null || exit 3
  apk version -l "<" | { grep -v "^Installed:" || [ $? -eq 1 ]; }')"

archive="$(mktemp)"
trap 'rm -f "$archive"' EXIT
docker save "$image" -o "$archive"

# osv-scanner exits with 1 when it finds something and higher when it breaks.
scan() {
  osv-scanner scan image --archive "$archive" --all-packages --verbosity error \
    --offline-vulnerabilities --download-offline-databases --format "$1" >"$2" || [ $? -eq 1 ]
  [ -s "$2" ]
}
scan cyclonedx-1 "$out/sbom.cdx.json"
scan markdown "$out/vulnerabilities.md"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  cat "$out/vulnerabilities.md" >>"$GITHUB_STEP_SUMMARY"
fi

if [ -n "$pending" ]; then
  echo "These packages of $image have a published fix that is not installed:" >&2
  echo "$pending" >&2
  exit 1
fi
echo "$image has every package fix that Alpine publishes. SBOM: $out/sbom.cdx.json"
