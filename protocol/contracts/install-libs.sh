#!/usr/bin/env bash
# Downloads the Solidity libraries at the exact versions the contracts were built with. Run once.
set -euo pipefail
cd "$(dirname "$0")"; mkdir -p lib
get() {
  [ -d "lib/$1" ] || git clone "$2" "lib/$1"
  git -C "lib/$1" checkout --quiet "$3"
  git -C "lib/$1" submodule update --init --recursive
}
get forge-std https://github.com/foundry-rs/forge-std f3dae6e6ee381f25eb6a246f7da9b85c91a68219
get v4-periphery https://github.com/Uniswap/v4-periphery c6e4754dab11bd38c6f08ac51c3c868569e93d64
