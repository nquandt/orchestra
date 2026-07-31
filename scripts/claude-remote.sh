#!/usr/bin/env bash
# Start an interactive Claude Code session in this repo with Remote Control enabled,
# so the session can be driven from the Claude mobile/web apps.
#
# Usage:
#   scripts/claude-remote.sh                 # session named "orchestra"
#   scripts/claude-remote.sh my-name         # session named "my-name"
#   scripts/claude-remote.sh -- --model opus # extra flags passed through to claude
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if ! command -v claude >/dev/null 2>&1; then
  echo "claude-remote.sh: 'claude' CLI not found on PATH." >&2
  echo "Install it from https://claude.com/claude-code and re-run." >&2
  exit 1
fi

SESSION_NAME="${CLAUDE_REMOTE_SESSION_NAME:-orchestra}"
if [[ $# -gt 0 && "$1" != "--" ]]; then
  SESSION_NAME="$1"
  shift
fi
[[ "${1:-}" == "--" ]] && shift

echo "claude-remote.sh: starting Remote Control session '$SESSION_NAME' in $ROOT" >&2

exec claude --remote-control "$SESSION_NAME" "$@"
