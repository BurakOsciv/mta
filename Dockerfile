FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    MTA_TEMPLATE_DIR=/opt/mta-template \
    MTA_PORT=22003 \
    MTA_HTTP_PORT=22005 \
    MTA_MAX_PLAYERS=32

# Install MTA:SA Linux x64 runtime libraries, utilities, and Node.js 20 LTS
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    gnupg \
    tar \
    unzip \
    zip \
    xz-utils \
    procps \
    coreutils \
    iproute2 \
    libncursesw5 \
    libncurses5 \
    libtinfo5 \
    libreadline8 \
    libssl3 \
    libstdc++6 \
    libxml2 \
    libmysqlclient21 \
    libsqlite3-0 \
    libcurl4 \
    zlib1g \
    && mkdir -p /etc/apt/keyrings \
    && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_20.x nodistro main" > /etc/apt/sources.list.d/nodesource.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install Node.js dependencies first for Docker layer caching
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

# Copy application source and scripts
COPY scripts ./scripts
COPY src ./src
COPY public ./public

# Normalize line endings (safe for commits from Windows) and make scripts executable
RUN sed -i 's/\r$//' /app/scripts/*.sh && chmod +x /app/scripts/*.sh

# Pre-download official MTA:SA Linux x64 server, baseconfig, and default resources into template dir
# At container boot, entrypoint copies missing files into persistent DATA_DIR (/data/mta) so Railway Volumes stay intact
RUN /app/scripts/install-mta.sh "${MTA_TEMPLATE_DIR}" all --allow-missing-resources

# Create persistent data directory (mount a Railway Volume at /data)
RUN mkdir -p /data

EXPOSE 3000/tcp 22005/tcp 22003/udp 22126/udp

ENTRYPOINT ["/app/scripts/entrypoint.sh"]
CMD ["node", "src/server.js"]
