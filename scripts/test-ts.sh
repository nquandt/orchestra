#!/usr/bin/env bash
# Run all TypeScript behavioral + unit tests (no live Foundry, no Docker).
# Every package runs even if an earlier one fails; results are reported together.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PACKAGES=(
  src/Orchestra.Agent
  src/Orchestra.Harness
  src/Orchestra.Pipeline
  src/Orchestra.AgentClient
  src/Orchestra.Cli
  src/Orchestra.Worker
)

run_pkg_tests() {
  local dir="$1"
  echo "==> bun test ($dir)"
  (
    cd "$dir"
    if jq -e '.scripts.test' package.json >/dev/null 2>&1; then
      bun test
    else
      bun test src/
    fi
  )
}

declare -a RESULTS=()
failed=0

for pkg in "${PACKAGES[@]}"; do
  if run_pkg_tests "$pkg"; then
    RESULTS+=("pass  $pkg")
  else
    code=$?
    RESULTS+=("FAIL  $pkg (exit $code)")
    failed=1
  fi
done

echo
echo "===== TypeScript test summary ====="
for line in "${RESULTS[@]}"; do
  echo "  $line"
done
echo "==================================="

if [ "$failed" -ne 0 ]; then
  echo "Some TypeScript packages failed. See the summary above for which."
  exit 1
fi

echo "All TypeScript tests passed."
