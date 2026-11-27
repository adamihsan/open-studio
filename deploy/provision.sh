#!/usr/bin/env bash
# One-time VPS provisioning (Ubuntu 24.04, run as root). Idempotent.
# Installs: swap, Node 26 (official tarball), pnpm, PostgreSQL 17 (PGDG apt), Caddy (official apt),
# and creates the unprivileged `osp` user that runs the app and the worker.
set -euo pipefail

NODE_VERSION="${NODE_VERSION:-v26.10.0}"
PNPM_VERSION="${PNPM_VERSION:-12.10.1}"
export DEBIAN_FRONTEND=noninteractive

# ---- swap (4 GB) for the Vite build on a 2 GB box
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 4G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  sysctl -w vm.swappiness=10
  echo 'vm.swappiness=10' > /etc/sysctl.d/99-swappiness.conf
fi

apt-get update -y
apt-get install -y curl ca-certificates gnupg xz-utils rsync libatomic1 debian-keyring debian-archive-keyring apt-transport-https

# ---- Node (official binary, checksum-verified)
if ! command -v node >/dev/null || [ "$(node -v)" != "$NODE_VERSION" ]; then
  tmp=$(mktemp -d)
  cd "$tmp"
  curl -fsSLO "https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-linux-x64.tar.xz"
  curl -fsSLO "https://nodejs.org/dist/${NODE_VERSION}/SHASUMS256.txt"
  grep " node-${NODE_VERSION}-linux-x64.tar.xz\$" SHASUMS256.txt | sha256sum -c -
  rm -rf /usr/local/lib/nodejs && mkdir -p /usr/local/lib/nodejs
  tar -xJf "node-${NODE_VERSION}-linux-x64.tar.xz" -C /usr/local/lib/nodejs --strip-components=1
  for b in node npm npx; do ln -sf "/usr/local/lib/nodejs/bin/$b" "/usr/local/bin/$b"; done
  cd / && rm -rf "$tmp"
fi
if ! command -v pnpm >/dev/null || [ "$(pnpm -v)" != "$PNPM_VERSION" ]; then
  npm install -g "pnpm@${PNPM_VERSION}"
  ln -sf /usr/local/lib/nodejs/bin/pnpm /usr/local/bin/pnpm
fi

# ---- PostgreSQL 17 (PGDG). Default config listens on localhost only.
if ! dpkg -s postgresql-17 >/dev/null 2>&1; then
  install -d /usr/share/postgresql-common/pgdg
  curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc
  echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt $(. /etc/os-release && echo "$VERSION_CODENAME")-pgdg main" \
    > /etc/apt/sources.list.d/pgdg.list
  apt-get update -y
  apt-get install -y postgresql-17
fi
systemctl enable --now postgresql

# ---- Caddy (official repo)
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy
fi

# ---- app user + dirs
id osp >/dev/null 2>&1 || useradd --system --create-home --home-dir /home/osp --shell /bin/bash osp
install -d -o osp -g osp /opt/osp
echo "provision done: node $(node -v), pnpm $(pnpm -v), $(psql --version), $(caddy version | head -1)"
