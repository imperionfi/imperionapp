#!/usr/bin/env bash
# Shared steps for every deploy command in this folder.
#   RPC_URL       the node (default: Robinhood Chain's public node)
#   REHEARSAL_KEY a throwaway key, accepted only when RPC_URL is a local node (the anvil fork rehearsal)
# On the real chain the only prompt is forge's own hidden key prompt (--interactives 1).
set -euo pipefail
export PATH="$HOME/.foundry/bin:$PATH"
RPC="${RPC_URL:-https://rpc.mainnet.chain.robinhood.com}"
LOCAL=0
case "$RPC" in http://127.0.0.1*|http://localhost*) LOCAL=1 ;; esac

need_addr() { [[ "$2" =~ ^0x[0-9a-fA-F]{40}$ ]] || { echo "$1 must be an address, got: ${2:-nothing}"; exit 1; }; }

signer_args() {
  if [ -n "${KEY_FILE:-}" ]; then
    [ -r "$KEY_FILE" ] || { echo "KEY_FILE not readable"; exit 1; }
    echo "--private-key $(cat "$KEY_FILE")"
  elif [ -n "${REHEARSAL_KEY:-}" ]; then
    [ "$LOCAL" = 1 ] || { echo "REHEARSAL_KEY is only for a local fork"; exit 1; }
    echo "--private-key $REHEARSAL_KEY"
  else
    echo "--interactives 1"
  fi
}

step1() { # $1 = deployer, rest = "label address" pairs
  local d=$1; shift
  echo "1/4  chain $(cast chain-id --rpc-url "$RPC")$([ "$LOCAL" = 1 ] && echo ' (local fork)') | deployer $d, balance $(cast balance "$d" --rpc-url "$RPC" --ether) ETH, nonce $(cast nonce "$d" --rpc-url "$RPC")"
  while [ $# -gt 1 ]; do echo "     $1 $2"; shift 2; done
  [ "$(cast chain-id --rpc-url "$RPC")" = "4663" ] || { echo "not Robinhood Chain"; exit 1; }
}

# $1 = script path, $2 = deployer, $3 = "--broadcast" or empty
run_script() {
  local script=$1 deployer=$2 mode=${3:-}
  echo "2/4  dry run (nothing is sent)"
  forge script "$script" --rpc-url "$RPC" --sender "$deployer" 2>&1 | grep -E "Estimated total gas|Estimated amount required|Error|error|revert|^  [A-Z_]+ 0x" || true
  if [ "$mode" != "--broadcast" ]; then echo "3/4  skipped: add --broadcast to send"; return 0; fi
  echo "3/4  sending$([ -z "${REHEARSAL_KEY:-}${KEY_FILE:-}" ] && echo ': paste the deployer key at the prompt')"
  # shellcheck disable=SC2046
  forge script "$script" --rpc-url "$RPC" --sender "$deployer" $(signer_args) --broadcast --slow 2>&1 | grep -E "^  [A-Z_]+ 0x|ONCHAIN EXECUTION COMPLETE|Error|error|revert" || true
}
