#!/usr/bin/env bash
# Deploys MockUSDC + LossRewardToken + PayoutVault to a local anvil node and
# points the web app at them. Uses anvil's well-known dev keys only.
set -euo pipefail
cd "$(dirname "$0")/.."

RPC_URL="${RPC_URL:-http://127.0.0.1:8545}"
DEPLOYER_KEY="0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" # anvil #0
ENGINE_SIGNER_ADDR="0x70997970C51812dc3A010C7d01b50e0d17dc79C8"                      # anvil #1

cd contracts
ENGINE_SIGNER="$ENGINE_SIGNER_ADDR" \
WITHDRAW_DELAY="${WITHDRAW_DELAY:-60}" \
VESTING_DURATION="${VESTING_DURATION:-2592000}" \
  forge script script/Deploy.s.sol --rpc-url "$RPC_URL" --private-key "$DEPLOYER_KEY" --broadcast >/dev/null
cd ..

node -e '
const d = require("./deployments/31337.json");
require("fs").writeFileSync("web/.env.local", [
  "NEXT_PUBLIC_ENGINE_URL='"${ENGINE_URL:-http://localhost:8787}"'",
  "NEXT_PUBLIC_CHAIN_ID=31337",
  "NEXT_PUBLIC_RPC_URL='"$RPC_URL"'",
  "NEXT_PUBLIC_VAULT_ADDRESS=" + d.vault,
  "NEXT_PUBLIC_USDC_ADDRESS=" + d.usdc,
  "NEXT_PUBLIC_TOKEN_ADDRESS=" + d.token,
  ""
].join("\n"));
console.log("vault:", d.vault, "\ntoken:", d.token, "\nusdc: ", d.usdc);
console.log("wrote deployments/31337.json and web/.env.local");
'
