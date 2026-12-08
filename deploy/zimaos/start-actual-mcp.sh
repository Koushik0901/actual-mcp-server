#!/bin/sh
# Start the read-only Actual MCP server on ZimaOS (tailnet-only via Tailscale Serve).
# Code and image live on the internal disk; all data and secrets stay on the Seagate drive.
set -eu

HDD=/media/Seagate-HDD-4T
DATA_DIR="$HDD/AppData/actual-mcp/data"
SECRETS="$HDD/AppData/actual-tools/secrets.env"

# Refuse to run if the drive is not mounted.
if [ ! -f "$HDD/AppData/actual-tools/state/.on-seagate" ]; then
  echo "Seagate drive not mounted (.on-seagate missing); refusing to start." >&2
  exit 1
fi
if [ ! -f "$SECRETS" ]; then
  echo "Secrets file missing: $SECRETS" >&2
  exit 1
fi

docker rm -f actual-mcp >/dev/null 2>&1 || true

# Secrets are mounted read-only and sourced inside the container, never passed via -e or --env-file.
# Logging is off because tool results contain financial data.
docker run -d --name actual-mcp --restart unless-stopped \
  --log-driver none \
  --network actual_default \
  -p 127.0.0.1:3600:3600 \
  --tmpfs /app/logs \
  -e PUID=999 -e PGID=1000 -e TZ=America/Vancouver \
  -e MCP_READ_ONLY=true -e MCP_BRIDGE_STORE_LOGS=false \
  -e MCP_BRIDGE_DATA_DIR=/app/data \
  -v "$DATA_DIR":/app/data \
  -v "$SECRETS":/run/secrets.env:ro \
  actual-mcp-server:local \
  sh -c 'set -a; . /run/secrets.env; set +a; exec node dist/src/index.js --http'
