#!/bin/bash
set -euo pipefail

#
# Orchestra — Deploy to Azure
#
# Current infrastructure:
#   - Aspire RG:      rg-orchestra-v2
#   - azd env:        orchestra-v2
#   - ACR:            acrmaylu52wmwjps.azurecr.io  (managed by azd)
#   - Sandbox Group:  orchestra-sandbox-group       (managed by Bicep)
#   - Foundry:        orchestra-project             (created manually, has orchestra-project/project)
#   - SQL/SB/KV:      Aspire-managed
#
# Steps:
#   1. app   — azd up (Aspire: provision SQL/SB/Storage/KV/ACR + deploy Processor)
#   2. infra — Bicep (sandbox group + RBAC)
#   3. roles — aca CLI role assignments for API MI
#   4. worker — build linux/amd64, push to ACR, update sandbox disk image
#   5. api   — build linux/amd64 with aca CLI, push to ACR, update Container App
#
# Usage:
#   ./deploy.sh              # full deploy
#   ./deploy.sh --app        # azd only
#   ./deploy.sh --infra      # Bicep only
#   ./deploy.sh --worker     # worker image + sandbox disk
#   ./deploy.sh --api        # API image
#

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# --- Config ---
SUBSCRIPTION="32eb45e9-dda3-45f8-9574-c6f85cafee1a"
RG="rg-orchestra-v2"
AZD_ENV="orchestra-v2"
LOCATION="centralus"
SANDBOX_GROUP="orchestra-sandbox-group"
FOUNDRY_RESOURCE="orchestra-project"
FOUNDRY_PROJECT="orchestra-project"
ACA_SANDBOX_MANAGED_IDENTITY=""  # set after azd discovers the MI

# --- Helpers ---
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
log()  { echo -e "${GREEN}[orchestra]${NC} $1"; }
warn() { echo -e "${YELLOW}[orchestra]${NC} $1"; }
die()  { echo -e "${RED}[orchestra][ERROR]${NC} $1" >&2; exit 1; }

# --- Parse args ---
DO_APP=false; DO_INFRA=false; DO_WORKER=false; DO_API=false; DO_ALL=false
if [ $# -eq 0 ]; then DO_ALL=true; fi
for arg in "$@"; do
  case $arg in
    --app)    DO_APP=true ;;
    --infra)  DO_INFRA=true ;;
    --worker) DO_WORKER=true ;;
    --api)    DO_API=true ;;
    --help|-h)
      echo "Usage: $0 [--app|--infra|--worker|--api]"
      echo "  --app     azd up (Aspire provision + deploy Processor)"
      echo "  --infra   Bicep (sandbox group, RBAC)"
      echo "  --worker  Worker OCI + sandbox disk image"
      echo "  --api     API OCI (with aca CLI) + update Container App"
      exit 0 ;;
  esac
done

# --- Preflight ---
log "Checking prerequisites..."
command -v az     >/dev/null 2>&1 || die "az CLI not found"
command -v azd    >/dev/null 2>&1 || die "azd CLI not found. brew install azure-dev"
command -v docker >/dev/null 2>&1 || die "Docker not found"
command -v aca    >/dev/null 2>&1 || die "aca CLI not found"
command -v dotnet >/dev/null 2>&1 || die ".NET SDK not found"

[ "$(az account show --query id -o tsv 2>/dev/null)" = "$SUBSCRIPTION" ] || {
  log "Switching to subscription $SUBSCRIPTION..."
  az account set --subscription "$SUBSCRIPTION"
}
log "Subscription: $(az account show --query name -o tsv)"

# Discover ACR from RG
discover_acr() {
  ACR_NAME=$(az acr list -g "$RG" --query '[0].name' -o tsv 2>/dev/null) \
    || die "No ACR in $RG — run --app first"
  ACR_SERVER="$ACR_NAME.azurecr.io"
  log "ACR: $ACR_SERVER"
}

# Discover API MI
discover_mi() {
  local MI_CLIENT_ID MI_PRINCIPAL_ID
  MI_CLIENT_ID=$(az containerapp show -n api -g "$RG" \
    --query 'properties.template.containers[0].env[?name==`AZURE_CLIENT_ID`].value' \
    -o tsv 2>/dev/null) || die "API container app not found in $RG — run --app first"
  MI_PRINCIPAL_ID=$(az identity list -g "$RG" \
    --query "[?clientId=='$MI_CLIENT_ID'].principalId" -o tsv 2>/dev/null | head -1)
  ACA_SANDBOX_MANAGED_IDENTITY="$MI_CLIENT_ID"
  API_MI_PRINCIPAL="$MI_PRINCIPAL_ID"
  log "API MI client=$MI_CLIENT_ID principal=$MI_PRINCIPAL_ID"
}

# --- Step 1: Aspire app ---
step_app() {
  log "=== Step 1: Aspire app (azd up) ==="
  azd env select "$AZD_ENV" --no-prompt 2>/dev/null || true
  azd up --no-prompt
  log "Aspire deployed"
}

# --- Step 2: Bicep infra ---
step_infra() {
  log "=== Step 2: Bicep infra (user MI, sandbox group, RBAC) ==="
  discover_mi

  # Get KV resource ID
  local KV_ID
  KV_ID=$(az keyvault list -g "$RG" --query '[0].id' -o tsv 2>/dev/null || true)

  DEPLOY_OUTPUT=$(az deployment group create \
    --resource-group "$RG" \
    --template-file infra/custom.bicep \
    --parameters \
      apiManagedIdentityPrincipalId="$API_MI_PRINCIPAL" \
    --query properties.outputs \
    -o json)

  WORKER_MI_CLIENT=$(echo "$DEPLOY_OUTPUT" | python3 -c "import sys,json; print(json.load(sys.stdin)['workerMiClientId']['value'])" 2>/dev/null || true)
  WORKER_MI_PRINCIPAL=$(echo "$DEPLOY_OUTPUT" | python3 -c "import sys,json; print(json.load(sys.stdin)['workerMiPrincipalId']['value'])" 2>/dev/null || true)

  log "Worker MI: client=$WORKER_MI_CLIENT principal=$WORKER_MI_PRINCIPAL"

  # Grant worker MI → Foundry (idempotent)
  az role assignment create \
    --role "Cognitive Services OpenAI User" \
    --assignee "$WORKER_MI_PRINCIPAL" \
    --scope "/subscriptions/$SUBSCRIPTION/resourceGroups/$RG/providers/Microsoft.CognitiveServices/accounts/orchestra-project" \
    -o none 2>&1 || warn "Worker MI → Foundry role may already exist"

  # Grant worker MI → Key Vault Secrets User (idempotent)
  local KV_NAME
  KV_NAME=$(az keyvault list -g "$RG" --query '[0].name' -o tsv 2>/dev/null || true)
  if [ -n "$KV_NAME" ]; then
    az role assignment create \
      --role "Key Vault Secrets User" \
      --assignee "$WORKER_MI_PRINCIPAL" \
      --scope "/subscriptions/$SUBSCRIPTION/resourceGroups/$RG/providers/Microsoft.KeyVault/vaults/$KV_NAME" \
      -o none 2>&1 || warn "Worker MI → KV role may already exist"
  fi

  # Grant sandbox data owner to API MI (for aca CLI calls)
  aca sandboxgroup role create \
    --role "Container Apps SandboxGroup Data Owner" \
    --principal-id "$API_MI_PRINCIPAL" \
    --group "$SANDBOX_GROUP" 2>&1 || warn "Sandbox role may already exist"

  log "Bicep infra deployed"
}

# --- Step 3: Sandbox group roles for API MI ---
step_roles() {
  log "=== Step 3: Sandbox group roles ==="
  discover_mi

  aca config set -s "$SUBSCRIPTION" 2>/dev/null || true
  aca config set -g "$RG" 2>/dev/null || true
  aca config sandbox set --group "$SANDBOX_GROUP" --region "$LOCATION" 2>/dev/null || true

  aca sandboxgroup role create \
    --role "Container Apps SandboxGroup Data Owner" \
    --principal-id "$API_MI_PRINCIPAL" \
    --group "$SANDBOX_GROUP" 2>&1 || warn "Role may already exist"

  log "Sandbox roles assigned"
}

# --- Step 4: Worker image ---
step_worker() {
  log "=== Step 4: Worker image ==="
  discover_acr
  az acr login --name "$ACR_NAME"
  az acr update -n "$ACR_NAME" --admin-enabled true -o none 2>/dev/null || true

  local SHA; SHA=$(git rev-parse --short HEAD 2>/dev/null || echo 'dev')
  local IMG="$ACR_SERVER/orchestra-worker"

  log "Building worker (linux/amd64, --no-cache to pick up latest npm packages)..."
  docker build --platform linux/amd64 --no-cache \
    -t "$IMG:latest" -t "$IMG:$SHA" \
    -f src/Orchestra.Worker/Dockerfile src/

  docker push "$IMG:latest"
  docker push "$IMG:$SHA"
  log "Worker image pushed: $IMG:$SHA"

  # Delete old disk image, create new
  log "Updating sandbox disk image..."
  local ACR_PASS; ACR_PASS=$(az acr credential show -n "$ACR_NAME" --query 'passwords[0].value' -o tsv)

  local OLD_ID
  OLD_ID=$(aca sandboxgroup disk list -o json 2>/dev/null \
    | python3 -c "
import sys,json
try:
  for d in json.load(sys.stdin):
    if d.get('labels',{}).get('name')=='orchestra-worker':
      print(d['id']); break
except: pass
" 2>/dev/null || true)

  [ -n "$OLD_ID" ] && {
    log "Deleting old disk: $OLD_ID"
    echo "y" | aca sandboxgroup disk delete --id "$OLD_ID" 2>&1 || true
  }

  local DISK_ID
  DISK_ID=$(aca sandboxgroup disk create \
    --image "$IMG:latest" \
    --name orchestra-worker \
    --username "$ACR_NAME" \
    --token "$ACR_PASS" \
    -o json | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['id'])")

  log "Sandbox disk ready: $DISK_ID"
}

# --- Step 5: API image ---
step_api() {
  log "=== Step 5: API image (with aca CLI) ==="
  discover_acr
  discover_mi
  az acr login --name "$ACR_NAME"

  local SHA; SHA=$(git rev-parse --short HEAD 2>/dev/null || echo 'dev')
  local IMG="$ACR_SERVER/orchestra-api"

  log "Building API image (linux/amd64)..."
  docker build --platform linux/amd64 \
    -t "$IMG:latest" -t "$IMG:$SHA" \
    -f src/Orchestra.Api/Dockerfile src/

  docker push "$IMG:latest"
  docker push "$IMG:$SHA"
  log "API image pushed: $IMG:$SHA"

  log "Updating Container App..."
  az containerapp update -n api -g "$RG" \
    --image "$IMG:$SHA" \
    --set-env-vars \
      "ACA_SUBSCRIPTION=$SUBSCRIPTION" \
      "ACA_RESOURCE_GROUP=$RG" \
      "ACA_SANDBOX_GROUP=$SANDBOX_GROUP" \
      "ACA_REGION=$LOCATION" \
      "ACA_SANDBOX_MANAGED_IDENTITY=$ACA_SANDBOX_MANAGED_IDENTITY" \
      "Foundry__ResourceId=$FOUNDRY_RESOURCE" \
      "Foundry__ProjectId=$FOUNDRY_PROJECT" \
    -o none

  log "API deployed: $IMG:$SHA"
}

# --- Execute ---
if $DO_ALL; then
  step_app
  step_infra
  step_roles
  step_worker
  step_api
  log ""
  log "================================"
  log "  Orchestra deployed! 🎵"
  log "================================"
else
  $DO_APP    && step_app
  $DO_INFRA  && step_infra
  $DO_INFRA  && step_roles
  $DO_WORKER && step_worker
  $DO_API    && step_api
fi
