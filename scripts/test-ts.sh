#!/usr/bin/env bash
# Run all TypeScript behavioral + unit tests (no live Foundry, no Docker).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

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

run_pkg_tests src/Orchestra.Agent
run_pkg_tests src/Orchestra.Harness
run_pkg_tests src/Orchestra.Pipeline
run_pkg_tests src/Orchestra.AgentClient
run_pkg_tests src/Orchestra.Cli
run_pkg_tests src/Orchestra.Worker

echo "All TypeScript tests passed."
