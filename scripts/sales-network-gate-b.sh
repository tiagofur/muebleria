#!/usr/bin/env bash
# Gate B of #462: the network of workshops works and keeps each one's data
# apart. Real PostgreSQL, application role, HTTP router and browser; a proof
# that is missing or skipped is a failure (docs/pilot-readiness.md).
#
#   scripts/sales-network-gate-b.sh                    everything
#   scripts/sales-network-gate-b.sh --stage postgres   without the browser
#   scripts/sales-network-gate-b.sh --stage browser    only the browser
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAGE=all
case "$#" in
  0) ;;
  2) [ "$1" = --stage ] || { echo 'Usage: sales-network-gate-b.sh [--stage all|postgres|browser]' >&2; exit 2; }
     STAGE="$2" ;;
  *) echo 'Usage: sales-network-gate-b.sh [--stage all|postgres|browser]' >&2; exit 2 ;;
esac
case "$STAGE" in all|postgres|browser) ;; *) echo 'Unknown Gate B stage' >&2; exit 2 ;; esac
OUTPUT="$(mktemp -d "${TMPDIR:-/tmp}/granete-gate-b.XXXXXX")"
trap 'rm -rf "${OUTPUT}"' EXIT INT TERM
cd "${ROOT}"
GATE=scripts/ci_sales_network_gate.py

if [ "$STAGE" != browser ]; then
  for package in tests/pilotreadiness internal/storage; do
    printf '[gate-b] %s\n' "$package"
    run="$(python3 "$GATE" pattern "$package")"
    PILOT_READINESS_GATE=1 scripts/backend-test.sh -v -count=1 -timeout=20m -run "$run" "./$package" 2>&1 | tee "${OUTPUT}/log"
    python3 "$GATE" verify "$package" "${OUTPUT}/log"
  done
fi
if [ "$STAGE" != postgres ]; then
  mapfile -t specs < <(python3 "$GATE" browser)
  [ "${#specs[@]}" -gt 0 ] || { echo '[gate-b] FAIL: no browser proofs' >&2; exit 1; }
  scripts/organization-browser-gate.sh "${specs[@]}" 2>&1 | tee "${OUTPUT}/browser"
  if grep -E -- '(^|[[:space:]])skipped(:|[[:space:]]|$)' "${OUTPUT}/browser" >/dev/null; then
    echo '[gate-b] FAIL: the browser reported a skipped proof' >&2
    exit 1
  fi
fi
printf '[gate-b] PASS stage=%s (a partial stage alone is not complete Gate B evidence)\n' "$STAGE"
