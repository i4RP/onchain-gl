// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PayoutVault} from "../src/PayoutVault.sol";
import {LossRewardToken} from "../src/LossRewardToken.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";

/// @notice Deploys LossRewardToken + PayoutVault and writes ../deployments/<chainid>.json.
///
/// Env:
///   ENGINE_SIGNER     (required) engine EIP-712 signer address
///   USDC_ADDRESS      (optional) USDC; a MockUSDC is deployed when unset (local/testnet only)
///   OWNER             (optional) admin; defaults to the deployer. When different, ownership of both
///                     contracts is handed over via Ownable2Step and must be accepted by OWNER.
///   VESTING_DURATION  (optional) seconds, default 30 days (0 = instant)
///   WITHDRAW_DELAY    (optional) seconds, default 60
///   TOKEN_NAME / TOKEN_SYMBOL / TOKEN_CAP (optional)
contract Deploy is Script {
    function run() external {
        address engineSigner = vm.envAddress("ENGINE_SIGNER");
        address usdcAddr = vm.envOr("USDC_ADDRESS", address(0));
        uint64 vesting = uint64(vm.envOr("VESTING_DURATION", uint256(30 days)));
        uint64 withdrawDelay = uint64(vm.envOr("WITHDRAW_DELAY", uint256(60)));
        string memory name = vm.envOr("TOKEN_NAME", string("IBEX Loss Reward"));
        string memory symbol = vm.envOr("TOKEN_SYMBOL", string("IBEXP"));
        uint256 cap = vm.envOr("TOKEN_CAP", uint256(100_000_000e18));

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        address owner = vm.envOr("OWNER", deployer);

        if (usdcAddr == address(0)) {
            require(block.chainid != 1 && block.chainid != 8453 && block.chainid != 42161, "USDC_ADDRESS required");
            usdcAddr = address(new MockUSDC());
        }
        LossRewardToken token = new LossRewardToken(name, symbol, cap, vesting, deployer);
        PayoutVault vault = new PayoutVault(IERC20(usdcAddr), token, deployer, engineSigner, withdrawDelay);
        token.setMinter(address(vault));
        if (owner != deployer) {
            token.transferOwnership(owner);
            vault.transferOwnership(owner);
        }
        vm.stopBroadcast();

        string memory key = "deployment";
        vm.serializeUint(key, "chainId", block.chainid);
        vm.serializeAddress(key, "vault", address(vault));
        vm.serializeAddress(key, "token", address(token));
        vm.serializeAddress(key, "usdc", usdcAddr);
        string memory json = vm.serializeAddress(key, "signer", engineSigner);
        vm.createDir("../deployments", true);
        string memory path = string.concat("../deployments/", vm.toString(block.chainid), ".json");
        vm.writeJson(json, path);

        console2.log("vault ", address(vault));
        console2.log("token ", address(token));
        console2.log("usdc  ", usdcAddr);
        console2.log("signer", engineSigner);
        console2.log("wrote ", path);
    }
}
