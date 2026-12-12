#!/usr/bin/env bash
# Starts the local test network: one chain node, three Fiber nodes, node 3 as the LSP.
# Everything lives under /opt/showup. Memory is capped per group.
set -euo pipefail
. /opt/showup/devnet-env.sh
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
NODES=/opt/showup/offckb-data/offckb-nodejs/devnet/fiber/nodes
FNN=/opt/showup/bin/fnn

cd /opt/showup/tools
systemd-run --scope -q -p MemoryMax=1500M offckb node --daemon
if [ ! -d "$NODES/1" ]; then
  offckb fiber init --nodes 3 --binary-path "$FNN"
  node "$ROOT/ops/devnet/configure-lsp.mjs" "$NODES/3"
fi
mkdir -p /opt/showup/devnet-operator && chmod 700 /opt/showup/devnet-operator
cp -n "$NODES/3/biscuit/private.key" /opt/showup/devnet-operator/biscuit-private.key
node "$ROOT/ops/biscuit.mjs" token /opt/showup/devnet-operator
systemd-run --scope -q -p MemoryMax=2G offckb fiber start --daemon
