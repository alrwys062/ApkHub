# Production Dockerfile for APK Hub (Node.js 22 + apkeep + gplaycli)
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=3000 \
    PROTOCOL_BUFFERS_PYTHON_IMPLEMENTATION=python

WORKDIR /app

# Install system dependencies, Python3 (for gplaycli), and unzip/curl
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    python3 \
    python3-pip \
    unzip \
    zip \
    && rm -rf /var/lib/apt/lists/*

# Install gplaycli via pip (optional fallback provider)
RUN pip3 install --no-cache-dir --break-system-packages gplaycli || true

# Install apkeep prebuilt binary (direct download, no GitHub API)
RUN ARCH="$(uname -m)" && \
    if [ "$ARCH" = "aarch64" ]; then TARGET="aarch64-unknown-linux-gnu"; \
    else TARGET="x86_64-unknown-linux-gnu"; fi && \
    BASE="https://github.com/EFForg/apkeep/releases/latest/download" && \
    ( curl -fsSL "$BASE/apkeep-${TARGET}" -o /usr/local/bin/apkeep \
      || curl -fsSL "$BASE/apkeep-$(echo "$TARGET" | sed 's/gnu/musl/')" -o /usr/local/bin/apkeep \
      || { echo "ERROR: could not download apkeep"; exit 1; } ) && \
    chmod +x /usr/local/bin/apkeep && \
    apkeep --version

# Install Node dependencies and build Vite frontend
COPY package*.json ./
RUN npm install --legacy-peer-deps

COPY . .
RUN npm run build

# Ensure runtime cache and data directories exist
RUN mkdir -p /app/server/cache /app/server/data /app/server/tmp

EXPOSE 3000

CMD ["npm", "start"]
