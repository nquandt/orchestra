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

mkdir -p "$ROOT/node_modules/@orchestra"

# MSYS `ln -s` on Windows creates reparse points Bun can't read (EACCES).
# Use real NTFS junctions there; plain symlinks elsewhere.
link_dir() {
  local src="$1" dst="$2"
  if [[ "${OS:-}" == "Windows_NT" ]]; then
    rm -rf "$dst"
    local win_src win_dst
    win_src="$(cygpath -w "$src")"
    win_dst="$(cygpath -w "$dst")"
    # `//J` survives MSYS path mangling (cmd sees `/J`); separate args keep spaces intact.
    cmd //c mklink //J "$win_dst" "$win_src" >/dev/null
  else
    ln -sfn "$src" "$dst"
  fi
}

for pkg_json in "$ROOT"/src/Orchestra.*/package.json; do
  [[ -f "$pkg_json" ]] || continue
  # No jq dependency — postinstall must work on a bare machine.
  name="$(sed -n 's/.*"name"[[:space:]]*:[[:space:]]*"\(@orchestra\/[^"]*\)".*/\1/p' "$pkg_json" | head -1)"
  [[ "$name" == @orchestra/* ]] || continue
  short="${name#@orchestra/}"
  src_dir="$(cd "$(dirname "$pkg_json")" && pwd)"
  link_dir "$src_dir" "$ROOT/node_modules/@orchestra/$short"
done

# Nested packages: drop @orchestra links so resolution hoists to root (live src).
for scope_dir in "$ROOT"/src/Orchestra.*/node_modules/@orchestra; do
  [[ -d "$scope_dir" ]] || continue
  rm -rf "$scope_dir"
done
