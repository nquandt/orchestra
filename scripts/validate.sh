#!/usr/bin/env bash
# Single entry point for build+test — used by agents, local dev, and CI (via orca or JSR runner).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

CTX="${ORCHESTRA_PIPELINE_CONTEXT:-auto}"
WORKFLOW="${ORCHESTRA_PIPELINE_WORKFLOW:-validate}"

run_orca() {
  if [[ -x "$ROOT/orca" ]]; then
    if [[ ! -e "$ROOT/node_modules/@orchestra/pipeline" ]]; then
      if ! command -v bun >/dev/null 2>&1; then
        return 1
      fi
      echo "validate.sh: installing bun workspace for ./orca..." >&2
      (cd "$ROOT" && bun install)
    fi
    exec "$ROOT/orca" pipeline run "$WORKFLOW" --context "$CTX" "$@"
  fi
  if command -v orca >/dev/null 2>&1; then
    exec orca pipeline run "$WORKFLOW" --context "$CTX" "$@"
  fi
  return 1
}

run_bunx() {
  if ! command -v bun >/dev/null 2>&1; then
    return 1
  fi
  # JSR npm-compat name for @orchestra/pipeline (after publish)
  exec bunx --bun @jsr/orchestra__pipeline run "$WORKFLOW" --context "$CTX" --repo-dir "$ROOT" "$@"
}

# Prefer orca when developing in-repo; fall back to published JSR package in CI.
if run_orca "$@"; then
  :
elif run_bunx "$@"; then
  :
else
  echo "validate.sh: need ./orca, orca on PATH, or bun + @jsr/orchestra__pipeline" >&2
  exit 1
fi
