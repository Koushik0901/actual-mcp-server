#!/bin/sh
# Start the read-only Actual MCP server on ZimaOS (tailnet-only via Tailscale Serve).
# Code and image live on the internal disk; all data and secrets stay on the Seagate drive.
# The image is the release named in RELEASE (see release-lib.sh); no other image is started.
set -eu
. "$(dirname "$0")/release-lib.sh"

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

IMAGE=$(release_image) || exit 1

docker rm -f actual-mcp >/dev/null 2>&1 || true

# Secrets are mounted read-only and sourced inside the container, never passed via -e or --env-file.
# Logging is off because tool results contain financial data.
docker run -d --name actual-mcp --restart unless-stopped \
  --label dev.quenary.tugtainer.auto_update=false \
  --log-driver none \
  --network actual_default \
  -p 127.0.0.1:3600:3600 \
  --tmpfs /app/logs \
  -e PUID=999 -e PGID=1000 -e TZ=America/Vancouver \
  -e MCP_READ_ONLY=true -e MCP_BRIDGE_STORE_LOGS=false \
  -e MCP_BRIDGE_DATA_DIR=/app/data \
  -v "$DATA_DIR":/app/data \
  -v "$SECRETS":/run/secrets.env:ro \
  "$IMAGE" \
  sh -c 'set -a; . /run/secrets.env; set +a; exec node dist/src/index.js --http'

# Private network shared with OpenBot (no route out of it).
docker network inspect finance-mcp >/dev/null 2>&1 || docker network create --internal finance-mcp >/dev/null
docker network connect finance-mcp actual-mcp
