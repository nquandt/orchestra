#!/bin/bash
# Thin launcher. All bootstrap (repo clone, git credentials, Foundry/pi config,
# concurrency lock, failure reporting) now lives in the Bun entrypoint
# (src/index.ts). Kept as a stable exec target for the orchestrator.

# Start dockerd if present and not already running (spec/sandbox-docker.md).
# Non-fatal: an agent session must not die because docker is unavailable —
# the pipeline runner surfaces a missing `docker` capability per-step instead.
if command -v dockerd >/dev/null 2>&1 && ! docker info >/dev/null 2>&1; then
  dockerd > /var/log/dockerd.log 2>&1 &
  for _ in $(seq 1 30); do
    docker info >/dev/null 2>&1 && break
    sleep 1
  done
  docker info >/dev/null 2>&1 || echo "[entrypoint] warning: dockerd did not become ready" >&2
fi

exec bun run /opt/orchestra/src/Orchestra.Worker/src/index.ts
