FROM oven/bun:1-debian

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates git ripgrep curl jq \
    && rm -rf /var/lib/apt/lists/*

# Install pi and the Azure Foundry extension globally (pi CLI is still a Node tool).
RUN bun install -g @earendil-works/pi-coding-agent @nquandt/pi-azure-foundry

# Install worker dependencies (pi SDK + Service Bus + orca deps)
COPY Orchestra.Worker/package.json /opt/orchestra/package.json
RUN cd /opt/orchestra && bun install

ENV NODE_PATH=/opt/orchestra/node_modules

# Copy worker TypeScript sources — Bun runs them directly, no build step.
COPY Orchestra.Worker/tsconfig.json /opt/orchestra/tsconfig.json
COPY Orchestra.Worker/src/ /opt/orchestra/src/

# Install orca CLI (TypeScript, run under Bun). The agent invokes `orca` directly,
# so expose a small wrapper that runs the Bun entry point.
COPY Orchestra.Cli/ /opt/orchestra/cli/
RUN cd /opt/orchestra/cli && bun install --production \
    && printf '#!/bin/bash\nexec bun /opt/orchestra/cli/src/index.ts "$@"\n' > /usr/local/bin/orca \
    && chmod +x /usr/local/bin/orca

# Copy the thin launcher (bootstrap now lives in src/index.ts)
COPY Orchestra.Worker/entrypoint.sh /opt/orchestra/entrypoint.sh
RUN chmod +x /opt/orchestra/entrypoint.sh

WORKDIR /sandbox

# Do not set ENTRYPOINT. ACA sandboxes boot with `tini -- sleep infinity`; the orchestrator
# starts the worker explicitly (ACA: sandbox exec; local: docker run … entrypoint.sh).
# A baked-in ENTRYPOINT risks double-start races when combined with sandbox exec.
CMD ["sleep", "infinity"]
