#!/usr/bin/env bash
# The Imperion token's tax contracts: the burn pot and the splitter, from the bot wallet.
#   ./deploy/token.sh <bot wallet> <payee wallet> <dev wallet> <launch factory> [--broadcast]
# The splitter's address is the one to give the launch as its fee recipient.
cd "$(dirname "$0")/.."
source deploy/lib.sh
[ -n "${PAYEE_BPS:-}" ] && [ -n "${POT_BPS:-}" ] || { echo "set PAYEE_BPS and POT_BPS (basis points, adding up to 10000)"; exit 1; }
need_addr bot "${1:-}"; need_addr payee "${2:-}"; need_addr dev "${3:-}"; need_addr factory "${4:-}"
export PAYEE=$2 DEV=$3 FACTORY=$4 PAYEE_BPS POT_BPS OUT="broadcast/${NAME:-mainnet}-token.env"
step1 "$1" payee "$PAYEE" "dev (launches the token)" "$DEV" factory "$FACTORY"
run_script script/Token.s.sol:Token "$1" "${5:-}"
[ "${5:-}" = "--broadcast" ] || exit 0
echo "4/4  read back from the chain ($OUT)"
set -a; source "$OUT"; set +a
echo "     pot      $IMPERION_BURN_POT  splitter $(cast call "$IMPERION_BURN_POT" 'splitter()(address)' --rpc-url "$RPC")  setter $(cast call "$IMPERION_BURN_POT" 'setter()(address)' --rpc-url "$RPC")  dev $(cast call "$IMPERION_BURN_POT" 'expectedDeployer()(address)' --rpc-url "$RPC")"
echo "     splitter $IMPERION_SPLITTER  pot $(cast call "$IMPERION_SPLITTER" 'burnPot()(address)' --rpc-url "$RPC")  payee $(cast call "$IMPERION_SPLITTER" 'payee()(address)' --rpc-url "$RPC")"
echo "     fee recipient for the launch: $IMPERION_SPLITTER"
