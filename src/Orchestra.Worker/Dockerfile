FROM node:24-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates git ripgrep curl jq unzip \
    && rm -rf /var/lib/apt/lists/*

# Install Bun
RUN curl -fsSL https://bun.sh/install | bash \
    && ln -s /root/.bun/bin/bun /usr/local/bin/bun

# Install pi and the Azure Foundry extension (global npm, needed for DefaultResourceLoader)
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent @nquandt/pi-azure-foundry

# Install worker + shim dependencies
COPY Orchestra.Worker/package.json /opt/orchestra/package.json
RUN cd /opt/orchestra && npm install --production

ENV NODE_PATH=/opt/orchestra/node_modules

# Install orca CLI
COPY Orchestra.Cli/ /opt/orchestra/cli/
RUN cd /opt/orchestra/cli && npm install --production \
    && ln -s /opt/orchestra/cli/bin/orca.js /usr/local/bin/orca \
    && chmod +x /opt/orchestra/cli/bin/orca.js

# Copy worker files
COPY Orchestra.Worker/worker.ts /opt/orchestra/worker.ts
COPY Orchestra.Worker/entrypoint.sh /opt/orchestra/entrypoint.sh
RUN chmod +x /opt/orchestra/entrypoint.sh

WORKDIR /workspace

ENTRYPOINT ["/opt/orchestra/entrypoint.sh"]
