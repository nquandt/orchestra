#!/bin/bash
# Thin launcher. All bootstrap (repo clone, git credentials, Foundry/pi config,
# concurrency lock, failure reporting) now lives in the Bun entrypoint
# (src/index.ts). Kept as a stable exec target for the orchestrator.
exec bun run /opt/orchestra/src/index.ts
