#!/bin/sh
# Start the MCP server used only by the OpenBot agent. It can write, but only the operations in
# MCP_TOOLS. Not published to the host or the tailnet: reachable on finance-mcp and actual_default.
# The image is the release named in RELEASE (see release-lib.sh); no other image is started.
set -eu
. "$(dirname "$0")/release-lib.sh"

HDD=/media/Seagate-HDD-4T
DATA_DIR="$HDD/AppData/actual-mcp/data-openbot"
SECRETS="$HDD/AppData/actual-tools/secrets.env"
OWN_SECRETS="$HDD/AppData/actual-tools/secrets-openbot.env"

if [ ! -f "$HDD/AppData/actual-tools/state/.on-seagate" ]; then
  echo "Seagate drive not mounted (.on-seagate missing); refusing to start." >&2
  exit 1
fi
if [ ! -f "$SECRETS" ] || [ ! -f "$OWN_SECRETS" ]; then
  echo "Secrets file missing" >&2
  exit 1
fi

# Reads on top of the context, analysis and query toolsets.
READS=actual_transactions_get,actual_transactions_filter,actual_transactions_search_by_amount,actual_transactions_search_by_category,actual_transactions_search_by_month,actual_transactions_search_by_payee,actual_transactions_uncategorized,actual_rules_get,actual_payee_rules_get,actual_schedules_get,actual_budgets_get_month,actual_budgets_get_months,actual_notes_get
# Writes. No transaction create, delete, import, merge or transfer; no category deletes.
WRITES=actual_transactions_update,actual_transactions_update_batch,actual_categories_create,actual_categories_update,actual_category_groups_create,actual_category_groups_update,actual_rules_create,actual_rules_create_batch,actual_rules_update,actual_rules_create_or_update,actual_rules_delete

IMAGE=$(release_image) || exit 1

mkdir -p "$DATA_DIR"
chmod 700 "$DATA_DIR"
docker rm -f actual-mcp-openbot >/dev/null 2>&1 || true
docker network inspect finance-mcp >/dev/null 2>&1 || docker network create --internal finance-mcp >/dev/null

# The second secrets file is sourced last, so its token replaces the shared one.
docker run -d --name actual-mcp-openbot --restart unless-stopped \
  --label dev.quenary.tugtainer.auto_update=false \
  --log-driver none \
  --network actual_default \
  --tmpfs /app/logs \
  -e PUID=999 -e PGID=1000 -e TZ=America/Vancouver \
  -e MCP_READ_ONLY=false -e MCP_BRIDGE_STORE_LOGS=false \
  -e MCP_TOOL_SURFACE=legacy -e MCP_TOOLSETS=context,analysis,query \
  -e MCP_TOOLS="$READS,$WRITES" \
  -e MCP_BRIDGE_DATA_DIR=/app/data \
  -e MCP_WRITE_MAX_PER_CALL=50 -e MCP_WRITE_MAX_PER_HOUR=200 -e MCP_WRITE_AUDIT_DIR=/app/data/audit \
  -v "$DATA_DIR":/app/data \
  -v "$SECRETS":/run/secrets.env:ro \
  -v "$OWN_SECRETS":/run/secrets-openbot.env:ro \
  "$IMAGE" \
  sh -c 'set -a; . /run/secrets.env; . /run/secrets-openbot.env; set +a; exec node dist/src/index.js --http'
docker network connect finance-mcp actual-mcp-openbot
