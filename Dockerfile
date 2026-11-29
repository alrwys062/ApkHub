# Production Dockerfile for APK Hub (Node.js 22 + apkeep + gplaycli)
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=3000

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

# Install gplaycli via pip
RUN pip3 install --no-cache-dir --break-system-packages gplaycli || true

# Install apkeep prebuilt binary from EFForg/apkeep releases (supports x86_64 and aarch64)
RUN ARCH="$(uname -m)" && \
    if [ "$ARCH" = "x86_64" ]; then TARGET="x86_64-unknown-linux-gnu"; \
    elif [ "$ARCH" = "aarch64" ]; then TARGET="aarch64-unknown-linux-gnu"; \
    else TARGET="x86_64-unknown-linux-gnu"; fi && \
    LATEST_URL="$(curl -fsSL https://api.github.com/repos/EFForg/apkeep/releases/latest \
      | grep -Eo "https://[^\"]+${TARGET}[^\"]*\\.tar\\.gz" | head -n 1 || true)" && \
    if [ -n "$LATEST_URL" ]; then \
      curl -fsSL "$LATEST_URL" -o /tmp/apkeep.tar.gz && \
      tar -xzf /tmp/apkeep.tar.gz -C /tmp && \
      find /tmp -type f -name apkeep -exec mv {} /usr/local/bin/apkeep \; && \
      chmod +x /usr/local/bin/apkeep && \
      rm -rf /tmp/apkeep*; \
    fi

# Install Node dependencies and build Vite frontend
COPY package*.json ./
RUN npm install --legacy-peer-deps

COPY . .
RUN --legacy-peer-deps
# Ensure runtime cache and data directories exist
RUN mkdir -p /app/server/cache /app/server/data /app/server/tmp

EXPOSE 3000

CMD ["npm", "start"]
