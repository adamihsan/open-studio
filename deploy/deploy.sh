#!/usr/bin/env bash
# Redeploy the working tree to the VPS: sync code, install deps, build, restart.
# Usage (from the repo root on your Mac): bash deploy/deploy.sh
# Does NOT touch the server's .env, .data/ or database. Never run a second worker elsewhere.
set -euo pipefail
HOST="${HOST:-root@168.144.101.166}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

rsync -az --delete \
  --exclude node_modules --exclude .git --exclude .data --exclude '.env' --exclude '.env.*' \
  --exclude 'web/dist' --exclude '.output' --exclude '.nitro' --exclude '.tanstack' \
  --exclude '.seed-wallets.json' --exclude '.seed-testnet-state.json' --exclude '*.pptx' --exclude '*.zip' --exclude 'design/screenshots' --exclude .claude --exclude .agents \
  --exclude 'contracts/cache' --exclude 'contracts/out' --exclude 'contracts/lib' --exclude 'contracts/broadcast' \
  -e "ssh -o BatchMode=yes" "$ROOT/" "$HOST:/opt/osp/" \
  --filter 'P .env' --filter 'P .data/' --filter 'P node_modules/' --filter 'P web/node_modules/' --filter 'P web/dist/'

ssh -o BatchMode=yes "$HOST" bash -s <<'REMOTE'
set -euo pipefail
chown -R osp:osp /opt/osp
cd /opt/osp
sudo -u osp -H CI=1 pnpm install --frozen-lockfile
sudo -u osp -H NODE_OPTIONS=--max-old-space-size=1536 pnpm --filter web build
systemctl restart osp-web osp-worker
sleep 3
systemctl --no-pager --lines=0 status osp-web osp-worker | grep -E '●|Active:'
REMOTE
