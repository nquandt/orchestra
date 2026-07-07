FROM oven/bun:1-debian

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates git ripgrep curl jq \
    && rm -rf /var/lib/apt/lists/*

# @orchestra/agent (bash/file tools + Foundry provider) must be present as a
# sibling directory before Worker/Cli's own `bun install`, since both depend
# on it via a relative file: specifier.
COPY Orchestra.Agent/ /opt/Orchestra.Agent/
COPY Orchestra.Harness/ /opt/Orchestra.Harness/
COPY Orchestra.AgentClient/ /opt/Orchestra.AgentClient/
RUN cd /opt/Orchestra.Agent && bun install --production \
    && cd /opt/Orchestra.Harness && bun install --production \
    && cd /opt/Orchestra.AgentClient && bun install --production \
    && printf '#!/bin/bash\nexec bun /opt/Orchestra.Agent/src/cli.ts "$@"\n' > /usr/local/bin/orchestra-agent \
    && chmod +x /usr/local/bin/orchestra-agent

# Install worker dependencies (Service Bus + harness + pipeline)
COPY Orchestra.Pipeline/ /opt/Orchestra.Pipeline/
COPY Orchestra.Worker/package.json /opt/orchestra/package.json
RUN cd /opt/Orchestra.Pipeline && bun install --production \
    && cd /opt/orchestra && bun install --production

ENV NODE_PATH=/opt/orchestra/node_modules

# Copy worker TypeScript sources — Bun runs them directly, no build step.
COPY Orchestra.Worker/tsconfig.json /opt/orchestra/tsconfig.json
COPY Orchestra.Worker/src/ /opt/orchestra/src/

# Install orca CLI (TypeScript, run under Bun). The agent invokes `orca` directly,
# so expose a small wrapper that runs the Bun entry point. Copied as a sibling of
# /opt/Orchestra.Agent (not nested under /opt/orchestra) so file: dependencies resolve.
COPY Orchestra.Cli/ /opt/Orchestra.Cli/
RUN cd /opt/Orchestra.Cli && bun install --production \
    && printf '#!/bin/bash\nexec bun /opt/Orchestra.Cli/src/index.ts "$@"\n' > /usr/local/bin/orca \
    && chmod +x /usr/local/bin/orca

# Copy the thin launcher (bootstrap now lives in src/index.ts)
COPY Orchestra.Worker/entrypoint.sh /opt/orchestra/entrypoint.sh
RUN chmod +x /opt/orchestra/entrypoint.sh

WORKDIR /sandbox

# Do not set ENTRYPOINT. ACA sandboxes boot with `tini -- sleep infinity`; the orchestrator
# starts the worker explicitly (ACA: sandbox exec; local: docker run … entrypoint.sh).
# A baked-in ENTRYPOINT risks double-start races when combined with sandbox exec.
CMD ["sleep", "infinity"]
