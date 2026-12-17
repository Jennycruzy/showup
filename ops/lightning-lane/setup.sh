#!/usr/bin/env bash
# Builds the Lightning test lane on one box and runs it once.
#   ops/lightning-lane/setup.sh            (as root; needs the local CKB network from ops/devnet/up.sh)
# Bitcoin side: bitcoind on a private regtest network and two LND nodes (the guest "bob", the hub "ingrid"), started by
# Fiber's own tests/deploy/lnd-init script. CKB side: two extra Fiber nodes on the local CKB network: a hub node running
# Fiber's cross-chain hub (CCH) next to LND "ingrid", and a host node that holds the deposit. Nothing here touches the
# hosted site, its Fiber node or the CKB test network.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
LANE="${LANE:-/opt/showup/ln-lane}"
FIBER_SRC="${FIBER_SRC:-/opt/showup/fiber-src}"
FNN="${FNN:-/opt/showup/bin/fnn}"
LND_TAG="0.18.5-beta"
SUDT='{"code_hash":"0x6283a479a3cf5d4276cd93594de9f1827ab9b55c7b05b3d28e4c2e0a696cfefd","hash_type":"type","args":"0x4472b33b4e1845ebe82f2ce5f511bbe012f144c5f3d7b539909adffc83ccda61"}'
mkdir -p "$LANE/bin" "$LANE/dl"
cd "$LANE/dl"

# 1. Bitcoin Core 28.1 and LND 0.18.5, checked against their published hashes.
[ -x "$LANE/bin/bitcoind" ] || {
  curl -sSLO https://bitcoincore.org/bin/bitcoin-core-28.1/bitcoin-28.1-x86_64-linux-gnu.tar.gz
  curl -sSLO https://bitcoincore.org/bin/bitcoin-core-28.1/SHA256SUMS
  grep bitcoin-28.1-x86_64-linux-gnu.tar.gz SHA256SUMS | sha256sum -c -
  tar xzf bitcoin-28.1-x86_64-linux-gnu.tar.gz && cp bitcoin-28.1/bin/bitcoind bitcoin-28.1/bin/bitcoin-cli "$LANE/bin/"
}
[ -x "$LANE/bin/lnd" ] || {
  curl -sSLO https://github.com/lightningnetwork/lnd/releases/download/v${LND_TAG}/lnd-linux-amd64-v${LND_TAG}.tar.gz
  curl -sSLO https://github.com/lightningnetwork/lnd/releases/download/v${LND_TAG}/manifest-v${LND_TAG}.txt
  grep lnd-linux-amd64-v${LND_TAG}.tar.gz manifest-v${LND_TAG}.txt | sha256sum -c -
  tar xzf lnd-linux-amd64-v${LND_TAG}.tar.gz && cp lnd-linux-amd64-v${LND_TAG}/lnd lnd-linux-amd64-v${LND_TAG}/lncli "$LANE/bin/"
}

# 2. Regtest bitcoind, LND bob and LND ingrid, and a channel from ingrid to bob (Fiber's script). Ports stay on 127.0.0.1;
#    ingrid's REST port moves off 8080, which the SHOWUP server uses.
rm -rf "$LANE/lnd-init" && cp -r "$FIBER_SRC/tests/deploy/lnd-init" "$LANE/"
sed -i "s/restlisten=localhost:8080/restlisten=localhost:8190/; s/listen=0.0.0.0:9735/listen=127.0.0.1:9735/" "$LANE/lnd-init/lnd-ingrid/lnd.conf"
sed -i "s/listen=0.0.0.0:9835/listen=127.0.0.1:9835/" "$LANE/lnd-init/lnd-bob/lnd.conf"
PATH="$LANE/bin:$PATH" bash "$LANE/lnd-init/setup-lnd.sh"

# 3. The two Fiber nodes on the local CKB network (configs made from the local network's node 1), each as its own unit.
python3 "$HERE/lane-dev-config.py"
[ -s "$LANE/pass" ] || (umask 077; openssl rand -hex 16 > "$LANE/pass")
for n in dev-cch dev-host; do
  systemctl reset-failed "lane-$n" 2>/dev/null || true
  systemd-run --unit="lane-$n" --collect -p MemoryMax=500M --setenv=FIBER_SECRET_KEY_PASSWORD="$(cat "$LANE/pass")" "$FNN" -c "$LANE/$n/config.yml" -d "$LANE/$n"
done
sleep 15
rpc() { curl -s -X POST "http://127.0.0.1:$1" -H "content-type: application/json" -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$2\",\"params\":[${3:-{\}}]}"; }
addr() { rpc "$1" node_info | node -e 'const {ccc}=require("@ckb-ccc/core");let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const l=JSON.parse(s).result.default_funding_lock_script;console.log(ccc.Address.fromScript({codeHash:l.code_hash,hashType:l.hash_type,args:l.args},new ccc.ClientPublicTestnet()).toString())})'; }
CCH_ADDR="$(cd "$HERE/../../packages/devkit" && addr 21758)"
HOST_ADDR="$(cd "$HERE/../../packages/devkit" && addr 21768)"
HOST_PUB="$(rpc 21768 node_info | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).result.pubkey))')"

# 4. Local CKB for both nodes, and wrapped BTC (a simple UDT, 1 unit = 1 sat) for the hub, issued by the local
#    network's built-in account 19, whose lock is the one the local Fiber nodes allow as the UDT owner.
. /opt/showup/devnet-env.sh
cd /opt/showup/tools
offckb deposit --network devnet "$CCH_ADDR" 5000 && sleep 8
offckb deposit --network devnet "$HOST_ADDR" 2000 && sleep 8
OFFCKB_PRIVATE_KEY="$(offckb accounts | grep -E "privkey:" | sed -n 20p | awk '{print $2}')" offckb udt issue 100000000 --to "$CCH_ADDR"
sleep 12

# 5. A wrapped-BTC channel from the hub node to the host node (the host accepts it with nothing of its own).
rpc 21758 connect_peer "{\"address\":\"/ip4/127.0.0.1/tcp/8368\",\"pubkey\":\"$HOST_PUB\"}" >/dev/null
sleep 3
TEMP="$(rpc 21758 open_channel "{\"pubkey\":\"$HOST_PUB\",\"funding_amount\":\"0x2faf080\",\"public\":false,\"funding_udt_type_script\":$SUDT}" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).result.temporary_channel_id))')"
sleep 3
rpc 21768 accept_channel "{\"temporary_channel_id\":\"$TEMP\",\"funding_amount\":\"0x0\"}" >/dev/null
until rpc 21758 list_channels | grep -q ChannelReady; do sleep 5; done

# 6. One run: lock two deposits from Lightning, release one at the door, claim the other.
LANE="$LANE" node "$HERE/lightning-lane.mjs"
