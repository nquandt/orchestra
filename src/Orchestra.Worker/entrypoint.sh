#!/bin/bash
set -e

echo "[orchestra-worker] Starting..."

# --- Git Credentials ---
git config --global credential.helper store
git config --global user.email "orchestra-agent@orchestra.dev"
git config --global user.name "Orchestra Agent"

# ADO credentials
if [ -n "$ADO_PAT" ]; then
    echo "https://pat:${ADO_PAT}@dev.azure.com" >> ~/.git-credentials
    echo "https://pat:${ADO_PAT}@*.visualstudio.com" >> ~/.git-credentials
    echo "[orchestra-worker] ADO credentials configured"
fi

# GitHub credentials
if [ -n "$GITHUB_PAT" ]; then
    echo "https://x-access-token:${GITHUB_PAT}@github.com" >> ~/.git-credentials
    echo "[orchestra-worker] GitHub credentials configured"
fi

# --- Clone Repo ---
if [ -n "$REPO_URL" ]; then
    echo "[orchestra-worker] Cloning $REPO_URL (branch: ${REPO_BRANCH:-main})"

    git clone --branch "${REPO_BRANCH:-main}" --single-branch "$REPO_URL" /workspace 2>&1 || {
        echo "[orchestra-worker] WARNING: git clone failed, continuing with empty workspace"
    }
    # Remove workspace-level pi config to avoid conflicts with global
    rm -rf /workspace/.pi

    # Create a working branch for this agent session
    if [ -n "$JOB_ID" ] && [ -d /workspace/.git ]; then
        cd /workspace
        BRANCH_NAME="orchestra/${JOB_ID}"
        git checkout -b "$BRANCH_NAME" 2>&1 || true
        echo "[orchestra-worker] Working on branch: $BRANCH_NAME"
        cd /
    fi
fi

# --- Write large prompt to file if needed (avoid env var size limits) ---
if [ -n "$JOB_PROMPT" ] && [ ${#JOB_PROMPT} -gt 1000 ]; then
    echo "[orchestra-worker] Writing large prompt to file (${#JOB_PROMPT} chars)"
    echo "$JOB_PROMPT" > /tmp/job_prompt.txt
    export JOB_PROMPT_FILE=/tmp/job_prompt.txt
    unset JOB_PROMPT
fi

# --- Foundry Config ---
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

# --- Pi Settings ---
mkdir -p /root/.pi/agent
cat > /root/.pi/agent/settings.json <<EOF
{
  "packages": ["npm:@nquandt/pi-azure-foundry"]
}
EOF

echo "[orchestra-worker] Starting Bun TypeScript worker..."
exec bun /opt/orchestra/worker.ts
