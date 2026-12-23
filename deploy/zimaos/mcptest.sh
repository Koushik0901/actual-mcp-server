#!/bin/sh
# Smoke-test an actual-mcp container on 127.0.0.1:$1 without printing secrets.
PORT=$1
SECRETS=/media/Seagate-HDD-4T/AppData/actual-tools/secrets.env
TOKEN=$(sed -n 's/^MCP_SSE_AUTHORIZATION=//p' "$SECRETS" | tr -d '"'"'"'\r')
U=http://127.0.0.1:$PORT
echo "health: $(curl -s -o /dev/null -w '%{http_code}' $U/health)"
echo "no token: $(curl -s -o /dev/null -w '%{http_code}' -X POST $U/http -H 'Content-Type: application/json' -d '{}')"
H=/tmp/mcph.$$
curl -s -D $H -o /dev/null -X POST $U/http -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}'
SID=$(grep -i '^mcp-session-id:' $H | cut -d' ' -f2 | tr -d '\r'); rm -f $H
curl -s -o /dev/null -X POST $U/http -H "Authorization: Bearer $TOKEN" -H "Mcp-Session-Id: $SID" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","method":"notifications/initialized"}'
call() { curl -s -X POST $U/http -H "Authorization: Bearer $TOKEN" -H "Mcp-Session-Id: $SID" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d "$1" | sed 's/^data: //'; }
echo "tools: $(call '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | grep -o '"name":"[a-z_]*"' | grep -v smoke | cut -d'"' -f4 | tr '\n' ' ')"
echo "net_worth: $(call '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"analyze_household","arguments":{"mode":"net_worth"}}}' | head -c 300 | sed 's/[0-9]\{3,\}/N/g')"
echo "write refused: $(call '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"manage_transactions","arguments":{"action":"delete","id":"00000000-0000-0000-0000-000000000000"}}}' | head -c 200)"
