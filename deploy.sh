#!/bin/bash
set -euo pipefail

#
# Orchestra — Deploy to Azure
#
# Current infrastructure (your values in deploy.local.env):
#   - Aspire RG / azd env — ORCHESTRA_AZURE_RESOURCE_GROUP, ORCHESTRA_AZD_ENV
#   - ACR — managed by azd (discovered at deploy time)
#   - Sandbox Group:  orchestra-sandbox-group       (managed by Bicep)
#   - Foundry:        orchestra-project             (created manually, has orchestra-project/project)
#   - SQL/SB/KV:      Aspire-managed
#
# Steps:
#   1. app   — azd up (Aspire: provision SQL/SB/Storage/KV/ACR + deploy Processor)
#   2. infra — Bicep (sandbox group + RBAC)
#   3. roles — aca CLI role assignments for API MI
#   3b. db    — orchestradb-v2 MI grant + Container App connection strings
#   3c. db-access — add your public IP to SQL firewall + print AAD connection string
#   4. worker — build linux/amd64, push to ACR, update sandbox disk image
#   5. api        — build linux/amd64 with aca CLI, push to ACR, update Container App
#   6. processor  — build linux/amd64 with aca CLI, push to ACR, update Container App
#   7. entra      — Entra app registration (ORCA_TOKEN MI role + Azure CLI pre-auth)
#
# All Azure Container App env/secret updates go through this script — do not run ad-hoc az commands.
#
# Usage:
#   ./deploy.sh              # full deploy
#   ./deploy.sh --app        # azd only (Aspire templates → orchestradb-v2)
#   ./deploy.sh --infra      # Bicep only
#   ./deploy.sh --db         # orchestradb-v2 MI access + connection strings only (no image build)
#   ./deploy.sh --db-access  # add your IP to SQL firewall + print AAD connection string
#   ./deploy.sh --worker     # worker image + sandbox disk
#   ./deploy.sh --api        # API image (+ entra auth); SPA rebuild uses --no-cache by default
#   ./deploy.sh --web        # alias for --api (React SPA is bundled in API image)
#   ./deploy.sh --processor  # Processor image (aca CLI for sandbox cleanup)
#   ./deploy.sh --entra      # Entra only (app role for API MI + Azure CLI pre-auth)
#   ./deploy.sh --api --no-cache   # force fresh docker layers (all selected image builds)
#   ./deploy.sh --api --cache      # allow docker layer cache for API (faster; SPA may be stale)
#

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Local deploy config (gitignored). Copy deploy.env.example → deploy.local.env
if [ -f "$SCRIPT_DIR/deploy.local.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$SCRIPT_DIR/deploy.local.env"
  set +a
fi

# --- Config (set in deploy.local.env — see deploy.env.example) ---
SUBSCRIPTION="${ORCHESTRA_AZURE_SUBSCRIPTION_ID:-}"
RG="${ORCHESTRA_AZURE_RESOURCE_GROUP:-}"
AZD_ENV="${ORCHESTRA_AZD_ENV:-}"
LOCATION="${ORCHESTRA_AZURE_LOCATION:-centralus}"
SANDBOX_GROUP="${ORCHESTRA_SANDBOX_GROUP:-orchestra-sandbox-group}"
FOUNDRY_RESOURCE="${ORCHESTRA_FOUNDRY_RESOURCE:-orchestra-project}"
FOUNDRY_PROJECT="${ORCHESTRA_FOUNDRY_PROJECT:-$FOUNDRY_RESOURCE}"
ACA_SANDBOX_MANAGED_IDENTITY=""  # set after azd discovers the MI
ENTRA_APP_CLIENT_ID="${ORCHESTRA_ENTRA_APP_CLIENT_ID:-}"
ENTRA_TENANT_ID="${ORCHESTRA_ENTRA_TENANT_ID:-}"
ENTRA_APP_ROLE="Orchestra.Worker"
# Microsoft first-party app — lets `az account get-access-token --resource api://<clientId>` work
# (Display name: "Microsoft Azure CLI"; NOT 04b07795-8ddb-461a-bbee-02f9e1bbf23b)
ENTRA_AZCLI_CLIENT_ID="04b07795-8ddb-461a-bbee-02f9e1bf7b46"

# --- Helpers ---
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
log()  { echo -e "${GREEN}[orchestra]${NC} $1" >&2; }
warn() { echo -e "${YELLOW}[orchestra]${NC} $1" >&2; }
die()  { echo -e "${RED}[orchestra][ERROR]${NC} $1" >&2; exit 1; }

require_deploy_config() {
  if [ -z "$SUBSCRIPTION" ] || [ -z "$RG" ] || [ -z "$AZD_ENV" ]; then
    die "Missing deploy config. Copy deploy.env.example to deploy.local.env and set ORCHESTRA_AZURE_SUBSCRIPTION_ID, ORCHESTRA_AZURE_RESOURCE_GROUP, and ORCHESTRA_AZD_ENV."
  fi
}

# Legacy orchestradb v1 env var — az errors if --remove-env-vars names a var that is not set.
remove_legacy_db_env_if_set() {
  local app=$1
  local present
  present=$(az containerapp show -n "$app" -g "$RG" \
    --query "properties.template.containers[0].env[?name=='ConnectionStrings__orchestradb'].name | [0]" \
    -o tsv 2>/dev/null || true)
  if [ -n "$present" ] && [ "$present" != "None" ]; then
    az containerapp update -n "$app" -g "$RG" \
      --remove-env-vars "ConnectionStrings__orchestradb" \
      -o none
  fi
}

# --- Parse args ---
DO_APP=false; DO_INFRA=false; DO_WORKER=false; DO_API=false; DO_PROCESSOR=false; DO_ENTRA=false; DO_DB=false; DO_DB_ACCESS=false; DO_ALL=false
# Docker: worker always rebuilds fresh (npm). API defaults to --no-cache (bundled SPA went stale once).
DOCKER_FORCE_NO_CACHE=false
DOCKER_ALLOW_API_CACHE=false
if [ $# -eq 0 ]; then DO_ALL=true; fi
for arg in "$@"; do
  case $arg in
    --app)    DO_APP=true ;;
    --infra)  DO_INFRA=true ;;
    --worker) DO_WORKER=true ;;
    --api)       DO_API=true ;;
    --web)       DO_API=true ;;
    --processor) DO_PROCESSOR=true ;;
    --entra)     DO_ENTRA=true ;;
    --db)        DO_DB=true ;;
    --db-access) DO_DB_ACCESS=true ;;
    --no-cache)  DOCKER_FORCE_NO_CACHE=true ;;
    --cache)     DOCKER_ALLOW_API_CACHE=true ;;
    --help|-h)
      echo "Usage: $0 [--app|--infra|--worker|--api|--web|--processor|--entra|--db|--db-access] [--no-cache|--cache]"
      echo "  --app       azd up (Aspire provision + deploy Processor)"
      echo "  --infra     Bicep (sandbox group, RBAC)"
      echo "  --worker    Worker OCI + sandbox disk image (always --no-cache)"
      echo "  --api       API OCI (with aca CLI) + update Container App (+ entra)"
      echo "  --web       Same as --api (React SPA is served from API container)"
      echo "  --processor Processor OCI (with aca CLI) + update Container App"
      echo "  --entra     Entra app registration (API MI app role + Azure CLI pre-auth)"
      echo "  --db        Sync orchestradb-v2 connection strings + MI db_owner (no image build)"
      echo "  --db-access Add your public IP to SQL firewall + print AAD connection string (az login required)"
      echo "  --no-cache  Force fresh docker build for selected images (default for --api/--web)"
      echo "  --cache     Allow docker layer cache for API (faster; risk stale SPA bundle)"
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

# Git SHA tags every image; BUILD_DATE busts SPA layer when layer cache mis-detects changes.
git_sha() {
  git rev-parse --short HEAD 2>/dev/null || echo 'dev'
}

# Shared docker build: linux/amd64, GIT_SHA build-arg, optional --no-cache.
# Usage: docker_build_image <dockerfile> <context> <acr-image-base> <always_no_cache:true|false>
docker_build_image() {
  local dockerfile=$1 context=$2 img_base=$3 always_no_cache=${4:-false}
  local sha build_date cache_args=()
  sha=$(git_sha)
  build_date=$(date -u +%Y-%m-%dT%H:%M:%SZ)

  if $always_no_cache || $DOCKER_FORCE_NO_CACHE; then
    cache_args=(--no-cache)
    log "Docker build: --no-cache (fresh layers)"
  elif [[ "$img_base" == *orchestra-api* ]] && ! $DOCKER_ALLOW_API_CACHE; then
    cache_args=(--no-cache)
    log "Docker build: --no-cache (API bundles SPA — use --cache to skip)"
  fi

  local -a build_cmd=(docker build --platform linux/amd64)
  if ((${#cache_args[@]})); then
    build_cmd+=("${cache_args[@]}")
  fi
  build_cmd+=(
    --build-arg "GIT_SHA=$sha"
    --build-arg "BUILD_DATE=$build_date"
    -t "$img_base:latest" -t "$img_base:$sha"
    -f "$dockerfile" "$context"
  )
  "${build_cmd[@]}" >&2

  echo "$sha"
}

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

# Discover Processor MI
discover_processor_mi() {
  PROCESSOR_MI_CLIENT=$(az containerapp show -n processor -g "$RG" \
    --query 'properties.template.containers[0].env[?name==`AZURE_CLIENT_ID`].value' \
    -o tsv 2>/dev/null) || die "Processor container app not found in $RG — run --app first"
  PROCESSOR_MI_PRINCIPAL=$(az identity list -g "$RG" \
    --query "[?clientId=='$PROCESSOR_MI_CLIENT'].principalId" -o tsv 2>/dev/null | head -1)
  log "Processor MI client=$PROCESSOR_MI_CLIENT principal=$PROCESSOR_MI_PRINCIPAL"
}

# Discover Azure SQL (Aspire-provisioned)
discover_sql() {
  SQL_SERVER=$(az sql server list -g "$RG" --query '[0].name' -o tsv 2>/dev/null) \
    || die "No SQL server in $RG — run --app first"
  SQL_FQDN=$(az sql server show -g "$RG" -n "$SQL_SERVER" --query fullyQualifiedDomainName -o tsv)
  SQL_ADMIN_MI=$(az identity list -g "$RG" --query "[?starts_with(name,'sql-admin')].name | [0]" -o tsv)
  log "SQL: $SQL_FQDN → orchestradb-v2"
}

# Shared orchestradb-v2 connection string pieces (plain env var — MI auth, no password)
discover_db_env() {
  discover_sql
  DB_CONN="Server=tcp:${SQL_FQDN},1433;Encrypt=True;Authentication=Active Directory Default;Database=orchestradb-v2"
  DB_JDBC="jdbc:sqlserver://${SQL_FQDN}:1433;database=orchestradb-v2;encrypt=true;trustServerCertificate=false"
  DB_URI="mssql://${SQL_FQDN}:1433/orchestradb-v2"
}

revision_suffix() {
  echo "r$(date -u +%Y%m%d%H%M%S)-$1"
}

# Grant Container Apps MI db_owner on orchestradb-v2 (Bicep deployment script)
ensure_sql_v2_access() {
  discover_sql
  discover_mi
  local MI_NAME MI_PRINCIPAL
  MI_NAME=$(az identity list -g "$RG" --query "[?clientId=='$ACA_SANDBOX_MANAGED_IDENTITY'].name | [0]" -o tsv)
  MI_PRINCIPAL=$(az identity show -g "$RG" -n "$MI_NAME" --query principalId -o tsv)
  log "Granting $MI_NAME db_owner on orchestradb-v2..."
  az deployment group create -g "$RG" \
    --template-file infra/sql-roles/sql-roles.module.bicep \
    --parameters \
      location="$LOCATION" \
      sql_outputs_name="$SQL_SERVER" \
      sql_outputs_sqlserveradminname="$SQL_ADMIN_MI" \
      principalId="$MI_PRINCIPAL" \
      principalName="$MI_NAME" \
      principalType="ServicePrincipal" \
    -o none
  log "SQL MI access configured for orchestradb-v2"
}

# Point api + processor Container Apps at orchestradb-v2 (not legacy orchestradb)
sync_db_connection() {
  discover_db_env
  local app rev
  for app in api processor; do
    rev=$(revision_suffix "$app")
    log "Syncing $app → orchestradb-v2..."
    if [ "$app" = "api" ]; then
      az containerapp update -n "$app" -g "$RG" \
        --revision-suffix "$rev" \
        --set-env-vars \
          "ConnectionStrings__orchestradb-v2=$DB_CONN" \
          "ORCHESTRADB_DATABASENAME=orchestradb-v2" \
          "ORCHESTRADB_HOST=$SQL_FQDN" \
          "ORCHESTRADB_JDBCCONNECTIONSTRING=$DB_JDBC" \
          "ORCHESTRADB_URI=$DB_URI" \
          "Sandbox__Provider=aca" \
          "Sandbox__Group=$SANDBOX_GROUP" \
          "Sandbox__ResourceGroup=$RG" \
          "Sandbox__SubscriptionId=$SUBSCRIPTION" \
          "Sandbox__Region=$LOCATION" \
          "Foundry__ResourceId=$FOUNDRY_RESOURCE" \
          "Foundry__ProjectId=$FOUNDRY_PROJECT" \
        -o none
      remove_legacy_db_env_if_set "$app"
    else
      az containerapp update -n "$app" -g "$RG" \
        --revision-suffix "$rev" \
        --set-env-vars \
          "ConnectionStrings__orchestradb-v2=$DB_CONN" \
          "ORCHESTRADB_DATABASENAME=orchestradb-v2" \
          "ORCHESTRADB_HOST=$SQL_FQDN" \
          "ORCHESTRADB_JDBCCONNECTIONSTRING=$DB_JDBC" \
          "ORCHESTRADB_URI=$DB_URI" \
        -o none
      remove_legacy_db_env_if_set "$app"
    fi
  done
  log "Container Apps configured for orchestradb-v2"
}

step_db() {
  require_deploy_config
  log "=== DB: orchestradb-v2 connection + MI access ==="
  ensure_sql_v2_access
  sync_db_connection
}

# Allow developer machine to reach Azure SQL (Entra auth — az login, not SQL password)
step_db_access() {
  require_deploy_config
  discover_db_env
  local MYIP RULE_NAME
  MYIP=$(curl -sf https://api.ipify.org 2>/dev/null || curl -sf https://ifconfig.me/ip 2>/dev/null || true)
  [ -n "$MYIP" ] || die "Could not detect public IP (needed for SQL firewall rule)"
  RULE_NAME="dev-$(whoami 2>/dev/null || echo access)"
  RULE_NAME=$(echo "$RULE_NAME" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9-' '-' | sed 's/-$//')

  log "=== DB access: firewall + connection string ==="
  log "Adding firewall rule '$RULE_NAME' for $MYIP on $SQL_SERVER..."
  az sql server firewall-rule create -g "$RG" -s "$SQL_SERVER" \
    -n "$RULE_NAME" \
    --start-ip-address "$MYIP" \
    --end-ip-address "$MYIP" \
    -o none
  warn "Firewall changes can take up to 5 minutes to propagate"

  cat <<EOF

Azure SQL (orchestradb-v2)
  Server:   $SQL_FQDN
  Database: orchestradb-v2
  Auth:     Azure AD (run 'az login' first — Entra-only, no SQL password)

Connection string:
  $DB_CONN

Export for local tools / dotnet tests:
  export ConnectionStrings__orchestradb-v2='$DB_CONN'

Quick checks:
  # Task counts by status
  sqlcmd -G -S "$SQL_FQDN" -d orchestradb-v2 -Q "SELECT Status, COUNT(*) AS Cnt FROM Tasks GROUP BY Status ORDER BY Status"

  # API filter sanity (after ./deploy.sh --api)
  orca task list --status completed

Remove firewall rule when done:
  az sql server firewall-rule delete -g $RG -s $SQL_SERVER -n $RULE_NAME

EOF
}

# --- Step 1: Aspire app ---
step_app() {
  require_deploy_config
  log "=== Step 1: Aspire app (azd up) ==="
  azd env select "$AZD_ENV" --no-prompt 2>/dev/null || true
  azd up --no-prompt
  log "Aspire deployed"
}

# --- Step 2: Bicep infra ---
step_infra() {
  require_deploy_config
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
  require_deploy_config
  log "=== Step 3: Sandbox group roles ==="
  discover_mi

  aca config set -s "$SUBSCRIPTION" 2>/dev/null || true
  aca config set -g "$RG" 2>/dev/null || true
  aca config sandbox set --group "$SANDBOX_GROUP" --region "$LOCATION" 2>/dev/null || true

  aca sandboxgroup role create \
    --role "Container Apps SandboxGroup Data Owner" \
    --principal-id "$API_MI_PRINCIPAL" \
    --group "$SANDBOX_GROUP" 2>&1 || warn "API sandbox role may already exist"

  discover_processor_mi
  aca sandboxgroup role create \
    --role "Container Apps SandboxGroup Data Owner" \
    --principal-id "$PROCESSOR_MI_PRINCIPAL" \
    --group "$SANDBOX_GROUP" 2>&1 || warn "Processor sandbox role may already exist"

  log "Sandbox roles assigned"
}

# --- Step 4: Worker image ---
step_worker() {
  require_deploy_config
  log "=== Step 4: Worker image ==="
  discover_acr
  az acr login --name "$ACR_NAME"
  az acr update -n "$ACR_NAME" --admin-enabled true -o none 2>/dev/null || true

  local SHA IMG
  IMG="$ACR_SERVER/orchestra-worker"

  log "Building worker (linux/amd64)..."
  SHA=$(docker_build_image src/Orchestra.Worker/Dockerfile src "$IMG" true)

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
  require_deploy_config
  log "=== Step 5: API image (with aca CLI) ==="
  discover_acr
  discover_mi
  az acr login --name "$ACR_NAME"

  local SHA IMG
  IMG="$ACR_SERVER/orchestra-api"

  log "Building API image (linux/amd64, SPA + aca CLI)..."
  SHA=$(docker_build_image src/Orchestra.Api/Dockerfile . "$IMG" false)

  docker push "$IMG:latest"
  docker push "$IMG:$SHA"
  log "API image pushed: $IMG:$SHA"

  log "Updating Container App..."
  ensure_sql_v2_access
  discover_db_env
  local API_URL REV_SUFFIX
  API_URL=$(az containerapp show -n api -g "$RG" --query 'properties.configuration.ingress.fqdn' -o tsv 2>/dev/null || true)
  [ -n "$API_URL" ] && API_URL="https://$API_URL"
  API_URL="${API_URL:-${ORCHESTRA_API_URL:-}}"
  [ -n "$API_URL" ] || die "Could not resolve API URL. Set ORCHESTRA_API_URL in deploy.local.env or ensure the api container app exists."
  REV_SUFFIX=$(revision_suffix api)

  az containerapp update -n api -g "$RG" \
    --image "$IMG:$SHA" \
    --revision-suffix "$REV_SUFFIX" \
    --set-env-vars \
      "ConnectionStrings__orchestradb-v2=$DB_CONN" \
      "ORCHESTRADB_DATABASENAME=orchestradb-v2" \
      "ORCHESTRADB_HOST=$SQL_FQDN" \
      "ORCHESTRADB_JDBCCONNECTIONSTRING=$DB_JDBC" \
      "ORCHESTRADB_URI=$DB_URI" \
      "ACA_SUBSCRIPTION=$SUBSCRIPTION" \
      "ACA_RESOURCE_GROUP=$RG" \
      "ACA_SANDBOX_GROUP=$SANDBOX_GROUP" \
      "ACA_REGION=$LOCATION" \
      "ACA_SANDBOX_MANAGED_IDENTITY=$ACA_SANDBOX_MANAGED_IDENTITY" \
      "Foundry__ResourceId=$FOUNDRY_RESOURCE" \
      "Foundry__ProjectId=$FOUNDRY_PROJECT" \
      "Sandbox__Provider=aca" \
      "Sandbox__Group=$SANDBOX_GROUP" \
      "Sandbox__ResourceGroup=$RG" \
      "Sandbox__SubscriptionId=$SUBSCRIPTION" \
      "Sandbox__Region=$LOCATION" \
      "Orchestra__ApiUrl=$API_URL" \
      "Orchestra__PublicUrl=$API_URL" \
      "Orchestra__WorkerTimeoutMs=3600000" \
      "Orchestra__PromptTimeoutMs=2700000" \
    -o none
  remove_legacy_db_env_if_set api

  log "API deployed: $IMG:$SHA"
}

# --- Step 6: Processor image ---
step_processor() {
  require_deploy_config
  log "=== Step 6: Processor image (with aca CLI) ==="
  discover_acr
  discover_mi
  discover_processor_mi
  az acr login --name "$ACR_NAME"

  local SHA IMG
  IMG="$ACR_SERVER/orchestra-processor"

  log "Building Processor image (linux/amd64)..."
  SHA=$(docker_build_image src/Orchestra.Processor/Dockerfile src "$IMG" false)

  docker push "$IMG:latest"
  docker push "$IMG:$SHA"
  log "Processor image pushed: $IMG:$SHA"

  log "Updating Processor Container App..."
  discover_processor_mi
  ensure_sql_v2_access

  local KV_NAME
  KV_NAME=$(az keyvault list -g "$RG" --query '[0].name' -o tsv 2>/dev/null || true)
  if [ -n "$KV_NAME" ] && [ -n "$PROCESSOR_MI_PRINCIPAL" ]; then
    az role assignment create \
      --role "Key Vault Secrets User" \
      --assignee "$PROCESSOR_MI_PRINCIPAL" \
      --scope "/subscriptions/$SUBSCRIPTION/resourceGroups/$RG/providers/Microsoft.KeyVault/vaults/$KV_NAME" \
      -o none 2>&1 || warn "Processor MI → KV role may already exist"
  fi

  local API_URL KV_URI REV_SUFFIX
  API_URL=$(az containerapp show -n api -g "$RG" --query 'properties.configuration.ingress.fqdn' -o tsv 2>/dev/null || true)
  [ -n "$API_URL" ] && API_URL="https://$API_URL"
  API_URL="${API_URL:-${ORCHESTRA_API_URL:-}}"
  [ -n "$API_URL" ] || die "Could not resolve API URL. Set ORCHESTRA_API_URL in deploy.local.env or ensure the api container app exists."
  KV_URI=$(az keyvault list -g "$RG" --query '[0].properties.vaultUri' -o tsv 2>/dev/null || true)
  discover_db_env
  REV_SUFFIX=$(revision_suffix processor)

  az containerapp update -n processor -g "$RG" \
    --image "$IMG:$SHA" \
    --revision-suffix "$REV_SUFFIX" \
    --set-env-vars \
      "ConnectionStrings__orchestradb-v2=$DB_CONN" \
      "ORCHESTRADB_DATABASENAME=orchestradb-v2" \
      "ORCHESTRADB_HOST=$SQL_FQDN" \
      "ORCHESTRADB_JDBCCONNECTIONSTRING=$DB_JDBC" \
      "ORCHESTRADB_URI=$DB_URI" \
      "ACA_SUBSCRIPTION=$SUBSCRIPTION" \
      "ACA_RESOURCE_GROUP=$RG" \
      "ACA_SANDBOX_GROUP=$SANDBOX_GROUP" \
      "ACA_REGION=$LOCATION" \
      "ACA_SANDBOX_MANAGED_IDENTITY=$PROCESSOR_MI_CLIENT" \
      "Sandbox__Provider=aca" \
      "Sandbox__Group=$SANDBOX_GROUP" \
      "Sandbox__ResourceGroup=$RG" \
      "Sandbox__SubscriptionId=$SUBSCRIPTION" \
      "Sandbox__Region=$LOCATION" \
      "Orchestra__ApiUrl=$API_URL" \
      "Orchestra__PublicUrl=$API_URL" \
      ${KV_URI:+KEYVAULT_URI=$KV_URI} \
    -o none
  remove_legacy_db_env_if_set processor

  log "Processor deployed: $IMG:$SHA"
}

# --- Step 7: Entra — authorize API MI for ORCA_TOKEN ---
# Entra app registrations are tenant-scoped (not RG/Bicep). Uses Microsoft Graph via az cli.
# Two mechanisms:
#   1. App role assignment — lets API MI acquire api://<clientId>/.default tokens (client credentials)
#   2. preAuthorizedApplications — Expose API "Authorized client applications" (admin-consent bypass)
step_entra_auth() {
  require_deploy_config
  log "=== Step 7: Entra auth (ORCA_TOKEN for API MI) ==="
  discover_mi

  local APP_OBJECT_ID APP_SP_ID MI_SP_ID
  APP_OBJECT_ID=$(az ad app show --id "$ENTRA_APP_CLIENT_ID" --query id -o tsv) \
    || die "Orchestra app registration $ENTRA_APP_CLIENT_ID not found"
  APP_SP_ID=$(az ad sp show --id "$ENTRA_APP_CLIENT_ID" --query id -o tsv 2>/dev/null || true)
  if [ -z "$APP_SP_ID" ]; then
    log "Creating service principal for Orchestra app registration..."
    APP_SP_ID=$(az ad sp create --id "$ENTRA_APP_CLIENT_ID" --query id -o tsv)
  fi

  # MI SP may take a few minutes to propagate after first container app deploy
  MI_SP_ID=$(az ad sp show --id "$ACA_SANDBOX_MANAGED_IDENTITY" --query id -o tsv 2>/dev/null || true)
  if [ -z "$MI_SP_ID" ]; then
    warn "API MI SP not found for client $ACA_SANDBOX_MANAGED_IDENTITY — retry after a few minutes"
    return 1
  fi
  log "API MI client=$ACA_SANDBOX_MANAGED_IDENTITY sp=$MI_SP_ID"

  # --- 1. Ensure application app role exists ---
  local APP_ROLE_ID
  APP_ROLE_ID=$(az ad app show --id "$ENTRA_APP_CLIENT_ID" \
    --query "appRoles[?value=='$ENTRA_APP_ROLE'].id | [0]" -o tsv)
  if [ -z "$APP_ROLE_ID" ] || [ "$APP_ROLE_ID" = "None" ]; then
    APP_ROLE_ID=$(uuidgen | tr '[:upper:]' '[:lower:]')
    local EXISTING_ROLES
    EXISTING_ROLES=$(az ad app show --id "$ENTRA_APP_CLIENT_ID" --query appRoles -o json)
    python3 - "$ENTRA_APP_CLIENT_ID" "$APP_ROLE_ID" "$ENTRA_APP_ROLE" "$EXISTING_ROLES" <<'PY'
import json, subprocess, sys
app_id, role_id, role_value, existing_json = sys.argv[1:5]
roles = json.loads(existing_json) if existing_json and existing_json != "null" else []
roles.append({
    "allowedMemberTypes": ["Application"],
    "description": "Allows Orchestra API MI to mint ORCA_TOKEN for worker sandboxes",
    "displayName": "Orchestra Worker",
    "id": role_id,
    "isEnabled": True,
    "value": role_value,
})
subprocess.run(["az", "ad", "app", "update", "--id", app_id, "--app-roles", json.dumps(roles)], check=True)
PY
    log "Created app role: $ENTRA_APP_ROLE ($APP_ROLE_ID)"
    # Refresh SP so new app role is visible
    APP_SP_ID=$(az ad sp show --id "$ENTRA_APP_CLIENT_ID" --query id -o tsv)
    APP_ROLE_ID=$(az ad app show --id "$ENTRA_APP_CLIENT_ID" \
      --query "appRoles[?value=='$ENTRA_APP_ROLE'].id | [0]" -o tsv)
  else
    log "App role $ENTRA_APP_ROLE already exists ($APP_ROLE_ID)"
  fi

  # Assign app role to API MI (idempotent)
  local EXISTING_ASSIGNMENT
  EXISTING_ASSIGNMENT=$(az rest --method GET \
    --uri "https://graph.microsoft.com/v1.0/servicePrincipals/$MI_SP_ID/appRoleAssignments" \
    --query "value[?appRoleId=='$APP_ROLE_ID'].id | [0]" -o tsv 2>/dev/null || true)
  if [ -z "$EXISTING_ASSIGNMENT" ] || [ "$EXISTING_ASSIGNMENT" = "None" ]; then
    az rest --method POST \
      --uri "https://graph.microsoft.com/v1.0/servicePrincipals/$MI_SP_ID/appRoleAssignments" \
      --headers "Content-Type=application/json" \
      --body "{\"principalId\":\"$MI_SP_ID\",\"resourceId\":\"$APP_SP_ID\",\"appRoleId\":\"$APP_ROLE_ID\"}" \
      -o none
    log "Assigned app role $ENTRA_APP_ROLE to API MI"
  else
    log "App role already assigned to API MI"
  fi

  # --- 2. Pre-authorize Azure CLI for delegated user_impersonation ---
  # Lets developers run: az account get-access-token --resource api://$ENTRA_APP_CLIENT_ID
  # Managed identities cannot be listed here — ORCA_TOKEN uses the app role above instead.
  local USER_SCOPE_ID
  USER_SCOPE_ID=$(az ad app show --id "$ENTRA_APP_CLIENT_ID" \
    --query "api.oauth2PermissionScopes[?value=='user_impersonation'].id | [0]" -o tsv)
  if [ -z "$USER_SCOPE_ID" ] || [ "$USER_SCOPE_ID" = "None" ]; then
    die "user_impersonation scope not found on Orchestra app registration"
  fi

  local PREAUTH_JSON
  PREAUTH_JSON=$(az ad app show --id "$ENTRA_APP_CLIENT_ID" --query api.preAuthorizedApplications -o json)
  local PREAUTH_UPDATED
  PREAUTH_UPDATED=$(python3 - "$ENTRA_AZCLI_CLIENT_ID" "$USER_SCOPE_ID" "$PREAUTH_JSON" <<'PY'
import json, sys
azcli_id, scope_id, existing_json = sys.argv[1:4]
existing = json.loads(existing_json) if existing_json and existing_json != "null" else []
for entry in existing:
    if entry.get("appId") == azcli_id:
        perms = set(entry.get("delegatedPermissionIds") or [])
        if scope_id in perms:
            print("unchanged")
            sys.exit(0)
        perms.add(scope_id)
        entry["delegatedPermissionIds"] = sorted(perms)
        print(json.dumps(existing))
        sys.exit(0)
existing.append({"appId": azcli_id, "delegatedPermissionIds": [scope_id]})
print(json.dumps(existing))
PY
)
  if [ "$PREAUTH_UPDATED" = "unchanged" ]; then
    log "Azure CLI already pre-authorized for user_impersonation"
  else
    local API_JSON
    API_JSON=$(az ad app show --id "$ENTRA_APP_CLIENT_ID" --query api -o json)
    local PATCH_BODY
    PATCH_BODY=$(python3 - "$PREAUTH_UPDATED" "$API_JSON" <<'PY'
import json, sys
preauth_json, api_json = sys.argv[1:3]
api = json.loads(api_json) if api_json and api_json != "null" else {}
api["preAuthorizedApplications"] = json.loads(preauth_json)
print(json.dumps({"api": api}))
PY
)
    az rest --method PATCH \
      --uri "https://graph.microsoft.com/v1.0/applications/$APP_OBJECT_ID" \
      --headers "Content-Type=application/json" \
      --body "$PATCH_BODY" \
      -o none
    log "Pre-authorized Azure CLI ($ENTRA_AZCLI_CLIENT_ID) for user_impersonation"
  fi

  log "Entra auth configured (app role $ENTRA_APP_ROLE → API MI; Azure CLI pre-auth for az get-access-token)"
}

# --- Execute ---
if $DO_ALL; then
  step_app
  step_infra
  step_roles
  step_db
  step_worker
  step_api
  step_processor
  step_entra_auth
  log ""
  log "================================"
  log "  Orchestra deployed! 🎵"
  log "================================"
else
  $DO_APP    && step_app
  $DO_INFRA  && step_infra
  $DO_INFRA  && step_roles
  $DO_DB     && step_db
  $DO_DB_ACCESS && step_db_access
  $DO_WORKER && step_worker
  $DO_API       && step_api
  $DO_PROCESSOR && step_processor
  if $DO_ENTRA || $DO_API; then
    step_entra_auth
  fi
fi
