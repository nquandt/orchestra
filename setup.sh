#!/bin/bash
set -euo pipefail

#
# Orchestra — Local development setup
#
# Restores dependencies and performs an initial build of all artifacts after
# cloning the repo. Run once on a new machine (or after pulling lockfile changes).
#
# JS dependencies are managed with Bun workspaces at the repo root (Agent, CLI,
# Web, Worker). Node.js / npm are not required locally.
#
# Usage:
#   ./setup.sh              # install deps + build everything (incl. worker image)
#   ./setup.sh --skip-docker   # skip worker Docker image (no Docker required)
#   ./setup.sh --skip-build    # install deps only
#   ./setup.sh --test           # also run dotnet tests
#   ./setup.sh --help
#

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

APP_HOST="src/Orchestra.AppHost/Orchestra.AppHost.csproj"
WORKER_DOCKERFILE="src/Orchestra.Worker/Dockerfile"
WORKER_IMAGE="orchestra-worker"
TESTS="tests/Orchestra.Shared.Tests/Orchestra.Shared.Tests.csproj"

# --- Helpers ---
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
log()  { echo -e "${GREEN}[setup]${NC} $1" >&2; }
warn() { echo -e "${YELLOW}[setup]${NC} $1" >&2; }
die()  { echo -e "${RED}[setup][ERROR]${NC} $1" >&2; exit 1; }

step() {
  local label=$1
  shift
  log "$label..."
  "$@"
  log "✓ $label"
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "$2"
}

# --- Parse args ---
DO_BUILD=true
DO_DOCKER=true
DO_TEST=false

for arg in "$@"; do
  case $arg in
    --skip-build)  DO_BUILD=false ;;
    --skip-docker) DO_DOCKER=false ;;
    --test)        DO_TEST=true ;;
    --help|-h)
      sed -n '2,17p' "$0" | sed 's/^# \?//'
      exit 0
      ;;
    *)
      die "Unknown option: $arg (try --help)"
      ;;
  esac
done

# --- Preflight ---
log "Checking prerequisites..."

require_cmd dotnet ".NET SDK not found — install .NET 10: https://dotnet.microsoft.com/download"
require_cmd bun "Bun not found — install: https://bun.sh"

dotnet_ver=$(dotnet --version 2>/dev/null || true)
[[ "$dotnet_ver" == 10.* ]] || warn ".NET SDK is $dotnet_ver (project targets net10.0; install .NET 10 if builds fail)"

bun_ver=$(bun --version 2>/dev/null || true)
[[ -n "$bun_ver" ]] || die "Could not read bun version"

if $DO_DOCKER; then
  if command -v docker >/dev/null 2>&1; then
    docker info >/dev/null 2>&1 || {
      warn "Docker is installed but not running — skipping worker image build"
      DO_DOCKER=false
    }
  else
    warn "Docker not found — skipping worker image build (use --skip-docker to silence)"
    DO_DOCKER=false
  fi
fi

if [[ ! -f .env ]]; then
  warn "No .env at repo root — copy credentials before running agents locally (see AGENTS.md)"
fi

# --- Bun workspaces (Agent, CLI, Web, Worker) ---
step "Bun install (all JS packages)" bun install

# --- .NET ---
step ".NET restore" dotnet restore "$APP_HOST"

if $DO_BUILD; then
  step ".NET build (AppHost → Api, Processor, SPA)" \
    dotnet build "$APP_HOST" -c Debug --no-restore
fi

if $DO_TEST; then
  step ".NET test" dotnet test "$TESTS" -c Debug --no-build --verbosity minimal
elif $DO_BUILD; then
  log "Skipping tests (pass --test to run)"
fi

# --- Worker Docker image (local sandbox jobs) ---
if $DO_DOCKER; then
  step "Docker build ($WORKER_IMAGE)" \
    docker build -t "$WORKER_IMAGE" -f "$WORKER_DOCKERFILE" src
fi

# --- Done ---
echo ""
log "Setup complete."
echo ""
echo "  Start local stack:  dotnet run --project $APP_HOST"
echo "  Dashboard:          http://localhost:5013"
echo "  CLI:                ./orca task list"
echo "  Frontend dev:       cd src/Orchestra.Web && bun run dev"
echo ""
if [[ ! -f .env ]]; then
  echo "  Create .env at repo root for Foundry credentials (see AGENTS.md)."
  echo ""
fi
