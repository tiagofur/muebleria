#!/usr/bin/env bash
# Run one isolated internal/storage test shard for #842.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COUNT="${1:?usage: backend-test-storage-shard.sh <count> <one-based-index> [hash|lpt] [timing-log]}"
INDEX="${2:?usage: backend-test-storage-shard.sh <count> <one-based-index> [hash|lpt] [timing-log]}"
STRATEGY="${3:-lpt}"
TIMINGS="${4:-${ROOT}/backend-go/testdata/storage-2026-10-03.timings}"
if [[ "${TIMINGS}" != /* ]]; then
  TIMINGS="${ROOT}/${TIMINGS}"
fi
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/granete-storage-shard.XXXXXX")"
trap 'rm -rf "${TMP_ROOT}"' EXIT INT TERM
STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
STARTED_SECONDS="$(date +%s)"

printf '[storage-shard] shard %s/%s strategy=%s started=%s\n' "${INDEX}" "${COUNT}" "${STRATEGY}" "${STARTED_AT}"

SHARD_ARGS=(shard -package ./internal/storage -count "${COUNT}" -index "${INDEX}" -strategy "${STRATEGY}")
SHARD_ARGS+=(-timings "${TIMINGS}")

cd "${ROOT}/backend-go"
go run ./cmd/testshard "${SHARD_ARGS[@]}" -format names >"${TMP_ROOT}/expected-roots"
go run ./cmd/testshard "${SHARD_ARGS[@]}" -format run >"${TMP_ROOT}/run-regex"
RUN_REGEX="$(cat "${TMP_ROOT}/run-regex")"
[ -n "${RUN_REGEX}" ] || { echo "storage shard has an empty run selection" >&2; exit 2; }

# The canonical runner creates a dedicated PostgreSQL cluster and preserves -p 1
# and -parallel 1. A slow GitHub runner exceeds Go's default 10m, so the limit is
# explicit. JSON is verified afterwards against the AST-selected roots.
"${ROOT}/scripts/backend-test.sh" -json -timeout=20m -run "${RUN_REGEX}" ./internal/storage | tee "${TMP_ROOT}/go-test.json"
REPORT="$(go run ./cmd/testshard verify -expected "${TMP_ROOT}/expected-roots" -json "${TMP_ROOT}/go-test.json")"
# Successful verification proves every selected root passed and that neither it
# nor any of its subtests skipped; only then may this summary state SKIP=0.
EXPECTED="$(wc -l <"${TMP_ROOT}/expected-roots" | tr -d ' ')"
EXECUTED="$(printf '%s\n' "${REPORT}" | python3 -c 'import json, sys; print(len(json.load(sys.stdin)["executed"]))')"
FINISHED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
ELAPSED="$(( $(date +%s) - STARTED_SECONDS ))"

printf '%s\n' "${REPORT}"
printf '[storage-shard] shard %s/%s expected=%s executed=%s PASS=%s FAIL=0 SKIP=0 duration=%ss finished=%s\n' \
  "${INDEX}" "${COUNT}" "${EXPECTED}" "${EXECUTED}" "${EXECUTED}" "${ELAPSED}" "${FINISHED_AT}"
