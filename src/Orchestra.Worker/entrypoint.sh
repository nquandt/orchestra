#!/bin/bash
set -e

echo "[orchestra-worker] Starting..."

# Clone repo if REPO_URL is set
if [ -n "$REPO_URL" ]; then
    echo "[orchestra-worker] Cloning $REPO_URL (branch: ${REPO_BRANCH:-main})"

    # Set up git credential helper if ADO_PAT is provided
    if [ -n "$ADO_PAT" ]; then
        git config --global credential.helper store
        # Support both dev.azure.com and github.com
        echo "https://pat:${ADO_PAT}@dev.azure.com" >> ~/.git-credentials
        echo "https://pat:${ADO_PAT}@github.com" >> ~/.git-credentials
    fi

    git clone --branch "${REPO_BRANCH:-main}" --single-branch "$REPO_URL" /workspace 2>&1 || {
        echo "[orchestra-worker] WARNING: git clone failed, continuing with empty workspace"
    }
    # Remove workspace-level pi config to avoid conflicts with global
    rm -rf /workspace/.pi
fi

# Write pi-azure-foundry config if Foundry env vars are set
if [ -n "$FOUNDRY_RESOURCE_ID" ]; then
    mkdir -p /root/.pi
    if [ "$FOUNDRY_AUTH_TYPE" = "api-key" ] && [ -n "$FOUNDRY_API_KEY" ]; then
        cat > /root/.pi/azure-foundry.config.json <<EOF
{
  "resourceId": "$FOUNDRY_RESOURCE_ID",
  "projectId": "${FOUNDRY_PROJECT_ID:-}",
  "auth": { "type": "api-key", "apiKey": "$FOUNDRY_API_KEY" }
}
EOF
    else
        cat > /root/.pi/azure-foundry.config.json <<EOF
{
  "resourceId": "$FOUNDRY_RESOURCE_ID",
  "projectId": "${FOUNDRY_PROJECT_ID:-}",
  "auth": { "type": "azure-identity" }
}
EOF
    fi
    echo "[orchestra-worker] pi-azure-foundry configured (resource: $FOUNDRY_RESOURCE_ID, auth: ${FOUNDRY_AUTH_TYPE:-azure-identity})"
fi

# Write minimal pi settings to avoid extension install errors
mkdir -p /root/.pi/agent
cat > /root/.pi/agent/settings.json <<EOF
{
  "packages": ["npm:@nquandt/pi-azure-foundry"]
}
EOF

echo "[orchestra-worker] Starting WebSocket shim on port ${SHIM_PORT:-8765}"
exec node /opt/orchestra/shim.js
