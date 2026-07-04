#!/usr/bin/env bash
# Export live Azure Container App env vars and RBAC for migration diffing.
# Requires: az login, deploy.local.env (or ORCHESTRA_* env vars).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$ROOT/infra/baseline"
mkdir -p "$OUT"

if [ -f "$ROOT/deploy.local.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/deploy.local.env"
  set +a
fi

RG="${ORCHESTRA_AZURE_RESOURCE_GROUP:-}"
SUB="${ORCHESTRA_AZURE_SUBSCRIPTION_ID:-}"

if [ -z "$RG" ]; then
  echo "Set ORCHESTRA_AZURE_RESOURCE_GROUP or create deploy.local.env" >&2
  exit 1
fi

if [ -n "$SUB" ]; then
  az account set --subscription "$SUB" 2>/dev/null || true
fi

TS=$(date -u +%Y%m%dT%H%M%SZ)

for app in api processor; do
  if az containerapp show -n "$app" -g "$RG" -o none 2>/dev/null; then
    az containerapp show -n "$app" -g "$RG" \
      -o json > "$OUT/${app}-containerapp-${TS}.json"
    echo "Wrote $OUT/${app}-containerapp-${TS}.json"
  else
    echo "Skip $app (not found in $RG)"
  fi
done

az role assignment list -g "$RG" -o json > "$OUT/rbac-${TS}.json" 2>/dev/null || true
echo "Wrote $OUT/rbac-${TS}.json"

echo "Baseline export complete → $OUT"
