#!/usr/bin/env bash
# After the launch: record the Imperion token in the burn pot (bot wallet, once; every launch setting is checked).
#   ./deploy/set-token.sh <bot wallet> <burn pot> <token> [--broadcast]
cd "$(dirname "$0")/.."
source deploy/lib.sh
need_addr bot "${1:-}"; need_addr pot "${2:-}"; need_addr token "${3:-}"
export POT=$2 TOKEN=$3
step1 "$1" pot "$POT" token "$TOKEN"
run_script script/Token.s.sol:SetToken "$1" "${4:-}"
[ "${4:-}" = "--broadcast" ] || exit 0
echo "4/4  read back from the chain"
echo "     pot token $(cast call "$POT" 'token()(address)' --rpc-url "$RPC"), burn schedule from $(cast call "$POT" 'startedAt()(uint256)' --rpc-url "$RPC")"
