#!/bin/bash
set -e

LOG_FILE=/tmp/orchestra.log
: > "$LOG_FILE"
log() {
    echo "[orchestra-worker] $*"
    echo "[orchestra-worker] $*" >> "$LOG_FILE"
}

log_err() {
    echo "[orchestra-worker] ERROR: $*" >&2
    echo "[orchestra-worker] ERROR: $*" >> "$LOG_FILE"
}

# Notify Processor (worker.error + shim_event pi_exit) so the job fails and sandbox is deleted.
report_failure() {
    local msg="$1"
    if [ -s /tmp/git-clone.err ]; then
        local detail
        detail="$(tail -3 /tmp/git-clone.err | tr '\n' ' ')"
        msg="$msg ($detail)"
    fi
    log_err "$msg"
    if [ -n "$SERVICE_BUS_CONNECTION" ] && [ -n "$JOB_ID" ]; then
        ORCHESTRA_FAILURE_PHASE=entrypoint node /opt/orchestra/emit-failure.mjs "$msg" \
            || log_err "failed to report startup failure to Service Bus"
    else
        log_err "SERVICE_BUS_CONNECTION or JOB_ID unset — job may stay Running in API"
    fi
    exit 1
}

log "Starting..."

# Prevent concurrent entrypoint runs (API exec races / duplicate starts → git shallow.lock).
ENTRYPOINT_LOCK_DIR="/tmp/orchestra-entrypoint.lock.d"
if ! mkdir "$ENTRYPOINT_LOCK_DIR" 2>/dev/null; then
    log "Another entrypoint is already running — exiting"
    exit 0
fi
trap 'rmdir "$ENTRYPOINT_LOCK_DIR" 2>/dev/null || true' EXIT

# --- Sandbox layout ---
export ORCHESTRA_REPO_DIR="${ORCHESTRA_REPO_DIR:-/sandbox/repo}"
export ORCHESTRA_SCRATCH_DIR="${ORCHESTRA_SCRATCH_DIR:-/sandbox/.orchestra}"
export ORCHESTRA_REPO_STAGING="${ORCHESTRA_REPO_STAGING:-/tmp/orchestra-repo-staging}"
mkdir -p "$(dirname "$ORCHESTRA_REPO_DIR")" "$ORCHESTRA_SCRATCH_DIR" "$ORCHESTRA_SCRATCH_DIR/scripts"

# Drop legacy /workspace dir so the symlink below is unambiguous.
if [ -d /workspace ] && [ ! -L /workspace ]; then
    rm -rf /workspace
fi
ln -sfn "$ORCHESTRA_REPO_DIR" /workspace

# --- Git Credentials (before any git network calls) ---
git config --global credential.helper store
git config --global user.email "orchestra-agent@orchestra.dev"
git config --global user.name "Orchestra Agent"
: > ~/.git-credentials

if [ -n "$ADO_PAT" ]; then
    echo "https://pat:${ADO_PAT}@dev.azure.com" >> ~/.git-credentials
    echo "https://pat:${ADO_PAT}@*.visualstudio.com" >> ~/.git-credentials
fi
if [ -n "$GITHUB_PAT" ]; then
    echo "https://x-access-token:${GITHUB_PAT}@github.com" >> ~/.git-credentials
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

    local TRUNK="${REPO_BRANCH:-}"
    if [ -z "$TRUNK" ] || [ "$TRUNK" = "default" ]; then
        log_err "REPO_BRANCH is unset — API must resolve default branch before provisioning"
        return 1
    fi
    local CLEAN
    CLEAN="$(strip_repo_credentials "$REPO_URL")"
    export ORCHESTRA_BRANCH="orchestra/${JOB_ID}"

    local attempt=1
    local max_attempts=3
    local err_file="/tmp/git-clone.err"

    while [ "$attempt" -le "$max_attempts" ]; do
        cd /
        rm -rf "$ORCHESTRA_REPO_STAGING" "$ORCHESTRA_REPO_DIR"
        mkdir -p "$(dirname "$ORCHESTRA_REPO_DIR")"
        : > "$err_file"

        # Clone to staging, then mv — avoids partial .git in the target path and concurrent clone locks.
        if git clone --branch "$TRUNK" --single-branch --depth=1 "$CLEAN" "$ORCHESTRA_REPO_STAGING" 2>"$err_file"; then
            mv "$ORCHESTRA_REPO_STAGING" "$ORCHESTRA_REPO_DIR"
            cd "$ORCHESTRA_REPO_DIR"
            break
        fi
        rm -rf "$ORCHESTRA_REPO_STAGING"

        if [ "$attempt" -eq "$max_attempts" ]; then
            log_err "git clone failed for $CLEAN (branch $TRUNK) after $max_attempts attempts"
            if [ -s "$err_file" ]; then
                sed 's/^/[orchestra-worker]   /' "$err_file" >> "$LOG_FILE"
                sed 's/^/[orchestra-worker]   /' "$err_file" >&2
            fi
            return 1
        fi

        sleep "$attempt"
        attempt=$((attempt + 1))
    done

    rm -rf "$ORCHESTRA_REPO_DIR/.pi"
    rm -f "$ORCHESTRA_SCRATCH_DIR/pr.md" "$ORCHESTRA_SCRATCH_DIR/handoff.json" 2>/dev/null || true

    if [ ! -d "$ORCHESTRA_REPO_DIR/.git" ]; then
        log_err "no git repository at $ORCHESTRA_REPO_DIR after clone"
        return 1
    fi

    if [ -n "$JOB_ID" ]; then
        cd "$ORCHESTRA_REPO_DIR"
        if ! git checkout -B "$ORCHESTRA_BRANCH" 2>/dev/null; then
            log_err "failed to create branch $ORCHESTRA_BRANCH"
            return 1
        fi
        local sha
        sha="$(git rev-parse --short HEAD)"
        log "Repo ready on $ORCHESTRA_BRANCH @ $sha"
    fi

    cd /
    return 0
}

if [ -n "$REPO_URL" ]; then
    if ! prepare_repo; then
        report_failure "repository preparation failed — cannot run agent without git"
    fi
fi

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
    log_err "worker exited with code $WORKER_EXIT"
fi
exit "$WORKER_EXIT"
