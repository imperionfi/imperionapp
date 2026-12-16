#!/usr/bin/env bash
# Writes the standard JSON input of every Imperion contract to contracts/verify/, for explorer verification (Blockscout
# accepts these), and with an address file prints the command that verifies each deployed contract.
#   bash deploy/verify-inputs.sh [broadcast/mainnet.env]
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"
mkdir -p verify
ZERO=0x0000000000000000000000000000000000000001
for c in src/RateOracle.sol:RateOracle src/MarginAssets.sol:MarginAssets src/RatePools.sol:RatePools \
  src/ImperionSwaps.sol:ImperionSwaps src/ImperionPositions.sol:ImperionPositions src/ImperionCaps.sol:ImperionCaps src/ImperionLens.sol:ImperionLens \
  src/ImperionOrders.sol:ImperionOrders src/ImperionVault.sol:ImperionVault src/ImperionRateFeed.sol:ImperionRateFeed \
  src/governance/ImperionTimelock.sol:ImperionTimelock src/libraries/SwapsExt.sol:SwapsExt \
  src/token/ImperionSplitter.sol:ImperionSplitter src/token/ImperionBurnPot.sol:ImperionBurnPot; do
  name=${c##*:}
  [ -f "${c%%:*}" ] || continue
  forge verify-contract "$ZERO" "$c" --show-standard-json-input > "verify/$name.json"
  echo "verify/$name.json $(wc -c < "verify/$name.json" | tr -d ' ') bytes"
done
[ -n "${1:-}" ] || exit 0
set -a; source "$1"; set +a
echo
echo "Verify on Blockscout once deployed (constructor arguments are read from the chain by the explorer when it can,"
echo "otherwise pass --constructor-args with the values the deploy used):"
for v in IMPERION_TIMELOCK:ImperionTimelock IMPERION_RATES:RateOracle IMPERION_MARGIN:MarginAssets IMPERION_POOLS:RatePools IMPERION_SWAPS:ImperionSwaps IMPERION_CAPS:ImperionCaps IMPERION_LENS:ImperionLens IMPERION_ORDERS:ImperionOrders IMPERION_VAULTS:ImperionVault; do
  var=${v%%:*}; name=${v##*:}
  [ -n "${!var:-}" ] || continue
  for a in ${!var//,/ }; do
    echo "forge verify-contract $a $name --verifier blockscout --verifier-url https://robinhoodchain.blockscout.com/api/"
  done
done
