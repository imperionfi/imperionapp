#!/usr/bin/env bash
# The timelock's admin takes ownership of every contract the deploy handed to it.
#   ./deploy/accept.sh <admin> [--broadcast]        (reads broadcast/${NAME:-mainnet}.env)
cd "$(dirname "$0")/.."
source deploy/lib.sh
need_addr admin "${1:-}"
set -a; source "broadcast/${NAME:-mainnet}.env"; set +a
step1 "$1" timelock "$IMPERION_TIMELOCK"
run_script script/Deploy.s.sol:AcceptOwnership "$1" "${2:-}"
[ "${2:-}" = "--broadcast" ] || exit 0
echo "4/4  read back"
for v in IMPERION_RATES IMPERION_MARGIN IMPERION_POOLS IMPERION_SWAPS IMPERION_CAPS IMPERION_VAULTS; do
  for a in ${!v//,/ }; do
    echo "     $v $a owner $(cast call "$a" 'owner()(address)' --rpc-url "$RPC")"
  done
done
