#!/usr/bin/env bash
# Every Imperion contract, configured and handed to the timelock, from the deployer wallet.
#   ./deploy/core.sh <deployer> <timelock admin> <guardian> [--broadcast]
# MARKETS (comma separated Morpho market ids) picks the markets to list; the default is the five largest USDG markets.
# Without --broadcast nothing is sent (a dry run). After it, the admin accepts with ./deploy/accept.sh.
cd "$(dirname "$0")/.."
source deploy/lib.sh
need_addr deployer "${1:-}"; need_addr admin "${2:-}"; need_addr guardian "${3:-}"
export ADMIN=$2 GUARDIAN=$3 OUT="broadcast/${NAME:-mainnet}.env"
step1 "$1" admin "$ADMIN" guardian "$GUARDIAN"
run_script script/Deploy.s.sol:Deploy "$1" "${4:-}"
[ "${4:-}" = "--broadcast" ] || exit 0
echo "4/4  read back from the chain ($OUT)"
# On Robinhood Chain a contract's block.number is the parent chain's block, so the start block is taken from the first
# deploy receipt instead (the engine's indexer reads Imperion's events from there).
START=$(node -e 'const r=require("./broadcast/Deploy.s.sol/4663/run-latest.json").receipts;console.log(Math.min(...r.map(x=>parseInt(x.blockNumber,16))))')
sed -i.bak -E "s/^IMPERION_START_BLOCK=.*/IMPERION_START_BLOCK=$START/" "$OUT"
set -a; source "$OUT"; set +a
echo "     start block $IMPERION_START_BLOCK (first deploy receipt)"
echo "     timelock $IMPERION_TIMELOCK admin $(cast call "$IMPERION_TIMELOCK" 'admin()(address)' --rpc-url "$RPC") delay $(cast call "$IMPERION_TIMELOCK" 'delay()(uint256)' --rpc-url "$RPC")"
for v in IMPERION_RATES IMPERION_MARGIN IMPERION_POOLS IMPERION_SWAPS IMPERION_CAPS IMPERION_VAULTS; do
  for a in ${!v//,/ }; do
    echo "     $v $a pending owner $(cast call "$a" 'pendingOwner()(address)' --rpc-url "$RPC")"
  done
done
