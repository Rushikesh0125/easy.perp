#!/bin/bash
# The test network: a Surfpool fork of Solana mainnet. Each start is a fresh copy of mainnet with a new boot id,
# which the API reads (stats.json) to forget trades from the previous fork.
set -euo pipefail
WWW=/opt/fork/www
mkdir -p "$WWW"
BOOT_ID="$(cat /proc/sys/kernel/random/uuid)"
START="$(date +%s)"
stats() {
  local slot
  slot="$(curl -s -m 3 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getSlot"}' \
    http://127.0.0.1:8899 | sed -n 's/.*"result":\([0-9]*\).*/\1/p')"
  local rss
  rss="$(ps -o rss= -C surfpool | awk '{s+=$1} END {print int(s/1024)}')"
  printf '{"bootId":"%s","startedAt":%s,"slot":%s,"rssMiB":%s,"memAvailMiB":%s}\n' \
    "$BOOT_ID" "$START" "${slot:-null}" "${rss:-0}" \
    "$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)" > "$WWW/stats.tmp"
  mv "$WWW/stats.tmp" "$WWW/stats.json"
}
( while sleep 10; do stats || true; done ) &
exec /usr/local/bin/surfpool start --rpc-url "${DATASOURCE_RPC_URL:-https://solana-rpc.publicnode.com}" \
  --host 127.0.0.1 --port 8899 --ws-port 8900 --no-tui --no-studio --no-deploy \
  --skip-signature-verification --log-level warn
