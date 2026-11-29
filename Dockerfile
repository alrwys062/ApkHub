# Production Dockerfile for APK Hub (Node.js 22 + apkeep + gplaycli)
# Ubuntu 24.04 has glibc 2.39, which the apkeep binary requires
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    PORT=3000 \
    PROTOCOL_BUFFERS_PYTHON_IMPLEMENTATION=python

# Bring Node.js 22 + npm from the official image
COPY --from=node:22-bookworm-slim /usr/local /usr/local

WORKDIR /app

# System dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    python3 \
    python3-pip \
    unzip \
    zip \
    && rm -rf /var/lib/apt/lists/*

# gplaycli (optional fallback provider)
RUN pip3 install --no-cache-dir --break-system-packages gplaycli || true

# apkeep (non-fatal: build continues even if download fails)
RUN ARCH="$(uname -m)" && \
    if [ "$ARCH" = "aarch64" ]; then TARGET="aarch64-unknown-linux-gnu"; \
    else TARGET="x86_64-unknown-linux-gnu"; fi && \
    ( curl -fsSL "https://github.com/EFForg/apkeep/releases/latest/download/apkeep-${TARGET}" -o /usr/local/bin/apkeep \
      && chmod +x /usr/local/bin/apkeep \
      && apkeep --version ) \
    || echo "WARNING: apkeep install failed, continuing without it"

# Node dependencies and Vite build
COPY package*.json ./
RUN npm install --legacy-peer-deps

COPY . .
RUN npm run build

# Runtime directories
RUN mkdir -p /app/server/cache /app/server/data /app/server/tmp

EXPOSE 3000

CMD ["node", "--max-old-space-size=384", "server.ts"]
