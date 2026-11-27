#!/usr/bin/env bash
# Local dev chain: anvil fork of BSC testnet (chainId 97) on 127.0.0.1:8545 with ~1s blocks, our contracts deployed
# from anvil account 0, deployments/local.json written and web bindings regenerated.
#
#   ./script/dev-chain.sh            # runs in the foreground; Ctrl-C stops anvil
#   DETACH=1 ./script/dev-chain.sh   # leaves anvil running in the background (pid in .anvil.pid)
#
# Env: BSC_TESTNET_RPC_URL (default https://bsc-testnet-rpc.publicnode.com), FORK_BLOCK (default latest),
#      BLOCK_TIME (default 1), PORT (default 8545).
# The local deployment uses MockXVerifier, which ACCEPTS ANY X PROOF, so the join flow works without real tweets.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"

RPC="${BSC_TESTNET_RPC_URL:-https://bsc-testnet-rpc.publicnode.com}"
PORT="${PORT:-8545}"
BLOCK_TIME="${BLOCK_TIME:-1}"
LOCAL_RPC="http://127.0.0.1:${PORT}"
# Anvil's well-known default account 0 (public test key, never use it on a real network).
ANVIL_PK0="0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"

if [ -f .anvil.pid ] && kill -0 "$(cat .anvil.pid)" 2>/dev/null; then
  echo "stopping previous anvil (pid $(cat .anvil.pid))"
  kill "$(cat .anvil.pid)" || true
  sleep 1
fi

FORK_ARGS=(--fork-url "$RPC")
if [ -n "${FORK_BLOCK:-}" ]; then FORK_ARGS+=(--fork-block-number "$FORK_BLOCK"); fi

echo "starting anvil fork of $RPC on $LOCAL_RPC (chainId 97, block time ${BLOCK_TIME}s)"
anvil "${FORK_ARGS[@]}" --chain-id 97 --host 127.0.0.1 --port "$PORT" --block-time "$BLOCK_TIME" > .anvil.log 2>&1 &
ANVIL_PID=$!
echo "$ANVIL_PID" > .anvil.pid

cleanup() { kill "$ANVIL_PID" 2>/dev/null || true; rm -f .anvil.pid; }
if [ -z "${DETACH:-}" ]; then trap cleanup EXIT INT TERM; fi

for _ in $(seq 1 60); do
  if cast chain-id --rpc-url "$LOCAL_RPC" >/dev/null 2>&1; then break; fi
  sleep 1
done
cast chain-id --rpc-url "$LOCAL_RPC" >/dev/null || { echo "anvil did not start; see contracts/.anvil.log"; exit 1; }

forge build >/dev/null
DEPLOYER_PRIVATE_KEY="$ANVIL_PK0" DEPLOYMENT_NAME=local USE_MOCK_X_VERIFIER=true \
  forge script script/Deploy.s.sol:Deploy --rpc-url "$LOCAL_RPC" --broadcast --slow
node script/export-abi.mjs

echo
echo "dev chain ready: $LOCAL_RPC (chainId 97). Deployment: contracts/deployments/local.json"
echo "anvil accounts are funded with 10000 BNB; mint test USD with USD.mint(address,uint256)."
if [ -n "${DETACH:-}" ]; then
  echo "anvil running in the background (pid $ANVIL_PID); stop with: kill \$(cat contracts/.anvil.pid)"
  exit 0
fi
echo "Ctrl-C to stop."
wait "$ANVIL_PID"
