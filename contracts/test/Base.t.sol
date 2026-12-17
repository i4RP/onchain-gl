// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PayoutVault} from "../src/PayoutVault.sol";
import {LossRewardToken} from "../src/LossRewardToken.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";

abstract contract Base is Test {
    uint256 internal constant U = 1e6;
    uint64 internal constant P0 = 100e8;
    uint256 internal constant SIGNER_PK = 0x51697E2;
    uint256 internal constant ALICE_PK = 0xA11CE;
    uint256 internal constant BOB_PK = 0xB0B;
    uint256 internal constant CAROL_PK = 0xCA201;

    MockUSDC internal usdc;
    LossRewardToken internal token;
    PayoutVault internal vault;
    address internal signer;
    address internal alice;
    address internal bob;
    address internal carol;
    uint64 internal nonce;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        signer = vm.addr(SIGNER_PK);
        alice = vm.addr(ALICE_PK);
        bob = vm.addr(BOB_PK);
        carol = vm.addr(CAROL_PK);
        usdc = new MockUSDC();
        token = new LossRewardToken("IBEX Loss Reward", "IBEXP", 100_000_000e18, 0, address(this));
        vault = new PayoutVault(IERC20(address(usdc)), token, address(this), signer, 0);
        token.setMinter(address(vault));
        // Most tests want the full $250 cap from a zero pool.
        _setBootstrapCap(250 * U);
    }

    function _setBootstrapCap(uint256 cap) internal {
        vault.setRiskParams(100, 250 * U, cap, 500, 0.2e18, 5, 0.1e18, 10_000 * U);
    }

    function _fund(address user, uint256 amount) internal {
        usdc.mint(user, amount);
        vm.startPrank(user);
        usdc.approve(address(vault), amount);
        vault.deposit(amount);
        vm.stopPrank();
    }

    function _up(uint256 bps) internal pure returns (uint64) {
        return uint64(P0 + (uint256(P0) * bps) / 10_000);
    }

    function _down(uint256 bps) internal pure returns (uint64) {
        return uint64(P0 - (uint256(P0) * bps) / 10_000);
    }

    function _order(address user, bool isLong, uint32 lev, uint256 margin, bool useQueue)
        internal
        returns (PayoutVault.Order memory o)
    {
        o = PayoutVault.Order({
            user: user,
            isLong: isLong,
            leverage: lev,
            margin: uint128(margin),
            useQueue: useQueue,
            nonce: ++nonce,
            deadline: uint64(block.timestamp + 60)
        });
    }

    function _settlement(PayoutVault.Order memory o, uint64 entry, uint64 exit_)
        internal
        view
        returns (PayoutVault.Settlement memory s)
    {
        uint64 t = uint64(block.timestamp * 1000);
        s = PayoutVault.Settlement({
            orderHash: vault.hashOrder(o),
            entryPrice: entry,
            exitPrice: exit_,
            orderTime: t - 250,
            settleTime: t
        });
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    /// @dev Sign with the user's key + engine key and settle.
    function _settle(uint256 userPk, PayoutVault.Order memory o, uint64 entry, uint64 exit_) internal {
        PayoutVault.Settlement memory s = _settlement(o, entry, exit_);
        vault.settlePosition(o, _sign(userPk, s.orderHash), s, _sign(SIGNER_PK, vault.hashSettlement(s)));
    }

    function _play(uint256 userPk, bool isLong, uint32 lev, uint256 margin, uint64 exit_) internal {
        _settle(userPk, _order(vm.addr(userPk), isLong, lev, margin, false), P0, exit_);
    }

    function _assertSolvent() internal view {
        assertEq(usdc.balanceOf(address(vault)), vault.totalUserFunds() + vault.poolBalance(), "solvency");
    }
}
