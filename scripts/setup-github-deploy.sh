#!/usr/bin/env bash
# One-time setup: Azure OIDC identity for GitHub Actions + repository secrets.
# See spec/deploy-ci.md
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

APP_NAME="${ORCHESTRA_GHA_APP_NAME:-orchestra-github-actions}"
REPO="${GITHUB_REPOSITORY:-}"

if [ -z "$REPO" ]; then
  REPO="$(git remote get-url origin 2>/dev/null | sed -E 's#.*github\.com[:/](.+)(\.git)?$#\1#' || true)"
fi
if [ -z "$REPO" ]; then
  echo "Set GITHUB_REPOSITORY (e.g. nquandt/orchestra) or run from a git clone with origin." >&2
  exit 1
fi

if [ -f deploy.local.env ]; then
  # shellcheck disable=SC1091
  source deploy.local.env
fi

SUBSCRIPTION="${ORCHESTRA_AZURE_SUBSCRIPTION_ID:-}"
RG="${ORCHESTRA_AZURE_RESOURCE_GROUP:-}"
TENANT_ID="${ORCHESTRA_ENTRA_TENANT_ID:-${AZURE_TENANT_ID:-}}"

for key in SUBSCRIPTION RG TENANT_ID; do
  if [ -z "${!key}" ]; then
    echo "Missing $key — copy deploy.env.example to deploy.local.env and fill in values." >&2
    exit 1
  fi
done

command -v az >/dev/null || { echo "az CLI required" >&2; exit 1; }

echo "==> Azure subscription: $SUBSCRIPTION"
echo "==> Resource group:     $RG"
echo "==> GitHub repository:    $REPO"
echo

# --- App registration (idempotent) ---
EXISTING_APP_ID="$(az ad app list --filter "displayName eq '$APP_NAME'" --query "[0].appId" -o tsv 2>/dev/null || true)"
if [ -n "$EXISTING_APP_ID" ] && [ "$EXISTING_APP_ID" != "null" ]; then
  APP_ID="$EXISTING_APP_ID"
  echo "Using existing app registration: $APP_NAME ($APP_ID)"
else
  APP_ID="$(az ad app create --display-name "$APP_NAME" --query appId -o tsv)"
  echo "Created app registration: $APP_NAME ($APP_ID)"
fi

if ! az ad sp show --id "$APP_ID" -o none 2>/dev/null; then
  az ad sp create --id "$APP_ID" -o none
  echo "Created service principal"
fi

OBJECT_ID="$(az ad sp show --id "$APP_ID" --query id -o tsv)"
RG_SCOPE="/subscriptions/${SUBSCRIPTION}/resourceGroups/${RG}"

add_federated_credential() {
  local name="$1"
  local subject="$2"
  if az ad app federated-credential show --id "$APP_ID" --federated-credential-id "$name" -o none 2>/dev/null; then
    echo "  federated credential exists: $name"
    return 0
  fi
  az ad app federated-credential create --id "$APP_ID" --parameters "{
    \"name\": \"$name\",
    \"issuer\": \"https://token.actions.githubusercontent.com\",
    \"subject\": \"$subject\",
    \"audiences\": [\"api://AzureADTokenExchange\"]
  }" -o none
  echo "  created federated credential: $name ($subject)"
}

echo "==> Federated credentials"
add_federated_credential "github-production" "repo:${REPO}:environment:production"
add_federated_credential "github-main" "repo:${REPO}:ref:refs/heads/main"
add_federated_credential "github-pull-request" "repo:${REPO}:pull_request"
add_federated_credential "github-jsr-tags" "repo:${REPO}:ref:refs/tags/pipeline-v*"

assign_role() {
  local role="$1"
  local scope="$2"
  if az role assignment list --assignee-object-id "$OBJECT_ID" --role "$role" --scope "$scope" --query "[0].id" -o tsv 2>/dev/null | grep -q .; then
    echo "  role exists: $role"
    return 0
  fi
  az role assignment create \
    --assignee-object-id "$OBJECT_ID" \
    --assignee-principal-type ServicePrincipal \
    --role "$role" \
    --scope "$scope" \
    -o none
  echo "  assigned: $role"
}

echo "==> RBAC on resource group"
assign_role "Contributor" "$RG_SCOPE"
assign_role "User Access Administrator" "$RG_SCOPE"

ACR_NAME="$(az acr list -g "$RG" --query "[0].name" -o tsv 2>/dev/null || true)"
if [ -n "$ACR_NAME" ] && [ "$ACR_NAME" != "null" ]; then
  ACR_SCOPE="/subscriptions/${SUBSCRIPTION}/resourceGroups/${RG}/providers/Microsoft.ContainerRegistry/registries/${ACR_NAME}"
  echo "==> RBAC on ACR ($ACR_NAME)"
  assign_role "AcrPush" "$ACR_SCOPE"
else
  echo "WARN: No ACR in $RG — skip AcrPush (run again after --infra)" >&2
fi

echo
echo "Azure OIDC identity ready:"
echo "  AZURE_CLIENT_ID=$APP_ID"
echo "  AZURE_TENANT_ID=$TENANT_ID"
echo

# --- GitHub secrets (optional; requires gh auth) ---
if ! command -v gh >/dev/null; then
  echo "Install GitHub CLI (brew install gh) and run: gh auth login"
  echo "Then re-run this script, or set secrets manually — see spec/deploy-ci.md"
  exit 0
fi

if ! gh auth status -h github.com >/dev/null 2>&1; then
  echo "Run: gh auth login"
  echo "Then re-run this script to push repository secrets."
  exit 0
fi

set_secret() {
  local name="$1"
  local value="$2"
  if [ -z "$value" ]; then
    echo "  skip (empty): $name"
    return 0
  fi
  echo "$value" | gh secret set "$name" --repo "$REPO"
  echo "  set: $name"
}

echo "==> GitHub repository secrets"
set_secret "AZURE_CLIENT_ID" "$APP_ID"
set_secret "AZURE_TENANT_ID" "$TENANT_ID"
set_secret "ORCHESTRA_AZURE_SUBSCRIPTION_ID" "$SUBSCRIPTION"
set_secret "ORCHESTRA_AZURE_RESOURCE_GROUP" "$RG"
set_secret "ORCHESTRA_AZURE_LOCATION" "${ORCHESTRA_AZURE_LOCATION:-centralus}"
set_secret "ORCHESTRA_SANDBOX_GROUP" "${ORCHESTRA_SANDBOX_GROUP:-orchestra-sandbox-group}"
set_secret "ORCHESTRA_FOUNDRY_RESOURCE" "${ORCHESTRA_FOUNDRY_RESOURCE:-}"
set_secret "ORCHESTRA_FOUNDRY_PROJECT" "${ORCHESTRA_FOUNDRY_PROJECT:-${ORCHESTRA_FOUNDRY_RESOURCE:-}}"
set_secret "ORCHESTRA_ENTRA_APP_CLIENT_ID" "${ORCHESTRA_ENTRA_APP_CLIENT_ID:-}"
set_secret "ORCHESTRA_ENTRA_TENANT_ID" "$TENANT_ID"
set_secret "ORCHESTRA_SANDBOX_WORKER_MI_CLIENT_ID" "${ORCHESTRA_SANDBOX_WORKER_MI_CLIENT_ID:-}"
set_secret "ORCHESTRA_API_URL" "${ORCHESTRA_API_URL:-}"

echo "==> GitHub environment: production"
if gh api "repos/${REPO}/environments/production" >/dev/null 2>&1; then
  echo "  environment exists"
else
  gh api "repos/${REPO}/environments/production" -X PUT -f wait_timer=0 >/dev/null
  echo "  created environment (add required reviewers in GitHub Settings if desired)"
fi

echo
echo "Done. Verify with:"
echo "  gh secret list --repo $REPO"
echo "  gh workflow run deploy-azure.yml --repo $REPO -f target=api-processor"
