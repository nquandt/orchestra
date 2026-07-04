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

log "Building compose services..."
docker compose build

log "Building worker image (orchestra-worker)..."
docker build -t orchestra-worker -f src/Orchestra.Worker/Dockerfile src

log "Starting stack..."
docker compose up -d

log "Local dashboard: http://localhost:5013"
log "Logs: docker compose logs -f api processor"
