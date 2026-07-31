#!/usr/bin/env bash
# Start Orchestra local stack (docker-compose).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

GREEN='\033[0;32m'; NC='\033[0m'
log() { echo -e "${GREEN}[dev]${NC} $1" >&2; }

if [ ! -f docker/.env.example ]; then
  echo "docker/.env.example missing" >&2
  exit 1
fi

if [ ! -f .env ]; then
  log "No .env at repo root — copy .env.example for Foundry credentials"
fi

log "Building compose services (including the orchestra-worker sandbox image)..."
# The worker image is now a compose service (`worker-image`) rather than a separate docker build.
# The old line here passed `src` as the build context; that Dockerfile requires the REPO ROOT, so it
# had been failing since it was written — which is one reason no sandbox ever provisioned locally.
docker compose build

log "Starting stack..."
docker compose up -d

# Wait for the seed to FINISH, not just for the API to be healthy — the seed is what makes the
# principals deterministic, and printing its log before it has run shows nothing.
log "Waiting for the deterministic seed to complete..."
docker compose wait seed >/dev/null 2>&1 || true

log "Seed:"
docker compose logs --no-log-prefix seed 2>/dev/null | sed 's/^/    /'

log "Local dashboard: http://localhost:5013"
log "Regression:      bash scripts/verify-local-stack.sh"
log "Logs:            docker compose logs -f api processor"
