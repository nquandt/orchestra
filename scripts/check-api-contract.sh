#!/usr/bin/env bash
# ADR-14: verify OpenAPI + api-types.ts match the current Orchestra.Api build.
#
# Sandbox (default): regenerate, then confirm a second regeneration is a no-op.
#   Uncommitted contract updates are OK — used by /validate, /commit, worker retry.
#
# CI (ORCHESTRA_CONTRACT_CHECK_COMMITTED=1): after regeneration, git diff must be
#   clean for contract paths — committed artifacts must match what the API produces.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

CONTRACT_DIR="src/Orchestra.ApiContract"
OPENAPI_DIR="src/Orchestra.Api/openapi"

echo "==> regenerating API contract"
./scripts/generate-api-types.sh

if [ "${ORCHESTRA_CONTRACT_CHECK_COMMITTED:-0}" = "1" ]; then
  echo "==> checking committed contract artifacts (CI mode)"
  git diff --exit-code -- "$CONTRACT_DIR" "$OPENAPI_DIR"
  echo "API contract committed artifacts match Orchestra.Api build"
  exit 0
fi

echo "==> checking contract sync (sandbox mode)"
snap=$(mktemp -d)
trap 'rm -rf "$snap"' EXIT
cp -r "$CONTRACT_DIR" "$snap/Orchestra.ApiContract"
cp -r "$OPENAPI_DIR" "$snap/openapi"

./scripts/generate-api-types.sh

if diff -rq "$snap/Orchestra.ApiContract" "$CONTRACT_DIR" >/dev/null &&
  diff -rq "$snap/openapi" "$OPENAPI_DIR" >/dev/null; then
  echo "API contract in sync with Orchestra.Api build"
  exit 0
fi

echo "error: API contract regeneration is not idempotent — second run changed output." >&2
diff -rq "$snap/Orchestra.ApiContract" "$CONTRACT_DIR" >&2 || true
diff -rq "$snap/openapi" "$OPENAPI_DIR" >&2 || true
exit 1
