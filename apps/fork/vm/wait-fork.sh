#!/bin/bash
# Waits up to 2 minutes for the fork to answer (the keeper starts after it).
for _ in $(seq 120); do
  curl -sf -m 2 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' \
    http://127.0.0.1:8899 | grep -q '"ok"' && exit 0
  sleep 1
done
exit 1
