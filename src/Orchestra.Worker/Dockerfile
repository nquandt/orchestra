FROM node:24-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates git ripgrep curl jq \
    && rm -rf /var/lib/apt/lists/*

# Install pi and the Azure Foundry extension
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent @nquandt/pi-azure-foundry

# Install shim dependencies
COPY package.json /opt/orchestra/package.json
RUN cd /opt/orchestra && npm install --production

ENV NODE_PATH=/opt/orchestra/node_modules

# Copy the WebSocket shim
COPY shim.js /opt/orchestra/shim.js

# Copy entrypoint
COPY entrypoint.sh /opt/orchestra/entrypoint.sh
RUN chmod +x /opt/orchestra/entrypoint.sh

WORKDIR /workspace

EXPOSE 8765

ENTRYPOINT ["/opt/orchestra/entrypoint.sh"]
