#!/usr/bin/env bash
#
# The pre-commit check. Every assertion here answers in seconds against the running compose stack,
# because none of them provisions a sandbox.
#
#   ./dev.sh                        # once
#   bash scripts/verify-fast.sh     # after every change
#
# This is the inner loop, not the gate. It covers the API surface — authorization, validation,
# governance, error paths — and deliberately proves nothing about a worker actually booting,
# cloning and answering over Service Bus. Before you push, run the full tier:
#
#   bash scripts/verify-local-stack.sh
#   bash scripts/verify-session-files.sh
#
# Both are slow for an honest reason (real sandboxes, a real model turn) and must not be made fast
# by weakening them — which is why they were split rather than trimmed.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

start=$(date +%s)
failed=0
declare -a RESULTS=()

run() { # run <label> <script...>
  local label="$1"; shift
  echo
  echo "############ $label ############"
  if "$@"; then
    RESULTS+=("pass  $label")
  else
    RESULTS+=("FAIL  $label")
    failed=1
  fi
}

# Needs no stack at all — scripted providers on both sides of the protocol — so it belongs in the
# inner loop even though it is the gate for the whole ACP harness.
run "ACP parity"                bash scripts/verify-acp-parity.sh
run "local stack (fast tier)"   bash scripts/verify-local-stack.sh --fast
run "session files (fast tier)" bash scripts/verify-session-files.sh --fast

echo
echo "===== fast verification summary ($(( $(date +%s) - start ))s) ====="
for line in "${RESULTS[@]}"; do echo "  $line"; done
echo "==============================================="

if [ "$failed" -ne 0 ]; then
  echo "Fast verification failed. See the summary above."
  exit 1
fi

echo "Fast verification passed. Run the full tier before pushing:"
echo "  bash scripts/verify-local-stack.sh && bash scripts/verify-session-files.sh"
