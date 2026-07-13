#!/usr/bin/env bash
# Keep workspace packages on live source — never stale node_modules/.bun copies.
#
# Bun's hoisted linker can create nested node_modules/@orchestra/* symlinks that
# point into node_modules/.bun/... (cached snapshots). Those shadow the root
# symlinks (which point at src/) and go stale after edits — e.g. RemoteSessionStub
# lingering after remote-session.ts was implemented.
#
# Run automatically via root package.json postinstall (local dev only — Docker
# builds use `bun install --ignore-scripts`). Safe to run manually after pulling
# workspace package changes.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

command -v jq >/dev/null 2>&1 || { echo "link-workspace-packages: jq required" >&2; exit 1; }

mkdir -p "$ROOT/node_modules/@orchestra"

for pkg_json in "$ROOT"/src/Orchestra.*/package.json; do
  [[ -f "$pkg_json" ]] || continue
  name="$(jq -r '.name // empty' "$pkg_json")"
  [[ "$name" == @orchestra/* ]] || continue
  short="${name#@orchestra/}"
  src_dir="$(cd "$(dirname "$pkg_json")" && pwd)"
  ln -sfn "$src_dir" "$ROOT/node_modules/@orchestra/$short"
done

# Nested packages: drop @orchestra links so resolution hoists to root (live src).
for scope_dir in "$ROOT"/src/Orchestra.*/node_modules/@orchestra; do
  [[ -d "$scope_dir" ]] || continue
  rm -rf "$scope_dir"
done
