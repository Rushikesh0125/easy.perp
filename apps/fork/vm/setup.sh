#!/bin/bash
# Run as root on the VM, from the folder deploy.sh copied (has surfpool.sh, *.service, Caddyfile, keeper.mjs,
# fixtures/, env). Safe to run again: it updates files and restarts the services.
set -euo pipefail
cd "$(dirname "$0")"
SURFPOOL_VERSION=v1.8.0

# 1 GB swap: the VM has 1 GB of memory.
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q /swapfile /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

export DEBIAN_FRONTEND=noninteractive
if ! command -v node >/dev/null || ! node -v | grep -q '^v22'; then
  apt-get update -q && apt-get install -yq ca-certificates curl gnupg
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -yq nodejs
fi
if ! command -v caddy >/dev/null; then
  apt-get install -yq debian-keyring debian-archive-keyring apt-transport-https curl
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q && apt-get install -yq caddy
fi
if ! /usr/local/bin/surfpool --version 2>/dev/null | grep -q "${SURFPOOL_VERSION#v}"; then
  curl -fsSL "https://github.com/solana-foundation/surfpool/releases/download/$SURFPOOL_VERSION/surfpool-linux-x64.tar.gz" \
    | tar -xz -C /usr/local/bin surfpool
  chmod +x /usr/local/bin/surfpool
fi

id fork >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin fork
install -d -o fork -g fork /opt/fork /opt/fork/www /opt/fork/fixtures
install -m 755 surfpool.sh wait-fork.sh /opt/fork/
install -m 644 keeper.mjs vault.mjs funding_vault.so /opt/fork/
install -d -m 700 -o fork -g fork /opt/fork/keys
install -m 600 -o fork -g fork keys/*.json /opt/fork/keys/
install -m 644 fixtures/* /opt/fork/fixtures/
install -m 640 -g fork env /opt/fork/env
install -m 644 surfpool.service keeper.service vault.service /etc/systemd/system/

# Caddy reads FORK_HOST and FORK_KEY from the same env file.
install -m 644 Caddyfile /etc/caddy/Caddyfile
mkdir -p /etc/systemd/system/caddy.service.d
printf '[Service]\nEnvironmentFile=/opt/fork/env\n' > /etc/systemd/system/caddy.service.d/env.conf
chmod 644 /opt/fork/env  # caddy runs as its own user; the file holds the RPC path key, nothing that moves money

systemctl daemon-reload
systemctl enable surfpool keeper vault caddy
systemctl restart caddy
if [ "${RESET_FORK:-0}" = 1 ] || ! systemctl is-active -q surfpool; then
  systemctl restart surfpool   # a fresh fork (the keeper restarts with it): the API forgets old trades at next sign-in
else
  systemctl restart keeper
  systemctl restart vault   # idempotent: only sets up what is missing
fi
sleep 20
echo "done: $(systemctl is-active surfpool) / $(systemctl is-active keeper) / $(systemctl is-active vault) / $(systemctl is-active caddy)"
