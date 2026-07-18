#!/usr/bin/env bash
# TypeScript type safety check for all workspace packages.
# Verifies that all TypeScript files compile without errors across the monorepo.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PACKAGES=(
  "src/Orchestra.Agent"
  "src/Orchestra.Harness"
  "src/Orchestra.Pipeline"
  "src/Orchestra.AgentClient"
  "src/Orchestra.Cli"
  "src/Orchestra.Worker"
)

for pkg in "${PACKAGES[@]}"; do
  echo "==> typecheck ($pkg)"
  (
    cd "$pkg"
    bun run typecheck
  )
done

echo "All TypeScript packages passed type checking."
