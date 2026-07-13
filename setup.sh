#!/bin/bash
set -euo pipefail

#
# Orchestra — Local development setup
#
# Usage:
#   ./setup.sh              # install deps + build (incl. worker image)
#   ./setup.sh --skip-docker
#   ./setup.sh --skip-build
#   ./setup.sh --test
#

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

API_PROJECT="src/Orchestra.Api/Orchestra.Api.csproj"
WORKER_DOCKERFILE="src/Orchestra.Worker/Dockerfile"
WORKER_IMAGE="orchestra-worker"
TESTS="tests/Orchestra.Shared.Tests/Orchestra.Shared.Tests.csproj"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
log()  { echo -e "${GREEN}[setup]${NC} $1" >&2; }
warn() { echo -e "${YELLOW}[setup]${NC} $1" >&2; }
die()  { echo -e "${RED}[setup][ERROR]${NC} $1" >&2; exit 1; }

DO_BUILD=true
DO_DOCKER=true
DO_TEST=false

for arg in "$@"; do
  case $arg in
    --skip-build)  DO_BUILD=false ;;
    --skip-docker) DO_DOCKER=false ;;
    --test)        DO_TEST=true ;;
    --help|-h)     sed -n '2,12p' "$0" | sed 's/^# \?//'; exit 0 ;;
    *) die "Unknown option: $arg" ;;
  esac
done

require_cmd() { command -v "$1" >/dev/null 2>&1 || die "$2"; }

log "Checking prerequisites..."
require_cmd dotnet ".NET SDK not found"
require_cmd bun "Bun not found — https://bun.sh"

if $DO_DOCKER; then
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    :
  else
    warn "Docker not available — skipping worker image"
    DO_DOCKER=false
  fi
fi

[[ -f .env ]] || warn "No .env — copy .env.example for Foundry credentials"

log "Bun install..."
bun install
# postinstall runs scripts/link-workspace-packages.sh; rerun if skipped (e.g. --ignore-scripts).
if [[ -d src/Orchestra.Cli/node_modules/@orchestra ]]; then
  log "Re-linking workspace packages to live src/..."
  ./scripts/link-workspace-packages.sh
fi

log ".NET restore..."
dotnet restore "$API_PROJECT"

if $DO_BUILD; then
  log ".NET build..."
  dotnet build "$API_PROJECT" -c Debug --no-restore
fi

if $DO_TEST; then
  dotnet test "$TESTS" -c Debug --verbosity minimal
fi

if $DO_DOCKER; then
  log "Docker build ($WORKER_IMAGE)..."
  docker build -t "$WORKER_IMAGE" -f "$WORKER_DOCKERFILE" .
fi

echo ""
log "Setup complete."
echo "  Start local stack:  ./dev.sh"
echo "  Dashboard:          http://localhost:5013"
echo "  CLI:                ./orca task list"
