#!/bin/bash
set -euo pipefail

#
# Orchestra — Deploy to Azure
#
# Cloud infrastructure: unified Bicep (infra/main.bicep)
# Image deploys: Docker build + ACR push + Container App revision update
# Operations outside Bicep: sandbox disk (aca CLI), Entra Graph, dev SQL firewall
#
# Usage:
#   ./deploy.sh              # full deploy (infra + worker + api + processor + entra)
#   ./deploy.sh --infra      # Bicep only (SQL, SB, KV, Container Apps, sandbox group, RBAC)
#   ./deploy.sh --worker     # worker image + sandbox disk
#   ./deploy.sh --api        # API image (+ entra)
#   ./deploy.sh --web        # alias for --api
#   ./deploy.sh --processor  # Processor image
#   ./deploy.sh --entra      # Entra app role + Azure CLI pre-auth
#   ./deploy.sh --db-access  # add your IP to SQL firewall + print AAD connection string
#   ./deploy.sh --job-token-key # create the agent job-token signing key if absent (never rotates)
#

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if [ -f "$SCRIPT_DIR/deploy.local.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$SCRIPT_DIR/deploy.local.env"
  set +a
fi

SUBSCRIPTION="${ORCHESTRA_AZURE_SUBSCRIPTION_ID:-}"
RG="${ORCHESTRA_AZURE_RESOURCE_GROUP:-}"
LOCATION="${ORCHESTRA_AZURE_LOCATION:-centralus}"
SANDBOX_GROUP="${ORCHESTRA_SANDBOX_GROUP:-orchestra-sandbox-group}"
FOUNDRY_RESOURCE="${ORCHESTRA_FOUNDRY_RESOURCE:-orchestra-project}"
FOUNDRY_PROJECT="${ORCHESTRA_FOUNDRY_PROJECT:-$FOUNDRY_RESOURCE}"
ENTRA_APP_CLIENT_ID="${ORCHESTRA_ENTRA_APP_CLIENT_ID:-}"
ENTRA_TENANT_ID="${ORCHESTRA_ENTRA_TENANT_ID:-}"
ENTRA_APP_ROLE="Orchestra.Worker"
ENTRA_AZCLI_CLIENT_ID="04b07795-8ddb-461a-bbee-02f9e1bf7b46"
ACA_SANDBOX_MANAGED_IDENTITY=""

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
log()  { echo -e "${GREEN}[orchestra]${NC} $1" >&2; }
warn() { echo -e "${YELLOW}[orchestra]${NC} $1" >&2; }
die()  { echo -e "${RED}[orchestra][ERROR]${NC} $1" >&2; exit 1; }

require_deploy_config() {
  if [ -z "$SUBSCRIPTION" ] || [ -z "$RG" ]; then
    die "Missing deploy config. Copy deploy.env.example to deploy.local.env and set ORCHESTRA_AZURE_SUBSCRIPTION_ID and ORCHESTRA_AZURE_RESOURCE_GROUP."
  fi
}

# Fresh CI runners have no ~/.aca config; local machines often already do.
# Export env vars (aca CLI reads them) and persist config for subsequent commands.
ensure_aca_config() {
  require_deploy_config
  export ACA_SUBSCRIPTION="$SUBSCRIPTION"
  export ACA_SANDBOX_GROUP="$SANDBOX_GROUP"
  aca config set -s "$SUBSCRIPTION" 2>/dev/null || true
  aca config set -g "$RG" 2>/dev/null || true
  aca config sandbox set --group "$SANDBOX_GROUP" --region "$LOCATION" 2>/dev/null || true
}

DO_INFRA=false; DO_WORKER=false; DO_API=false; DO_PROCESSOR=false; DO_ENTRA=false; DO_DB_ACCESS=false; DO_ALL=false
DO_JOB_TOKEN_KEY=false
DOCKER_FORCE_NO_CACHE=false
DOCKER_ALLOW_API_CACHE=false
if [ $# -eq 0 ]; then DO_ALL=true; fi
for arg in "$@"; do
  case $arg in
    --infra)      DO_INFRA=true ;;
    --worker)     DO_WORKER=true ;;
    --api)        DO_API=true ;;
    --web)        DO_API=true ;;
    --processor)  DO_PROCESSOR=true ;;
    --entra)      DO_ENTRA=true ;;
    --db-access)  DO_DB_ACCESS=true ;;
    --job-token-key) DO_JOB_TOKEN_KEY=true ;;
    --no-cache)   DOCKER_FORCE_NO_CACHE=true ;;
    --cache)      DOCKER_ALLOW_API_CACHE=true ;;
    --help|-h)
      sed -n '2,20p' "$0" | sed 's/^# \?//'
      exit 0 ;;
    --app|--db)
      die "Flag $arg removed. Use --infra (includes SQL MI grants). Bootstrap no longer requires azd."
      ;;
  esac
done

log "Checking prerequisites..."
command -v az     >/dev/null 2>&1 || die "az CLI not found"
command -v docker >/dev/null 2>&1 || die "Docker not found"
command -v aca    >/dev/null 2>&1 || die "aca CLI not found"
command -v dotnet >/dev/null 2>&1 || die ".NET SDK not found"

[ "$(az account show --query id -o tsv 2>/dev/null)" = "$SUBSCRIPTION" ] || {
  log "Switching to subscription $SUBSCRIPTION..."
  az account set --subscription "$SUBSCRIPTION"
}

git_sha() {
  git rev-parse --short HEAD 2>/dev/null || echo 'dev'
}

docker_build_image() {
  local dockerfile=$1 context=$2 img_base=$3 always_no_cache=${4:-false}
  local sha build_date cache_args=()
  sha=$(git_sha)
  build_date=$(date -u +%Y-%m-%dT%H:%M:%SZ)

  if $always_no_cache || $DOCKER_FORCE_NO_CACHE; then
    cache_args=(--no-cache)
  elif [[ "$img_base" == *orchestra-api* ]] && ! $DOCKER_ALLOW_API_CACHE; then
    cache_args=(--no-cache)
  fi

  local -a build_cmd=(docker build --platform linux/amd64)
  if ((${#cache_args[@]})); then build_cmd+=("${cache_args[@]}"); fi
  build_cmd+=(
    --build-arg "GIT_SHA=$sha"
    --build-arg "BUILD_DATE=$build_date"
    -t "$img_base:latest" -t "$img_base:$sha"
    -f "$dockerfile" "$context"
  )
  "${build_cmd[@]}" >&2
  echo "$sha"
}

discover_acr() {
  ACR_NAME=$(az acr list -g "$RG" --query '[0].name' -o tsv 2>/dev/null) \
    || die "No ACR in $RG — run --infra first"
  ACR_SERVER="$ACR_NAME.azurecr.io"
  log "ACR: $ACR_SERVER"
}

discover_mi() {
  local MI_CLIENT_ID MI_PRINCIPAL_ID
  MI_CLIENT_ID=$(az containerapp show -n api -g "$RG" \
    --query 'properties.template.containers[0].env[?name==`AZURE_CLIENT_ID`].value' \
    -o tsv 2>/dev/null) || die "API container app not found — run --infra first"
  MI_PRINCIPAL_ID=$(az identity list -g "$RG" \
    --query "[?clientId=='$MI_CLIENT_ID'].principalId" -o tsv 2>/dev/null | head -1)
  ACA_SANDBOX_MANAGED_IDENTITY="$MI_CLIENT_ID"
  API_MI_PRINCIPAL="$MI_PRINCIPAL_ID"
  log "API MI client=$MI_CLIENT_ID"
}

discover_processor_mi() {
  PROCESSOR_MI_CLIENT=$(az containerapp show -n processor -g "$RG" \
    --query 'properties.template.containers[0].env[?name==`AZURE_CLIENT_ID`].value' \
    -o tsv 2>/dev/null) || die "Processor container app not found — run --infra first"
  PROCESSOR_MI_PRINCIPAL=$(az identity list -g "$RG" \
    --query "[?clientId=='$PROCESSOR_MI_CLIENT'].principalId" -o tsv 2>/dev/null | head -1)
}

discover_sql() {
  SQL_SERVER=$(az sql server list -g "$RG" --query '[0].name' -o tsv 2>/dev/null) \
    || die "No SQL server in $RG — run --infra first"
  SQL_FQDN=$(az sql server show -g "$RG" -n "$SQL_SERVER" --query fullyQualifiedDomainName -o tsv)
}

discover_db_env() {
  discover_sql
  DB_CONN="Server=tcp:${SQL_FQDN},1433;Encrypt=True;Authentication=Active Directory Default;Database=orchestradb-v2"
}

revision_suffix() {
  echo "r$(date -u +%Y%m%d%H%M%S)-$1"
}

resolve_api_url() {
  local fqdn
  fqdn=$(az containerapp show -n api -g "$RG" --query 'properties.configuration.ingress.fqdn' -o tsv 2>/dev/null || true)
  if [ -n "$fqdn" ]; then
    echo "https://$fqdn"
  elif [ -n "${ORCHESTRA_API_URL:-}" ]; then
    echo "$ORCHESTRA_API_URL"
  else
    echo ""
  fi
}

step_infra() {
  require_deploy_config
  log "=== Bicep infra (unified stack) ==="

  local API_URL API_IMG PROC_IMG USE_EXISTING_SANDBOX USE_EXISTING_SQL MANAGE_RBAC
  API_URL=$(resolve_api_url)
  API_IMG="mcr.microsoft.com/k8se/quickstart:latest"
  PROC_IMG="mcr.microsoft.com/k8se/quickstart:latest"

  if [[ "${ORCHESTRA_USE_EXISTING_SANDBOX_GROUP:-auto}" == "auto" ]]; then
    if az resource show \
      --resource-group "$RG" \
      --resource-type "Microsoft.App/sandboxGroups" \
      --name "$SANDBOX_GROUP" \
      -o none 2>/dev/null; then
      USE_EXISTING_SANDBOX=true
    else
      USE_EXISTING_SANDBOX=false
    fi
  elif [[ "${ORCHESTRA_USE_EXISTING_SANDBOX_GROUP}" == "true" ]]; then
    USE_EXISTING_SANDBOX=true
  else
    USE_EXISTING_SANDBOX=false
  fi
  log "Sandbox group: useExistingSandboxGroup=$USE_EXISTING_SANDBOX (group=$SANDBOX_GROUP)"

  if az sql server list -g "$RG" --query '[0].name' -o tsv 2>/dev/null | grep -q .; then
    USE_EXISTING_SQL=true
  else
    USE_EXISTING_SQL=false
  fi
  log "SQL: useExistingSqlServer=$USE_EXISTING_SQL"

  if [[ "${ORCHESTRA_MANAGE_RBAC_ASSIGNMENTS:-auto}" == "auto" ]]; then
    MANAGE_RBAC=true
    local MI_CLIENT_ID MI_PRINCIPAL_ID
    MI_CLIENT_ID=$(az containerapp show -n api -g "$RG" \
      --query 'properties.template.containers[0].env[?name==`AZURE_CLIENT_ID`].value' \
      -o tsv 2>/dev/null || true)
    if [ -n "$MI_CLIENT_ID" ]; then
      MI_PRINCIPAL_ID=$(az identity list -g "$RG" \
        --query "[?clientId=='$MI_CLIENT_ID'].principalId" -o tsv 2>/dev/null | head -1)
      # MSYS_NO_PATHCONV: on Git Bash the leading-slash scope is rewritten to a Windows path
      # (C:/Program Files/Git/subscriptions/...), the lookup silently finds nothing, and `auto`
      # wrongly resolves to true — so a local deploy attempts RBAC that CI would skip.
      if [ -n "$MI_PRINCIPAL_ID" ] && MSYS_NO_PATHCONV=1 az role assignment list \
        --scope "/subscriptions/$SUBSCRIPTION/resourceGroups/$RG" \
        --assignee "$MI_PRINCIPAL_ID" \
        --role "Contributor" \
        --query '[0].id' -o tsv 2>/dev/null | grep -q .; then
        MANAGE_RBAC=false
      fi
    fi
  elif [[ "${ORCHESTRA_MANAGE_RBAC_ASSIGNMENTS}" == "true" ]]; then
    MANAGE_RBAC=true
  else
    MANAGE_RBAC=false
  fi
  log "RBAC: manageRbacAssignments=$MANAGE_RBAC"

  if az acr list -g "$RG" --query '[0].name' -o tsv 2>/dev/null | grep -q .; then
    discover_acr
    API_IMG="$ACR_SERVER/orchestra-api:latest"
    PROC_IMG="$ACR_SERVER/orchestra-processor:latest"
  fi

  DEPLOY_OUTPUT=$(az deployment group create \
    --resource-group "$RG" \
    --template-file infra/main.bicep \
    --parameters \
      location="$LOCATION" \
      subscriptionId="$SUBSCRIPTION" \
      sandboxGroupName="$SANDBOX_GROUP" \
      foundryResource="$FOUNDRY_RESOURCE" \
      foundryProject="$FOUNDRY_PROJECT" \
      entraTenantId="${ENTRA_TENANT_ID}" \
      entraClientId="${ENTRA_APP_CLIENT_ID}" \
      apiUrl="$API_URL" \
      apiImage="$API_IMG" \
      processorImage="$PROC_IMG" \
      workerMiClientId="${ORCHESTRA_SANDBOX_WORKER_MI_CLIENT_ID:-}" \
      tenancyMode="${ORCHESTRA_TENANCY_MODE:-}" \
      tenancyTenantId="${ORCHESTRA_TENANCY_TENANT_ID:-}" \
      useExistingSandboxGroup="$USE_EXISTING_SANDBOX" \
      useExistingSqlServer="$USE_EXISTING_SQL" \
      manageRbacAssignments="$MANAGE_RBAC" \
    --query properties.outputs \
    -o json)

  WORKER_MI_CLIENT=$(echo "$DEPLOY_OUTPUT" | python3 -c "import sys,json; print(json.load(sys.stdin)['workerMiClientId']['value'])" 2>/dev/null || true)
  log "Infra deployed. Worker MI client=$WORKER_MI_CLIENT"
}

step_roles() {
  require_deploy_config
  # Sandbox data-plane roles are managed out-of-band (once, by an owner) — the
  # CI service principal typically can't create role assignments. Opt back in
  # with ORCHESTRA_MANAGE_SANDBOX_ROLES=true.
  if [[ "${ORCHESTRA_SKIP_SANDBOX_ROLES:-}" == "true" ]] \
    || { [ -n "${GITHUB_ACTIONS:-}" ] && [[ "${ORCHESTRA_MANAGE_SANDBOX_ROLES:-}" != "true" ]]; }; then
    warn "Skipping sandbox role assignments (pre-assigned out-of-band). Set ORCHESTRA_MANAGE_SANDBOX_ROLES=true to manage them here."
    return 0
  fi
  log "=== Sandbox group roles (aca CLI) ==="
  discover_mi
  ensure_aca_config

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

discover_kv() {
  [ -n "${KV_NAME:-}" ] && return 0
  KV_NAME=$(az keyvault list -g "$RG" --query "[0].name" -o tsv 2>/dev/null || true)
  [ -n "$KV_NAME" ] || die "Could not find a Key Vault in $RG — run ./deploy.sh --infra first"
}

# Job-bound agent tokens (spec/openspecs/access-control.md).
#
# Created here rather than in Bicep, and ONLY when absent. Rotating this key invalidates every
# unexpired agent token at once: running jobs lose API access mid-flight and cannot renew, because
# renewal requires presenting a currently-valid token. Bicep's newGuid() would rotate on every
# deployment, so the key is generated once and left alone.
#
# To rotate deliberately, delete the secret and redeploy during a quiet window — expect running
# jobs to lose their credentials.
JOB_TOKEN_KEY_ENSURED=false
step_job_token_key() {
  $JOB_TOKEN_KEY_ENSURED && return 0
  require_deploy_config

  # Created once, by an owner, and never rotated — rotating invalidates every unexpired agent token
  # at once, and renewal cannot recover because renewal requires a currently-valid token. So this is
  # out-of-band work like step_roles, and CI has no business doing it.
  #
  # CI also cannot read the vault, so the "already present" check below returns false there and the
  # step would try to *create* a key that exists, failing with ForbiddenByRbac on setSecret. Skipping
  # is both the safer and the correct behaviour; granting CI write access to this secret would let a
  # pipeline bug take out every running job.
  if [ -n "${GITHUB_ACTIONS:-}" ] && [[ "${ORCHESTRA_MANAGE_JOB_TOKEN_KEY:-}" != "true" ]]; then
    warn "Skipping job-token signing key in CI — created once, out-of-band, by an owner (./deploy.sh --job-token-key)."
    JOB_TOKEN_KEY_ENSURED=true
    return 0
  fi

  discover_kv
  log "=== Job token signing key ==="
  JOB_TOKEN_KEY_ENSURED=true

  if az keyvault secret show --vault-name "$KV_NAME" --name job-token-signing-key -o none 2>/dev/null; then
    log "job-token-signing-key already present — leaving it alone (rotating it would break running jobs)"
    return 0
  fi

  local KEY
  # 48 bytes base64 -> comfortably over the 32-byte minimum HMAC-SHA256 requires.
  KEY=$(openssl rand -base64 48 2>/dev/null | tr -d '\n') || die "openssl is required to generate the job token signing key"
  [ ${#KEY} -ge 32 ] || die "Generated signing key is too short — refusing to continue"

  az keyvault secret set \
    --vault-name "$KV_NAME" \
    --name job-token-signing-key \
    --value "$KEY" \
    -o none || die "Failed to set job-token-signing-key in $KV_NAME"

  log "Generated job-token-signing-key in $KV_NAME (first deploy only)"
}

step_db_access() {
  require_deploy_config
  discover_db_env
  local MYIP RULE_NAME
  MYIP=$(curl -sf https://api.ipify.org 2>/dev/null || curl -sf https://ifconfig.me/ip 2>/dev/null || true)
  [ -n "$MYIP" ] || die "Could not detect public IP"
  RULE_NAME="dev-$(whoami 2>/dev/null || echo access)"
  RULE_NAME=$(echo "$RULE_NAME" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9-' '-' | sed 's/-$//')

  log "=== DB access: firewall + connection string ==="
  az sql server firewall-rule create -g "$RG" -s "$SQL_SERVER" \
    -n "$RULE_NAME" --start-ip-address "$MYIP" --end-ip-address "$MYIP" -o none

  cat <<EOF

Azure SQL (orchestradb-v2)
  Server:   $SQL_FQDN
  Database: orchestradb-v2
  Auth:     Azure AD (az login)

Connection string:
  $DB_CONN

EOF
}

step_worker() {
  require_deploy_config
  log "=== Worker image + sandbox disk ==="
  discover_acr
  ensure_aca_config
  az acr login --name "$ACR_NAME"
  az acr update -n "$ACR_NAME" --admin-enabled true -o none 2>/dev/null || true

  local SHA IMG="$ACR_SERVER/orchestra-worker"
  SHA=$(docker_build_image src/Orchestra.Worker/Dockerfile . "$IMG" true)
  docker push "$IMG:latest"
  docker push "$IMG:$SHA"

  local ACR_PASS OLD_ID DISK_ID
  ACR_PASS=$(az acr credential show -n "$ACR_NAME" --query 'passwords[0].value' -o tsv)
  OLD_ID=$(aca sandboxgroup disk list -o json 2>/dev/null \
    | python3 -c "import sys,json
try:
  for d in json.load(sys.stdin):
    if d.get('labels',{}).get('name')=='orchestra-worker':
      print(d['id']); break
except: pass" 2>/dev/null || true)
  [ -n "$OLD_ID" ] && echo "y" | aca sandboxgroup disk delete --id "$OLD_ID" 2>&1 || true

  local DISK_JSON
  if ! DISK_JSON=$(aca sandboxgroup disk create \
    --image "$IMG:latest" --name orchestra-worker \
    --username "$ACR_NAME" --token "$ACR_PASS" \
    -o json); then
    die "aca sandboxgroup disk create failed (403 = the deploy identity lacks the data-plane role on '$SANDBOX_GROUP'). Grant it once with:
  aca sandboxgroup role create --role \"Container Apps SandboxGroup Data Owner\" --principal-id <deploy SP object id> --group $SANDBOX_GROUP"
  fi
  DISK_ID=$(echo "$DISK_JSON" | python3 -c "import sys,json; print(json.load(sys.stdin)['id'])") \
    || die "Unexpected disk create output: $DISK_JSON"
  log "Sandbox disk ready: $DISK_ID"
}

step_api() {
  require_deploy_config
  # The API fails fast at startup without this secret, so ensure it before rolling a revision —
  # otherwise an image-only deploy (./deploy.sh --api, the common CI path) would ship a revision
  # that cannot boot.
  step_job_token_key
  log "=== API image ==="
  discover_acr
  az acr login --name "$ACR_NAME"

  local SHA IMG="$ACR_SERVER/orchestra-api" REV
  SHA=$(docker_build_image src/Orchestra.Api/Dockerfile . "$IMG" false)
  docker push "$IMG:latest"
  docker push "$IMG:$SHA"

  REV=$(revision_suffix api)
  az containerapp update -n api -g "$RG" \
    --image "$IMG:$SHA" \
    --revision-suffix "$REV" \
    -o none
  log "API deployed: $IMG:$SHA"
}

step_processor() {
  require_deploy_config
  # Same as the API: the Processor provisions jobs and refuses to start without the signing key.
  step_job_token_key
  log "=== Processor image ==="
  discover_acr
  az acr login --name "$ACR_NAME"

  local SHA IMG="$ACR_SERVER/orchestra-processor" REV
  SHA=$(docker_build_image src/Orchestra.Processor/Dockerfile src "$IMG" false)
  docker push "$IMG:latest"
  docker push "$IMG:$SHA"

  REV=$(revision_suffix processor)
  az containerapp update -n processor -g "$RG" \
    --image "$IMG:$SHA" \
    --revision-suffix "$REV" \
    -o none
  log "Processor deployed: $IMG:$SHA"
}

step_entra_auth() {
  require_deploy_config
  log "=== Entra auth (ORCA_TOKEN) ==="
  discover_mi

  local APP_OBJECT_ID APP_SP_ID MI_SP_ID
  APP_OBJECT_ID=$(az ad app show --id "$ENTRA_APP_CLIENT_ID" --query id -o tsv) \
    || die "Entra app $ENTRA_APP_CLIENT_ID not found"
  APP_SP_ID=$(az ad sp show --id "$ENTRA_APP_CLIENT_ID" --query id -o tsv 2>/dev/null \
    || az ad sp create --id "$ENTRA_APP_CLIENT_ID" --query id -o tsv)

  MI_SP_ID=$(az ad sp show --id "$ACA_SANDBOX_MANAGED_IDENTITY" --query id -o tsv 2>/dev/null || true)
  [ -n "$MI_SP_ID" ] || die "API MI SP not found — retry after --infra"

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
    "description": "Orchestra API MI ORCA_TOKEN",
    "displayName": "Orchestra Worker",
    "id": role_id, "isEnabled": True, "value": role_value,
})
subprocess.run(["az", "ad", "app", "update", "--id", app_id, "--app-roles", json.dumps(roles)], check=True)
PY
    APP_ROLE_ID=$(az ad app show --id "$ENTRA_APP_CLIENT_ID" \
      --query "appRoles[?value=='$ENTRA_APP_ROLE'].id | [0]" -o tsv)
  fi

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
  fi

  local USER_SCOPE_ID PREAUTH_JSON PREAUTH_UPDATED
  USER_SCOPE_ID=$(az ad app show --id "$ENTRA_APP_CLIENT_ID" \
    --query "api.oauth2PermissionScopes[?value=='user_impersonation'].id | [0]" -o tsv)
  PREAUTH_JSON=$(az ad app show --id "$ENTRA_APP_CLIENT_ID" --query api.preAuthorizedApplications -o json)
  PREAUTH_UPDATED=$(python3 - "$ENTRA_AZCLI_CLIENT_ID" "$USER_SCOPE_ID" "$PREAUTH_JSON" <<'PY'
import json, sys
azcli_id, scope_id, existing_json = sys.argv[1:4]
existing = json.loads(existing_json) if existing_json and existing_json != "null" else []
for entry in existing:
    if entry.get("appId") == azcli_id:
        perms = set(entry.get("delegatedPermissionIds") or [])
        if scope_id in perms:
            print("unchanged"); sys.exit(0)
        perms.add(scope_id)
        entry["delegatedPermissionIds"] = sorted(perms)
        print(json.dumps(existing)); sys.exit(0)
existing.append({"appId": azcli_id, "delegatedPermissionIds": [scope_id]})
print(json.dumps(existing))
PY
)
  if [ "$PREAUTH_UPDATED" != "unchanged" ]; then
    local API_JSON PATCH_BODY
    API_JSON=$(az ad app show --id "$ENTRA_APP_CLIENT_ID" --query api -o json)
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
      --body "$PATCH_BODY" -o none
  fi
  log "Entra auth configured"
}

# Entra Graph changes require Directory admin on the Orchestra app registration.
# GHA OIDC only has Azure RBAC — skip unless --entra is explicit or running locally.
maybe_step_entra() {
  if $DO_ENTRA; then
    step_entra_auth
    return
  fi
  if ($DO_API || $DO_ALL) && [ -z "${GITHUB_ACTIONS:-}" ]; then
    step_entra_auth
    return
  fi
  if ($DO_API || $DO_ALL) && [ -n "${GITHUB_ACTIONS:-}" ]; then
    warn "Skipping Entra auth in CI — run ./deploy.sh --entra locally (requires Graph admin on Orchestra app)"
  fi
}

if $DO_ALL; then
  step_infra
  step_roles
  # Must precede step_api: the API reads Key Vault at startup, so the signing key has to
  # exist before the new revision boots or it comes up unable to mint job tokens.
  step_job_token_key
  step_worker
  step_api
  step_processor
  maybe_step_entra
  log "Orchestra deployed."
else
  $DO_INFRA      && step_infra
  $DO_INFRA      && step_roles
  $DO_INFRA      && step_job_token_key
  $DO_JOB_TOKEN_KEY && step_job_token_key
  $DO_DB_ACCESS  && step_db_access
  $DO_WORKER     && step_worker
  $DO_API        && step_api
  $DO_PROCESSOR  && step_processor
  maybe_step_entra
fi
