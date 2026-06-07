FROM node:24-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates git ripgrep curl jq \
    && rm -rf /var/lib/apt/lists/*

# Install pi and the Azure Foundry extension globally
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent @nquandt/pi-azure-foundry

# Install worker dependencies (pi SDK + Service Bus + orca deps)
COPY Orchestra.Worker/package.json /opt/orchestra/package.json
RUN cd /opt/orchestra && npm install --production

ENV NODE_PATH=/opt/orchestra/node_modules

# Install orca CLI
COPY Orchestra.Cli/ /opt/orchestra/cli/
RUN cd /opt/orchestra/cli && npm install --production \
    && ln -s /opt/orchestra/cli/bin/orca.js /usr/local/bin/orca \
    && chmod +x /opt/orchestra/cli/bin/orca.js

# Copy worker files
COPY Orchestra.Worker/worker.mjs /opt/orchestra/worker.mjs
COPY Orchestra.Worker/emit-failure.mjs /opt/orchestra/emit-failure.mjs
COPY Orchestra.Worker/entrypoint.sh /opt/orchestra/entrypoint.sh
RUN chmod +x /opt/orchestra/entrypoint.sh

WORKDIR /sandbox

# Do not set ENTRYPOINT. ACA sandboxes boot with `tini -- sleep infinity`; the orchestrator
# starts the worker explicitly (ACA: sandbox exec; local: docker run … entrypoint.sh).
# A baked-in ENTRYPOINT risks double-start races when combined with sandbox exec.
CMD ["sleep", "infinity"]
