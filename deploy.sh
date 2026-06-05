#!/bin/bash
set -euo pipefail

#
# Orchestra — Deploy to Azure
#
# This script deploys the full Orchestra stack:
#   1. Custom infra via Bicep (Sandbox Group, Foundry, ACR, RBAC)
#   2. Aspire-managed resources via azd (Container Apps, SQL, Service Bus, Storage)
#   3. Worker Docker image pushed to ACR
#
# Prerequisites:
#   - az CLI authenticated (az login)
#   - azd CLI installed
#   - Docker running (for building worker image)
#   - .NET SDK 10+
#   - Node.js 24+ (for building frontend)
#
# Usage:
#   ./deploy.sh                          # deploy everything
#   ./deploy.sh --infra-only             # only deploy Bicep infra
#   ./deploy.sh --app-only               # only deploy Aspire app
#   ./deploy.sh --worker-only            # only build+push worker image
#

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# --- Configuration ---
SUBSCRIPTION="32eb45e9-dda3-45f8-9574-c6f85cafee1a"
RESOURCE_GROUP="${ORCHESTRA_RG:-orchestra-rg}"
LOCATION="${ORCHESTRA_LOCATION:-eastus2}"
BASE_NAME="${ORCHESTRA_BASE_NAME:-orchestra}"
AZD_ENV="${ORCHESTRA_AZD_ENV:-orchestra-prod}"

# --- Colors ---
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

log()  { echo -e "${GREEN}[orchestra]${NC} $1"; }
warn() { echo -e "${YELLOW}[orchestra]${NC} $1"; }
err()  { echo -e "${RED}[orchestra]${NC} $1" >&2; }

# --- Parse args ---
INFRA_ONLY=false
APP_ONLY=false
WORKER_ONLY=false

for arg in "$@"; do
  case $arg in
    --infra-only)  INFRA_ONLY=true ;;
    --app-only)    APP_ONLY=true ;;
    --worker-only) WORKER_ONLY=true ;;
    --help|-h)
      echo "Usage: $0 [--infra-only|--app-only|--worker-only]"
      exit 0
      ;;
  esac
done

# --- Preflight checks ---
log "Checking prerequisites..."

command -v az >/dev/null 2>&1    || { err "az CLI not found. Install: https://aka.ms/installazurecli"; exit 1; }
command -v azd >/dev/null 2>&1   || { err "azd CLI not found. Install: brew install azure-dev"; exit 1; }
command -v docker >/dev/null 2>&1 || { err "Docker not found"; exit 1; }
command -v dotnet >/dev/null 2>&1 || { err ".NET SDK not found"; exit 1; }

# Ensure correct subscription
CURRENT_SUB=$(az account show --query id -o tsv 2>/dev/null)
if [ "$CURRENT_SUB" != "$SUBSCRIPTION" ]; then
  log "Switching to subscription $SUBSCRIPTION..."
  az account set --subscription "$SUBSCRIPTION"
fi
log "Subscription: $(az account show --query name -o tsv)"

# --- Step 1: Deploy custom infra (Bicep) ---
deploy_infra() {
  log "=== Step 1: Deploying custom infrastructure (Bicep) ==="

  # Create resource group if it doesn't exist
  if ! az group show -n "$RESOURCE_GROUP" &>/dev/null; then
    log "Creating resource group: $RESOURCE_GROUP in $LOCATION"
    az group create -n "$RESOURCE_GROUP" -l "$LOCATION" -o none
  fi

  log "Deploying Bicep templates..."
  DEPLOY_OUTPUT=$(az deployment group create \
    --resource-group "$RESOURCE_GROUP" \
    --template-file infra/main.bicep \
    --parameters baseName="$BASE_NAME" location="$LOCATION" \
    --query properties.outputs \
    -o json)

  # Extract outputs
  ACR_LOGIN_SERVER=$(echo "$DEPLOY_OUTPUT" | jq -r '.acrLoginServer.value')
  ACR_NAME=$(echo "$DEPLOY_OUTPUT" | jq -r '.acrName.value')
  SANDBOX_GROUP=$(echo "$DEPLOY_OUTPUT" | jq -r '.sandboxGroupName.value')
  SANDBOX_MI=$(echo "$DEPLOY_OUTPUT" | jq -r '.sandboxGroupPrincipalId.value')
  FOUNDRY_ENDPOINT=$(echo "$DEPLOY_OUTPUT" | jq -r '.foundryEndpoint.value')
  FOUNDRY_NAME=$(echo "$DEPLOY_OUTPUT" | jq -r '.foundryName.value')

  log "Infrastructure deployed:"
  log "  ACR:           $ACR_LOGIN_SERVER"
  log "  Sandbox Group: $SANDBOX_GROUP"
  log "  Sandbox MI:    $SANDBOX_MI"
  log "  Foundry:       $FOUNDRY_ENDPOINT"

  # Save outputs for other steps
  cat > .deploy-outputs.json <<EOF
{
  "acrLoginServer": "$ACR_LOGIN_SERVER",
  "acrName": "$ACR_NAME",
  "sandboxGroup": "$SANDBOX_GROUP",
  "sandboxMI": "$SANDBOX_MI",
  "foundryEndpoint": "$FOUNDRY_ENDPOINT",
  "foundryName": "$FOUNDRY_NAME",
  "resourceGroup": "$RESOURCE_GROUP",
  "subscription": "$SUBSCRIPTION",
  "location": "$LOCATION"
}
EOF
  log "Outputs saved to .deploy-outputs.json"
}

# --- Step 2: Build and push worker image ---
deploy_worker() {
  log "=== Step 2: Building and pushing worker image ==="

  # Load outputs if they exist
  if [ -f .deploy-outputs.json ]; then
    ACR_LOGIN_SERVER=$(jq -r '.acrLoginServer' .deploy-outputs.json)
    ACR_NAME=$(jq -r '.acrName' .deploy-outputs.json)
  else
    err "No .deploy-outputs.json found. Run with --infra-only first or deploy everything."
    exit 1
  fi

  # Login to ACR
  log "Logging into ACR: $ACR_LOGIN_SERVER"
  az acr login --name "$ACR_NAME"

  # Build and push
  WORKER_IMAGE="$ACR_LOGIN_SERVER/orchestra-worker:latest"
  WORKER_IMAGE_SHA="$ACR_LOGIN_SERVER/orchestra-worker:$(git rev-parse --short HEAD 2>/dev/null || echo 'dev')"

  log "Building worker image..."
  docker build -t "$WORKER_IMAGE" -t "$WORKER_IMAGE_SHA" src/Orchestra.Worker/

  log "Pushing worker image..."
  docker push "$WORKER_IMAGE"
  docker push "$WORKER_IMAGE_SHA"

  log "Worker image pushed: $WORKER_IMAGE"
}

# --- Step 3: Build frontend ---
build_frontend() {
  log "=== Building frontend ==="
  cd src/Orchestra.Web
  npm ci --silent 2>/dev/null || npm install --silent
  npm run build
  cd "$SCRIPT_DIR"
  log "Frontend built: src/Orchestra.Web/dist/"
}

# --- Step 4: Deploy Aspire app via azd ---
deploy_app() {
  log "=== Step 3: Deploying Aspire application (azd) ==="

  # Build frontend first
  build_frontend

  # Initialize azd if not already done
  if [ ! -f azure.yaml ]; then
    log "Initializing azd..."
    azd init --from-code --environment "$AZD_ENV" --no-prompt
  fi

  # Set azd environment values
  azd env set AZURE_SUBSCRIPTION_ID "$SUBSCRIPTION" --no-prompt 2>/dev/null || true
  azd env set AZURE_LOCATION "$LOCATION" --no-prompt 2>/dev/null || true

  # Deploy
  log "Running azd up (provision + deploy)..."
  azd up --no-prompt

  log "Aspire app deployed!"
  log "Run 'azd show' to see endpoints."
}

# --- Execute ---
if $INFRA_ONLY; then
  deploy_infra
elif $APP_ONLY; then
  build_frontend
  deploy_app
elif $WORKER_ONLY; then
  deploy_worker
else
  deploy_infra
  deploy_worker
  deploy_app

  log ""
  log "=============================="
  log "  Orchestra deployed! 🎵"
  log "=============================="
  log ""
  log "Next steps:"
  log "  1. Run 'azd show' to see your app URL"
  log "  2. Configure the API with sandbox group and Foundry details from .deploy-outputs.json"
  log "  3. Submit a job and watch it run in ACA Sandboxes!"
fi
