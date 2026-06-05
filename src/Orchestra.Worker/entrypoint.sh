#!/bin/bash
set -e

LOG_FILE=/tmp/orchestra.log
: > "$LOG_FILE"
log() {
    echo "[orchestra-worker] $*"
    echo "[orchestra-worker] $*" >> "$LOG_FILE"
}

log "Starting..."

# --- Git Credentials ---
git config --global credential.helper store
git config --global user.email "orchestra-agent@orchestra.dev"
git config --global user.name "Orchestra Agent"

# ADO credentials
if [ -n "$ADO_PAT" ]; then
    echo "https://pat:${ADO_PAT}@dev.azure.com" >> ~/.git-credentials
    echo "https://pat:${ADO_PAT}@*.visualstudio.com" >> ~/.git-credentials
    log "ADO credentials configured"
fi

# GitHub credentials
if [ -n "$GITHUB_PAT" ]; then
    echo "https://x-access-token:${GITHUB_PAT}@github.com" >> ~/.git-credentials
    log "GitHub credentials configured"
fi
chmod 600 ~/.git-credentials 2>/dev/null || true

strip_repo_credentials() {
    echo "$1" | sed -E 's|https://[^@/]+@|https://|'
}

# --- Prepare Repo ---
prepare_repo() {
    if [ -z "$REPO_URL" ]; then
        return 0
    fi

    local TRUNK="${REPO_BRANCH:-main}"
    local CLEAN
    CLEAN="$(strip_repo_credentials "$REPO_URL")"
    export ORCHESTRA_BRANCH="orchestra/${JOB_ID}"

    fetch_trunk() {
        git fetch origin "$TRUNK" --depth=1 --prune 2>&1
    }

    if [ -d /workspace/.git ]; then
        log "Refreshing existing workspace from $CLEAN ($TRUNK)"
        cd /workspace
        rm -f .git/shallow.lock .git/index.lock .git/HEAD.lock .git/FETCH_HEAD.lock 2>/dev/null || true
        git remote set-url origin "$CLEAN" 2>/dev/null || git remote add origin "$CLEAN"
        if ! fetch_trunk; then
            log "WARNING: git fetch failed (attempt 1), retrying after clearing locks..."
            rm -f .git/shallow.lock .git/index.lock .git/HEAD.lock .git/FETCH_HEAD.lock 2>/dev/null || true
            if ! fetch_trunk; then
                log "WARNING: git fetch failed after retry — workspace may be stale; push may fail or miss latest trunk"
            fi
        fi
        git checkout -B "$TRUNK" "origin/$TRUNK" 2>&1 || git checkout -B "$TRUNK" 2>&1 || true
        git reset --hard "origin/$TRUNK" 2>/dev/null || true
        git clean -fd 2>&1 || true
    else
        log "Cloning $CLEAN (branch: $TRUNK)"
        rm -rf /workspace/*
        git clone --branch "$TRUNK" --single-branch --depth=1 "$CLEAN" /workspace 2>&1 || {
            log "WARNING: git clone failed, continuing with empty workspace"
            return 1
        }
        cd /workspace
    fi

    rm -rf /workspace/.pi

    if [ -n "$JOB_ID" ]; then
        git checkout -B "$ORCHESTRA_BRANCH" 2>&1 || {
            log "WARNING: failed to create branch $ORCHESTRA_BRANCH"
            return 1
        }
        log "Working on branch: $ORCHESTRA_BRANCH"
    fi

    cd /
}

prepare_repo || true

# --- Write large prompt to file if needed (avoid env var size limits) ---
if [ -n "$JOB_PROMPT" ] && [ ${#JOB_PROMPT} -gt 1000 ]; then
    log "Writing large prompt to file (${#JOB_PROMPT} chars)"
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
    log "pi-azure-foundry configured (resource: $FOUNDRY_RESOURCE_ID, auth: ${FOUNDRY_AUTH_TYPE:-azure-identity})"
fi

# --- Pi Settings ---
mkdir -p /root/.pi/agent
cat > /root/.pi/agent/settings.json <<EOF
{
  "packages": ["npm:@nquandt/pi-azure-foundry"]
}
EOF

log "Starting Node.js worker..."
set +e
node /opt/orchestra/worker.mjs
WORKER_EXIT=$?
set -e
if [ "$WORKER_EXIT" -ne 0 ]; then
    echo "[orchestra-worker] ERROR: worker exited with code $WORKER_EXIT" >&2
fi
exit "$WORKER_EXIT"
