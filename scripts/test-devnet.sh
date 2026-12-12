#!/usr/bin/env bash
# Starts a fresh local network and runs the wallet checks one after another. Stops at the first failure.
#   scripts/test-devnet.sh [output-file]
# Takes about 40 minutes. Everything runs on the local network: no test money is used.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-/dev/stdout}"
. /opt/showup/devnet-env.sh

{
echo "== fresh local network: $(date -u +%FT%TZ)"
"$ROOT/ops/devnet/down.sh" >/dev/null 2>&1 || true
# Forget every wallet and payment of earlier runs, keep the chain and the node accounts.
find /opt/showup/offckb-data/offckb-nodejs/devnet/fiber/nodes -maxdepth 3 \( -path '*/fiber/store' -o -path '*/lsp' \) -prune -exec rm -rf {} + 2>/dev/null
"$ROOT/ops/devnet/up.sh" >/dev/null 2>&1 || { echo "FAIL: the local network did not start"; exit 1; }
sleep 10
cd "$ROOT/packages/devkit"
export -n NETWORK LSP_OPERATOR_TOKEN_FILE FAUCET_KEY_FILE
unset NETWORK LSP_OPERATOR_TOKEN_FILE FAUCET_KEY_FILE
export PROBE_RECORD_DIR="${PROBE_RECORD_DIR:-/tmp/showup-devnet-records}"
status=0
run() {
  local name="$1"; shift
  echo "== $name: $(date -u +%FT%TZ)"
  local log; log="$(mktemp)"
  env "$@" pnpm --silent exec tsx "src/$name.ts" > "$log" 2>&1
  local code=$?
  grep -v '"level"' "$log" | grep -vE '^\s+at '
  rm -f "$log"
  if [ "$code" -ne 0 ]; then echo "FAIL: $name exited with $code"; status=1; return 1; fi
  echo "PASS: $name"
}
run hold PEOPLE_DIR=/opt/showup/devnet-suite/hold || exit 1
run refunds ONLY=awake,asleep,closed,two SLEEP_SECONDS=60 PEOPLE_DIR=/opt/showup/devnet-suite/refunds || exit 1
run cheat PEOPLE_DIR=/opt/showup/devnet-suite/cheat || exit 1
run fifty PEOPLE_DIR=/opt/showup/devnet-suite/fifty || exit 1
run payout PEOPLE_DIR=/opt/showup/devnet-suite/payout || exit 1
run outbound PEOPLE_DIR=/opt/showup/devnet-suite/outbound || exit 1
echo "== all checks passed: $(date -u +%FT%TZ)"
exit $status
} 2>&1 | tee "$OUT"
exit "${PIPESTATUS[0]}"
